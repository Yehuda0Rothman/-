#!/usr/bin/env python3
"""Build a compact V32 move-ordering book from the CC0 Lichess puzzle export.

The puzzle answer is never forced at runtime. It is only a small move-ordering
bonus; V32 still searches all legal moves and proves its choice itself.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import heapq
import io
import json
import math
import os
import struct
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO, Iterator

MAGIC = b"V32EXP01"
VERSION = 1
HEADER = struct.Struct("<8sIII")       # magic, version, record_count, reserved
RAW_RECORD = struct.Struct("<QHI")     # key, move-code, evidence-weight
ENTRY = struct.Struct("<QHhI")         # key, move-code, priority, sample-count
ZOBRIST_MASK = (1 << 64) - 1
GOLDEN = 0x9E3779B97F4A7C15


def build_zobrist_keys():
    """Reproduce the position-key PRNG and initialization order used by V32."""
    state = 0x9E3779B97F4A7C15

    def next_value():
        nonlocal state
        state = (state + GOLDEN) & ZOBRIST_MASK
        z = state
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & ZOBRIST_MASK
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & ZOBRIST_MASK
        return (z ^ (z >> 31)) & ZOBRIST_MASK

    piece = [[next_value() for _ in range(64)] for _ in range(12)]
    # V32 creates pawn keys between piece keys and side/castling/en-passant keys.
    for _ in range(2 * 64):
        next_value()
    side = next_value()
    castle = [next_value() for _ in range(16)]
    ep_file = [next_value() for _ in range(8)]
    return piece, side, castle, ep_file


PIECE_KEYS, SIDE_KEY, CASTLE_KEYS, EP_KEYS = build_zobrist_keys()


def v32_position_key(board, chess_module) -> int:
    key = 0
    rights = board.castling_rights
    castling = 0
    if rights & chess_module.BB_H1:
        castling |= 1
    if rights & chess_module.BB_A1:
        castling |= 2
    if rights & chess_module.BB_H8:
        castling |= 4
    if rights & chess_module.BB_A8:
        castling |= 8
    key ^= CASTLE_KEYS[castling]
    if board.turn == chess_module.BLACK:
        key ^= SIDE_KEY
    if board.ep_square is not None:
        key ^= EP_KEYS[chess_module.square_file(board.ep_square)]

    # V32 stores piece codes as side*6 + type + 1; this table uses zero-based codes.
    type_index = {
        chess_module.PAWN: 0,
        chess_module.KNIGHT: 1,
        chess_module.BISHOP: 2,
        chess_module.ROOK: 3,
        chess_module.QUEEN: 4,
        chess_module.KING: 5,
    }
    for square, piece in board.piece_map().items():
        side = 0 if piece.color == chess_module.WHITE else 1
        key ^= PIECE_KEYS[side * 6 + type_index[piece.piece_type]][square]
    return key


def encode_move(move, chess_module) -> int:
    promotion = 0
    if move.promotion:
        promotion = {
            chess_module.KNIGHT: 2,
            chess_module.BISHOP: 3,
            chess_module.ROOK: 4,
            chess_module.QUEEN: 5,
        }[move.promotion]
    return move.from_square | (move.to_square << 6) | (promotion << 12)


def evidence_weight(rating: int, popularity: int, plays: int) -> int:
    # Higher-rated, well-liked and frequently attempted puzzles get stronger priors.
    rating_part = min(7_000, max(500, (rating - 1_200) * 3 + 1_000))
    popularity_part = min(2_500, max(0, popularity + 100) * 13)
    plays_part = min(1_500, int(math.log2(max(1, plays) + 1) * 100))
    return max(1, min(15_000, rating_part + popularity_part + plays_part))


def open_csv(path: Path):
    if path.suffix == ".zst":
        try:
            import zstandard
        except ImportError as exc:
            raise RuntimeError("Install zstandard to read the .zst puzzle export") from exc
        raw = path.open("rb")
        reader = zstandard.ZstdDecompressor().stream_reader(raw)
        return raw, io.TextIOWrapper(reader, encoding="utf-8", newline="")
    raw = path.open("rb")
    return raw, io.TextIOWrapper(raw, encoding="utf-8", newline="")


def write_chunk(records: list[tuple[int, int, int]], directory: Path, number: int) -> Path:
    records.sort(key=lambda item: (item[0], item[1]))
    path = directory / f"chunk-{number:05d}.bin"
    with path.open("wb") as output:
        for key, move_code, weight in records:
            output.write(RAW_RECORD.pack(key, move_code, weight))
    return path


def read_chunk(path: Path) -> Iterator[tuple[int, int, int]]:
    with path.open("rb") as source:
        while True:
            raw = source.read(RAW_RECORD.size)
            if not raw:
                break
            if len(raw) != RAW_RECORD.size:
                raise RuntimeError(f"truncated temporary sort chunk: {path}")
            yield RAW_RECORD.unpack(raw)


def build(args) -> dict:
    try:
        import chess
    except ImportError as exc:
        raise RuntimeError("Install python-chess==1.999 to build the puzzle book") from exc

    source = Path(args.input)
    target = Path(args.output)
    target.parent.mkdir(parents=True, exist_ok=True)
    records: list[tuple[int, int, int]] = []
    chunks: list[Path] = []
    puzzles_seen = 0
    puzzles_used = 0
    invalid_lines = 0
    solver_positions = 0
    chunk_number = 0

    with tempfile.TemporaryDirectory(prefix="v32exp-") as temporary:
        temp_dir = Path(temporary)
        raw, text = open_csv(source)
        try:
            rows = csv.DictReader(text)
            for row in rows:
                puzzles_seen += 1
                if args.limit_puzzles and puzzles_seen > args.limit_puzzles:
                    break
                try:
                    rating = int(row.get("Rating") or 0)
                    popularity = int(row.get("Popularity") or 0)
                    plays = int(row.get("NbPlays") or 0)
                    deviation = int(row.get("RatingDeviation") or 0)
                    if (rating < args.min_rating or popularity < args.min_popularity
                            or plays < args.min_plays or deviation > args.max_deviation):
                        continue
                    board = chess.Board(row["FEN"])
                    moves = row["Moves"].split()
                    if len(moves) < 2:
                        continue
                    weight = evidence_weight(rating, popularity, plays)
                    # Keep each puzzle atomic: a malformed later ply must not leave partial evidence.
                    puzzle_records: list[tuple[int, int, int]] = []
                    # Lichess line: opponent's forced move, then solver's answer, alternating.
                    for index in range(1, len(moves), 2):
                        opponent_move = chess.Move.from_uci(moves[index - 1])
                        if opponent_move not in board.legal_moves:
                            raise ValueError("illegal opponent move in puzzle line")
                        board.push(opponent_move)
                        answer = chess.Move.from_uci(moves[index])
                        if answer not in board.legal_moves:
                            raise ValueError("illegal solution move in puzzle line")
                        key = v32_position_key(board, chess)
                        move_code = encode_move(answer, chess)
                        puzzle_records.append((key, move_code, weight))
                        board.push(answer)
                    if puzzle_records:
                        records.extend(puzzle_records)
                        solver_positions += len(puzzle_records)
                        puzzles_used += 1
                        if len(records) >= args.chunk_records:
                            chunks.append(write_chunk(records, temp_dir, chunk_number))
                            chunk_number += 1
                            records = []
                except (KeyError, ValueError, TypeError):
                    invalid_lines += 1
                    continue
            if records:
                chunks.append(write_chunk(records, temp_dir, chunk_number))
        finally:
            text.close()
            raw.close()

        # Merge sorted chunks without keeping millions of positions in memory.
        merged = heapq.merge(*(read_chunk(path) for path in chunks), key=lambda item: (item[0], item[1]))
        temporary_output = target.with_suffix(target.suffix + ".tmp")
        entry_count = 0
        with temporary_output.open("wb") as output:
            output.write(HEADER.pack(MAGIC, VERSION, 0, 0))
            current_key = current_move = None
            weight_sum = sample_count = 0

            def flush_group():
                nonlocal entry_count, weight_sum, sample_count
                if current_key is None:
                    return
                average = weight_sum // sample_count
                # Repeated independent solutions reinforce a move, but their bonus is capped.
                support = min(3_000, int(600 * math.log2(sample_count + 1)))
                priority = min(14_000, max(500, average + support))
                output.write(ENTRY.pack(current_key, current_move, priority, min(sample_count, 0xFFFFFFFF)))
                entry_count += 1

            for key, move_code, weight in merged:
                if current_key is None:
                    current_key, current_move = key, move_code
                elif (key, move_code) != (current_key, current_move):
                    flush_group()
                    current_key, current_move = key, move_code
                    weight_sum = sample_count = 0
                weight_sum += weight
                sample_count += 1
            flush_group()
            output.seek(0)
            output.write(HEADER.pack(MAGIC, VERSION, entry_count, 0))
        temporary_output.replace(target)

    digest_state = hashlib.sha256()
    with target.open("rb") as source_file:
        for block in iter(lambda: source_file.read(1024 * 1024), b""):
            digest_state.update(block)
    digest = digest_state.hexdigest()
    manifest = {
        "format": "V32EXP01",
        "format_version": VERSION,
        "source": "https://database.lichess.org/lichess_db_puzzle.csv.zst",
        "source_dataset": "Lichess chess puzzle database",
        "source_license": "CC0-1.0",
        "source_sha256": args.source_sha256 or None,
        "retrieved_utc": datetime.now(timezone.utc).isoformat(),
        "builder_version": "1.1",
        "filters": {
            "limit_puzzles": args.limit_puzzles,
            "min_rating": args.min_rating,
            "min_popularity": args.min_popularity,
            "min_plays": args.min_plays,
            "max_rating_deviation": args.max_deviation,
        },
        "puzzles_seen": puzzles_seen,
        "puzzles_used": puzzles_used,
        "invalid_puzzle_lines": invalid_lines,
        "solver_positions": solver_positions,
        "unique_position_move_entries": entry_count,
        "binary_bytes": target.stat().st_size,
        "binary_sha256": digest,
        "note": "Solution moves are ordering hints only. V32 still searches all legal moves.",
        "zobrist_compatibility": "V32 native position hash; fixed splitmix sequence from v32_engine.cpp",
    }
    Path(args.manifest).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--source-sha256", default="",
                        help="SHA-256 of the original compressed export for provenance")
    parser.add_argument("--min-rating", type=int, default=1500)
    parser.add_argument("--min-popularity", type=int, default=30)
    parser.add_argument("--min-plays", type=int, default=10)
    parser.add_argument("--max-deviation", type=int, default=250)
    parser.add_argument("--chunk-records", type=int, default=250_000)
    parser.add_argument("--limit-puzzles", type=int, default=0,
                        help="optional input-row limit for validation; 0 processes the complete database")
    args = parser.parse_args()
    if args.chunk_records < 10_000:
        parser.error("--chunk-records must be at least 10,000")
    if args.limit_puzzles < 0:
        parser.error("--limit-puzzles cannot be negative")
    result = build(args)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()

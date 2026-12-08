#!/usr/bin/env python3
"""Small deterministic format/hash test for the Lichess-to-V32 experience builder."""
from __future__ import annotations

import argparse
import struct
import tempfile
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import build_experience_book as builder  # noqa: E402


def main():
    with tempfile.TemporaryDirectory(prefix="v32-exp-test-") as temp:
        out = Path(temp) / "test.bin"
        manifest = Path(temp) / "manifest.json"
        args = argparse.Namespace(
            input=str(ROOT / "tests" / "experience-sample.csv"),
            output=str(out),
            manifest=str(manifest),
            source_sha256="",
            min_rating=0,
            min_popularity=-100,
            min_plays=0,
            max_deviation=1000,
            chunk_records=10_000,
            limit_puzzles=0,
        )
        summary = builder.build(args)
        raw = out.read_bytes()
        magic, version, count, reserved = builder.HEADER.unpack_from(raw, 0)
        if (magic, version, count, reserved) != (builder.MAGIC, 1, 1, 0):
            raise SystemExit("FAIL generated experience header")
        key, move_code, priority, samples = builder.ENTRY.unpack_from(raw, builder.HEADER.size)
        expected_move = 52 | (36 << 6)  # e7e5: the solver's move after the forced e2e4
        if key != 0xBFF4AB1ED4AFBAFE:
            raise SystemExit(f"FAIL V32 Zobrist compatibility: got {key:016x}")
        if move_code != expected_move or not (0 < priority <= 14_000) or samples != 1:
            raise SystemExit("FAIL generated move/priority/sample fields")
        if summary["solver_positions"] != 1 or summary["unique_position_move_entries"] != 1:
            raise SystemExit("FAIL generated position count")
    print("PASS builder: Lichess move sequence, V32 position hash, compact binary format")


if __name__ == "__main__":
    main()

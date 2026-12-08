# V32 Native Engine

Independent C++20 chess-engine core for V32. The native search remains an alpha-beta engine; it uses ideas that are common in strong engines rather than copying their source code or runtime binaries.

## Search and learning mechanisms

- Principal-variation search, iterative deepening, aspiration windows, transposition table, null-move pruning, SEE, quiescence search, check extensions and history-aware late-move reductions.
- Quiet-move learning: butterfly history, piece-to history, low-ply history, countermoves and gravity updates with maluses for failed alternatives.
- Tactical learning: capture history keyed by moving piece, destination, target safety and captured piece.
- Sequence learning: continuation histories for the previous move and for two- and four-ply contexts.
- Position-dependent learning: pawn-structure history and correction history.
- Optional external experience database. It stores position/move evidence from Lichess puzzles and is used only to order candidate moves; the engine still searches every legal move and can reject the recorded move.

## Experience database

The database builder is `tools/build_experience_book.py`. It streams the Lichess puzzle CSV export, validates every alternating opponent/solver move, filters low-confidence records, merges duplicates and writes a compact `V32EXP01` binary file. The data source is CC0-1.0. The generated manifest records the exact filtering criteria, counts and SHA-256.

Build the data file (requires Python packages `python-chess==1.999` and `zstandard`):

```bash
python tools/build_experience_book.py \
  --input lichess_db_puzzle.csv.zst \
  --output v32-experience-book.bin \
  --manifest V32-EXPERIENCE-MANIFEST.json
```

Load it in a UCI session:

```text
setoption name ExperienceFile value /path/to/v32-experience-book.bin
```

The engine reports how many matching experience hints were consulted during a search. A hint only changes move ordering; no move is forced.

## Build and test

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DV32_BUILD_TESTS=ON
cmake --build build --parallel
ctest --test-dir build --output-on-failure
```

The native suite contains four test targets: perft/state restoration, search, SEE and experience-file validation. `tools/test_experience_builder.py` checks puzzle-line interpretation, the V32 Zobrist hash and the binary format using a tiny checked-in sample.

## Development rules

- Keep V32 native independent from the existing V31 browser game.
- Test every change against the same baseline, time controls and opening suite.
- Count reductions in nodes as search efficiency, not proof of playing-strength improvement.
- Promote changes only after head-to-head matches show an improvement; do not claim Elo from a small sample.
- Do not embed Stockfish code or NNUE weights. Training data and the experience book stay separately versioned, with provenance and checksums.

## Integration status

The native C++ engine is still separate from the browser game. The browser HTML, V31 and Render deployment are not modified by this package.

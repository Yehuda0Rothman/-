# V32 Native Engine

Independent C++20 chess-engine core for V32. The native search is an alpha-beta engine with independently implemented techniques commonly used in strong engines.

## Search mechanisms

- Principal-variation search, iterative deepening, aspiration windows and a transposition table.
- Null-move pruning, static exchange evaluation (SEE), quiescence search and check extensions.
- Quiet-move learning: butterfly history, piece-to history, low-ply history, countermoves and gravity updates with maluses for failed alternatives.
- Tactical learning: capture history keyed by moving piece, destination, target safety and captured piece.
- Sequence learning: continuation histories for the previous move and for two- and four-ply contexts.
- Position-dependent learning: pawn-structure history and correction history.
- Pruning: history-aware late-move reductions, reverse futility pruning, razoring and late-move pruning.

External puzzle-move priors and ProbCut were tested in paired matches and removed after they scored worse than the corresponding versions without them. The engine does not load an external move database.

## Build and test

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DV32_BUILD_TESTS=ON
cmake --build build --parallel
ctest --test-dir build --output-on-failure
```

The native suite has three test targets: perft/state restoration, search and SEE.

## Strength measurements

The candidate without external move data and without ProbCut scored 26–14 (65%) against the archived V32 baseline across 40 games from 20 paired-color openings at 250 ms per move. This is evidence of an improvement in that test, not a calibrated Elo estimate. The comparison settings and PGN/CSV results are retained in GitHub Actions.

## Development rules

- Keep V32 native independent from the existing V31 browser game.
- Test changes against the same baseline, time controls and opening suite.
- Count reductions in nodes as search efficiency, not proof of playing-strength improvement.
- Promote changes only after head-to-head matches show an improvement; do not claim Elo from a small sample.
- Do not embed Stockfish code or NNUE weights.

## Integration status

The native C++ engine remains separate from the browser chess version.

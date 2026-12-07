# V31 NNUE screening — 7 December 2026

## Test setup

- Baseline: original V31 from `main`.
- Candidate: same V31 search with the Leorik 3.1 / 128-hidden-unit NNUE evaluator.
- Stockfish 19 reference: 80,000 nodes per before/after position.
- Fixed positions: 7 (opening, open game, Sicilian, two middlegames, two endgames).
- Search budgets: 250 ms and 500 ms.
- Repeats: 3 per position and budget, alternating run order.
- Total: 42 searches per engine.

## Results

| Metric | Original V31 | V31 + NNUE |
|---|---:|---:|
| Average CPL | **19.86** | 77.19 |
| Average completed depth | 4.64 | 3.83 |
| Search legality | 42/42 | 42/42 |

Average CPL by position:

| Position | Original V31 | V31 + NNUE |
|---|---:|---:|
| Start | 39.0 | 22.3 |
| Open game | 28.0 | 452.0 |
| Sicilian | 0.0 | 0.0 |
| Middlegame A | 6.0 | 9.0 |
| Middlegame B | 26.0 | 55.5 |
| Endgame A | 18.0 | 1.5 |
| Endgame B | 22.0 | 0.0 |

## Decision

**Do not promote this candidate.** In this screening set, NNUE has substantially higher average CPL and lower completed depth under the same wall-clock budget. Its strong endgame/opening results do not offset the tactical failure in the open-game position.

This is a small fixed-position screen, not a statistically conclusive Elo match. The next investigation should isolate the cause: verify NNUE scores against an independent reference implementation, then test it with V31's pruning/search settings held fixed and with selective pruning disabled. Keep all work on this experiment branch; `main` remains unchanged.

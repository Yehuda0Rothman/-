# V31 NNUE screening — 7 December 2026

## Test setup

- Baseline: original V31 from `main`.
- Candidate: same V31 search with the Leorik 3.1 / 128-hidden-unit NNUE evaluator.
- Stockfish 19 reference: 80,000 nodes per before/after position.
- Fixed positions: 7 (opening, open game, Sicilian, two middlegames, two endgames).
- Search budgets: 250 ms and 500 ms.
- Repeats: 3 per position and budget, alternating run order.
- Total: 42 searches per engine; all 84 chosen moves were legal.

## Results

| Metric | Original V31 | V31 + NNUE |
|---|---:|---:|
| Average CPL | **19.86** | 82.00 |
| Average completed depth | 4.93 | 4.29 |
| Average nodes | 7,442 | 4,675 |
| Average search time | 382.8 ms | 388.1 ms |
| Legal moves | 42/42 | 42/42 |

Average CPL by position:

| Position | Original V31 | V31 + NNUE |
|---|---:|---:|
| Start | 39.0 | 26.5 |
| Open game | 28.0 | 452.0 |
| Sicilian | 0.0 | 0.0 |
| Middlegame A | 6.0 | 9.0 |
| Middlegame B | 26.0 | 85.0 |
| Endgame A | 18.0 | 1.5 |
| Endgame B | 22.0 | 0.0 |

## Decision

**Do not promote this candidate.** On this screening set, NNUE has over four times the average CPL and completes 0.64 fewer plies under a similar wall-clock budget. It performs better in the starting position and the two endgames, but its tactical performance in the open game and middlegame B is much worse.

This is a small fixed-position screen, not a statistically conclusive Elo match. The next investigation should isolate the cause: verify NNUE scores against an independent reference implementation, then test it with V31's pruning/search settings held fixed and with selective pruning disabled. Keep all work on this experiment branch; `main` remains unchanged.

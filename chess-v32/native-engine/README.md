# V32 Native Engine

Independent C++20 chess-engine core for V32.

## Current source and results

- [Latest engine source](./v32_engine.cpp) — History Gravity, history maluses, and history-aware LMR.
- [Search improvement report](./V32-SEARCH-IMPROVEMENT-REPORT.md) — benchmark results at depths 9–11 and a small head-to-head smoke test.
- [Complete source package](./V32-Native-Engine-Overlay.zip) — automatically rebuilt to include the latest source, focused search tests, and report after each source or test update.

The checked-in `tests/search_tests.cpp` is copied into the package before CMake builds and runs CTest.

## Build and test

The package contains the CMake project, native UCI entry point, WebAssembly API, perft/search/SEE tests, and a GitHub Actions build workflow.

Release validation and ASan/UBSan validation both pass all 3 CTest targets on the current source.

## Development rules

- Keep the V32 native engine independent from the existing V31 browser game.
- Every engine change must pass perft, state-restoration, search, and SEE tests.
- Benchmark candidate changes against the same baseline and positions.
- Do not claim Elo or playing-strength improvements from node count or NPS alone; use statistically meaningful engine matches.

## Integration status

The C++ engine remains separate from the browser game. The existing V32 HTML file and Render deployment have not been changed.

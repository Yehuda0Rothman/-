# V32 Native Engine

Independent C++20 chess-engine core for V32.

## Targets

- Native Windows/Linux executable with a UCI interface for local testing.
- WebAssembly SIMD module for eventual use from a browser Worker.
- Shared source code for both targets.

## Development rules

- Do not change the existing V31 directory or the main game HTML from this directory.
- Every engine change must pass perft, state-restoration, search, and SEE tests.
- Benchmark candidate changes against the same baseline and positions.
- Do not claim strength improvements from node count or NPS alone; run statistically meaningful engine matches.

## Current status

This directory has been initialized. The C++ source package is currently provided separately and must be unpacked here before compiling. The game HTML and Render deployment have not been changed.

# V32 Native Engine

Independent C++20 chess-engine core for V32.

## Source package

The complete source overlay is stored in [V32-Native-Engine-Overlay.zip](./V32-Native-Engine-Overlay.zip).

- Archive size: 27,451 bytes
- SHA-256: `377190f81f4d2c68b07956b52566c28035356281031bedce1788b5cc2641e6dc`
- The archive contains the native engine source, CMake files, tests, installation notes, and the GitHub Actions workflow for Windows, Linux, and WebAssembly builds.
- Inside the ZIP, the files are grouped under the top-level `V32-Native-Engine-Overlay/` folder. Copy the contents of that folder into the repository root when applying the overlay.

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

The native source archive is now stored in this directory. The C++ source remains separate from the browser game; the existing V32 HTML file and Render deployment have not been changed.

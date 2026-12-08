# V32

This directory is reserved for the independent V32 chess engine.

## Native engine

The engine is implemented in C++20, with a native UCI executable for testing and a WebAssembly build target for eventual browser integration.

The native engine must remain isolated from the existing browser game until its legality tests, tactical tests, and playing-strength matches pass.

See [native-engine/README.md](native-engine/README.md) for the build and test instructions.

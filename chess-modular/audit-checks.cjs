"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({ console, Math, Date });
const run = (source) => vm.runInContext(source, context);

for (const file of ["chess-rules.js", "ai.js"]) {
  run(fs.readFileSync(file, "utf8"));
}

// Perft: standard opening-position counts.
run(`
function perft(position, depth) {
  if (depth === 0) return 1;
  let nodes = 0;
  for (const move of generateLegalMoves(position)) {
    nodes += perft(move.nextPosition, depth - 1);
  }
  return nodes;
}
`);
const counts = Array.from(run("[1, 2, 3, 4].map(d => perft(parseFEN(START_FEN), d))"));
assert.deepEqual(counts, [20, 400, 8902, 197281]);

// Load the actual repetition-key helpers from game.js.
const gameSource = fs.readFileSync("game.js", "utf8");
function extractBetween(startMarker, endMarker) {
  const startAt = gameSource.indexOf(startMarker);
  const endAt = gameSource.indexOf(endMarker, startAt);
  assert.ok(startAt >= 0 && endAt > startAt, "Could not extract " + startMarker);
  return gameSource.slice(startAt, endAt);
}
run(
  extractBetween("function repetitionKey(position)", "// משבצת הכאה דרך הילוכו") +
  extractBetween("function hasLegalEnPassant(position)", "\nfunction countPositionOccurrences")
);

const epResults = run(`
(() => {
  const legal = parseFEN("k7/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
  const noCapturer = parseFEN("k7/8/8/3p4/8/8/8/4K3 w - d6 0 1");
  const pinned = parseFEN("k3r3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
  const withoutEp = parseFEN("k7/8/8/3p4/8/8/8/4K3 w - - 0 1");
  return {
    legal: repetitionKey(legal).split(" ")[3],
    noCapturer: repetitionKey(noCapturer).split(" ")[3],
    pinned: repetitionKey(pinned).split(" ")[3],
    sameAsNoEp: repetitionKey(noCapturer) === repetitionKey(withoutEp)
  };
})()
`);
assert.equal(epResults.legal, "d6");
assert.equal(epResults.noCapturer, "-");
assert.equal(epResults.pinned, "-");
assert.equal(epResults.sameAsNoEp, true);

// A 50-move claim is an available zero score, not an automatic draw.
const claimScore = run('alphaBeta(parseFEN("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 100 1"), 1, -Infinity, Infinity, 0, {nodes:0})');
assert.ok(claimScore >= 0);

// At 75 moves the draw is automatic, but checkmate still takes precedence.
const automaticScore = run('alphaBeta(parseFEN("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 150 1"), 1, -Infinity, Infinity, 0, {nodes:0})');
assert.equal(automaticScore, 0);
const mateScore = run('alphaBeta(parseFEN("7k/6Q1/6K1/8/8/8/8/8 b - - 150 1"), 1, -Infinity, Infinity, 0, {nodes:0})');
assert.equal(mateScore, -100000);

// Quiescence check evasion terminates at its safety limit.
const qScore = run('quiescence(parseFEN("k7/8/8/8/8/8/4r3/4K3 w - - 0 1"), -1000000, 1000000, 0, {nodes:0}, 32)');
assert.ok(Number.isFinite(qScore));

console.log("SHACH audit checks passed: perft, en-passant repetition, draw thresholds, quiescence cap.");

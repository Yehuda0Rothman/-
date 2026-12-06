"use strict";
const fs = require("node:fs");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");

function loadEngine(label, aiSource) {
  const context = vm.createContext({
    console, Math, Date, performance, Map, Set, Object, Array,
    Number, String, Boolean, Error, Infinity, NaN
  });
  vm.runInContext(fs.readFileSync("chess-rules.js", "utf8"), context, { filename: "chess-rules.js" });
  vm.runInContext(aiSource, context, { filename: label + "-ai.js" });
  return context;
}

const baselineSource = fs.readFileSync("ai.js", "utf8");
const qsearchAnchor = "moves = orderMoves(position, generateLegalMoves(position, true));";
if (baselineSource.split(qsearchAnchor).length !== 2) {
  throw new Error("Expected exactly one quiescence capture-generation point");
}
const candidateSource = baselineSource.replace(
  qsearchAnchor,
  `const allLegalMoves = generateLegalMoves(position);
    const quietChecks = qPly < 2
      ? allLegalMoves.filter(move => {
          const piece = position.board[move.fromRow][move.fromCol];
          const isCapture = Boolean(position.board[move.toRow][move.toCol]) ||
            (typeOf(piece) === "P" && move.fromCol !== move.toCol);
          return !isCapture && !move.promotion && isInCheck(move.nextPosition);
        })
      : [];
    moves = orderMoves(position, [
      ...generateLegalMoves(position, true),
      ...quietChecks
    ]);`
);
const engines = [
  { label: "baseline", context: loadEngine("baseline", baselineSource) },
  { label: "quiet-check-qsearch", context: loadEngine("quiet-check-qsearch", candidateSource) }
];

const cases = [
  { id: "g02-p108", kind: "avoid-forced-mate", expected: "h6g7", fen: "8/8/7k/3B1Kp1/7p/3N3P/8/8 b - - 8 58" },
  { id: "g07-p104", kind: "avoid-forced-mate", expected: "d3d4", fen: "4k3/8/1p5P/pP1P4/P3P1K1/3r4/8/4Q3 b - - 0 56" },
  { id: "g08-p112", kind: "avoid-forced-mate", expected: "e4e6", fen: "8/3k4/7Q/1P5p/p1P1r2P/3K4/8/R7 b - - 0 60" },
  { id: "g12-p070", kind: "avoid-forced-mate", expected: "c8c7", fen: "2k5/1p3B2/8/p2Q4/2p3p1/8/6K1/8 b - - 0 39" },
  { id: "g13-p051", kind: "avoid-forced-mate", expected: "h1g1", fen: "2r2rk1/8/4q3/R1b4p/P6P/8/3B2K1/3Q3R w - - 3 30" },
  { id: "g13-p053", kind: "avoid-forced-mate", expected: "a5c5", fen: "3r1rk1/8/4q3/R1b4p/P6P/8/6K1/3QB2R w - - 5 31" },
  { id: "g15-p054", kind: "avoid-forced-mate", expected: "g7g6", fen: "1r3k2/ppp3p1/5p2/1PNQ4/8/q1P5/4R1K1/8 b - - 3 31" },
  { id: "g18-p063", kind: "avoid-forced-mate", expected: "f2e1", fen: "r7/5k2/4p1p1/QpB2p1p/2qP1PnP/6P1/5K2/R1R5 w - - 1 36" },
  { id: "g02-p111", kind: "convert-forced-win", expected: "f5f6", fen: "8/8/7k/3BNKp1/7p/7P/8/8 w - - 11 60" },
  { id: "g03-p057", kind: "convert-forced-win", expected: "f1f6", fen: "1r2q2r/1k6/8/2Q1p3/8/PN6/1BP4P/R3KR2 w Q - 5 33" },
  { id: "g12-p069", kind: "convert-forced-win", expected: "f7e6", fen: "2k5/1p3B2/8/p2pQ3/2p3p1/8/6K1/8 w - - 0 39" },
  { id: "g13-p050", kind: "convert-forced-win", expected: "e6e4", fen: "2r2rk1/4b3/4q3/R6p/P6P/8/3B2K1/3Q3R b - - 2 29" },
  { id: "g13-p054", kind: "convert-forced-win", expected: "e6e4", fen: "3r1rk1/8/4q3/R1b4Q/P6P/8/6K1/4B2R b - - 0 31" },
  { id: "g15-p055", kind: "convert-forced-win", expected: "c5e6", fen: "1r3k2/ppp5/5p2/1PNQ2p1/8/q1P5/4R1K1/8 w - g6 0 32" },
  { id: "g21-p085", kind: "convert-forced-win", expected: "g6e6", fen: "4k3/8/6R1/P3N3/4BR2/5P1K/1r6/2r5 w - - 1 47" },
  { id: "g14-p072", kind: "avoid-large-blunder", expected: "h5g4", fen: "5k2/1P6/r1p5/p1Pp3q/Q2P1PR1/8/3K4/8 b - - 0 40" },
  { id: "g24-p052", kind: "avoid-large-blunder", expected: "f7g7", fen: "1r6/1b3k2/1p4p1/p3pp2/P1Pp1b2/1P1P1P2/8/1R3K1Q b - - 4 30" }
];

const depth = Number(process.env.DEPTH || 5);
const results = [];
const focusIds = new Set(["g02-p108", "g07-p104", "g08-p112", "g12-p070", "g13-p051", "g13-p053", "g15-p054", "g18-p063", "g02-p111"]);
for (const item of cases.filter(item => focusIds.has(item.id))) {
  for (const engine of engines) {
  const context = engine.context;
  const position = context.parseFEN(item.fen);
  const result = context.findBestMove(position, depth);
  const move = result.move ? context.moveToUci(result.move) : null;
  const legal = Boolean(result.move && context.generateLegalMoves(position).some(m => context.moveToUci(m) === move));
  results.push({
    id: item.id,
    engine: engine.label,
    kind: item.kind,
    expectedStockfishMove: item.expected,
    engineMove: move,
    sameAsStockfishFirstChoice: move === item.expected,
    legal,
    score: result.score,
    completedDepth: result.depth,
    nodes: result.nodes,
    timeMs: result.timeMs
  });
  console.log([
    item.id, engine.label, item.kind, "move=" + move, "Stockfish1=" + item.expected,
    "depth=" + result.depth, "nodes=" + result.nodes, "ms=" + result.timeMs,
    "legal=" + legal
  ].join(" | "));
  }
}
const summary = {
  engines: ["baseline", "quiet-check-qsearch"],
  depth,
  positions: results.length,
  legalMoves: results.filter(r => r.legal).length,
  sameAsStockfishTopMove: results.filter(r => r.sameAsStockfishFirstChoice).length,
  byEngine: Object.fromEntries(engines.map(engine => {
    const subset = results.filter(result => result.engine === engine.label);
    return [engine.label, {
      positions: subset.length,
      sameAsStockfishTopMove: subset.filter(result => result.sameAsStockfishFirstChoice).length,
      totalNodes: subset.reduce((sum, result) => sum + result.nodes, 0),
      averageTimeMs: Math.round(subset.reduce((sum, result) => sum + result.timeMs, 0) / Math.max(1, subset.length))
    }];
  })),
  results
};
fs.mkdirSync("critical-regression-output", { recursive: true });
fs.writeFileSync("critical-regression-output/results.json", JSON.stringify(summary, null, 2) + "\n");
if (results.some(r => !r.legal || r.completedDepth !== depth)) {
  throw new Error("At least one position produced an illegal move or did not complete the requested depth");
}

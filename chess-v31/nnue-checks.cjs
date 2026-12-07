import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const htmlPath = process.argv[2] || 'chess-v31/AI-STANDALONE-CHESS-V31-PONDER-ONLINE.html';
const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\\s\\S]*?)<\\/script>/);
assert.ok(match, 'V31 engine-source script must exist');
assert.ok(html.includes('Leorik 3.1 NNUE network by Thomas Jahn'), 'MIT attribution must be embedded in HTML');

const context = vm.createContext({
  console, performance, Date, Math, Map, Set, Object, Array, Number, String, Boolean,
  Error, Infinity, NaN, Uint8Array, Uint16Array, Int8Array, Int16Array, Int32Array,
  Uint32Array, Float32Array, Float64Array
});
vm.runInContext(
  match[1] + '\\n;globalThis.__v31 = { ChessPositionX88, ChessSearchEngineX88, NeuralAccumulator };',
  context,
  { timeout: 20000, filename: 'v31-nnue-engine.js' }
);
const { ChessPositionX88, ChessSearchEngineX88, NeuralAccumulator } = context.__v31;

function compareWithFresh(position, label) {
  const incremental = position.nnue.score(position.turn);
  const fresh = new NeuralAccumulator(position).score(position.turn);
  assert.equal(incremental, fresh, label + ': incremental accumulator differs from full rebuild');
  assert.equal(position.nnue.ply, position.ply, label + ': accumulator/search stack depth mismatch');
  assert.ok(Number.isFinite(incremental), label + ': score must be finite');
}

function checkAllLegalMoves(fen, label, expectedMoves = []) {
  const position = new ChessPositionX88(fen);
  position.ensureNNUE();
  const startingFen = position.toFEN();
  const legalMoves = position.generateLegalMoves();
  const uciMoves = legalMoves.map(ChessPositionX88.moveToUci);
  for (const expected of expectedMoves) {
    assert.ok(uciMoves.includes(expected), label + ': expected legal move ' + expected);
  }
  for (const move of legalMoves) {
    const undo = position.makeMove(move);
    compareWithFresh(position, label + ' after ' + ChessPositionX88.moveToUci(move));
    position.unmakeMove(undo);
    assert.equal(position.toFEN(), startingFen, label + ': FEN not restored after unmake');
    compareWithFresh(position, label + ' after unmake');
  }
  return { legalMoves: legalMoves.length, moves: uciMoves };
}

// Start position: move generation remains orthodox and the NNUE score is stable.
const start = new ChessPositionX88();
start.ensureNNUE();
compareWithFresh(start, 'starting position');
assert.equal(start.perft(3), 8902, 'starting-position perft(3) must be 8902');
assert.equal(start.nnue.ply, 0, 'perft must return the NNUE stack to the root');

// All legal one-ply cases from positions containing special move types.
const castling = checkAllLegalMoves(
  'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1',
  'castling',
  ['e1g1', 'e1c1']
);
const enPassant = checkAllLegalMoves(
  'r3k2r/8/8/3pP3/8/8/8/R3K2R w KQkq d6 0 1',
  'en passant',
  ['e5d6']
);
const promotion = checkAllLegalMoves(
  '4k3/P7/8/8/8/8/7p/4K3 w - - 0 1',
  'promotion',
  ['a7a8q', 'a7a8r', 'a7a8b', 'a7a8n']
);

// Nested make/unmake and Null Move handling must keep the accumulator aligned.
const nested = new ChessPositionX88();
nested.ensureNNUE();
const stack = [];
for (let ply = 0; ply < 12; ply += 1) {
  const moves = nested.generateLegalMoves();
  assert.ok(moves.length, 'nested test unexpectedly ended');
  const move = moves[(ply * 7 + 3) % moves.length];
  stack.push(nested.makeMove(move));
  compareWithFresh(nested, 'nested ply ' + (ply + 1));
}
while (stack.length) {
  nested.unmakeMove(stack.pop());
  compareWithFresh(nested, 'nested unmake');
}
const beforeNull = nested.nnue.score(nested.turn);
const nullUndo = nested.makeNullMove();
compareWithFresh(nested, 'null move');
nested.unmakeMove(nullUndo);
assert.equal(nested.nnue.score(nested.turn), beforeNull, 'null-move undo must restore NNUE score');

// Real search must finish and return a legal move using the NNUE evaluator.
const searchPosition = new ChessPositionX88();
const engine = new ChessSearchEngineX88(0, 3, 16384);
const result = engine.search(searchPosition);
assert.ok(result.uci, 'depth-3 search must return a move');
assert.ok(searchPosition.generateLegalMoves().includes(result.move), 'search result must be legal');
assert.ok(result.depth >= 1, 'search must complete at least one iteration');
assert.ok(Number.isFinite(result.score), 'search score must be finite');
assert.equal(searchPosition.nnue.ply, searchPosition.ply, 'search must restore NNUE stack');

console.log(JSON.stringify({
  ok: true,
  model: 'Leorik 3.1 / 128 hidden units',
  startPerft3: 8902,
  castlingMovesChecked: castling.legalMoves,
  enPassantMovesChecked: enPassant.legalMoves,
  promotionMovesChecked: promotion.legalMoves,
  nestedPliesChecked: 12,
  searchDepth: result.depth,
  searchMove: result.uci,
  searchScore: result.score
}, null, 2));

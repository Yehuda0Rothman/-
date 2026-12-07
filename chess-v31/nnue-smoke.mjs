import fs from 'node:fs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const htmlPath = process.argv[2] || 'chess-v31/AI-STANDALONE-CHESS-V31-PONDER-ONLINE.html';
const html = fs.readFileSync(htmlPath, 'utf8');
const marker = '<script id="engine-source">';
const start = html.indexOf(marker);
if (start < 0) throw new Error('Missing engine-source script');
const end = html.indexOf('</script>', start + marker.length);
if (end < 0) throw new Error('Unclosed engine-source script');
const source = html.slice(start + marker.length, end);
const context = vm.createContext({
  console, performance, Date, Math, Map, Set, Object, Array, Number,
  String, Boolean, Error, Infinity, NaN
});
vm.runInContext(source + '\n;globalThis.__test = { ChessPositionX88, ChessSearchEngineX88, nnueWeights, initializeNNUE, ensureNNUE };',
  context, { timeout: 15000, filename: 'v31-nnue.js' });
const { ChessPositionX88: Position, ChessSearchEngineX88: Search, nnueWeights, initializeNNUE, ensureNNUE } = context.__test;
const weights = nnueWeights();
if (weights.length !== 98689) throw new Error('Unexpected NNUE weight count: ' + weights.length);

function assert(condition, message) { if (!condition) throw new Error(message); }
function same(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
function verifyPosition(fen, label, requiredMoves = []) {
  const p = new Position(fen);
  const beforeFrame = ensureNNUE(p).slice();
  const beforeCount = p.nnuePieceCounts[p.nnuePly];
  const moves = p.generateLegalMoves();
  const ucis = moves.map(m => Position.moveToUci(m));
  for (const needed of requiredMoves) assert(ucis.includes(needed), label + ' missing legal move ' + needed);
  for (const move of moves) {
    const undo = p.makeMove(move);
    const expected = { squares: p.squares, kingSquare: Array.from(p.kingSquare), turn: p.turn };
    initializeNNUE(expected);
    assert(same(ensureNNUE(p), expected.nnueFrames[0]), label + ' accumulator mismatch after ' + Position.moveToUci(move));
    assert(p.nnuePieceCounts[p.nnuePly] === expected.nnuePieceCounts[0], label + ' piece count mismatch after move');
    p.unmakeMove(undo);
    assert(same(ensureNNUE(p), beforeFrame), label + ' accumulator failed to restore');
    assert(p.nnuePieceCounts[p.nnuePly] === beforeCount, label + ' piece count failed to restore');
  }
  return { label, legalMoves: moves.length };
}

const initial = new Position();
const startFrame = ensureNNUE(initial).slice();
const perft4 = initial.perft(4);
assert(perft4 === 197281, 'Initial-position perft(4) expected 197281, got ' + perft4);
assert(same(ensureNNUE(initial), startFrame),
  'NNUE accumulator changed after perft make/unmake recursion');

// Null Move משנה את הצד שבתורו, אך אינו משנה את תרומת הכלים לרשת.
const nullPosition = new Position();
const nullFrame = ensureNNUE(nullPosition).slice();
const nullUndo = nullPosition.makeNullMove();
assert(same(ensureNNUE(nullPosition), nullFrame), 'Null Move changed NNUE piece accumulators');
nullPosition.unmakeMove(nullUndo);
assert(same(ensureNNUE(nullPosition), nullFrame), 'Null Move failed to restore NNUE stack');

// רצף מהלכים בודק invalidation ושימוש חוזר במטמון של עומקים שכבר חושבו.
const sequence = new Position();
const sequenceUndos = [];
for (const uci of ['e2e4', 'e7e5', 'g1f3', 'b8c6']) {
  const move = sequence.generateLegalMoves().find(m => Position.moveToUci(m) === uci);
  assert(move !== undefined, 'Missing sequence move ' + uci);
  sequenceUndos.push(sequence.makeMove(move));
  const rebuilt = { squares: sequence.squares, kingSquare: Array.from(sequence.kingSquare), turn: sequence.turn };
  initializeNNUE(rebuilt);
  assert(same(ensureNNUE(sequence), rebuilt.nnueFrames[0]), 'Multi-ply accumulator mismatch after ' + uci);
}
while (sequenceUndos.length) sequence.unmakeMove(sequenceUndos.pop());
assert(same(ensureNNUE(sequence), startFrame), 'Multi-ply unmake did not restore root accumulator');

const engine = new Search(150, 5);
const evalStart = engine.evaluate(initial);
assert(Number.isFinite(evalStart), 'NNUE evaluation is not finite');
const searched = engine.search(initial);
assert(searched.move >= 0, 'Search did not return a move');
assert(initial.generateLegalMoves().includes(searched.move), 'Search returned an illegal move');

const cases = [
  verifyPosition('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'castling-and-white-king-mirror', ['e1g1', 'e1c1']),
  verifyPosition('4k3/8/8/8/8/8/8/R2K3R w - - 0 1', 'white-king-crosses-to-mirrored-side', ['d1e1']),
  verifyPosition('4k3/8/8/8/8/8/8/R3K2R b KQ - 0 1', 'black-king-crosses-from-mirrored-side', ['e8d8']),
  verifyPosition('3k4/8/8/8/8/8/8/R3K2R b - - 0 1', 'black-king-crosses-to-mirrored-side', ['d8e8']),
  verifyPosition('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'en-passant', ['e5d6']),
  verifyPosition('4k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'promotion',
    ['a7a8q', 'a7a8r', 'a7a8b', 'a7a8n']),
  verifyPosition('4k3/8/8/8/8/8/4p3/4K2R w - - 0 1', 'capture-and-king-move')
];
console.log(JSON.stringify({
  ok: true, weightCount: weights.length, perft4, evalStart,
  search: { uci: Position.moveToUci(searched.move), depth: searched.depth, nodes: searched.nodes, timeMs: searched.timeMs },
  cases
}, null, 2));

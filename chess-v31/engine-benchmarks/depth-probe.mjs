import fs from 'node:fs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const branch = process.env.GITHUB_REF_NAME || 'diagnostic';
const shard = Number(process.env.SHARD || 0);
const depths = [5, 6, 7, 8, 10];

const positions = [
  {
    id: 'game01-aspiration-queen',
    game: 1, ply: 40, engine: 'aspiration', played: 'd6c5',
    stockfish18: 'a8c8',
    fen: 'r6r/1p3kp1/p2q2p1/2P2b1p/4n3/4Q1P1/PP2P2P/R1K2BR1 b - - 0 24'
  },
  {
    id: 'game08-aspiration-bishop',
    game: 8, ply: 29, engine: 'aspiration', played: 'f4d6',
    stockfish18: 'h1g1',
    fen: 'r1b1kb1r/2q1n3/1p1p4/pPp2p1p/P1P1PB1P/2NP1N2/4Q3/R3K2R w KQkq - 0 19'
  },
  {
    id: 'game14-aspiration-knight',
    game: 14, ply: 65, engine: 'aspiration', played: 'e5g6',
    stockfish18: 'a4c2',
    fen: '5k2/1q2n3/rPp5/p1PpN3/Q2P1PR1/8/3K4/8 w - - 1 37'
  },
  {
    id: 'game17-baseline-pawn',
    game: 17, ply: 75, engine: 'baseline', played: 'd4d5',
    stockfish18: 'b6c6',
    fen: '8/3kb3/1Q3p1p/pP6/3P2Pp/7q/4PR2/6K1 w - - 8 42'
  },
  {
    id: 'game07-aspiration-king',
    game: 7, ply: 34, engine: 'aspiration', played: 'e8f7',
    stockfish18: 'e7h4',
    fen: 'r2qk2r/4b3/1p1p3p/pPpPp2P/P2nP3/3PBNR1/8/R2QK3 b Q - 2 21'
  }
];

const htmlPath = 'chess-v31/AI-STANDALONE-CHESS-V31-PONDER-ONLINE.html';
const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Could not extract #engine-source from the V31 HTML file');
const baselineSource = match[1];

function patchAspiration(source) {
  const signature = 'searchRoot(position, rootMoves, depth) {';
  const init = 'let alpha = -INF, beta = INF, bestScore = -INF;';
  const store = 'this.storeTT(key, depth, bestScore, -INF, INF, bestMove, 0);';
  const call = 'const result = this.searchRoot(position, rootMoves, depth);';
  for (const pair of [['signature', signature], ['root initialization', init], ['root TT store', store], ['iterative-deepening call', call]]) {
    if (source.split(pair[1]).length !== 2) throw new Error('Aspiration patch expected exactly one ' + pair[0] + ' occurrence');
  }
  let candidate = source.replace(signature, 'searchRoot(position, rootMoves, depth, alpha = -INF, beta = INF) {');
  candidate = candidate.replace(init, 'const alphaOriginal = alpha, betaOriginal = beta;\n    let bestScore = -INF;');
  candidate = candidate.replace(store, 'this.storeTT(key, depth, bestScore, alphaOriginal, betaOriginal, bestMove, 0);');
  const aspirationLoop = [
    'let result;',
    '        if (depth > 1 && this.completedDepth > 0) {',
    '          let window = 50;',
    '          let alpha = Math.max(-INF, this.bestScore - window);',
    '          let beta = Math.min(INF, this.bestScore + window);',
    '          while (true) {',
    '            result = this.searchRoot(position, rootMoves, depth, alpha, beta);',
    '            if (result.score <= alpha && alpha > -INF) {',
    '              window *= 2;',
    '              alpha = Math.max(-INF, alpha - window);',
    '              continue;',
    '            }',
    '            if (result.score >= beta && beta < INF) {',
    '              window *= 2;',
    '              beta = Math.min(INF, beta + window);',
    '              continue;',
    '            }',
    '            break;',
    '          }',
    '        } else {',
    '          result = this.searchRoot(position, rootMoves, depth);',
    '        }'
  ].join('\n');
  return candidate.replace(call, aspirationLoop);
}

function loadEngine(source, label) {
  const context = vm.createContext({
    console, performance, Date, Math, Map, Set, Object, Array, Number,
    String, Boolean, Error, Infinity, NaN,
    Uint8Array, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array
  });
  vm.runInContext(source + '\n;globalThis.__depthProbe = { ChessPositionX88, ChessSearchEngineX88 };',
    context, { timeout: 10000, filename: label + '.js' });
  return context.__depthProbe;
}

const baseline = loadEngine(baselineSource, 'V31-baseline');
const aspiration = loadEngine(patchAspiration(baselineSource), 'V31-aspiration');
console.log('Loaded exact V31 source from this branch and applied the same isolated Aspiration patch used in the 24-game match.');

const selected = positions.filter((_, index) => index % 2 === shard);
fs.mkdirSync('depth-results', { recursive: true });
const rows = [];

for (const item of selected) {
  const engineModule = item.engine === 'aspiration' ? aspiration : baseline;
  console.log('POSITION_START ' + item.id + ' variant=' + item.engine);
  for (const depth of depths) {
    const position = new engineModule.ChessPositionX88(item.fen);
    const engine = new engineModule.ChessSearchEngineX88(0, depth);
    const started = performance.now();
    const result = engine.search(position, [item.fen]);
    const wallMs = Math.round(performance.now() - started);
    const row = {
      id: item.id, game: item.game, ply: item.ply, engine: item.engine,
      played: item.played, stockfish18: item.stockfish18,
      targetDepth: depth, completedDepth: result.depth,
      move: result.uci, scoreCp: result.score, nodes: result.nodes,
      engineTimeMs: result.timeMs, wallTimeMs: wallMs,
      reachedTarget: result.depth === depth
    };
    rows.push(row);
    console.log('DEPTH_RESULT ' + JSON.stringify(row));
  }
  console.log('POSITION_DONE ' + item.id);
}

const csvHead = [
  'id','game','ply','engine','played','stockfish18','targetDepth',
  'completedDepth','move','scoreCp','nodes','engineTimeMs','wallTimeMs','reachedTarget'
];
const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
const csv = [
  csvHead.map(quote).join(','),
  ...rows.map(row => csvHead.map(key => quote(row[key])).join(','))
].join('\n') + '\n';

const csvPath = 'depth-results/depth-results-shard-' + shard + '.csv';
const jsonPath = 'depth-results/depth-results-shard-' + shard + '.json';
fs.writeFileSync(csvPath, csv);
fs.writeFileSync(jsonPath, JSON.stringify({ branch, shard, depths, positions: selected, results: rows }, null, 2) + '\n');
console.log('SHARD_DONE ' + JSON.stringify({ shard, positions: selected.length, rows: rows.length }));

import fs from 'node:fs';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const htmlPath = 'chess-v31/AI-STANDALONE-CHESS-V31-PONDER-ONLINE.html';
const positionsPath = 'chess-v31/engine-benchmarks/critical-min.json.gz.b64';
const outputDir = 'v31-aspiration-results';
const depth = 5;
const ids = new Set([
  'g02-p111-aspiration',
  'g05-p078-aspiration',
  'g07-p104-aspiration',
  'g12-p069-aspiration',
  'g13-p050-aspiration',
  'g13-p054-aspiration',
  'g15-p054-aspiration',
  'g18-p063-aspiration'
]);
const sfBest = {
  'g02-p111-aspiration': 'f5f6',
  'g05-p078-aspiration': 'e8g7',
  'g07-p104-aspiration': 'd3d4',
  'g12-p069-aspiration': 'f7e6',
  'g13-p050-aspiration': 'e6e4',
  'g13-p054-aspiration': 'e6e4',
  'g15-p054-aspiration': 'g7g6',
  'g18-p063-aspiration': 'f2e1'
};

function exactly(source, search, replacement, label) {
  const count = source.split(search).length - 1;
  if (count !== 1) throw new Error(label + ': expected one match, found ' + count);
  return source.replace(search, replacement);
}

function patchAspiration(source) {
  const signature = 'searchRoot(position, rootMoves, depth) {';
  const init = 'let alpha = -INF, beta = INF, bestScore = -INF;';
  const store = 'this.storeTT(key, depth, bestScore, -INF, INF, bestMove, 0);';
  const call = 'const result = this.searchRoot(position, rootMoves, depth);';
  source = exactly(source, signature,
    'searchRoot(position, rootMoves, depth, alpha = -INF, beta = INF) {', 'root signature');
  source = exactly(source, init,
    'const alphaOriginal = alpha, betaOriginal = beta;\n    let bestScore = -INF;', 'root window');
  source = exactly(source, store,
    'this.storeTT(key, depth, bestScore, alphaOriginal, betaOriginal, bestMove, 0);', 'root TT bounds');
  const loop = [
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
  source = exactly(source, call, loop, 'iterative aspiration loop');
  return source;
}

function disableLMR(source) {
  const re = /const reduction = !inCheck && quiet && movingType !== X88\.KING\s*&& !givesCheck && depth >= 3 && index >= 4\s*\? \(depth >= 5 && index >= 10 \? 2 : 1\) : 0;/;
  if (!re.test(source)) throw new Error('LMR expression not found');
  return source.replace(re, 'const reduction = 0;');
}
function disableNull(source) {
  return exactly(source,
    'if (allowNull && depth >= 3 && !inCheck && this.hasNullMoveMaterial(position)) {',
    'if (false) {', 'null move condition');
}
function load(source, label) {
  const context = vm.createContext({ console, performance, Date, Math, Map, Set, Object, Array, Number, String, Boolean, Error, Infinity, NaN });
  vm.runInContext(source + '\n;globalThis.__engine = { ChessPositionX88, ChessSearchEngineX88 };', context,
    { timeout: 10000, filename: label + '.js' });
  return context.__engine;
}

const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('V31 engine-source not found');
const base = match[1];
const baseline = base;
const aspiration = patchAspiration(base);
const variants = [
  { name: 'baseline', source: baseline },
  { name: 'aspiration', source: aspiration },
  { name: 'aspiration_noLMR', source: disableLMR(aspiration) },
  { name: 'aspiration_noNull', source: disableNull(aspiration) },
  { name: 'aspiration_noLMR_noNull', source: disableNull(disableLMR(aspiration)) }
].map(v => ({ ...v, api: load(v.source, v.name) }));

const encoded = fs.readFileSync(positionsPath, 'utf8').trim();
const all = JSON.parse(zlib.gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'));
const positions = all.filter(x => ids.has(x.id));
if (positions.length !== ids.size) throw new Error('Expected ' + ids.size + ' positions, got ' + positions.length);
fs.mkdirSync(outputDir, { recursive: true });

const rows = [];
for (const variant of variants) {
  console.log('\n=== ' + variant.name + ' ===');
  for (let i = 0; i < positions.length; i++) {
    const item = positions[i];
    const position = new variant.api.ChessPositionX88(item.fen_before);
    const searcher = new variant.api.ChessSearchEngineX88(0, depth);
    const start = performance.now();
    const result = searcher.search(position);
    const elapsed = Number((performance.now() - start).toFixed(2));
    rows.push({
      id: item.id,
      game: item.game,
      ply: item.ply,
      color: item.color,
      gameMove: item.move,
      stockfishBestMove: sfBest[item.id],
      variant: variant.name,
      chosenMove: result.uci,
      chosenMoveMatchesGame: result.uci === item.move,
      chosenMoveMatchesStockfish: result.uci === sfBest[item.id],
      depth: result.depth,
      score: result.score,
      nodes: result.nodes,
      timeMs: elapsed,
      iterationMoves: searcher.debugIterations || null
    });
  }
}
const summary = variants.map(v => {
  const set = rows.filter(r => r.variant === v.name);
  return {
    variant: v.name,
    positions: set.length,
    matchesRecordedGameMove: set.filter(r => r.chosenMoveMatchesGame).length,
    matchesStockfishTopMove: set.filter(r => r.chosenMoveMatchesStockfish).length,
    differsFromBaseline: set.filter(r => {
      const b = rows.find(x => x.variant === 'baseline' && x.id === r.id);
      return b && b.chosenMove !== r.chosenMove;
    }).length,
    nodes: set.reduce((n,r)=>n+r.nodes,0),
    timeMs: Number(set.reduce((n,r)=>n+r.timeMs,0).toFixed(1))
  };
});
fs.writeFileSync(outputDir + '/results.json', JSON.stringify(rows, null, 2) + '\n');
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
const columns = ['id','variant','gameMove','chosenMove','chosenMoveMatchesGame','stockfishBestMove','chosenMoveMatchesStockfish','depth','score','nodes','timeMs','iterationMoves'];
const quote = x => '"' + String(x ?? '').replaceAll('"','""') + '"';
fs.writeFileSync(outputDir + '/results.csv', [
  columns.join(','),
  ...rows.map(r => columns.map(k => quote(typeof r[k] === 'object' ? JSON.stringify(r[k]) : r[k])).join(','))
].join('\n') + '\n');
console.log('\n=== SUMMARY ===\n' + JSON.stringify(summary, null, 2));

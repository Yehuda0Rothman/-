import fs from 'node:fs';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const HTML = 'chess-v31/AI-STANDALONE-CHESS-V31-PONDER-ONLINE.html';
const POSITIONS = 'chess-v31/engine-benchmarks/critical-min.json.gz.b64';
const OUT = 'v31-root-cause-results';
const DEPTH = 5;

const targetIds = new Set([
  'g02-p108-baseline',
  'g02-p111-aspiration',
  'g03-p057-baseline',
  'g05-p078-aspiration',
  'g07-p104-aspiration',
  'g08-p112-baseline',
  'g12-p069-aspiration',
  'g12-p070-baseline',
  'g13-p050-aspiration',
  'g13-p051-baseline',
  'g13-p053-baseline',
  'g13-p054-aspiration',
  'g13-p055-baseline',
  'g15-p054-aspiration',
  'g15-p055-baseline',
  'g18-p063-aspiration',
  'g21-p085-baseline'
]);
const sfBest = {
  'g02-p108-baseline': 'h6g7',
  'g02-p111-aspiration': 'f5f6',
  'g03-p057-baseline': 'f1f6',
  'g05-p078-aspiration': 'e8g7',
  'g07-p104-aspiration': 'd3d4',
  'g08-p112-baseline': 'e4e6',
  'g12-p069-aspiration': 'f7e6',
  'g12-p070-baseline': 'c8c7',
  'g13-p050-aspiration': 'e6e4',
  'g13-p051-baseline': 'h1g1',
  'g13-p053-baseline': 'a5c5',
  'g13-p054-aspiration': 'e6e4',
  'g13-p055-baseline': 'h1f1',
  'g15-p054-aspiration': 'g7g6',
  'g15-p055-baseline': 'c5e6',
  'g18-p063-aspiration': 'f2e1',
  'g21-p085-baseline': 'g6e6'
};

function replaceExactlyOnce(source, search, replacement, label) {
  const count = source.split(search).length - 1;
  if (count !== 1) throw new Error(label + ': expected one match, got ' + count);
  return source.replace(search, replacement);
}

function buildInstrumentedSource(original, variant) {
  let source = original;
  const constructorAnchor = 'this.nodes = 0;';
  if (!source.includes(constructorAnchor)) throw new Error('constructor counter anchor missing');
  source = source.replace(constructorAnchor,
    'this.nodes = 0;\\n    this.debugLmpSkips = 0;\\n    this.debugLmrReductions = 0;\\n    this.debugNullCutoffs = 0;\\n    this.debugRootOrder = {};\\n    this.debugRootScores = {};\\n    this.debugIterations = [];');

  source = replaceExactlyOnce(
    source,
    'if (considerLMP && !givesCheck) continue;',
    'if (considerLMP && !givesCheck) { this.debugLmpSkips += 1; continue; }',
    'LMP counter'
  );

  const reductionBlock = [
    'const reduction = !inCheck && quiet && movingType !== X88.KING',
    '          && !givesCheck && depth >= 3 && index >= 4',
    '          ? (depth >= 5 && index >= 10 ? 2 : 1) : 0;'
  ].join('\n');
  source = replaceExactlyOnce(
    source,
    reductionBlock,
    reductionBlock + '\n        if (reduction) this.debugLmrReductions += 1;',
    'LMR counter'
  );

  source = replaceExactlyOnce(
    source,
    'if (score >= beta) return beta;',
    'if (score >= beta) { this.debugNullCutoffs += 1; return beta; }',
    'null-move cutoff counter'
  );

  const rootStart = source.indexOf('  searchRoot(position, rootMoves, depth) {');
  const searchStart = source.indexOf('  search(position', rootStart);
  if (rootStart < 0 || searchStart < 0) throw new Error('Could not isolate searchRoot/search methods');
  let root = source.slice(rootStart, searchStart);
  root = replaceExactlyOnce(
    root,
    'const key = position.hash;',
    'const key = position.hash;\n    this.debugRootOrder[depth] = [];\n    this.debugRootScores[depth] = [];',
    'root arrays'
  );
  root = replaceExactlyOnce(
    root,
    'const move = rootMoves[index];',
    'const move = rootMoves[index];\n      this.debugRootOrder[depth].push(ChessPositionX88.moveToUci(move));',
    'root move order'
  );
  root = replaceExactlyOnce(
    root,
    'if (score > bestScore) {',
    'this.debugRootScores[depth].push({ uci: ChessPositionX88.moveToUci(move), score });\n      if (score > bestScore) {',
    'root move scores'
  );
  source = source.slice(0, rootStart) + root + source.slice(searchStart);

  source = replaceExactlyOnce(
    source,
    'this.bestScore = result.score;',
    'this.bestScore = result.score;\n        this.debugIterations.push({ depth, uci: result.move >= 0 ? ChessPositionX88.moveToUci(result.move) : null, score: result.score, nodes: this.nodes });',
    'iteration trace'
  );

  if (variant.includes('noLMP')) {
    const lmpPattern = /const considerLMP = !inCheck && !pvNode && quiet && movingType !== X88\.KING && move !== ttMove\s*&& bestScore <= originalAlpha && bestScore > -MATE \+ MAX_PLY\s*&& depth <= 3 && index >= lmpThreshold;/;
    if (!lmpPattern.test(source)) throw new Error('Could not find LMP expression');
    source = source.replace(lmpPattern, 'const considerLMP = false;');
  }
  if (variant.includes('noLMR')) {
    source = replaceExactlyOnce(source, reductionBlock + '\n        if (reduction) this.debugLmrReductions += 1;',
      'const reduction = 0;', 'disable LMR');
  }
  if (variant.includes('noNull')) {
    source = replaceExactlyOnce(
      source,
      'if (allowNull && depth >= 3 && !inCheck && this.hasNullMoveMaterial(position)) {',
      'if (false) {',
      'disable null move'
    );
  }
  return source;
}

function loadEngine(source, label) {
  const context = vm.createContext({ console, performance, Date, Math, Map, Set, Object, Array, Number, String, Boolean, Error, Infinity, NaN });
  vm.runInContext(
    source + '\n;globalThis.__bench = { ChessPositionX88, ChessSearchEngineX88 };',
    context,
    { timeout: 10000, filename: label + '.js' }
  );
  return context.__bench;
}

const html = fs.readFileSync(HTML, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('V31 engine-source script not found');
const originalSource = match[1];
const encoded = fs.readFileSync(POSITIONS, 'utf8').trim();
const allPositions = JSON.parse(zlib.gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'));
const positions = allPositions.filter(item => targetIds.has(item.id));
if (positions.length !== targetIds.size) {
  throw new Error('Expected ' + targetIds.size + ' target positions, found ' + positions.length);
}
fs.mkdirSync(OUT, { recursive: true });

const variants = ['baseline', 'noLMP', 'noLMR', 'noNull', 'noLMR_noLMP', 'noNull_noLMP'];
const results = [];
for (const variant of variants) {
  const source = buildInstrumentedSource(originalSource, variant);
  const api = loadEngine(source, 'V31-' + variant);
  console.log('\n=== ' + variant + ' ===');
  for (let i = 0; i < positions.length; i++) {
    const item = positions[i];
    const position = new api.ChessPositionX88(item.fen_before);
    const engine = new api.ChessSearchEngineX88(0, DEPTH);
    const result = engine.search(position);
    const sfMove = sfBest[item.id];
    const order = engine.debugRootOrder[DEPTH] || [];
    const scores = engine.debugRootScores[DEPTH] || [];
    const sfIndex = order.indexOf(sfMove);
    const resultIndex = order.indexOf(result.uci);
    const row = {
      id: item.id,
      game: item.game,
      engineInGame: item.engine,
      sideToMove: item.color,
      ply: item.ply,
      originalGameMove: item.move,
      variant,
      depth: result.depth,
      engineMove: result.uci,
      engineScore: result.score,
      stockfishBestMove: sfMove,
      matchesStockfishTop: result.uci === sfMove,
      stockfishMoveRootIndex: sfIndex,
      engineMoveRootIndex: resultIndex,
      stockfishRootMoveScore: scores.find(x => x.uci === sfMove)?.score ?? null,
      nodes: result.nodes,
      timeMs: result.timeMs,
      lmpSkips: engine.debugLmpSkips,
      lmrReductions: engine.debugLmrReductions,
      nullMoveCutoffs: engine.debugNullCutoffs,
      iterationMoves: engine.debugIterations,
      rootOrderAtTargetDepth: order,
      rootScoresAtTargetDepth: scores
    };
    results.push(row);
    if ((i + 1) % 5 === 0 || i + 1 === positions.length) {
      console.log('Compared ' + (i + 1) + '/' + positions.length + ' positions');
    }
  }
}

const summary = variants.map(variant => {
  const rows = results.filter(r => r.variant === variant);
  return {
    variant,
    positions: rows.length,
    stockfishTopMoveMatches: rows.filter(r => r.matchesStockfishTop).length,
    forcedMateCasesInSet: rows.filter(r => ['g02-p108-baseline','g05-p078-aspiration','g07-p104-aspiration','g08-p112-baseline','g12-p070-baseline','g13-p051-baseline','g13-p053-baseline','g13-p055-baseline','g15-p054-aspiration','g18-p063-aspiration'].includes(r.id)).length,
    lmpSkips: rows.reduce((n,r)=>n+r.lmpSkips,0),
    lmrReductions: rows.reduce((n,r)=>n+r.lmrReductions,0),
    nullMoveCutoffs: rows.reduce((n,r)=>n+r.nullMoveCutoffs,0),
    totalNodes: rows.reduce((n,r)=>n+r.nodes,0),
    totalTimeMs: Number(rows.reduce((n,r)=>n+r.timeMs,0).toFixed(1)),
    changedFromBaseline: rows.filter(r => {
      const b = results.find(x => x.variant === 'baseline' && x.id === r.id);
      return b && r.engineMove !== b.engineMove;
    }).length
  };
});
fs.writeFileSync(OUT + '/results.json', JSON.stringify(results, null, 2) + '\n');
fs.writeFileSync(OUT + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
const columns = ['id','variant','engineMove','engineScore','stockfishBestMove','matchesStockfishTop','stockfishMoveRootIndex','engineMoveRootIndex','stockfishRootMoveScore','nodes','timeMs','lmpSkips','lmrReductions','nullMoveCutoffs','iterationMoves'];
const quote = value => '"' + String(value ?? '').replaceAll('"','""') + '"';
fs.writeFileSync(OUT + '/summary.csv', [
  columns.join(','),
  ...results.map(r => columns.map(k => quote(typeof r[k] === 'object' ? JSON.stringify(r[k]) : r[k])).join(','))
].join('\n') + '\n');
console.log('\n=== SUMMARY ===\n' + JSON.stringify(summary, null, 2));

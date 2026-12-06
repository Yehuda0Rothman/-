import fs from 'node:fs';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const [stockfishPath] = process.argv.slice(2);
if (!stockfishPath) throw new Error('Usage: node bench-root-ordering.mjs <stockfish>');
const DEPTH = Number(process.env.DEPTH || 5);
const NODES = Number(process.env.NODES || 300000);
if (!Number.isInteger(DEPTH) || DEPTH < 1 || DEPTH > 12) throw new Error('Invalid depth');
if (!Number.isInteger(NODES) || NODES < 10000) throw new Error('Invalid Stockfish nodes');

const HTML_PATH = 'chess-v31/AI-STANDALONE-CHESS-V31-PONDER-ONLINE.html';
const POSITIONS_PATH = 'chess-v31/engine-benchmarks/critical-min.json.gz.b64';
const OUTPUT_DIR = 'v31-root-order-results';

function replaceOnce(source, search, replacement, label) {
  const count = source.split(search).length - 1;
  if (count !== 1) throw new Error(label + ': expected one match, found ' + count);
  return source.replace(search, replacement);
}

function makeRootScoreCandidate(source) {
  source = replaceOnce(
    source,
    'this.pathCounts = new Map();',
    'this.pathCounts = new Map();\n    this.rootScoreHistory = new Map();\n    this.rootOrderSnapshots = [];',
    'constructor root score history'
  );

  const rootStart = source.indexOf('  searchRoot(position, rootMoves, depth) {');
  const searchStart = source.indexOf('  search(position', rootStart);
  if (rootStart < 0 || searchStart < 0) throw new Error('Could not isolate searchRoot');

  let root = source.slice(rootStart, searchStart);
  root = replaceOnce(
    root,
    'const key = position.hash;',
    'const key = position.hash;\n    this.currentRootScores = new Map();',
    'root score map'
  );
  root = replaceOnce(
    root,
    'if (score > bestScore) {',
    'this.currentRootScores.set(move, score);\n      if (score > bestScore) {',
    'record root move score'
  );
  source = source.slice(0, rootStart) + root + source.slice(searchStart);

  const orderLine = 'this.orderMoves(position, rootMoves, this.ttMove[position.hash & this.ttMask], 0);';
  const orderReplacement = [
    orderLine,
    '        // Use the previous completed iteration as the root principal-variation ordering.',
    '        if (this.rootScoreHistory.size) {',
    '          const previousScores = this.rootScoreHistory;',
    '          rootMoves.sort((a, b) => {',
    '            const scoreA = previousScores.get(a), scoreB = previousScores.get(b);',
    '            if (scoreA === undefined) return scoreB === undefined ? 0 : 1;',
    '            if (scoreB === undefined) return -1;',
    '            return scoreB - scoreA;',
    '          });',
    '          this.rootOrderSnapshots.push({',
    '            depth,',
    '            topMoves: rootMoves.slice(0, 8).map(move => ChessPositionX88.moveToUci(move))',
    '          });',
    '        }'
  ].join('\n');
  source = replaceOnce(source, orderLine, orderReplacement, 'root iteration ordering');

  const resultLine = 'const result = this.searchRoot(position, rootMoves, depth);';
  source = replaceOnce(
    source,
    resultLine,
    resultLine + '\n        this.rootScoreHistory = new Map(this.currentRootScores);',
    'save previous iteration scores'
  );
  return source;
}

function loadEngine(source, label) {
  const context = vm.createContext({
    console, performance, Date, Math, Map, Set, Object, Array, Number,
    String, Boolean, Error, Infinity, NaN
  });
  vm.runInContext(
    source + '\n;globalThis.__bench = { ChessPositionX88, ChessSearchEngineX88 };',
    context,
    { timeout: 10000, filename: label + '.js' }
  );
  return context.__bench;
}

class UCIStockfish {
  constructor(binary) {
    this.proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.lines = readline.createInterface({ input: this.proc.stdout });
    this.waiters = [];
    this.currentLines = [];
    this.lines.on('line', line => {
      if (line.startsWith('info ')) this.currentLines.push(line);
      for (const waiter of [...this.waiters]) {
        if (waiter.test(line)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(line);
        }
      }
    });
    this.proc.on('exit', code => {
      for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('Stockfish exited (' + code + ')'));
    });
  }
  send(line) { this.proc.stdin.write(line + '\n'); }
  wait(test, timeoutMs = 180000) {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve: line => { clearTimeout(timer); resolve(line); }, reject };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(x => x !== waiter);
        reject(new Error('Stockfish timeout'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }
  async init() {
    const uci = this.wait(line => line === 'uciok', 30000);
    this.send('uci');
    await uci;
    this.send('setoption name Threads value 1');
    this.send('setoption name Hash value 512');
    this.send('setoption name MultiPV value 1');
    const ready = this.wait(line => line === 'readyok', 30000);
    this.send('isready');
    await ready;
  }
  async evaluate(fen) {
    this.currentLines = [];
    const done = this.wait(line => line.startsWith('bestmove '));
    this.send('ucinewgame');
    this.send('position fen ' + fen);
    this.send('go nodes ' + NODES);
    const bestLine = await done;
    const parsed = this.currentLines.map(line => {
      const depth = line.match(/\bdepth (\d+)/);
      const score = line.match(/\bscore (cp|mate) (-?\d+)/);
      const pv = line.match(/\bpv (.+)$/);
      if (!depth || !score || !pv || /\b(lowerbound|upperbound)\b/.test(line)) return null;
      return {
        depth: Number(depth[1]),
        type: score[1],
        value: Number(score[2]),
        pv: pv[1].trim().split(/\s+/)
      };
    }).filter(Boolean);
    if (!parsed.length) throw new Error('Stockfish returned no score for ' + fen);
    const maxDepth = Math.max(...parsed.map(x => x.depth));
    const latest = parsed.filter(x => x.depth === maxDepth).at(-1);
    return { ...latest, bestmove: bestLine.split(/\s+/)[1] || null };
  }
  close() { try { this.send('quit'); } finally { this.proc.kill(); } }
}

function cpLoss(before, after) {
  if (before.type !== 'cp' || after.type !== 'cp') return null;
  return Math.max(0, before.value + after.value);
}
function newForcedMate(before, after) {
  const opponentCanMateMover = after.type === 'mate' && after.value > 0;
  const moverWasAlreadyMated = before.type === 'mate' && before.value < 0;
  return opponentCanMateMover && !moverWasAlreadyMated;
}
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Number(((sorted[mid-1] + sorted[mid]) / 2).toFixed(2));
}

const html = fs.readFileSync(HTML_PATH, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Original V31 engine source not found');
const baselineSource = match[1];
const candidateSource = makeRootScoreCandidate(baselineSource);
const engines = [
  { name: 'baseline', ...loadEngine(baselineSource, 'V31-baseline') },
  { name: 'previous-iteration-root-scores', ...loadEngine(candidateSource, 'V31-root-score-order') }
];

const encoded = fs.readFileSync(POSITIONS_PATH, 'utf8').trim();
const positions = JSON.parse(zlib.gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'));
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const sf = new UCIStockfish(stockfishPath);
await sf.init();
const sfCache = new Map();
async function judge(fen) {
  if (!sfCache.has(fen)) sfCache.set(fen, await sf.evaluate(fen));
  return sfCache.get(fen);
}

const rows = [];
for (let i = 0; i < positions.length; i++) {
  const item = positions[i];
  const before = await judge(item.fen_before);
  for (const engine of engines) {
    const position = new engine.ChessPositionX88(item.fen_before);
    const legalMoves = position.generateLegalMoves();
    const searcher = new engine.ChessSearchEngineX88(0, DEPTH);
    const start = performance.now();
    const result = searcher.search(position);
    const elapsed = Number((performance.now() - start).toFixed(2));
    if (!result.uci || !legalMoves.includes(result.move)) {
      throw new Error(engine.name + ' returned illegal move at ' + item.id);
    }
    const afterPosition = new engine.ChessPositionX88(item.fen_before);
    const moveCode = afterPosition.generateLegalMoves()
      .find(move => engine.ChessPositionX88.moveToUci(move) === result.uci);
    afterPosition.makeMove(moveCode);
    const after = await judge(afterPosition.toFEN());
    rows.push({
      id: item.id,
      game: item.game,
      engineInGame: item.engine,
      color: item.color,
      ply: item.ply,
      classification: item.classification,
      wasGameLoser: item.was_game_loser,
      originalGameMove: item.move,
      stockfishBestMove: before.bestmove,
      stockfishScoreTypeBefore: before.type,
      stockfishScoreBefore: before.value,
      engine: engine.name,
      chosenMove: result.uci,
      matchesStockfishTop: result.uci === before.bestmove,
      matchesGameMove: result.uci === item.move,
      depth: result.depth,
      nodes: result.nodes,
      engineTimeMs: elapsed,
      cplCp: cpLoss(before, after),
      forcedMateAgainstMover: after.type === 'mate' && after.value > 0,
      newlyAllowedForcedMate: newForcedMate(before, after),
      stockfishAfterType: after.type,
      stockfishAfterScore: after.value,
      rootOrderSnapshots: searcher.rootOrderSnapshots || []
    });
  }
  if ((i + 1) % 10 === 0 || i + 1 === positions.length) {
    console.log('Analyzed ' + (i + 1) + '/' + positions.length + ' critical positions; Stockfish searches=' + sfCache.size);
  }
}
sf.close();

function summarize(label) {
  const set = rows.filter(x => x.engine === label);
  const cp = set.map(x => x.cplCp).filter(Number.isFinite);
  return {
    engine: label,
    positions: set.length,
    matchesStockfishTop: set.filter(x => x.matchesStockfishTop).length,
    matchesGameMove: set.filter(x => x.matchesGameMove).length,
    cpComparisons: cp.length,
    averageCplCp: cp.length ? Number((cp.reduce((a,b)=>a+b,0)/cp.length).toFixed(2)) : null,
    medianCplCp: median(cp),
    cpl100Plus: cp.filter(x=>x>=100).length,
    cpl300Plus: cp.filter(x=>x>=300).length,
    newlyAllowedForcedMate: set.filter(x=>x.newlyAllowedForcedMate).length,
    forcedMateAgainstMover: set.filter(x=>x.forcedMateAgainstMover).length,
    averageDepth: Number((set.reduce((a,b)=>a+b.depth,0)/set.length).toFixed(2)),
    averageNodes: Math.round(set.reduce((a,b)=>a+b.nodes,0)/set.length),
    medianEngineTimeMs: median(set.map(x=>x.engineTimeMs))
  };
}
const baseline = rows.filter(x=>x.engine==='baseline');
const candidate = rows.filter(x=>x.engine==='previous-iteration-root-scores');
const byId = new Map(candidate.map(x=>[x.id,x]));
let improved = 0, worsened = 0, same = 0, changed = 0;
for (const b of baseline) {
  const c=byId.get(b.id);
  if (!c) continue;
  if (b.chosenMove!==c.chosenMove) changed++;
  if (Number.isFinite(b.cplCp) && Number.isFinite(c.cplCp)) {
    if (c.cplCp < b.cplCp) improved++;
    else if (c.cplCp > b.cplCp) worsened++;
    else same++;
  }
}
const summary = {
  source: 'Original V31 engine-source extracted read-only from the HTML',
  candidateChange: 'At root, sort moves for each new depth by the scores from the previous completed root iteration. Keep existing ordering as stable tie-break. No evaluation, pruning, or search depth changed.',
  depth: DEPTH,
  stockfishNodes: NODES,
  positions: positions.length,
  baseline: summarize('baseline'),
  candidate: summarize('previous-iteration-root-scores'),
  paired: { changedMoves: changed, cplImproved: improved, cplWorsened: worsened, cplSame: same },
  mateCases: {
    baselineNewlyAllowed: baseline.filter(x=>x.newlyAllowedForcedMate).map(x=>x.id),
    candidateNewlyAllowed: candidate.filter(x=>x.newlyAllowedForcedMate).map(x=>x.id)
  }
};
fs.writeFileSync(OUTPUT_DIR + '/results.json', JSON.stringify(rows,null,2)+'\n');
fs.writeFileSync(OUTPUT_DIR + '/summary.json', JSON.stringify(summary,null,2)+'\n');
const columns=['id','engine','chosenMove','stockfishBestMove','matchesStockfishTop','matchesGameMove','depth','nodes','engineTimeMs','cplCp','forcedMateAgainstMover','newlyAllowedForcedMate','stockfishScoreTypeBefore','stockfishScoreBefore','stockfishAfterType','stockfishAfterScore','rootOrderSnapshots'];
const q=x=>'"'+String(x??'').replaceAll('"','""')+'"';
fs.writeFileSync(OUTPUT_DIR+'/results.csv',[
  columns.join(','),
  ...rows.map(r=>columns.map(k=>q(typeof r[k]==='object'?JSON.stringify(r[k]):r[k])).join(','))
].join('\n')+'\n');
console.log('\n=== ROOT MOVE-ORDER SUMMARY ===\n'+JSON.stringify(summary,null,2));

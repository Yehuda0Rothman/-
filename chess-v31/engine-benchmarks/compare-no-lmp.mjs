import fs from 'node:fs';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const [htmlPath, positionsPath, stockfishPath, outputDir] = process.argv.slice(2);
if (!htmlPath || !positionsPath || !stockfishPath || !outputDir) {
  throw new Error('Usage: node compare-no-lmp.mjs <V31.html> <positions.gz.b64> <stockfish> <output-dir>');
}
const DEPTH = Number(process.env.DEPTH || 5);
const NODES = Number(process.env.NODES || 300000);
if (!Number.isInteger(DEPTH) || DEPTH < 1 || DEPTH > 12) throw new Error('DEPTH must be 1..12');
if (!Number.isInteger(NODES) || NODES < 10000) throw new Error('NODES must be >= 10000');

const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Could not extract V31 engine-source');
const baselineSource = match[1];

const lmpBlock = "const considerLMP = !inCheck && !pvNode && quiet && movingType !== X88.KING && move !== ttMove\n        && bestScore <= originalAlpha && bestScore > -MATE + MAX_PLY\n        && depth <= 3 && index >= lmpThreshold;";
if (baselineSource.split(lmpBlock).length !== 2) {
  throw new Error('Expected exactly one V31 LMP block; no experiment was run.');
}
const noLmpSource = baselineSource.replace(lmpBlock, 'const considerLMP = false;');

function loadEngine(source, label) {
  const context = vm.createContext({
    console, performance, Date, Math, Map, Set, Object, Array, Number,
    String, Boolean, Error, Infinity, NaN
  });
  vm.runInContext(source + '\n;globalThis.__bench = { ChessPositionX88, ChessSearchEngineX88 };',
    context, { timeout: 10000, filename: label + '.js' });
  return context.__bench;
}
const baseline = loadEngine(baselineSource, 'V31-baseline');
const noLmp = loadEngine(noLmpSource, 'V31-no-LMP');
console.log('Experiment: one change only — disable Late Move Pruning (LMP).');
console.log('Original V31 HTML is read-only; candidate code exists only in memory.');

const encoded = fs.readFileSync(positionsPath, 'utf8').trim();
const positions = JSON.parse(zlib.gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'));
fs.mkdirSync(outputDir, { recursive: true });

function search(Engine, Position, fen) {
  const position = new Position(fen);
  const engine = new Engine(0, DEPTH);
  const start = performance.now();
  const result = engine.search(position);
  return {
    uci: result.uci,
    depth: result.depth,
    nodes: result.nodes,
    timeMs: Number((performance.now() - start).toFixed(2)),
    score: result.score
  };
}

class Stockfish {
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
      for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('Stockfish exited: ' + code));
    });
  }
  send(line) { this.proc.stdin.write(line + '\n'); }
  wait(test, timeoutMs = 180000) {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve: line => { clearTimeout(timer); resolve(line); }, reject };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(x => x !== waiter);
        reject(new Error('Stockfish UCI timeout'));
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
  async analyze(fen, move = null) {
    this.currentLines = [];
    const done = this.wait(line => line.startsWith('bestmove '));
    this.send('ucinewgame');
    this.send('position fen ' + fen + (move ? ' moves ' + move : ''));
    this.send('go nodes ' + NODES);
    const bestLine = await done;
    const parsed = this.currentLines.map(line => {
      const depth = line.match(/\bdepth (\d+)/);
      const score = line.match(/\bscore (cp|mate) (-?\d+)/);
      const pv = line.match(/\bpv (.+)$/);
      if (!depth || !score || !pv || /\b(lowerbound|upperbound)\b/.test(line)) return null;
      return {
        depth: Number(depth[1]),
        scoreType: score[1],
        score: Number(score[2]),
        pv: pv[1].trim().split(/\s+/)
      };
    }).filter(Boolean);
    if (!parsed.length) throw new Error('Stockfish returned no usable info for ' + fen);
    const maxDepth = Math.max(...parsed.map(x => x.depth));
    const latest = parsed.filter(x => x.depth === maxDepth).at(-1);
    return {
      bestmove: bestLine.split(/\s+/)[1] || null,
      depth: maxDepth,
      scoreType: latest.scoreType,
      score: latest.score,
      pv: latest.pv
    };
  }
  close() { try { this.send('quit'); } finally { this.proc.kill(); } }
}

const sf = new Stockfish(stockfishPath);
await sf.init();
const sfCache = new Map();
async function sfAnalyze(fen, move = null) {
  const key = fen + (move ? ' moves ' + move : '');
  if (!sfCache.has(key)) sfCache.set(key, await sf.analyze(fen, move));
  return sfCache.get(key);
}
function cpl(before, after) {
  if (before.scoreType !== 'cp' || after.scoreType !== 'cp') return null;
  return Math.max(0, before.score + after.score);
}
function newlyAllowsMate(before, after) {
  const opponentMatesMover = after.scoreType === 'mate' && after.score > 0;
  const moverWasAlreadyMated = before.scoreType === 'mate' && before.score < 0;
  return opponentMatesMover && !moverWasAlreadyMated;
}
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Number(((sorted[mid-1] + sorted[mid]) / 2).toFixed(2));
}
function stats(rows, prefix) {
  const cp = rows.map(x => x[prefix + 'Cpl']).filter(Number.isFinite);
  const nodes = rows.map(x => x[prefix + 'Nodes']);
  const times = rows.map(x => x[prefix + 'Ms']);
  return {
    cpPositions: cp.length,
    averageCpl: cp.length ? Number((cp.reduce((a,b)=>a+b,0)/cp.length).toFixed(2)) : null,
    medianCpl: median(cp),
    cpl100Plus: cp.filter(x=>x>=100).length,
    cpl300Plus: cp.filter(x=>x>=300).length,
    forcedMateAgainstEngineAfterMove: rows.filter(x=>x[prefix + 'MateAfter']).length,
    newlyAllowedForcedMate: rows.filter(x=>x[prefix + 'NewMate']).length,
    averageNodes: Math.round(nodes.reduce((a,b)=>a+b,0)/Math.max(1,nodes.length)),
    medianTimeMs: median(times)
  };
}

const rows = [];
for (let i = 0; i < positions.length; i++) {
  const item = positions[i];
  const b = search(baseline.ChessSearchEngineX88, baseline.ChessPositionX88, item.fen_before);
  const n = search(noLmp.ChessSearchEngineX88, noLmp.ChessPositionX88, item.fen_before);
  if (!b.uci || !n.uci) throw new Error('Engine returned no move at ' + item.id);

  const sfBefore = await sfAnalyze(item.fen_before);
  const sfBaselineAfter = await sfAnalyze(item.fen_before, b.uci);
  const sfNoLmpAfter = await sfAnalyze(item.fen_before, n.uci);
  const baselineCpl = cpl(sfBefore, sfBaselineAfter);
  const noLmpCpl = cpl(sfBefore, sfNoLmpAfter);

  rows.push({
    id: item.id,
    game: item.game,
    engineInGame: item.engine,
    color: item.color,
    ply: item.ply,
    category: item.classification,
    wasGameLoser: item.was_game_loser,
    originalGameMove: item.move,
    stockfishBestMove: sfBefore.bestmove,
    stockfishBeforeType: sfBefore.scoreType,
    stockfishBeforeScore: sfBefore.score,
    baselineMove: b.uci,
    noLmpMove: n.uci,
    baselineMatchesSF: b.uci === sfBefore.bestmove,
    noLmpMatchesSF: n.uci === sfBefore.bestmove,
    baselineCpl,
    noLmpCpl,
    cplImprovement: baselineCpl !== null && noLmpCpl !== null
      ? Number((baselineCpl - noLmpCpl).toFixed(2)) : null,
    baselineMateAfter: sfBaselineAfter.scoreType === 'mate' && sfBaselineAfter.score > 0,
    noLmpMateAfter: sfNoLmpAfter.scoreType === 'mate' && sfNoLmpAfter.score > 0,
    baselineNewMate: newlyAllowsMate(sfBefore, sfBaselineAfter),
    noLmpNewMate: newlyAllowsMate(sfBefore, sfNoLmpAfter),
    baselineNodes: b.nodes,
    noLmpNodes: n.nodes,
    baselineMs: b.timeMs,
    noLmpMs: n.timeMs,
    sfBaselineAfter,
    sfNoLmpAfter,
    baselineScore: b.score,
    noLmpScore: n.score
  });
  if ((i + 1) % 5 === 0 || i + 1 === positions.length) {
    console.log('Compared ' + (i + 1) + '/' + positions.length + ' positions; Stockfish searches=' + sfCache.size);
  }
}
sf.close();

const summary = {
  experiment: 'V31 baseline vs identical V31 with LMP disabled',
  referenceEngine: 'Stockfish 19',
  depth: DEPTH,
  stockfishNodesPerPosition: NODES,
  positions: rows.length,
  baseline: stats(rows, 'baseline'),
  noLmp: stats(rows, 'noLmp'),
  changedMoveCount: rows.filter(x => x.baselineMove !== x.noLmpMove).length,
  baselineStockfishTopMoveMatches: rows.filter(x => x.baselineMatchesSF).length,
  noLmpStockfishTopMoveMatches: rows.filter(x => x.noLmpMatchesSF).length,
  improvedByAtLeast100Cp: rows.filter(x => x.cplImprovement !== null && x.cplImprovement >= 100).length,
  worsenedByAtLeast100Cp: rows.filter(x => x.cplImprovement !== null && x.cplImprovement <= -100).length,
  mateScoresExcludedFromCpl: true,
  note: 'CPL averages include only positions where Stockfish returned cp scores both before and after the move. Mate results are kept separate.'
};
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
fs.writeFileSync(outputDir + '/results.json', JSON.stringify(rows, null, 2) + '\n');
const columns = Object.keys(rows[0] || {});
const quote = x => '"' + String(x ?? '').replaceAll('"','""') + '"';
fs.writeFileSync(outputDir + '/results.csv',
  [columns, ...rows.map(r => columns.map(k => r[k]))].map(row => row.map(quote).join(',')).join('\n') + '\n');
console.log('\n=== SUMMARY ===\n' + JSON.stringify(summary, null, 2));

import fs from 'node:fs';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const [htmlPath, positionsPath, stockfishPath, outputDir] = process.argv.slice(2);
if (!htmlPath || !positionsPath || !stockfishPath || !outputDir) {
  throw new Error('Usage: node compare-king-safety.mjs <V31.html> <positions.gz.b64> <stockfish> <output-dir>');
}
const DEPTH = Number(process.env.DEPTH || 5);
const NODES = Number(process.env.NODES || 300000);
if (!Number.isInteger(DEPTH) || DEPTH < 1 || DEPTH > 12) throw new Error('DEPTH must be 1..12');
if (!Number.isInteger(NODES) || NODES < 10000) throw new Error('NODES must be >= 10000');

const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Could not extract V31 engine-source');
const originalSource = match[1];
const evalEnd = '    return position.turn === 0 ? score : -score;';
if (originalSource.split(evalEnd).length !== 2) {
  throw new Error('Expected exactly one evaluate() return line; no experiment was run.');
}

function withKingSafety(weight) {
  const patch = [
    '    // Experimental king safety: penalize attacked squares adjacent to each king.',
    '    // Test-only heuristic; the original V31 file is never edited.',
    '    if (nonPawnMaterial >= 1500) {',
    '      for (let side = 0; side < 2; side += 1) {',
    '        const kingSquare = kingSquares[side];',
    '        let attackedKingZoneSquares = 0;',
    '        for (const step of KING_STEPS) {',
    '          const target = kingSquare + step;',
    '          if (isBoardSquare(target) && position.isSquareAttacked(target, side ^ 1)) {',
    '            attackedKingZoneSquares += 1;',
    '          }',
    '        }',
    '        score += (side === 0 ? -1 : 1) * attackedKingZoneSquares * ' + weight + ';',
    '      }',
    '    }',
    evalEnd
  ].join('\n');
  return originalSource.replace(evalEnd, patch);
}
const variants = [
  { id: 'baseline', label: 'Original V31', weight: 0, source: originalSource },
  { id: 'king_safety_25', label: 'King-zone penalty 25 cp per attacked square', weight: 25, source: withKingSafety(25) },
  { id: 'king_safety_50', label: 'King-zone penalty 50 cp per attacked square', weight: 50, source: withKingSafety(50) },
  { id: 'king_safety_75', label: 'King-zone penalty 75 cp per attacked square', weight: 75, source: withKingSafety(75) }
];

function loadEngine(source, label) {
  const context = vm.createContext({
    console, performance, Date, Math, Map, Set, Object, Array, Number,
    String, Boolean, Error, Infinity, NaN
  });
  vm.runInContext(source + '\n;globalThis.__bench = { ChessPositionX88, ChessSearchEngineX88 };',
    context, { timeout: 10000, filename: label + '.js' });
  return context.__bench;
}
for (const variant of variants) variant.engine = loadEngine(variant.source, variant.id);
console.log('Experiment: V31 king-zone safety weights 0 / 25 / 50 / 75 cp.');
console.log('The candidates are created in memory only. Original V31 HTML is read-only.');

const encoded = fs.readFileSync(positionsPath, 'utf8').trim();
const positions = JSON.parse(zlib.gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'));
if (positions.length !== 73) throw new Error('Expected 73 critical positions; got ' + positions.length);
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
      return { depth: Number(depth[1]), scoreType: score[1], score: Number(score[2]), pv: pv[1].trim().split(/\s+/) };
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
function summarize(rows, id) {
  const cpls = rows.map(x => x[id + 'Cpl']).filter(Number.isFinite);
  return {
    cpPositions: cpls.length,
    averageCpl: cpls.length ? Number((cpls.reduce((a,b)=>a+b,0)/cpls.length).toFixed(2)) : null,
    medianCpl: median(cpls),
    cpl100Plus: cpls.filter(x=>x>=100).length,
    cpl300Plus: cpls.filter(x=>x>=300).length,
    forcedMateAgainstEngineAfterMove: rows.filter(x=>x[id + 'MateAfter']).length,
    newlyAllowedForcedMate: rows.filter(x=>x[id + 'NewMate']).length,
    matchesStockfishTopMove: rows.filter(x=>x[id + 'MatchesSF']).length,
    averageDepth: Number((rows.reduce((s,x)=>s+x[id + 'Depth'],0)/rows.length).toFixed(2)),
    averageNodes: Math.round(rows.reduce((s,x)=>s+x[id + 'Nodes'],0)/rows.length),
    medianTimeMs: median(rows.map(x=>x[id + 'Ms']))
  };
}

const rows = [];
try {
  for (let i = 0; i < positions.length; i++) {
    const item = positions[i];
    const sfBefore = await sfAnalyze(item.fen_before);
    const row = {
      id: item.id, game: item.game, engineInGame: item.engine, color: item.color,
      ply: item.ply, category: item.classification, wasGameLoser: item.was_game_loser,
      originalGameMove: item.move, stockfishBestMove: sfBefore.bestmove,
      stockfishBeforeType: sfBefore.scoreType, stockfishBeforeScore: sfBefore.score
    };
    for (const variant of variants) {
      const result = search(
        variant.engine.ChessSearchEngineX88,
        variant.engine.ChessPositionX88,
        item.fen_before
      );
      if (!result.uci) throw new Error(variant.id + ' returned no move at ' + item.id);
      const sfAfter = await sfAnalyze(item.fen_before, result.uci);
      row[variant.id + 'Move'] = result.uci;
      row[variant.id + 'MatchesSF'] = result.uci === sfBefore.bestmove;
      row[variant.id + 'Cpl'] = cpl(sfBefore, sfAfter);
      row[variant.id + 'MateAfter'] = sfAfter.scoreType === 'mate' && sfAfter.score > 0;
      row[variant.id + 'NewMate'] = newlyAllowsMate(sfBefore, sfAfter);
      row[variant.id + 'Depth'] = result.depth;
      row[variant.id + 'Nodes'] = result.nodes;
      row[variant.id + 'Ms'] = result.timeMs;
      row[variant.id + 'EngineScore'] = result.score;
      row[variant.id + 'StockfishAfterType'] = sfAfter.scoreType;
      row[variant.id + 'StockfishAfterScore'] = sfAfter.score;
    }
    rows.push(row);
    if ((i + 1) % 5 === 0 || i + 1 === positions.length) {
      console.log('Compared ' + (i + 1) + '/' + positions.length + ' positions; Stockfish unique searches=' + sfCache.size);
    }
  }
} finally {
  sf.close();
}

const summary = {
  experiment: 'V31 king-zone safety evaluation ablation',
  referenceEngine: 'Stockfish 19',
  depth: DEPTH,
  stockfishNodesPerAnalysis: NODES,
  positions: rows.length,
  variants: Object.fromEntries(variants.map(v => [v.id, {
    label: v.label,
    weightCpPerAttackedKingZoneSquare: v.weight,
    ...summarize(rows, v.id)
  }])),
  mateScoresExcludedFromCpl: true,
  note: 'CPL includes only positions where Stockfish returned cp scores both before and after. Mate results are reported separately. Candidate king-safety code is injected in memory; original V31 HTML remains unchanged.'
};
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
fs.writeFileSync(outputDir + '/results.json', JSON.stringify(rows, null, 2) + '\n');
const columns = Object.keys(rows[0] || {});
const quote = x => '"' + String(x ?? '').replaceAll('"','""') + '"';
fs.writeFileSync(outputDir + '/results.csv',
  [columns, ...rows.map(r => columns.map(k => r[k]))].map(row => row.map(quote).join(',')).join('\n') + '\n');
console.log('\n=== SUMMARY ===\n' + JSON.stringify(summary, null, 2));

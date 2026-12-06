import fs from 'node:fs';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';
import zlib from 'node:zlib';

const [htmlPath, candidatePath, stockfishPath, outputPath, ...rest] = process.argv.slice(2);
if (!htmlPath || !candidatePath || !stockfishPath || !outputPath) {
  throw new Error('Usage: node bench-critical.mjs <V31.html> <candidate.js> <stockfish> <output.csv> [times] [repeats] [judgeNodes]');
}
const times = (rest[0] || '250,500,1000').split(',').map(Number);
const repeats = Number(rest[1] || 1);
const judgeNodes = Number(rest[2] || 300000);
if (!times.length || times.some(n => !Number.isInteger(n) || n < 1 || n > 10000)) throw new Error('Invalid search times');
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) throw new Error('Repeats must be 1..20');
if (!Number.isInteger(judgeNodes) || judgeNodes < 1000) throw new Error('judgeNodes must be >= 1000');

const encoded = fs.readFileSync(new URL('./critical-min.json.gz.b64', import.meta.url), 'utf8').trim();
const positions = JSON.parse(zlib.gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'));
const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Could not extract #engine-source from original V31 HTML');
const baselineSource = match[1];
const candidateSource = fs.readFileSync(candidatePath, 'utf8');

function loadEngine(source, label) {
  const context = vm.createContext({
    console, performance, Date, Math, Map, Set, Object, Array, Number,
    String, Boolean, Error, Infinity, NaN
  });
  vm.runInContext(source + '\n;globalThis.__bench = { ChessPositionX88, ChessSearchEngineX88 };',
    context, { timeout: 10000, filename: label + '.js' });
  return context.__bench;
}
const engines = [
  { label: 'baseline', ...loadEngine(baselineSource, 'V31-baseline') },
  { label: 'candidate', ...loadEngine(candidateSource, 'V31-quiet-checks') }
];

class UCIStockfish {
  constructor(binary) {
    this.proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.lines = readline.createInterface({ input: this.proc.stdout });
    this.waiters = [];
    this.lastInfo = null;
    this.lines.on('line', line => {
      if (line.startsWith('info ')) {
        const depth = line.match(/\bdepth (\d+)/);
        const score = line.match(/\bscore (cp|mate) (-?\d+)/);
        const pv = line.match(/\bpv (.+)$/);
        if (depth && score && pv && !/\b(lowerbound|upperbound)\b/.test(line)) {
          const record = {
            depth: Number(depth[1]),
            type: score[1],
            value: Number(score[2]),
            pv: pv[1].trim()
          };
          if (!this.lastInfo || record.depth >= this.lastInfo.depth) this.lastInfo = record;
        }
      }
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
  wait(test, timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const waiter = {
        test,
        resolve: line => { clearTimeout(timer); resolve(line); },
        reject
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(item => item !== waiter);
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
    this.send('setoption name Hash value 256');
    this.send('setoption name MultiPV value 1');
    const ready = this.wait(line => line === 'readyok', 30000);
    this.send('isready');
    await ready;
  }
  async evalFen(fen, nodes) {
    this.lastInfo = null;
    const ready = this.wait(line => line === 'readyok', 30000);
    this.send('ucinewgame');
    this.send('isready');
    await ready;
    this.send('position fen ' + fen);
    const done = this.wait(line => line.startsWith('bestmove '), 120000);
    this.send('go nodes ' + nodes);
    const bestLine = await done;
    if (!this.lastInfo) throw new Error('Stockfish returned no evaluation for FEN: ' + fen);
    return {
      ...this.lastInfo,
      bestmove: bestLine.split(/\s+/)[1] || null
    };
  }
  close() {
    try { this.send('quit'); } catch {}
    try { this.proc.kill(); } catch {}
  }
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Number(((sorted[mid-1] + sorted[mid]) / 2).toFixed(2));
}
function summarize(rows) {
  const result = {};
  for (const ms of times) {
    result[ms] = {};
    for (const label of ['baseline', 'candidate']) {
      const set = rows.filter(r => r.timeMs === ms && r.engine === label);
      const cp = set.map(r => r.cplCp).filter(Number.isFinite);
      result[ms][label] = {
        positions: set.length,
        cpComparisons: cp.length,
        averageCplCp: cp.length ? Number((cp.reduce((a,b)=>a+b,0)/cp.length).toFixed(2)) : null,
        medianCplCp: median(cp),
        cpl100Plus: cp.filter(x => x >= 100).length,
        cpl300Plus: cp.filter(x => x >= 300).length,
        forcedMateAgainstMover: set.filter(r => r.forcedMateAgainstMover).length,
        newlyAllowedForcedMate: set.filter(r => r.newlyAllowedForcedMate).length,
        averageDepth: Number((set.reduce((a,b)=>a+b.depth,0)/Math.max(1,set.length)).toFixed(2)),
        averageNodes: Math.round(set.reduce((a,b)=>a+b.nodes,0)/Math.max(1,set.length)),
        medianEngineTimeMs: median(set.map(r=>r.engineTimeMs))
      };
    }
    const baselineRows = rows.filter(r => r.timeMs === ms && r.engine === 'baseline');
    const candidateRows = rows.filter(r => r.timeMs === ms && r.engine === 'candidate');
    const byPosition = new Map(candidateRows.map(r => [r.positionId + ':' + r.repeat, r]));
    let changedMoves = 0, improved100 = 0, worsened100 = 0;
    for (const base of baselineRows) {
      const cand = byPosition.get(base.positionId + ':' + base.repeat);
      if (!cand) continue;
      if (base.move !== cand.move) changedMoves++;
      if (Number.isFinite(base.cplCp) && Number.isFinite(cand.cplCp)) {
        if (base.cplCp - cand.cplCp >= 100) improved100++;
        if (base.cplCp - cand.cplCp <= -100) worsened100++;
      }
    }
    result[ms].comparison = { changedMoves, improvedBy100CpOrMore: improved100, worsenedBy100CpOrMore: worsened100 };
  }
  return result;
}

const sf = new UCIStockfish(stockfishPath);
const rows = [];
const sfCache = new Map();
async function judgeFen(fen) {
  if (!sfCache.has(fen)) sfCache.set(fen, await sf.evalFen(fen, judgeNodes));
  return sfCache.get(fen);
}

try {
  await sf.init();
  for (const item of positions) {
    for (const timeMs of times) {
      for (let repeat = 1; repeat <= repeats; repeat++) {
        const order = repeat % 2 ? engines : [...engines].reverse();
        for (const engine of order) {
          const position = new engine.ChessPositionX88(item.fen_before);
          const legalMoves = position.generateLegalMoves();
          const searcher = new engine.ChessSearchEngineX88(timeMs, 64);
          const started = performance.now();
          const result = searcher.search(position);
          const engineTimeMs = Number((performance.now() - started).toFixed(2));
          const move = result.uci;
          const legal = Boolean(move && legalMoves.includes(result.move));
          if (!legal) throw new Error(engine.label + ' returned an illegal or missing move at ' + item.id);

          const before = await judgeFen(item.fen_before);
          const afterPosition = new engine.ChessPositionX88(item.fen_before);
          const moveCode = afterPosition.generateLegalMoves()
            .find(code => engine.ChessPositionX88.moveToUci(code) === move);
          if (moveCode === undefined) throw new Error('Could not reconstruct ' + move + ' at ' + item.id);
          afterPosition.makeMove(moveCode);
          const after = await judgeFen(afterPosition.toFEN());

          // CPL is only defined here when Stockfish gave centipawn scores on both sides.
          // Mate distances remain in mate units and are reported separately.
          const cplCp = before.type === 'cp' && after.type === 'cp'
            ? Math.max(0, before.value + after.value) : null;
          const forcedMateAgainstMover = after.type === 'mate' && after.value > 0;
          const moverAlreadyMatedBefore = before.type === 'mate' && before.value < 0;
          const newlyAllowedForcedMate = forcedMateAgainstMover && !moverAlreadyMatedBefore;

          rows.push({
            positionId: item.id,
            category: item.classification || [],
            game: item.game,
            engineInOriginalGame: item.engine,
            color: item.color,
            ply: item.ply,
            wasOriginalGameLoser: item.was_game_loser,
            timeMs,
            repeat,
            engine: engine.label,
            move,
            depth: result.depth,
            nodes: result.nodes,
            engineTimeMs,
            stockfishBestMoveBefore: before.bestmove,
            stockfishBeforeType: before.type,
            stockfishBeforeScore: before.value,
            stockfishAfterType: after.type,
            stockfishAfterScore: after.value,
            stockfishAfterPv: after.pv,
            cplCp,
            forcedMateAgainstMover,
            newlyAllowedForcedMate
          });
        }
        console.log('Completed ' + item.id + ' at ' + timeMs + 'ms repeat ' + repeat);
      }
    }
  }
} finally {
  sf.close();
}

const summary = {
  benchmark: 'V31 baseline vs V31 with quiet checks in first two Quiescence plies',
  positions: positions.length,
  timesMs: times,
  repeats,
  stockfishNodesPerFEN: judgeNodes,
  stockfishUniqueFENs: sfCache.size,
  ponderIncluded: false,
  summary: summarize(rows),
  note: 'Mate scores are never converted to centipawns. CPL uses only cp/cp before-and-after evaluations.'
};
const quote = value => '"' + String(value ?? '').replaceAll('"','""') + '"';
const columns = Object.keys(rows[0] || {});
fs.writeFileSync(outputPath, [columns, ...rows.map(row => columns.map(key => row[key]))]
  .map(row => row.map(quote).join(',')).join('\n') + '\n');
fs.writeFileSync(outputPath.replace(/\.csv$/i, '') + '.summary.json', JSON.stringify(summary, null, 2) + '\n');
console.log('\n=== SUMMARY ===\n' + JSON.stringify(summary, null, 2));

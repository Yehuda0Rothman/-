import fs from 'node:fs';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const [htmlPath, candidatePath, stockfishPath, outputPath, ...rest] = process.argv.slice(2);
if (!htmlPath || !candidatePath || !stockfishPath || !outputPath) {
  console.error('Usage: node bench.mjs <V31.html> <candidate-engine.js> <stockfish> <output.csv> [times=100,250,500,1000] [repeats=3] [judgeNodes=80000]');
  process.exit(2);
}
const times = (rest[0] || '100,250,500,1000').split(',').map(Number);
const repeats = Number(rest[1] || 3);
const judgeNodes = Number(rest[2] || 80000);
if (!times.length || times.some(n => !Number.isInteger(n) || n < 1 || n > 10000)) throw new Error('Invalid search times');
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) throw new Error('Repeats must be 1–20');
if (!Number.isInteger(judgeNodes) || judgeNodes < 1000) throw new Error('judgeNodes must be at least 1000');
import zlib from 'node:zlib';
const compressedPositions = fs.readFileSync(new URL('./critical-min.json.gz.b64', import.meta.url), 'utf8').trim();
const positions = JSON.parse(zlib.gunzipSync(Buffer.from(compressedPositions, 'base64')).toString('utf8'))
  .map(item => ({ id: item.id, fen: item.fen_before }));
const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Could not extract #engine-source from the original V31 HTML');
const baselineSource = match[1];
const candidateSource = fs.readFileSync(candidatePath, 'utf8');

function loadEngine(source, label) {
  const context = vm.createContext({ console, performance, Date, Math, Map, Set, Object, Array, Number, String, Boolean, Error, Infinity, NaN });
  vm.runInContext(`${source}\n;globalThis.__bench = { ChessPositionX88, ChessSearchEngineX88 };`, context, { timeout: 10000, filename: `${label}.js` });
  return context.__bench;
}
const engines = [
  { label: 'baseline', ...loadEngine(baselineSource, 'baseline') },
  { label: 'candidate', ...loadEngine(candidateSource, 'candidate') }
];

class UCI {
  constructor(bin) {
    this.proc = spawn(bin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.lines = readline.createInterface({ input: this.proc.stdout });
    this.waiters = [];
    this.lines.on('line', line => {
      for (const w of [...this.waiters]) if (w.test(line)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(line); }
    });
  }
  send(s) { this.proc.stdin.write(s + '\n'); }
  wait(test, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters = this.waiters.filter(w => w !== waiter); reject(new Error(`Stockfish timeout waiting for ${test}`)); }, timeoutMs);
      const waiter = { test, resolve: line => { clearTimeout(timer); resolve(line); } };
      this.waiters.push(waiter);
    });
  }
  async init() { this.send('uci'); await this.wait(x => x === 'uciok'); this.send('setoption name Threads value 1'); this.send('setoption name Hash value 128'); this.send('isready'); await this.wait(x => x === 'readyok'); }
  async evalFen(fen, nodes) {
    this.lastInfo = null;
    this.send('ucinewgame');
    this.send('isready');
    await this.wait(x => x === 'readyok');
    this.send(`position fen ${fen}`);
    const done = this.wait(x => x.startsWith('bestmove '), 60000);
    this.send(`go nodes ${nodes}`);
    await done;
    const info = this.lastInfo;
    if (!info) throw new Error('Stockfish did not provide an info score');
    return info;
  }
  close() { this.send('quit'); this.proc.kill(); }
}

// Keep the latest completed root score from Stockfish's UCI stream.
const sf = new UCI(stockfishPath);
sf.lines.on('line', line => {
  const m = line.match(/\bscore (cp|mate) (-?\d+)/);
  if (m) sf.lastInfo = { type: m[1], value: Number(m[2]), line };
});
await sf.init();
const stockfishCache = new Map();
async function judgeFen(fen) {
  if (!stockfishCache.has(fen)) stockfishCache.set(fen, await sf.evalFen(fen, judgeNodes));
  return stockfishCache.get(fen);
}

function scoreToCp(s) {
  if (s.type === 'cp') return s.value;
  return Math.sign(s.value || 1) * (30000 - Math.min(1000, Math.abs(s.value)) * 10);
}
function quoteCsv(v) { return `"${String(v ?? '').replaceAll('"', '""')}"`; }
const rows = [['position','time_ms','repeat','engine','move','depth','nodes','engine_time_ms','stockfish_root_cp','stockfish_after_cp_mover','cpl','legal']];
for (const item of positions) {
  for (const timeMs of times) {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      // Same exact FEN and budget for baseline and candidate, with alternating order.
      const order = repeat % 2 ? engines : [...engines].reverse();
      for (const engine of order) {
        const position = new engine.ChessPositionX88(item.fen);
        const legalMoves = position.generateLegalMoves();
        const search = new engine.ChessSearchEngineX88(timeMs, 64);
        const result = search.search(position);
        const move = result.uci;
        const legal = Boolean(move && legalMoves.includes(result.move));
        if (!legal) {
          rows.push([item.id,timeMs,repeat,engine.label,move,result.depth,result.nodes,result.timeMs,'','','','false']);
          continue;
        }
        const rootScore = await judgeFen(item.fen);
        const rootCp = scoreToCp(rootScore);
        const after = new engine.ChessPositionX88(item.fen);
        const moveCode = after.generateLegalMoves().find(m => engine.ChessPositionX88.moveToUci(m) === move);
        after.makeMove(moveCode);
        const afterScore = await judgeFen(after.toFEN());
        // Stockfish reports from the side-to-move perspective; negate for the player who made the tested move.
        const moverScore = -scoreToCp(afterScore);
        const cpl = Math.max(0, rootCp - moverScore);
        rows.push([item.id,timeMs,repeat,engine.label,move,result.depth,result.nodes,result.timeMs,rootCp,moverScore,cpl,'true']);
        console.log(`${item.id} ${timeMs}ms r${repeat} ${engine.label}: ${move}, depth ${result.depth}, CPL ${cpl}`);
      }
    }
  }
}
sf.close();
fs.writeFileSync(outputPath, rows.map(r => r.map(quoteCsv).join(',')).join('\n') + '\n');
console.log(`Wrote ${outputPath}`);

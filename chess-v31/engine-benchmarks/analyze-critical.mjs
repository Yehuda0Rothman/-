import fs from 'node:fs';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const [compressedInput, stockfishPath, outputDir] = process.argv.slice(2);
if (!compressedInput || !stockfishPath || !outputDir) {
  console.error('Usage: node analyze-critical.mjs <gzip-base64-positions> <stockfish> <output-directory>');
  process.exit(2);
}
const NODES = Number(process.env.NODES || 300000);
const MULTIPV = Number(process.env.MULTIPV || 3);
if (!Number.isInteger(NODES) || NODES < 10000) throw new Error('NODES must be >= 10000');
if (!Number.isInteger(MULTIPV) || MULTIPV < 1 || MULTIPV > 5) throw new Error('MULTIPV must be 1..5');
const encoded = fs.readFileSync(compressedInput, 'utf8').trim();
const positions = JSON.parse(zlib.gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'));
fs.mkdirSync(outputDir, { recursive: true });

class UCIStockfish {
  constructor(binary) {
    this.proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.lines = readline.createInterface({ input: this.proc.stdout });
    this.waiters = [];
    this.currentLines = [];
    this.lines.on('line', line => {
      if (line.startsWith('info ')) this.currentLines.push(line);
      for (const waiter of [...this.waiters]) if (waiter.test(line)) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(line);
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
        this.waiters = this.waiters.filter(item => item !== waiter);
        reject(new Error('Stockfish protocol timeout'));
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
    this.send('setoption name MultiPV value ' + MULTIPV);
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
      const multi = line.match(/\bmultipv (\d+)/);
      const score = line.match(/\bscore (cp|mate) (-?\d+)/);
      const pv = line.match(/\bpv (.+)$/);
      if (!depth || !score || !pv) return null;
      return {
        depth: Number(depth[1]), seldepth: Number(line.match(/\bseldepth (\d+)/)?.[1] || 0),
        multipv: Number(multi?.[1] || 1), scoreType: score[1], score: Number(score[2]),
        nodes: Number(line.match(/\bnodes (\d+)/)?.[1] || 0), pv: pv[1].trim().split(/\s+/)
      };
    }).filter(Boolean);
    const maxDepth = parsed.reduce((max, item) => Math.max(max, item.depth), 0);
    const latest = parsed.filter(item => item.depth === maxDepth).sort((a,b) => a.multipv-b.multipv);
    return { bestmove: bestLine.split(/\s+/)[1] || null, depth: maxDepth, lines: latest };
  }
  close() { try { this.send('quit'); } finally { this.proc.kill(); } }
}

const sf = new UCIStockfish(stockfishPath);
await sf.init();
const cache = new Map();
async function getAnalysis(fen, move = null) {
  const key = fen + (move ? ' moves ' + move : '');
  if (!cache.has(key)) cache.set(key, await sf.analyze(fen, move));
  return cache.get(key);
}
const results = [];
for (let i = 0; i < positions.length; i++) {
  const item = positions[i];
  const before = await getAnalysis(item.fen_before);
  const after = await getAnalysis(item.fen_before, item.move);
  const b = before.lines[0] || null, a = after.lines[0] || null;
  let change = null;
  if (b && a && b.scoreType === 'cp' && a.scoreType === 'cp') {
    change = { beforeForMoverCp: b.score, afterForMoverCp: -a.score, lossCp: Math.max(0, b.score + a.score) };
  } else if (b && a) {
    change = {
      beforeForMover: { type: b.scoreType, value: b.score },
      afterForMover: { type: a.scoreType, value: -a.score },
      note: 'Mate distances retained in mate units; not converted to centipawns.'
    };
  }
  results.push({
    ...item,
    sfBestMove: before.bestmove,
    sfFoundSameMove: before.bestmove === item.move,
    before,
    afterActualMove: after,
    change
  });
  if ((i + 1) % 5 === 0 || i + 1 === positions.length) console.log('Analyzed ' + (i+1) + '/' + positions.length + '; unique searches ' + cache.size);
}
sf.close();
const summary = {
  referenceEngine: 'Stockfish 19', nodesPerPosition: NODES, multiPV: MULTIPV,
  criticalPositions: positions.length, uniqueSearches: cache.size,
  categories: Object.fromEntries(['possible_missed_mate','possible_allow_mate','large_position_swing'].map(c => [c,results.filter(r => r.classification.includes(c)).length])),
  matchedStockfishTopMove: results.filter(r => r.sfFoundSameMove).length,
  missedStockfishTopMove: results.filter(r => !r.sfFoundSameMove).length,
  results
};
fs.writeFileSync(outputDir + '/critical-analysis.json', JSON.stringify(summary, null, 2) + '\n');
const quote = x => '"' + String(x ?? '').replaceAll('"','""') + '"';
const header = ['id','game','engine','color','ply','move','classification','was_game_loser','old_cpl','sf_bestmove','same_as_sf','depth_before','score_type_before','score_before','pv1_before','pv2_before','pv3_before','depth_after','score_type_after','score_after','pv1_after'];
const rows = [header, ...results.map(r => {
  const b = r.before.lines[0] || {}, a = r.afterActualMove.lines[0] || {};
  return [r.id,r.game,r.engine,r.color,r.ply,r.move,r.classification.join(';'),r.was_game_loser,r.old_cpl,r.sfBestMove,r.sfFoundSameMove,r.before.depth,b.scoreType,b.score,
    r.before.lines[0]?.pv.join(' ') || '',r.before.lines[1]?.pv.join(' ') || '',r.before.lines[2]?.pv.join(' ') || '',
    r.afterActualMove.depth,a.scoreType,a.score,r.afterActualMove.lines[0]?.pv.join(' ') || ''];
})];
fs.writeFileSync(outputDir + '/critical-analysis.csv', rows.map(row => row.map(quote).join(',')).join('\n') + '\n');
console.log('Wrote results to ' + outputDir);
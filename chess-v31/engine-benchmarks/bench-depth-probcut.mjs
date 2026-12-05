import fs from 'node:fs';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const [htmlPath, stockfishPath, outputDir] = process.argv.slice(2);
if (!htmlPath || !stockfishPath || !outputDir) {
  console.error('Usage: node bench-depth-probcut.mjs <V31.html> <stockfish> <output-directory>');
  process.exit(2);
}
const DEPTHS = (process.env.DEPTHS || '4,5').split(',').map(Number);
const REPEATS = Number(process.env.REPEATS || 3);
const JUDGE_DEPTH = Number(process.env.JUDGE_DEPTH || 15);
if (!DEPTHS.length || DEPTHS.some(d => !Number.isInteger(d) || d < 1 || d > 12)) throw new Error('Invalid DEPTHS');
if (!Number.isInteger(REPEATS) || REPEATS < 1 || REPEATS > 10) throw new Error('REPEATS must be 1–10');
if (!Number.isInteger(JUDGE_DEPTH) || JUDGE_DEPTH < 1 || JUDGE_DEPTH > 30) throw new Error('Invalid JUDGE_DEPTH');

const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Could not extract #engine-source from V31');
const baselineSource = match[1];

function occurrences(source, value) {
  return source.split(value).length - 1;
}
function patchProbCut(source) {
  const constructorAnchor = 'this.pathCounts = new Map();';
  const searchAnchor = 'search(position, gameHistory = null, resume = false, preparedRootMoves = null) {\n    this.nodes = 0;';
  const moveAnchor = [
    '    const moves = position.generateLegalMoves();',
    '    if (!moves.length) return inCheck ? -MATE + ply : 0;',
    '    this.orderMoves(position, moves, ttMove, ply);'
  ].join('\n');
  for (const [label, anchor] of [
    ['constructor', constructorAnchor],
    ['search reset', searchAnchor],
    ['negamax move generation', moveAnchor]
  ]) {
    if (occurrences(source, anchor) !== 1) throw new Error('ProbCut patch expected exactly one ' + label + ' anchor');
  }

  let candidate = source.replace(
    constructorAnchor,
    constructorAnchor + '\n    this.probCutAttempts = 0;\n    this.probCutCuts = 0;'
  );
  candidate = candidate.replace(
    searchAnchor,
    searchAnchor + '\n    this.probCutAttempts = 0;\n    this.probCutCuts = 0;'
  );

  const probCutBlock = [
    '    // ProbCut ניסיוני: בצומת חיתוך בודקים מספר קטן של הכאות מבטיחות.',
    '    // קודם Quiescence בחלון צר; רק מועמד שעובר את הסף מקבל חיפוש נוסף.',
    '    if (!pvNode && !inCheck && depth >= 4 && beta < MATE - 512 && beta > -MATE + 512) {',
    '      const probCutMargin = 240;',
    '      const probCutBeta = beta + probCutMargin;',
    '      if (probCutBeta < MATE - 128) {',
    '        const tacticalMoves = moves.filter(move => this.capturedPiece(position, move) || movePromotion(move));',
    '        this.orderMoves(position, tacticalMoves, ttMove, ply);',
    '        const candidateLimit = Math.min(tacticalMoves.length, depth >= 5 ? 5 : 3);',
    '        for (let index = 0; index < candidateLimit; index += 1) {',
    '          const move = tacticalMoves[index];',
    '          this.probCutAttempts += 1;',
    '          const undo = position.makeMove(move);',
    '          const childKey = position.repetitionKey();',
    '          let pathAdded = false;',
    '          let score = -INF;',
    '          try {',
    '            this.pushPath(childKey);',
    '            pathAdded = true;',
    '            const qScore = -this.quiescence(position, -probCutBeta, -probCutBeta + 1, ply + 1);',
    '            if (qScore >= probCutBeta) {',
    '              score = -this.negamax(position, depth - 3, -probCutBeta, -probCutBeta + 1, ply + 1, true, childCheckExtensionBudget);',
    '            }',
    '          } finally {',
    '            if (pathAdded) this.popPath(childKey);',
    '            position.unmakeMove(undo);',
    '          }',
    '          if (score >= probCutBeta) {',
    '            const cutoffScore = score - probCutMargin;',
    '            this.probCutCuts += 1;',
    '            this.storeTT(key, depth, cutoffScore, originalAlpha, beta, move, ply);',
    '            return cutoffScore;',
    '          }',
    '        }',
    '      }',
    '    }',
    '    this.orderMoves(position, moves, ttMove, ply);'
  ].join('\n');

  candidate = candidate.replace(moveAnchor, [
    '    const moves = position.generateLegalMoves();',
    '    if (!moves.length) return inCheck ? -MATE + ply : 0;',
    probCutBlock
  ].join('\n'));
  return candidate;
}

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
const candidateSource = patchProbCut(baselineSource);
const candidate = loadEngine(candidateSource, 'V31-ProbCut');
console.log('Verified: V31 baseline is unchanged; candidate contains ProbCut only.');

const positionsFile = process.env.POSITIONS_FILE || 'positions.json';
const positions = JSON.parse(fs.readFileSync(new URL('./' + positionsFile, import.meta.url), 'utf8'));
if (!positions.length) throw new Error('No benchmark positions');

class Stockfish {
  constructor(binary) {
    this.proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.lines = readline.createInterface({ input: this.proc.stdout });
    this.waiters = [];
    this.lastInfo = null;
    this.lines.on('line', line => {
      if (line.startsWith('info ')) {
        const depthMatch = line.match(/\bdepth (\d+)/);
        const scoreMatch = line.match(/\bscore (cp|mate) (-?\d+)/);
        if (depthMatch && scoreMatch && !/\b(lowerbound|upperbound)\b/.test(line)) {
          const depth = Number(depthMatch[1]);
          if (!this.lastInfo || depth >= this.lastInfo.depth) {
            this.lastInfo = { depth, type: scoreMatch[1], value: Number(scoreMatch[2]), line };
          }
        }
      }
      for (const waiter of [...this.waiters]) {
        if (waiter.test(line)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(line);
        }
      }
    });
  }
  send(line) { this.proc.stdin.write(line + '\n'); }
  wait(test, timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve: line => { clearTimeout(timer); resolve(line); } };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(item => item !== waiter);
        reject(new Error('Stockfish timeout'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }
  async init() {
    const ready = this.wait(line => line === 'uciok');
    this.send('uci');
    await ready;
    this.send('setoption name Threads value 1');
    this.send('setoption name Hash value 256');
    const synced = this.wait(line => line === 'readyok');
    this.send('isready');
    await synced;
  }
  async evaluate(fen) {
    this.lastInfo = null;
    const done = this.wait(line => line.startsWith('bestmove '));
    this.send('position fen ' + fen);
    this.send('go depth ' + JUDGE_DEPTH);
    await done;
    if (!this.lastInfo) throw new Error('Stockfish returned no score for FEN: ' + fen);
    return this.lastInfo;
  }
  close() { try { this.send('quit'); } finally { this.proc.kill(); } }
}

const sf = new Stockfish(stockfishPath);
await sf.init();
const judgeCache = new Map();
async function judgeFen(fen) {
  if (!judgeCache.has(fen)) judgeCache.set(fen, await sf.evaluate(fen));
  return judgeCache.get(fen);
}
function scoreToCp(score) {
  if (score.type === 'cp') return score.value;
  return Math.sign(score.value || 1) * (30000 - Math.min(1000, Math.abs(score.value)) * 10);
}
function csvCell(value) {
  return '"' + String(value == null ? '' : value).replaceAll('"', '""') + '"';
}
function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function summarize(rows, label) {
  const data = rows.filter(row => row.engine === label && row.legal);
  const sum = key => data.reduce((total, row) => total + row[key], 0);
  return {
    searches: data.length,
    averageCpl: Number((sum('cpl') / Math.max(1, data.length)).toFixed(2)),
    medianCpl: Number(median(data.map(row => row.cpl)).toFixed(2)),
    cpl100Plus: data.filter(row => row.cpl >= 100).length,
    cpl300Plus: data.filter(row => row.cpl >= 300).length,
    averageNodes: Number((sum('nodes') / Math.max(1, data.length)).toFixed(1)),
    averageTimeMs: Number((sum('timeMs') / Math.max(1, data.length)).toFixed(2)),
    averageDepth: Number((sum('depthReached') / Math.max(1, data.length)).toFixed(2)),
    probCutAttempts: sum('probCutAttempts'),
    probCutCuts: sum('probCutCuts')
  };
}

fs.mkdirSync(outputDir, { recursive: true });
const rows = [];
const csvRows = [[
  'position','depth_limit','repeat','engine','move','depth_reached','nodes','time_ms',
  'probcut_attempts','probcut_cuts','stockfish_before_cp','stockfish_after_mover_cp','cpl','legal'
]];
for (const item of positions) {
  for (const depth of DEPTHS) {
    for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
      const engines = [
        { label: 'baseline', classes: baseline },
        { label: 'probcut', classes: candidate }
      ];
      const order = repeat % 2 ? engines : [...engines].reverse();
      for (const engine of order) {
        const position = new engine.classes.ChessPositionX88(item.fen);
        const legalMoves = position.generateLegalMoves();
        const searcher = new engine.classes.ChessSearchEngineX88(0, depth);
        const started = performance.now();
        const result = searcher.search(position);
        const measuredTime = performance.now() - started;
        const move = result.uci || '';
        const legal = Boolean(move && legalMoves.includes(result.move));
        if (!legal) throw new Error(engine.label + ' returned illegal/no move at ' + item.id);
        const rootScore = await judgeFen(item.fen);
        const rootCp = scoreToCp(rootScore);
        const after = new engine.classes.ChessPositionX88(item.fen);
        const moveCode = after.generateLegalMoves().find(m => engine.classes.ChessPositionX88.moveToUci(m) === move);
        if (moveCode == null) throw new Error('Could not replay move ' + move);
        after.makeMove(moveCode);
        const afterScore = await judgeFen(after.toFEN());
        const moverScore = -scoreToCp(afterScore);
        const cpl = Math.max(0, rootCp - moverScore);
        const row = {
          position: item.id, depthLimit: depth, repeat, engine: engine.label, move,
          depthReached: result.depth, nodes: result.nodes,
          timeMs: Number(measuredTime.toFixed(3)),
          probCutAttempts: searcher.probCutAttempts || 0,
          probCutCuts: searcher.probCutCuts || 0,
          stockfishBeforeCp: rootCp, stockfishAfterMoverCp: moverScore, cpl, legal
        };
        rows.push(row);
        csvRows.push([
          row.position,row.depthLimit,row.repeat,row.engine,row.move,row.depthReached,row.nodes,
          row.timeMs,row.probCutAttempts,row.probCutCuts,row.stockfishBeforeCp,
          row.stockfishAfterMoverCp,row.cpl,'true'
        ]);
        console.log(item.id + ' d' + depth + ' r' + repeat + ' ' + engine.label +
          ': ' + move + ', ' + result.nodes + ' nodes, ' + measuredTime.toFixed(1) +
          ' ms, CPL ' + cpl + (row.probCutCuts ? ', ProbCut cuts ' + row.probCutCuts : ''));
      }
    }
  }
}
sf.close();
const baselineSummary = summarize(rows, 'baseline');
const probcutSummary = summarize(rows, 'probcut');
const summary = {
  test: 'V31 baseline versus V31 + ProbCut',
  positions: positions.length,
  positionsFile,
  depths: DEPTHS,
  repeats: REPEATS,
  stockfishReferenceDepth: JUDGE_DEPTH,
  ponderIncluded: false,
  baseline: baselineSummary,
  probcut: probcutSummary,
  ratios: {
    nodes: Number((probcutSummary.averageNodes / Math.max(1, baselineSummary.averageNodes)).toFixed(3)),
    time: Number((probcutSummary.averageTimeMs / Math.max(0.001, baselineSummary.averageTimeMs)).toFixed(3))
  },
  note: 'Fixed-FEN screening test, not a substitute for the 24-game paired tournament. Each move is evaluated before and after by Stockfish 19 at fixed depth.'
};
fs.writeFileSync(outputDir + '/probcut-depth-screen.csv', csvRows.map(row => row.map(csvCell).join(',')).join('\n') + '\n');
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
console.log('\n=== FINAL SUMMARY ===\n' + JSON.stringify(summary, null, 2));

// The candidate is isolated from the production V31 engine source.

import fs from 'node:fs';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const [htmlPath, stockfishPath, outputDir] = process.argv.slice(2);
if (!htmlPath || !stockfishPath || !outputDir) {
  console.error('Usage: node bench-continuation-history.mjs <V31.html> <stockfish> <output-directory>');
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

function count(source, value) { return source.split(value).length - 1; }
function replaceOnce(source, oldValue, newValue, label) {
  if (count(source, oldValue) !== 1) throw new Error('Patch expected exactly one ' + label);
  return source.replace(oldValue, newValue);
}

function patchContinuationHistory(source) {
  const constructorAnchor = 'this.history = new Int16Array(2 * 128 * 128);';
  source = replaceOnce(
    source, constructorAnchor,
    constructorAnchor + '\n    // זיכרון לפי המהלך הקודם והמהלך הנוכחי; כל משבצת מומרת מ-0x88 ל-0..63.\n    this.continuationHistory = new Int16Array(768 * 768);',
    'history constructor'
  );

  const moveScoreStart = source.indexOf('  moveScore(position, move, ttMove, ply) {');
  const moveScoreEnd = source.indexOf('\n  // ממיין את המהלכים', moveScoreStart);
  if (moveScoreStart < 0 || moveScoreEnd < 0) throw new Error('Could not locate moveScore method');
  let moveScore = source.slice(moveScoreStart, moveScoreEnd);
  moveScore = replaceOnce(moveScore,
    '  moveScore(position, move, ttMove, ply) {',
    '  moveScore(position, move, ttMove, ply, previousMoveContext = -1) {',
    'moveScore signature'
  );
  moveScore = replaceOnce(moveScore,
    '    return this.history[(position.turn * 128 + from) * 128 + to];',
    '    const baseScore = this.history[(position.turn * 128 + from) * 128 + to];\n' +
    '    const continuationIndex = this.continuationHistoryIndex(position, move, previousMoveContext);\n' +
    '    return baseScore + (continuationIndex >= 0 ? this.continuationHistory[continuationIndex] : 0);',
    'quiet move score'
  );
  source = source.slice(0, moveScoreStart) + moveScore + source.slice(moveScoreEnd);

  const helperAnchor = '  // ממיין את המהלכים מהעדיפות הגבוהה לנמוכה לפני החיפוש.';
  const helper = [
    '  // מזהה את המהלך הקודם: כלי שהזיז ומשבצת היעד.',
    '  continuationMoveContext(position, move) {',
    '    const piece = position.squares[moveFrom(move)];',
    '    const to = moveTo(move);',
    '    if (piece < 1 || piece > 12) return -1;',
    '    const to64 = (to >> 4) * 8 + (to & 7);',
    '    return (piece - 1) * 64 + to64;',
    '  }',
    '',
    '  // מאתר את התא המתאים לזוג: המהלך הקודם והמהלך הנוכחי.',
    '  continuationHistoryIndex(position, move, previousMoveContext) {',
    '    if (previousMoveContext < 0 || previousMoveContext >= 768) return -1;',
    '    const piece = position.squares[moveFrom(move)];',
    '    const to = moveTo(move);',
    '    if (piece < 1 || piece > 12) return -1;',
    '    const to64 = (to >> 4) * 8 + (to & 7);',
    '    return previousMoveContext * 768 + (piece - 1) * 64 + to64;',
    '  }',
    '',
    helperAnchor
  ].join('\n');
  source = replaceOnce(source, helperAnchor, helper, 'continuation helper location');

  const orderStart = source.indexOf('  orderMoves(position, moves, ttMove, ply) {');
  const orderEnd = source.indexOf('\n  // מתגמל מהלך שקט', orderStart);
  if (orderStart < 0 || orderEnd < 0) throw new Error('Could not locate orderMoves method');
  let orderMoves = source.slice(orderStart, orderEnd);
  orderMoves = replaceOnce(orderMoves,
    '  orderMoves(position, moves, ttMove, ply) {',
    '  orderMoves(position, moves, ttMove, ply, previousMoveContext = -1) {',
    'orderMoves signature'
  );
  orderMoves = replaceOnce(orderMoves,
    'this.moveScore(position, b, ttMove, ply)',
    'this.moveScore(position, b, ttMove, ply, previousMoveContext)',
    'moveScore sort first call'
  );
  orderMoves = replaceOnce(orderMoves,
    'this.moveScore(position, a, ttMove, ply)',
    'this.moveScore(position, a, ttMove, ply, previousMoveContext)',
    'moveScore sort second call'
  );
  source = source.slice(0, orderStart) + orderMoves + source.slice(orderEnd);

  const updateStart = source.indexOf('  updateQuietHistory(side, move, depth, ply) {');
  const updateEnd = source.indexOf('\n  // בודק אם המצב קיים', updateStart);
  if (updateStart < 0 || updateEnd < 0) throw new Error('Could not locate updateQuietHistory method');
  let update = source.slice(updateStart, updateEnd);
  update = replaceOnce(update,
    '  updateQuietHistory(side, move, depth, ply) {',
    '  updateQuietHistory(position, side, move, depth, ply, previousMoveContext = -1) {',
    'updateQuietHistory signature'
  );
  const updateAnchor = '      this.history[index] + depth * depth * 12));';
  update = replaceOnce(update, updateAnchor, updateAnchor + [
    '\n    // מתגמלים גם את המהלך בהקשר של המהלך הקודם, בעדכון מוגבל.',
    '    const continuationIndex = this.continuationHistoryIndex(position, move, previousMoveContext);',
    '    if (continuationIndex >= 0) {',
    '      const entry = this.continuationHistory[continuationIndex];',
    '      const bonus = Math.min(4000, depth * depth * 8);',
    '      this.continuationHistory[continuationIndex] = Math.max(-16000, Math.min(16000,',
    '        entry + bonus - Math.trunc(entry * bonus / 16384)));',
    '    }'
  ].join('\n'), 'history update body');
  source = source.slice(0, updateStart) + update + source.slice(updateEnd);

  const qStart = source.indexOf('  quiescence(position, alpha, beta, ply, qDepth = 0) {');
  const qEnd = source.indexOf('\n  // החיפוש הראשי:', qStart);
  if (qStart < 0 || qEnd < 0) throw new Error('Could not locate quiescence method');
  let q = source.slice(qStart, qEnd);
  q = replaceOnce(q,
    '  quiescence(position, alpha, beta, ply, qDepth = 0) {',
    '  quiescence(position, alpha, beta, ply, qDepth = 0, previousMoveContext = -1) {',
    'quiescence signature'
  );
  q = replaceOnce(q,
    'position.generateLegalMoves(!inCheck), -1, ply);',
    'position.generateLegalMoves(!inCheck), -1, ply, previousMoveContext);',
    'quiescence move ordering'
  );
  q = replaceOnce(q,
    '      const undo = position.makeMove(move);',
    '      const nextMoveContext = this.continuationMoveContext(position, move);\n      const undo = position.makeMove(move);',
    'quiescence next move context'
  );
  q = replaceOnce(q,
    'this.quiescence(position, -beta, -alpha, ply + 1, qDepth + 1);',
    'this.quiescence(position, -beta, -alpha, ply + 1, qDepth + 1, nextMoveContext);',
    'quiescence recursive call'
  );
  source = source.slice(0, qStart) + q + source.slice(qEnd);

  const nStart = source.indexOf('  negamax(position, depth, alpha, beta, ply, allowNull = true, checkExtensionBudget = 1) {');
  const nEnd = source.indexOf('\n  // חיפוש מהשורש', nStart);
  if (nStart < 0 || nEnd < 0) throw new Error('Could not locate negamax method');
  let negamax = source.slice(nStart, nEnd);
  negamax = replaceOnce(negamax,
    '  negamax(position, depth, alpha, beta, ply, allowNull = true, checkExtensionBudget = 1) {',
    '  negamax(position, depth, alpha, beta, ply, allowNull = true, checkExtensionBudget = 1, previousMoveContext = -1) {',
    'negamax signature'
  );
  negamax = replaceOnce(negamax,
    'this.quiescence(position, alpha, beta, ply);',
    'this.quiescence(position, alpha, beta, ply, 0, previousMoveContext);',
    'negamax to qsearch'
  );
  negamax = replaceOnce(negamax,
    '-beta + 1, ply + 1, false, childCheckExtensionBudget);',
    '-beta + 1, ply + 1, false, childCheckExtensionBudget, -1);',
    'null move reset'
  );
  negamax = replaceOnce(negamax,
    'this.orderMoves(position, moves, ttMove, ply);',
    'this.orderMoves(position, moves, ttMove, ply, previousMoveContext);',
    'negamax move ordering'
  );
  negamax = replaceOnce(negamax,
    '      const side = position.turn;',
    '      const side = position.turn;\n      const nextMoveContext = this.continuationMoveContext(position, move);',
    'negamax next move context'
  );
  const betaChildCall = 'this.negamax(position, depth - 1, -beta, -alpha, ply + 1, true, childCheckExtensionBudget);';
  if (count(negamax, betaChildCall) !== 2) throw new Error('Patch expected two beta-window child searches');
  negamax = negamax.split(betaChildCall).join(
    'this.negamax(position, depth - 1, -beta, -alpha, ply + 1, true, childCheckExtensionBudget, nextMoveContext);'
  );
  negamax = replaceOnce(negamax,
    'this.negamax(position, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget);',
    'this.negamax(position, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget, nextMoveContext);',
    'reduced child search'
  );
  negamax = replaceOnce(negamax,
    'this.negamax(position, depth - 1, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget);',
    'this.negamax(position, depth - 1, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget, nextMoveContext);',
    'full-depth null-window child search'
  );
  negamax = replaceOnce(negamax,
    'this.updateQuietHistory(side, move, depth, ply);',
    'this.updateQuietHistory(position, side, move, depth, ply, previousMoveContext);',
    'quiet history update call'
  );
  source = source.slice(0, nStart) + negamax + source.slice(nEnd);

  const rStart = source.indexOf('  searchRoot(position, rootMoves, depth) {');
  const rEnd = source.indexOf('\n  // נקודת הכניסה למנוע', rStart);
  if (rStart < 0 || rEnd < 0) throw new Error('Could not locate searchRoot method');
  let root = source.slice(rStart, rEnd);
  root = replaceOnce(root,
    '      const move = rootMoves[index];',
    '      const move = rootMoves[index];\n      const nextMoveContext = this.continuationMoveContext(position, move);',
    'root next move context'
  );
  root = replaceOnce(root,
    'this.negamax(position, depth - 1, -beta, -alpha, 1);',
    'this.negamax(position, depth - 1, -beta, -alpha, 1, true, 1, nextMoveContext);',
    'root first child search'
  );
  root = replaceOnce(root,
    'this.negamax(position, depth - 1, -alpha - 1, -alpha, 1);',
    'this.negamax(position, depth - 1, -alpha - 1, -alpha, 1, true, 1, nextMoveContext);',
    'root null-window search'
  );
  root = replaceOnce(root,
    'this.negamax(position, depth - 1, -beta, -alpha, 1);',
    'this.negamax(position, depth - 1, -beta, -alpha, 1, true, 1, nextMoveContext);',
    'root re-search'
  );
  source = source.slice(0, rStart) + root + source.slice(rEnd);

  return source;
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
const candidateSource = patchContinuationHistory(baselineSource);
const candidate = loadEngine(candidateSource, 'V31-continuation-history');
console.log('Verified: V31 baseline is unchanged; candidate adds only one-ply Continuation History.');

const positions = JSON.parse(fs.readFileSync(new URL('./positions.json', import.meta.url), 'utf8'));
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
    averageDepth: Number((sum('depthReached') / Math.max(1, data.length)).toFixed(2))
  };
}

fs.mkdirSync(outputDir, { recursive: true });
const rows = [];
const csvRows = [[
  'position','depth_limit','repeat','engine','move','depth_reached','nodes','time_ms',
  'stockfish_before_cp','stockfish_after_mover_cp','cpl','legal'
]];
for (const item of positions) {
  for (const depth of DEPTHS) {
    for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
      const engines = [
        { label: 'baseline', classes: baseline },
        { label: 'continuation', classes: candidate }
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
          stockfishBeforeCp: rootCp, stockfishAfterMoverCp: moverScore, cpl, legal
        };
        rows.push(row);
        csvRows.push([
          row.position,row.depthLimit,row.repeat,row.engine,row.move,row.depthReached,row.nodes,
          row.timeMs,row.stockfishBeforeCp,row.stockfishAfterMoverCp,row.cpl,'true'
        ]);
        console.log(item.id + ' d' + depth + ' r' + repeat + ' ' + engine.label +
          ': ' + move + ', ' + result.nodes + ' nodes, ' + measuredTime.toFixed(1) +
          ' ms, CPL ' + cpl);
      }
    }
  }
}
sf.close();
const baselineSummary = summarize(rows, 'baseline');
const continuationSummary = summarize(rows, 'continuation');
const summary = {
  test: 'V31 baseline versus V31 + one-ply Continuation History',
  positions: positions.length,
  depths: DEPTHS,
  repeats: REPEATS,
  stockfishReferenceDepth: JUDGE_DEPTH,
  ponderIncluded: false,
  baseline: baselineSummary,
  continuation: continuationSummary,
  ratios: {
    nodes: Number((continuationSummary.averageNodes / Math.max(1, baselineSummary.averageNodes)).toFixed(3)),
    time: Number((continuationSummary.averageTimeMs / Math.max(0.001, baselineSummary.averageTimeMs)).toFixed(3))
  },
  note: 'Fixed-FEN screening test, not a substitute for a paired game tournament.'
};
fs.writeFileSync(outputDir + '/continuation-history-screen.csv', csvRows.map(row => row.map(csvCell).join(',')).join('\n') + '\n');
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
console.log('\n=== FINAL SUMMARY ===\n' + JSON.stringify(summary, null, 2));

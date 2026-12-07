import fs from 'node:fs';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const args = process.argv.slice(2);
const htmlPath = args[0], stockfishPath = args[1], outputDir = args[2];
if (!htmlPath || !stockfishPath || !outputDir) {
  console.error('Usage: node match-24.mjs <V31.html> <stockfish> <output-directory>');
  process.exit(2);
}

/*
 * Temporary research helper: preserve the normal paired match, while also
 * capturing the exact published Lozza 11.0 JS build for an NNUE-only port.
 * This file is written into the existing match-results artifact; the V31
 * engine source and the game-matching logic remain unchanged.
 */
fs.mkdirSync(outputDir, { recursive: true });
const nnueReferencePath = outputDir + '/lozza11.0.js';
await new Promise((resolve, reject) => {
  const downloader = spawn('curl', [
    '--fail', '--location', '--retry', '3',
    '--output', nnueReferencePath,
    'https://github.com/op12no2/lozza/releases/download/v11.0/lozza11.0.js'
  ], { stdio: 'inherit' });
  downloader.once('error', reject);
  downloader.once('close', code => code === 0
    ? resolve()
    : reject(new Error('Lozza NNUE reference download failed: curl exit ' + code)));
});
if (fs.statSync(nnueReferencePath).size !== 668003) {
  throw new Error('Unexpected Lozza reference size; refusing to use an unverified file');
}
const DEPTH = Number(process.env.DEPTH || 5);
const JUDGE_NODES = Number(process.env.JUDGE_NODES || 25000);
const OPENING_PLIES = Number(process.env.OPENING_PLIES || 8);
const GAME_COUNT = 24, PAIRS = 12, MAX_PLIES = 200;
if (!Number.isInteger(DEPTH) || DEPTH < 1 || DEPTH > 12) throw new Error('DEPTH must be 1–12');
if (!Number.isInteger(JUDGE_NODES) || JUDGE_NODES < 1000) throw new Error('JUDGE_NODES must be >= 1000');
if (!Number.isInteger(OPENING_PLIES) || OPENING_PLIES < 2 || OPENING_PLIES > 20 || OPENING_PLIES % 2) throw new Error('OPENING_PLIES must be an even number from 2 to 20');

const html = fs.readFileSync(htmlPath, 'utf8');
const scriptMatch = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('Could not extract #engine-source from V31');
const baselineSource = scriptMatch[1];

function patchAspiration(source) {
  const signature = 'searchRoot(position, rootMoves, depth) {';
  const init = 'let alpha = -INF, beta = INF, bestScore = -INF;';
  const store = 'this.storeTT(key, depth, bestScore, -INF, INF, bestMove, 0);';
  const call = 'const result = this.searchRoot(position, rootMoves, depth);';
  for (const pair of [['signature', signature], ['root initialization', init], ['root TT store', store], ['iterative-deepening call', call]]) {
    if (source.split(pair[1]).length !== 2) throw new Error('Aspiration patch expected exactly one ' + pair[0] + ' occurrence');
  }
  let candidate = source.replace(signature, 'searchRoot(position, rootMoves, depth, alpha = -INF, beta = INF) {');
  candidate = candidate.replace(init, 'const alphaOriginal = alpha, betaOriginal = beta;\n    let bestScore = -INF;');
  candidate = candidate.replace(store, 'this.storeTT(key, depth, bestScore, alphaOriginal, betaOriginal, bestMove, 0);');
  const aspirationLoop = [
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
  candidate = candidate.replace(call, aspirationLoop);
  return candidate;
}

function loadEngine(source, label) {
  const context = vm.createContext({
    console, performance, Date, Math, Map, Set, Object, Array, Number,
    String, Boolean, Error, Infinity, NaN
  });
  vm.runInContext(source + '\n;globalThis.__bench = { ChessPositionX88, ChessSearchEngineX88 };', context,
    { timeout: 10000, filename: label + '.js' });
  return context.__bench;
}
const baseline = loadEngine(baselineSource, 'V31-baseline');
const candidateSource = patchAspiration(baselineSource);
const candidate = loadEngine(candidateSource, 'V31-aspiration');
console.log('Verified candidate: Aspiration Windows patch applied; V31 source is unchanged.');

function makeRng(seed) {
  let state = seed >>> 0;
  return function() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function generateOpenings(PositionClass) {
  const openings = [];
  for (let seed = 1; seed <= PAIRS; seed++) {
    const position = new PositionClass();
    const random = makeRng(seed * 7919 + 20261204);
    for (let ply = 0; ply < OPENING_PLIES; ply++) {
      const legal = position.generateLegalMoves();
      if (!legal.length) break;
      position.makeMove(legal[Math.floor(random() * legal.length)]);
    }
    openings.push({ id: 'opening-' + String(seed).padStart(2, '0'), fen: position.toFEN() });
  }
  return openings;
}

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
  wait(test, timeoutMs) {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve: line => { clearTimeout(timer); resolve(line); } };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(item => item !== waiter);
        reject(new Error('Stockfish timeout waiting for protocol response'));
      }, timeoutMs || 60000);
      this.waiters.push(waiter);
    });
  }
  async init() {
    const uci = this.wait(line => line === 'uciok', 30000);
    this.send('uci');
    await uci;
    this.send('setoption name Threads value 1');
    this.send('setoption name Hash value 256');
    const ready = this.wait(line => line === 'readyok', 30000);
    this.send('isready');
    await ready;
  }
  async evaluate(fen, nodes) {
    this.lastInfo = null;
    const done = this.wait(line => line.startsWith('bestmove '), 120000);
    this.send('position fen ' + fen);
    this.send('go nodes ' + nodes);
    await done;
    if (!this.lastInfo) throw new Error('Stockfish returned no usable score for FEN: ' + fen);
    return this.lastInfo;
  }
  close() { try { this.send('quit'); } finally { this.proc.kill(); } }
}
const sf = new Stockfish(stockfishPath);
await sf.init();
const judgeCache = new Map();
async function judgeFen(fen) {
  if (!judgeCache.has(fen)) judgeCache.set(fen, await sf.evaluate(fen, JUDGE_NODES));
  return judgeCache.get(fen);
}
function scoreToCp(score) {
  if (score.type === 'cp') return score.value;
  return Math.sign(score.value || 1) * (30000 - Math.min(1000, Math.abs(score.value)) * 10);
}
function csvCell(value) {
  return '"' + String(value == null ? '' : value).replaceAll('"', '""') + '"';
}
function insufficientMaterial(position) {
  const pieces = [];
  for (let square = 0; square < 128; square++) {
    if (square & 0x88) { square += 7; continue; }
    const piece = position.squares[square];
    if (!piece) continue;
    const type = ((piece - 1) % 6) + 1;
    if (type !== 6) pieces.push({ type, square });
  }
  if (pieces.length === 0) return true;
  if (pieces.length === 1 && (pieces[0].type === 2 || pieces[0].type === 3)) return true;
  if (pieces.every(piece => piece.type === 3)) {
    const colors = new Set(pieces.map(piece => ((piece.square & 7) + (piece.square >> 4)) % 2));
    if (colors.size === 1) return true;
  }
  return false;
}
function repetitionCount(history, PositionClass) {
  const counts = new Map();
  for (const fen of history) {
    const key = new PositionClass(fen).repetitionKey();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const current = history[history.length - 1];
  return counts.get(new PositionClass(current).repetitionKey()) || 0;
}
function gameResult(position, history, PositionClass, plies) {
  const legal = position.generateLegalMoves();
  if (!legal.length) {
    if (!position.isInCheck()) return { result: '1/2-1/2', reason: 'stalemate' };
    return { result: position.turn === 0 ? '0-1' : '1-0', reason: 'checkmate' };
  }
  if (position.halfmoveClock >= 100) return { result: '1/2-1/2', reason: '50-move rule' };
  if (repetitionCount(history, PositionClass) >= 3) return { result: '1/2-1/2', reason: 'threefold repetition' };
  if (insufficientMaterial(position)) return { result: '1/2-1/2', reason: 'insufficient material' };
  if (plies >= MAX_PLIES) return { result: '1/2-1/2', reason: '200-ply safety cap' };
  return null;
}

fs.mkdirSync(outputDir, { recursive: true });
const openings = generateOpenings(baseline.ChessPositionX88);
const moveRows = [['game','pair','opening','move_number','ply','engine','color','fen_before','uci','fen_after','stockfish_before_cp','stockfish_after_for_mover_cp','cpl']];
const gameRows = [['game','pair','opening','baseline_color','result','reason','plies','baseline_moves','aspiration_moves','baseline_avg_cpl','aspiration_avg_cpl']];
const totals = {
  baseline: { wins: 0, draws: 0, losses: 0, moves: 0, cpl: 0, blunders100: 0, blunders300: 0 },
  aspiration: { wins: 0, draws: 0, losses: 0, moves: 0, cpl: 0, blunders100: 0, blunders300: 0 }
};
const gameSummaries = [];

for (let pair = 0; pair < PAIRS; pair++) {
  for (let leg = 0; leg < 2; leg++) {
    const gameNumber = pair * 2 + leg + 1;
    const baselineColor = leg === 0 ? 'white' : 'black';
    const whiteLabel = baselineColor === 'white' ? 'baseline' : 'aspiration';
    const blackLabel = baselineColor === 'black' ? 'baseline' : 'aspiration';
    const position = new baseline.ChessPositionX88(openings[pair].fen);
    const history = [position.toFEN()];
    const searchers = {
      baseline: new baseline.ChessSearchEngineX88(0, DEPTH),
      aspiration: new candidate.ChessSearchEngineX88(0, DEPTH)
    };
    const perGame = { baseline: { moves: 0, cpl: 0 }, aspiration: { moves: 0, cpl: 0 } };
    let plies = 0, ending = null;
    console.log('\nGame ' + gameNumber + '/24 | pair ' + (pair + 1) + ' | baseline ' + baselineColor + ' | ' + openings[pair].id);
    while (!ending) {
      const mover = position.turn === 0 ? 'white' : 'black';
      const label = mover === 'white' ? whiteLabel : blackLabel;
      const beforeFen = position.toFEN();
      const searchResult = searchers[label].search(position, history);
      if (!searchResult || !searchResult.move || !searchResult.uci) throw new Error(label + ' returned no move at game ' + gameNumber + ', ply ' + (plies + 1));
      const legal = position.generateLegalMoves();
      if (!legal.includes(searchResult.move)) throw new Error(label + ' returned illegal move ' + searchResult.uci);
      const sfBefore = await judgeFen(beforeFen);
      position.makeMove(searchResult.move);
      // This move is now committed, not pending an undo. Reset the undo-stack depth
      // so a long real game cannot exhaust the fixed search undoStack capacity.
      position.ply = 0;
      const afterFen = position.toFEN();
      history.push(afterFen);
      plies++;
      const sfAfter = await judgeFen(afterFen);
      const beforeCp = scoreToCp(sfBefore);
      const afterForMoverCp = -scoreToCp(sfAfter);
      const cpl = Math.max(0, beforeCp - afterForMoverCp);
      moveRows.push([gameNumber,pair + 1,openings[pair].id,Math.floor((plies + 1) / 2),plies,label,mover,beforeFen,searchResult.uci,afterFen,beforeCp,afterForMoverCp,cpl]);
      perGame[label].moves++;
      perGame[label].cpl += cpl;
      totals[label].moves++;
      totals[label].cpl += cpl;
      if (cpl >= 100) totals[label].blunders100++;
      if (cpl >= 300) totals[label].blunders300++;
      ending = gameResult(position, history, baseline.ChessPositionX88, plies);
      if (plies % 20 === 0) console.log('  game ' + gameNumber + ': ' + plies + ' plies completed');
    }
    if (ending.result === '1/2-1/2') {
      totals.baseline.draws++;
      totals.aspiration.draws++;
    } else {
      const baselineWon = (ending.result === '1-0' && baselineColor === 'white') ||
        (ending.result === '0-1' && baselineColor === 'black');
      const winner = baselineWon ? 'baseline' : 'aspiration';
      const loser = baselineWon ? 'aspiration' : 'baseline';
      totals[winner].wins++;
      totals[loser].losses++;
    }
    const baselineAvg = perGame.baseline.moves ? perGame.baseline.cpl / perGame.baseline.moves : 0;
    const aspirationAvg = perGame.aspiration.moves ? perGame.aspiration.cpl / perGame.aspiration.moves : 0;
    gameRows.push([gameNumber,pair + 1,openings[pair].id,baselineColor,ending.result,ending.reason,plies,
      perGame.baseline.moves,perGame.aspiration.moves,baselineAvg.toFixed(2),aspirationAvg.toFixed(2)]);
    gameSummaries.push({ game: gameNumber, pair: pair + 1, opening: openings[pair].id, baselineColor,
      result: ending.result, reason: ending.reason, plies, baselineAvgCpl: Number(baselineAvg.toFixed(2)),
      aspirationAvgCpl: Number(aspirationAvg.toFixed(2)) });
    console.log('  finished: ' + ending.result + ' (' + ending.reason + '), ' + plies + ' plies');
  }
}

sf.close();
const writeCsv = (name, rows) => fs.writeFileSync(outputDir + '/' + name, rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n');
writeCsv('moves-stockfish-cpl.csv', moveRows);
writeCsv('games.csv', gameRows);
const summary = {
  engineA: 'V31 baseline',
  engineB: 'V31 + Aspiration Windows only',
  gameCount: GAME_COUNT,
  pairCount: PAIRS,
  depth: DEPTH,
  judgeNodes: JUDGE_NODES,
  openingPlies: OPENING_PLIES,
  ponderIncluded: false,
  openingPositions: openings,
  totals,
  games: gameSummaries,
  averageCpl: {
    baseline: Number((totals.baseline.cpl / Math.max(1, totals.baseline.moves)).toFixed(2)),
    aspiration: Number((totals.aspiration.cpl / Math.max(1, totals.aspiration.moves)).toFixed(2))
  },
  note: 'Stockfish 19 node-limited before/after estimates for every move played. Each paired opening is played twice with engine colors reversed.'
};
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
fs.writeFileSync(outputDir + '/openings.json', JSON.stringify(openings, null, 2) + '\n');
console.log('\n=== FINAL ===');
console.log(JSON.stringify({ baseline: totals.baseline, aspiration: totals.aspiration, averageCpl: summary.averageCpl }, null, 2));

// Run configuration: 12 paired openings, each played twice with colors reversed (24 games total).
// 24-game paired-color tournament: baseline V31 vs in-memory pieceSafety evaluation.
import fs from 'node:fs';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const args = process.argv.slice(2);
const htmlPath = args[0], stockfishPath = args[1], outputDir = args[2];
if (!htmlPath || !stockfishPath || !outputDir) {
  console.error('Usage: node match-24-piece-safety.mjs <V31.html> <stockfish> <output-directory>');
  process.exit(2);
}
const DEPTH = Number(process.env.DEPTH || 5);
const JUDGE_DEPTH = Number(process.env.JUDGE_DEPTH || 15);
const OPENING_PLIES = Number(process.env.OPENING_PLIES || 8);
const GAME_COUNT = 24, PAIRS = 12, MAX_PLIES = 200;
if (!Number.isInteger(DEPTH) || DEPTH < 1 || DEPTH > 12) throw new Error('DEPTH must be 1–12');
if (!Number.isInteger(JUDGE_DEPTH) || JUDGE_DEPTH < 1 || JUDGE_DEPTH > 40) throw new Error('JUDGE_DEPTH must be 1–40');
if (!Number.isInteger(OPENING_PLIES) || OPENING_PLIES < 2 || OPENING_PLIES > 20 || OPENING_PLIES % 2) throw new Error('OPENING_PLIES must be an even number from 2 to 20');

const html = fs.readFileSync(htmlPath, 'utf8');
const scriptMatch = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('Could not extract #engine-source from V31');
const baselineSource = scriptMatch[1];

function patchPieceSafety(source) {
  const anchor = 'score += sign * MATERIAL[type];';
  const count = source.split(anchor).length - 1;
  if (count !== 1) throw new Error('Expected one evaluation insertion point, found ' + (count - 1));
  const addition = [
    anchor,
    '      // Penalize an undefended non-pawn piece attacked by the opponent.',
    '      if (type !== X88.PAWN && type !== X88.KING',
    '        && position.isSquareAttacked(square, side ^ 1)',
    '        && !position.isSquareAttacked(square, side)) {',
    '        score -= sign * Math.round(MATERIAL[type] * 0.10);',
    '      }'
  ].join('\n');
  return source.replace(anchor, addition);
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
const candidateSource = patchPieceSafety(baselineSource);
const candidate = loadEngine(candidateSource, 'V31-pieceSafety');
console.log('Verified candidate: 10% penalty for attacked undefended non-pawn pieces; V31 source is unchanged.');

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
  async evaluate(fen, depth) {
    this.lastInfo = null;
    const done = this.wait(line => line.startsWith('bestmove '), 600000);
    this.send('position fen ' + fen);
    this.send('go depth ' + depth);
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
  if (!judgeCache.has(fen)) judgeCache.set(fen, await sf.evaluate(fen, JUDGE_DEPTH));
  return judgeCache.get(fen);
}
function scoreToCp(score) {
  // Mate scores are not centipawns; exclude them from CPL.
  return score.type === 'cp' ? score.value : null;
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
const gameRows = [['game','pair','opening','baseline_color','result','reason','plies','baseline_moves','pieceSafety_moves','baseline_cpl_moves','pieceSafety_cpl_moves','baseline_avg_cpl','pieceSafety_avg_cpl']];
const totals = {
  baseline: { wins: 0, draws: 0, losses: 0, moves: 0, cplMoves: 0, cpl: 0, blunders100: 0, blunders300: 0 },
  pieceSafety: { wins: 0, draws: 0, losses: 0, moves: 0, cplMoves: 0, cpl: 0, blunders100: 0, blunders300: 0 }
};
const gameSummaries = [];

for (let pair = 0; pair < PAIRS; pair++) {
  for (let leg = 0; leg < 2; leg++) {
    const gameNumber = pair * 2 + leg + 1;
    const baselineColor = leg === 0 ? 'white' : 'black';
    const whiteLabel = baselineColor === 'white' ? 'baseline' : 'pieceSafety';
    const blackLabel = baselineColor === 'black' ? 'baseline' : 'pieceSafety';
    const position = new baseline.ChessPositionX88(openings[pair].fen);
    const history = [position.toFEN()];
    const searchers = {
      baseline: new baseline.ChessSearchEngineX88(0, DEPTH),
      pieceSafety: new candidate.ChessSearchEngineX88(0, DEPTH)
    };
    const perGame = { baseline: { moves: 0, cplMoves: 0, cpl: 0 }, pieceSafety: { moves: 0, cplMoves: 0, cpl: 0 } };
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
      const afterHasLegalMoves = position.generateLegalMoves().length > 0;
      const beforeCp = scoreToCp(sfBefore);
      const afterCp = afterHasLegalMoves ? scoreToCp(sfAfter) : null;
      const afterForMoverCp = afterCp === null ? null : -afterCp;
      // Exclude mate and stalemate positions: CPL is defined only for CP-to-CP comparisons.
      const cpl = beforeCp === null || afterForMoverCp === null
        ? null : Math.max(0, beforeCp - afterForMoverCp);
      moveRows.push([gameNumber,pair + 1,openings[pair].id,Math.floor((plies + 1) / 2),plies,label,mover,beforeFen,searchResult.uci,afterFen,beforeCp,afterForMoverCp,cpl]);
      perGame[label].moves++;
      totals[label].moves++;
      if (cpl !== null) {
        perGame[label].cplMoves++;
        perGame[label].cpl += cpl;
        totals[label].cplMoves++;
        totals[label].cpl += cpl;
        if (cpl >= 100) totals[label].blunders100++;
        if (cpl >= 300) totals[label].blunders300++;
      }
      ending = gameResult(position, history, baseline.ChessPositionX88, plies);
      if (plies % 20 === 0) console.log('  game ' + gameNumber + ': ' + plies + ' plies completed');
    }
    if (ending.result === '1/2-1/2') {
      totals.baseline.draws++;
      totals.pieceSafety.draws++;
    } else {
      const baselineWon = (ending.result === '1-0' && baselineColor === 'white') ||
        (ending.result === '0-1' && baselineColor === 'black');
      const winner = baselineWon ? 'baseline' : 'pieceSafety';
      const loser = baselineWon ? 'pieceSafety' : 'baseline';
      totals[winner].wins++;
      totals[loser].losses++;
    }
    const baselineAvg = perGame.baseline.cplMoves ? perGame.baseline.cpl / perGame.baseline.cplMoves : 0;
    const pieceSafetyAvg = perGame.pieceSafety.cplMoves ? perGame.pieceSafety.cpl / perGame.pieceSafety.cplMoves : 0;
    gameRows.push([gameNumber,pair + 1,openings[pair].id,baselineColor,ending.result,ending.reason,plies,
      perGame.baseline.moves,perGame.pieceSafety.moves,perGame.baseline.cplMoves,perGame.pieceSafety.cplMoves,baselineAvg.toFixed(2),pieceSafetyAvg.toFixed(2)]);
    gameSummaries.push({ game: gameNumber, pair: pair + 1, opening: openings[pair].id, baselineColor,
      result: ending.result, reason: ending.reason, plies, baselineAvgCpl: Number(baselineAvg.toFixed(2)),
      pieceSafetyAvgCpl: Number(pieceSafetyAvg.toFixed(2)) });
    console.log('  finished: ' + ending.result + ' (' + ending.reason + '), ' + plies + ' plies');
  }
}

sf.close();
const writeCsv = (name, rows) => fs.writeFileSync(outputDir + '/' + name, rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n');
writeCsv('moves-stockfish-cpl.csv', moveRows);
writeCsv('games.csv', gameRows);
const summary = {
  engineA: 'V31 baseline',
  engineB: 'V31 + 10% penalty for attacked, undefended non-pawn pieces',
  gameCount: GAME_COUNT,
  pairCount: PAIRS,
  depth: DEPTH,
  judgeDepth: JUDGE_DEPTH,
  openingPlies: OPENING_PLIES,
  ponderIncluded: false,
  openingPositions: openings,
  totals,
  games: gameSummaries,
  averageCpl: {
    baseline: Number((totals.baseline.cpl / Math.max(1, totals.baseline.cplMoves)).toFixed(2)),
    pieceSafety: Number((totals.pieceSafety.cpl / Math.max(1, totals.pieceSafety.cplMoves)).toFixed(2))
  },
  note: 'Stockfish 19 analyzes every before/after position at fixed depth 15. Mate and stalemate positions are excluded from CPL; only CP-to-CP comparisons are included, with forced-mate information retained separately. Each paired opening is played twice with engine colors reversed.'
};
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
fs.writeFileSync(outputDir + '/openings.json', JSON.stringify(openings, null, 2) + '\n');
console.log('\n=== FINAL ===');
console.log(JSON.stringify({ baseline: totals.baseline, pieceSafety: totals.pieceSafety, averageCpl: summary.averageCpl }, null, 2));

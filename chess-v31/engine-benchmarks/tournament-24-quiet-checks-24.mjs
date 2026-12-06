import fs from 'node:fs';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const [htmlPath, stockfishPath, outputDir] = process.argv.slice(2);
if (!htmlPath || !stockfishPath || !outputDir) {
  throw new Error('Usage: node tournament-24.mjs <V31.html> <stockfish> <output-directory>');
}
const THINK_TIME_MS = Number(process.env.THINK_TIME_MS || 5000);
const JUDGE_DEPTH = Number(process.env.JUDGE_DEPTH || 15);
const OPENING_PLIES = Number(process.env.OPENING_PLIES || 8);
const MAX_PLIES = 600;
const PAIR_COUNT = 1;
const OPENINGS_PER_PAIR = 12;
const GAMES_PER_PAIR = OPENINGS_PER_PAIR * 2;
const GAME_COUNT = 24;
if (GAME_COUNT !== 24) throw new Error('Tournament configuration must contain exactly 24 games');
if (!Number.isInteger(THINK_TIME_MS) || THINK_TIME_MS < 100 || THINK_TIME_MS > 120000) throw new Error('THINK_TIME_MS must be 100–120000');
if (!Number.isInteger(JUDGE_DEPTH) || JUDGE_DEPTH < 1 || JUDGE_DEPTH > 40) throw new Error('JUDGE_DEPTH must be 1–40');
if (!Number.isInteger(OPENING_PLIES) || OPENING_PLIES < 2 || OPENING_PLIES > 20 || OPENING_PLIES % 2) {
  throw new Error('OPENING_PLIES must be an even number from 2 to 20');
}

const html = fs.readFileSync(htmlPath, 'utf8');
const scriptMatch = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('Could not extract #engine-source from V31');
const originalSource = scriptMatch[1];
const evalEnd = '    return position.turn === 0 ? score : -score;';
if (originalSource.split(evalEnd).length !== 2) {
  throw new Error('Expected exactly one evaluate() return line; no candidate was built.');
}

function buildQuietChecksSource() {
  // Tournament-only change: add quiet checking moves to Quiescence for its first
  // two q-plies. Captures and promotions retain the original path and rules.
  const needle = [
    '    const moves = this.orderMoves(position,',
    '      position.generateLegalMoves(!inCheck), -1, ply);'
  ].join('\\n');
  const patch = [
    '    let moves;',
    '    if (inCheck) {',
    '      // In check, every legal evasion must be searched (as in the baseline).',
    '      moves = position.generateLegalMoves();',
    '    } else {',
    '      // Start with the normal capture/promotion set.',
    '      moves = position.generateLegalMoves(true);',
    '      // Add quiet checks only near the horizon to contain the branching factor.',
    '      if (qDepth < 2) {',
    '        for (const candidate of position.generateLegalMoves()) {',
    '          if (this.capturedPiece(position, candidate) || movePromotion(candidate)) continue;',
    '          const undo = position.makeMove(candidate);',
    '          let givesCheck = false;',
    '          try { givesCheck = position.isInCheck(); }',
    '          finally { position.unmakeMove(undo); }',
    '          if (givesCheck) moves.push(candidate);',
    '        }',
    '      }',
    '    }',
    '    this.orderMoves(position, moves, -1, ply);'
  ].join('\\n');
  if (originalSource.split(needle).length !== 2) {
    throw new Error('Quiet-check patch expected exactly one Quiescence move-generation block.');
  }
  return originalSource.replace(needle, patch);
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

const engines = {
  original: { id: 'original', label: 'V31 original', ...loadEngine(originalSource, 'V31-original') },
  quietChecks: { id: 'quietChecks', label: 'V31 + quiet checks in Quiescence (first 2 q-plies)', ...loadEngine(buildQuietChecksSource(), 'V31-quiet-checks') }
};
console.log('Verified 2 tournament engines: original V31 vs quiet-check Quiescence.');
console.log('Only Quiescence move generation differs. Original V31 HTML is read-only.');

function makeRng(seed) {
  let state = seed >>> 0;
  return function() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function generateOpenings(PositionClass) {
  const openings = [];
  for (let seed = 1; seed <= OPENINGS_PER_PAIR; seed += 1) {
    const position = new PositionClass();
    const random = makeRng(seed * 7919 + 20261206);
    for (let ply = 0; ply < OPENING_PLIES; ply += 1) {
      const legal = position.generateLegalMoves();
      if (!legal.length) break;
      position.makeMove(legal[Math.floor(random() * legal.length)]);
      position.ply = 0;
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
    this.proc.on('exit', code => {
      for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('Stockfish exited: ' + code));
    });
  }
  send(line) { this.proc.stdin.write(line + '\n'); }
  wait(test, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve: line => { clearTimeout(timer); resolve(line); }, reject };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(item => item !== waiter);
        reject(new Error('Stockfish timeout waiting for protocol response'));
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
    const ready = this.wait(line => line === 'readyok', 30000);
    this.send('isready');
    await ready;
  }
  async evaluate(fen, depth) {
    this.lastInfo = null;
    const done = this.wait(line => line.startsWith('bestmove '), 600000);
    this.send('ucinewgame');
    this.send('position fen ' + fen);
    this.send('go depth ' + depth);
    await done;
    if (!this.lastInfo) throw new Error('Stockfish returned no usable score for FEN: ' + fen);
    return this.lastInfo;
  }
  close() { try { this.send('quit'); } finally { this.proc.kill(); } }
}

function insufficientMaterial(position) {
  const pieces = [];
  for (let square = 0; square < 128; square += 1) {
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
  if (plies >= MAX_PLIES) return { result: '1/2-1/2', reason: MAX_PLIES + '-ply safety cap' };
  return null;
}
function csvCell(value) {
  return '"' + String(value == null ? '' : value).replaceAll('"', '""') + '"';
}
function newStats() {
  return {
    wins: 0, draws: 0, losses: 0, points: 0, games: 0, moves: 0,
    cplMoves: 0, cplTotal: 0, blunders100: 0, blunders300: 0,
    forcedMateAfter: 0, newlyAllowedMate: 0
  };
}
function winLoss(stats, result, color) {
  stats.games += 1;
  if (result === '1/2-1/2') {
    stats.draws += 1;
    stats.points += 0.5;
  } else {
    const won = (result === '1-0' && color === 'white') || (result === '0-1' && color === 'black');
    if (won) { stats.wins += 1; stats.points += 1; }
    else stats.losses += 1;
  }
}

fs.mkdirSync(outputDir, { recursive: true });
const openings = generateOpenings(engines.original.ChessPositionX88);
const matchups = [
  { id: 'original_vs_50', a: 'original', b: 'safety50' }
];
const sf = new Stockfish(stockfishPath);
await sf.init();
const judgeCache = new Map();
async function judgeFen(fen) {
  if (!judgeCache.has(fen)) judgeCache.set(fen, await sf.evaluate(fen, JUDGE_DEPTH));
  return judgeCache.get(fen);
}

const moveRows = [[
  'game','matchup','opening','move_number','ply','engine','color','fen_before','uci','fen_after',
  'stockfish_before_type','stockfish_before_score','stockfish_after_type','stockfish_after_score',
  'cpl','mate_against_mover','newly_allowed_mate','search_depth','search_nodes','search_ms'
]];
const gameRows = [[
  'game','matchup','opening','white_engine','black_engine','result','reason','plies',
  'white_avg_cpl','black_avg_cpl','white_new_mates','black_new_mates'
]];
const totals = Object.fromEntries(Object.keys(engines).map(id => [id, newStats()]));
const pairTotals = {};
const games = [];
let gameNumber = 0;

try {
  for (const matchup of matchups) {
    pairTotals[matchup.id] = {
      a: newStats(), b: newStats(),
      engineA: engines[matchup.a].label,
      engineB: engines[matchup.b].label
    };
    for (let openingIndex = 0; openingIndex < openings.length; openingIndex += 1) {
      for (let leg = 0; leg < 2; leg += 1) {
        gameNumber += 1;
        const aColor = leg === 0 ? 'white' : 'black';
        const whiteId = aColor === 'white' ? matchup.a : matchup.b;
        const blackId = aColor === 'black' ? matchup.a : matchup.b;
        const position = new engines.original.ChessPositionX88(openings[openingIndex].fen);
        position.ply = 0;
        const history = [position.toFEN()];
        const searchers = {
          [matchup.a]: new engines[matchup.a].ChessSearchEngineX88(THINK_TIME_MS, 64),
          [matchup.b]: new engines[matchup.b].ChessSearchEngineX88(THINK_TIME_MS, 64)
        };
        const perGame = {
          white: { moves: 0, cplSum: 0, cplCount: 0, newMates: 0 },
          black: { moves: 0, cplSum: 0, cplCount: 0, newMates: 0 }
        };
        let plies = 0;
        let ending = null;
        console.log('\nGame ' + gameNumber + '/' + GAME_COUNT + ' | ' + matchup.id +
          ' | ' + openings[openingIndex].id + ' | engine A ' + aColor);
        while (!ending) {
          const color = position.turn === 0 ? 'white' : 'black';
          const engineId = color === 'white' ? whiteId : blackId;
          const engine = engines[engineId];
          const searcher = searchers[engineId];
          const beforeFen = position.toFEN();
          const result = searcher.search(position, history);
          if (!result || !result.uci || result.move < 0) {
            throw new Error(engine.label + ' returned no move at game ' + gameNumber + ', ply ' + (plies + 1));
          }
          const legal = position.generateLegalMoves();
          if (!legal.includes(result.move)) {
            throw new Error(engine.label + ' returned illegal move ' + result.uci);
          }
          const sfBefore = await judgeFen(beforeFen);
          position.makeMove(result.move);
          // This move is committed. Keep the fixed search undo stack reusable through long games.
          position.ply = 0;
          const afterFen = position.toFEN();
          history.push(afterFen);
          plies += 1;
          const sfAfter = await judgeFen(afterFen);
          const afterHasLegalMoves = position.generateLegalMoves().length > 0;
          // Exclude mate and stalemate positions from CPL, even if Stockfish reports a CP score.
          const cpl = afterHasLegalMoves && sfBefore.type === 'cp' && sfAfter.type === 'cp'
            ? Math.max(0, sfBefore.value + sfAfter.value) : null;
          const mateAgainstMover = sfAfter.type === 'mate' && sfAfter.value > 0;
          const moverAlreadyMated = sfBefore.type === 'mate' && sfBefore.value < 0;
          const newMate = mateAgainstMover && !moverAlreadyMated;

          moveRows.push([
            gameNumber,matchup.id,openings[openingIndex].id,Math.floor((plies + 1) / 2),plies,
            engineId,color,beforeFen,result.uci,afterFen,
            sfBefore.type,sfBefore.value,sfAfter.type,sfAfter.value,
            cpl,mateAgainstMover,newMate,result.depth,result.nodes,result.timeMs
          ]);
          totals[engineId].moves += 1;
          perGame[color].moves += 1;
          if (cpl !== null) {
            totals[engineId].cplMoves += 1;
            totals[engineId].cplTotal += cpl;
            perGame[color].cplCount += 1;
            perGame[color].cplSum += cpl;
            if (cpl >= 100) totals[engineId].blunders100 += 1;
            if (cpl >= 300) totals[engineId].blunders300 += 1;
          }
          if (mateAgainstMover) totals[engineId].forcedMateAfter += 1;
          if (newMate) {
            totals[engineId].newlyAllowedMate += 1;
            perGame[color].newMates += 1;
          }
          ending = gameResult(position, history, engines.original.ChessPositionX88, plies);
          if (plies % 40 === 0) console.log('  game ' + gameNumber + ': ' + plies + ' plies completed');
        }

        winLoss(totals[matchup.a], ending.result, aColor);
        winLoss(totals[matchup.b], ending.result, aColor === 'white' ? 'black' : 'white');
        const pair = pairTotals[matchup.id];
        winLoss(pair.a, ending.result, aColor);
        winLoss(pair.b, ending.result, aColor === 'white' ? 'black' : 'white');

        const whiteAvg = perGame.white.cplCount ? perGame.white.cplSum / perGame.white.cplCount : null;
        const blackAvg = perGame.black.cplCount ? perGame.black.cplSum / perGame.black.cplCount : null;
        gameRows.push([
          gameNumber,matchup.id,openings[openingIndex].id,whiteId,blackId,ending.result,ending.reason,plies,
          whiteAvg === null ? '' : whiteAvg.toFixed(2),
          blackAvg === null ? '' : blackAvg.toFixed(2),
          perGame.white.newMates,perGame.black.newMates
        ]);
        const game = {
          game: gameNumber, matchup: matchup.id, opening: openings[openingIndex].id,
          white: whiteId, black: blackId, result: ending.result, reason: ending.reason, plies
        };
        games.push(game);
        console.log('  finished: ' + ending.result + ' (' + ending.reason + '), ' + plies + ' plies');
      }
    }
  }
} finally {
  sf.close();
}

const writeCsv = (name, rows) => fs.writeFileSync(
  outputDir + '/' + name,
  rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n'
);
writeCsv('moves-stockfish-cpl.csv', moveRows);
writeCsv('games.csv', gameRows);
for (const id of Object.keys(totals)) {
  const item = totals[id];
  item.averageCpl = item.cplMoves ? Number((item.cplTotal / item.cplMoves).toFixed(2)) : null;
  item.cpl100Rate = item.cplMoves ? Number((item.blunders100 / item.cplMoves * 100).toFixed(2)) : null;
  item.cpl300Rate = item.cplMoves ? Number((item.blunders300 / item.cplMoves * 100).toFixed(2)) : null;
}
const pairSummary = Object.fromEntries(Object.entries(pairTotals).map(([id, pair]) => [id, {
  engineA: pair.engineA, engineB: pair.engineB,
  engineARecord: pair.a,
  engineBRecord: pair.b,
  engineAPoints: pair.a.points,
  engineBPoints: pair.b.points,
  games: pair.a.games
}]));
const summary = {
  title: 'V31 original vs quiet-check Quiescence head-to-head tournament',
  gameCount: GAME_COUNT,
  gamesPerPairing: GAMES_PER_PAIR,
  pairings: matchups,
  thinkTimeMs: THINK_TIME_MS,
  judgeEngine: 'Stockfish 19',
  judgeDepth: JUDGE_DEPTH,
  openingPlies: OPENING_PLIES,
  openingPositions: openings,
  maxPliesSafetyCap: MAX_PLIES,
  ponderIncluded: false,
  stockfishMateScoresExcludedFromCpl: true,
  engines: Object.fromEntries(Object.entries(engines).map(([id,e]) => [id, {
    label:e.label, weight:id==='safety50'?50:id==='safety75'?75:0, results:totals[id]
  }])),
  pairResults: pairSummary,
  games,
  note: '24 head-to-head games: 12 fixed generated openings, each played twice with colors reversed. Both engines receive a fresh 5000ms search budget for every move (configurable through THINK_TIME_MS); maximum search depth is 64. Stockfish 19 judges every unique position at fixed depth. CPL is calculated only for non-terminal positions when Stockfish scores both before and after as centipawns; mate and stalemate positions are excluded, with forced mates tracked separately. A 600-ply emergency cap prevents pathological games; normal 50-move and threefold rules are applied. Ponder excluded.'
};
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
fs.writeFileSync(outputDir + '/openings.json', JSON.stringify(openings, null, 2) + '\n');
console.log('\n=== FINAL TOURNAMENT SUMMARY ===');
console.log(JSON.stringify({ engines:summary.engines, pairResults:summary.pairResults }, null, 2));

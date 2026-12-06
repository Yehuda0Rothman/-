"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");

const DEPTH = 5;
const OPENING_PLIES = 8;
const MAX_GAME_PLIES = 1000;
const shardArg = process.argv.indexOf("--shard");
if (shardArg < 0 || !process.argv[shardArg + 1]) {
  throw new Error("Usage: node tournament-depth5.cjs --shard 0..5");
}
const shard = Number(process.argv[shardArg + 1]);
if (!Number.isInteger(shard) || shard < 0 || shard > 5) {
  throw new Error("Shard must be an integer from 0 to 5.");
}

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const rulesSource = read("chess-rules.js");
const oldSource = read("tournament-baseline-ai.js");
const newSource = read("ai.js");

function makeRules() {
  const context = vm.createContext({ console, Math, Date });
  vm.runInContext(rulesSource, context, { filename: "chess-rules.js" });
  return vm.runInContext(
    "({ START_FEN, parseFEN, toFEN, generateLegalMoves, repetitionKey, isInCheck, insufficientMaterial, squareName })",
    context
  );
}

function makeEngine(aiSource, label) {
  const context = vm.createContext({ console, Math, Date });
  vm.runInContext(rulesSource + "\n" + aiSource, context, { filename: label + ".js" });
  return vm.runInContext("({ findBestMove })", context);
}

const rules = makeRules();
const oldEngine = makeEngine(oldSource, "baseline-ai");
const newEngine = makeEngine(newSource, "updated-ai");

function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function moveToUci(move) {
  return rules.squareName(move.fromRow, move.fromCol) +
    rules.squareName(move.toRow, move.toCol) +
    (move.promotion ? move.promotion.toLowerCase() : "");
}

function createOpening(seed) {
  // A random sequence can accidentally produce an early mate or stalemate.
  // Retry deterministically so both color-swapped games use the same valid opening.
  for (let attempt = 0; attempt < 100; attempt++) {
    const random = makeRandom((seed + attempt * 104729) >>> 0);
    let position = rules.parseFEN(rules.START_FEN);
    const history = [rules.toFEN(position)];
    const moves = [];
    const repetitions = new Map();
    const addHistory = current => {
      const key = rules.repetitionKey(current);
      repetitions.set(key, (repetitions.get(key) || 0) + 1);
    };
    addHistory(position);

    let valid = true;
    for (let ply = 0; ply < OPENING_PLIES; ply++) {
      const legal = rules.generateLegalMoves(position);
      if (!legal.length) {
        valid = false;
        break;
      }
      const move = legal[Math.floor(random() * legal.length)];
      moves.push(moveToUci(move));
      position = move.nextPosition;
      history.push(rules.toFEN(position));
      addHistory(position);

      const count = repetitions.get(rules.repetitionKey(position)) || 0;
      if (position.halfmoveClock >= 100 || count >= 3 ||
          position.halfmoveClock >= 150 || count >= 5 ||
          rules.insufficientMaterial(position.board)) {
        valid = false;
        break;
      }
    }

    if (valid && moves.length === OPENING_PLIES) return { position, history, moves };
  }

  throw new Error("Could not generate a playable random opening for seed " + seed);
}
function countHistory(history) {
  const counts = new Map();
  for (const fen of history) {
    const key = rules.repetitionKey(rules.parseFEN(fen));
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function recordPosition(position, history, counts) {
  const fen = rules.toFEN(position);
  history.push(fen);
  const key = rules.repetitionKey(position);
  counts.set(key, (counts.get(key) || 0) + 1);
}

function playGame(seed, newEngineWhite) {
  const opening = createOpening(seed);
  let position = opening.position;
  const history = opening.history.slice();
  const counts = countHistory(history);
  const moves = opening.moves.slice();

  let oldNodes = 0;
  let newNodes = 0;
  let oldSearchMs = 0;
  let newSearchMs = 0;
  let oldTurns = 0;
  let newTurns = 0;
  let maxCompletedDepth = 0;
  const started = performance.now();

  function finish(winner, reason, extra = {}) {
    const newColor = newEngineWhite ? "white" : "black";
    const newResult = winner === "draw" ? "draw" : winner === newColor ? "win" : "loss";
    return {
      seed,
      newColor: newColor,
      winner,
      newResult,
      reason,
      depth: DEPTH,
      openingMoves: opening.moves,
      pliesAfterOpening: moves.length - opening.moves.length,
      totalPlies: moves.length,
      oldTurns,
      newTurns,
      oldNodes,
      newNodes,
      oldSearchMs: Math.round(oldSearchMs),
      newSearchMs: Math.round(newSearchMs),
      totalWallMs: Math.round(performance.now() - started),
      finalFen: rules.toFEN(position),
      moves,
      ...extra
    };
  }

  for (let ply = 0; ply < MAX_GAME_PLIES; ply++) {
    const legal = rules.generateLegalMoves(position);

    // Mate and stalemate take precedence over automatic draw checks.
    if (!legal.length) {
      if (rules.isInCheck(position)) {
        return finish(position.turn === "w" ? "black" : "white", "checkmate");
      }
      return finish("draw", "stalemate");
    }

    const key = rules.repetitionKey(position);
    const repetitions = counts.get(key) || 0;

    if (position.halfmoveClock >= 150) return finish("draw", "75-move automatic draw");
    if (repetitions >= 5) return finish("draw", "fivefold automatic draw");
    if (rules.insufficientMaterial(position.board)) return finish("draw", "insufficient material");

    const isNewTurn = (position.turn === "w") === newEngineWhite;
    const engine = isNewTurn ? newEngine : oldEngine;
    const result = engine.findBestMove(position, DEPTH, history);

    if (isNewTurn) {
      newTurns++;
      newNodes += result.nodes || 0;
      newSearchMs += result.timeMs || 0;
    } else {
      oldTurns++;
      oldNodes += result.nodes || 0;
      oldSearchMs += result.timeMs || 0;
    }
    maxCompletedDepth = Math.max(maxCompletedDepth, result.depth || 0);

    // Same claim policy as game.js: a side claims when the right exists
    // and its chosen search score is not positive.
    if (position.halfmoveClock >= 100 && result.score <= 0) {
      return finish("draw", "50-move claim");
    }
    if (repetitions >= 3 && result.score <= 0) {
      return finish("draw", "threefold claim");
    }

    if (!result.move) return finish("draw", "engine returned no move");

    moves.push(moveToUci(result.move));
    position = result.move.nextPosition;
    recordPosition(position, history, counts);
  }

  throw new Error(
    "Game exceeded the safety limit without a chess ending; seed=" + seed +
    ", newWhite=" + newEngineWhite
  );
}

const games = [];
// Each seed is played twice from the exact same opening, with colors reversed.
const firstSeed = 20261206 + shard * 2;
for (let seed = firstSeed; seed < firstSeed + 2; seed++) {
  games.push(playGame(seed, true));
  games.push(playGame(seed, false));
}

const outputDir = path.resolve(process.cwd(), "tournament-results");
fs.mkdirSync(outputDir, { recursive: true });
const outputPath = path.join(outputDir, "shard-" + shard + ".json");
fs.writeFileSync(outputPath, JSON.stringify({
  shard,
  depth: DEPTH,
  gamesPerShard: games.length,
  generatedAt: new Date().toISOString(),
  games
}, null, 2));

const tally = games.reduce((sum, game) => {
  sum[game.newResult]++;
  sum.newNodes += game.newNodes;
  sum.oldNodes += game.oldNodes;
  sum.newSearchMs += game.newSearchMs;
  sum.oldSearchMs += game.oldSearchMs;
  return sum;
}, { win: 0, draw: 0, loss: 0, newNodes: 0, oldNodes: 0, newSearchMs: 0, oldSearchMs: 0 });

console.log(JSON.stringify({
  shard,
  games: games.length,
  newEngine: { wins: tally.win, draws: tally.draw, losses: tally.loss },
  totals: {
    newNodes: tally.newNodes,
    oldNodes: tally.oldNodes,
    newSearchMs: Math.round(tally.newSearchMs),
    oldSearchMs: Math.round(tally.oldSearchMs)
  },
  results: games.map(g => ({
    seed: g.seed,
    newColor: g.newColor,
    result: g.newResult,
    reason: g.reason,
    plies: g.totalPlies
  }))
}, null, 2));

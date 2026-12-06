"use strict";

// 24-game depth-5 tournament: current SHACH search with draw-claim
// awareness vs. a test-only copy with that search feature disabled.
// The production source files are read only; the comparison copy is in memory.
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const rulesSource = fs.readFileSync(path.join("chess-modular", "chess-rules.js"), "utf8");
const originalAiSource = fs.readFileSync(path.join("chess-modular", "ai.js"), "utf8");

const claimFunction =
  /function canClaimSearchDraw\(position, search, key\) \{\s*return position\.halfmoveClock >= 100 \|\|\s*searchRepetitionCount\(search, key\) >= 3;\s*\}/;

if (!claimFunction.test(originalAiSource)) {
  throw new Error("Could not find the expected canClaimSearchDraw function in current SHACH ai.js.");
}
if (!/return\s*\{\s*move:\s*bestMove,\s*score:\s*bestScore/.test(originalAiSource)) {
  throw new Error("Current SHACH findBestMove does not return its final score.");
}

function makeTestVersion(aiSource, disableClaimFeature) {
  if (!disableClaimFeature) return aiSource;

  const changed = aiSource.replace(
    claimFunction,
    "function canClaimSearchDraw(position, search, key) { return false; }"
  );
  if (changed === aiSource) {
    throw new Error("Could not disable canClaimSearchDraw in the in-memory test copy.");
  }
  return changed;
}

function loadEngine(aiSource) {
  const sandbox = { console };
  const combinedSource = [
    rulesSource,
    aiSource,
    "globalThis.__engine = { parseFEN, toFEN, generateLegalMoves, moveToUci, repetitionKey, insufficientMaterial, isInCheck, findBestMove };"
  ].join("\n");

  vm.runInNewContext(combinedSource, sandbox, { timeout: 30000 });
  return sandbox.__engine;
}

const withClaims = loadEngine(makeTestVersion(originalAiSource, false));
const withoutClaims = loadEngine(makeTestVersion(originalAiSource, true));

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const DEPTH = 5;

// Twelve distinct, legal opening positions. Each is played twice,
// with the two engine versions swapping colors.
const OPENINGS = [
  { name: "Ruy Lopez", moves: ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"] },
  { name: "Sicilian Defense", moves: ["e2e4", "c7c5", "g1f3", "d7d6", "d2d4", "c5d4"] },
  { name: "Queen's Gambit", moves: ["d2d4", "d7d5", "c2c4", "e7e6", "b1c3", "g8f6"] },
  { name: "Italian Game", moves: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "f8c5"] },
  { name: "French Defense", moves: ["e2e4", "e7e6", "d2d4", "d7d5", "b1c3", "g8f6"] },
  { name: "Caro-Kann Defense", moves: ["e2e4", "c7c6", "d2d4", "d7d5", "b1c3", "d5e4"] },
  { name: "Scandinavian Defense", moves: ["e2e4", "d7d5", "e4d5", "d8d5", "b1c3", "d5a5"] },
  { name: "King's Indian Defense", moves: ["d2d4", "g8f6", "c2c4", "g7g6", "b1c3", "f8g7"] },
  { name: "Slav Defense", moves: ["d2d4", "d7d5", "c2c4", "c7c6", "g1f3", "g8f6"] },
  { name: "English Opening", moves: ["c2c4", "e7e5", "b1c3", "g8f6", "g2g3", "d7d5"] },
  { name: "Four Knights", moves: ["e2e4", "e7e5", "g1f3", "b8c6", "b1c3", "g8f6"] },
  { name: "Pirc Defense", moves: ["e2e4", "d7d6", "d2d4", "g8f6", "b1c3", "g7g6"] }
];

function prepareOpening(openingMoves) {
  let position = withClaims.parseFEN(START_FEN);
  const history = [withClaims.toFEN(position)];

  for (const uci of openingMoves) {
    const move = withClaims.generateLegalMoves(position)
      .find(candidate => withClaims.moveToUci(candidate) === uci);
    if (!move) throw new Error("Illegal opening move: " + uci);
    position = move.nextPosition;
    history.push(withClaims.toFEN(position));
  }
  return { position, history };
}

function countCurrentOccurrences(engine, position, history) {
  const key = engine.repetitionKey(position);
  let count = 0;
  for (const fen of history) {
    if (engine.repetitionKey(engine.parseFEN(fen)) === key) count++;
  }
  return count;
}

function playGame(opening, openingIndex, gameNumber, withClaimsColor) {
  const initial = prepareOpening(opening.moves);
  let position = initial.position;
  const history = initial.history.slice();
  const historyKeys = history.map(fen => withClaims.repetitionKey(withClaims.parseFEN(fen)));

  const moves = opening.moves.map((uci, index) => ({
    ply: index + 1,
    side: index % 2 === 0 ? "w" : "b",
    engine: "opening",
    uci,
    opening: true
  }));

  const stats = {
    withClaims: { moves: 0, nodes: 0, searchMs: 0 },
    withoutClaims: { moves: 0, nodes: 0, searchMs: 0 }
  };

  function finishGame(end, winner) {
    const record = {
      gameNumber,
      opening: opening.name,
      openingNumber: openingIndex + 1,
      withClaimsColor: withClaimsColor === "w" ? "White" : "Black",
      depth: DEPTH,
      plies: moves.length,
      end,
      winner,
      finalFen: withClaims.toFEN(position),
      stats,
      moves
    };

    console.log(
      "END " + gameNumber + "/24 | " + opening.name +
      " | " + end + " | winner " + winner + " | plies " + moves.length
    );
    return record;
  }

  console.log(
    "START " + gameNumber + "/24 | " + opening.name +
    " | with-claims: " + (withClaimsColor === "w" ? "White" : "Black") +
    " | depth " + DEPTH
  );

  while (true) {
    const legalMoves = withClaims.generateLegalMoves(position);

    // Mate and stalemate take priority over draw counters.
    if (legalMoves.length === 0) {
      const inCheck = withClaims.isInCheck(position);
      const winnerColor = position.turn === "w" ? "b" : "w";
      const winner = inCheck
        ? (winnerColor === withClaimsColor ? "withClaims" : "withoutClaims")
        : "draw";
      return finishGame(inCheck ? "checkmate" : "stalemate", winner);
    }

    const repetitions = countCurrentOccurrences(withClaims, position, history);

    // Automatic FIDE draws: 75-move rule, fivefold repetition, or
    // insufficient material. There is deliberately no artificial ply limit.
    if (position.halfmoveClock >= 150 || repetitions >= 5 ||
        withClaims.insufficientMaterial(position.board)) {
      const end = position.halfmoveClock >= 150 ? "75-move rule" :
        repetitions >= 5 ? "fivefold repetition" : "insufficient material";
      return finishGame(end, "draw");
    }

    const versionName = position.turn === withClaimsColor ? "withClaims" : "withoutClaims";
    const engine = versionName === "withClaims" ? withClaims : withoutClaims;
    const result = engine.findBestMove(position, DEPTH, history);

    stats[versionName].moves++;
    stats[versionName].nodes += result.nodes;
    stats[versionName].searchMs += result.timeMs;

    // The actual game allows the player to claim a draw when the current
    // position is threefold-repeated or the 50-move counter has reached 100.
    // Both test versions use the same game-level claim rule.
    const drawCanBeClaimed = position.halfmoveClock >= 100 || repetitions >= 3;
    if (drawCanBeClaimed && result.score <= 0) {
      const end = position.halfmoveClock >= 100
        ? "claimed 50-move draw"
        : "claimed threefold draw";
      return finishGame(end, "draw");
    }

    if (!result.move) throw new Error("Engine returned no move in a live position.");

    const uci = engine.moveToUci(result.move);
    const chosenMove = legalMoves.find(candidate => withClaims.moveToUci(candidate) === uci);
    if (!chosenMove) throw new Error("Engine returned an illegal move: " + uci);

    moves.push({
      ply: moves.length + 1,
      side: position.turn,
      engine: versionName,
      uci,
      score: result.score,
      nodes: result.nodes,
      searchMs: result.timeMs
    });

    position = chosenMove.nextPosition;
    history.push(withClaims.toFEN(position));
    historyKeys.push(withClaims.repetitionKey(position));

    if (moves.length % 24 === 0) {
      console.log(
        "PROGRESS " + gameNumber + "/24 | plies " + moves.length +
        " | halfmoveClock " + position.halfmoveClock +
        " | repetitions " + countCurrentOccurrences(withClaims, position, history)
      );
    }
  }
}

const games = [];
let gameNumber = 0;
for (let index = 0; index < OPENINGS.length; index++) {
  gameNumber++;
  games.push(playGame(OPENINGS[index], index, gameNumber, "w"));
  gameNumber++;
  games.push(playGame(OPENINGS[index], index, gameNumber, "b"));
}

const totals = {
  withClaims: { wins: 0, draws: 0, losses: 0, moves: 0, nodes: 0, searchMs: 0 },
  withoutClaims: { wins: 0, draws: 0, losses: 0, moves: 0, nodes: 0, searchMs: 0 }
};

for (const game of games) {
  for (const version of ["withClaims", "withoutClaims"]) {
    const outcome = game.winner === "draw" ? "draw" :
      game.winner === version ? "wins" : "losses";
    if (outcome === "draw") totals[version].draws++;
    else totals[version][outcome]++;
    totals[version].moves += game.stats[version].moves;
    totals[version].nodes += game.stats[version].nodes;
    totals[version].searchMs += game.stats[version].searchMs;
  }
}

const pairs = [];
for (let index = 0; index < games.length; index += 2) {
  const whiteGame = games[index];
  const blackGame = games[index + 1];
  const sameMoves = whiteGame.moves.map(move => move.uci).join(" ") ===
    blackGame.moves.map(move => move.uci).join(" ");
  pairs.push({
    opening: whiteGame.opening,
    withClaimsWhite: whiteGame.winner === "draw" ? "draw" : whiteGame.winner === "withClaims" ? "win" : "loss",
    withClaimsBlack: blackGame.winner === "draw" ? "draw" : blackGame.winner === "withClaims" ? "win" : "loss",
    sameMoveSequence: sameMoves,
    plies: [whiteGame.plies, blackGame.plies]
  });
}

const summary = {
  depth: DEPTH,
  gamesPlayed: games.length,
  openingPairs: OPENINGS.length,
  plyLimit: null,
  simultaneousGames: false,
  comparison: "Current canClaimSearchDraw behavior enabled vs. disabled in an in-memory test copy",
  endings: "Checkmate, stalemate, claimed 50-move/threefold draws, automatic 75-move/fivefold draws, and insufficient material",
  totals,
  pairs
};

console.log("SUMMARY " + JSON.stringify(summary, null, 2));
fs.writeFileSync(
  "tournament-depth5-24-results.json",
  JSON.stringify({ summary, games }, null, 2)
);

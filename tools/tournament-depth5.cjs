"use strict";

// Depth-5 tournament: current SHACH engine vs. a test-only copy with
// canClaimSearchDraw disabled. Production files are never modified.
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const rulesSource = fs.readFileSync(path.join("chess-modular", "chess-rules.js"), "utf8");
const originalAiSource = fs.readFileSync(path.join("chess-modular", "ai.js"), "utf8");

const claimFunction = /function canClaimSearchDraw\(position, search, key\) \{\s*return position\.halfmoveClock >= 100 \|\|\s*searchRepetitionCount\(search, key\) >= 3;\s*\}/;
if (!claimFunction.test(originalAiSource)) {
  throw new Error("Could not find canClaimSearchDraw in the checked-out SHACH engine.");
}

function instrumentForTournament(aiSource, disableClaimFeature) {
  let source = aiSource;
  if (disableClaimFeature) {
    source = source.replace(claimFunction, "function canClaimSearchDraw(position, search, key) { return false; }");
  }

  // findBestMove currently omits the final score from its public result.
  // Expose that score in this in-memory test copy only, so the match runner
  // can simulate the game's draw-claim decision. No production file is edited.
  const declarations = "  let bestMove = rootMoves[0];\n  let completedDepth = 0;";
  const declarationsWithScore = "  let bestMove = rootMoves[0];\n  let bestScore = -Infinity;\n  let completedDepth = 0;";
  const declarationCount = source.split(declarations).length - 1;
  if (declarationCount !== 1) throw new Error("Unexpected findBestMove structure (declaration).");
  source = source.replace(declarations, declarationsWithScore);

  const scoreAssignment = "    bestMove = result.move;\n    completedDepth = depth;";
  const scoreAssignmentWithScore = "    bestMove = result.move;\n    bestScore = result.score;\n    completedDepth = depth;";
  if (!source.includes(scoreAssignment)) throw new Error("Unexpected findBestMove structure (score assignment).");
  source = source.replace(scoreAssignment, scoreAssignmentWithScore);

  const resultLine = "  return { move: bestMove, depth: completedDepth, nodes: search.nodes, timeMs: Date.now() - startTime };";
  const resultLineWithScore = "  return { move: bestMove, score: bestScore, depth: completedDepth, nodes: search.nodes, timeMs: Date.now() - startTime };";
  if (!source.includes(resultLine)) throw new Error("Unexpected findBestMove structure (return value).");
  source = source.replace(resultLine, resultLineWithScore);

  return source;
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

const withClaims = loadEngine(instrumentForTournament(originalAiSource, false));
const withoutClaims = loadEngine(instrumentForTournament(originalAiSource, true));

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const DEPTH = 5;

// Same three opening positions as the earlier depth-3 tournament.
// Each opening is played twice, with the versions swapping colors.
const OPENINGS = [
  {
    name: "Ruy Lopez",
    moves: ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"]
  },
  {
    name: "Sicilian",
    moves: ["e2e4", "c7c5", "g1f3", "d7d6", "d2d4", "c5d4"]
  },
  {
    name: "Queen's Gambit",
    moves: ["d2d4", "d7d5", "c2c4", "e7e6", "b1c3", "g8f6"]
  }
];

function prepareOpening(openingMoves) {
  let position = withClaims.parseFEN(START_FEN);
  const history = [withClaims.toFEN(position)];
  const historyKeys = [withClaims.repetitionKey(position)];

  for (const uci of openingMoves) {
    const move = withClaims.generateLegalMoves(position)
      .find(candidate => withClaims.moveToUci(candidate) === uci);
    if (!move) throw new Error("Illegal opening move: " + uci);
    position = move.nextPosition;
    history.push(withClaims.toFEN(position));
    historyKeys.push(withClaims.repetitionKey(position));
  }

  return { position, history, historyKeys };
}

function countCurrentOccurrences(engine, position, historyKeys) {
  const key = engine.repetitionKey(position);
  let count = 0;
  for (const existingKey of historyKeys) {
    if (existingKey === key) count++;
  }
  return count;
}

function playGame(opening, openingIndex, withClaimsColor) {
  const initial = prepareOpening(opening.moves);
  let position = initial.position;
  const history = initial.history.slice();
  const historyKeys = initial.historyKeys.slice();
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

  console.log(
    "START game " + (openingIndex + 1) +
    " | " + opening.name +
    " | with-claim side: " + (withClaimsColor === "w" ? "White" : "Black") +
    " | depth " + DEPTH
  );

  while (true) {
    const legalMoves = withClaims.generateLegalMoves(position);

    if (legalMoves.length === 0) {
      const inCheck = withClaims.isInCheck(position);
      const winnerColor = position.turn === "w" ? "b" : "w";
      const winner = inCheck
        ? (winnerColor === withClaimsColor ? "withClaims" : "withoutClaims")
        : "draw";
      const end = inCheck ? "checkmate" : "stalemate";
      return finishGame(end, winner);
    }

    const repetitions = countCurrentOccurrences(withClaims, position, historyKeys);

    // Official automatic-draw conditions: 75 moves without a pawn move or
    // capture, fivefold repetition, or insufficient mating material.
    if (position.halfmoveClock >= 150 || repetitions >= 5 ||
        withClaims.insufficientMaterial(position.board)) {
      return finishGame(
        position.halfmoveClock >= 150 ? "75-move rule" :
          repetitions >= 5 ? "fivefold repetition" : "insufficient material",
        "draw"
      );
    }

    const withVersionToMove = position.turn === withClaimsColor;
    const versionName = withVersionToMove ? "withClaims" : "withoutClaims";
    const engine = withVersionToMove ? withClaims : withoutClaims;

    const result = engine.findBestMove(position, DEPTH, history);
    stats[versionName].moves++;
    stats[versionName].nodes += result.nodes;
    stats[versionName].searchMs += result.timeMs;

    // A player may claim a draw after the current position has occurred
    // three times or the 50-move counter has reached 100 half-moves.
    const drawCanBeClaimed = position.halfmoveClock >= 100 || repetitions >= 3;
    if (drawCanBeClaimed && result.score <= 0) {
      return finishGame(
        position.halfmoveClock >= 100 ? "claimed 50-move draw" : "claimed threefold draw",
        "draw"
      );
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

    if (moves.length % 20 === 0) {
      console.log(
        "PROGRESS game " + (openingIndex + 1) +
        " | plies " + moves.length +
        " | halfmoveClock " + position.halfmoveClock +
        " | repetitions " + countCurrentOccurrences(withClaims, position, historyKeys)
      );
    }
  }

  function finishGame(end, winner) {
    const record = {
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
      "END game " + (openingIndex + 1) +
      " | " + end +
      " | winner " + winner +
      " | plies " + moves.length
    );
    return record;
  }
}

const games = [];
for (let index = 0; index < OPENINGS.length; index++) {
  games.push(playGame(OPENINGS[index], index, "w"));
  games.push(playGame(OPENINGS[index], index, "b"));
}

const totals = {
  withClaims: { wins: 0, draws: 0, losses: 0, moves: 0, nodes: 0, searchMs: 0 },
  withoutClaims: { wins: 0, draws: 0, losses: 0, moves: 0, nodes: 0, searchMs: 0 }
};

for (const game of games) {
  const other = game.winner === "draw" ? "draw" :
    game.winner === "withClaims" ? "withoutClaims" : "withClaims";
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

const summary = {
  depth: DEPTH,
  gamesPlayed: games.length,
  plyLimit: null,
  endings: "Checkmate, stalemate, claimable 50-move/threefold draws, automatic 75-move/fivefold draws, and insufficient material",
  totals
};

console.log("SUMMARY " + JSON.stringify(summary, null, 2));
fs.writeFileSync("tournament-depth5-results.json", JSON.stringify({ summary, games }, null, 2));

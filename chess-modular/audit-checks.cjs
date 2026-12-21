"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

let mockedClockTime = 1000;
const context = vm.createContext({ console, Math, Date, performance: { now: () => mockedClockTime } });
const run = (source) => vm.runInContext(source, context);

const rulesSource = fs.readFileSync("chess-rules.js", "utf8");
const aiSource = fs.readFileSync("ai.js", "utf8");
run(rulesSource);
run(aiSource);

// The same king-move distance is used by pawn and endgame evaluation.
const kingMoveDistanceFunction = aiSource.match(/function kingMoveDistance\(rowA, colA, rowB, colB\) \{[\s\S]*?\n\}/);
assert.ok(kingMoveDistanceFunction, "Missing shared king-move distance helper");
run(kingMoveDistanceFunction[0]);
assert.deepEqual(Array.from(run("[kingMoveDistance(3, 4, 6, 8), kingMoveDistance(2, 2, 2, 2), kingMoveDistance(1, 1, 4, 4)]")), [4, 0, 3]);
assert.equal((aiSource.match(/kingMoveDistance\(/g) || []).length, 4,
  "Pawn and lone-king evaluation must use the shared distance helper");

// Perft: standard opening-position counts.
run(`
function perft(position, depth) {
  if (depth === 0) return 1;
  let nodes = 0;
  for (const move of generateLegalMoves(position)) {
    nodes += perft(move.nextPosition, depth - 1);
  }
  return nodes;
}
`);
const counts = Array.from(run("[1, 2, 3, 4].map(d => perft(parseFEN(START_FEN), d))"));
assert.deepEqual(counts, [20, 400, 8902, 197281]);

// Additional reference perft positions exercise castling, checks, en-passant,
// promotion captures, and difficult endgame move-generation cases.
const extendedPerftCounts = run(`
(() => {
  const cases = [
    {
      fen: "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
      depths: 3
    },
    {
      fen: "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
      depths: 4
    },
    {
      fen: "r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1",
      depths: 4
    },
    {
      fen: "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
      depths: 3
    },
    {
      fen: "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
      depths: 3
    },
    {
      fen: "rnbqkbnr/p3pppp/2p5/1pPp4/3P4/8/PP2PPPP/RNBQKBNR w KQkq b6 0 4",
      depths: 3
    }
  ];
  return cases.map(({ fen, depths }) =>
    Array.from({ length: depths }, (_, index) => perft(parseFEN(fen), index + 1))
  );
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(extendedPerftCounts)), [
  [48, 2039, 97862],
  [14, 191, 2812, 43238],
  [6, 264, 9467, 422333],
  [44, 1486, 62379],
  [46, 2079, 89890],
  [29, 811, 23509]
]);

// FEN's halfmove and fullmove counters are explicit numeric fields.
assert.deepEqual(Array.from(run('(() => { const position = parseFEN("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 100 42"); return [position.halfmoveClock, position.fullmoveNumber]; })()')), [100, 42]);

// FEN side-to-move and en-passant fields are required and parsed directly.
const fenMetadata = run('(() => { const position = parseFEN("rnbqkbnr/ppp1pppp/8/3p4/8/8/PPPPPPPP/RNBQKBNR w KQkq d6 7 23"); return [position.turn, position.enPassant.row, position.enPassant.col, position.halfmoveClock, position.fullmoveNumber]; })()');
assert.deepEqual(Array.from(fenMetadata), ["w", 2, 3, 7, 23]);

// hasLegalMove uses its own early-exit path and must agree on terminal positions.
assert.equal(run('hasLegalMove(parseFEN(START_FEN))'), true);
assert.equal(run('hasLegalMove(parseFEN("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1"))'), false);
assert.equal(run('hasLegalMove(parseFEN("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"))'), false);

// Load the actual repetition-key helpers from game.js.
const gameSource = fs.readFileSync("game.js", "utf8");

const splitHtmlSource = fs.readFileSync("index.html", "utf8");
const standaloneHtmlSource = fs.readFileSync("../SHACH-ALL-IN-ONE.html", "utf8");
for (const [name, html] of [
  ["split", splitHtmlSource],
  ["standalone", standaloneHtmlSource]
]) {
  assert.ok(html.includes('id="status"'), name + " build must keep the live status area");
  assert.ok(!html.includes("mode-card") && !html.includes("modeLabel"),
    name + " build must not include the redundant mode card");
}
assert.ok(!gameSource.includes("modeLabel"), "The unused mode-label UI binding must be removed");

for (const [name, html] of [
  ["split", splitHtmlSource],
  ["standalone", standaloneHtmlSource]
]) {
  assert.ok(html.includes('class="setup-credit">נבנה על ידי יהודה רוטמן</span>'),
    name + " build must display the creator credit on the setup screen");
}

const endGameFunction = gameSource.match(/function endGame\(message\) \{[\s\S]*?\n\}/);
const endGameAndRenderFunction = gameSource.match(/function endGameAndRender\(message\) \{[\s\S]*?\n\}/);
assert.ok(endGameFunction && endGameAndRenderFunction, "Missing shared end-and-render helper");
assert.equal((gameSource.match(/endGameAndRender\(/g) || []).length, 5,
  "The four local UI endings share one immediate-render path");
const immediateEndBehavior = run(`
(() => {
  const game = { finished: false, clock: { startedAt: 123 } };
  let status = "", renders = 0;
  function setStatus(message) { status = message; }
  function render() { renders++; }
  ${endGameFunction[0]}
  ${endGameAndRenderFunction[0]}
  endGameAndRender("finished");
  return [game.finished, game.clock.startedAt, status, renders];
})()
`);
assert.deepEqual(Array.from(immediateEndBehavior), [true, null, "finished", 1]);

// Local and online clocks must use a monotonic source, not the adjustable system clock.
const clockNowStart = gameSource.indexOf("function clockNow() {");
const clockNowEnd = gameSource.indexOf("\n}", clockNowStart);
assert.ok(clockNowStart >= 0 && clockNowEnd > clockNowStart, "Missing monotonic clock helper");
run(gameSource.slice(clockNowStart, clockNowEnd + 2));
const clockIndexFunction = gameSource.match(/function clockIndex\(color\) \{[\s\S]*?\n\}/);
assert.ok(clockIndexFunction, "Missing clock index helper");
run(clockIndexFunction[0]);
assert.deepEqual(Array.from(run('[clockIndex("w"), clockIndex("b")]')), [0, 1]);
assert.equal(run("clockNow()"), 1000);
mockedClockTime = 1500;
assert.equal(run("clockNow()"), 1500);
assert.ok(!gameSource.includes("Date.now()"), "The game clock must not depend on adjustable system time");

// The evaluation bar converts the computer's side-to-move score to White's view.
const scoreExpression = gameSource.match(/updateAnalysisBar\((computerColor === "w" \? result\.score : -result\.score)\);/);
assert.ok(scoreExpression, "Missing inline score perspective conversion");
assert.equal(run(`((computerColor, result) => ${scoreExpression[1]})( "w", { score: 125 })`), 125);
assert.equal(run(`((computerColor, result) => ${scoreExpression[1]})( "b", { score: 125 })`), -125);
assert.equal(run(`((computerColor, result) => ${scoreExpression[1]})( "w", { score: -75 })`), -75);
assert.equal(run(`((computerColor, result) => ${scoreExpression[1]})( "b", { score: -75 })`), 75);

// Clock snapshots are applied once at the server-message boundary, before event handling.
const onlineClockChecksSource = fs.readFileSync("online.js", "utf8");
const onlineDisconnectHandler = onlineClockChecksSource.match(/function handleOnlineDisconnect\(message, canContinue = false\) \{[\s\S]*?\n\}/);
assert.ok(onlineDisconnectHandler && onlineDisconnectHandler[0].includes("online.ready = canContinue;") &&
  onlineDisconnectHandler[0].includes("online.opponentDisconnected = canContinue;") &&
  onlineDisconnectHandler[0].includes("render();") && onlineDisconnectHandler[0].includes("setStatus(message);"));
const disconnectPeerBranch = onlineClockChecksSource.match(/case "peer_disconnected":[\s\S]*?break;/);
const disconnectSocketStart = onlineClockChecksSource.indexOf('thisSocket.addEventListener("close", () => {');
const disconnectSocketEnd = onlineClockChecksSource.indexOf("\n  });", disconnectSocketStart);
const disconnectSocketBranch = onlineClockChecksSource.slice(disconnectSocketStart, disconnectSocketEnd);
assert.ok(disconnectPeerBranch?.[0].includes("handleOnlineDisconnect(message.seatFreed"));
assert.ok(disconnectPeerBranch[0].includes("game.position.turn === online.color"),
  "Disconnect status must reflect whose turn it is");

const peerDisconnectStatusResults = run(`
(() => {
  const statuses = [];
  const online = { color: "w" };
  const game = { position: { turn: "w" } };
  function handleOnlineDisconnect(message, canContinue = false) {
    statuses.push({ message, canContinue });
  }
  function dispatch(message) {
    switch (message.type) {
      ${disconnectPeerBranch[0]}
    }
  }
  dispatch({ type: "peer_disconnected", seatFreed: false });
  game.position.turn = "b";
  dispatch({ type: "peer_disconnected", seatFreed: false });
  dispatch({ type: "peer_disconnected", seatFreed: true });
  return statuses;
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(peerDisconnectStatusResults)), [
  { message: "היריב התנתק. זה תורך — אפשר להמשיך לשחק.", canContinue: true },
  { message: "היריב התנתק. השעון שלו ממשיך לרדת.", canContinue: true },
  { message: "היריב לא חזר. המקום שלו בחדר התפנה ואפשר לצרף שחקן אחר.", canContinue: false }
]);
assert.ok(disconnectSocketBranch.includes('handleOnlineDisconnect("החיבור לשרת נסגר.'));
for (const branch of [disconnectPeerBranch[0], disconnectSocketBranch]) {
  assert.ok(!branch.includes("online.ready = false;") && !branch.includes("render();") && !branch.includes("setStatus("),
    "Both disconnect paths delegate their shared state and UI update");
}
const onlineDisconnectBehavior = run(`
(() => {
  const online = { ready: true, opponentDisconnected: false };
  const snapshot = {
    initialMs: 300000, incrementMs: 0, remaining: [10000, 12000],
    activeColor: "w", running: true, receivedAt: 1000
  };
  const game = { clock: { onlineSnapshot: snapshot } };
  let renders = 0, status = "";
  function render() { renders++; }
  function setStatus(message) { status = message; }
  ${onlineDisconnectHandler[0]}
  handleOnlineDisconnect("peer disconnected", true);
  return {
    ready: online.ready,
    opponentDisconnected: online.opponentDisconnected,
    renders,
    status,
    sameSnapshot: game.clock.onlineSnapshot === snapshot,
    running: game.clock.onlineSnapshot.running,
    remaining: game.clock.onlineSnapshot.remaining,
    receivedAt: game.clock.onlineSnapshot.receivedAt
  };
})()
`);
assert.equal(onlineDisconnectBehavior.ready, true);
assert.equal(onlineDisconnectBehavior.opponentDisconnected, true);
assert.equal(onlineDisconnectBehavior.renders, 1);
assert.equal(onlineDisconnectBehavior.status, "peer disconnected");
assert.equal(onlineDisconnectBehavior.sameSnapshot, true);
assert.equal(onlineDisconnectBehavior.running, true,
  "A client disconnect must not freeze the server's online clock");
assert.deepEqual(Array.from(onlineDisconnectBehavior.remaining), [10000, 12000]);
assert.equal(onlineDisconnectBehavior.receivedAt, 1000);

const localSocketDisconnectBehavior = run(`
(() => {
  const online = { ready: true, opponentDisconnected: true };
  let renders = 0;
  function render() { renders++; }
  function setStatus() {}
  ${onlineDisconnectHandler[0]}
  handleOnlineDisconnect("socket closed");
  return { ready: online.ready, opponentDisconnected: online.opponentDisconnected, renders };
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(localSocketDisconnectBehavior)), { ready: false, opponentDisconnected: false, renders: 1 });

const onlineClockSetter = gameSource.match(/function setOnlineClock\(snapshot\) \{[\s\S]*?\n\}/);
assert.ok(onlineClockSetter, "Missing online clock setter");
assert.ok(!onlineClockSetter[0].includes("updateClockDisplay()"), "Online clock setter must not duplicate a following render");

const applyServerState = onlineClockChecksSource.match(/function applyServerState\(message\) \{[\s\S]*?\n\}/);
assert.ok(applyServerState &&
  applyServerState[0].includes("game.position = parseFEN(message.fen);") &&
  applyServerState[0].includes("game.history = message.history;") &&
  applyServerState[0].includes("game.moveList = message.moves;") &&
  applyServerState[0].includes("game.finished = message.finished;") &&
  applyServerState[0].includes("render();") &&
  !applyServerState[0].includes("setOnlineClock("),
  "Full room snapshots update position state; the message dispatcher owns clock updates");
assert.ok(!applyServerState[0].includes("Array.isArray(message.") &&
  !applyServerState[0].includes("if (message.fen)") &&
  !applyServerState[0].includes("if (message.clock)"),
  "The server snapshot guarantees required fields");

const applyStateResult = run(`
(() => {
  const message = {
    fen: "after-move",
    history: ["start", "after-move"],
    moves: ["e2e4"],
    finished: true
  };
  const game = { position: null, history: [], moveList: [], finished: false, thinking: true };
  let clockUpdates = 0, clearCount = 0, renderCount = 0;
  function parseFEN(fen) { return { fen }; }
  function setOnlineClock() { clockUpdates++; }
  function clearSelection() { clearCount++; }
  function render() { renderCount++; }
  ${applyServerState[0]}
  applyServerState(message);
  return {
    fen: game.position.fen,
    history: game.history,
    moves: game.moveList,
    finished: game.finished,
    thinking: game.thinking,
    clockUpdates,
    clearCount,
    renderCount
  };
})()
`);
assert.equal(applyStateResult.fen, "after-move");
assert.deepEqual(Array.from(applyStateResult.history), ["start", "after-move"]);
assert.deepEqual(Array.from(applyStateResult.moves), ["e2e4"]);
assert.equal(applyStateResult.finished, true);
assert.equal(applyStateResult.thinking, false);
assert.equal(applyStateResult.clockUpdates, 0);
assert.equal(applyStateResult.clearCount, 1);
assert.equal(applyStateResult.renderCount, 1);

const serverMessageHandler = onlineClockChecksSource.match(/function onServerMessage\(event\) \{[\s\S]*?\n\}/);
assert.ok(serverMessageHandler &&
  serverMessageHandler[0].includes("if (message.clock) setOnlineClock(message.clock);") &&
  serverMessageHandler[0].indexOf("setOnlineClock(message.clock)") < serverMessageHandler[0].indexOf("switch (message.type)"),
  "The dispatcher updates each supplied clock snapshot before event-specific handling");
assert.equal((serverMessageHandler[0].match(/setOnlineClock\(message\.clock\)/g) || []).length, 1,
  "A server message must apply its clock snapshot at most once");

const clockDispatchResult = run(`
(() => {
  const online = { ready: false, opponentDisconnected: false, color: "w" };
  const game = { thinking: true, finished: false, position: { turn: "w" }, history: [], moveList: [] };
  let clock = null, clockUpdates = 0, renderCount = 0, endClock = null;
  function parseFEN(fen) { return { fen }; }
  function clearSelection() {}
  function setOnlineClock(snapshot) { clock = snapshot; clockUpdates++; }
  function render() { renderCount++; }
  function setStatus() {}
  function endGame() { game.finished = true; endClock = clock; }
  ${applyServerState[0]}
  ${endGameAndRenderFunction[0]}
  ${onlineDisconnectHandler[0]}
  ${serverMessageHandler[0]}
  const roomClock = { running: true };
  onServerMessage({ data: JSON.stringify({ type: "room_status", ready: true, opponentConnected: true, clock: roomClock }) });
  const roomStatus = { sameClock: clock?.running === roomClock.running, clockUpdates, ready: online.ready, renders: renderCount };
  onServerMessage({ data: JSON.stringify({ type: "peer_disconnected", seatFreed: false }) });
  const noClock = {
    clockUpdates, clockUnchanged: clock?.running === roomClock.running,
    ready: online.ready, opponentDisconnected: online.opponentDisconnected, renders: renderCount
  };
  const finalClock = { running: false };
  onServerMessage({ data: JSON.stringify({
    type: "game_over", message: "done",
    fen: "authoritative-fen", history: ["initial-fen", "authoritative-fen"],
    moves: ["d2d4"], finished: true, endMessage: "done", clock: finalClock
  }) });
  return {
    roomStatus,
    noClock,
    gameOver: {
      sameClock: clock?.running === finalClock.running,
      updatedBeforeEnd: endClock === clock,
      clockUpdates,
      thinking: game.thinking,
      finished: game.finished,
      fen: game.position.fen,
      history: game.history,
      moves: game.moveList,
      renders: renderCount
    }
  };
})()
`);
assert.equal(clockDispatchResult.roomStatus.sameClock, true);
assert.equal(clockDispatchResult.roomStatus.clockUpdates, 1);
assert.equal(clockDispatchResult.roomStatus.ready, true);
assert.equal(clockDispatchResult.roomStatus.renders, 1);
assert.equal(clockDispatchResult.noClock.clockUpdates, 1);
assert.equal(clockDispatchResult.noClock.clockUnchanged, true);
assert.equal(clockDispatchResult.noClock.ready, true,
  "A sudden peer disconnect keeps the reserved seat playable when it is our turn");
assert.equal(clockDispatchResult.noClock.opponentDisconnected, true);
assert.equal(clockDispatchResult.noClock.renders, 2);
assert.equal(clockDispatchResult.gameOver.sameClock, true);
assert.equal(clockDispatchResult.gameOver.updatedBeforeEnd, true);
assert.equal(clockDispatchResult.gameOver.clockUpdates, 2);
assert.equal(clockDispatchResult.gameOver.thinking, false);
assert.equal(clockDispatchResult.gameOver.finished, true);
assert.equal(clockDispatchResult.gameOver.fen, "authoritative-fen");
assert.deepEqual(Array.from(clockDispatchResult.gameOver.history), ["initial-fen", "authoritative-fen"]);
assert.deepEqual(Array.from(clockDispatchResult.gameOver.moves), ["d2d4"]);
assert.equal(clockDispatchResult.gameOver.renders, 4);

const acceptedMoveBranch = onlineClockChecksSource.match(/case "move_accepted":[\s\S]*?break;/);
assert.ok(acceptedMoveBranch &&
  acceptedMoveBranch[0].includes("if (!matchesServerPosition(game.position, message.fen)) applyServerState(message);") &&
  !acceptedMoveBranch[0].includes("setOnlineClock(") &&
  acceptedMoveBranch[0].includes("updateClockDisplay();"),
  "Accepted moves rely on the central clock update and refresh the clock directly when positions match");
assert.ok(!acceptedMoveBranch[0].includes("if (message.fen") &&
  !acceptedMoveBranch[0].includes("if (message.clock)"),
  "Accepted-move snapshots always include FEN and clock");

const matchesServerPositionFunction = onlineClockChecksSource.match(/function matchesServerPosition\(position, fen\) \{[\s\S]*?\n\}/);
assert.ok(matchesServerPositionFunction, "Missing canonical server-position comparison");
const positionComparisonCases = run(`
(() => {
  ${matchesServerPositionFunction[0]}
  const cases = [
    {
      name: "unused-en-passant-square",
      local: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
      server: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
      expected: true
    },
    {
      name: "pinned-en-passant-square",
      local: "k3r3/8/8/3pP3/8/8/8/4K3 w - d6 0 1",
      server: "k3r3/8/8/3pP3/8/8/8/4K3 w - - 0 1",
      expected: true
    },
    {
      name: "legal-en-passant-square",
      local: "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1",
      server: "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1",
      expected: true
    },
    {
      name: "missing-legal-en-passant-square",
      local: "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1",
      server: "4k3/8/8/8/3pP3/8/8/4K3 b - - 0 1",
      expected: false
    },
    {
      name: "halfmove-counter-differs",
      local: "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1",
      server: "4k3/8/8/8/3pP3/8/8/4K3 b - e3 1 1",
      expected: false
    },
    {
      name: "fullmove-counter-differs",
      local: "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1",
      server: "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 2",
      expected: false
    },
    {
      name: "board-differs",
      local: "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1",
      server: "4k3/8/8/8/3p4/8/8/4K3 b - e3 0 1",
      expected: false
    }
  ];
  return cases.map(({ name, local, server, expected }) => ({
    name,
    expected,
    actual: matchesServerPosition(parseFEN(local), server)
  }));
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(positionComparisonCases)), [
  { name: "unused-en-passant-square", expected: true, actual: true },
  { name: "pinned-en-passant-square", expected: true, actual: true },
  { name: "legal-en-passant-square", expected: true, actual: true },
  { name: "missing-legal-en-passant-square", expected: false, actual: false },
  { name: "halfmove-counter-differs", expected: false, actual: false },
  { name: "fullmove-counter-differs", expected: false, actual: false },
  { name: "board-differs", expected: false, actual: false }
]);

const opponentMoveHandler = onlineClockChecksSource.match(/function onOpponentMove\(message\) \{[\s\S]*?\n\}/);
assert.ok(opponentMoveHandler &&
  opponentMoveHandler[0].includes("if (!move || !matchesServerPosition(move.nextPosition, message.fen))") &&
  opponentMoveHandler[0].includes('if (!move) setStatus("סנכרנתי מחדש את מצב הלוח.");') &&
  !opponentMoveHandler[0].includes("setOnlineClock(") &&
  opponentMoveHandler[0].includes("game.history = message.history;") &&
  (opponentMoveHandler[0].match(/applyServerState\(message\)/g) || []).length === 1,
  "Unknown or mismatched opponent moves share one server-resync path");
assert.ok(!opponentMoveHandler[0].includes("Array.isArray(message.history)") &&
  !opponentMoveHandler[0].includes("if (message.clock)"),
  "Opponent-move snapshots guarantee history and clock");
const opponentResyncCases = run(`
(() => {
  const game = { position: { fen: "before" }, history: [], moveList: [], finished: false, thinking: false };
  const applied = [], statuses = [], played = [], afterMoves = [];
  let predictedFen = "server-match";
  function uciToMove(uci) { return uci === "e2e4" ? { fromRow: 6, fromCol: 4 } : null; }
  function generateLegalMoves() {
    return [{ toRow: 4, toCol: 4, nextPosition: { fen: predictedFen } }];
  }
  function moveToUci() { return "e2e4"; }
  function toFEN(position) { return position.fen; }
  function matchesServerPosition(position, fen) { return position.fen === fen; }
  function applyServerState(message) { applied.push(message.fen); game.position = { fen: message.fen }; }
  function setStatus(message) { statuses.push(message); }
  function playMove(move) { played.push(move); return true; }
  function afterMove() { afterMoves.push(true); }
  ${opponentMoveHandler[0]}
  onOpponentMove({ uci: "bad", fen: "server-missing", history: [] });
  const missingMove = { applied: applied.slice(), statuses: statuses.slice(), played: played.length };
  predictedFen = "local-prediction";
  onOpponentMove({ uci: "e2e4", fen: "server-mismatch", history: [] });
  const mismatch = { applied: applied.slice(), statuses: statuses.slice(), played: played.length };
  predictedFen = "server-match";
  onOpponentMove({ uci: "e2e4", fen: "server-match", history: ["start", "server-match"] });
  return {
    missingMove,
    mismatch,
    accepted: { applied, statuses, played: played.length, history: game.history, afterMoves: afterMoves.length }
  };
})()
`);
assert.deepEqual(Array.from(opponentResyncCases.missingMove.applied), ["server-missing"]);
assert.deepEqual(Array.from(opponentResyncCases.missingMove.statuses), ["סנכרנתי מחדש את מצב הלוח."]);
assert.equal(opponentResyncCases.missingMove.played, 0);
assert.deepEqual(Array.from(opponentResyncCases.mismatch.applied), ["server-missing", "server-mismatch"]);
assert.deepEqual(Array.from(opponentResyncCases.mismatch.statuses), ["סנכרנתי מחדש את מצב הלוח."]);
assert.equal(opponentResyncCases.mismatch.played, 0);
assert.deepEqual(Array.from(opponentResyncCases.accepted.applied), ["server-missing", "server-mismatch"]);
assert.equal(opponentResyncCases.accepted.played, 1);
assert.equal(opponentResyncCases.accepted.afterMoves, 1);
assert.deepEqual(Array.from(opponentResyncCases.accepted.history), ["start", "server-match"]);

for (const event of ["room_status", "game_over"]) {
  const start = onlineClockChecksSource.indexOf('case "' + event + '":');
  const end = onlineClockChecksSource.indexOf("break;", start);
  assert.ok(start >= 0 && end > start, "Missing " + event + " event branch");
  const eventBranch = onlineClockChecksSource.slice(start, end);
  assert.ok(!eventBranch.includes("setOnlineClock(message.clock);"));
}

// Only the guarded computerMove() path performs a search; other modes never start one.
assert.equal((gameSource.match(/findBestMove\s*\(/g) || []).length, 1);
assert.ok(gameSource.includes('game.mode !== "computer" || online.active'));
assert.ok(gameSource.includes('ui.analysisColumn.hidden = !game.started || !computerMode || online.active;'));
assert.equal(gameSource.split("ui.analysisColumn.hidden =").length - 1, 1);
assert.equal(gameSource.split("ui.searchStats.hidden =").length - 1, 1);
assert.equal(gameSource.split("ui.onlineCard.hidden =").length - 1, 1);

const styleSource = fs.readFileSync("style.css", "utf8");
assert.ok(!styleSource.includes(".mode-card") && !styleSource.includes(".panel-label") && !styleSource.includes(".mode-label"),
  "Removed mode-card CSS must not remain unused");
assert.ok(/\.analysis-column\s*\{[^}]*pointer-events:\s*none/.test(styleSource), "The evaluation bar must never intercept clicks on board squares");
assert.ok(styleSource.includes("calc(100dvh - 16px)"));
assert.ok(!styleSource.includes("--analysis-space"));
assert.ok(styleSource.includes("width: var(--board-size);\n  height: var(--board-size);"));
assert.ok(styleSource.includes("--board-size: min(calc(100vw - 16px), calc(100dvh - 16px));"));
assert.equal((styleSource.match(/\.board-frame\s*\{/g) || []).length, 1);

// The online render branch must leave a valid draw-claim button visible.
const renderStart = gameSource.indexOf("function render(");
const busyReturn = gameSource.indexOf("if (gameBusy) return;", renderStart);
const statusBlockStart = gameSource.indexOf("if (online.active) {", busyReturn);
const statusBlock = gameSource.slice(statusBlockStart);
const localBranchOffset = statusBlock.search(/}\s*else if\s*\(game\.mode === "local"\)\s*\{/);
assert.ok(
  renderStart >= 0 && busyReturn > renderStart && statusBlockStart > busyReturn && localBranchOffset > 0,
  "Could not find online and local status branches"
);
assert.ok(
  !statusBlock.slice(0, localBranchOffset).includes("ui.claimDraw.hidden = true;"),
  "Online mode must not unconditionally hide a valid draw-claim button"
);
// Repetition-key and material helpers are shared from chess-rules.js.
const materialDrawResults = run(`
(() => {
  const sameColorBishops = parseFEN("5b1k/8/8/8/8/8/8/K1B5 w - - 0 1");
  const oppositeColorBishops = parseFEN("7k/5b2/8/8/8/8/8/K1B5 w - - 0 1");
  const kingAndKnight = parseFEN("7k/8/8/8/8/8/8/KN6 w - - 0 1");
  const twoKnights = parseFEN("7k/8/8/8/8/8/8/KNN5 w - - 0 1");
  const bishopAndKnight = parseFEN("7k/8/8/8/8/8/8/KNB5 w - - 0 1");
  return [
    insufficientMaterial(sameColorBishops.board),
    insufficientMaterial(oppositeColorBishops.board),
    insufficientMaterial(kingAndKnight.board),
    insufficientMaterial(twoKnights.board),
    insufficientMaterial(bishopAndKnight.board)
  ];
})()
`);
assert.deepEqual(Array.from(materialDrawResults), [true, false, true, false, false]);


const epResults = run(`
(() => {
  const legal = parseFEN("k7/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
  const noCapturer = parseFEN("k7/8/8/3p4/8/8/8/4K3 w - d6 0 1");
  const pinned = parseFEN("k3r3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
  const withoutEp = parseFEN("k7/8/8/3p4/8/8/8/4K3 w - - 0 1");
  return {
    legal: repetitionKey(legal).split(" ")[3],
    noCapturer: repetitionKey(noCapturer).split(" ")[3],
    pinned: repetitionKey(pinned).split(" ")[3],
    sameAsNoEp: repetitionKey(noCapturer) === repetitionKey(withoutEp)
  };
})()
`);
assert.equal(epResults.legal, "d6");
assert.equal(epResults.noCapturer, "-");
assert.equal(epResults.pinned, "-");
assert.equal(epResults.sameAsNoEp, true);

// Legal castling moves always contain the correctly placed rook for move ordering.
const castleOrdering = run(`
(() => {
  const position = parseFEN("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  const moves = orderMoves(position, generateLegalMoves(position));
  return moves.filter(move => move.fromCol === 4 && (move.toCol === 2 || move.toCol === 6)).length;
})()
`);
assert.equal(castleOrdering, 2);
// The castling rook mapping is shared by move execution and move ordering.
const castlingColumnMappings = run("[CASTLING_ROOK_COLUMNS[6], CASTLING_ROOK_COLUMNS[2]]");
assert.deepEqual(Array.from(castlingColumnMappings, columns => Array.from(columns)), [[7, 5], [0, 3]]);
const castleRookPositions = run(`
(() => {
  const cases = [
    { fen: "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", row: 7, rook: "R" },
    { fen: "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", row: 0, rook: "r" }
  ];
  return cases.map(({ fen, row, rook }) => {
    const position = parseFEN(fen);
    return [6, 2].map(kingTarget => {
      const move = generateLegalMoves(position).find(candidate =>
        candidate.fromRow === row && candidate.fromCol === 4 && candidate.toCol === kingTarget
      );
      const board = move.nextPosition.board[row];
      const [rookFrom, rookTo] = CASTLING_ROOK_COLUMNS[kingTarget];
      return [board[rookTo], board[rookFrom], rook];
    });
  });
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(castleRookPositions)), [
  [["R", null, "R"], ["R", null, "R"]],
  [["r", null, "r"], ["r", null, "r"]]
]);

// Castling is forbidden out of check, through check, or into an attacked square.
const castlingSafety = run(`
(() => {
  const cases = [
    { name: "out-of-check", fen: "4r1k1/8/8/8/8/8/8/4K2R w K - 0 1", target: 6, allowed: false },
    { name: "through-check-kingside", fen: "4k3/5r2/8/8/8/8/8/4K2R w K - 0 1", target: 6, allowed: false },
    { name: "into-check-kingside", fen: "4k1r1/8/8/8/8/8/8/4K2R w K - 0 1", target: 6, allowed: false },
    { name: "through-check-queenside", fen: "4k3/3r4/8/8/8/8/8/R3K3 w Q - 0 1", target: 2, allowed: false },
    { name: "into-check-queenside", fen: "2r1k3/8/8/8/8/8/8/R3K3 w Q - 0 1", target: 2, allowed: false },
    { name: "clear-kingside", fen: "4k3/8/8/8/8/8/8/4K2R w K - 0 1", target: 6, allowed: true },
    { name: "clear-queenside", fen: "4k3/8/8/8/8/8/8/R3K3 w Q - 0 1", target: 2, allowed: true }
  ];
  return cases.map(({ name, fen, target, allowed }) => {
    const position = parseFEN(fen);
    const hasCastle = generateLegalMoves(position).some(move =>
      move.fromRow === 7 && move.fromCol === 4 && move.toRow === 7 && move.toCol === target
    );
    return { name, expected: allowed, actual: hasCastle };
  });
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(castlingSafety)), [
  { name: "out-of-check", expected: false, actual: false },
  { name: "through-check-kingside", expected: false, actual: false },
  { name: "into-check-kingside", expected: false, actual: false },
  { name: "through-check-queenside", expected: false, actual: false },
  { name: "into-check-queenside", expected: false, actual: false },
  { name: "clear-kingside", expected: true, actual: true },
  { name: "clear-queenside", expected: true, actual: true }
]);

// Mirror the attacked-square castling cases for black as well as white.
const blackCastlingSafety = run(`
(() => {
  const cases = [
    { name: "black-out-of-check", fen: "4k2r/8/8/8/8/8/8/4R1K1 b k - 0 1", target: 6, allowed: false },
    { name: "black-through-check-kingside", fen: "4k2r/5R2/8/8/8/8/8/4K3 b k - 0 1", target: 6, allowed: false },
    { name: "black-into-check-kingside", fen: "4k2r/8/8/8/8/8/8/4K1R1 b k - 0 1", target: 6, allowed: false },
    { name: "black-through-check-queenside", fen: "r3k3/8/8/8/8/8/3R4/4K3 b q - 0 1", target: 2, allowed: false },
    { name: "black-into-check-queenside", fen: "r3k3/8/8/8/8/8/8/2R1K3 b q - 0 1", target: 2, allowed: false },
    { name: "black-clear-kingside", fen: "4k2r/8/8/8/8/8/8/4K3 b k - 0 1", target: 6, allowed: true },
    { name: "black-clear-queenside", fen: "r3k3/8/8/8/8/8/8/4K3 b q - 0 1", target: 2, allowed: true }
  ];
  return cases.map(({ name, fen, target, allowed }) => {
    const position = parseFEN(fen);
    const hasCastle = generateLegalMoves(position).some(move =>
      move.fromRow === 0 && move.fromCol === 4 && move.toRow === 0 && move.toCol === target
    );
    return { name, expected: allowed, actual: hasCastle };
  });
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(blackCastlingSafety)), [
  { name: "black-out-of-check", expected: false, actual: false },
  { name: "black-through-check-kingside", expected: false, actual: false },
  { name: "black-into-check-kingside", expected: false, actual: false },
  { name: "black-through-check-queenside", expected: false, actual: false },
  { name: "black-into-check-queenside", expected: false, actual: false },
  { name: "black-clear-kingside", expected: true, actual: true },
  { name: "black-clear-queenside", expected: true, actual: true }
]);

// Moving a rook away from its home corner, or capturing it there, removes that castling right.
const castlingRightChanges = run(`
(() => {
  const cases = [
    { name: "white-rook-leaves-a1", fen: "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", uci: "a1a2", right: "Q", expected: false, other: "K" },
    { name: "white-rook-leaves-h1", fen: "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", uci: "h1h2", right: "K", expected: false, other: "Q" },
    { name: "white-queenside-rook-captured", fen: "r3k3/8/8/8/8/8/8/R3K2R b KQ - 0 1", uci: "a8a1", right: "Q", expected: false, other: "K" },
    { name: "white-kingside-rook-captured", fen: "4k2r/8/8/8/8/8/8/R3K2R b KQ - 0 1", uci: "h8h1", right: "K", expected: false, other: "Q" },
    { name: "black-queenside-rook-leaves", fen: "r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1", uci: "a8a7", right: "q", expected: false, other: "k" },
    { name: "black-kingside-rook-leaves", fen: "r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1", uci: "h8h7", right: "k", expected: false, other: "q" },
    { name: "black-queenside-rook-captured", fen: "r3k2r/8/8/8/8/8/8/R3K2R w kq - 0 1", uci: "a1a8", right: "q", expected: false, other: "k" },
    { name: "black-kingside-rook-captured", fen: "r3k2r/8/8/8/8/8/8/R3K2R w kq - 0 1", uci: "h1h8", right: "k", expected: false, other: "q" }
  ];
  return cases.map(({ name, fen, uci, right, expected, other }) => {
    const position = parseFEN(fen);
    const move = generateLegalMoves(position).find(candidate => moveToUci(candidate) === uci);
    if (!move) return { name, found: false };
    return {
      name,
      found: true,
      changedRight: move.nextPosition.castling[right],
      otherRight: move.nextPosition.castling[other]
    };
  });
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(castlingRightChanges)), [
  { name: "white-rook-leaves-a1", found: true, changedRight: false, otherRight: true },
  { name: "white-rook-leaves-h1", found: true, changedRight: false, otherRight: true },
  { name: "white-queenside-rook-captured", found: true, changedRight: false, otherRight: true },
  { name: "white-kingside-rook-captured", found: true, changedRight: false, otherRight: true },
  { name: "black-queenside-rook-leaves", found: true, changedRight: false, otherRight: true },
  { name: "black-kingside-rook-leaves", found: true, changedRight: false, otherRight: true },
  { name: "black-queenside-rook-captured", found: true, changedRight: false, otherRight: true },
  { name: "black-kingside-rook-captured", found: true, changedRight: false, otherRight: true }
]);
const makeMoveSource = rulesSource.match(/function makeMove\(position, move\) \{[\s\S]*?\n\}/);
const moveOrderSource = aiSource.match(/function moveOrderScore\(position, move\) \{[\s\S]*?\n\}/);
assert.ok(makeMoveSource?.[0].includes("CASTLING_ROOK_COLUMNS[toCol]"));
assert.ok(moveOrderSource?.[0].includes("CASTLING_ROOK_COLUMNS[toCol]"));

// Move ordering's incremental score must match a full piece-square rescore.
const moveOrderingParity = run(`
(() => {
  const cases = [
    { name: "opening-white", fen: START_FEN },
    { name: "castling-white", fen: "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1" },
    { name: "castling-black", fen: "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1" },
    { name: "en-passant", fen: "k7/8/8/3pP3/8/8/8/4K3 w - d6 0 1" },
    { name: "promotion-white", fen: "7k/P7/8/8/8/8/8/4K3 w - - 0 1" },
    { name: "promotion-black", fen: "4k3/8/8/8/8/8/p7/7K b - - 0 1" }
  ];

  function pieceSquareTotal(position) {
    let total = 0;
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const piece = position.board[row][col];
        if (piece) total += pieceScore(piece, row, col);
      }
    }
    return total;
  }

  return cases.map(({ name, fen }) => {
    const position = parseFEN(fen);
    const moves = generateLegalMoves(position);
    const before = pieceSquareTotal(position);
    const perspective = position.turn === "w" ? 1 : -1;
    const mismatches = [];
    for (const move of moves) {
      const expected = perspective * (pieceSquareTotal(move.nextPosition) - before);
      const actual = moveOrderScore(position, move);
      if (actual !== expected) {
        mismatches.push({ uci: moveToUci(move), expected, actual });
      }
    }

    const orderedScores = orderMoves(position, moves)
      .map(move => moveOrderScore(position, move));
    const sortedDescending = orderedScores.every((score, index) =>
      index === 0 || orderedScores[index - 1] >= score
    );
    return { name, moveCount: moves.length, mismatches, sortedDescending };
  });
})()
`);
assert.ok(moveOrderingParity.every(result => result.mismatches.length === 0),
  "Incremental ordering scores must match a full piece-square rescore, including castling, en-passant, and promotions");
assert.ok(moveOrderingParity.every(result => result.sortedDescending),
  "orderMoves must sort from the strongest static score for the side to move to the weakest");

// The 50-move rule remains a claim option, not an automatic draw.
const fiftyMoveSearchScore = run(`
(() => {
  const position = parseFEN("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 100 1");
  const search = createSearchState(position, []);
  search.maxPly = 1;
  return alphaBeta(position, -Infinity, Infinity, 0, search, repetitionKey(position));
})()
`);
assert.ok(fiftyMoveSearchScore >= 0);

// At 75 moves the draw is automatic, but checkmate still takes precedence.
const automaticScore = run(`
(() => {
  const position = parseFEN("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 150 1");
  const search = createSearchState(position, []);
  search.maxPly = 1;
  return alphaBeta(position, -Infinity, Infinity, 0, search, repetitionKey(position));
})()
`);
assert.equal(automaticScore, 0);
const mateScore = run(`
(() => {
  const position = parseFEN("7k/6Q1/6K1/8/8/8/8/8 b - - 150 1");
  const search = createSearchState(position, []);
  search.maxPly = 1;
  return alphaBeta(position, -Infinity, Infinity, 0, search, repetitionKey(position));
})()
`);
assert.equal(mateScore, -100000);

// An absent repetition key has no claim or automatic-draw count.
const missingRepetitionResults = run(`
(() => {
  const position = parseFEN(START_FEN);
  const search = createSearchState(position, []);
  return {
    automatic: isSearchDraw(position, search, "missing-key"),
    claimable: canClaimSearchDraw(position, search, "missing-key")
  };
})()
`);
assert.equal(missingRepetitionResults.automatic, false);
assert.equal(missingRepetitionResults.claimable, false);

// Threefold repetition is a draw claim option in search; fivefold is automatic.
const searchRepetitionResults = run(`
(() => {
  const current = parseFEN("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  const history = ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1","rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 17 9","rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"];
  const threefold = createSearchState(current, history);
  const key = repetitionKey(current);
  const before = threefold.positionCounts.get(key) || 0;
  const claimable = canClaimSearchDraw(current, threefold, key);
  const score = alphaBeta(current, -Infinity, Infinity, 0, Object.assign(threefold, {maxPly:1}), key);

  const fivefoldHistory = [...history, history[0], history[2]];
  const fivefold = createSearchState(current, fivefoldHistory);
  return {
    before,
    claimable,
    score,
    fivefoldCount: fivefold.positionCounts.get(key) || 0,
    fivefoldAutomatic: isSearchDraw(current, fivefold, key)
  };
})()
`);
assert.equal(searchRepetitionResults.before, 3);
assert.equal(searchRepetitionResults.claimable, true);
assert.ok(searchRepetitionResults.score >= 0);
assert.equal(searchRepetitionResults.fivefoldCount, 5);
assert.equal(searchRepetitionResults.fivefoldAutomatic, true);

// A branch-local repetition count is restored after the branch returns.
const repetitionRestore = run(`
(() => {
  const position = parseFEN(START_FEN);
  const search = createSearchState(position, [toFEN(position)]);
  const key = repetitionKey(position);
  const during = withSearchPosition(position, search, childKey => search.positionCounts.get(childKey));
  return {during, after: search.positionCounts.get(key)};
})()
`);
assert.equal(repetitionRestore.during, 2);
assert.equal(repetitionRestore.after, 1);

// The game uses the returned score to decide whether to claim an available draw.
assert.ok(gameSource.includes("if (drawReason && result.score <= 0)"), "findBestMove must provide the score consumed by computerMove");

// Search duration is measurement only and uses the same monotonic clock as the game.
assert.ok(!aiSource.includes("Date.now()"), "Search timing must not depend on adjustable system time");
assert.equal((aiSource.match(/performance\.now\(\)/g) || []).length, 2,
  "The search measures elapsed time with exactly one monotonic start/end pair");

// The engine still returns a legal move using iterative maxPly.
const shallowSearch = run(`
(() => {
  const result = findBestMove(parseFEN(START_FEN), 1, [toFEN(parseFEN(START_FEN))]);
  return {hasMove: Boolean(result.move), hasScore: Object.prototype.hasOwnProperty.call(result, "score"), score: result.score, depth: result.depth, nodes: result.nodes};
})()
`);
assert.equal(shallowSearch.hasMove, true);
assert.equal(shallowSearch.hasScore, true);
assert.ok(Number.isFinite(shallowSearch.score));
assert.equal(shallowSearch.depth, 1);
assert.ok(shallowSearch.nodes > 0);

// In a rook-versus-lone-king ending, king proximity and driving the defender
// to the edge must influence the evaluation; the material is identical.
const kingRookEndgame = run(`
(() => {
  const far = parseFEN("2k5/8/8/8/8/8/8/R3K3 w - - 0 1");
  const near = parseFEN("2k5/8/1K6/8/8/8/8/R7 w - - 0 1");
  const blackNear = parseFEN("2K5/8/1k6/8/8/8/8/r7 b - - 0 1");
  return {
    far: evaluate(far),
    near: evaluate(near),
    blackNear: evaluate(blackNear)
  };
})()
`);
assert.ok(kingRookEndgame.near > kingRookEndgame.far, "The engine must reward bringing its king closer in a rook ending");
assert.ok(kingRookEndgame.blackNear > 0, "The endgame bonus must work for Black as well as White");

const passedPawnEvaluation = run(`
(() => {
  const far = parseFEN("7k/P7/8/8/8/8/8/4K3 w - - 0 1");
  const near = parseFEN("7k/P7/1K6/8/8/8/8/8 w - - 0 1");
  const blocked = parseFEN("7k/p7/P7/8/8/8/8/4K3 w - - 0 1");
  const clearPath = parseFEN("7k/8/P7/8/8/8/8/4K3 w - - 0 1");
  const blockedByPiece = parseFEN("7k/N7/P7/8/8/8/8/4K3 w - - 0 1");
  const adjacentEnemyPawn = parseFEN("7k/1p6/P7/8/8/8/8/4K3 w - - 0 1");
  return {
    far: evaluate(far),
    near: evaluate(near),
    blockedBonus: passedPawnBonus(blocked, "w", 2, 0),
    clearPathBonus: passedPawnBonus(clearPath, "w", 2, 0),
    blockedPathBonus: passedPawnBonus(blockedByPiece, "w", 2, 0),
    adjacentPawnBonus: passedPawnBonus(adjacentEnemyPawn, "w", 2, 0)
  };
})()
`);
assert.ok(passedPawnEvaluation.near > passedPawnEvaluation.far, "A passed pawn should be valued more when its king supports it");
assert.equal(passedPawnEvaluation.blockedBonus, 0, "An enemy pawn in front must prevent passed-pawn scoring");
assert.equal(passedPawnEvaluation.blockedPathBonus, Math.floor(passedPawnEvaluation.clearPathBonus / 2),
  "A piece blocking the promotion file must halve the passed-pawn bonus");
assert.equal(passedPawnEvaluation.adjacentPawnBonus, 0, "An enemy pawn on an adjacent file must prevent passed-pawn scoring");

// A checkmated root returns no move, the mate score, and no completed depth.
const checkmatedSearch = run(`
(() => {
  const result = findBestMove(parseFEN("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1"), 1, []);
  return {hasMove: Boolean(result.move), hasScore: Object.prototype.hasOwnProperty.call(result, "score"), score: result.score, depth: result.depth};
})()
`);
assert.equal(checkmatedSearch.hasMove, false);
assert.equal(checkmatedSearch.hasScore, true);
assert.equal(checkmatedSearch.score, -100000);
assert.equal(checkmatedSearch.depth, 0);

// Quiescence check evasion terminates at its safety limit.
const qScore = run(`
(() => {
  const qPosition = parseFEN("k7/8/8/8/8/8/4r3/4K3 w - - 0 1");
  const qSearch = createSearchState(qPosition, []);
  return quiescence(qPosition, -1000000, 1000000, 0, qSearch, 32, repetitionKey(qPosition));
})()
`);
assert.ok(Number.isFinite(qScore));

// Check the exact draw helpers used by the online server.
const serverSource = fs.readFileSync("../online-server/server.js", "utf8");
const playerIndexFunction = serverSource.match(/function playerIndex\(color\) \{[\s\S]*?\n\}/);
assert.ok(playerIndexFunction, "Missing room player-index helper");
const playerIndexes = run(`(() => {
  ${playerIndexFunction[0]}
  return [playerIndex("w"), playerIndex("b")];
})()`);
assert.deepEqual(Array.from(playerIndexes), [0, 1]);

// Exercise the actual HTTP handler: method checks happen before /health,
// and HEAD responses never include bodies for success or error statuses.
const httpHostSource = fs.readFileSync("../server.js", "utf8");
const sendResponseStart = httpHostSource.indexOf("function sendResponse(");
const sendResponseEnd = httpHostSource.indexOf("\n}", sendResponseStart) + 2;
const handleRequestStart = httpHostSource.indexOf("function handleRequest(");
const handleRequestEnd = httpHostSource.indexOf("\n}", handleRequestStart) + 2;
const sendResponseFunction = sendResponseStart >= 0 && sendResponseEnd > 1
  ? httpHostSource.slice(sendResponseStart, sendResponseEnd)
  : null;
const handleRequestFunction = handleRequestStart >= 0 && handleRequestEnd > 1
  ? httpHostSource.slice(handleRequestStart, handleRequestEnd)
  : null;
assert.ok(sendResponseFunction && handleRequestFunction, "Missing testable HTTP request handlers");
context.URL = URL;
context.Buffer = Buffer;
const httpResponseCases = run(`
(() => {
  let failRead = false;
  const fs = {
    readFile(filePath, callback) {
      callback(failRead ? new Error("missing file") : null, "file content");
    }
  };
  const path = {
    join: (...parts) => parts.join("/"),
    extname: fileName => fileName.slice(fileName.lastIndexOf("."))
  };
  const siteDirectory = "/site";
  const publicFiles = new Map([["/", "index.html"], ["/style.css", "style.css"]]);
  const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8"
  };
  ${sendResponseFunction}
  ${handleRequestFunction}
  function dispatch(method, url, shouldFail = false) {
    failRead = shouldFail;
    const response = {
      status: null,
      headers: null,
      body: "not-ended",
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(body) { this.body = body === undefined ? null : body; }
    };
    handleRequest({ method, url }, response);
    return { status: response.status, headers: response.headers, body: response.body };
  }
  return {
    healthGet: dispatch("GET", "/health"),
    healthHead: dispatch("HEAD", "/health"),
    healthPost: dispatch("POST", "/health"),
    malformedUrl: dispatch("GET", "http://[bad/"),
    missingHead: dispatch("HEAD", "/missing"),
    missingGet: dispatch("GET", "/missing"),
    fileHead: dispatch("HEAD", "/style.css"),
    fileGet: dispatch("GET", "/style.css"),
    failedHead: dispatch("HEAD", "/style.css", true)
  };
})()
`);
assert.equal(httpResponseCases.healthGet.status, 200);
assert.equal(httpResponseCases.healthGet.body, "ok");
assert.equal(httpResponseCases.healthHead.status, 200);
assert.equal(httpResponseCases.healthHead.body, null);
assert.equal(httpResponseCases.healthHead.headers["content-type"], "text/plain; charset=utf-8");
assert.equal(httpResponseCases.healthHead.headers["content-length"], Buffer.byteLength("ok"));
assert.equal(httpResponseCases.healthGet.headers["content-length"], Buffer.byteLength("ok"));
assert.equal(httpResponseCases.healthPost.status, 405);
assert.equal(httpResponseCases.healthPost.headers.allow, "GET, HEAD");
assert.equal(httpResponseCases.healthPost.body, "");
assert.equal(httpResponseCases.malformedUrl.status, 400);
assert.equal(httpResponseCases.malformedUrl.headers["content-type"], "text/plain; charset=utf-8");
assert.equal(httpResponseCases.malformedUrl.body, "Bad request");
assert.equal(httpResponseCases.malformedUrl.headers["content-length"], Buffer.byteLength("Bad request"));
assert.equal(httpResponseCases.missingHead.status, 404);
assert.equal(httpResponseCases.missingHead.body, null);
assert.equal(httpResponseCases.missingGet.body, "Not found");
assert.equal(httpResponseCases.missingHead.headers["content-length"], Buffer.byteLength("Not found"));
assert.equal(httpResponseCases.missingGet.headers["content-length"], Buffer.byteLength("Not found"));
assert.equal(httpResponseCases.fileHead.status, 200);
assert.equal(httpResponseCases.fileHead.body, null);
assert.equal(httpResponseCases.fileHead.headers["content-type"], "text/css; charset=utf-8");
assert.equal(httpResponseCases.fileGet.body, "file content");
assert.equal(httpResponseCases.fileHead.headers["content-length"], Buffer.byteLength("file content"));
assert.equal(httpResponseCases.fileGet.headers["content-length"], Buffer.byteLength("file content"));
assert.equal(httpResponseCases.failedHead.status, 500);
assert.equal(httpResponseCases.failedHead.body, null);
assert.equal(httpResponseCases.failedHead.headers["content-length"], Buffer.byteLength("Could not load the game file"));

// The Windows launcher must validate every direct server dependency before startup.
const serverPackage = JSON.parse(fs.readFileSync("../package.json", "utf8"));
const lanLauncher = fs.readFileSync("../START-SHACH-LAN.bat", "utf8");
for (const dependency of Object.keys(serverPackage.dependencies || {})) {
  const dependencyPath = ["node_modules", ...dependency.split("/"), "package.json"].join(String.fromCharCode(92));
  assert.ok(lanLauncher.includes(dependencyPath), "The LAN launcher must check " + dependency + " before starting");
}
// Opaque origins must not connect to the room server. The game is served
// from the official domain or a local HTTP address, not from file:// pages.
const allowedOriginsDeclaration = serverSource.match(/const ALLOWED_ORIGINS = new Set\(\[[\s\S]*?\]\);/);
const privateIpv4Function = serverSource.match(/function isPrivateIpv4\(hostname\) \{[\s\S]*?\n\}/);
const allowedOriginFunction = serverSource.match(/function isAllowedOrigin\(origin\) \{[\s\S]*?\n\}/);
assert.ok(allowedOriginsDeclaration && privateIpv4Function && allowedOriginFunction,
  "Missing WebSocket origin validation");
context.URL = URL;
const originChecks = run(`
(() => {
  ${allowedOriginsDeclaration[0]}
  ${privateIpv4Function[0]}
  ${allowedOriginFunction[0]}
  return [
    isAllowedOrigin("https://shach.onrender.com"),
    isAllowedOrigin("http://192.168.1.20:10000"),
    isAllowedOrigin("http://127.0.0.1:10000"),
    isAllowedOrigin("https://example.com"),
    isAllowedOrigin("http://8.8.8.8"),
    isAllowedOrigin("null")
  ];
})()
`);
assert.deepEqual(Array.from(originChecks), [true, true, true, false, false, false]);


assert.ok(!serverSource.includes("lastActivity"), "Unused room activity timestamps must not be retained");

// Local clock side-to-move is already part of the position; only online clocks need a separate server color.
assert.ok(!gameSource.includes("game.clock.activeColor"),
  "Do not store a second local copy of the position's side to move");
const clockValueFunction = gameSource.match(/function clockValue\(color\) \{[\s\S]*?\n\}/);
assert.ok(clockValueFunction, "Missing clockValue function");
assert.ok(clockValueFunction[0].includes("game.position.turn === color"));
assert.ok(clockValueFunction[0].includes("snapshot.activeColor === color"),
  "Online clocks continue to use the server-provided active color");
const localClockSideResults = run(`
(() => {
  const game = {
    position: { turn: "w" },
    clock: { enabled: true, remainingMs: [5000, 7000], startedAt: 100, onlineSnapshot: null }
  };
  const online = { active: false };
  let now = 1500;
  function clockNow() { return now; }
  ${clockValueFunction[0]}
  const whiteTurn = { white: clockValue("w"), black: clockValue("b") };
  game.position.turn = "b";
  game.clock.startedAt = 2000;
  now = 2500;
  const blackTurn = { white: clockValue("w"), black: clockValue("b") };
  return { whiteTurn, blackTurn };
})()
`);
assert.equal(localClockSideResults.whiteTurn.white, 3600);
assert.equal(localClockSideResults.whiteTurn.black, 7000);
assert.equal(localClockSideResults.blackTurn.white, 5000);
assert.equal(localClockSideResults.blackTurn.black, 6500);

// A bare king cannot win by checkmate: flagfall and resignation must be draws.
const localBareKingHelper = gameSource.match(/function hasNonKingPiece\(board, color\) \{[\s\S]*?\n\}/);
const localFlagfallFunction = gameSource.match(/function finishOnTime\(color\) \{[\s\S]*?\n\}/);
const localResignFunction = gameSource.match(/function resign\(\) \{[\s\S]*?\n\}/);
assert.ok(localBareKingHelper && localFlagfallFunction && localResignFunction);
const localBareKingResults = run(`
(() => {
  const game = {
    position: { turn: "w", board: [["K", "k"]] },
    clock: { remainingMs: [5000, 5000] },
    thinking: false, finished: false, mode: "local", playerColor: "w"
  };
  const online = { active: false };
  function clockIndex(color) { return color === "w" ? 0 : 1; }
  function colorOf(piece) { return piece === piece.toUpperCase() ? "w" : "b"; }
  function typeOf(piece) { return piece.toUpperCase(); }
  function insufficientMaterial() { return false; }
  let finalMessage = "";
  function endGameAndRender(message) { finalMessage = message; }
  function resignOnlineGame() {}
  function expireLocalClockIfNeeded() { return false; }
  ${localBareKingHelper[0]}
  ${localFlagfallFunction[0]}
  finishOnTime("w");
  const flagfall = finalMessage;
  finalMessage = "";
  ${localResignFunction[0]}
  resign();
  return { flagfall, resignation: finalMessage };
})()
`);
assert.match(localBareKingResults.flagfall, /תיקו/);
assert.match(localBareKingResults.resignation, /תיקו/);

const localMatePossibleResult = run(`
(() => {
  const game = {
    position: { turn: "w", board: [["K", "k", "r"]] },
    clock: { remainingMs: [5000, 5000] },
    thinking: false, finished: false, mode: "local", playerColor: "w"
  };
  function clockIndex(color) { return color === "w" ? 0 : 1; }
  function colorOf(piece) { return piece === piece.toUpperCase() ? "w" : "b"; }
  function typeOf(piece) { return piece.toUpperCase(); }
  function insufficientMaterial() { return false; }
  let finalMessage = "";
  function endGameAndRender(message) { finalMessage = message; }
  ${localBareKingHelper[0]}
  ${localFlagfallFunction[0]}
  finishOnTime("w");
  return finalMessage;
})()
`);
assert.match(localMatePossibleResult, /השחור ניצח/);

// When the human flags against the computer, offer one five-minute extension.
// Accepting resumes the same position; declining ends the game and locks undo.
const flagfallUndoFunction = gameSource.match(/function canUndoTurn\(\) \{[\s\S]*?\n\}/);
assert.ok(flagfallUndoFunction, "Missing undo-availability helper for flagfall checks");
const flagfallChoiceResults = run(`
(() => {
  function makeCase({ mode = "computer", playerColor = "w", color = "w", accept = false,
    canMate = true, turn = color, moves = ["e2e4"], remainingMs = [15000, 35000] } = {}) {
    const game = {
      mode, playerColor, finished: false, thinking: false,
      undoDisabledAfterFlagfall: false,
      position: { turn, board: [["K", "k", "r"]] },
      moveList: moves.slice(),
      clock: { remainingMs: remainingMs.slice(), startedAt: 1000 }
    };
    const online = { active: false };
    let now = 4200, promptCount = 0, promptText = "", renderCount = 0, status = "", endMessage = "";
    function confirm(message) { promptCount++; promptText = message; return accept; }
    function clockIndex(side) { return side === "w" ? 0 : 1; }
    function clockNow() { return now; }
    function insufficientMaterial() { return false; }
    function hasNonKingPiece() { return canMate; }
    function render() { renderCount++; }
    function setStatus(message) { status = message; }
    function endGameAndRender(message) {
      endMessage = message;
      game.finished = true;
      game.clock.startedAt = null;
    }
    ${localFlagfallFunction[0]}
    ${flagfallUndoFunction[0]}
    finishOnTime(color);
    return {
      promptCount, promptText, remainingMs: game.clock.remainingMs,
      startedAt: game.clock.startedAt, finished: game.finished,
      undoDisabledAfterFlagfall: game.undoDisabledAfterFlagfall,
      undoAllowed: canUndoTurn(), renderCount, status, endMessage
    };
  }
  return {
    whiteAccepts: makeCase({ accept: true }),
    whiteDeclines: makeCase({ accept: false }),
    blackAccepts: makeCase({
      playerColor: "b", color: "b", turn: "b", accept: true,
      moves: ["e2e4", "e7e5"], remainingMs: [15000, 35000]
    }),
    computerFlags: makeCase({ color: "b", turn: "b" }),
    localFlags: makeCase({ mode: "local" }),
    impossibleMate: makeCase({ canMate: false })
  };
})()
`);
assert.equal(flagfallChoiceResults.whiteAccepts.promptCount, 1);
assert.match(flagfallChoiceResults.whiteAccepts.promptText, /5 דקות/);
assert.deepEqual(Array.from(flagfallChoiceResults.whiteAccepts.remainingMs), [300000, 35000]);
assert.equal(flagfallChoiceResults.whiteAccepts.startedAt, 4200);
assert.equal(flagfallChoiceResults.whiteAccepts.finished, false);
assert.equal(flagfallChoiceResults.whiteAccepts.undoDisabledAfterFlagfall, false);
assert.equal(flagfallChoiceResults.whiteAccepts.undoAllowed, true);
assert.equal(flagfallChoiceResults.whiteAccepts.renderCount, 1);
assert.match(flagfallChoiceResults.whiteAccepts.status, /המשחק נמשך/);

assert.equal(flagfallChoiceResults.whiteDeclines.promptCount, 1);
assert.deepEqual(Array.from(flagfallChoiceResults.whiteDeclines.remainingMs), [0, 35000]);
assert.equal(flagfallChoiceResults.whiteDeclines.startedAt, null);
assert.equal(flagfallChoiceResults.whiteDeclines.finished, true);
assert.equal(flagfallChoiceResults.whiteDeclines.undoDisabledAfterFlagfall, true);
assert.equal(flagfallChoiceResults.whiteDeclines.undoAllowed, false);
assert.match(flagfallChoiceResults.whiteDeclines.endMessage, /השחור ניצח/);

assert.equal(flagfallChoiceResults.blackAccepts.promptCount, 1);
assert.deepEqual(Array.from(flagfallChoiceResults.blackAccepts.remainingMs), [15000, 300000]);
assert.equal(flagfallChoiceResults.blackAccepts.startedAt, 4200);
assert.equal(flagfallChoiceResults.blackAccepts.finished, false);
assert.equal(flagfallChoiceResults.blackAccepts.undoAllowed, true);

assert.equal(flagfallChoiceResults.computerFlags.promptCount, 0);
assert.equal(flagfallChoiceResults.computerFlags.finished, true);
assert.equal(flagfallChoiceResults.computerFlags.undoAllowed, false);
assert.equal(flagfallChoiceResults.localFlags.promptCount, 0);
assert.equal(flagfallChoiceResults.localFlags.finished, true);
assert.equal(flagfallChoiceResults.impossibleMate.promptCount, 0);
assert.equal(flagfallChoiceResults.impossibleMate.finished, true);
assert.equal(flagfallChoiceResults.impossibleMate.undoDisabledAfterFlagfall, true);
assert.equal(flagfallChoiceResults.impossibleMate.undoAllowed, false);
assert.ok(gameSource.includes("game.undoDisabledAfterFlagfall = false;"),
  "A new game must clear the flagfall undo lock");


// Local draw claims and resignations must resolve an elapsed clock immediately,
// not wait for the next 100 ms display-refresh interval.
const expireLocalClockFunction = gameSource.match(/function expireLocalClockIfNeeded\(\) \{[\s\S]*?\n\}/);
const localClaimFunction = gameSource.match(/function claimDraw\(\) \{[\s\S]*?\n\}/);
assert.ok(expireLocalClockFunction && localClaimFunction);
const localActionClockResults = run(`
(() => {
  function makeCase({ turn = "w", started = true, finished = false, enabled = true, onlineActive = false, remaining = [1000, 2000], startedAt = 100, now = 1100 }) {
    const game = {
      started, finished, position: { turn },
      clock: { enabled, remainingMs: remaining.slice(), startedAt }
    };
    const online = { active: onlineActive };
    let timeLoss = null;
    function clockValue(color) {
      const index = color === "w" ? 0 : 1;
      const elapsed = game.clock.startedAt !== null && game.position.turn === color
        ? now - game.clock.startedAt : 0;
      return Math.max(0, game.clock.remainingMs[index] - elapsed);
    }
    function finishOnTime(color) { timeLoss = color; game.finished = true; }
    ${expireLocalClockFunction[0]}
    const expired = expireLocalClockIfNeeded();
    return { expired, timeLoss, finished: game.finished };
  }
  return {
    expired: makeCase({}),
    active: makeCase({ now: 500 }),
    blackExpired: makeCase({ turn: "b", remaining: [1000, 500], now: 700 }),
    online: makeCase({ onlineActive: true }),
    disabled: makeCase({ enabled: false }),
    notStarted: makeCase({ started: false }),
    finished: makeCase({ finished: true })
  };
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(localActionClockResults.expired)),
  { expired: true, timeLoss: "w", finished: true });
assert.deepEqual(JSON.parse(JSON.stringify(localActionClockResults.active)),
  { expired: false, timeLoss: null, finished: false });
assert.deepEqual(JSON.parse(JSON.stringify(localActionClockResults.blackExpired)),
  { expired: true, timeLoss: "b", finished: true });
assert.deepEqual(JSON.parse(JSON.stringify(localActionClockResults.online)),
  { expired: false, timeLoss: null, finished: false });
assert.deepEqual(JSON.parse(JSON.stringify(localActionClockResults.disabled)),
  { expired: false, timeLoss: null, finished: false });
assert.deepEqual(JSON.parse(JSON.stringify(localActionClockResults.notStarted)),
  { expired: false, timeLoss: null, finished: false });
assert.deepEqual(JSON.parse(JSON.stringify(localActionClockResults.finished)),
  { expired: false, timeLoss: null, finished: true });

const expiredClaimResult = run(`
(() => {
  const game = {
    started: true, finished: false, thinking: false, mode: "local", playerColor: "w",
    position: { turn: "w", board: [] },
    clock: { enabled: true, remainingMs: [1000, 1000], startedAt: 100 }
  };
  const online = { active: false };
  let now = 1100, timeLoss = null, claimChecks = 0, drawEnds = 0;
  function clockValue() { return Math.max(0, game.clock.remainingMs[0] - (now - game.clock.startedAt)); }
  function finishOnTime(color) { timeLoss = color; game.finished = true; }
  function claimableDrawReason() { claimChecks++; return "כלל 50 המהלכים"; }
  function claimOnlineDraw() {}
  function endGameAndRender() { drawEnds++; }
  ${expireLocalClockFunction[0]}
  ${localClaimFunction[0]}
  claimDraw();
  return { timeLoss, claimChecks, drawEnds, finished: game.finished };
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(expiredClaimResult)),
  { timeLoss: "w", claimChecks: 0, drawEnds: 0, finished: true });

const expiredResignationResult = run(`
(() => {
  const game = {
    started: true, finished: false, thinking: false, mode: "local", playerColor: "w",
    position: { turn: "b", board: [] },
    clock: { enabled: true, remainingMs: [1000, 500], startedAt: 100 }
  };
  const online = { active: false };
  let now = 700, timeLoss = null, resignationEnds = 0;
  function clockValue(color) {
    return Math.max(0, game.clock.remainingMs[color === "w" ? 0 : 1] - (now - game.clock.startedAt));
  }
  function finishOnTime(color) { timeLoss = color; game.finished = true; }
  function resignOnlineGame() {}
  function insufficientMaterial() { return false; }
  function hasNonKingPiece() { return true; }
  function endGameAndRender() { resignationEnds++; }
  ${expireLocalClockFunction[0]}
  ${localResignFunction[0]}
  resign();
  return { timeLoss, resignationEnds, finished: game.finished };
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(expiredResignationResult)),
  { timeLoss: "b", resignationEnds: 0, finished: true });


// Undo is allowed only when it is the human's turn, and it must not erase elapsed clock time.
const canUndoTurnFunction = gameSource.match(/function canUndoTurn\(\) \{[\s\S]*?\n\}/);
const undoTurnFunction = gameSource.match(/function undoTurn\(\) \{[\s\S]*?\n\}/);
assert.ok(canUndoTurnFunction && undoTurnFunction, "Missing undo availability or action function");
assert.ok(canUndoTurnFunction[0].includes("game.position.turn === game.playerColor"),
  "The side to move determines whether the computer or the human has lost");
assert.ok(gameSource.includes("ui.undo.disabled = !canUndoTurn()"),
  "The undo button and undo action must use the same availability check");
const undoClockResults = run(`
(() => {
  function makeCase({ turn = "w", finished = false, startedAt = 1000, now = 1600, remainingMs = [5000, 7000], moves = ["e2e4", "e7e5"], history = ["start", "one", "two"], playerColor = "w" }) {
    const game = {
      mode: "computer", playerColor, thinking: false, finished,
      position: { turn }, moveList: moves.slice(), history: history.slice(),
      capturedPieces: { w: [], b: [] }, captureHistory: [],
      clock: { enabled: true, remainingMs: remainingMs.slice(), startedAt }
    };
    const online = { active: false };
    function clockNow() { return now; }
    function clockIndex(color) { return color === "w" ? 0 : 1; }
    function clockValue(color) {
      const index = clockIndex(color);
      const elapsed = game.clock.startedAt !== null && game.position.turn === color
        ? clockNow() - game.clock.startedAt : 0;
      return Math.max(0, game.clock.remainingMs[index] - elapsed);
    }
    function parseFEN(fen) { return { fen, turn: "w" }; }
    let timeLoss = null;
    function finishOnTime(color) {
      timeLoss = color;
      game.finished = true;
      game.clock.startedAt = null;
    }
    function clearSelection() {}
    function clearStats() {}
    function render() {}
    ${canUndoTurnFunction[0]}
    ${undoTurnFunction[0]}
    undoTurn();
    return {
      remainingMs: game.clock.remainingMs,
      startedAt: game.clock.startedAt,
      moves: game.moveList,
      history: game.history,
      position: game.position,
      finished: game.finished,
      timeLoss
    };
  }
  return {
    normal: makeCase({}),
    computerTurn: makeCase({ turn: "b", moves: ["e2e4"], history: ["start", "one"] }),
    expired: makeCase({ now: 7000 }),
    finished: makeCase({ turn: "b", finished: true, startedAt: null, moves: ["e2e4"], history: ["start", "one"] }),
    finishedAfterHumanMove: makeCase({
      turn: "b", finished: true, startedAt: null,
      moves: ["e2e4", "e7e5", "d2d4"], history: ["start", "one", "two", "three"]
    }),
    finishedAfterBlackHumanMove: makeCase({
      turn: "w", finished: true, startedAt: null, playerColor: "b",
      moves: ["e2e4", "e7e5", "d2d4", "d7d5"],
      history: ["start", "one", "two", "three", "four"]
    }),
    finishedAfterComputerReply: makeCase({
      turn: "w", finished: true, startedAt: null,
      moves: ["e2e4", "e7e5", "d2d4", "d7d5"],
      history: ["start", "one", "two", "three", "four"]
    }),
    finishedComputerWinBlack: makeCase({
      turn: "b", finished: true, startedAt: null, playerColor: "b",
      moves: ["e2e4", "e7e5", "d2d4", "d7d5", "c2c4"],
      history: ["start", "one", "two", "three", "four", "five"]
    })
  };
})()
`);
assert.equal(undoClockResults.normal.remainingMs[0], 4400,
  "Undo must debit the human's elapsed time before restarting the clock");
assert.equal(undoClockResults.normal.remainingMs[1], 7000);
assert.equal(undoClockResults.normal.startedAt, 1600);
assert.deepEqual(Array.from(undoClockResults.normal.moves), []);
assert.deepEqual(Array.from(undoClockResults.normal.history), ["start"]);
assert.deepEqual(Array.from(undoClockResults.computerTurn.moves), ["e2e4"],
  "Undo must not remove only the human's move before the computer replies");
assert.deepEqual(Array.from(undoClockResults.computerTurn.history), ["start", "one"]);
assert.equal(undoClockResults.computerTurn.startedAt, 1000);
assert.equal(undoClockResults.expired.timeLoss, "w",
  "An expired clock must be declared before any undo changes the position");
assert.deepEqual(Array.from(undoClockResults.expired.moves), ["e2e4", "e7e5"]);
assert.equal(undoClockResults.expired.finished, true);
assert.deepEqual(Array.from(undoClockResults.finished.moves), ["e2e4"]);
assert.equal(undoClockResults.finished.startedAt, null,
  "Undo remains unavailable after the human wins");
assert.deepEqual(Array.from(undoClockResults.finishedAfterHumanMove.moves), ["e2e4", "e7e5", "d2d4"],
  "Undo is disabled after a White human win, when Black is to move");
assert.deepEqual(Array.from(undoClockResults.finishedAfterHumanMove.history), ["start", "one", "two", "three"]);
assert.deepEqual(Array.from(undoClockResults.finishedAfterBlackHumanMove.moves), ["e2e4", "e7e5", "d2d4", "d7d5"],
  "Undo is disabled after a Black human win, when White is to move");
assert.deepEqual(Array.from(undoClockResults.finishedAfterBlackHumanMove.history), ["start", "one", "two", "three", "four"]);
assert.deepEqual(Array.from(undoClockResults.finishedAfterComputerReply.moves), ["e2e4", "e7e5"],
  "A terminal computer reply still undoes the human move and computer reply together");
assert.deepEqual(Array.from(undoClockResults.finishedAfterComputerReply.history), ["start", "one", "two"]);
assert.deepEqual(Array.from(undoClockResults.finishedComputerWinBlack.moves), ["e2e4", "e7e5", "d2d4"],
  "After the computer wins as White, Black can undo the final turn without removing the opening move");
assert.deepEqual(Array.from(undoClockResults.finishedComputerWinBlack.history), ["start", "one", "two", "three"]);


// Room snapshots share one implementation and one consistent server timestamp.
const clockSnapshotStart = serverSource.indexOf("function clockSnapshot(room)");
const clockSnapshotEnd = serverSource.indexOf("\n}\n", clockSnapshotStart) + 2;
const roomSnapshotStart = serverSource.indexOf("function roomSnapshot(room, finished = room.finished)");
const roomSnapshotEnd = serverSource.indexOf("\n}\n", roomSnapshotStart) + 2;
assert.ok(clockSnapshotStart >= 0 && clockSnapshotEnd > clockSnapshotStart);
assert.ok(roomSnapshotStart > clockSnapshotStart && roomSnapshotEnd > roomSnapshotStart);
const clockSnapshotSource = serverSource.slice(clockSnapshotStart, clockSnapshotEnd);
const clockRemainingHelperSource = serverSource.match(/function roomClockRemaining\(room, side, now = performance\.now\(\)\) \{[\s\S]*?\n\}/);
assert.ok(clockRemainingHelperSource, "Missing shared remaining-time helper");
assert.equal(clockRemainingHelperSource[0].split("performance.now()").length - 1, 1);
assert.equal(clockSnapshotSource.split("performance.now()").length - 1, 0);
assert.ok(serverSource.includes('const { performance } = require("node:perf_hooks");'));
assert.ok(!serverSource.includes("Date.now()"), "Online clocks must not depend on adjustable wall time");
assert.equal((serverSource.match(/performance\.now\(\)/g) || []).length, 5,
  "Room start, move, timeout, and remaining-time paths must share the monotonic clock");
assert.ok(clockSnapshotSource.includes("roomClockRemaining(room, activeSide)"));
run(playerIndexFunction[0] + "\n" + clockRemainingHelperSource[0] + "\n" + clockSnapshotSource);
run(serverSource.slice(roomSnapshotStart, roomSnapshotEnd));
const roomSnapshotResult = run(`
(() => {
  const room = {
    game: { fen: () => "test-fen", turn: () => "w" },
    history: ["start-fen", "test-fen"],
    moves: ["e2e4"],
    finished: true,
    endMessage: "הזמן של הלבן אזל — השחור ניצח.",
    clock: {
      initialMs: 300000,
      incrementMs: 2000,
      remainingMs: [250000, 300000],
      startedAt: null
    }
  };
  return roomSnapshot(room, true);
})()
`);
assert.equal(roomSnapshotResult.fen, "test-fen");
assert.equal(roomSnapshotResult.history.length, 2);
assert.equal(roomSnapshotResult.moves[0], "e2e4");
assert.equal(roomSnapshotResult.finished, true);
assert.equal(roomSnapshotResult.endMessage, "הזמן של הלבן אזל — השחור ניצח.");
const activeRoomSnapshotResult = run(`
(() => {
  const room = {
    game: { fen: () => "test-fen", turn: () => "w" },
    history: ["start-fen", "test-fen"],
    moves: ["e2e4"],
    finished: false,
    endMessage: null,
    clock: { initialMs: 300000, incrementMs: 0, remainingMs: [250000, 300000], startedAt: null }
  };
  return roomSnapshot(room);
})()
`);
assert.equal(activeRoomSnapshotResult.endMessage, null,
  "An unfinished room must not expose a stale result message");
assert.equal(roomSnapshotResult.clock.initialMs, 300000);
assert.equal(roomSnapshotResult.clock.remaining[0], 250000);
assert.equal(roomSnapshotResult.clock.activeColor, "w");
assert.ok(!("serverNow" in roomSnapshotResult.clock));

const setupOptionsFunction = gameSource.match(/function updateSetupOptions\(\) \{[\s\S]*?\n\}/);
assert.ok(setupOptionsFunction, "Missing setup option visibility helper");
const setupVisibility = run(`
(() => {
  const ui = {
    setupMode: { value: "computer" },
    setupDepthRow: { hidden: true },
    setupColorRow: { hidden: true }
  };
  ${setupOptionsFunction[0]}
  updateSetupOptions();
  const computer = [ui.setupDepthRow.hidden, ui.setupColorRow.hidden];
  ui.setupMode.value = "online";
  updateSetupOptions();
  return { computer, online: [ui.setupDepthRow.hidden, ui.setupColorRow.hidden] };
})()
`);
assert.deepEqual(Array.from(setupVisibility.computer), [false, false]);
assert.deepEqual(Array.from(setupVisibility.online), [true, true]);

// The clock increment selector is synchronized both at startup and after time changes.
const setupClockOptionsFunction = gameSource.match(/function updateSetupClockOptions\(\) \{[\s\S]*?\n\}/);
assert.ok(setupClockOptionsFunction, "Missing setup clock options helper");
assert.ok(gameSource.includes('ui.setupTime.addEventListener("change", updateSetupClockOptions);'));
assert.ok(gameSource.includes("updateSetupClockOptions();"));
const setupClockOptions = run(`
(() => {
  const ui = { setupTime: { value: "0" }, setupIncrement: { value: "3", disabled: false } };
  ${setupClockOptionsFunction[0]}
  updateSetupClockOptions();
  const unlimited = [ui.setupIncrement.disabled, ui.setupIncrement.value];
  ui.setupTime.value = "5";
  updateSetupClockOptions();
  const timed = [ui.setupIncrement.disabled, ui.setupIncrement.value];
  ui.setupIncrement.value = "5";
  updateSetupClockOptions();
  return [...unlimited, ...timed, ui.setupIncrement.disabled, ui.setupIncrement.value];
})()
`);
assert.deepEqual(Array.from(setupClockOptions), [true, "0", false, "3", false, "5"]);

// New-game defaults: ten minutes per player and search depth three.
for (const html of [
  fs.readFileSync("index.html", "utf8"),
  fs.readFileSync("../SHACH-ALL-IN-ONE.html", "utf8")
]) {
  assert.match(html, /<option value="10" selected>10 דקות<\/option>/);
  assert.doesNotMatch(html, /<option value="5" selected>5 דקות<\/option>/);
  assert.match(html, /<input id="setupDepth" type="number" min="1" max="20" step="1" value="3">/);
  assert.match(html, /id="whiteClock">10:00<\/strong>/);
  assert.match(html, /id="blackClock">10:00<\/strong>/);
}
const getSearchDepthFunction = gameSource.match(/function getSearchDepth\(\) \{[\s\S]*?\n\}/);
assert.ok(getSearchDepthFunction, "Missing search depth reader");
const defaultSearchDepth = run(`
(() => {
  const MAX_DEPTH = 20;
  const ui = { searchDepth: { value: "" } };
  ${getSearchDepthFunction[0]}
  const depth = getSearchDepth();
  return [depth, ui.searchDepth.value];
})()
`);
assert.deepEqual(Array.from(defaultSearchDepth), [3, 3]);


// The same online-turn rule gates both legal moves and draw claims.
const isOnlinePlayerTurnFunction = gameSource.match(/function isOnlinePlayerTurn\(\) \{[\s\S]*?\n\}/);
const myColorFunction = gameSource.match(/function myColor\(\) \{[\s\S]*?\n\}/);
const canPlayerMoveFunction = gameSource.match(/function canPlayerMove\(\) \{[\s\S]*?\n\}/);
assert.ok(isOnlinePlayerTurnFunction && myColorFunction && canPlayerMoveFunction);
assert.ok(canPlayerMoveFunction[0].includes("if (online.active) return isOnlinePlayerTurn();"));


const returnToSetupForOptions = gameSource.match(/function returnToSetup\(\) \{[\s\S]*?\n\}/);
assert.ok(returnToSetupForOptions?.[0].includes("updateSetupOptions();"));

// The start screen uses the full desktop viewport and lays settings out in columns.
for (const html of [
  fs.readFileSync("index.html", "utf8"),
  fs.readFileSync("../SHACH-ALL-IN-ONE.html", "utf8")
]) {
  assert.ok(html.includes('class="setup-header"'));
  assert.ok(html.includes('class="setup-options"'));
  assert.ok(html.includes('class="setup-field" id="setupDepthRow"'));
  assert.ok(html.includes('id="setupTime"'));
}
assert.ok(styleSource.includes("place-items: stretch;"));
assert.ok(styleSource.includes("width: 100%;"));
assert.ok(styleSource.includes("grid-template-columns: repeat(3, minmax(0, 1fr));"));
assert.ok(styleSource.includes("@media (max-height: 650px) and (min-width: 801px)"));
assert.ok(styleSource.includes("@media (max-width: 800px)"));
assert.ok(!styleSource.includes("max-height: calc(100dvh - 40px);"),
  "The desktop setup card must not become a scrollable narrow panel");


// The computer-turn predicate is shared by move scheduling and the async search guard.
const isComputerTurnFunction = gameSource.match(/function isComputerTurn\(\) \{[\s\S]*?\n\}/);
assert.ok(isComputerTurnFunction, "Missing computer-turn predicate");
const computerTurnCases = run(`
(() => {
  const game = { started: true, finished: false, mode: "computer", position: { turn: "b" }, playerColor: "w" };
  const online = { active: false };
  ${isComputerTurnFunction[0]}
  const computer = isComputerTurn();
  game.position.turn = "w";
  const human = isComputerTurn();
  game.position.turn = "b";
  game.finished = true;
  const finished = isComputerTurn();
  game.finished = false;
  online.active = true;
  const onlineGame = isComputerTurn();
  online.active = false;
  game.mode = "local";
  const localGame = isComputerTurn();
  game.mode = "computer";
  game.started = false;
  const setup = isComputerTurn();
  return [computer, human, finished, onlineGame, localGame, setup];
})()
`);
assert.deepEqual(Array.from(computerTurnCases), [true, false, false, false, false, false]);
const claimableDrawFunction = gameSource.match(/function claimableDrawReason\(repetitions\) \{[\s\S]*?\n\}/);
const availableDrawFunction = gameSource.match(/function availableDrawClaimReason\(repetitions\) \{[\s\S]*?\n\}/);
assert.ok(claimableDrawFunction && availableDrawFunction);
assert.ok(availableDrawFunction[0].includes("online.active && !isOnlinePlayerTurn()"));
const onlineMoveCases = run(`
(() => {
  const game = { started: true, thinking: false, finished: false, mode: "online", playerColor: "w", position: { turn: "w" } };
  const online = { active: true, ready: false, color: "w" };
  ${myColorFunction[0]}
  ${isOnlinePlayerTurnFunction[0]}
  ${canPlayerMoveFunction[0]}
  const waiting = canPlayerMove();
  online.ready = true;
  game.position.turn = "b";
  const opponentTurn = canPlayerMove();
  game.position.turn = "w";
  const playerTurn = canPlayerMove();
  online.active = false;
  const noRoom = canPlayerMove();
  return [waiting, opponentTurn, playerTurn, noRoom];
})()
`);
assert.deepEqual(Array.from(onlineMoveCases), [false, false, true, false]);
const onlineDrawCases = run(`
(() => {
  const game = { started: true, finished: false, position: { turn: "w", halfmoveClock: 100 } };
  const online = { active: true, ready: false, color: "w" };
  ${isOnlinePlayerTurnFunction[0]}
  ${availableDrawFunction[0]}
  const waiting = availableDrawClaimReason(0);
  online.ready = true;
  game.position.turn = "b";
  const opponentTurn = availableDrawClaimReason(0);
  game.position.turn = "w";
  const playerTurn = availableDrawClaimReason(0);
  return [waiting, opponentTurn, playerTurn];
})()
`);
assert.deepEqual(Array.from(onlineDrawCases), [null, null, "כלל 50 המהלכים"]);
const claimableDrawCases = run(`
(() => {
  const game = {
    started: true,
    finished: false,
    mode: "computer",
    playerColor: "w",
    position: { turn: "b", halfmoveClock: 100 }
  };
  const online = { active: false, ready: false, color: null };
  ${isComputerTurnFunction[0]}
  ${availableDrawFunction[0]}
  ${claimableDrawFunction[0]}
  const computerTurn = claimableDrawReason(0);
  game.position.turn = "w";
  const humanTurn = claimableDrawReason(0);
  return [computerTurn, humanTurn];
})()
`);
assert.deepEqual(Array.from(claimableDrawCases), [null, "כלל 50 המהלכים"],
  "Only the human should be offered a draw claim against the computer");
const computerMoveFunction = gameSource.match(/function computerMove\(\) \{[\s\S]*?\n\}/);
assert.ok(computerMoveFunction?.[0].includes("if (!isComputerTurn()) return;"));
assert.ok(computerMoveFunction[0].includes("if (!game.thinking || !isComputerTurn()) return;"),
  "The async search must still reject stale scheduled moves");
const scheduleComputerMoveFunction = gameSource.match(/function scheduleComputerMoveIfNeeded\(\) \{[\s\S]*?\n\}/);
const afterMoveFunction = gameSource.match(/function afterMove\(\) \{[\s\S]*?\n\}/);
const startConfiguredGameFunction = gameSource.match(/function startConfiguredGame\(\) \{[\s\S]*?\n\}/);
assert.ok(scheduleComputerMoveFunction && afterMoveFunction && startConfiguredGameFunction);
assert.ok(scheduleComputerMoveFunction[0].includes("if (isComputerTurn()) setTimeout(computerMove, 50);"));
assert.ok(afterMoveFunction[0].includes("scheduleComputerMoveIfNeeded();"));
assert.ok(startConfiguredGameFunction[0].includes("scheduleComputerMoveIfNeeded();"));
assert.equal((gameSource.match(/setTimeout\(computerMove, 50\)/g) || []).length, 1,
  "The computer-move delay is defined only in the shared scheduler");
const computerScheduleCases = run(`
(() => {
  const game = { started: true, finished: false, mode: "computer", position: { turn: "b" }, playerColor: "w" };
  const online = { active: false };
  const delays = [];
  function setTimeout(callback, delay) { delays.push(delay); }
  function computerMove() {}
  ${isComputerTurnFunction[0]}
  ${scheduleComputerMoveFunction[0]}
  scheduleComputerMoveIfNeeded();
  game.position.turn = "w";
  scheduleComputerMoveIfNeeded();
  game.position.turn = "b";
  game.finished = true;
  scheduleComputerMoveIfNeeded();
  return delays;
})()
`);
assert.deepEqual(Array.from(computerScheduleCases), [50],
  "Only an active computer turn schedules the standard 50 ms delay");

// One calculation supplies the clock snapshot, move validation, and timeout monitor.
const roomClockRemainingFunction = serverSource.match(/function roomClockRemaining\(room, side, now = performance\.now\(\)\) \{[\s\S]*?\n\}/);
assert.ok(roomClockRemainingFunction, "Missing shared clock-remaining helper");
const clockRemainingCases = run(`
(() => {
  ${roomClockRemainingFunction[0]}
  const whiteTurn = { clock: { remainingMs: [5000, 5000], startedAt: 1000 } };
  const blackTurn = { clock: { remainingMs: [5000, 6000], startedAt: 1000 } };
  return [
    roomClockRemaining(whiteTurn, 0, 1500),
    roomClockRemaining(blackTurn, 1, 1500),
    roomClockRemaining(whiteTurn, 0, 7000)
  ];
})()
`);
assert.deepEqual(Array.from(clockRemainingCases), [4500, 5500, -1000],
  "Clock remaining uses one timestamp and preserves negative values for timeout checks");
const clockSnapshotForLifecycle = serverSource.match(/function clockSnapshot\(room\) \{[\s\S]*?\n\}/);
const pauseRoomClockFunction = serverSource.match(/function pauseRoomClock\(room\) \{[\s\S]*?\n\}/);
assert.ok(clockSnapshotForLifecycle && pauseRoomClockFunction, "Missing server clock helpers");
assert.ok(clockSnapshotForLifecycle[0].includes("Math.max(0, roomClockRemaining(room, activeSide))"),
  "Snapshots clamp expired time while using the shared calculation");
const moveClockSection = serverSource.slice(
  serverSource.indexOf("const hasClock = room.clock.initialMs > 0;"),
  serverSource.indexOf("let result;", serverSource.indexOf("const hasClock = room.clock.initialMs > 0;"))
);
assert.ok(moveClockSection.includes("roomClockRemaining(room, side, now)"));
const monitorStartForClockHelper = serverSource.indexOf("const clockMonitor = setInterval(() => {");
const monitorEndForClockHelper = serverSource.indexOf("\n  }, 250);", monitorStartForClockHelper);
const monitorClockSection = serverSource.slice(monitorStartForClockHelper, monitorEndForClockHelper);
assert.ok(monitorClockSection.includes("roomClockRemaining(room, side, now)"));
assert.equal((serverSource.match(/roomClockRemaining\(room,/g) || []).length, 5,
  "Clock snapshots, moves, monitoring, and action guards share one remaining-time helper");

const clockLifecycleResult = run(`
(() => {
  const performance = { now: () => 1500 };
  ${playerIndexFunction[0]}
  ${roomClockRemainingFunction[0]}
  ${clockSnapshotForLifecycle[0]}
  ${pauseRoomClockFunction[0]}
  const active = {
    game: { turn: () => "w" },
    finished: false,
    clock: { initialMs: 300000, incrementMs: 0, remainingMs: [5000, 5000], startedAt: 1000 }
  };
  const before = clockSnapshot(active);
  pauseRoomClock(active);
  const paused = { remainingMs: active.clock.remainingMs.slice(), startedAt: active.clock.startedAt };
  const noClock = {
    game: { turn: () => "w" },
    finished: false,
    clock: { initialMs: 0, incrementMs: 0, remainingMs: [0, 0], startedAt: null }
  };
  pauseRoomClock(noClock);
  const finished = {
    game: { turn: () => "w" },
    finished: true,
    clock: { initialMs: 300000, incrementMs: 0, remainingMs: [1200, 5000], startedAt: null }
  };
  pauseRoomClock(finished);
  return {
    beforeRunning: before.running,
    beforeRemaining: before.remaining,
    paused,
    noClock: { remainingMs: noClock.clock.remainingMs, startedAt: noClock.clock.startedAt },
    finished: { remainingMs: finished.clock.remainingMs, startedAt: finished.clock.startedAt }
  };
})()
`);
assert.equal(clockLifecycleResult.beforeRunning, true);
assert.deepEqual(Array.from(clockLifecycleResult.beforeRemaining), [4500, 5000]);
assert.deepEqual(Array.from(clockLifecycleResult.paused.remainingMs), [4500, 5000]);
assert.equal(clockLifecycleResult.paused.startedAt, null);
assert.deepEqual(Array.from(clockLifecycleResult.noClock.remainingMs), [0, 0]);
assert.equal(clockLifecycleResult.noClock.startedAt, null);
assert.deepEqual(Array.from(clockLifecycleResult.finished.remainingMs), [1200, 5000]);
assert.equal(clockLifecycleResult.finished.startedAt, null);
const finishGameFunction = serverSource.match(/function finishGame\(room, message\) \{[\s\S]*?\n\}/);
assert.ok(finishGameFunction);
assert.ok(finishGameFunction[0].indexOf("pauseRoomClock(room)") < finishGameFunction[0].indexOf("room.finished = true;"),
  "Finishing a game must pause its clock before marking it finished");
const roomSnapshotFunction = serverSource.match(/function roomSnapshot\(room, finished = room.finished\) \{[\s\S]*?\n\}/);
assert.ok(roomSnapshotFunction, "Missing shared room snapshot");
const gameOverPayloads = run(`
(() => {
  const sent = [];
  const room = {
    finished: false, endMessage: null,
    players: [{ ws: {} }, { ws: {} }],
    clock: { startedAt: 100 },
    history: ["initial-fen", "authoritative-fen"],
    moves: ["d2d4"]
  };
  function pauseRoomClock(target) { target.clock.startedAt = null; }
  function clockSnapshot() { return { running: false, remaining: [0, 5000] }; }
  function send(ws, message) { sent.push(message); }
  ${roomSnapshotFunction[0]}
  ${finishGameFunction[0]}
  finishGame(room, "המשחק הסתיים.");
  return { sent, finished: room.finished, endMessage: room.endMessage };
})()
`);
assert.equal(gameOverPayloads.finished, true);
assert.equal(gameOverPayloads.endMessage, "המשחק הסתיים.",
  "The room must retain the result for players who reconnect later");
assert.equal(gameOverPayloads.sent.length, 2);
for (const payload of gameOverPayloads.sent) {
  assert.deepEqual(Object.keys(payload).sort(),
    ["clock", "endMessage", "fen", "finished", "history", "message", "moves", "type"]);
  assert.equal(payload.type, "game_over");
  assert.equal(payload.message, "המשחק הסתיים.");
  assert.equal(payload.endMessage, "המשחק הסתיים.");
  assert.equal(payload.fen, "authoritative-fen");
  assert.deepEqual(Array.from(payload.history), ["initial-fen", "authoritative-fen"]);
  assert.deepEqual(Array.from(payload.moves), ["d2d4"]);
  assert.equal(payload.finished, true);
  assert.equal(payload.clock.running, false);
}
const gameOverStart = onlineClockChecksSource.indexOf('case "game_over":');
const gameOverEnd = onlineClockChecksSource.indexOf("break;", gameOverStart);
assert.ok(gameOverStart >= 0 && gameOverEnd > gameOverStart);
const gameOverClient = onlineClockChecksSource.slice(gameOverStart, gameOverEnd + 6);
assert.ok(gameOverClient.includes("message.message") &&
  gameOverClient.includes("applyServerState(message)"),
  "A game-over message must restore the server's authoritative position before showing its result");
assert.ok(serverSource.includes("const ALLOWED_ROOM_TIMES = ["));
assert.ok(serverSource.includes("const ALLOWED_ROOM_INCREMENTS = ["));
assert.ok(serverSource.includes("ALLOWED_ROOM_TIMES.includes(requestedTime)"));

// Creating a room starts with exactly one player; room_created already carries its initial state.
const createGameRoomFunction = serverSource.match(/function createGameRoom\(ws, message\) \{[\s\S]*?\n\}/);
assert.ok(createGameRoomFunction, "Missing createGameRoom function");
const createdRoomMessages = run(`
(() => {
  const ALLOWED_ROOM_TIMES = [60000, 300000, 600000];
  const ALLOWED_ROOM_INCREMENTS = [0, 3000, 5000];
  const rooms = new Map();
  const sent = [];
  let statusCalls = 0;
  const START_FEN = "start";
  function createRoomCode() { return "ROOM01"; }
  function createToken() { return "token"; }
  class Chess { fen() { return START_FEN; } }
  function attachPlayer(room, color, ws, token) { room.players[color] = { ws, token }; }
  function sendRoomState(ws, room, color, token, type) { sent.push({ type, room, color, token }); }
  function sendRoomStatus() { statusCalls++; }
  ${createGameRoomFunction[0]}
  const ws = {};
  createGameRoom(ws, { initialMs: 600000, incrementMs: 0 });
  const room = rooms.get("ROOM01");
  return {
    messages: sent.map(message => message.type),
    statusCalls,
    connectedPlayers: room.players.filter(Boolean).length,
    startedAt: room.clock.startedAt,
    endMessage: room.endMessage
  };
})()
`);
assert.deepEqual(Array.from(createdRoomMessages.messages), ["room_created"]);
assert.equal(createdRoomMessages.statusCalls, 0);
assert.equal(createdRoomMessages.connectedPlayers, 1);
assert.equal(createdRoomMessages.startedAt, null);
assert.equal(createdRoomMessages.endMessage, null);
assert.ok(onlineClockChecksSource.includes("online.ready = false;"),
  "The client begins room creation in the not-ready state");

// A player rejoining a finished room must see the stored result, not a waiting message.
const onRoomEnteredFunction = onlineClockChecksSource.match(/function onRoomEntered\(message\) \{[\s\S]*?\n\}/);
assert.ok(onRoomEnteredFunction && onRoomEnteredFunction[0].includes("message.endMessage"));
const reconnectResult = run(`
(() => {
  const online = { color: null };
  const game = { clock: {} };
  const location = { protocol: "https:", href: "https://shach.onrender.com/" };
  const onlineUi = { roomCode: { value: "" } };
  const sessionStorage = { setItem() {} };
  let status = "";
  function setAddress() {}
  function describeRoomClock() { return "5 דקות"; }
  function showOnlineInfo() {}
  function applyServerState(message) { game.finished = message.finished; }
  function setStatus(message) { status = message; }
  ${onRoomEnteredFunction[0]}
  onRoomEntered({
    type: "room_joined", room: "ABC123", color: 1, token: "saved-token",
    clock: { initialMs: 300000, incrementMs: 0 },
    finished: true, endMessage: "הזמן של הלבן אזל — השחור ניצח."
  });
  return { status, finished: game.finished, color: online.color };
})()
`);
assert.equal(reconnectResult.finished, true);
assert.equal(reconnectResult.color, "b");
assert.equal(reconnectResult.status, "הזמן של הלבן אזל — השחור ניצח.");

assert.ok(serverSource.includes("ALLOWED_ROOM_INCREMENTS.includes(requestedIncrement)"));

// Room joining shares one invalid-seat guard while preserving reconnect and full-room errors.
const joinGameRoomFunction = serverSource.match(/function joinGameRoom\(ws, message\) \{[\s\S]*?\n\}/);
assert.ok(joinGameRoomFunction, "Missing joinGameRoom function");
const roomJoinResults = run(`
(() => {
  const rooms = new Map([
    ["AAAAAA", { players: [null, null] }],
    ["BBBBBB", { players: [{ token: "first" }, null] }],
    ["CCCCCC", { players: [{ token: "first" }, { token: "second" }] }],
    ["DDDDDD", { players: [{ token: "resume-me" }, null] }],
    ["EEEEEE", { players: [{ token: "someone-else" }, null] }],
    ["FFFFF1", { finished: true, players: [null, { token: "finished-opponent", ws: {} }] }],
    ["FFFFF2", { finished: true, players: [{ token: "finished-resume", ws: null }, { token: "finished-opponent", ws: {} }] }]
  ]);
  const sent = [];
  let tokenNumber = 0;
  function createToken() { return "new-token-" + (++tokenNumber); }
  function attachPlayer(room, color, ws, token) { room.players[color] = { ws, token }; ws.color = color; }
  function sendRoomState(ws, room, color, token, type) { sent.push({ type, color, token, finished: room.finished || false }); }
  function sendRoomStatus() {}
  function sendRoomError(ws, message) { sent.push({ type: "room_error", message }); }
  const ROOM_CODE_PATTERN = /^[A-F0-9]{6}$/;
  ${joinGameRoomFunction[0]}
  const first = {}, second = {}, third = {}, resumed = {}, invalidToken = {};
  joinGameRoom(first, { room: "AAAAAA" });
  joinGameRoom(second, { room: "BBBBBB" });
  joinGameRoom(third, { room: "CCCCCC" });
  joinGameRoom(resumed, { room: "DDDDDD", token: "resume-me" });
  joinGameRoom(invalidToken, { room: "EEEEEE", token: "wrong-token" });

  const finishedNew = {};
  const finishedNewStart = sent.length;
  joinGameRoom(finishedNew, { room: "FFFFF1" });
  const finishedNewMessages = sent.slice(finishedNewStart);

  const finishedReturning = {};
  const finishedReturningStart = sent.length;
  joinGameRoom(finishedReturning, { room: "FFFFF2", token: "finished-resume" });
  const finishedReturningMessages = sent.slice(finishedReturningStart);

  return {
    firstColor: first.color,
    firstToken: rooms.get("AAAAAA").players[0].token,
    secondColor: second.color,
    resumedColor: resumed.color,
    resumedToken: rooms.get("DDDDDD").players[0].token,
    thirdMessages: sent.filter(message => message.type === "room_error").slice(0,2),
    finishedNewColor: finishedNew.color,
    finishedNewMessages,
    finishedNewSeat: rooms.get("FFFFF1").players[0],
    finishedReturningColor: finishedReturning.color,
    finishedReturningToken: rooms.get("FFFFF2").players[0].token,
    finishedReturningMessages
  };
})()
`);
assert.equal(roomJoinResults.firstColor, 0);
assert.equal(roomJoinResults.firstToken, "new-token-1");
assert.equal(roomJoinResults.secondColor, 1);
assert.equal(roomJoinResults.resumedColor, 0);
assert.equal(roomJoinResults.resumedToken, "resume-me");
assert.equal(roomJoinResults.thirdMessages.length, 2);
assert.match(roomJoinResults.thirdMessages[0].message, /החדר מלא/);
assert.match(roomJoinResults.thirdMessages[1].message, /מפתח החיבור אינו תואם/);

assert.equal(roomJoinResults.finishedNewColor, undefined,
  "A new player must not occupy a seat in a finished room");
assert.equal(roomJoinResults.finishedNewSeat, null);
assert.equal(roomJoinResults.finishedNewMessages.length, 1);
assert.equal(roomJoinResults.finishedNewMessages[0].type, "room_error");
assert.match(roomJoinResults.finishedNewMessages[0].message, /כבר הסתיים/);

assert.equal(roomJoinResults.finishedReturningColor, 0,
  "The original player may reconnect to read a finished game's result");
assert.equal(roomJoinResults.finishedReturningToken, "finished-resume");
assert.equal(roomJoinResults.finishedReturningMessages.length, 1);
assert.equal(roomJoinResults.finishedReturningMessages[0].type, "room_joined");
assert.equal(roomJoinResults.finishedReturningMessages[0].finished, true);


assert.ok(serverSource.split("roomSnapshot(room").length - 1 >= 3);

// The undo label lives in the HTML, so render() does not rewrite it repeatedly.
assert.ok(!gameSource.includes('ui.undo.textContent = "בטל תור"'));
assert.ok(fs.readFileSync("index.html", "utf8").includes('id="undo" class="action" disabled>בטל תור</button>'));

// Both game-start and return-to-setup paths share their common reset.
assert.ok(gameSource.includes("function resetGamePosition(started)"));
assert.equal(gameSource.split("resetGamePosition(").length - 1, 3);

const resetPositionFunction = gameSource.match(/function resetGamePosition\(started\) \{[\s\S]*?\n\}/);
assert.ok(resetPositionFunction, "Missing shared game reset function");
const resetResults = run(`
(() => {
  const START_FEN = "test-start";
  const game = {
    position: { old: true },
    history: ["old"],
    moveList: ["e2e4"],
    thinking: true,
    finished: true,
    started: false,
    clock: { startedAt: 123, onlineSnapshot: { old: true } }
  };
  const parseFEN = fen => ({ fen });
  const toFEN = position => position.fen;
  let clearCalls = 0;
  function clearSelection() { clearCalls++; }
  function clearStats() { clearCalls++; }
  let cancelCalls = 0;
  function cancelPromotionChoice() { cancelCalls++; }
  ${resetPositionFunction[0]}

  resetGamePosition(true);
  const started = {
    fen: game.position.fen,
    history: game.history[0],
    moves: game.moveList.length,
    thinking: game.thinking,
    finished: game.finished,
    started: game.started,
    startedAt: game.clock.startedAt,
    onlineSnapshot: game.clock.onlineSnapshot
  };
  resetGamePosition(false);
  return {
    started,
    setupStarted: game.started,
    clearCalls,
    cancelCalls
  };
})()
`);
assert.equal(resetResults.started.fen, "test-start");
assert.equal(resetResults.started.history, "test-start");
assert.equal(resetResults.started.moves, 0);
assert.equal(resetResults.started.thinking, false);
assert.equal(resetResults.started.finished, false);
assert.equal(resetResults.started.started, true);
// resetGamePosition changes the board/game state, not the clock lifecycle.
assert.equal(resetResults.started.startedAt, 123);
assert.equal(resetResults.started.onlineSnapshot, null);
assert.equal(resetResults.setupStarted, false);
assert.equal(resetResults.clearCalls, 4);
assert.equal(resetResults.cancelCalls, 2);

// The callers, not the position reset, own clock lifecycle.
const resetGameStateFunction = gameSource.match(/function resetGameState\(\) \{[\s\S]*?\n\}/);
const returnToSetupFunction = gameSource.match(/function returnToSetup\(\) \{[\s\S]*?\n\}/);
assert.ok(resetGameStateFunction?.[0].includes("game.clock.startedAt = game.clock.enabled ? clockNow() : null"));
assert.ok(returnToSetupFunction?.[0].includes("resetGamePosition(false);\n  game.clock.startedAt = null;"));

// Guards already guaranteed by handleMove() must not be repeated later.
const moveHandlerStart = serverSource.indexOf("function handleMove(ws, room, message)");
const messageHandlerStart = serverSource.indexOf("function handleMessage(ws, raw)", moveHandlerStart);
assert.ok(moveHandlerStart >= 0 && messageHandlerStart > moveHandlerStart, "Could not find move handler");
const moveHandler = serverSource.slice(moveHandlerStart, messageHandlerStart);
assert.ok(moveHandler.includes("!room.players[1 - ws.color]"),
  "A move requires an assigned opponent seat, but that seat may be disconnected");
assert.ok(!moveHandler.includes("connectedPlayers(room) !== 2"),
  "A disconnected opponent must not block the connected player's turn");
assert.ok(moveHandler.includes("roomClockRemaining(room, side, now)"),
  "The active player's clock is checked before accepting a move");
const moveExpiryGuardIndex = moveHandler.indexOf("if (expireIfClockExpired(room)) return;");
assert.ok(moveExpiryGuardIndex > moveHandler.indexOf("if (room.finished || !room.players[1 - ws.color])") &&
  moveExpiryGuardIndex < moveHandler.indexOf("const side = playerIndex(room.game.turn())") &&
  moveExpiryGuardIndex < moveHandler.indexOf("const uci = String(message.uci || \"\");"),
  "Resolve a fallen clock before checking turn ownership or UCI syntax");

const expiredMalformedMove = run(`
(() => {
  const events = [];
  const ws = { color: 0 };
  const room = { finished: false, players: [{}, {}] };
  function expireIfClockExpired() { events.push("expire"); return true; }
  function playerIndex() { events.push("turn"); return 0; }
  function sendRoomError() { events.push("error"); }
  ${moveHandler}
  handleMove(ws, room, { uci: "invalid" });
  return events;
})()
`);
assert.deepEqual(Array.from(expiredMalformedMove), ["expire"],
  "A malformed or out-of-turn move cannot delay an already-fallen clock");

const disconnectedOpponentMove = run(`
(() => {
  const sent = [];
  const errors = [];
  const WebSocket = { OPEN: 1 };
  const ws = { color: 0, readyState: WebSocket.OPEN };
  let turn = "w";
  function send(target, message) {
    if (target?.readyState === WebSocket.OPEN) sent.push(message);
  }
  function sendRoomError(target, message) { errors.push(message); }
  function playerIndex(color) { return color === "w" ? 0 : 1; }
  function expireIfClockExpired() { return false; }
  function automaticEndMessage() { return null; }
  function roomSnapshot(room, finished = room.finished) {
    return { fen: room.game.fen(), history: room.history, moves: room.moves, finished };
  }
  ${moveHandler}
  const room = {
    finished: false,
    players: [{ token: "self", ws }, { token: "opponent", ws: null }],
    game: {
      turn: () => turn,
      move() { turn = "b"; return {}; },
      fen: () => "after-e4"
    },
    moves: [],
    history: ["start"],
    clock: { initialMs: 0, incrementMs: 0, remainingMs: [0, 0], startedAt: null }
  };
  handleMove(ws, room, { uci: "e2e4" });
  const accepted = {
    messages: sent.map(message => message.type),
    errors: errors.slice(),
    moves: room.moves,
    turn,
    history: room.history
  };
  const emptySeatRoom = {
    finished: false,
    players: [{ token: "self", ws }, null],
    game: {
      turn: () => "w",
      move() { return {}; },
      fen: () => "not-allowed"
    },
    moves: [],
    history: ["start"],
    clock: { initialMs: 0, incrementMs: 0, remainingMs: [0, 0], startedAt: null }
  };
  sent.length = 0;
  errors.length = 0;
  handleMove(ws, emptySeatRoom, { uci: "e2e4" });
  return {
    accepted,
    emptySeat: { messages: sent.map(message => message.type), errors, moves: emptySeatRoom.moves }
  };
})()
`);
assert.deepEqual(Array.from(disconnectedOpponentMove.accepted.messages), ["move_accepted"]);
assert.deepEqual(Array.from(disconnectedOpponentMove.accepted.errors), []);
assert.deepEqual(Array.from(disconnectedOpponentMove.accepted.moves), ["e2e4"]);
assert.equal(disconnectedOpponentMove.accepted.turn, "b");
assert.deepEqual(Array.from(disconnectedOpponentMove.accepted.history), ["start", "after-e4"]);
assert.deepEqual(Array.from(disconnectedOpponentMove.emptySeat.messages), []);
assert.equal(disconnectedOpponentMove.emptySeat.errors.length, 1);
assert.deepEqual(Array.from(disconnectedOpponentMove.emptySeat.moves), []);

// Two connected players start a clock before handleMove can pass its entry guard.
const connectedPlayersFunction = serverSource.match(/function connectedPlayers\(room\) \{[\s\S]*?\n\}/);
const clockSnapshotFunction = serverSource.match(/function clockSnapshot\(room\) \{[\s\S]*?\n\}/);
const sendRoomStatusFunction = serverSource.match(/function sendRoomStatus\(room\) \{[\s\S]*?\n\}/);
assert.ok(connectedPlayersFunction && clockSnapshotFunction && sendRoomStatusFunction);
const clockStartResult = run(`
(() => {
  const WebSocket = { OPEN: 1 };
  const sent = [];
  function send(ws, message) {
    if (ws?.readyState === WebSocket.OPEN) sent.push(message);
  }
  ${connectedPlayersFunction[0]}
  ${clockSnapshotFunction[0]}
  ${sendRoomStatusFunction[0]}
  const room = {
    players: [{ ws: { readyState: 1 } }, null],
    game: { turn: () => "w" },
    finished: false,
    clock: { initialMs: 300000, incrementMs: 0, remainingMs: [300000, 300000], startedAt: null }
  };
  const onePlayerCount = sendRoomStatus(room);
  const onePlayerStart = room.clock.startedAt;
  room.players[1] = { ws: { readyState: 1 } };
  const twoPlayerCount = sendRoomStatus(room);
  const twoPlayerStart = room.clock.startedAt;
  room.players[1].ws = null;
  const disconnectedPlayerCount = sendRoomStatus(room);
  return {
    onePlayerCount, onePlayerStart, twoPlayerCount, twoPlayerStart,
    disconnectedPlayerCount, disconnectedPlayerStatus: sent[sent.length - 1],
    clockAfterDisconnect: room.clock.startedAt,
    status: sent[2]
  };
})()
`);
assert.equal(clockStartResult.onePlayerCount, 1);
assert.equal(clockStartResult.onePlayerStart, null);
assert.equal(clockStartResult.twoPlayerCount, 2);
assert.ok(Number.isFinite(clockStartResult.twoPlayerStart), "The clock starts when the second player connects");
assert.equal(clockStartResult.status.type, "room_status");
assert.equal(clockStartResult.status.ready, true);
assert.equal(clockStartResult.status.opponentConnected, true);
assert.equal(clockStartResult.disconnectedPlayerCount, 1);
assert.equal(clockStartResult.disconnectedPlayerStatus.ready, true,
  "A disconnected player's reserved seat keeps the active player able to move");
assert.equal(clockStartResult.disconnectedPlayerStatus.opponentConnected, false);
assert.equal(clockStartResult.clockAfterDisconnect, clockStartResult.twoPlayerStart,
  "An unexpected disconnect does not reset or pause the clock");
assert.ok(!("connectedPlayers" in clockStartResult.status), "Do not send an unused connectedPlayers field");

const expireClockFunction = serverSource.match(/function expireClock\(room, side\) \{[\s\S]*?\n\}/);
assert.ok(expireClockFunction, "Missing clock expiration function");
assert.ok(!expireClockFunction[0].includes("if (room.finished) return;"),
  "Callers already reject finished games before expiring the clock");


// Online flagfall uses the opponent's material, not merely total material on the board.
const serverBareKingHelper = serverSource.match(/function hasNonKingPiece\(game, color\) \{[\s\S]*?\n\}/);
assert.ok(serverBareKingHelper, "Missing server bare-king helper");
const serverFlagfallResults = run(`
(() => {
  function finishGame(room, message) { room.result = message; }
  ${serverBareKingHelper[0]}
  ${expireClockFunction[0]}
  function makeRoom(board) {
    return {
      clock: { remainingMs: [1000, 2000] },
      game: {
        board: () => board,
        isInsufficientMaterial: () => false
      }
    };
  }
  const bareKing = makeRoom([[{type:"k",color:"w"},{type:"k",color:"b"}]]);
  const rookAgainstKing = makeRoom([[{type:"k",color:"w"},{type:"k",color:"b"},{type:"r",color:"b"}]]);
  expireClock(bareKing, 0);
  expireClock(rookAgainstKing, 0);
  return { bareKing: bareKing.result, rookAgainstKing: rookAgainstKing.result };
})()
`);
assert.match(serverFlagfallResults.bareKing, /תיקו/);
assert.match(serverFlagfallResults.rookAgainstKing, /השחור ניצח/);
const serverResignHandler = serverSource.match(/} else if \(message\.type === "resign"\) \{[\s\S]*?\n  \}/);
assert.ok(serverResignHandler && serverResignHandler[0].includes("hasNonKingPiece"),
  "Online resignation must apply the same bare-king draw rule");


// A flag that has already fallen beats a later draw claim, resignation, or leave.
const expireIfClockExpiredFunction = serverSource.match(/function expireIfClockExpired\(room\) \{[\s\S]*?\n\}/);
assert.ok(expireIfClockExpiredFunction, "Missing clock-expiry guard");
const actualClockExpiry = run(`
(() => {
  const performance = { now: () => 1500 };
  function playerIndex(color) { return color === "w" ? 0 : 1; }
  function roomClockRemaining(room, side, now = performance.now()) {
    return room.clock.remainingMs[side] - (now - room.clock.startedAt);
  }
  function hasNonKingPiece() { return true; }
  function finishGame(room, message) { room.finished = true; room.endMessage = message; }
  ${expireClockFunction[0]}
  ${expireIfClockExpiredFunction[0]}
  const expired = {
    finished: false,
    game: {
      turn: () => "w",
      isInsufficientMaterial: () => false,
      board: () => [[{type:"k",color:"w"},{type:"k",color:"b"},{type:"r",color:"b"}]]
    },
    clock: { initialMs: 300000, remainingMs: [1000, 2000], startedAt: 500 }
  };
  const stillRunning = {
    ...expired,
    finished: false,
    endMessage: null,
    clock: { initialMs: 300000, remainingMs: [1000, 2000], startedAt: 1000 }
  };
  const noClock = {
    ...expired,
    finished: false,
    endMessage: null,
    clock: { initialMs: 0, remainingMs: [0, 0], startedAt: null }
  };
  const expiredResult = expireIfClockExpired(expired);
  return {
    expiredResult,
    expiredFinished: expired.finished,
    expiredMessage: expired.endMessage,
    expiredRemaining: expired.clock.remainingMs[0],
    runningResult: expireIfClockExpired(stillRunning),
    runningFinished: stillRunning.finished,
    noClockResult: expireIfClockExpired(noClock),
    noClockFinished: noClock.finished
  };
})()
`);
assert.equal(actualClockExpiry.expiredResult, true);
assert.equal(actualClockExpiry.expiredFinished, true);
assert.match(actualClockExpiry.expiredMessage, /הזמן של הלבן אזל/);
assert.equal(actualClockExpiry.expiredRemaining, 0);
assert.equal(actualClockExpiry.runningResult, false);
assert.equal(actualClockExpiry.runningFinished, false);
assert.equal(actualClockExpiry.noClockResult, false);
assert.equal(actualClockExpiry.noClockFinished, false);

const drawClaimFunction = serverSource.match(/function handleDrawClaim\(ws, room\) \{[\s\S]*?\n\}/);
assert.ok(drawClaimFunction);
const expiredDrawClaim = run(`
(() => {
  let guardCalls = 0, drawChecks = 0, finishes = 0;
  const room = { finished: false };
  const ws = { color: 0 };
  function expireIfClockExpired() { guardCalls++; return true; }
  function playerIndex() { return 0; }
  function drawClaimReason() { drawChecks++; return "כלל 50 המהלכים"; }
  function finishGame() { finishes++; }
  function sendRoomError() {}
  ${drawClaimFunction[0]}
  handleDrawClaim(ws, room);
  return { guardCalls, drawChecks, finishes };
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(expiredDrawClaim)), { guardCalls: 1, drawChecks: 0, finishes: 0 });

const leaveRoomGuardFunction = serverSource.match(/function leaveRoom\(ws, room\) \{[\s\S]*?\n\}/);
assert.ok(leaveRoomGuardFunction);
const leaveAfterFlagfall = run(`
(() => {
  const events = [];
  const ws = { roomId: "ABC123", color: 0 };
  const room = { players: [{ ws }, null] };
  function expireIfClockExpired() { events.push("clock"); return true; }
  function notifyRoomPlayerLeft() { events.push("leave"); }
  ${leaveRoomGuardFunction[0]}
  leaveRoom(ws, room);
  return { events, seatFreed: room.players[0] === null, roomId: ws.roomId, color: ws.color };
})()
`);
assert.deepEqual(Array.from(leaveAfterFlagfall.events), ["clock", "leave"]);
assert.equal(leaveAfterFlagfall.seatFreed, true);
assert.equal(leaveAfterFlagfall.roomId, null);
assert.equal(leaveAfterFlagfall.color, null);

assert.ok(serverResignHandler[0].indexOf("expireIfClockExpired(room)") <
  serverResignHandler[0].indexOf("const resigningColor"),
  "A prior flag fall must be resolved before processing resignation");

const finishedDepartureHandler = serverSource.match(/function notifyRoomPlayerLeft\(room, color, seatFreed = false\) \{[\s\S]*?\n\}/);
assert.ok(finishedDepartureHandler);
const finishedDepartureNotice = run(`
(() => {
  const sent = [];
  const room = { id: "ABC123", finished: true, players: [null, { ws: {} }] };
  function send(ws, message) { sent.push(message); }
  function pauseRoomClock() {}
  function sendRoomStatus() { return 1; }
  const rooms = { delete() {} };
  ${finishedDepartureHandler[0]}
  notifyRoomPlayerLeft(room, 0, true);
  return sent.map(message => message.type);
})()
`);
assert.ok(!Array.from(finishedDepartureNotice).includes("peer_disconnected"),
  "A disconnect notice must not replace an already confirmed result");


// Room-less errors remain small; active-game errors carry the authoritative snapshot.
const sendRoomErrorFunction = serverSource.match(/function sendRoomError\(ws, message, room = null\) \{[\s\S]*?\n\}/);
assert.ok(sendRoomErrorFunction);
const roomErrorPayloads = run(`
(() => {
  const sent = [];
  function send(ws, message) { sent.push(message); }
  function clockSnapshot() { return { running: false, remaining: [4000, 5000] }; }
  ${roomSnapshotFunction[0]}
  ${sendRoomErrorFunction[0]}
  const room = {
    history: ["initial-fen", "official-fen"],
    moves: ["e2e4"],
    finished: false,
    endMessage: null
  };
  sendRoomError({}, "bad room code");
  sendRoomError({}, "move rejected", room);
  return sent;
})()
`);
assert.deepEqual(Object.keys(roomErrorPayloads[0]), ["type", "message"]);
assert.equal(roomErrorPayloads[0].message, "bad room code");
assert.deepEqual(Object.keys(roomErrorPayloads[1]).sort(),
  ["clock", "endMessage", "fen", "finished", "history", "message", "moves", "type"]);
assert.equal(roomErrorPayloads[1].type, "room_error");
assert.equal(roomErrorPayloads[1].message, "move rejected");
assert.equal(roomErrorPayloads[1].fen, "official-fen");
assert.deepEqual(Array.from(roomErrorPayloads[1].history), ["initial-fen", "official-fen"]);
assert.deepEqual(Array.from(roomErrorPayloads[1].moves), ["e2e4"]);
assert.equal(roomErrorPayloads[1].finished, false);
for (const line of moveHandler.split("\n").filter(line => line.includes("sendRoomError("))) {
  assert.ok(line.includes(", room);"), "Move errors must restore the active room snapshot");
}
for (const line of drawClaimFunction[0].split("\n").filter(line => line.includes("sendRoomError("))) {
  assert.ok(line.includes(", room);"), "Draw-claim errors must restore the active room snapshot");
}
const roomErrorBranch = onlineClockChecksSource.match(/case "room_error":[\s\S]*?showOnlineInfo\(message\.message\);\s*break;/);
assert.ok(roomErrorBranch && roomErrorBranch[0].includes("applyServerState(message)") &&
  roomErrorBranch[0].includes("message.finished && message.endMessage"),
  "Room errors with snapshots resync the board and preserve finished results");

const roomErrorRuntimeResults = run(`
(() => {
  const game = { position: { fen: "optimistic-move" }, history: ["start", "optimistic-move"],
    moveList: ["e2e4"], finished: false, thinking: false };
  const online = { active: true, ready: true, opponentDisconnected: false, color: "w" };
  const statuses = [], infos = [];
  let message = {
    message: "move rejected", fen: "official-server-fen",
    history: ["initial-fen", "official-server-fen"], moves: ["d2d4"],
    finished: false, endMessage: null
  };
  let renders = 0, endings = 0;
  function parseFEN(fen) { return { fen }; }
  function clearSelection() {}
  function render() { renders++; }
  function endGame(message) { game.finished = true; statuses.push(message); endings++; }
  function endGameAndRender(message) { endGame(message); render(); }
  function setStatus(message) { statuses.push(message); }
  function showOnlineInfo(message) { infos.push(message); }
  ${applyServerState[0]}
  switch ("room_error") {
    ${roomErrorBranch[0]}
  }
  const rejectedMove = {
    fen: game.position.fen, moves: game.moveList.slice(), finished: game.finished,
    status: statuses.slice(), infos: infos.slice(), renders, endings
  };

  game.position = { fen: "optimistic-after-finished" };
  game.history = ["wrong"];
  game.moveList = ["wrong"];
  game.finished = false;
  statuses.length = 0;
  infos.length = 0;
  renders = 0;
  endings = 0;
  const finishedMessage = {
    message: "move rejected", fen: "final-server-fen",
    history: ["final-server-fen"], moves: [], finished: true,
    endMessage: "תיקו — המשחק הסתיים."
  };
  message = finishedMessage;
  switch ("room_error") {
    ${roomErrorBranch[0]}
  }
  return {
    rejectedMove,
    final: {
      fen: game.position.fen, moves: game.moveList.slice(), finished: game.finished,
      status: statuses.slice(), infos: infos.slice(), renders, endings
    }
  };
})()
`);
assert.equal(roomErrorRuntimeResults.rejectedMove.fen, "official-server-fen");
assert.deepEqual(Array.from(roomErrorRuntimeResults.rejectedMove.moves), ["d2d4"]);
assert.equal(roomErrorRuntimeResults.rejectedMove.finished, false);
assert.deepEqual(Array.from(roomErrorRuntimeResults.rejectedMove.status), ["move rejected"]);
assert.deepEqual(Array.from(roomErrorRuntimeResults.rejectedMove.infos), ["move rejected"]);
assert.equal(roomErrorRuntimeResults.final.fen, "final-server-fen");
assert.deepEqual(Array.from(roomErrorRuntimeResults.final.moves), []);
assert.equal(roomErrorRuntimeResults.final.finished, true);
assert.deepEqual(Array.from(roomErrorRuntimeResults.final.status), ["תיקו — המשחק הסתיים."]);
assert.deepEqual(Array.from(roomErrorRuntimeResults.final.infos), []);
assert.equal(roomErrorRuntimeResults.final.endings, 1);

// The opponent-move colour is redundant: the position turn and UCI already identify it.
const opponentMoveSend = moveHandler.match(/send\(opponent\.ws, \{ type: "opponent_move"[\s\S]*?\}\);/);
assert.ok(opponentMoveSend, "Missing opponent-move message");
assert.ok(!opponentMoveSend[0].includes("color:"), "Do not send an unused opponent-move color field");
const opponentMoveClient = onlineClockChecksSource.match(/function onOpponentMove\(message\) \{[\s\S]*?\n\}/);
assert.ok(opponentMoveClient && !opponentMoveClient[0].includes("message.color"));

// An intentional leave frees the seat; a socket disconnect keeps the token reserved.
const notifyRoomPlayerLeftFunction = serverSource.match(/function notifyRoomPlayerLeft\(room, color, seatFreed = false\) \{[\s\S]*?\n\}/);
const leaveRoomFunction = serverSource.match(/function leaveRoom\(ws, room\) \{[\s\S]*?\n\}/);
assert.ok(notifyRoomPlayerLeftFunction && leaveRoomFunction);
const peerDisconnectResults = run(`
(() => {
  const sent = [];
  const deleted = [];
  let pauseCount = 0;
  function send(ws, message) { sent.push(message); }
  function sendRoomStatus(room) {
    const opponentSeat = room.players[0];
    sent.push({
      type: "room_status",
      ready: Boolean(opponentSeat),
      opponentConnected: opponentSeat?.ws?.readyState === 1
    });
    return 1;
  }
  function pauseRoomClock(room) {
    pauseCount++;
    room.clock.startedAt = null;
  }
  const rooms = { delete: id => deleted.push(id) };
  ${notifyRoomPlayerLeftFunction[0]}
  const opponent = { ws: { readyState: 1 } };
  const explicitRoom = {
    id: "ABC123",
    players: [null, opponent],
    clock: { startedAt: 1000 }
  };
  notifyRoomPlayerLeft(explicitRoom, 0, true);
  const explicitLeaveOrder = sent.map(message => message.type);
  const explicitStatus = sent[0];
  const explicitLeave = sent.pop();
  const explicitLeaveClock = explicitRoom.clock.startedAt;
  sent.length = 0;

  const disconnectedRoom = {
    id: "ABC123",
    players: [{ token: "reserved", ws: null }, opponent],
    clock: { startedAt: 2000 }
  };
  notifyRoomPlayerLeft(disconnectedRoom, 0);
  const disconnectOrder = sent.map(message => message.type);
  const disconnectStatus = sent[0];
  const disconnect = sent.pop();
  return {
    explicitLeave, disconnect, explicitLeaveOrder, disconnectOrder,
    explicitStatus, disconnectStatus, deleted, pauseCount, explicitLeaveClock,
    disconnectClock: disconnectedRoom.clock.startedAt
  };
})()
`);
assert.equal(peerDisconnectResults.explicitLeave.type, "peer_disconnected");
assert.deepEqual(Array.from(peerDisconnectResults.explicitLeaveOrder), ["room_status", "peer_disconnected"]);
assert.deepEqual(Array.from(peerDisconnectResults.disconnectOrder), ["room_status", "peer_disconnected"],
  "The detailed disconnect notice must arrive after room_status so it remains visible");
assert.equal(peerDisconnectResults.explicitLeave.seatFreed, true);
assert.equal(peerDisconnectResults.explicitStatus.ready, false,
  "An intentional leave frees the opponent seat");
assert.equal(peerDisconnectResults.disconnectStatus.ready, true,
  "An unexpected disconnect keeps the opponent seat reserved");
assert.equal(peerDisconnectResults.disconnectStatus.opponentConnected, false);
assert.equal(peerDisconnectResults.disconnect.type, "peer_disconnected");
assert.equal(peerDisconnectResults.disconnect.seatFreed, false);
assert.equal(peerDisconnectResults.deleted.length, 0);
assert.equal(peerDisconnectResults.pauseCount, 1,
  "Only an intentional leave pauses the clock while waiting for a replacement player");
assert.equal(peerDisconnectResults.explicitLeaveClock, null);
assert.equal(peerDisconnectResults.disconnectClock, 2000,
  "An unexpected disconnect must leave the active server clock running");
assert.ok(notifyRoomPlayerLeftFunction[0].includes("if (seatFreed) pauseRoomClock(room);"),
  "Only a seat-freed intentional leave may pause the room clock");
assert.ok(!leaveRoomFunction[0].includes("pauseRoomClock("),
  "The shared departure handler owns clock pausing");
assert.ok(leaveRoomFunction[0].includes("notifyRoomPlayerLeft(room, color, true)"));
const closeHandlerStart = serverSource.indexOf('ws.on("close", () => {');
const closeHandlerEnd = serverSource.indexOf("\n    });", closeHandlerStart);
const closeHandler = serverSource.slice(closeHandlerStart, closeHandlerEnd);
assert.ok(closeHandler.includes("notifyRoomPlayerLeft(room, color);"));
assert.ok(!closeHandler.includes("notifyRoomPlayerLeft(room, color, true)"));
assert.ok(!closeHandler.includes("pauseRoomClock("),
  "Unexpected disconnects use the same shared clock-pause path");
assert.ok(onlineClockChecksSource.includes('message.seatFreed'));

assert.ok(moveHandler.indexOf("if (room.finished || !room.players[1 - ws.color])") < moveHandler.indexOf("expireClock(room, side)"),
  "Move handler must guard finished games before expiring the clock");
const clockMonitorStart = serverSource.indexOf("const clockMonitor = setInterval(() => {");
const clockMonitorEnd = serverSource.indexOf("\n  }, 250);", clockMonitorStart);
assert.ok(clockMonitorStart >= 0 && clockMonitorEnd > clockMonitorStart, "Missing clock monitor");
const clockMonitor = serverSource.slice(clockMonitorStart, clockMonitorEnd);
assert.ok(clockMonitor.indexOf("if (room.finished || room.clock.initialMs <= 0 || room.clock.startedAt === null)") <
  clockMonitor.indexOf("expireClock(room, side)"),
  "Clock monitor must guard finished/paused games before expiration");

const messageHandler = serverSource.match(/function handleMessage\(ws, raw\) \{[\s\S]*?\n\}/);
assert.ok(messageHandler, "Missing WebSocket message handler");
const invalidMessages = run(`
(() => {
  const WebSocket = { OPEN: 1 };
  const activeSocket = { readyState: WebSocket.OPEN };
  const sent = [];
  const send = (ws, message) => sent.push(message);
  const sendRoomError = (ws, message) => send(ws, { type: "room_error", message });
  ${messageHandler[0]}
  for (const raw of ["{", "null", "false", "0", "\\"text\\""]) {
    handleMessage(activeSocket, { toString: () => raw });
  }
  return sent;
})()
`);
assert.equal(invalidMessages.length, 5);
for (const message of invalidMessages) {
  assert.equal(message.type, "room_error");
  assert.equal(message.message, "התקבלה הודעה לא תקינה.");
}

// A replaced WebSocket may still have queued frames while it is closing.
// Such frames must not create/join rooms or reclaim a seat.
const closedSocketMessages = run(`
(() => {
  const WebSocket = { OPEN: 1, CLOSING: 2, CLOSED: 3 };
  let creates = 0, joins = 0, errors = 0;
  const rooms = new Map();
  function sendRoomError() { errors++; }
  function createGameRoom() { creates++; }
  function joinGameRoom() { joins++; }
  ${messageHandler[0]}
  for (const readyState of [WebSocket.CLOSING, WebSocket.CLOSED]) {
    const socket = { readyState };
    handleMessage(socket, { toString: () => JSON.stringify({ type: "create" }) });
    handleMessage(socket, { toString: () => JSON.stringify({ type: "join", room: "ABCDEF" }) });
  }
  return { creates, joins, errors };
})()
`);
assert.equal(JSON.stringify(closedSocketMessages), JSON.stringify({ creates: 0, joins: 0, errors: 0 }));


// An active WebSocket cannot create or join another room: doing so would
// leave its original room with a live player socket that no longer owns it.
const roomSwitchAttempts = run(`
(() => {
  const WebSocket = { OPEN: 1 };
  const creatorSocket = { readyState: WebSocket.OPEN, roomId: "AAAAAA", color: 0 };
  const joinerSocket = { readyState: WebSocket.OPEN, roomId: "BBBBBB", color: 1 };
  const creatorRoom = { players: [{ ws: creatorSocket, token: "creator" }, null] };
  const joinerRoom = { players: [null, { ws: joinerSocket, token: "joiner" }] };
  const targetRoom = { players: [null, null] };
  const rooms = new Map([
    ["AAAAAA", creatorRoom],
    ["BBBBBB", joinerRoom],
    ["CCCCCC", targetRoom]
  ]);
  const sent = [];
  const sendRoomError = (ws, message) => sent.push({ type: "room_error", message });
  ${messageHandler[0]}
  handleMessage(creatorSocket, { toString: () => JSON.stringify({ type: "create" }) });
  handleMessage(joinerSocket, { toString: () => JSON.stringify({ type: "join", room: "CCCCCC" }) });
  return {
    messages: sent,
    creatorSeatKept: creatorRoom.players[0].ws === creatorSocket,
    joinerSeatKept: joinerRoom.players[1].ws === joinerSocket,
    targetRoomStayedEmpty: targetRoom.players.every(player => player === null),
    creatorRoomId: creatorSocket.roomId,
    joinerRoomId: joinerSocket.roomId
  };
})()
`);
assert.equal(roomSwitchAttempts.messages.length, 2);
for (const message of roomSwitchAttempts.messages) {
  assert.equal(message.type, "room_error");
  assert.match(message.message, /כבר משויך לחדר/);
}
assert.equal(roomSwitchAttempts.creatorSeatKept, true);
assert.equal(roomSwitchAttempts.joinerSeatKept, true);
assert.equal(roomSwitchAttempts.targetRoomStayedEmpty, true);
assert.equal(roomSwitchAttempts.creatorRoomId, "AAAAAA");
assert.equal(roomSwitchAttempts.joinerRoomId, "BBBBBB");


// The nonexistent all-in-one text download must not be exposed by the host.
const hostSource = fs.readFileSync("../server.js", "utf8");
assert.ok(!hostSource.includes('"/SHACH-ALL-IN-ONE.txt"'), "Do not expose a missing download file");

// The Windows launcher uses ordinary single separators in its dependency path.
const launcherSource = fs.readFileSync("../START-SHACH-LAN.bat", "utf8");
assert.ok(launcherSource.includes('if not exist "node_modules\\ws\\package.json" ('),
  "The launcher must check the installed WebSocket dependency");
assert.ok(!launcherSource.includes("\\\\"),
  "The Windows launcher must not use doubled path separators");
const serverStart = serverSource.indexOf("function positionKey(fen)");
const serverEnd = serverSource.indexOf("function handleDrawClaim(ws, room)", serverStart);
assert.ok(serverStart >= 0 && serverEnd > serverStart, "Could not extract online draw helpers");
run(serverSource.slice(serverStart, serverEnd));

const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const sameBoardDifferentCounters = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 17 9";
const otherFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";
const repeated = [startFen, otherFen, sameBoardDifferentCounters, startFen, startFen];
assert.equal(run("countPositionOccurrences(__history)".replace("__history", JSON.stringify(repeated))), 4);

const fiftyMoveFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 100 51";
const claimReason = run('drawClaimReason({game:{fen:()=>"' + fiftyMoveFen + '"},history:[' + JSON.stringify(fiftyMoveFen) + ']})');
assert.equal(claimReason, "כלל 50 המהלכים");

const threefoldReason = run('drawClaimReason({game:{fen:()=>"' + startFen + '"},history:' + JSON.stringify([startFen, otherFen, sameBoardDifferentCounters, startFen]) + '})');
assert.equal(threefoldReason, "חזרה משולשת");

const end75Fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 150 76";
const end75 = run('automaticEndMessage({game:{isCheckmate:()=>false,isStalemate:()=>false,fen:()=>"' + end75Fen + '",isInsufficientMaterial:()=>false},history:' + JSON.stringify([end75Fen]) + '})');
assert.equal(end75, "תיקו אוטומטי לפי כלל 75 המהלכים.");

const fivefoldHistory = [startFen, otherFen, sameBoardDifferentCounters, startFen, sameBoardDifferentCounters, startFen, sameBoardDifferentCounters, startFen, startFen];
const endFivefold = run('automaticEndMessage({game:{isCheckmate:()=>false,isStalemate:()=>false,fen:()=>"' + startFen + '",isInsufficientMaterial:()=>false},history:' + JSON.stringify(fivefoldHistory) + '})');
assert.equal(endFivefold, "תיקו אוטומטי בחזרה חמש פעמים.");

const noAutomaticThreefold = run('automaticEndMessage({game:{isCheckmate:()=>false,isStalemate:()=>false,fen:()=>"' + startFen + '",isInsufficientMaterial:()=>false},history:' + JSON.stringify([startFen, otherFen, startFen, startFen]) + '})');
assert.equal(noAutomaticThreefold, null);

const mateFen = "7k/6Q1/6K1/8/8/8/8/8 b - - 150 76";
const matePrecedence = run('automaticEndMessage({game:{isCheckmate:()=>true,isStalemate:()=>false,turn:()=>"b",fen:()=>"' + mateFen + '",isInsufficientMaterial:()=>false},history:' + JSON.stringify([mateFen]) + '})');
assert.equal(matePrecedence, "מט! הלבן ניצח.");


// The standalone LAN page must be an exact bundle of the modular sources.
const standaloneHtml = fs.readFileSync("../SHACH-ALL-IN-ONE.html", "utf8");
assert.ok(standaloneHtml.includes("grid-template-columns: repeat(3, minmax(0, 1fr));"));
// Both HTML entry points must include every element used by the analysis-bar UI.
const modularHtml = fs.readFileSync("index.html", "utf8");
for (const id of ["analysisColumn", "analysisScore", "analysisBar", "analysisBlack", "analysisWhite"]) {
  assert.ok(modularHtml.includes(`id="${id}"`), "Modular page is missing " + id);
  assert.ok(standaloneHtml.includes(`id="${id}"`), "Standalone page is missing " + id);
}
const embeddedStyle = standaloneHtml.match(/<style>\s*([\s\S]*?)\s*<\/style>/);
assert.ok(embeddedStyle, "Standalone LAN page must contain its stylesheet");
assert.equal(
  embeddedStyle[1].trim(),
  fs.readFileSync("style.css", "utf8").trim(),
  "Standalone LAN stylesheet must match style.css"
);
const embeddedScripts = Array.from(
  standaloneHtml.matchAll(/<script>\s*([\s\S]*?)\s*<\/script>/g),
  match => match[1].trim()
);
const standaloneScriptFiles = ["chess-rules.js", "ai.js", "game.js", "online.js"];
assert.equal(embeddedScripts.length, standaloneScriptFiles.length, "Standalone LAN page must contain exactly four bundled scripts");
for (let i = 0; i < standaloneScriptFiles.length; i++) {
  assert.equal(
    embeddedScripts[i],
    fs.readFileSync(standaloneScriptFiles[i], "utf8").trim(),
    "Standalone LAN script must match " + standaloneScriptFiles[i]
  );
}
assert.ok(!/<script\s+src=/i.test(standaloneHtml), "Standalone LAN page must not load external JavaScript");
assert.ok(!/<link\s+rel="stylesheet"/i.test(standaloneHtml), "Standalone LAN page must not load external CSS");
assert.ok(standaloneHtml.includes('id="claimDraw"'), "Standalone LAN page must include the draw-claim control");


const returnToSetupStart = gameSource.indexOf("function returnToSetup()");
const newGameStart = gameSource.indexOf("function newGame()", returnToSetupStart);
assert.ok(returnToSetupStart >= 0 && newGameStart > returnToSetupStart);
const returnToSetupSource = gameSource.slice(returnToSetupStart, newGameStart);
assert.ok(!returnToSetupSource.includes("clearSelection();"));
assert.ok(!returnToSetupSource.includes("clearStats();"));

const playMoveStart = gameSource.indexOf("function playMove(move)");
const afterMoveStart = gameSource.indexOf("function afterMove()", playMoveStart);
assert.ok(playMoveStart >= 0 && afterMoveStart > playMoveStart);
assert.ok(!gameSource.slice(playMoveStart, afterMoveStart).includes("updateClockDisplay();"));

const renderSource = gameSource.slice(renderStart, gameSource.indexOf("\n}\n", renderStart) + 3);
assert.ok(!renderSource.includes("ui.claimDraw.hidden = true;"));
assert.ok(renderSource.includes("ui.claimDraw.disabled = !canClaimDraw || game.thinking;"));

const onlineSource = fs.readFileSync("online.js", "utf8");
// Late events from an obsolete WebSocket must not affect the current room.
const startOnlineGameStart = onlineSource.indexOf("function startOnlineGame(action, room) {");
const startOnlineGameEnd = onlineSource.indexOf("\n}\n", startOnlineGameStart);
assert.ok(startOnlineGameStart >= 0 && startOnlineGameEnd > startOnlineGameStart);
const startOnlineGameFunction = onlineSource.slice(startOnlineGameStart, startOnlineGameEnd + 2);
const staleSocketEvents = run(`
(() => {
  let socket = null;
  const online = { active: false, ready: false, color: null };
  const game = { clock: { initialMs: 300000, incrementMs: 0 } };
  const location = { protocol: "https:", host: "shach.onrender.com" };
  const sockets = [], sent = [], received = [], statuses = [];
  class FakeWebSocket {
    static OPEN = 1;
    static CLOSING = 2;
    constructor(url) { this.url = url; this.listeners = {}; sockets.push(this); }
    addEventListener(type, listener) { this.listeners[type] = listener; }
  }
  const WebSocket = FakeWebSocket;
  const sessionStorage = { getItem: () => "saved-token" };
  function leaveOnlineGame() { socket = null; online.active = false; }
  function resetGameState() {}
  function render() {}
  function setStatus(message) { statuses.push(message); }
  function send(payload) { sent.push({ socket, payload }); }
  function onServerMessage(event) { received.push(event.data); }
  function handleOnlineDisconnect(message) { statuses.push(message); }
  ${startOnlineGameFunction}
  startOnlineGame("create", "");
  const oldSocket = sockets[0];
  startOnlineGame("join", "ABCDEF");
  const currentSocket = sockets[1];
  statuses.length = 0;
  oldSocket.listeners.open();
  oldSocket.listeners.message({ data: "stale-message" });
  oldSocket.listeners.error();
  currentSocket.listeners.open();
  currentSocket.listeners.message({ data: "current-message" });
  currentSocket.listeners.error();
  return {
    sent: sent.map(item => ({ socketIsCurrent: item.socket === currentSocket, type: item.payload.type })),
    received, statuses, currentSocketIsActive: socket === currentSocket
  };
})()
`);
assert.deepEqual(Array.from(staleSocketEvents.sent, item => [item.socketIsCurrent, item.type]), [[true, "join"]]);
assert.deepEqual(Array.from(staleSocketEvents.received), ["current-message"]);
assert.deepEqual(Array.from(staleSocketEvents.statuses), ["שגיאה בחיבור לשרת. בדוק את החיבור לאינטרנט ונסה שוב."]);
assert.equal(staleSocketEvents.currentSocketIsActive, true);

// Leaving a live room clears its token; leaving after a disconnect preserves it.
const leaveOnlineGameFunction = onlineSource.match(/function leaveOnlineGame\(\) \{[\s\S]*?\n\}/);
assert.ok(leaveOnlineGameFunction, "Missing leaveOnlineGame function");
const leaveRoomTokenResults = run(`
(() => {
  function makeCase(readyState) {
    const sent = [], removed = [], closeCalls = [], addressUpdates = [];
    const oldSocket = {
      readyState,
      send(raw) { sent.push(JSON.parse(raw)); },
      close(code, reason) { closeCalls.push([code, reason]); this.readyState = 2; }
    };
    let socket = oldSocket;
    const online = { active: true, ready: true, color: "w" };
    const onlineUi = {
      roomCode: { value: " abc123 " },
      info: { hidden: false },
      inviteLink: { value: "invite" }
    };
    const WebSocket = { OPEN: 1, CLOSING: 2 };
    const sessionStorage = { removeItem(key) { removed.push(key); } };
    const location = { href: "https://shach.onrender.com/?room=ABC123" };
    class URL {
      constructor(href) {
        this.href = href;
        this.pathname = "/";
        this.search = "";
        this.hash = "";
        this.searchParams = { delete() {} };
      }
    }
    function setAddress(address) { addressUpdates.push(address); }
    ${leaveOnlineGameFunction[0]}
    leaveOnlineGame();
    return {
      sent, removed, closeCalls, socket, active: online.active,
      roomCode: onlineUi.roomCode.value, inviteLink: onlineUi.inviteLink.value,
      infoHidden: onlineUi.info.hidden, addressUpdates: addressUpdates.length
    };
  }
  return { open: makeCase(1), closed: makeCase(3) };
})()
`);
assert.deepEqual(Array.from(leaveRoomTokenResults.open.sent).map(message => message.type), ["leave"]);
assert.deepEqual(Array.from(leaveRoomTokenResults.open.removed), ["chess-room-token:ABC123"]);
assert.deepEqual(Array.from(leaveRoomTokenResults.closed.sent), []);
assert.deepEqual(Array.from(leaveRoomTokenResults.closed.removed), [],
  "Do not discard the only reconnect token when the socket is already closed");
assert.equal(leaveRoomTokenResults.closed.active, false);
assert.equal(leaveRoomTokenResults.closed.roomCode, "ABC123",
  "Keep the room code so a disconnected player can reconnect and release the seat");
assert.equal(leaveRoomTokenResults.closed.inviteLink, "invite");
assert.equal(leaveRoomTokenResults.closed.infoHidden, false);
assert.equal(leaveRoomTokenResults.closed.addressUpdates, 0,
  "Keep the room query parameter when the server was not notified");
assert.equal(leaveRoomTokenResults.open.roomCode, "");
assert.equal(leaveRoomTokenResults.open.inviteLink, "");
assert.equal(leaveRoomTokenResults.open.infoHidden, true);
assert.equal(leaveRoomTokenResults.open.addressUpdates, 1);


// Closing/error events after game_over must not overwrite the confirmed result.
const finalResultSocketEvents = run(`
(() => {
  let socket = null;
  const online = { active: false, ready: false, color: null };
  const game = { clock: { initialMs: 300000, incrementMs: 0 }, finished: true };
  const location = { protocol: "https:", host: "shach.onrender.com" };
  const sockets = [], statuses = [];
  class FakeWebSocket {
    static OPEN = 1;
    static CLOSING = 2;
    constructor(url) { this.url = url; this.listeners = {}; sockets.push(this); }
    addEventListener(type, listener) { this.listeners[type] = listener; }
  }
  const WebSocket = FakeWebSocket;
  const sessionStorage = { getItem: () => null };
  function leaveOnlineGame() { socket = null; online.active = false; }
  function resetGameState() {}
  function render() {}
  function setStatus(message) { statuses.push(message); }
  function send() {}
  function onServerMessage() {}
  function handleOnlineDisconnect(message) { statuses.push(message); }
  ${startOnlineGameFunction}
  startOnlineGame("create", "");
  statuses.length = 0;
  sockets[0].listeners.error();
  sockets[0].listeners.close();
  return statuses;
})()
`);
assert.deepEqual(Array.from(finalResultSocketEvents), [],
  "Socket error/close events must not replace the final game result");

const gameOverBranch = onlineSource.match(/case "game_over":[\s\S]*?break;/);
assert.ok(gameOverBranch?.[0].includes("endGameAndRender(message.message);"));
assert.ok(!gameOverBranch[0].includes("render();"));
const roomStatusStart = onlineSource.indexOf('    case "room_status":');
const opponentCaseStart = onlineSource.indexOf('    case "opponent_move":', roomStatusStart);
assert.ok(roomStatusStart >= 0 && opponentCaseStart > roomStatusStart);
assert.ok(!onlineSource.slice(roomStatusStart, opponentCaseStart).includes("setStatus("));

const opponentMoveStart = onlineSource.indexOf("function onOpponentMove(message)");
const onServerMessageStart = onlineSource.indexOf("function onServerMessage(event)", opponentMoveStart);
assert.ok(opponentMoveStart >= 0 && onServerMessageStart > opponentMoveStart);
const opponentMoveSource = onlineSource.slice(opponentMoveStart, onServerMessageStart);
assert.equal((opponentMoveSource.match(/setOnlineClock\(message\.clock\)/g) || []).length, 0);
const resyncConditionIndex = opponentMoveSource.indexOf("if (!move || !matchesServerPosition(move.nextPosition, message.fen))");
const resyncActionIndex = opponentMoveSource.indexOf("applyServerState(message)");
assert.ok(resyncConditionIndex >= 0 && resyncActionIndex > resyncConditionIndex);

const mediumStart = styleSource.indexOf("@media (max-width: 1200px)");
const phoneStart = styleSource.indexOf("@media (max-width: 800px)", mediumStart);
assert.ok(mediumStart >= 0 && phoneStart > mediumStart);
const mediumStyles = styleSource.slice(mediumStart, phoneStart);
assert.ok(!mediumStyles.includes("grid-template-columns:"));
assert.ok(!mediumStyles.includes("grid-template-areas:"));

// A lone-king ending uses full evaluation for move ordering; ordinary middlegames keep the cheap incremental path.
const loneKingOrderingMode = run(`
(() => {
  const cases = [
    { name: "opening", fen: START_FEN },
    { name: "passed-pawn", fen: "7k/P7/8/8/8/8/8/4K3 w - - 0 1" },
    { name: "rook-vs-king-white", fen: "2k5/8/8/8/8/8/8/R3K3 w - - 0 1" },
    { name: "queen-vs-king-black", fen: "4k3/8/8/8/8/8/8/3QK3 b - - 0 1" },
    { name: "rook-vs-bishop", fen: "1b2k3/8/8/8/8/8/8/R3K3 w - - 0 1" }
  ];
  return cases.map(({ name, fen }) => ({
    name,
    enabled: hasLoneKingEndgameMaterial(parseFEN(fen))
  }));
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(loneKingOrderingMode)), [
  { name: "opening", enabled: false },
  { name: "passed-pawn", enabled: false },
  { name: "rook-vs-king-white", enabled: true },
  { name: "queen-vs-king-black", enabled: true },
  { name: "rook-vs-bishop", enabled: false }
]);

// Full child-position scores are from the opponent's perspective, so the best move is sorted first by ascending score.
const fullEndgameOrdering = run(`
(() => {
  const fens = [
    "2k5/8/8/8/8/8/8/R3K3 w - - 0 1",
    "2k5/8/8/8/8/8/8/R3K3 b - - 0 1"
  ];
  return fens.map(fen => {
    const position = parseFEN(fen);
    const moves = generateLegalMoves(position);
    const ordered = orderMoves(position, moves, true);
    const scores = ordered.map(move => evaluate(move.nextPosition));
    return {
      moveCount: moves.length,
      sortedAscending: scores.every((score, index) =>
        index === 0 || scores[index - 1] <= score
      )
    };
  });
})()
`);
assert.ok(fullEndgameOrdering.every(result => result.moveCount > 1 && result.sortedAscending),
  "Full evaluation ordering must be ascending for both sides in lone-king endings");

// Default ordering remains the fast incremental score outside the special endgame mode.
const defaultOrderingParity = run(`
(() => {
  const position = parseFEN(START_FEN);
  const moves = generateLegalMoves(position);
  const ordered = orderMoves(position, moves);
  const scores = ordered.map(move => moveOrderScore(position, move));
  return scores.every((score, index) => index === 0 || scores[index - 1] >= score);
})()
`);
assert.equal(defaultOrderingParity, true);
assert.ok(aiSource.includes("search.useFullMoveOrdering = hasLoneKingEndgameMaterial(position);"));
assert.ok(aiSource.includes("orderMoves(position, moves, search.useFullMoveOrdering)"));
assert.ok(aiSource.includes("orderMoves(position, rootMoves, search.useFullMoveOrdering)"));



// Captured material is based only on pieces actually captured by each side.
const capturedPieceHelper = gameSource.match(/function capturedPieceForMove\(position, move\) \{[\s\S]*?\n\}/);
assert.ok(capturedPieceHelper, "Missing captured-piece lookup helper");
const capturedPieceResults = run(`
(() => {
  ${capturedPieceHelper[0]}
  const normal = parseFEN("4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1");
  const whiteEnPassant = parseFEN("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2");
  const blackEnPassant = parseFEN("4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 2");
  return [
    capturedPieceForMove(normal, { fromRow: 4, fromCol: 4, toRow: 3, toCol: 3 }),
    capturedPieceForMove(normal, { fromRow: 4, fromCol: 4, toRow: 3, toCol: 4 }),
    capturedPieceForMove(whiteEnPassant, { fromRow: 3, fromCol: 4, toRow: 2, toCol: 3 }),
    capturedPieceForMove(blackEnPassant, { fromRow: 4, fromCol: 4, toRow: 5, toCol: 3 })
  ];
})()
`);
assert.deepEqual(Array.from(capturedPieceResults), ["p", null, "p", "P"]);

// The material number is the player's captured material minus the computer's.
const capturedMaterialFunction = gameSource.match(/function renderCapturedMaterial\(\) \{[\s\S]*?\n\}/);
assert.ok(capturedMaterialFunction, "Missing captured-material comparison");
const capturedMaterialResults = run(`
(() => {
  const CAPTURED_PIECE_VALUES = { P: 1, N: 3, B: 3, R: 5, Q: 9 };
  const game = {
    playerColor: "w",
    capturedPieces: { w: ["q", "p"], b: ["R"] }
  };
  const ui = {
    materialDifference: { textContent: "" },
    playerCapturedPieces: { replaceChildren() {}, appendChild() {}, textContent: "" },
    computerCapturedPieces: { replaceChildren() {}, appendChild() {}, textContent: "" }
  };
  const document = { createElement: () => ({}) };
  const PIECE_SYMBOLS = {}, PIECE_NAMES = {};
  function typeOf(piece) { return piece.toUpperCase(); }
  function colorOf(piece) { return piece === piece.toUpperCase() ? "w" : "b"; }
  function renderCapturedPieces() {}
  ${capturedMaterialFunction[0]}
  renderCapturedMaterial();
  const whitePerspective = ui.materialDifference.textContent;
  game.playerColor = "b";
  game.capturedPieces = { w: ["Q", "R"], b: ["P"] };
  renderCapturedMaterial();
  const blackPerspective = ui.materialDifference.textContent;
  return [whitePerspective, blackPerspective];
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(capturedMaterialResults)), [
  "+5",
  "-13"
]);
assert.ok(!gameSource.includes("ui.materialAdvantage"),
  "The captured-material display should use only the signed difference");

// The two capture lists and the score are visibly arranged in three columns:
// player captures, difference in the middle, and computer captures.
for (const html of [
  fs.readFileSync("index.html", "utf8"),
  fs.readFileSync("../SHACH-ALL-IN-ONE.html", "utf8")
]) {
  assert.ok(html.includes('class="capture-comparison"'));
  assert.ok(html.includes('id="playerCapturedPieces"'));
  assert.ok(html.includes('id="materialDifference"'));
  assert.ok(html.includes('id="computerCapturedPieces"'));
}
assert.ok(styleSource.includes("grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);"));
assert.ok(styleSource.includes(".capture-comparison"));
assert.ok(standaloneHtml.includes("grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);"));
assert.ok(styleSource.includes(".captured-piece.black-piece {"));
assert.ok(styleSource.includes("-webkit-text-stroke: 0.85px #eef2f7;"));
assert.ok(!styleSource.includes("background: #d5deea;"),
  "Black captured pieces should not sit on a pale rectangular tile");
assert.ok(standaloneHtml.includes("-webkit-text-stroke: 0.85px #eef2f7;"));
assert.ok(!standaloneHtml.includes("background: #d5deea;"));


// Undo removes each reverted capture from the side that made it; new games clear both lists.
const undoCaptureBlock = gameSource.match(/const capturesToUndo = game\.captureHistory\.splice\(-count, count\);[\s\S]*?\n  \}/);
assert.ok(undoCaptureBlock, "Undo must restore captured material");
assert.ok(undoCaptureBlock[0].includes("game.capturedPieces[capture.color].pop()"));
const resetCaptureBlock = gameSource.match(/function resetGamePosition\(started\) \{[\s\S]*?\n\}/);
assert.ok(resetCaptureBlock && resetCaptureBlock[0].includes("game.capturedPieces = { w: [], b: [] };"));
assert.ok(resetCaptureBlock[0].includes("game.captureHistory = [];"));

// Promotion must expose all four legal choices for the clicked destination.
const promotionMovesHelper = gameSource.match(/function promotionMovesToSquare\(moves, row, col\) \{[\s\S]*?\n\}/);
assert.ok(promotionMovesHelper, "Missing promotion-choice helper");
const promotionChoices = run(`
(() => {
  ${promotionMovesHelper[0]}
  const moves = ["Q", "R", "B", "N"].map(promotion => ({
    toRow: 0, toCol: 4, promotion
  }));
  moves.push({ toRow: 0, toCol: 3, promotion: "Q" });
  moves.push({ toRow: 1, toCol: 4, promotion: null });
  return promotionMovesToSquare(moves, 0, 4).map(move => move.promotion);
})()
`);
assert.deepEqual(Array.from(promotionChoices), ["Q", "R", "B", "N"]);
const boardClickHandler = gameSource.match(/function onBoardClick\(event\) \{[\s\S]*?\n\}/);
assert.ok(boardClickHandler && boardClickHandler[0].includes("openPromotionDialog(promotionMoves)"));
assert.ok(!boardClickHandler[0].includes('move.promotion === "Q"'),
  "A promotion move must not be selected as queen automatically");

const choosePromotionFunction = gameSource.match(/function choosePromotion\(type\) \{[\s\S]*?\n\}/);
assert.ok(choosePromotionFunction, "Missing promotion selection handler");
const promotionSelectionResult = run(`
(() => {
  const selectedMoves = [];
  const sentMoves = [];
  let afterMoveCalls = 0;
  let closeCalls = 0;
  let pendingPromotionMoves = [
    { promotion: "Q", uci: "a7a8q" },
    { promotion: "N", uci: "a7a8n" }
  ];
  const ui = { promotionDialog: { close() { closeCalls++; } } };
  const online = { active: true };
  function canPlayerMove() { return true; }
  function playMove(move) { selectedMoves.push(move); return true; }
  function moveToUci(move) { return move.uci; }
  function sendOnlineMove(uci) { sentMoves.push(uci); }
  function afterMove() { afterMoveCalls++; }
  ${choosePromotionFunction[0]}
  choosePromotion("N");
  return {
    selectedPromotion: selectedMoves[0]?.promotion,
    sentMove: sentMoves[0],
    afterMoveCalls,
    closeCalls,
    cleared: pendingPromotionMoves.length === 0
  };
})()
`);
assert.deepEqual(JSON.parse(JSON.stringify(promotionSelectionResult)), {
  selectedPromotion: "N",
  sentMove: "a7a8n",
  afterMoveCalls: 1,
  closeCalls: 1,
  cleared: true
});
for (const html of [
  fs.readFileSync("index.html", "utf8"),
  fs.readFileSync("../SHACH-ALL-IN-ONE.html", "utf8")
]) {
  assert.ok(html.includes('id="promotionDialog"'));
  assert.ok(html.includes('id="cancelPromotion"'));
  assert.equal((html.match(/data-promotion="[QRBN]"/g) || []).length, 4);
}
assert.ok(gameSource.includes("button.addEventListener(\"click\", () => choosePromotion(button.dataset.promotion))"));
assert.ok(styleSource.includes(".promotion-dialog::backdrop"));
assert.ok(styleSource.includes("grid-template-columns: repeat(4, minmax(0, 1fr));"));
assert.ok(standaloneHtml.includes(".promotion-dialog::backdrop"));
assert.ok(standaloneHtml.includes('data-promotion="N"'));



// The source ZIP must contain the complete split SHACH project and only SHACH workflows.
const sourcePackageWorkflow = fs.readFileSync("../.github/workflows/publish-shach-html-release.yml", "utf8");
assert.ok(sourcePackageWorkflow.includes('"SHACH-SOURCE-FILES.zip"'));
assert.ok(sourcePackageWorkflow.includes('zip -qr "../SHACH-SOURCE-FILES.zip" .'));
for (const requiredSourcePath of [
  '"chess-modular"',
  '"online-server"',
  '"server.js"',
  '"package.json"',
  '"render.yaml"',
  '"START-SHACH-LAN.bat"',
  '"SHACH-LAN-README.txt"',
  '"SHACH-ALL-IN-ONE.html"',
  '".github/workflows/shach-audit-fixes-checks.yml"'
]) {
  assert.ok(sourcePackageWorkflow.includes(requiredSourcePath),
    "The source ZIP must include " + requiredSourcePath);
}
assert.ok(sourcePackageWorkflow.includes('unzip -t "SHACH-SOURCE-FILES.zip"'),
  "The source ZIP must be integrity-checked before publishing");
assert.ok(sourcePackageWorkflow.includes('"SHACH-SOURCE-FILES.zip" \\'),
  "The source ZIP must be uploaded to the existing release");

console.log("SHACH audit checks passed: perft, en-passant, captures, promotion choices, material comparison, search draws, online rules, and standalone parity.");

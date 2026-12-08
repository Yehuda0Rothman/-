"use strict";

const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { WebSocketServer, WebSocket } = require("ws");
const { Chess } = require("chess.js");

const ROOM_CODE_PATTERN = /^[A-F0-9]{6}$/;
const ALLOWED_ROOM_TIMES = [0, 60000, 180000, 300000, 600000, 900000, 1800000];
const ALLOWED_ROOM_INCREMENTS = [0, 1000, 2000, 3000, 5000, 10000];
const ALLOWED_ORIGINS = new Set([
  "https://shach.onrender.com"
]);

function isPrivateIpv4(hostname) {
  const parts = hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  return parts[0] === 10 ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    parts[0] === 127;
}

// מאפשר חיבור רק מהאתר הרשמי או מכתובות מקומיות ברשת הביתית.
function isAllowedOrigin(origin) {
  if (!origin || ALLOWED_ORIGINS.has(origin)) return true;

  try {
    const address = new URL(origin);
    if (address.protocol !== "http:") return false;
    const hostname = address.hostname.replace("[", "").replace("]", "");
    return hostname === "localhost" || hostname === "::1" || isPrivateIpv4(hostname);
  } catch {
    return false;
  }
}

const rooms = new Map();

function send(ws, message) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function createRoomCode() {
  let code;
  do {
    code = crypto.randomBytes(3).toString("hex").toUpperCase();
  } while (rooms.has(code));
  return code;
}

function createToken() {
  return crypto.randomBytes(24).toString("hex");
}

function connectedPlayers(room) {
  return room.players.filter(player =>
    player?.ws?.readyState === WebSocket.OPEN
  ).length;
}

// ממיר את צבע התור למיקום שלו במערך השחקנים.
function playerIndex(color) {
  return color === "w" ? 0 : 1;
}

// מחזירה את הזמן שנותר לצד מסוים, לפי חותמת הזמן המשותפת של השעון.
function roomClockRemaining(room, side, now = performance.now()) {
  return room.clock.remainingMs[side] - (now - room.clock.startedAt);
}

function clockSnapshot(room) {
  const remaining = room.clock.remainingMs.slice();
  const activeColor = room.game.turn();
  const activeSide = playerIndex(activeColor);
  const running = room.clock.startedAt !== null;

  if (running) {
    remaining[activeSide] = Math.max(0, roomClockRemaining(room, activeSide));
  }

  return {
    initialMs: room.clock.initialMs,
    incrementMs: room.clock.incrementMs,
    remaining,
    activeColor,
    running,
  };
}

function roomSnapshot(room, finished = room.finished) {
  return {
    // Room history starts with the initial FEN and is updated after every move.
    fen: room.history[room.history.length - 1],
    history: room.history,
    moves: room.moves,
    finished,
    endMessage: finished ? (room.endMessage || null) : null,
    clock: clockSnapshot(room)
  };
}

function sendRoomState(ws, room, color, token, type) {
  send(ws, {
    type,
    room: room.id,
    color,
    token,
    ...roomSnapshot(room)
  });
}

function sendRoomError(ws, message, room = null) {
  send(ws, {
    type: "room_error",
    message,
    ...(room ? roomSnapshot(room) : {})
  });
}

 // FEN from chess.js includes an en-passant target only when a legal
 // capture exists, so its first four fields are suitable for repetition.
function positionKey(fen) {
  return fen.split(" ", 4).join(" ");
}

function countPositionOccurrences(history) {
  const currentKey = positionKey(history[history.length - 1]);
  let count = 0;
  for (const fen of history) {
    if (positionKey(fen) === currentKey) count++;
  }
  return count;
}

function roomHalfmoveClock(room) {
  return Number(room.history[room.history.length - 1].split(" ")[4]);
}

function drawClaimReason(room) {
  const halfmoveClock = roomHalfmoveClock(room);
  if (halfmoveClock >= 100) return "כלל 50 המהלכים";
  if (countPositionOccurrences(room.history) >= 3) return "חזרה משולשת";
  return null;
}

function automaticEndMessage(room) {
  if (room.game.isCheckmate()) {
    return room.game.turn() === "w" ? "מט! השחור ניצח." : "מט! הלבן ניצח.";
  }
  if (room.game.isStalemate()) return "תיקו — פט.";

  const halfmoveClock = roomHalfmoveClock(room);
  if (halfmoveClock >= 150) return "תיקו אוטומטי לפי כלל 75 המהלכים.";
  if (countPositionOccurrences(room.history) >= 5) return "תיקו אוטומטי בחזרה חמש פעמים.";
  if (room.game.isInsufficientMaterial()) return "תיקו — אין מספיק חומר למט.";
  return null;
}

function handleDrawClaim(ws, room) {
  if (room.finished) return;
  if (expireIfClockExpired(room)) return;

  const sideToMove = playerIndex(room.game.turn());
  if (ws.color !== sideToMove) {
    sendRoomError(ws, "אפשר לדרוש תיקו רק בתור שלך.", room);
    return;
  }

  const reason = drawClaimReason(room);
  if (!reason) {
    sendRoomError(ws, "כרגע אין אפשרות לדרוש תיקו.", room);
    return;
  }

  finishGame(room, "תיקו נדרש לפי " + reason + ".");
}

function finishGame(room, message) {
  if (room.finished) return;

  room.endMessage = message;
  pauseRoomClock(room);
  room.finished = true;

  const snapshot = roomSnapshot(room);

  for (const player of room.players) {
    send(player?.ws, { type: "game_over", message, ...snapshot });
  }
}

// בדיקה הכרחית: אם למנצח נשאר רק מלך, אין לו שום אפשרות לתת מט.
function hasNonKingPiece(game, color) {
  return game.board().some(row => row.some(piece =>
    piece && piece.color === color && piece.type !== "k"
  ));
}

function expireClock(room, side) {
  room.clock.remainingMs[side] = 0;

  const loser = side === 0 ? "הלבן" : "השחור";
  const winner = side === 0 ? "השחור" : "הלבן";
  const winnerColor = side === 0 ? "b" : "w";
  const cannotMate = room.game.isInsufficientMaterial() ||
    !hasNonKingPiece(room.game, winnerColor);
  const message = cannotMate
    ? "הזמן של " + loser + " אזל — תיקו בגלל חומר לא מספיק למט."
    : "הזמן של " + loser + " אזל — " + winner + " ניצח.";

  finishGame(room, message);
}

// אירוע שמגיע לפני בדיקת השעון המחזורית חייב לבדוק בעצמו אם הזמן כבר אזל.
function expireIfClockExpired(room) {
  if (room.finished || room.clock.initialMs <= 0 || room.clock.startedAt === null) return false;

  const side = playerIndex(room.game.turn());
  if (roomClockRemaining(room, side) > 0) return false;

  expireClock(room, side);
  return true;
}

function sendRoomStatus(room) {
  const count = connectedPlayers(room);

  if (
    count === 2 &&
    room.clock.initialMs > 0 &&
    room.clock.startedAt === null &&
    !room.finished
  ) {
    room.clock.startedAt = performance.now();
  }

  const clock = clockSnapshot(room);
  for (let color = 0; color < 2; color++) {
    const player = room.players[color];
    const opponent = room.players[1 - color];
    send(player?.ws, {
      type: "room_status",
      // ready means the opponent's seat is reserved, not necessarily connected.
      ready: Boolean(opponent),
      opponentConnected: opponent?.ws?.readyState === WebSocket.OPEN,
      clock
    });
  }
  return count;
}

function pauseRoomClock(room) {
  if (room.clock.startedAt !== null) {
    room.clock.remainingMs = clockSnapshot(room).remaining;
  }
  room.clock.startedAt = null;
}

function notifyRoomPlayerLeft(room, color, seatFreed = false) {
  // יציאה יזומה מפנה כיסא ועוצרת את השעון עד שחקן חלופי.
  // בניתוק לא צפוי השעון ממשיך לרוץ — השחקן אחראי לזמנו.
  if (seatFreed) pauseRoomClock(room);
  const opponent = room.players[1 - color];
  const count = sendRoomStatus(room);
  // A finished result is final; do not replace it with a disconnect notice.
  if (!room.finished) send(opponent?.ws, { type: "peer_disconnected", seatFreed });

  // כשאף שחקן לא מחובר, החדר נמחק מיד וקודו פנוי לשימוש חוזר.
  if (count === 0) rooms.delete(room.id);
}

function leaveRoom(ws, room) {
  // יציאה יזומה אינה יכולה לבטל נפילת זמן שכבר התרחשה.
  expireIfClockExpired(room);
  const color = ws.color;
  room.players[color] = null;
  ws.roomId = null;
  ws.color = null;
  notifyRoomPlayerLeft(room, color, true);
}

function attachPlayer(room, color, ws, token) {
  const previous = room.players[color]?.ws;

  if (previous?.readyState === WebSocket.OPEN && previous !== ws) {
    previous.close(4001, "Reconnected in another tab");
  }

  room.players[color] = { token, ws };
  ws.roomId = room.id;
  ws.color = color;
}

function createGameRoom(ws, message) {
  const id = createRoomCode();
  const game = new Chess();
  const requestedTime = Number(message.initialMs);
  const requestedIncrement = Number(message.incrementMs);
  const initialMs = ALLOWED_ROOM_TIMES.includes(requestedTime) ? requestedTime : 600000;
  const incrementMs =
    initialMs && ALLOWED_ROOM_INCREMENTS.includes(requestedIncrement)
      ? requestedIncrement
      : 0;

  const room = {
    id,
    game,
    players: [null, null],
    moves: [],
    history: [game.fen()],
    finished: false,
    endMessage: null,
    clock: {
      initialMs,
      incrementMs,
      remainingMs: [initialMs, initialMs],
      startedAt: null
    }
  };

  const token = createToken();

  attachPlayer(room, 0, ws, token);
  rooms.set(id, room);

  sendRoomState(ws, room, 0, token, "room_created");
}

function joinGameRoom(ws, message) {
  const id = String(message.room || "").toUpperCase();

  if (!ROOM_CODE_PATTERN.test(id)) {
    sendRoomError(ws, "קוד החדר אינו תקין.");
    return;
  }

  const room = rooms.get(id);
  if (!room) {
    sendRoomError(ws, "החדר לא נמצא. בקש מהמארח ליצור חדר חדש.");
    return;
  }

  let token = String(message.token || "");
  const hasToken = Boolean(token);
  const color = hasToken
    ? room.players.findIndex(player => player?.token === token)
    : room.players.indexOf(null);

  if (color < 0) {
    sendRoomError(ws, hasToken
      ? "מפתח החיבור אינו תואם לחדר. פתח את קישור ההזמנה המקורי."
      : "החדר מלא. אפשר להצטרף רק שני שחקנים.");
    return;
  }
  // A finished room accepts only a returning player with their original token.
  if (room.finished && !hasToken) {
    sendRoomError(ws, "המשחק בחדר הזה כבר הסתיים. צור חדר חדש כדי להתחיל משחק נוסף.");
    return;
  }
  if (!hasToken) token = createToken();

  attachPlayer(room, color, ws, token);
  sendRoomState(ws, room, color, token, "room_joined");
  sendRoomStatus(room);
}

function handleMove(ws, room, message) {
  // A reserved opponent seat remains part of the game while its player reconnects.
  if (room.finished || !room.players[1 - ws.color]) {
    sendRoomError(ws, "המשחק אינו מוכן לקבל מהלכים.", room);
    return;
  }

  // Resolve a fallen clock before validating whose move or UCI was submitted.
  if (expireIfClockExpired(room)) return;

  const side = playerIndex(room.game.turn());
  if (ws.color !== side) {
    sendRoomError(ws, "זה לא התור שלך.", room);
    return;
  }

  const uci = String(message.uci || "");
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
    sendRoomError(ws, "קידוד המהלך אינו תקין.", room);
    return;
  }

  const hasClock = room.clock.initialMs > 0;
  let timeAfterMove;

  if (hasClock) {
    const now = performance.now();
    timeAfterMove = roomClockRemaining(room, side, now);

    if (timeAfterMove <= 0) {
      expireClock(room, side);
      return;
    }
  }

  let result;
  try {
    result = room.game.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci.length === 5 ? { promotion: uci[4] } : {})
    });
  } catch {}

  if (!result) {
    sendRoomError(ws, "המהלך אינו חוקי לפי חוקי השחמט.", room);
    return;
  }

  if (hasClock) {
    room.clock.remainingMs[side] = timeAfterMove + room.clock.incrementMs;
  }

  room.moves.push(uci);
  room.history.push(room.game.fen());

  // Mate and stalemate are checked before automatic draw conditions.
  const endMessage = automaticEndMessage(room);
  if (endMessage) room.endMessage = endMessage;

  if (hasClock) room.clock.startedAt = endMessage ? null : performance.now();

  const state = roomSnapshot(room, Boolean(endMessage));

  send(ws, { type: "move_accepted", ...state });

  // The opponent may be disconnected; the updated room state is sent on reconnect.
  const opponent = room.players[1 - ws.color];
  send(opponent.ws, { type: "opponent_move", uci, ...state });

  if (endMessage) finishGame(room, endMessage);
}

function handleMessage(ws, raw) {
  // מתעלמים מהודעות שכבר היו בדרך לאחר שהחיבור נסגר או הוחלף.
  if (ws.readyState !== WebSocket.OPEN) return;

  let message;
  try {
    message = JSON.parse(raw.toString());
  } catch {
    message = null;
  }

  if (!message || typeof message !== "object") {
    sendRoomError(ws, "התקבלה הודעה לא תקינה.");
    return;
  }

  // One WebSocket may belong to only one room at a time. A new room
  // requires a new connection, so an active seat is never orphaned.
  if (message.type === "create" || message.type === "join") {
    const currentRoom = rooms.get(ws.roomId);
    if (currentRoom?.players?.[ws.color]?.ws === ws) {
      sendRoomError(ws, "החיבור כבר משויך לחדר. צא ממנו לפני מעבר לחדר אחר.");
      return;
    }
  }

  if (message.type === "create") {
    createGameRoom(ws, message);
    return;
  }

  if (message.type === "join") {
    joinGameRoom(ws, message);
    return;
  }

  const room = rooms.get(ws.roomId);
  if (room?.players?.[ws.color]?.ws !== ws) {
    sendRoomError(ws, "החיבור לחדר אינו פעיל. פתח את קישור החדר מחדש.");
    return;
  }
  if (message.type === "leave") {
    leaveRoom(ws, room);
  } else if (message.type === "move") {
    handleMove(ws, room, message);
  } else if (message.type === "claim_draw") {
    handleDrawClaim(ws, room);
  } else if (message.type === "resign") {
    if (expireIfClockExpired(room)) return;

    const resigningColor = ws.color === 0 ? "w" : "b";
    const winnerColor = resigningColor === "w" ? "b" : "w";
    const loser = resigningColor === "w" ? "הלבן" : "השחור";
    const winner = winnerColor === "w" ? "הלבן" : "השחור";
    const cannotMate = room.game.isInsufficientMaterial() ||
      !hasNonKingPiece(room.game, winnerColor);
    finishGame(room, cannotMate
      ? loser + " נכנע — תיקו בגלל חומר לא מספיק למט."
      : loser + " נכנע — " + winner + " ניצח.");
  }
}


function attachOnline(server) {
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: 2048,
    verifyClient: ({ origin }, callback) => {
      callback(isAllowedOrigin(origin), false, 403, "Origin not allowed");
    }
  });

  wss.on("connection", ws => {
    ws.on("message", raw => handleMessage(ws, raw));

    ws.on("close", () => {
      const room = rooms.get(ws.roomId);
      if (!room) return;

      const color = ws.color;
      const player = room.players[color];
      if (player?.ws === ws) {
        // ניתוק רגיל: משאירים את האסימון כדי לאפשר חיבור מחדש.
        player.ws = null;
        notifyRoomPlayerLeft(room, color);
      }

      ws.roomId = null;
      ws.color = null;
    });

    ws.on("error", () => {});
  });

  // ניקוי גיבוי: גם אם אירוע close התפספס, חדר ללא חיבורים מתפנה.
  const cleanup = setInterval(() => {
    for (const [id, room] of rooms) {
      if (connectedPlayers(room) === 0) rooms.delete(id);
    }
  }, 15 * 1000);

  // השעון נבדק גם ללא מהלך נוסף, כדי להכריע נפילת זמן.
  const clockMonitor = setInterval(() => {
    const now = performance.now();

    for (const room of rooms.values()) {
      if (room.clock.startedAt === null) continue;

      const side = playerIndex(room.game.turn());
      if (roomClockRemaining(room, side, now) <= 0) {
        expireClock(room, side);
      }
    }
  }, 250);

  return () => {
    clearInterval(cleanup);
    clearInterval(clockMonitor);
    for (const ws of wss.clients) ws.close(1001, "Server restarting");
    wss.close();
  };
}

module.exports = { attachOnline };

"use strict";

const crypto = require("node:crypto");
const { WebSocketServer, WebSocket } = require("ws");
const { Chess } = require("chess.js");

const ROOM_CODE_PATTERN = /^[A-F0-9]{6}$/;
const ALLOWED_ORIGINS = new Set([
  "https://shach.onrender.com",
  "null",
  "http://localhost:8000",
  "http://127.0.0.1:8000"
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
  } catch (_) {
    return false;
  }
}

const rooms = new Map();

function send(ws, message) {
  if (ws && ws.readyState === WebSocket.OPEN) {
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
    player && player.ws && player.ws.readyState === WebSocket.OPEN
  ).length;
}

function clockSnapshot(room) {
  const remaining = room.clock.remainingMs.slice();
  const activeSide = room.game.turn() === "w" ? 0 : 1;

  if (room.clock.startedAt !== null && !room.finished) {
    remaining[activeSide] = Math.max(
      0,
      remaining[activeSide] - (Date.now() - room.clock.startedAt)
    );
  }

  return {
    initialMs: room.clock.initialMs,
    incrementMs: room.clock.incrementMs,
    remaining,
    activeColor: room.game.turn(),
    running: room.clock.startedAt !== null && !room.finished,
    serverNow: Date.now()
  };
}

function sendRoomState(ws, room, color, token, type) {
  send(ws, {
    type,
    room: room.id,
    color,
    token,
    fen: room.game.fen(),
    history: room.history.slice(),
    moves: room.moves.slice(),
    finished: room.finished,
    clock: clockSnapshot(room)
  });
}

function sendRoomError(ws, room, message) {
  send(ws, {
    type: "room_error",
    message,
    fen: room.game.fen(),
    history: room.history.slice(),
    moves: room.moves.slice(),
    finished: room.finished,
    clock: clockSnapshot(room)
  });
}

 // FEN from chess.js includes an en-passant target only when a legal
 // capture exists, so its first four fields are suitable for repetition.
function positionKey(fen) {
  return fen.split(" ").slice(0, 4).join(" ");
}

function countPositionOccurrences(history) {
  if (!history.length) return 0;
  const currentKey = positionKey(history[history.length - 1]);
  let count = 0;
  for (const fen of history) {
    if (positionKey(fen) === currentKey) count++;
  }
  return count;
}

function drawClaimReason(room) {
  const halfmoveClock = Number(room.game.fen().split(" ")[4]) || 0;
  if (halfmoveClock >= 100) return "כלל 50 המהלכים";
  if (countPositionOccurrences(room.history) >= 3) return "חזרה משולשת";
  return null;
}

function handleDrawClaim(ws, room) {
  if (room.finished) return;

  const sideToMove = room.game.turn() === "w" ? 0 : 1;
  if (ws.color !== sideToMove) {
    sendRoomError(ws, room, "אפשר לדרוש תיקו רק בתור שלך.");
    return;
  }

  const reason = drawClaimReason(room);
  if (!reason) {
    sendRoomError(ws, room, "כרגע אין אפשרות לדרוש תיקו.");
    return;
  }

  finishGame(room, "תיקו נדרש לפי " + reason + ".");
}

function finishGame(room, message) {
  if (room.finished) return;

  const clock = clockSnapshot(room);
  if (room.clock.startedAt !== null && room.clock.initialMs > 0) {
    const activeSide = room.game.turn() === "w" ? 0 : 1;
    room.clock.remainingMs[activeSide] = clock.remaining[activeSide];
  }

  room.clock.startedAt = null;
  room.finished = true;

  const finalState = {
    fen: room.game.fen(),
    history: room.history.slice(),
    moves: room.moves.slice(),
    finished: true,
    clock: clockSnapshot(room)
  };

  for (const player of room.players) {
    if (player) send(player.ws, { type: "game_over", message, ...finalState });
  }
}

function expireClock(room, side) {
  if (room.finished) return;

  room.clock.remainingMs[side] = 0;
  room.clock.startedAt = null;

  const loser = side === 0 ? "הלבן" : "השחור";
  const winner = side === 0 ? "השחור" : "הלבן";
  const message = room.game.isInsufficientMaterial()
    ? "הזמן של " + loser + " אזל — תיקו בגלל חומר לא מספיק למט."
    : "הזמן של " + loser + " אזל — " + winner + " ניצח.";

  finishGame(room, message);
}

function sendRoomStatus(room) {
  const count = connectedPlayers(room);

  if (
    count === 2 &&
    room.clock.initialMs > 0 &&
    room.clock.startedAt === null &&
    !room.finished
  ) {
    room.clock.startedAt = Date.now();
  }

  const status = {
    type: "room_status",
    connectedPlayers: count,
    ready: count === 2,
    clock: clockSnapshot(room)
  };

  for (const player of room.players) {
    if (player) send(player.ws, status);
  }
}

function pauseRoomClock(room) {
  if (room.finished || room.clock.initialMs <= 0 || room.clock.startedAt === null) return;
  const snapshot = clockSnapshot(room);
  const side = room.game.turn() === "w" ? 0 : 1;
  room.clock.remainingMs[side] = snapshot.remaining[side];
  room.clock.startedAt = null;
}

function notifyRoomPlayerLeft(room, color) {
  const opponent = room.players[1 - color];
  send(opponent && opponent.ws, { type: "peer_disconnected" });
  sendRoomStatus(room);

  // כשאף שחקן לא מחובר, החדר נמחק מיד וקודו פנוי לשימוש חוזר.
  if (connectedPlayers(room) === 0) rooms.delete(room.id);
}

function leaveRoom(ws, room) {
  const color = ws.color;
  const player = room.players[color];
  if (!player || player.ws !== ws) return;

  pauseRoomClock(room);
  room.players[color] = null;
  room.lastActivity = Date.now();
  ws.roomId = null;
  ws.color = null;
  notifyRoomPlayerLeft(room, color);
}

function attachPlayer(room, color, ws, token) {
  const previous = room.players[color] && room.players[color].ws;

  if (previous && previous !== ws && previous.readyState === WebSocket.OPEN) {
    previous.close(4001, "Reconnected in another tab");
  }

  room.players[color] = { token, ws };
  ws.roomId = room.id;
  ws.color = color;
  room.lastActivity = Date.now();
}

function createGameRoom(ws, message) {
  const id = createRoomCode();
  const allowedTimes = [0, 60000, 180000, 300000, 600000, 900000, 1800000];
  const allowedIncrements = [0, 1000, 2000, 3000, 5000, 10000];

  const requestedTime = Number(message.initialMs);
  const requestedIncrement = Number(message.incrementMs);
  const initialMs = allowedTimes.includes(requestedTime) ? requestedTime : 600000;
  const incrementMs =
    initialMs && allowedIncrements.includes(requestedIncrement)
      ? requestedIncrement
      : 0;

  const room = {
    id,
    game: new Chess(),
    players: [null, null],
    moves: [],
    history: [],
    finished: false,
    lastActivity: Date.now(),
    clock: {
      initialMs,
      incrementMs,
      remainingMs: [initialMs, initialMs],
      startedAt: null
    }
  };

  room.history.push(room.game.fen());
  const token = createToken();

  attachPlayer(room, 0, ws, token);
  rooms.set(id, room);

  sendRoomState(ws, room, 0, token, "room_created");
  sendRoomStatus(room);
}

function joinGameRoom(ws, message) {
  const id = String(message.room || "").toUpperCase();

  if (!ROOM_CODE_PATTERN.test(id)) {
    send(ws, { type: "room_error", message: "קוד החדר אינו תקין." });
    return;
  }

  const room = rooms.get(id);
  if (!room) {
    send(ws, {
      type: "room_error",
      message: "החדר לא נמצא. בקש מהמארח ליצור חדר חדש."
    });
    return;
  }

  let color = -1;
  let token = String(message.token || "");

  if (token) {
    color = room.players.findIndex(player => player && player.token === token);
  }

  if (color < 0) {
    if (token) {
      send(ws, {
        type: "room_error",
        message: "מפתח החיבור אינו תואם לחדר. פתח את קישור ההזמנה המקורי."
      });
      return;
    }

    color = room.players[0] === null ? 0 : room.players[1] === null ? 1 : -1;
    if (color < 0) {
      send(ws, { type: "room_error", message: "החדר מלא. אפשר להצטרף רק שני שחקנים." });
      return;
    }

    token = createToken();
  }

  attachPlayer(room, color, ws, token);
  sendRoomState(ws, room, color, token, "room_joined");
  sendRoomStatus(room);
}

function handleMove(ws, room, message) {
  if (room.finished || connectedPlayers(room) !== 2) {
    sendRoomError(ws, room, "המשחק אינו מוכן לקבל מהלכים.");
    return;
  }

  const side = room.game.turn() === "w" ? 0 : 1;
  if (ws.color !== side) {
    sendRoomError(ws, room, "זה לא התור שלך.");
    return;
  }

  const uci = String(message.uci || "");
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
    sendRoomError(ws, room, "קידוד המהלך אינו תקין.");
    return;
  }

  const now = Date.now();
  let timeAfterMove = null;

  if (room.clock.initialMs > 0) {
    const elapsed = room.clock.startedAt === null ? 0 : now - room.clock.startedAt;
    timeAfterMove = room.clock.remainingMs[side] - elapsed;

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
  } catch (_) {
    result = null;
  }

  if (!result) {
    sendRoomError(ws, room, "המהלך אינו חוקי לפי חוקי השחמט.");
    return;
  }

  if (room.clock.initialMs > 0) {
    room.clock.remainingMs[side] = timeAfterMove + room.clock.incrementMs;
    room.clock.startedAt = null;
  }

  room.moves.push(uci);
  room.history.push(room.game.fen());

  let endMessage = null;
  const halfmoveClock = Number(room.game.fen().split(" ")[4]) || 0;

  // Mate and stalemate are checked before automatic draw conditions.
  if (room.game.isCheckmate()) {
    endMessage = room.game.turn() === "w" ? "מט! השחור ניצח." : "מט! הלבן ניצח.";
  } else if (room.game.isStalemate()) {
    endMessage = "תיקו — פט.";
  } else if (halfmoveClock >= 150) {
    endMessage = "תיקו אוטומטי לפי כלל 75 המהלכים.";
  } else if (countPositionOccurrences(room.history) >= 5) {
    endMessage = "תיקו אוטומטי בחזרה חמש פעמים.";
  } else if (room.game.isInsufficientMaterial()) {
    endMessage = "תיקו — אין מספיק חומר למט.";
  }

  if (!endMessage && room.clock.initialMs > 0 && connectedPlayers(room) === 2) {
    room.clock.startedAt = Date.now();
  }

  const state = {
    fen: room.game.fen(),
    history: room.history.slice(),
    moves: room.moves.slice(),
    finished: Boolean(endMessage),
    clock: clockSnapshot(room)
  };

  send(ws, { type: "move_accepted", ...state });

  const opponent = room.players[1 - ws.color];
  if (opponent) {
    send(opponent.ws, { type: "opponent_move", uci, color: ws.color, ...state });
  }

  if (endMessage) finishGame(room, endMessage);
}

function handleMessage(ws, raw) {
  let message;
  try {
    message = JSON.parse(raw.toString());
  } catch (_) {
    send(ws, { type: "room_error", message: "התקבלה הודעה לא תקינה." });
    return;
  }

  if (!message || typeof message !== "object") {
    send(ws, { type: "room_error", message: "התקבלה הודעה לא תקינה." });
    return;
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
  if (!room || !room.players[ws.color] || room.players[ws.color].ws !== ws) {
    send(ws, {
      type: "room_error",
      message: "החיבור לחדר אינו פעיל. פתח את קישור החדר מחדש."
    });
    return;
  }

  room.lastActivity = Date.now();

  if (message.type === "leave") {
    leaveRoom(ws, room);
  } else if (message.type === "move") {
    handleMove(ws, room, message);
  } else if (message.type === "claim_draw") {
    handleDrawClaim(ws, room);
  } else if (message.type === "resign") {
    if (!room.finished) {
      finishGame(
        room,
        ws.color === 0
          ? "הלבן נכנע — השחור ניצח."
          : "השחור נכנע — הלבן ניצח."
      );
    }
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
      if (player && player.ws === ws) {
        // ניתוק רגיל: משאירים את האסימון כדי לאפשר חיבור מחדש.
        pauseRoomClock(room);
        player.ws = null;
        room.lastActivity = Date.now();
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
    const now = Date.now();

    for (const room of rooms.values()) {
      if (room.finished || room.clock.initialMs <= 0 || room.clock.startedAt === null) {
        continue;
      }

      const side = room.game.turn() === "w" ? 0 : 1;
      if (room.clock.remainingMs[side] - (now - room.clock.startedAt) <= 0) {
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

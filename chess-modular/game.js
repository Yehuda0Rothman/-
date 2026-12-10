// ===== ניהול המשחק =====
"use strict";
// =====================================================================
// game.js — THE USER INTERFACE
// =====================================================================
// Connects the web page (index.html) to the rules (chess-rules.js)
// and the computer player (ai.js):
//   • draws the board and move list
//   • handles clicks: select a piece, then click a target square
//   • asks the computer for a move when it is the computer's turn
//   • detects the end of the game (checkmate, stalemate, draws)
// =====================================================================
//
// ---------------------------------------------------------------------
// הסבר בעברית — מבוא לקובץ
// ---------------------------------------------------------------------
// כיתה, הקובץ הזה הוא "המנצח על התזמורת". הוא לא יודע את חוקי
// השחמט (זה chess-rules.js) ולא יודע לחשוב על מהלכים (זה ai.js).
// התפקיד שלו הוא לחבר את כולם לדף האינטרנט:
//   • לצייר את הלוח ואת רשימת המהלכים על המסך.
//   • להקשיב ללחיצות של השחקן ולהפוך אותן למהלכים.
//   • לבקש מהמחשב מהלך כשמגיע תורו.
//   • לזהות מתי המשחק נגמר (מט, פט, תיקו).
//
// עיקרון מרכזי: כל המידע על המשחק נשמר באובייקט אחד (game), ואחרי
// כל שינוי קוראים ל-render() שמצייר הכל מחדש לפי המידע הזה.
// כך המסך תמיד משקף בדיוק את מצב המשחק.
// =====================================================================

// הסבר: טבלאות תרגום מאות הכלי לסמל יוניקוד שמוצג על המסך, ולשם
// בעברית (שמשמש לנגישות — קוראי מסך לעיוורים).
const PIECE_SYMBOLS = {
  P: "♙", N: "♘", B: "♗", R: "♖", Q: "♕", K: "♔",
  p: "♟", n: "♞", b: "♝", r: "♜", q: "♛", k: "♚"
};
const PIECE_NAMES = {
  P: "רגלי לבן", N: "פרש לבן", B: "רץ לבן", R: "צריח לבן", Q: "מלכה לבנה", K: "מלך לבן",
  p: "רגלי שחור", n: "פרש שחור", b: "רץ שחור", r: "צריח שחור", q: "מלכה שחורה", k: "מלך שחור"
};
// ערכי החומר לתצוגה במספרים שלמים: רגלי 1, כלי קל 3, צריח 5, מלכה 9.
const CAPTURED_PIECE_VALUES = { P: 1, N: 3, B: 3, R: 5, Q: 9 };

// Page elements we use often.
// הסבר: במקום לחפש כל פעם אלמנט בדף (getElementById), מחפשים את
// כולם פעם אחת בהתחלה ושומרים באובייקט ui. זה גם מהיר יותר וגם
// מסודר יותר — כל החיבורים לדף נמצאים במקום אחד.
const ui = {
  board: document.getElementById("board"),
  status: document.getElementById("status"),
  moves: document.getElementById("moves"),
  depth: document.getElementById("depth"),
  nodes: document.getElementById("nodes"),
  elapsed: document.getElementById("elapsed"),
  searchDepth: document.getElementById("setupDepth"),
  setupScreen: document.getElementById("setupScreen"),
  setupMode: document.getElementById("setupMode"),
  setupTime: document.getElementById("setupTime"),
  setupIncrement: document.getElementById("setupIncrement"),
  setupDepthRow: document.getElementById("setupDepthRow"),
  setupColorRow: document.getElementById("setupColorRow"),
  setupColor: document.getElementById("setupColor"),
  startGame: document.getElementById("startGame"),
  gameApp: document.getElementById("gameApp"),
  onlineCard: document.getElementById("onlineCard"),
  clockCard: document.getElementById("clockCard"),
  whiteClock: document.getElementById("whiteClock"),
  blackClock: document.getElementById("blackClock"),
  whiteClockCard: document.getElementById("whiteClockCard"),
  blackClockCard: document.getElementById("blackClockCard"),
  newGame: document.getElementById("newGame"),
  undo: document.getElementById("undo"),
  flip: document.getElementById("flip"),
  resign: document.getElementById("resign"),
  claimDraw: document.getElementById("claimDraw"),
  modeLabel: document.getElementById("modeLabel"),
  searchStats: document.getElementById("searchStats"),
  captureCard: document.getElementById("captureCard"),
  materialDifference: document.getElementById("materialDifference"),
  playerCapturedPieces: document.getElementById("playerCapturedPieces"),
  computerCapturedPieces: document.getElementById("computerCapturedPieces"),
  promotionDialog: document.getElementById("promotionDialog"),
  promotionChoices: document.querySelectorAll("[data-promotion]"),
  cancelPromotion: document.getElementById("cancelPromotion"),
  analysisColumn: document.getElementById("analysisColumn"),
  analysisScore: document.getElementById("analysisScore"),
  analysisBar: document.getElementById("analysisBar"),
  analysisBlack: document.getElementById("analysisBlack"),
  analysisWhite: document.getElementById("analysisWhite")
};

// Everything about the current game.
// הסבר: "מצב המשחק" — כל מה שצריך לדעת על המשחק הנוכחי.
// שימו לב שיש כאן גם דברים שהם לא חלק מחוקי השחמט, אלא רק מהממשק:
// איזה כלי נבחר, האם הלוח הפוך, האם המחשב חושב כרגע.
const game = {
  position: parseFEN(START_FEN),
  history: [START_FEN], // FEN of every position so far (for undo and repetition)
  moveList: [],    // every move played, in UCI text ("e2e4")
  capturedPieces: { w: [], b: [] }, // כל צד שומר את הכלים שאכל
  captureHistory: [], // הכלי שנאכל בכל מהלך, לצורך ביטול תור
  selected: null,  // { row, col } of the piece the player clicked, or null
  targets: [],     // legal moves of the selected piece
  flipped: false,  // draw the board from black's side?
  thinking: false, // is the computer searching right now?
  finished: false,
  undoDisabledAfterFlagfall: false,
  started: false,
  mode: "computer",
  playerColor: "w", // הצבע שבו האדם משחק נגד המחשב
  clock: {
    initialMs: 0,
    incrementMs: 0,
    remainingMs: [0, 0],
    startedAt: null,
    enabled: false,
    onlineSnapshot: null
  }
};

let pendingPromotionMoves = [];

// Online-play state. Filled in by online.js; when active, the opponent
// is another person instead of the computer.
// הסבר: מצב המשחק המקוון. כשהוא פעיל (active), היריב הוא בן אדם אחר
// דרך האינטרנט ולא המחשב. online.js הוא זה שממלא את השדות האלה.
const online = {
  active: false,
  ready: false, // the opponent's seat is reserved, even while they reconnect
  opponentDisconnected: false,
  color: null   // "w" or "b" — our color in the online game
};

// ---------------------------------------------------------------------
// Drawing
// ציור — הפונקציות שמעדכנות את מה שרואים על המסך.
// ---------------------------------------------------------------------

// הסבר: מציירת את הלוח מאפס. בואו נבין את השלבים:
//   1. מוחקים את כל המשבצות הישנות (replaceChildren בלי פרמטרים).
//   2. עוברים על 64 מיקומים על המסך (שורת מסך ועמודת מסך).
//   3. "היפוך לוח": אם הלוח הפוך, משבצת המסך השמאלית-עליונה מציגה
//      את h1 ולא את a8. לכן ממירים: row = 7 - screenRow. ההבדל בין
//      "מיקום על המסך" ל"מיקום על הלוח" הוא הרעיון החשוב כאן.
//   4. לכל משבצת יוצרים כפתור (button), נותנים לו צבע בהיר/כהה
//      (אם שורה+עמודה זוגי — בהיר), ושומרים בו את השורה והעמודה
//      (dataset) כדי שנדע על מה לחצו.
//   5. מוסיפים הדגשות: המשבצת שנבחרה, משבצות המהלך האחרון, ומשבצות
//      שאפשר לזוז אליהן (עם סימון שונה אם זו הכאה).
//   6. אם יש כלי — מוסיפים את הסמל שלו.
//   7. מוסיפים קואורדינטות: אותיות בשורה התחתונה, מספרים בעמודה השמאלית.
function renderBoard() {
  ui.board.replaceChildren();
  const last = game.moveList.length ? uciToMove(game.moveList[game.moveList.length - 1]) : null;
  const targetSquares = new Set(game.targets.map(move => move.toRow * 8 + move.toCol));

  for (let screenRow = 0; screenRow < 8; screenRow++) {
    for (let screenCol = 0; screenCol < 8; screenCol++) {
      // When flipped, the top-left of the screen shows square h1.
      const row = game.flipped ? 7 - screenRow : screenRow;
      const col = game.flipped ? 7 - screenCol : screenCol;
      const piece = game.position.board[row][col];

      const square = document.createElement("button");
      square.type = "button";
      square.className = "square " + ((row + col) % 2 === 0 ? "light" : "dark");
      square.dataset.row = row;
      square.dataset.col = col;
      square.setAttribute("aria-label", squareName(row, col) + ", " + (piece ? PIECE_NAMES[piece] : "ריק"));

      // Highlights
      if (game.selected && game.selected.row === row && game.selected.col === col) {
        square.classList.add("selected");
      }
      if (last && ((last.fromRow === row && last.fromCol === col) || (last.toRow === row && last.toCol === col))) {
        square.classList.add("last-move");
      }
      if (targetSquares.has(row * 8 + col)) {
        square.classList.add(piece ? "capture-target" : "legal-target");
      }

      if (piece) {
        const symbol = document.createElement("span");
        symbol.className = "piece " + (colorOf(piece) === "w" ? "white-piece" : "black-piece");
        symbol.textContent = PIECE_SYMBOLS[piece];
        square.appendChild(symbol);
      }

      // Coordinates: letters along the bottom row, numbers along the left column.
      if (screenRow === 7) addCoordinate(square, "file-coordinate", "abcdefgh"[col]);
      if (screenCol === 0) addCoordinate(square, "rank-coordinate", String(8 - row));

      ui.board.appendChild(square);
    }
  }
}

// הסבר: פונקציית עזר שמוסיפה תווית קטנה (אות או מספר) בפינת משבצת.
// יוצרים אלמנט span, נותנים לו מחלקת עיצוב ואת הטקסט, ומכניסים למשבצת.
function addCoordinate(square, className, text) {
  const label = document.createElement("span");
  label.className = "coordinate " + className;
  label.textContent = text;
  square.appendChild(label);
}

// הסבר: מציירת את רשימת המהלכים בצורה של טבלה: מספר מהלך, מהלך
// הלבן, מהלך השחור. למה הלולאה קופצת ב-2 (i += 2)? כי כל "שורה"
// בטבלה מכילה שני מהלכים — אחד של כל צד.
//   • i / 2 + 1 — מספר המהלך (0→1, 2→2, 4→3...).
//   • game.moveList[i + 1] || "" — ייתכן שהשחור עוד לא שיחק, ואז
//     התא ריק.
// בסוף גוללים את הרשימה לתחתית, כדי שהמהלך האחרון תמיד ייראה.
let renderedMoveListKey = null;

function renderMoveList() {
  const moveListKey = game.moveList.join("|");
  if (moveListKey === renderedMoveListKey) return;
  renderedMoveListKey = moveListKey;
  ui.moves.replaceChildren();
  for (let i = 0; i < game.moveList.length; i += 2) {
    const row = document.createElement("div");
    row.className = "move-row";
    const number = document.createElement("span");
    number.className = "move-number";
    number.textContent = (i / 2 + 1) + ".";
    const whiteMove = document.createElement("span");
    whiteMove.textContent = game.moveList[i];
    const blackMove = document.createElement("span");
    blackMove.textContent = game.moveList[i + 1] || "";
    row.append(number, whiteMove, blackMove);
    ui.moves.appendChild(row);
  }
  ui.moves.scrollTop = ui.moves.scrollHeight;
}

// הסבר: פונקציית הציור הראשית — מעדכנת את כל המסך:
//   1. מציירת לוח ורשימת מהלכים.
//   2. מחליטה אילו כפתורים פעילים: "בטל מהלך" כבוי במשחק מקוון,
//      כשהמחשב חושב, או כשאין מהלכים לבטל. "היכנע" כבוי כשהמשחק נגמר
//      או כשהמחשב חושב.
//   3. מעדכנת את שורת הסטטוס — אבל רק אם אין כבר הודעה חשובה יותר
//      (סוף משחק או "המחשב חושב"), כדי לא לדרוס אותה.
//      במשחק מקוון: האם ממתינים ליריב, תורי, או תור היריב.
//      מול המחשב: תורך או תור המחשב.
function render(repetitions) {
  const gameBusy = game.finished || game.thinking;
  renderBoard();
  renderMoveList();
  // ביטול תור זמין רק במשחק נגד המחשב. במשחק אנושי (מקומי או מקוון)
  // הכפתור מוסתר, כדי שאף צד לא יוכל לשנות מהלך שכבר שוחק.
  const selectedMode = game.started ? game.mode : ui.setupMode.value;
  const computerMode = selectedMode === "computer";
  const undoAllowed = !online.active && computerMode;
  ui.undo.hidden = !undoAllowed;
  ui.undo.disabled = !canUndoTurn();
  const drawReason = claimableDrawReason(repetitions);
  const canClaimDraw = Boolean(drawReason);
  ui.claimDraw.hidden = !canClaimDraw;
  ui.claimDraw.disabled = !canClaimDraw || game.thinking;
  ui.resign.disabled = !game.started || game.finished || game.thinking;

  ui.onlineCard.hidden = selectedMode !== "online";
  ui.searchStats.hidden = !computerMode || (game.started && online.active);
  ui.captureCard.hidden = !game.started || !computerMode || online.active;
  if (!ui.captureCard.hidden) renderCapturedMaterial();
  ui.analysisColumn.hidden = !game.started || !computerMode || online.active;
  updateClockDisplay();

  if (online.active) {
    ui.modeLabel.textContent = online.color === "w"
      ? "אתה בלבן · היריב בשחור"
      : online.color === "b" ? "אתה בשחור · היריב בלבן" : "משחק אונליין";
  } else if (selectedMode === "local") {
    ui.modeLabel.textContent = "שני שחקנים · אותו מחשב";
  } else if (selectedMode === "online") {
    ui.modeLabel.textContent = "משחק אונליין";
  } else {
    ui.modeLabel.textContent = game.playerColor === "b"
      ? "אתה משחק בשחור · המחשב בלבן"
      : "אתה משחק בלבן · המחשב בשחור";
  }

  // לפני תחילת המשחק אין צורך בהודעה או במסגרת מצב ריקה.
  if (!game.started) {
    ui.status.hidden = true;
    return;
  }

  if (gameBusy) return;
  if (online.active) {
    if (!online.ready) {
      setStatus("ממתין לחיבור השחקן השני…");
    } else if (online.opponentDisconnected) {
      setStatus(game.position.turn === online.color
        ? "היריב התנתק. זה תורך — אפשר להמשיך לשחק."
        : "היריב התנתק. השעון שלו ממשיך לרדת.");
    } else {
      setStatus(game.position.turn === online.color ? "תורך — בצע מהלך." : "היריב משחק…");
    }
  } else if (game.mode === "local") {
    setTurnStatus(game.position.turn === "w" ? "תור הלבן — בצעו מהלך." : "תור השחור — בצעו מהלך.", drawReason);
  } else if (game.mode === "online") {
    setStatus("צור חדר חדש או הצטרף לחדר בעזרת קוד שקיבלת.");
  } else {
    setTurnStatus(game.position.turn === game.playerColor
      ? (game.playerColor === "w" ? "תורך — הלבן משחק." : "תורך — השחור משחק.")
      : "תור המחשב.", drawReason);
  }
}

// הסבר: כותבת הודעה בשורת הסטטוס שמעל/מתחת ללוח.
function setStatus(text) {
  ui.status.hidden = false;
  ui.status.textContent = text;
}

// מוסיף להודעת התור מידע כאשר קיימת אפשרות לדרוש תיקו.
function setTurnStatus(message, reason) {
  setStatus(reason ? message + " אפשר לדרוש תיקו לפי " + reason + "." : message);
}

// הסבר: מאפסת את הסטטיסטיקות של המחשב (עומק, מספר עמדות, זמן) לקו "—".
// שימו לב לטריק: השמה משורשרת a = b = c = "—" מציבה את אותו ערך בשלושתם.
function clearAnalysisBar() {
  ui.analysisScore.textContent = "—";
  ui.analysisBlack.style.height = "50%";
  ui.analysisWhite.style.height = "50%";
  ui.analysisBlack.style.width = "50%";
  ui.analysisWhite.style.width = "50%";
  ui.analysisBar.setAttribute("aria-label", "הערכת העמדה טרם חושבה");
}

// ציון החיפוש נמדד מנקודת המבט של הצד שביצע את המהלך.
// הסרגל מציג תמיד את היתרון מנקודת המבט של הלבן.
function updateAnalysisBar(whiteScore) {
  if (!game.started || game.mode !== "computer" || online.active) return;

  // מגבילים את רוחב ההצגה ליתרון של עד 10 רגלים לכל צד.
  const boundedScore = Math.max(-1000, Math.min(1000, whiteScore));
  const whitePercent = 50 + boundedScore / 20;
  const blackPercent = 100 - whitePercent;

  // במחשב הסרגל אנכי; בטלפון הוא אופקי כדי לא להקטין את הלוח.
  if (window.matchMedia("(max-width: 800px)").matches) {
    ui.analysisWhite.style.width = whitePercent + "%";
    ui.analysisBlack.style.width = blackPercent + "%";
    ui.analysisWhite.style.height = "100%";
    ui.analysisBlack.style.height = "100%";
  } else {
    ui.analysisWhite.style.width = "100%";
    ui.analysisBlack.style.width = "100%";
    ui.analysisWhite.style.height = whitePercent + "%";
    ui.analysisBlack.style.height = blackPercent + "%";
  }

  const scoreText = whiteScore >= MATE_SCORE - 1000 ? "+M"
    : whiteScore <= -MATE_SCORE + 1000 ? "−M"
    : (whiteScore > 0 ? "+" : whiteScore < 0 ? "−" : "") + (Math.abs(whiteScore) / 100).toFixed(2);
  ui.analysisScore.textContent = scoreText;
  ui.analysisBar.setAttribute("aria-label", "יתרון ללבן: " + scoreText);
}

// מאפסת את נתוני החיפוש ואת סרגל ההערכה.
function clearStats() {
  ui.depth.textContent = ui.nodes.textContent = ui.elapsed.textContent = "—";
  clearAnalysisBar();
}

function formatClock(ms) {
  if (ms < 10000) {
    const seconds = Math.floor(ms / 1000);
    const tenths = Math.floor((ms % 1000) / 100);
    return "0:" + String(seconds).padStart(2, "0") + "." + tenths;
  }
  const totalSeconds = Math.ceil(ms / 1000);
  return Math.floor(totalSeconds / 60) + ":" +
    String(totalSeconds % 60).padStart(2, "0");
}

// שעון מונוטוני למדידת זמן המשחק.
// performance.now() מתקדם תמיד קדימה ואינו מושפע מעדכון שעון Windows.
function clockNow() {
  return performance.now();
}

function setOnlineClock(snapshot) {
  game.clock.onlineSnapshot = { ...snapshot, receivedAt: clockNow() };
}

// Maps a chess color to its index in the two-player clock arrays.
function clockIndex(color) {
  return color === "w" ? 0 : 1;
}

function clockValue(color) {
  const index = clockIndex(color);

  if (online.active) {
    const snapshot = game.clock.onlineSnapshot;
    if (!snapshot || snapshot.initialMs <= 0) return null;
    const elapsed = snapshot.running && snapshot.activeColor === color
      ? clockNow() - snapshot.receivedAt
      : 0;
    return Math.max(0, snapshot.remaining[index] - elapsed);
  }

  if (!game.clock.enabled) return null;
  const elapsed = game.clock.startedAt !== null && game.position.turn === color
    ? clockNow() - game.clock.startedAt
    : 0;
  return Math.max(0, game.clock.remainingMs[index] - elapsed);
}

function updateClockDisplay() {
  const whiteMs = clockValue("w");
  const blackMs = clockValue("b");
  const visible = whiteMs !== null && blackMs !== null;
  ui.clockCard.hidden = !visible;
  if (!visible) return;

  ui.whiteClock.textContent = formatClock(whiteMs);
  ui.blackClock.textContent = formatClock(blackMs);

  const activeColor = online.active
    ? game.clock.onlineSnapshot.activeColor
    : game.position.turn;

  ui.whiteClockCard.classList.toggle("active", !game.finished && activeColor === "w");
  ui.whiteClockCard.classList.toggle("low", whiteMs <= 10000);
  ui.blackClockCard.classList.toggle("active", !game.finished && activeColor === "b");
  ui.blackClockCard.classList.toggle("low", blackMs <= 10000);
}

// האם לצד מסוים יש כלי מלבד המלך? מלך לבדו אינו יכול לתת מט.
function hasNonKingPiece(board, color) {
  return board.some(row => row.some(piece =>
    piece && colorOf(piece) === color && typeOf(piece) !== "K"
  ));
}

function finishOnTime(color) {
  const isWhite = color === "w";
  const index = clockIndex(color);
  game.clock.remainingMs[index] = 0;

  const loser = isWhite ? "הלבן" : "השחור";
  const winner = isWhite ? "השחור" : "הלבן";
  const winnerColor = isWhite ? "b" : "w";
  const cannotMate = insufficientMaterial(game.position.board) ||
    !hasNonKingPiece(game.position.board, winnerColor);

  // אם הזמן של האדם נגמר נגד המחשב, אפשר לבחור להמשיך עם חמש דקות נוספות.
  // ההצעה ניתנת רק אם למחשב יש אפשרות לנצח; אחרת התוצאה היא תיקו לפי הכללים.
  const humanFlaggedInComputerGame = game.mode === "computer" &&
    !online.active && color === game.playerColor;
  if (humanFlaggedInComputerGame) {
    // לאחר סיום בגלל זמן לא ניתן לבטל את המהלך; רק אישור ההארכה מחדש את המשחק.
    game.undoDisabledAfterFlagfall = true;
    if (!cannotMate && confirm("נגמר לך הזמן. להוסיף לך 5 דקות ולהמשיך את המשחק?")) {
      game.clock.remainingMs[index] = 5 * 60 * 1000;
      game.clock.startedAt = clockNow();
      game.finished = false;
      game.undoDisabledAfterFlagfall = false;
      render();
      setStatus("נוספו לך חמש דקות. המשחק נמשך.");
      return;
    }
  }

  const message = cannotMate
    ? "הזמן של " + loser + " אזל — תיקו בגלל חומר לא מספיק למט."
    : "הזמן של " + loser + " אזל — " + winner + " ניצח.";
  endGameAndRender(message);
}

// מבצעת בדיקת נפילת זמן מיידית, גם כשפעולה של המשתמש מגיעה לפני setInterval.
function expireLocalClockIfNeeded() {
  if (!game.started || game.finished || online.active || !game.clock.enabled) return false;

  const activeColor = game.position.turn;
  if (clockValue(activeColor) > 0) return false;

  finishOnTime(activeColor);
  return true;
}

function refreshClock() {
  if (expireLocalClockIfNeeded()) return;
  updateClockDisplay();
}

setInterval(refreshClock, 100);

// ---------------------------------------------------------------------
// Playing moves
// שחקן מבצע מהלך — מהלחיצה ועד העדכון.
// ---------------------------------------------------------------------

// הסבר: מבטלת את הבחירה הנוכחית — אף כלי לא נבחר ואין משבצות מודגשות.
function clearSelection() {
  game.selected = null;
  game.targets = [];
}

/** Plays a legal move on the real game board and records it. */
// הסבר: מבצעת מהלך "אמיתי" על המשחק (לא ניסיון כמו בחיפוש של המחשב):
//   1. רושמת את המהלך ברשימת המהלכים (כטקסט UCI).
//   2. מחשבת את העמדה החדשה ושומרת אותה כעמדה הנוכחית.
//   3. שומרת את העמדה החדשה בהיסטוריה (לביטול מהלך ולבדיקת חזרה משולשת).
//   4. מבטלת את הבחירה.
// מחזירה את הכלי שנאכל במהלך, כולל הכאה דרך הילוכו.
function capturedPieceForMove(position, move) {
  const capturedPiece = position.board[move.toRow][move.toCol];
  if (capturedPiece) return capturedPiece;

  const movingPiece = position.board[move.fromRow][move.fromCol];
  if (typeOf(movingPiece) !== "P" || move.fromCol === move.toCol) return null;

  const capturedRow = move.toRow + (position.turn === "w" ? 1 : -1);
  return position.board[capturedRow][move.toCol];
}

// מציגה את הכלים שנאכלו, לפי הסדר שבו הם נאכלו.
function renderCapturedPieces(container, pieces) {
  container.replaceChildren();
  if (!pieces.length) {
    container.textContent = "—";
    return;
  }

  for (const piece of pieces) {
    const symbol = document.createElement("span");
    symbol.className = "captured-piece " + (colorOf(piece) === "w" ? "white-piece" : "black-piece");
    symbol.textContent = PIECE_SYMBOLS[piece];
    symbol.title = PIECE_NAMES[piece];
    container.appendChild(symbol);
  }
}

// מציגה את הכלים שכל צד אכל ואת הפרש החומר ביניהם.
function renderCapturedMaterial() {
  const computerColor = game.playerColor === "w" ? "b" : "w";
  const playerCaptures = game.capturedPieces[game.playerColor];
  const computerCaptures = game.capturedPieces[computerColor];
  let difference = 0;

  for (const piece of playerCaptures) {
    difference += CAPTURED_PIECE_VALUES[typeOf(piece)];
  }
  for (const piece of computerCaptures) {
    difference -= CAPTURED_PIECE_VALUES[typeOf(piece)];
  }

  ui.materialDifference.textContent = difference > 0 ? "+" + difference : String(difference);

  renderCapturedPieces(ui.playerCapturedPieces, playerCaptures);
  renderCapturedPieces(ui.computerCapturedPieces, computerCaptures);
}

// מחזירה את אפשרויות ההכתרה החוקיות למשבצת שאליה השחקן לחץ.
function promotionMovesToSquare(moves, row, col) {
  return moves.filter(move =>
    move.toRow === row && move.toCol === col && move.promotion
  );
}

// פותחת בחירת כלי ומציגה את הסמלים בצבע של הרגלי שמוכתר.
function openPromotionDialog(moves) {
  pendingPromotionMoves = moves;
  for (const button of ui.promotionChoices) {
    const type = button.dataset.promotion;
    const piece = game.position.turn === "w" ? type : type.toLowerCase();
    button.textContent = PIECE_SYMBOLS[piece];
    button.classList.toggle("white-piece", colorOf(piece) === "w");
    button.classList.toggle("black-piece", colorOf(piece) === "b");
    button.setAttribute("aria-label", "הכתרה ל" + PIECE_NAMES[piece]);
  }
  ui.promotionDialog.showModal();
}

// מבצעת את ההכתרה שנבחרה, ואז ממשיכה את המשחק כרגיל.
function choosePromotion(type) {
  const move = pendingPromotionMoves.find(move => move.promotion === type);
  pendingPromotionMoves = [];
  ui.promotionDialog.close();
  if (!move || !canPlayerMove()) return;
  if (!playMove(move)) return;
  if (online.active) sendOnlineMove(moveToUci(move));
  afterMove();
}

// סגירת החלון או ביטול הבחירה משאירים את המהלך על הלוח ללא שינוי.
function cancelPromotionChoice() {
  pendingPromotionMoves = [];
  if (ui.promotionDialog.open) ui.promotionDialog.close();
}

function playMove(move) {
  const movingColor = game.position.turn;
  const hasLocalClock = !online.active && game.clock.enabled;

  if (hasLocalClock) {
    const index = clockIndex(movingColor);
    game.clock.remainingMs[index] = clockValue(movingColor);

    if (game.clock.remainingMs[index] <= 0) {
      finishOnTime(movingColor);
      return false;
    }

    game.clock.remainingMs[index] += game.clock.incrementMs;
  }

  if (game.mode === "computer" && movingColor === game.playerColor) clearAnalysisBar();

  if (game.mode === "computer" && !online.active) {
    const capturedPiece = capturedPieceForMove(game.position, move);
    const capture = capturedPiece ? { color: movingColor, piece: capturedPiece } : null;
    game.captureHistory.push(capture);
    if (capture) game.capturedPieces[movingColor].push(capturedPiece);
  }

  game.moveList.push(moveToUci(move));
  game.position = move.nextPosition;
  game.history.push(toFEN(game.position));
  clearSelection();

  if (hasLocalClock) {
    game.clock.startedAt = clockNow();
  }
  return true;
}

// True only when the computer is the side that must move in an active game.
function isComputerTurn() {
  return game.started && !game.finished && !online.active &&
    game.mode === "computer" && game.position.turn !== game.playerColor;
}

// מרכז את תנאי התור ואת ההשהיה הקבועה לפני שהמחשב מתחיל לחשוב.
function scheduleComputerMoveIfNeeded() {
  if (isComputerTurn()) setTimeout(computerMove, 50);
}

/** Called after every move: check for game end, redraw, maybe let the AI play. */
// הסבר: מה קורה אחרי כל מהלך? בודקים סיום, מציירים, ואז מתזמנים
// את המחשב רק אם הגיע תורו. ההשהיה מאפשרת לדפדפן לצייר קודם.
function afterMove() {
  const repetitions = checkGameEnd();
  render(repetitions);
  scheduleComputerMoveIfNeeded();
}

// הסבר: באיזה צבע אני משחק? במשחק מקוון — הצבע שהשרת נתן לי.
// במשחק מקומי — מי שתורו; מול המחשב — הצבע שנבחר במסך ההגדרות.
function myColor() {
  if (online.active) return online.color;
  return game.mode === "local" ? game.position.turn : game.playerColor;
}

// תור השחקן המקוון: ליריב יש כיסא שמור (גם אם התנתק זמנית), והגיע תורנו.
function isOnlinePlayerTurn() {
  return online.ready && game.position.turn === online.color;
}

// הסבר: האם מותר לשחקן ללחוץ ולזוז עכשיו? בודקים את כל הסיבות שלא:
//   • המחשב חושב, או שהמשחק נגמר → לא.
//   • במשחק מקוון וליריב עדיין אין כיסא שמור → לא.
//   • ולבסוף: מותר רק אם זה התור של הצבע שלי.
function canPlayerMove() {
  if (!game.started || game.thinking || game.finished) return false;
  // במצב אונליין לא משחקים על הלוח המקומי לפני יצירת חדר או הצטרפות אליו.
  if (game.mode === "online" && !online.active) return false;
  if (online.active) return isOnlinePlayerTurn();
  return game.position.turn === myColor();
}

/** First click selects one of your pieces; second click on a target square moves it. */
// הסבר: כך עובדת הלחיצה על הלוח — שיטת "שתי לחיצות":
//   לחיצה ראשונה — בוחרים כלי. לחיצה שנייה — בוחרים לאן לזוז.
//
//   1. מוצאים על איזו משבצת לחצו (closest מוצא את המשבצת גם אם
//      לחצו על הסמל שבתוכה). אם אסור לזוז עכשיו — מתעלמים.
//   2. בודקים: האם המשבצת הזו היא יעד חוקי של הכלי שכבר בחרנו?
//      אם כן — מבצעים את המהלך! (ובמשחק מקוון גם שולחים אותו לשרת.)
//      בהכתרה יש 4 מהלכים לאותה משבצת — בוחרים תמיד מלכה.
//   3. אם לא — אולי השחקן בוחר כלי חדש: אם לחצו על כלי שלנו,
//      בוחרים אותו ומחשבים את כל המהלכים החוקיים שלו (מסננים מכל
//      המהלכים החוקיים רק את אלה שיוצאים מהמשבצת הזו).
//   4. אחרת (לחצו על משבצת ריקה או על כלי של היריב) — מבטלים בחירה.
function onBoardClick(event) {
  const square = event.target.closest(".square");
  if (!square || !canPlayerMove()) return;
  const row = Number(square.dataset.row);
  const col = Number(square.dataset.col);

  // אם זו הכתרה, מציגים את ארבע האפשרויות במקום לבחור מלכה אוטומטית.
  const promotionMoves = promotionMovesToSquare(game.targets, row, col);
  if (promotionMoves.length) {
    openPromotionDialog(promotionMoves);
    return;
  }

  const move = game.targets.find(move =>
    move.toRow === row && move.toCol === col && move.promotion === null
  );
  if (move) {
    if (!playMove(move)) return;
    if (online.active) sendOnlineMove(moveToUci(move));
    afterMove();
    return;
  }

  // Otherwise: select one of our own pieces, or clear the selection.
  const piece = game.position.board[row][col];
  if (piece && colorOf(piece) === myColor()) {
    game.selected = { row, col };
    game.targets = generateLegalMoves(game.position, false, { row, col });
  } else {
    clearSelection();
  }
  render();
}

// קוראת את עומק החיפוש שנבחר בתיבה ומגבילה אותו לטווח 1–20.
// כל שכבה היא חצי־מהלך אחד: תור של הלבן או תור של השחור.
function getSearchDepth() {
  const value = Math.max(1, Math.min(MAX_DEPTH, Math.floor(Number(ui.searchDepth.value) || 5)));
  ui.searchDepth.value = value;
  return value;
}

// הסבר: תור המחשב. שלבים:
//   1. בודקים שבאמת תור המחשב (המשחק לא נגמר, לא מקוון, תור השחור).
//   2. מסמנים "המחשב חושב" ומציירים את המסך — כדי שהשחקן יראה הודעה.
//   3. בעיה: החיפוש רץ על אותו "חוט" של הדף ומקפיא אותו. אם נתחיל
//      לחפש מיד — הדפדפן לא יספיק להציג את ההודעה. לכן setTimeout
//      קטן נותן לדפדפן רגע לצייר קודם.
//   4. בתוך ה-setTimeout בודקים שוב — אולי בינתיים השחקן לחץ "משחק חדש".
//   5. מריצים את findBestMove, מציגים סטטיסטיקות (עומק, עמדות, זמן),
//      משחקים את המהלך, וקוראים ל-afterMove.
function computerMove() {
  if (!isComputerTurn()) return;
  game.thinking = true;
  setStatus("המחשב חושב…");
  render();

  // The search runs on the main thread and freezes the page while it works.
  // setTimeout gives the browser a moment to show "thinking" first.
  setTimeout(() => {
    // The player may have started a new game in the meantime.
    if (!game.thinking || !isComputerTurn()) return;

    let result;
    try {
      result = findBestMove(game.position, getSearchDepth(), game.history);
    } catch {
      // אם החיפוש נכשל, משחררים את הממשק במקום להשאיר את המשחק במצב "חושב".
      game.thinking = false;
      render();
      setStatus("החישוב של המחשב נכשל. אפשר לנסות שוב.");
      return;
    }

    game.thinking = false;
    ui.depth.textContent = result.depth;
    ui.nodes.textContent = result.nodes.toLocaleString("he-IL");
    ui.elapsed.textContent = (result.timeMs / 1000).toFixed(2) + " שניות";

    const drawReason = availableDrawClaimReason();
    if (drawReason && result.score <= 0) {
      updateAnalysisBar(0);
      endGameAndRender("המחשב דרש תיקו לפי " + drawReason + ".");
      return;
    }

    // שומרים את צבע המחשב לפני המהלך, כי אחרי ביצועו תור האדם.
    const computerColor = game.position.turn;
    if (result.move && !playMove(result.move)) return;
    if (result.move) updateAnalysisBar(computerColor === "w" ? result.score : -result.score);
    afterMove();
  }, 30);
}

// ---------------------------------------------------------------------
// End of game
// סוף המשחק — זיהוי מט, פט וסוגי התיקו השונים.
// ---------------------------------------------------------------------

// ספירת הופעות בהיסטוריית המשחק באמצעות מפתח החזרה המשותף לחוקים ולמנוע.
function countPositionOccurrences(position) {
  const key = repetitionKey(position);
  const [board, turn, castling] = key.split(" ");
  let count = 0;

  for (const fen of game.history) {
    const fields = fen.split(" ", 3);
    // רוב ההיסטוריה נפסלת מיד לפי הלוח, התור או זכויות ההצרחה.
    if (fields[0] !== board || fields[1] !== turn || fields[2] !== castling) continue;
    if (repetitionKey(parseFEN(fen)) === key) count++;
  }
  return count;
}

// תיקו אחרי 50 מהלכים או שלוש חזרות ניתן לדרישה, אך אינו אוטומטי.
function availableDrawClaimReason(repetitions) {
  if (!game.started || game.finished) return null;
  if (online.active && !isOnlinePlayerTurn()) return null;
  if (game.position.halfmoveClock >= 100) return "כלל 50 המהלכים";
  if (repetitions === undefined) repetitions = countPositionOccurrences(game.position);
  if (repetitions >= 3) return "חזרה משולשת";
  return null;
}

// במשחק נגד המחשב, רק השחקן האנושי יכול להפעיל את הכפתור.
function claimableDrawReason(repetitions) {
  if (isComputerTurn()) return null;
  return availableDrawClaimReason(repetitions);
}

// הסבר: מסיימת את המשחק — מסמנת שהוא נגמר ומציגה את ההודעה.
function endGame(message) {
  game.finished = true;
  game.clock.startedAt = null;
  setStatus(message);
}

// מסיימת משחק ומעדכנת מיד את המסך במסלולים שאינם חלק מ-afterMove.
function endGameAndRender(message) {
  endGame(message);
  render();
}

// הסבר: בודקת את כל הדרכים שבהן משחק יכול להיגמר, לפי הסדר:
//   1. אין מהלכים חוקיים לשחקן שתורו:
//      • אם הוא בשח → מט! הצד השני ניצח.
//      • אם לא → פט, תיקו.
//   2. 150 חצאי-מהלכים (= 75 מהלכים מלאים) ללא הכאה או מהלך רגלי
//      → תיקו אוטומטי.
//   3. חזרה חמש פעמים על אותה עמדה → תיקו אוטומטי.
//   4. 100 חצאי-מהלכים או חזרה שלוש פעמים מאפשרים לשחקן שתורו
//      לדרוש תיקו; הם אינם מסיימים את המשחק מעצמם.
//   5. חומר לא מספיק למט → תיקו.
// כל בדיקה שמצליחה מסיימת את המשחק ויוצאת (return), כדי לא להציג
// כמה הודעות סיום.
function checkGameEnd() {
  const position = game.position;

  if (!hasLegalMove(position)) {
    return endGame(isInCheck(position)
      ? "מט! " + (position.turn === "w" ? "השחור ניצח." : "הלבן ניצח.")
      : "פט — תיקו.");
  }
  if (position.halfmoveClock >= 150) return endGame("תיקו אוטומטי לפי כלל 75 המהלכים.");

  const repetitions = countPositionOccurrences(position);
  if (repetitions >= 5) return endGame("תיקו אוטומטי בחזרה חמש פעמים.");
  if (insufficientMaterial(position.board)) return endGame("תיקו בגלל חומר לא מספיק למט.");
  return repetitions;
}

// ---------------------------------------------------------------------
// Buttons
// כפתורים — מה קורה כשלוחצים על כל אחד מהכפתורים בדף.
// ---------------------------------------------------------------------

// איפוס משותף של הלוח, ההיסטוריה, הבחירה ומצב החשיבה.
function resetGamePosition(started) {
  cancelPromotionChoice();
  game.position = parseFEN(START_FEN);
  game.history = [START_FEN];
  game.moveList = [];
  game.capturedPieces = { w: [], b: [] };
  game.captureHistory = [];
  game.thinking = false;
  game.finished = false;
  game.undoDisabledAfterFlagfall = false;
  game.started = started;
  game.clock.onlineSnapshot = null;
  clearSelection();
  clearStats();
}

// מאפסת את השעון ומתחילה משחק חדש לאחר בחירת ההגדרות.
function resetGameState() {
  resetGamePosition(true);
  game.clock.remainingMs = [game.clock.initialMs, game.clock.initialMs];
  game.clock.startedAt = game.clock.enabled ? clockNow() : null;
}

function updateSetupOptions() {
  const computerMode = ui.setupMode.value === "computer";
  ui.setupDepthRow.hidden = ui.setupColorRow.hidden = !computerMode;
}

// שומרת על הגדרות תוספת הזמן בהתאם לבחירת הזמן הכולל.
function updateSetupClockOptions() {
  const unlimited = Number(ui.setupTime.value) === 0;
  if (unlimited) ui.setupIncrement.value = "0";
  ui.setupIncrement.disabled = unlimited;
  if (!unlimited && ui.setupIncrement.value === "0") ui.setupIncrement.value = "3";
}

// בכל מצב, "משחק חדש" חוזר למסך בחירת סוג המשחק וההגדרות.
function returnToSetup() {
  // מאונליין חוזרים לברירת המחדל של משחק נגד המחשב; בשאר המצבים
  // משאירים את סוג המשחק והצבע שנבחרו כדי שיהיה קל להתחיל שוב.
  const nextMode = game.mode === "online" ? "computer" : game.mode;
  game.mode = nextMode;
  resetGamePosition(false);
  game.clock.startedAt = null;
  ui.setupMode.value = nextMode;
  ui.setupColor.value = game.playerColor;
  updateSetupOptions();
  ui.gameApp.hidden = true;
  ui.setupScreen.hidden = false;
}

// "משחק חדש" חוזר לבחירת סוג המשחק וההגדרות, גם נגד המחשב וגם בשאר המצבים.
function newGame() {
  if (online.active) leaveOnlineGame();
  returnToSetup();
}

function canUndoTurn() {
  const minimumUndoMoves = game.playerColor === "b" ? 2 : 1;
  return !game.undoDisabledAfterFlagfall && !online.active && game.mode === "computer" && !game.thinking &&
    game.position.turn === game.playerColor &&
    game.moveList.length >= minimumUndoMoves;
}

/** Takes back the player's last move and the computer's reply (computer mode only). */
// הסבר: ביטול תור זמין רק נגד המחשב. מוחקים את מהלך השחקן ואת
// תשובת המחשב, כדי להחזיר את התור אל השחקן. במשחקים נגד אדם
// הכפתור מוסתר והפונקציה מסרבת לבטל מהלך.
// הטריק היפה: כי שמרנו את כל העמדות בהיסטוריה, אין צורך "לחשב אחורה".
// פשוט מוחקים את שתי העמדות האחרונות, וטוענים את העמדה שנשארה אחרונה.
function undoTurn() {
  if (!canUndoTurn()) return;
  // כשאנחנו בשחור, משאירים את מהלך הפתיחה של המחשב על הלוח.
  const count = Math.min(2, game.moveList.length - (game.playerColor === "b" ? 1 : 0));
  if (count <= 0) return;

  // קודם רושמים את הזמן שחלף בתור האדם, כדי שביטול לא יחזיר לו זמן.
  // לאחר מכן השעון ימשיך מאותה יתרה בעמדה שאליה חזרנו.
  if (game.clock.enabled && !game.finished) {
    const remaining = clockValue(game.playerColor);
    if (remaining <= 0) {
      finishOnTime(game.playerColor);
      return;
    }
    game.clock.remainingMs[clockIndex(game.playerColor)] = remaining;
  }

  const capturesToUndo = game.captureHistory.splice(-count, count);
  for (let i = capturesToUndo.length - 1; i >= 0; i--) {
    const capture = capturesToUndo[i];
    if (capture) game.capturedPieces[capture.color].pop();
  }
  game.moveList.splice(-count, count);
  game.history.splice(-count, count);
  game.position = parseFEN(game.history[game.history.length - 1]);
  game.finished = false;
  if (game.clock.enabled) game.clock.startedAt = clockNow();
  clearSelection();
  clearStats();
  render();
}

// הסבר: כניעה. אם המחשב חושב או שהמשחק כבר נגמר — לא עושים כלום.
// במשחק מקוון — מודיעים לשרת (והוא יודיע לשני השחקנים).
// מול המחשב — פשוט מסיימים את המשחק עם הודעה.
function resign() {
  if (game.thinking || game.finished) return;
  if (expireLocalClockIfNeeded()) return;
  if (online.active) {
    resignOnlineGame();
    return;
  }

  const resigningColor = game.mode === "local" ? game.position.turn : game.playerColor;
  const winnerColor = resigningColor === "w" ? "b" : "w";
  const loser = resigningColor === "w" ? "הלבן" : "השחור";
  const winner = winnerColor === "w" ? "הלבן" : "השחור";
  const cannotMate = insufficientMaterial(game.position.board) ||
    !hasNonKingPiece(game.position.board, winnerColor);
  const message = cannotMate
    ? (game.mode === "local"
        ? loser + " נכנע — תיקו בגלל חומר לא מספיק למט."
        : "נכנעת — תיקו בגלל חומר לא מספיק למט.")
    : (game.mode === "local"
        ? loser + " נכנע — " + winner + " ניצח."
        : "נכנעת — המחשב ניצח.");
  endGameAndRender(message);
}

// הסבר: כאן "מחברים" כל כפתור לפונקציה שלו (addEventListener).
// שימו לב: על הלוח יש מאזין אחד בלבד, ולא מאזין לכל משבצת. זה נקרא
// "האצלת אירועים" (event delegation) — הלחיצה "מבעבעת" מהמשבצת אל
// הלוח, ושם onBoardClick מברר על איזו משבצת לחצו.
// כפתור ההיפוך רק משנה את flipped ומצייר מחדש את הלוח.
ui.board.addEventListener("click", onBoardClick);
for (const button of ui.promotionChoices) {
  button.addEventListener("click", () => choosePromotion(button.dataset.promotion));
}
ui.cancelPromotion.addEventListener("click", cancelPromotionChoice);
ui.promotionDialog.addEventListener("close", () => { pendingPromotionMoves = []; });
ui.newGame.addEventListener("click", newGame);
ui.undo.addEventListener("click", undoTurn);
ui.resign.addEventListener("click", resign);
function claimDraw() {
  if (expireLocalClockIfNeeded()) return;

  const reason = claimableDrawReason();
  if (!reason) return;
  if (online.active) {
    claimOnlineDraw();
    return;
  }
  endGameAndRender("תיקו נדרש לפי " + reason + ".");
}

ui.claimDraw.addEventListener("click", claimDraw);
ui.searchDepth.addEventListener("change", getSearchDepth);
ui.flip.addEventListener("click", () => {
  game.flipped = !game.flipped;
  renderBoard();
});

ui.setupMode.addEventListener("change", updateSetupOptions);

ui.setupTime.addEventListener("change", updateSetupClockOptions);

function startConfiguredGame() {
  game.mode = ui.setupMode.value;
  game.playerColor = ui.setupColor.value === "b" ? "b" : "w";
  game.clock.initialMs = Number(ui.setupTime.value) * 60 * 1000;
  game.clock.incrementMs = game.clock.initialMs ? Number(ui.setupIncrement.value) * 1000 : 0;
  game.clock.enabled = game.mode !== "online" && game.clock.initialMs > 0;
  game.flipped = game.mode === "computer" && game.playerColor === "b";

  ui.gameApp.hidden = false;
  ui.setupScreen.hidden = true;
  resetGameState();
  render();

  // אם בחרת לשחק בשחור, המחשב מתחיל במהלך הפתיחה בלבן.
  scheduleComputerMoveIfNeeded();
}

ui.startGame.addEventListener("click", startConfiguredGame);
updateSetupOptions();
updateSetupClockOptions();

render();

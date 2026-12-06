// ניסוי מבודד: הוספת בדיקת שח שקטים לשני חצאי-המהלך הראשונים של Quiescence.

"use strict";
// ================================================================
// מנגנון הלוח של V30 – ייצוג 0x88
// ================================================================
// הלוח נשמר במערך בן 128 תאים. כל שורה תופסת 16 תאים, אבל רק 8 מהם
// הם משבצות אמיתיות. בדיקה (square & 0x88) מזהה יציאה מגבולות הלוח.
// מספר משבצת מחושב כך: שורה * 16 + טור.
//
// קידוד הכלים: 0 = ריק; 1–6 = כלים לבנים; 7–12 = כלים שחורים.
// turn: 0 = לבן, 1 = שחור. מספרי הכלים מאפשרים לחשב צבע וסוג במהירות.
//
// הקובץ אחראי על מצב הלוח, יצירת מהלכים, ביצוע/ביטול מהלכים ו-hash.
// הוא אינו מחליט איזה מהלך טוב – זו אחריות קובץ מנוע החיפוש.


// עמדת הפתיחה מוגדרת פעם אחת ומשותפת לממשק ולמנוע.
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// קבועי סוגי הכלים וביטי זכויות ההצרחה. Object.freeze מונע שינוי שלהם.
const X88 = Object.freeze({
  EMPTY: 0, PAWN: 1, KNIGHT: 2, BISHOP: 3, ROOK: 4, QUEEN: 5, KING: 6,
  CASTLE_WHITE_KING: 1, CASTLE_WHITE_QUEEN: 2,
  CASTLE_BLACK_KING: 4, CASTLE_BLACK_QUEEN: 8
});
// מרחקי קפיצה בייצוג 0x88: פרש, מלך, רץ וצריח.
const KNIGHT_STEPS = [-33, -31, -18, -14, 14, 18, 31, 33];
const KING_STEPS = [-17, -16, -15, -1, 1, 15, 16, 17];
const BISHOP_STEPS = [-17, -15, 15, 17];
const ROOK_STEPS = [-16, -1, 1, 16];
const QUEEN_STEPS = [...BISHOP_STEPS, ...ROOK_STEPS];
// קידום רגלי: סדר הקידומים בקידוד המהלך הוא מלכה, צריח, רץ, פרש.
const PROMOTION_TYPE = [0, X88.QUEEN, X88.ROOK, X88.BISHOP, X88.KNIGHT];
// קוד הכלי הפנימי לפי האינדקס; indexOf משמש גם לטעינת אותיות FEN.
const PIECE_CHAR = ["", "P", "N", "B", "R", "Q", "K", "p", "n", "b", "r", "q", "k"];

// טבלת Zobrist: מספרים פסאודו-אקראיים שמאפשרים לחשב hash למצב לוח.
 // שינוי בכלי, תור, זכויות הצרחה או en-passant מעדכן את המפתח.
const ZOBRIST = (() => {
  let seed = 0x6d2b79f5;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  const pieces = new Uint32Array(128 * 13);
  for (let square = 0; square < 128; square += 1) {
    if (square & 0x88) continue;
    for (let piece = 1; piece <= 12; piece += 1) pieces[square * 13 + piece] = next();
  }
  const castling = Uint32Array.from({ length: 16 }, next);
  const enPassant = Uint32Array.from({ length: 129 }, next);
  const halfmove = Uint32Array.from({ length: 101 }, next);
  return { pieces, castling, enPassant, halfmove, side: next() };
})();

// פונקציות קטנות לפענוח קידוד כלי/מהלך ולבדיקה אם תא הוא חלק מהלוח.
function sideOf(piece) { return piece > 6 ? 1 : 0; }
function typeOf(piece) { return piece ? ((piece - 1) % 6) + 1 : 0; }
function isBoardSquare(square) { return (square & 0x88) === 0; }
// מהלך נשמר כמספר אחד: 7 ביטים למקור, 7 ליעד ו-3 לקידום.
function moveFrom(move) { return move & 0x7f; }
function moveTo(move) { return (move >>> 7) & 0x7f; }
function movePromotion(move) { return (move >>> 14) & 7; }
function encodeMove(from, to, promotion = 0) { return from | (to << 7) | (promotion << 14); }

// מחלקת מצב הלוח. כל הנתונים הדרושים לשחזור מצב משחק נשמרים כאן.
class ChessPositionX88 {
  // מקבל מחרוזת FEN, או פותח את המשחק מעמדת ההתחלה אם לא נמסרה עמדה.
  constructor(fen = START_FEN) {
    // לוח 0x88: כל תא מכיל קוד כלי, ו-0 מסמן משבצת ריקה.
    this.squares = new Uint8Array(128);
    // מצב תור וזכויות: מי משחק, הצרחות, en-passant ושעוני המשחק.
    this.turn = 0;
    this.castling = 15;
    this.epSquare = -1;
    this.halfmoveClock = 0;
    this.fullmoveNumber = 1;
    // מיקום המלכים נשמר בנפרד כדי לבדוק שח בלי לחפש אותם בכל הלוח.
    this.kingSquare = new Int16Array([116, 4]);
    this.ply = 0;
    // מחסנית אחת מספיקה: מהלך רגיל או Null משתמשים ברמת ply נפרדת.
    this.undoStack = Array.from({ length: 128 }, () => ({}));
    this.loadFEN(fen);
  }

  // טוען עמדה מתקן FEN: פריסת כלים, תור, הצרחות, en-passant ושעונים.
  // בסוף מחשב hash מלא כדי לוודא שמצב הזיכרון מתחיל עקבי.
  loadFEN(fen) {
    const fields = String(fen).trim().split(/\s+/);
    if (fields.length < 4) throw new Error("Invalid FEN");
    this.squares.fill(0);
    const ranks = fields[0].split("/");
    if (ranks.length !== 8) throw new Error("Invalid FEN board");
    this.kingSquare[0] = -1;
    this.kingSquare[1] = -1;
    for (let row = 0; row < 8; row += 1) {
      let file = 0;
      for (const char of ranks[row]) {
        if (char >= "1" && char <= "8") {
          file += Number(char);
          continue;
        }
        const piece = PIECE_CHAR.indexOf(char);
        if (piece <= 0 || file > 7) throw new Error("Invalid FEN piece placement");
        const square = row * 16 + file;
        this.squares[square] = piece;
        if (typeOf(piece) === X88.KING) this.kingSquare[sideOf(piece)] = square;
        file += 1;
      }
      if (file !== 8) throw new Error("Invalid FEN rank width");
    }
    if (this.kingSquare[0] < 0 || this.kingSquare[1] < 0) throw new Error("FEN must contain both kings");
    this.turn = fields[1] === "w" ? 0 : fields[1] === "b" ? 1 : -1;
    if (this.turn < 0) throw new Error("Invalid FEN side to move");
    this.castling = 0;
    if (fields[2] !== "-") {
      if (fields[2].includes("K")) this.castling |= 1;
      if (fields[2].includes("Q")) this.castling |= 2;
      if (fields[2].includes("k")) this.castling |= 4;
      if (fields[2].includes("q")) this.castling |= 8;
    }
    this.epSquare = -1;
    if (fields[3] !== "-") {
      const file = fields[3].charCodeAt(0) - 97;
      const rank = 8 - Number(fields[3][1]);
      if (file < 0 || file > 7 || rank < 0 || rank > 7) throw new Error("Invalid FEN en-passant square");
      this.epSquare = rank * 16 + file;
    }
    this.halfmoveClock = Math.max(0, Number(fields[4] || 0) | 0);
    this.fullmoveNumber = Math.max(1, Number(fields[5] || 1) | 0);
    this.hash = this.computeHash();
    return this;
  }

  // ממיר את מצב הלוח הנוכחי חזרה למחרוזת FEN, לצורך שמירה ובדיקות.
  toFEN() {
    const ranks = [];
    for (let row = 0; row < 8; row += 1) {
      let line = "", empty = 0;
      for (let file = 0; file < 8; file += 1) {
        const piece = this.squares[row * 16 + file];
        if (!piece) empty += 1;
        else {
          if (empty) line += empty;
          empty = 0;
          line += PIECE_CHAR[piece];
        }
      }
      if (empty) line += empty;
      ranks.push(line);
    }
    let rights = "";
    if (this.castling & 1) rights += "K";
    if (this.castling & 2) rights += "Q";
    if (this.castling & 4) rights += "k";
    if (this.castling & 8) rights += "q";
    const ep = this.epSquare < 0 ? "-" : String.fromCharCode(97 + (this.epSquare & 7)) + (8 - (this.epSquare >> 4));
    return ranks.join("/") + " " + (this.turn ? "b" : "w") + " " + (rights || "-") + " " + ep + " " + this.halfmoveClock + " " + this.fullmoveNumber;
  }

  // מחשב hash מלא מהתחלה: XOR של כל הכלים ושל נתוני המצב.
  // החישוב משמש לאתחול ולבדיקות מול העדכון המהיר שב-makeMove.
  computeHash() {
    let hash = ZOBRIST.castling[this.castling] ^ ZOBRIST.enPassant[this.epSquare + 1]
      ^ ZOBRIST.halfmove[Math.min(100, this.halfmoveClock)];
    if (this.turn) hash ^= ZOBRIST.side;
    for (let square = 0; square < 128; square += 1) {
      if (square & 0x88) { square += 7; continue; }
      const piece = this.squares[square];
      if (piece) hash ^= ZOBRIST.pieces[square * 13 + piece];
    }
    return hash >>> 0;
  }

  // מפתח לזיהוי חזרות. מסיר את רכיב שעון 50 המהלכים מה-hash,
  // כדי שאותה עמדה תזוהה גם כשהמונה התקדם.
  repetitionKey() {
    let key = this.hash ^ ZOBRIST.halfmove[Math.min(100, this.halfmoveClock)];
    // לפי חוקי השחמט, en-passant משנה את זהות העמדה רק אם אפשר לבצע אותו כחוק.
    if (this.epSquare >= 0 && !this.hasLegalEnPassantCapture()) {
      key ^= ZOBRIST.enPassant[this.epSquare + 1];
    }
    return key >>> 0;
  }

  // בודק אם קיים כלי רגלי שיכול לבצע הכאה דרך-הילוכו בלי להשאיר את המלך בשח.
  hasLegalEnPassantCapture() {
    if (this.epSquare < 0) return false;
    const side = this.turn;
    const pawn = side === 0 ? X88.PAWN : X88.PAWN + 6;
    const capturedPawn = side === 0 ? X88.PAWN + 6 : X88.PAWN;
    const direction = side === 0 ? -16 : 16;
    const fromBase = this.epSquare - direction;

    // במשבצת שמאחורי יעד ההכאה חייב להימצא הרגלי שאותו אמורים ללכוד.
    if (!isBoardSquare(fromBase) || this.squares[fromBase] !== capturedPawn) return false;

    const fromA = fromBase - 1;
    if (isBoardSquare(fromA) && this.squares[fromA] === pawn) {
      const undo = this.makeMove(encodeMove(fromA, this.epSquare));
      let legal = false;
      try { legal = !this.isInCheck(side); }
      finally { this.unmakeMove(undo); }
      if (legal) return true;
    }

    const fromB = fromBase + 1;
    if (isBoardSquare(fromB) && this.squares[fromB] === pawn) {
      const undo = this.makeMove(encodeMove(fromB, this.epSquare));
      let legal = false;
      try { legal = !this.isInCheck(side); }
      finally { this.unmakeMove(undo); }
      if (legal) return true;
    }
    return false;
  }

  // בודק אם משבצת מותקפת על ידי צד מסוים: רגלים, פרשים, מלכים,
  // ואז קרני תנועה של רצים/צריחים/מלכות עד הכלי הראשון בכל כיוון.
  isSquareAttacked(square, bySide) {
    const board = this.squares;
    const pawn = bySide === 0 ? 1 : 7;
    if (bySide === 0) {
      if (board[square + 15] === pawn || board[square + 17] === pawn) return true;
    } else if (board[square - 15] === pawn || board[square - 17] === pawn) return true;
    const knight = bySide === 0 ? 2 : 8;
    for (const step of KNIGHT_STEPS) {
      const from = square + step;
      if (isBoardSquare(from) && board[from] === knight) return true;
    }
    const king = bySide === 0 ? 6 : 12;
    for (const step of KING_STEPS) {
      const from = square + step;
      if (isBoardSquare(from) && board[from] === king) return true;
    }
    const bishop = bySide === 0 ? 3 : 9;
    const rook = bySide === 0 ? 4 : 10;
    const queen = bySide === 0 ? 5 : 11;
    for (const step of BISHOP_STEPS) {
      for (let from = square + step; isBoardSquare(from); from += step) {
        const piece = board[from];
        if (!piece) continue;
        if (piece === bishop || piece === queen) return true;
        break;
      }
    }
    for (const step of ROOK_STEPS) {
      for (let from = square + step; isBoardSquare(from); from += step) {
        const piece = board[from];
        if (!piece) continue;
        if (piece === rook || piece === queen) return true;
        break;
      }
    }
    return false;
  }

  // בודק אם המלך של side מותקף על ידי היריב.
  isInCheck(side = this.turn) {
    return this.isSquareAttacked(this.kingSquare[side], side ^ 1);
  }

  // מוסיף מהלך רגלי. בשורה האחרונה יוצר ארבע אפשרויות קידום.
  addPawnMove(moves, from, to, promotionRank) {
    if ((to >> 4) === promotionRank) {
      for (let promotion = 1; promotion <= 4; promotion += 1) moves.push(encodeMove(from, to, promotion));
    } else moves.push(encodeMove(from, to));
  }

  // יוצר מהלכים אפשריים לפי תנועת הכלים, בלי לבדוק עדיין אם המלך
  // נשאר בטוח. generateLegalMoves מבצע את בדיקת החוקיות הסופית.
  // capturesOnly=true מבקש רק לכידות וקידומים לצורך Quiescence.
  generatePseudoMoves(capturesOnly = false) {
    const moves = [];
    const board = this.squares;
    // side הוא הצד הנוכחי; enemy הוא היריב; כיוון הרגלי תלוי בצבע.
    const side = this.turn;
    const enemy = side ^ 1;
    const pawn = side === 0 ? 1 : 7;
    const pawnDirection = side === 0 ? -16 : 16;
    const startRank = side === 0 ? 6 : 1;
    const promotionRank = side === 0 ? 0 : 7;

    for (let from = 0; from < 128; from += 1) {
      if (from & 0x88) { from += 7; continue; }
      const piece = board[from];
      if (!piece || sideOf(piece) !== side) continue;
      const type = typeOf(piece);

      if (type === X88.PAWN) {
        const one = from + pawnDirection;
        if (isBoardSquare(one) && !board[one]) {
          if (!capturesOnly || (one >> 4) === promotionRank) {
            this.addPawnMove(moves, from, one, promotionRank);
          }
          const two = from + pawnDirection * 2;
          if (!capturesOnly && (from >> 4) === startRank && !board[two]) {
            moves.push(encodeMove(from, two));
          }
        }
        // שתי אלכסוניות הלכידה מטופלות באותה לולאה, כולל En Passant.
        for (let offset = -1; offset <= 1; offset += 2) {
          const to = from + pawnDirection + offset;
          if (!isBoardSquare(to)) continue;
          const target = board[to];
          if ((target && sideOf(target) === enemy) || to === this.epSquare) {
            this.addPawnMove(moves, from, to, promotionRank);
          }
        }
        continue;
      }

      const steps = type === X88.KNIGHT ? KNIGHT_STEPS : type === X88.BISHOP ? BISHOP_STEPS
        : type === X88.ROOK ? ROOK_STEPS : KING_STEPS;
      if (type === X88.BISHOP || type === X88.ROOK || type === X88.QUEEN) {
        const directions = type === X88.QUEEN ? QUEEN_STEPS : steps;
        for (const step of directions) {
          for (let to = from + step; isBoardSquare(to); to += step) {
            const target = board[to];
            if (!target) { if (!capturesOnly) moves.push(encodeMove(from, to)); }
            else {
              if (sideOf(target) === enemy) moves.push(encodeMove(from, to));
              break;
            }
          }
        }
        continue;
      }

      for (const step of steps) {
        const to = from + step;
        if (!isBoardSquare(to)) continue;
        const target = board[to];
        if (!target) { if (!capturesOnly) moves.push(encodeMove(from, to)); }
        else if (sideOf(target) === enemy) moves.push(encodeMove(from, to));
      }

      if (type === X88.KING && !capturesOnly && !this.isInCheck(side)) {
        const shortRight = side === 0 ? 1 : 4;
        const longRight = side === 0 ? 2 : 8;
        const home = side === 0 ? 116 : 4;
        const enemySide = side ^ 1;
        if ((this.castling & shortRight) && board[home + 3] === (side === 0 ? 4 : 10)
          && !board[home + 1] && !board[home + 2]
          && !this.isSquareAttacked(home + 1, enemySide) && !this.isSquareAttacked(home + 2, enemySide)) {
          moves.push(encodeMove(home, home + 2));
        }
        if ((this.castling & longRight) && board[home - 4] === (side === 0 ? 4 : 10)
          && !board[home - 1] && !board[home - 2] && !board[home - 3]
          && !this.isSquareAttacked(home - 1, enemySide) && !this.isSquareAttacked(home - 2, enemySide)) {
          moves.push(encodeMove(home, home - 2));
        }
      }
    }
    return moves;
  }

  // מבצע מהלך חוקי ומחזיר אובייקט undo שאיתו אפשר לשחזר את העמדה.
  // תוך כדי הפעולה מעדכן גם שעונים, זכויות הצרחה, kingSquare ו-hash.
  makeMove(move) {
    const from = moveFrom(move), to = moveTo(move), promotion = movePromotion(move);
    const moving = this.squares[from], side = this.turn;
    const direction = side === 0 ? -16 : 16;
    const isPawn = typeOf(moving) === X88.PAWN;
    const isCastle = typeOf(moving) === X88.KING && Math.abs(to - from) === 2;
    // ב-En Passant הרגלי נלכד במשבצת שמאחורי יעד המהלך.
    const isEnPassant = isPawn && to === this.epSquare && !this.squares[to];
    const capturedSquare = isEnPassant ? to - direction : to;
    const captured = this.squares[capturedSquare];
    // שומרים את כל המידע שמשתנה, כדי ש-unmakeMove יחזיר בדיוק את המצב הקודם.
    const undo = this.undoStack[this.ply];
    undo.from = from;
    undo.to = to;
    undo.moving = moving;
    undo.captured = captured;
    undo.capturedSquare = capturedSquare;
    undo.turn = side;
    undo.isNull = false;
    undo.castling = this.castling;
    undo.epSquare = this.epSquare;
    undo.halfmoveClock = this.halfmoveClock;
    undo.fullmoveNumber = this.fullmoveNumber;
    undo.whiteKing = this.kingSquare[0];
    undo.blackKing = this.kingSquare[1];
    undo.rookFrom = -1;
    undo.rookTo = -1;
    undo.rook = 0;
    undo.hash = this.hash;

    // מתחילים מ-hash הישן ומסירים ממנו את רכיבי המצב שישתנו.
    // בסוף יתווספו רכיבי המצב החדש; כך אין צורך לחשב hash מחדש מהלוח.
    let hash = this.hash
      ^ ZOBRIST.castling[this.castling]
      ^ ZOBRIST.enPassant[this.epSquare + 1]
      ^ ZOBRIST.halfmove[Math.min(100, this.halfmoveClock)]
      ^ ZOBRIST.pieces[from * 13 + moving];

    this.squares[from] = 0;
    if (captured) {
      hash ^= ZOBRIST.pieces[capturedSquare * 13 + captured];
      this.squares[capturedSquare] = 0;
    }
    if (isCastle) {
      undo.rookFrom = to > from ? from + 3 : from - 4;
      undo.rookTo = to > from ? from + 1 : from - 1;
      undo.rook = this.squares[undo.rookFrom];
      hash ^= ZOBRIST.pieces[undo.rookFrom * 13 + undo.rook]
        ^ ZOBRIST.pieces[undo.rookTo * 13 + undo.rook];
      this.squares[undo.rookFrom] = 0;
      this.squares[undo.rookTo] = undo.rook;
    }
    // אם הרגלי קודם, מציבים את הכלי החדש; אחרת מציבים את הכלי המקורי.
    const placed = promotion ? (side === 0 ? PROMOTION_TYPE[promotion] : PROMOTION_TYPE[promotion] + 6) : moving;
    this.squares[to] = placed;
    hash ^= ZOBRIST.pieces[to * 13 + placed];
    if (typeOf(moving) === X88.KING) {
      this.kingSquare[side] = to;
      this.castling &= side === 0 ? 12 : 3;
    }
    if (from === 116 || to === 116) this.castling &= ~3;
    if (from === 4 || to === 4) this.castling &= ~12;
    if (from === 112 || to === 112) this.castling &= ~2;
    if (from === 119 || to === 119) this.castling &= ~1;
    if (from === 0 || to === 0) this.castling &= ~8;
    if (from === 7 || to === 7) this.castling &= ~4;
    this.epSquare = isPawn && Math.abs(to - from) === 32 ? from + direction : -1;
    this.halfmoveClock = isPawn || captured ? 0 : this.halfmoveClock + 1;
    if (side === 1) this.fullmoveNumber += 1;
    this.turn ^= 1;
    hash ^= ZOBRIST.side
      ^ ZOBRIST.castling[this.castling]
      ^ ZOBRIST.enPassant[this.epSquare + 1]
      ^ ZOBRIST.halfmove[Math.min(100, this.halfmoveClock)];
    this.hash = hash >>> 0;
    this.ply += 1;
    return undo;
  }

  // מבטל מהלך רגיל או Null ומשחזר את המצב. שדות הכלים משתנים רק במהלך רגיל.
  unmakeMove(undo) {
    this.ply -= 1;
    this.hash = undo.hash;
    this.turn = undo.turn;
    this.epSquare = undo.epSquare;
    this.halfmoveClock = undo.halfmoveClock;
    this.fullmoveNumber = undo.fullmoveNumber;
    if (undo.isNull) return;
    this.castling = undo.castling;
    this.kingSquare[0] = undo.whiteKing;
    this.kingSquare[1] = undo.blackKing;
    this.squares[undo.from] = undo.moving;
    this.squares[undo.to] = 0;
    if (undo.captured) this.squares[undo.capturedSquare] = undo.captured;
    if (undo.rookFrom >= 0) {
      this.squares[undo.rookFrom] = undo.rook;
      this.squares[undo.rookTo] = 0;
    }
  }

  // מבצע "ויתור על תור" לצורך Null Move Pruning בחיפוש בלבד.
  makeNullMove() {
    const undo = this.undoStack[this.ply];
    undo.isNull = true;
    undo.turn = this.turn;
    undo.epSquare = this.epSquare;
    undo.halfmoveClock = this.halfmoveClock;
    undo.fullmoveNumber = this.fullmoveNumber;
    undo.hash = this.hash;

    let hash = this.hash
      ^ ZOBRIST.enPassant[this.epSquare + 1]
      ^ ZOBRIST.halfmove[Math.min(100, this.halfmoveClock)]
      ^ ZOBRIST.side;
    this.epSquare = -1;
    // Null Move הוא מהלך מלאכותי לחיפוש, ולכן אינו מקדם את שעוני המשחק.
    this.turn ^= 1;
    hash ^= ZOBRIST.enPassant[0]
      ^ ZOBRIST.halfmove[Math.min(100, this.halfmoveClock)];
    this.hash = hash >>> 0;
    this.ply += 1;
    return undo;
  }

  // מסנן את המהלכים המדומים: מבצע כל מהלך זמנית, בודק שהמלך
  // של הצד הנוכחי אינו בשח, מבטל את המהלך ושומר רק מהלכים חוקיים.
  generateLegalMoves(capturesOnly = false) {
    const pseudo = this.generatePseudoMoves(capturesOnly);
    const legal = [];
    const side = this.turn;
    for (const move of pseudo) {
      const undo = this.makeMove(move);
      const safe = !this.isInCheck(side);
      this.unmakeMove(undo);
      if (safe) legal.push(move);
    }
    return legal;
  }

  // Perft סופר כמה צמתים/עמדות מתקבלים אחרי depth חצאי-מהלכים.
  // זו בדיקת תקינות ליצירת מהלכים, לא מדד לחוזק המנוע.
  perft(depth) {
    if (depth === 0) return 1;
    let nodes = 0;
    for (const move of this.generateLegalMoves()) {
      const undo = this.makeMove(move);
      nodes += this.perft(depth - 1);
      this.unmakeMove(undo);
    }
    return nodes;
  }

  // ממיר מספר משבצת פנימי לשם שחמט רגיל, למשל 0x74 -> e1.
  static squareName(square) {
    return String.fromCharCode(97 + (square & 7)) + (8 - (square >> 4));
  }

  // ממיר מהלך מקודד לטקסט UCI, למשל e2e4 או e7e8q בקידום.
  static moveToUci(move) {
    const from = moveFrom(move), to = moveTo(move), promotion = movePromotion(move);
    return ChessPositionX88.squareName(from) + ChessPositionX88.squareName(to) + (promotion ? "qrbn"[promotion - 1] : "");
  }
}

// ================================================================
// מנוע החיפוש של V30 (ניסוי LMP)
// ================================================================
// הקובץ מקבל מצב לוח מ-v27-x88.js ומחפש עבורו את המהלך הטוב ביותר.
//
// מילון מושגים:
// • Negamax: גרסה מקוצרת של Minimax. מחפשים מנקודת המבט של מי שתורו,
//   ולכן ציון הילד הופך סימן כשחוזרים להורה.
// • Alpha-Beta: חוסך ענפים שכבר אי אפשר לבחור בהם.
// • TT (טבלת טרנספוזיציה): שומרת תוצאות של מצבים שכבר נותחו.
// • PVS: בודק מהלכים מאוחרים בחלון צר, ומרחיב את הבדיקה רק אם צריך.
// • LMR: מפחית עומק זמנית בחיפוש מהלכים שקטים מאוחרים.
// • LMP: מדלג בתנאים מוגבלים על חלק מהמהלכים השקטים המאוחרים.
// • Quiescence: ממשיך לבדוק רצף טקטי כדי לא להעריך עמדה לא יציבה.
// • History / Killers: מידע שעוזר לסדר מהלכים שסייעו לחיתוך בעבר.
//
// ההערות מתארות את המימוש; הן אינן משנות את התנהגות המנוע.


// פונקציות וקבועים של הלוח והמהלכים מיובאים מקובץ מנגנון הלוח.
// MATE הוא ציון מט; INF הוא גבול גדול מחוץ לטווח ההערכות הרגילות.
const MATE = 30000;
const INF = 32000;
// סוגי הרשומות בטבלת הטרנספוזיציה: תוצאה מדויקת, חסם תחתון או חסם עליון.
const TT_EXACT = 1;
const TT_LOWER = 2;
const TT_UPPER = 3;
const MAX_PLY = 128;
const MATERIAL = [0, 100, 320, 335, 500, 900, 0];

// מחזיר זמן במילישניות; performance מדויק יותר בדפדפן ו-Date הוא גיבוי.
function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

// מחלקת מנוע החיפוש. כל מופע מחזיק נתוני חיפוש וזיכרון משלו.
class ChessSearchEngineX88 {
  // timeLimitMs = זמן חשיבה מרבי; maxDepth = עומק מרבי;
  // ttCapacity = מספר הרשומות המבוקש בטבלת הטרנספוזיציה.
  constructor(timeLimitMs = 1000, maxDepth = 64, ttCapacity = 65536) {
    // פרמטרים מנורמלים כדי למנוע זמן או עומק לא תקינים.
    this.timeLimitMs = Math.max(0, Number(timeLimitMs) || 0);
    this.maxDepth = Math.max(1, Math.min(64, maxDepth | 0));
    this.ttCapacity = Math.max(1024, 2 ** Math.ceil(Math.log2(ttCapacity)));
    this.ttMask = this.ttCapacity - 1;
    // טבלת טרנספוזיציה: כל המערכים חולקים אותו index ושומרים שדה אחר.
    // ttKey מזהה מצב; ttDepth עומק; ttScore ציון; ttMove מהלך; ttBound סוג חסם.
    this.ttKey = new Uint32Array(this.ttCapacity);
    this.ttDepth = new Int16Array(this.ttCapacity);
    this.ttScore = new Int32Array(this.ttCapacity);
    this.ttMove = new Int32Array(this.ttCapacity);
    this.ttBound = new Uint8Array(this.ttCapacity);
    // שני מהלכי Killer לכל עומק: מהלכים שקטים שגרמו לחיתוך בעבר.
    this.killers = new Int32Array(MAX_PLY * 2);
    this.killers.fill(-1);
    // ניקוד History לכל צד ולכל זוג משבצות מקור/יעד; ניקוד גבוה מעלה מהלך בסדר.
    this.history = new Int16Array(2 * 128 * 128);
    // מונה צמתים לצורך מדידת החיפוש.
    this.nodes = 0;
    this.completedDepth = 0;
    this.bestMove = -1;
    this.bestScore = 0;
    // מספר הופעות של כל מצב בנתיב הנוכחי, לזיהוי חזרה משולשת בחיפוש.
    this.pathCounts = new Map();
  }

  // בודק אם הזמן נגמר. בדיקה כל 256 צמתים חוסכת קריאות שעון;
  // force=true מכריח בדיקה, למשל בתחילת עומק חדש.
  checkTime(force = false) {
    if (this.timeLimitMs && (force || (this.nodes & 255) === 0) && now() >= this.deadline) {
      throw ChessSearchEngineX88.TIMEOUT;
    }
  }

  // הערכת חומר ומיקום מנקודת המבט של השחקן שתורו לשחק.
  // ציון חיובי טוב לצד שבתורו; ציון שלילי טוב ליריב.
  evaluate(position) {
    // score צובר יתרון לבן; nonPawnMaterial קובע מתי להפעיל בונוס למלך.
    let score = 0;
    let nonPawnMaterial = 0;
    const kingSquares = [-1, -1];
    for (let square = 0; square < 128; square += 1) {
      if (square & 0x88) { square += 7; continue; }
      const piece = position.squares[square];
      if (!piece) continue;
      const side = piece > 6 ? 1 : 0;
      const type = ((piece - 1) % 6) + 1;
      const sign = side === 0 ? 1 : -1;
      const row = square >> 4;
      const file = square & 7;
      const center = 7 - Math.abs(file * 2 - 7) - Math.abs(row * 2 - 7);
      score += sign * MATERIAL[type];
      if (type !== X88.PAWN && type !== X88.KING) nonPawnMaterial += MATERIAL[type];
      if (type === X88.KNIGHT) score += sign * center * 4;
      else if (type === X88.BISHOP) score += sign * center * 2;
      else if (type === X88.PAWN) {
        const advance = side === 0 ? 6 - row : row - 1;
        score += sign * advance * 7 + sign * center;
      } else if (type === X88.KING) kingSquares[side] = square;
    }
    if (nonPawnMaterial < 2600) {
      for (let side = 0; side < 2; side += 1) {
        const square = kingSquares[side];
        if (square >= 0) {
          const center = 7 - Math.abs((square & 7) * 2 - 7)
            - Math.abs((square >> 4) * 2 - 7);
          score += (side === 0 ? 1 : -1) * center * 3;
        }
      }
    }
    return position.turn === 0 ? score : -score;
  }

  // מחזיר את הכלי שנלכד. מטפל גם ב-En Passant, שבו הכלי לא נמצא ביעד.
  capturedPiece(position, move) {
    const to = moveTo(move);
    if (position.squares[to]) return position.squares[to];
    const moving = position.squares[moveFrom(move)];
    if (((moving - 1) % 6) + 1 === X88.PAWN && to === position.epSquare) {
      return position.turn === 0 ? 7 : 1;
    }
    return 0;
  }

  // מחשב עדיפות לסדר המהלכים: מהלך TT, לכידות/קידומים, Killer ואז History.
  moveScore(position, move, ttMove, ply) {
    if (move === ttMove) return 1000000;
    const from = moveFrom(move), to = moveTo(move);
    const moving = position.squares[from];
    const promotion = movePromotion(move);
    const victim = this.capturedPiece(position, move);
    if (victim) {
      const victimValue = MATERIAL[((victim - 1) % 6) + 1];
      const attackerValue = MATERIAL[((moving - 1) % 6) + 1];
      return 50000 + victimValue * 10 - attackerValue
        + (promotion ? MATERIAL[PROMOTION_TYPE[promotion]] : 0);
    }
    if (promotion) return 60000 + MATERIAL[PROMOTION_TYPE[promotion]];
    const killerBase = ply * 2;
    if (this.killers[killerBase] === move) return 40000;
    if (this.killers[killerBase + 1] === move) return 30000;
    return this.history[(position.turn * 128 + from) * 128 + to];
  }

  // ממיין את המהלכים מהעדיפות הגבוהה לנמוכה לפני החיפוש.
  orderMoves(position, moves, ttMove, ply) {
    moves.sort((a, b) => this.moveScore(position, b, ttMove, ply)
      - this.moveScore(position, a, ttMove, ply));
    return moves;
  }

  // מתגמל מהלך שקט שגרם לחיתוך Beta: מעלה History ושומר אותו כ-Killer.
  updateQuietHistory(side, move, depth, ply) {
    const from = moveFrom(move), to = moveTo(move);
    const index = (side * 128 + from) * 128 + to;
    this.history[index] = Math.max(-16000, Math.min(16000,
      this.history[index] + depth * depth * 12));
    const base = ply * 2;
    if (this.killers[base] !== move) {
      this.killers[base + 1] = this.killers[base];
      this.killers[base] = move;
    }
  }

  // בודק אם המצב קיים בטבלת הטרנספוזיציה. מחזיר מהלך גם אם הרשומה רדודה;
  // ציון יוחזר רק כשהעומק וסוג החסם מאפשרים להשתמש בו בבטחה.
  probeTT(key, depth, alpha, beta, ply) {
    const index = key & this.ttMask;
    if (!this.ttBound[index] || this.ttKey[index] !== key) return null;
    const score = this.ttScore[index] > MATE - 1000 ? this.ttScore[index] - ply
      : this.ttScore[index] < -MATE + 1000 ? this.ttScore[index] + ply
      : this.ttScore[index];
    if (this.ttDepth[index] < depth) return { move: this.ttMove[index], score: null };
    const bound = this.ttBound[index];
    if (bound === TT_EXACT || (bound === TT_LOWER && score >= beta)
      || (bound === TT_UPPER && score <= alpha)) {
      return { move: this.ttMove[index], score };
    }
    return { move: this.ttMove[index], score: null };
  }

  // שומר תוצאת חיפוש ואת סוג החסם. ציוני מט מותאמים לפי ply,
  // כדי שהציון יישאר נכון גם אם אותו מצב מגיע ממסלול חיפוש אחר.
  storeTT(key, depth, score, alpha, beta, move, ply) {
    const index = key & this.ttMask;
    if (this.ttBound[index] && this.ttKey[index] !== key
      && this.ttDepth[index] > depth + 1) return;
    const storedScore = score > MATE - 1000 ? score + ply
      : score < -MATE + 1000 ? score - ply : score;
    this.ttKey[index] = key;
    this.ttDepth[index] = depth;
    this.ttScore[index] = storedScore;
    this.ttMove[index] = move;
    this.ttBound[index] = score <= alpha ? TT_UPPER : score >= beta ? TT_LOWER : TT_EXACT;
  }

  // מוודא שלצד שבתורו יש מספיק חומר לא-רגלי לפני ניסיון Null Move.
  hasNullMoveMaterial(position) {
    let count = 0, value = 0;
    for (let square = 0; square < 128; square += 1) {
      if (square & 0x88) { square += 7; continue; }
      const piece = position.squares[square];
      if (!piece || (piece > 6 ? 1 : 0) !== position.turn) continue;
      const type = ((piece - 1) % 6) + 1;
      if (type === X88.ROOK || type === X88.QUEEN) return true;
      if (type === X88.BISHOP || type === X88.KNIGHT) {
        count += 1;
        value += MATERIAL[type];
      }
    }
    return count >= 2 && value >= 640;
  }

  // מזהה תיקו פשוט של מלך מול מלך או מלך מול מלך וכלי קל יחיד.
  // ברוב העמדות נעצרים מיד ברגלי/צריח/מלכה או בכלי הקל השני.
  isInsufficientMaterial(position) {
    let minors = 0;
    for (let square = 0; square < 128; square += 1) {
      if (square & 0x88) { square += 7; continue; }
      const piece = position.squares[square];
      if (!piece) continue;
      const type = typeOf(piece);
      if (type === X88.PAWN || type === X88.ROOK || type === X88.QUEEN) return false;
      if (type === X88.KNIGHT || type === X88.BISHOP) {
        minors += 1;
        if (minors > 1) return false;
      }
    }
    return true;
  }

  // מוסיף מצב לנתיב החיפוש לצורך זיהוי חזרות.
  pushPath(key) {
    this.pathCounts.set(key, (this.pathCounts.get(key) || 0) + 1);
  }

  // מסיר מצב מהנתיב; מוחק אותו מהמפה כשהספירה יורדת לאפס.
  popPath(key) {
    const count = (this.pathCounts.get(key) || 1) - 1;
    if (count <= 0) this.pathCounts.delete(key);
    else this.pathCounts.set(key, count);
  }

  // חיפוש Quiescence: אחרי שהעומק הרגיל נגמר, ממשיכים לבדוק
  // לכידות וקידומים רלוונטיים עד שהעמדה יציבה או עד מגבלת qDepth.
  quiescence(position, alpha, beta, ply, qDepth = 0) {
    this.nodes += 1;
    this.checkTime();
    const inCheck = position.isInCheck();
    if (position.halfmoveClock >= 100) {
      if (!inCheck) return 0;
      return position.generateLegalMoves().length ? 0 : -MATE + ply;
    }
    if (this.isInsufficientMaterial(position)) {
      if (inCheck && !position.generateLegalMoves().length) return -MATE + ply;
      return 0;
    }
    if (ply >= MAX_PLY - 1) {
      const legal = position.generateLegalMoves();
      if (!legal.length) return inCheck ? -MATE + ply : 0;
      return this.evaluate(position);
    }

    const key = position.repetitionKey();
    if ((this.pathCounts.get(key) || 0) >= 3) {
      if (!inCheck) return 0;
      return position.generateLegalMoves().length ? 0 : -MATE + ply;
    }

    let best = -INF;
    if (!inCheck) {
      best = this.evaluate(position);
      // לפני חיתוך beta מוודאים שאין כאן פט: בפט אין מהלך חוקי והציון חייב להיות 0.
      if (best >= beta) return position.generateLegalMoves().length ? beta : 0;
      if (best > alpha) alpha = best;
      // גם במגבלת עומק Quiescence חייבים לזהות פט.
      if (qDepth >= 10) return position.generateLegalMoves().length ? best : 0;
    }

    // בשני חצאי-המהלך הראשונים של Quiescence נבדוק גם שח שקט.
    // אם המנוע נעצר בדיוק לפני איום שח, כך הוא לא יעריך עמדה כאילו היא יציבה.
    // כשהצד בשח ממשיכים לבדוק את כל ההגנות החוקיות; לאחר מכן חוזרים ללכידות וקידומים.
    const includeQuietChecks = !inCheck && qDepth < 2;
    const moves = this.orderMoves(position,
      position.generateLegalMoves(inCheck ? false : !includeQuietChecks), -1, ply);
    if (!moves.length) {
      if (inCheck) return -MATE + ply;
      return position.generateLegalMoves().length ? best : 0;
    }

    for (const move of moves) {
      const victim = this.capturedPiece(position, move);
      const gain = victim ? MATERIAL[((victim - 1) % 6) + 1] : 0;
      const isPromotion = movePromotion(move) !== 0;
      const undo = position.makeMove(move);
      let childKey = 0, pathAdded = false, score;
      try {
        const givesCheck = position.isInCheck();
        // מחוץ לשח: בודקים לכידות, קידומים, ובתחילת Quiescence גם מהלכי שח שקטים.
        if (!inCheck && !victim && !isPromotion && !(includeQuietChecks && givesCheck)) continue;
        if (!inCheck && !isPromotion && !givesCheck && best + gain + 160 < alpha) continue;
        childKey = position.repetitionKey();
        this.pushPath(childKey);
        pathAdded = true;
        score = -this.quiescence(position, -beta, -alpha, ply + 1, qDepth + 1);
      } finally {
        if (pathAdded) this.popPath(childKey);
        position.unmakeMove(undo);
      }
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    return best;
  }

  // החיפוש הראשי: Negamax + Alpha-Beta, טבלת טרנספוזיציה,
  // Null Move, סידור מהלכים, PVS, LMR ו-LMP.
  // depth = עומק שנותר; alpha/beta = חלון הציונים; ply = מרחק מהשורש.
  negamax(position, depth, alpha, beta, ply, allowNull = true, checkExtensionBudget = 1) {
    this.nodes += 1;
    this.checkTime();
    const inCheck = position.isInCheck();
    if (position.halfmoveClock >= 100) {
      if (!inCheck) return 0;
      return position.generateLegalMoves().length ? 0 : -MATE + ply;
    }
    if (this.isInsufficientMaterial(position)) {
      if (inCheck && !position.generateLegalMoves().length) return -MATE + ply;
      return 0;
    }
    if (ply >= MAX_PLY - 1) {
      const legal = position.generateLegalMoves();
      if (!legal.length) return inCheck ? -MATE + ply : 0;
      return this.evaluate(position);
    }
    // הארכת שח מוגבלת לפעם אחת ברצף ורק כשהחיפוש קרוב לאופק.
    // בצומת שאינו בשח התקציב מתאפס; כך נמנעת הרחבה בלתי מוגבלת של רצפי שח.
    let childCheckExtensionBudget = inCheck ? checkExtensionBudget : 1;
    if (inCheck && depth <= 1 && childCheckExtensionBudget > 0) {
      depth += 1;
      childCheckExtensionBudget -= 1;
    }
    // חזרה משולשת תלויה בהיסטוריית המשחק, ולכן בודקים אותה לפני טבלת הטרנספוזיציה.
    const repeated = (this.pathCounts.get(position.repetitionKey()) || 0) >= 3;
    if (repeated) {
      // מט גובר על תיקו: רק בעמדת שח צריך לוודא שאין לצד השח מהלך חוקי.
      if (!inCheck) return 0;
      const evasions = position.generateLegalMoves();
      if (!evasions.length) return -MATE + ply;
      return 0;
    }
    const key = position.hash;
    // originalAlpha נשמר כדי לקבוע איזה סוג חסם לשמור בטבלת הטרנספוזיציה.
    const originalAlpha = alpha;
    // PV node הוא צומת עם חלון רחב; בצומת כזה לא מפעילים LMP.
    const pvNode = beta - alpha > 1;
    const tt = this.probeTT(key, depth, alpha, beta, ply);
    const ttMove = tt ? tt.move : -1;
    if (tt && tt.score !== null) return tt.score;
    if (depth <= 0) return this.quiescence(position, alpha, beta, ply);

    // Null Move Pruning: מדמים ויתור על תור. אם גם כך מגיעים ל-beta,
    // לרוב אפשר לחתוך את הענף. לא מפעילים בשח, בעומק נמוך או בחוסר חומר.
    if (allowNull && depth >= 3 && !inCheck && this.hasNullMoveMaterial(position)) {
      const undo = position.makeNullMove();
      let score;
      try {
        score = -this.negamax(position, depth - 1 - (2 + Math.floor(depth / 5)),
          -beta, -beta + 1, ply + 1, false, childCheckExtensionBudget);
      } finally {
        position.unmakeMove(undo);
      }
      if (score >= beta) return beta;
    }

    // מייצרים מהלכים חוקיים. רשימה ריקה פירושה מט או פט.
    const moves = position.generateLegalMoves();
    if (!moves.length) return inCheck ? -MATE + ply : 0;
    this.orderMoves(position, moves, ttMove, ply);
    let bestScore = -INF, bestMove = moves[0];
    for (let index = 0; index < moves.length; index += 1) {
      const move = moves[index];
      const side = position.turn;
      // מהלך שקט = לא לכידה ולא קידום; רק מהלכים כאלה עשויים להיות מדולגים.
      const quiet = !this.capturedPiece(position, move) && !movePromotion(move);
      // LMP: רק בעומק 1–3, ורק למהלכים שקטים שמדורגים מאוחר.
      // סף שמרני: בעומק 1 מדלגים החל מהמהלך ה-7, בעומק 2 מה-10, ובעומק 3 מה-15.
      // סף LMP גדל עם העומק: בעומק גבוה יותר מדלגים רק מאוחר יותר.
      const lmpThreshold = depth * depth + 5;
      // מדלגים רק בצומת חיתוך, ורק אם המהלכים הקודמים לא שיפרו את alpha.
      // לא מדלגים אם כבר זוהה מצב של מט קרוב לרעת הצד המחפש.
      // LMP נשקל רק בצומת שאינו בשח ואינו PV, למהלך שקט שאינו מהלך TT,
      // אחרי שלא נמצא עד כה שיפור, ורק בעומק 1–3 ומעבר לסף.
      const movingType = typeOf(position.squares[moveFrom(move)]);
      const considerLMP = !inCheck && !pvNode && quiet && movingType !== X88.KING && move !== ttMove
        && bestScore <= originalAlpha && bestScore > -MATE + MAX_PLY
        && depth <= 3 && index >= lmpThreshold;
      const undo = position.makeMove(move);
      const childKey = position.repetitionKey();
      let score;
      let pathAdded = false;
      try {
        // בודקים אם המהלך נותן שח אחרי שבוצע זמנית.
        // מהלך כזה הוא טקטי, ולכן אסור ל-LMP לדלג עליו או ל-LMR לצמצם את עומקו.
        const givesCheck = quiet && position.isInCheck();
        if (considerLMP && !givesCheck) continue;
        this.pushPath(childKey);
        pathAdded = true;
        // LMR נשאר פעיל רק למהלכים שקטים מאוחרים שאינם מהלכי מלך או שח.
        const reduction = !inCheck && quiet && movingType !== X88.KING
          && !givesCheck && depth >= 3 && index >= 4
          ? (depth >= 5 && index >= 10 ? 2 : 1) : 0;
        if (index === 0) {
          score = -this.negamax(position, depth - 1, -beta, -alpha, ply + 1, true, childCheckExtensionBudget);
        } else {
          score = -this.negamax(position, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget);
          if (score > alpha && reduction) {
            score = -this.negamax(position, depth - 1, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget);
          }
          if (score > alpha && score < beta) {
            score = -this.negamax(position, depth - 1, -beta, -alpha, ply + 1, true, childCheckExtensionBudget);
          }
        }
      } finally {
        if (pathAdded) this.popPath(childKey);
        position.unmakeMove(undo);
      }

      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        if (quiet) this.updateQuietHistory(side, move, depth, ply);
        break;
      }
    }
    this.storeTT(key, depth, bestScore, originalAlpha, beta, bestMove, ply);
    return bestScore;
  }

  // חיפוש מהשורש: בודק את המהלכים הראשיים ומחזיר את הטוב ביותר.
  // הראשון נבדק בחלון מלא; הבאים מתחילים בחלון צר (PVS).
  searchRoot(position, rootMoves, depth) {
    let alpha = -INF, beta = INF, bestScore = -INF;
    let bestMove = rootMoves[0];
    const key = position.hash;
    for (let index = 0; index < rootMoves.length; index += 1) {
      const move = rootMoves[index];
      const undo = position.makeMove(move);
      const childKey = position.repetitionKey();
      let score;
      try {
        this.pushPath(childKey);
        if (index === 0) score = -this.negamax(position, depth - 1, -beta, -alpha, 1);
        else {
          score = -this.negamax(position, depth - 1, -alpha - 1, -alpha, 1);
          if (score > alpha && score < beta) {
            score = -this.negamax(position, depth - 1, -beta, -alpha, 1);
          }
        }
      } finally {
        this.popPath(childKey);
        position.unmakeMove(undo);
      }
      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
      if (score > alpha) alpha = score;

      // אם עומק 1 עדיין לא הושלם, שומרים בכל רגע את התוצאה הטובה
      // ביותר מבין מהלכי השורש שכבר נבדקו במלואם. אם הזמן ייגמר באמצע
      // הסבב, search() יוכל להחזיר את ההתקדמות הזו במקום מהלך שרירותי
      // מסדר היצירה המקורי. אחרי שעומק שלם הושלם, נשמרת תוצאתו.
      if (this.completedDepth === 0) {
        this.bestMove = bestMove;
        this.bestScore = bestScore;
      }
    }
    this.storeTT(key, depth, bestScore, -INF, INF, bestMove, 0);
    return { move: bestMove, score: bestScore };
  }

  // נקודת הכניסה למנוע. מריצה Iterative Deepening: עומק 1, אחריו 2 וכו'.
  // resume=true ממשיך מהעומק האחרון ושומר TT, Killer ו-History.
  // preparedRootMoves חוסך יצירה חוזרת של מהלכי השורש שכבר חושבו ב-Ponder.
  search(position, gameHistory = null, resume = false, preparedRootMoves = null) {
    this.nodes = 0;
    if (!resume) {
      this.completedDepth = 0;
      this.bestMove = -1;
      this.bestScore = 0;
    }
    this.startedAt = now();
    this.deadline = this.timeLimitMs ? this.startedAt + this.timeLimitMs : Infinity;
    // מאפסים את היסטוריית החיפוש ומזריקים את מצבי המשחק האמיתיים.
    // כך המנוע מזהה חזרה שלישית גם אם שתי ההופעות הקודמות היו לפני תחילת החיפוש.
    this.pathCounts.clear();
    const rootKey = position.repetitionKey();
    let rootAddedToPath = false;
    let rootIsLastInHistory = false;
    if (Array.isArray(gameHistory)) {
      for (let index = 0; index < gameHistory.length; index += 1) {
        const fen = gameHistory[index];
        if (typeof fen !== "string") continue;
        const historyKey = new ChessPositionX88(fen).repetitionKey();
        this.pushPath(historyKey);
        if (index === gameHistory.length - 1 && historyKey === rootKey) rootIsLastInHistory = true;
      }
    }
    // ההיסטוריה של המשחק אמורה להסתיים בעמדה הנוכחית; אם לא, מוסיפים אותה פעם אחת.
    if (!rootIsLastInHistory) {
      this.pushPath(rootKey);
      rootAddedToPath = true;
    }

    const rootMoves = preparedRootMoves || position.generateLegalMoves();
    const rootIsDraw = position.halfmoveClock >= 100
      || this.isInsufficientMaterial(position)
      || (this.pathCounts.get(rootKey) || 0) >= 3;
    if (!rootMoves.length || rootIsDraw) {
      const score = !rootMoves.length && position.isInCheck() ? -MATE : 0;
      if (rootAddedToPath) this.popPath(rootKey);
      return {
        move: -1, uci: null, score, depth: 0, nodes: this.nodes,
        timeMs: Math.round(now() - this.startedAt)
      };
    }
    if (this.bestMove < 0) this.bestMove = rootMoves[0];

    try {
      for (let depth = this.completedDepth + 1; depth <= this.maxDepth; depth += 1) {
        // מסדרים לפני בדיקת הזמן: גם אם התקציב נגמר לפני תחילת
        // החיפוש, ברירת המחדל תהיה המהלך בעל העדיפות הטקטית הגבוהה,
        // ולא בהכרח המהלך הראשון שנוצר (למשל הזזת צריח הלוך ושוב).
        this.orderMoves(position, rootMoves, this.ttMove[position.hash & this.ttMask], 0);
        if (this.completedDepth === 0) this.bestMove = rootMoves[0];
        this.checkTime(true);
        const result = this.searchRoot(position, rootMoves, depth);
        this.bestMove = result.move;
        this.bestScore = result.score;
        this.completedDepth = depth;
        if (Math.abs(result.score) >= MATE - 128) break;
      }
    } catch (error) {
      if (error !== ChessSearchEngineX88.TIMEOUT) throw error;
    } finally {
      if (rootAddedToPath) this.popPath(rootKey);
    }
    return {
      move: this.bestMove,
      uci: this.bestMove >= 0 ? ChessPositionX88.moveToUci(this.bestMove) : null,
      score: this.bestScore,
      depth: this.completedDepth,
      nodes: this.nodes,
      timeMs: Math.round(now() - this.startedAt)
    };
  }
}

ChessSearchEngineX88.TIMEOUT = Object.freeze({ timeout: true });


// ===== מנוע המחשב =====
"use strict";
// =====================================================================
// ai.js — THE COMPUTER PLAYER
// =====================================================================
// Uses the rules from chess-rules.js to look ahead and pick a move.
//
// Main ideas (each one is a function below):
//   1. evaluate()     — give a position a score (material + piece placement)
//   2. alphaBeta()    — look several moves ahead (minimax with alpha-beta pruning)
//   3. quiescence()   — follow captures and legal check evasions at the end of the search so we
//                       don't stop in the middle of an exchange
//   4. orderMoves()   — try moves with the best resulting position evaluation first
//   5. findBestMove() — iterative deepening: search depth 1, 2, 3, ... up to
//                       the maximum depth selected by the player
//
// Scores use the "negamax" convention: a score is always from the point
// of view of the side to move. Positive = good for the player whose turn it is.
// So when we look at the opponent's reply we flip the sign: -score.
// =====================================================================
//
// ---------------------------------------------------------------------
// הסבר בעברית — מבוא לקובץ
// ---------------------------------------------------------------------
// תלמידים, כאן גר "המוח" של המחשב. איך מחשב משחק שחמט? הוא לא
// "מבין" שחמט כמו בן אדם. הוא עושה שני דברים פשוטים, הרבה מאוד פעמים:
//
//   1. הערכה — נותן ציון לעמדה: כמה כלים יש לכל צד, וכמה הם ממוקמים טוב.
//   2. חיפוש — מנסה מהלך, ואז את כל התשובות של היריב, ואז את כל
//      התשובות שלו לתשובות... וכך הלאה כמה צעדים קדימה. בסוף הוא
//      בוחר את המהלך שמוביל לציון הטוב ביותר, בהנחה שהיריב תמיד
//      משחק את המהלך הכי טוב בשבילו.
//
// מוסכמת "נגהמקס" (negamax): הציון תמיד נמדד מנקודת המבט של מי
// שתורו. ציון חיובי = טוב לי. כשאני מסתכל על תשובת היריב, מה שטוב
// לו רע לי — ולכן הופכים את הסימן (מינוס). כך אפשר לכתוב פונקציה
// אחת לשני הצדדים, במקום פונקציה נפרדת ל"מקסימום" ול"מינימום".
// =====================================================================

// הסבר: ערך כל כלי ב"נקודות". רגלי = 100, ולכן פרש שווה בערך 3 רגלים,
// צריח 5, ומלכה 9. למלך ערך 0 כי הוא אף פעם לא נאכל באמת (מט מטופל בנפרד).
const PIECE_VALUES = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 };
// הסבר: ציון ענק שמייצג מט. הוא הרבה יותר גדול מכל ציון חומרי אפשרי,
// כך שמט תמיד "מנצח" כל יתרון בכלים.
const MATE_SCORE = 100000;
// הסבר: עומק החיפוש המרבי שאפשר לבחור בממשק. העומק נמדד בחצאי־מהלכים.
// ברירת המחדל בממשק נמוכה יותר, כי עומקים גדולים עלולים לדרוש חיפוש ממושך.
const MAX_DEPTH = 20;
// מונע מחיפוש ההכאות להמשיך ללא סוף ברצפי שח והתחמקויות חוזרים.
const MAX_QUIESCENCE_PLY = 32;

// ---------------------------------------------------------------------
// 1. Evaluation
// הערכה — איך נותנים ציון לעמדה בלי לחפש קדימה.
// ---------------------------------------------------------------------

/** 0 for a corner square up to 6 for the four center squares. */
// הסבר: כמה המשבצת "מרכזית"? המרכז של הלוח הוא בנקודה 3.5 (בין שורה
// 3 ל-4, ובין עמודה 3 ל-4). מחשבים את המרחק מהמרכז — בשורות ובעמודות —
// ומחסירים מ-7. כך:
//   • פינה (0,0): מרחק 3.5 + 3.5 = 7 → ציון 0.
//   • משבצת מרכזית (3,3): מרחק 0.5 + 0.5 = 1 → ציון 6.
// ככל שקרובים יותר למרכז — הציון גבוה יותר.
function centrality(row, col) {
  return 7 - (Math.abs(3.5 - row) + Math.abs(3.5 - col));
}

/** Score contributed by one piece, including its color and placement. */
// הסבר: מקבלת את הכלי עצמו (למשל "N" או "n") ואת מיקומו.
// אות גדולה מייצגת לבן ואות קטנה מייצגת שחור.
// הפונקציה מחשבת את ערך הכלי ואת בונוס המיקום, ואז מחזירה
// ציון חיובי לכלי לבן וציון שלילי לכלי שחור.
// כך אין צורך להעביר בנפרד סוג וצבע או לחשב אותם ב-evaluate().
function pieceScore(piece, row, col) {
  const type = piece.toUpperCase();
  const isWhite = piece === type;

  let score = PIECE_VALUES[type];

  if (type === "N") {
    score += centrality(row, col) * 4; // לפרש יש בונוס גדול על מרכזיות.
  } else if (type === "B") {
    score += centrality(row, col) * 2; // לרץ יש בונוס קטן יותר.
  } else if (type === "P") {
    const rowsAdvanced = isWhite ? 6 - row : row - 1;
    score += rowsAdvanced * 7 + centrality(row, col);
  }

  return isWhite ? score : -score;
}

/** Score of the position from the side to move's point of view. */
// הסבר: פונקציית ההערכה הראשית. עוברים על כל המשבצות, ולכל כלי
// pieceScore() מחשבת לכל כלי את ערכו ואת בונוס המיקום שלו,
// ומחזירה סימן חיובי ללבן ושלילי לשחור.
// כך מקבלים ציון "מנקודת המבט של הלבן" (חיובי = טוב ללבן).
// בסוף, לפי מוסכמת הנגהמקס: אם תור השחור — הופכים את הסימן, כדי
// שהציון יהיה תמיד מנקודת המבט של מי שתורו.
// בונוס לסיום שבו לצד אחד יש כלים ולצד השני נשאר רק המלך.
// המטרה: ללמד את המנוע את התוכנית הבסיסית של סיום צריח מול מלך:
// לקרב את המלך שלנו, ולדחוק את המלך היריב אל שפת הלוח.
// בודק אם רגלי הוא רגלי חופשי: אין רגלי יריב לפניו או לצדו.
function isPassedPawn(position, color, row, col) {
  const direction = color === "w" ? -1 : 1;
  for (let scanRow = row + direction; scanRow >= 0 && scanRow < 8; scanRow += direction) {
    for (let scanCol = Math.max(0, col - 1); scanCol <= Math.min(7, col + 1); scanCol++) {
      const piece = position.board[scanRow][scanCol];
      if (piece && typeOf(piece) === "P" && colorOf(piece) !== color) return false;
    }
  }
  return true;
}

// מעניק לרגלי חופשי ציון לפי ההתקדמות שלו, תמיכת המלך וסיכויי ההכתרה.
function passedPawnBonus(position, color, row, col) {
  if (!isPassedPawn(position, color, row, col)) return 0;

  const ownKing = position.kingSquares[color];
  const enemyKing = position.kingSquares[color === "w" ? "b" : "w"];
  const promotionRow = color === "w" ? 0 : 7;
  const movesToPromotion = color === "w" ? row : 7 - row;
  const kingDistanceToPawn = Math.max(
    Math.abs(ownKing.row - row),
    Math.abs(ownKing.col - col)
  );
  const enemyDistanceToPromotion = Math.max(
    Math.abs(enemyKing.row - promotionRow),
    Math.abs(enemyKing.col - col)
  );

  const rowsAdvanced = color === "w" ? 6 - row : row - 1;
  const advancementBonus = rowsAdvanced * rowsAdvanced * 4;
  const kingSupportBonus = (7 - Math.min(7, kingDistanceToPawn)) * 5;
  const promotionRaceBonus = enemyDistanceToPromotion > movesToPromotion ? 30 : 0;

  // כלי שחוסם את הדרך באותו הטור מקטין את הסיכוי שהרגלי יגיע להכתרה.
  let pathIsClear = true;
  for (let scanRow = row + (color === "w" ? -1 : 1);
       scanRow !== promotionRow + (color === "w" ? -1 : 1);
       scanRow += color === "w" ? -1 : 1) {
    if (position.board[scanRow][col]) {
      pathIsClear = false;
      break;
    }
  }

  const bonus = advancementBonus + kingSupportBonus + promotionRaceBonus;
  return pathIsClear ? bonus : Math.floor(bonus / 2);
}

// בונוס לסיום שבו לצד אחד יש כלים ולצד השני נשאר רק המלך.
// המטרה: לקרב את המלך התוקף ולדחוק את המלך המתגונן אל שפת הלוח.
function loneKingEndgameBonus(position, whiteMaterial, blackMaterial) {
  const winnerColor = whiteMaterial >= 500 && blackMaterial === 0 ? "w"
    : blackMaterial >= 500 && whiteMaterial === 0 ? "b"
    : null;
  if (!winnerColor) return 0;

  const winningKing = position.kingSquares[winnerColor];
  const defendingKing = position.kingSquares[winnerColor === "w" ? "b" : "w"];
  const kingDistance = Math.max(
    Math.abs(winningKing.row - defendingKing.row),
    Math.abs(winningKing.col - defendingKing.col)
  );
  const edgeDistance = Math.min(
    defendingKing.row,
    7 - defendingKing.row,
    defendingKing.col,
    7 - defendingKing.col
  );

  const approachBonus = (7 - kingDistance) * 12;
  const edgeBonus = (3 - Math.min(3, edgeDistance)) * 18;
  const bonus = approachBonus + edgeBonus;
  return winnerColor === "w" ? bonus : -bonus;
}

/** Score of the position from the side to move's point of view. */
// הסבר: עוברים על כל הכלים, מחשבים חומר ומיקום, ומוסיפים שני שיפורים:
//   1. רגלי חופשי מקבל בונוס על התקדמות, תמיכת המלך ומרחק ההכתרה.
//   2. בסיום מול מלך בודד, המלך התוקף מתקרב והמלך היריב נדחק לקצה.
function evaluate(position) {
  let whiteScore = 0;
  let whiteMaterial = 0;
  let blackMaterial = 0;

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const piece = position.board[row][col];
      if (!piece) continue;

      const color = colorOf(piece);
      const type = typeOf(piece);
      whiteScore += pieceScore(piece, row, col);

      if (type !== "K") {
        const value = PIECE_VALUES[type];
        if (color === "w") whiteMaterial += value;
        else blackMaterial += value;
      }

      if (type === "P") {
        const bonus = passedPawnBonus(position, color, row, col);
        whiteScore += color === "w" ? bonus : -bonus;
      }
    }
  }

  whiteScore += loneKingEndgameBonus(position, whiteMaterial, blackMaterial);
  return position.turn === "w" ? whiteScore : -whiteScore;
}

// ---------------------------------------------------------------------
// 4. Move ordering
// Try first the move with the largest static evaluation improvement.
//
// הסבר: סידור מהלכים לפי השינוי בציון שמביא כל מהלך.
// מחשבים רק את השינוי: הכלי עוזב משבצת, מגיע ליעד, ואם הייתה הכאה
// מפחיתים את ערך הכלי שנאכל. בהצרחה מזיזים גם את הצריח.
// הציון של העמדה המקורית זהה לכל המהלכים, ולכן אין צורך לחשב אותו.
// כך הסידור אינו מעתיק לוח ואינו סורק 64 משבצות עבור כל מהלך.
// הסידור משפיע על סדר הבדיקה בלבד; החיפוש המלא קובע את התוצאה.
// ---------------------------------------------------------------------

// הסבר: ציון הסידור של מהלך הוא הערכת העמדה מיד לאחר ביצועו,
// מנקודת המבט של השחקן שביצע את המהלך.
// evaluate() מסתכלת מנקודת המבט של הצד שתורו בעמדה החדשה (היריב),
// ולכן מכפילים במינוס 1 כדי להפוך לנקודת המבט שלנו.
function moveOrderScore(position, move) {
  const board = position.board;
  const { fromRow, fromCol, toRow, toCol, promotion } = move;
  const piece = board[fromRow][fromCol];
  const type = typeOf(piece);
  let delta = -pieceScore(piece, fromRow, fromCol);

  const captured = board[toRow][toCol];
  if (captured) {
    delta -= pieceScore(captured, toRow, toCol);
  } else if (type === "P" && fromCol !== toCol) {
    // הכאה דרך הילוכו: הרגלי שנאכל נמצא לצד משבצת הנחיתה.
    const enPassantPawn = board[fromRow][toCol];
    if (enPassantPawn) delta -= pieceScore(enPassantPawn, fromRow, toCol);
  }

  const movedPiece = promotion
    ? (position.turn === "w" ? promotion : promotion.toLowerCase())
    : piece;
  delta += pieceScore(movedPiece, toRow, toCol);

  if (type === "K" && Math.abs(toCol - fromCol) === 2) {
    const rookFromCol = toCol === 6 ? 7 : 0;
    const rookToCol = toCol === 6 ? 5 : 3;
    const rook = board[fromRow][rookFromCol];
    delta -= pieceScore(rook, fromRow, rookFromCol);
    delta += pieceScore(rook, fromRow, rookToCol);
  }

  return position.turn === "w" ? delta : -delta;
}

// הסבר: ממיינת את רשימת המהלכים מהציון הגבוה לנמוך:
//   1. map — שומרים לכל מהלך גם את ציון הסידור שלו.
//   2. sort — המהלך עם הציון הגבוה ביותר עובר לראש הרשימה.
//   3. map — מחזירים רק את המהלכים, בלי ציון העזר.
// את הציון מחשבים פעם אחת לכל מהלך, ולא בכל השוואת מיון.
function orderMoves(position, moves) {
  if (moves.length < 2) return moves;
  return moves
    .map(move => ({ move, score: moveOrderScore(position, move) }))
    .sort((a, b) => b.score - a.score)
    .map(item => item.move);
}

// בונה מונה חזרות מתוך ההיסטוריה האמיתית של המשחק.
function createSearchState(position, history = []) {
  const positionCounts = new Map();

  if (Array.isArray(history)) {
    for (const fen of history) {
      if (typeof fen !== "string" || !fen.trim()) continue;
      try {
        const key = repetitionKey(parseFEN(fen));
        positionCounts.set(key, (positionCounts.get(key) || 0) + 1);
      } catch (error) {
        // מתעלמים מרשומת FEN פגומה; שאר ההיסטוריה עדיין שימושית.
      }
    }
  }

  const currentKey = repetitionKey(position);
  if (!positionCounts.has(currentKey)) positionCounts.set(currentKey, 1);

  return { nodes: 0, positionCounts, maxPly: 0 };
}

// מוסיף עמדה למסלול החיפוש ומחזיר את הספירה לקדמותה ביציאה מהענף.
function withSearchPosition(position, search, searchFunction) {
  const key = repetitionKey(position);
  const previousCount = search.positionCounts.get(key) || 0;
  search.positionCounts.set(key, previousCount + 1);

  try {
    return searchFunction(key);
  } finally {
    if (previousCount) search.positionCounts.set(key, previousCount);
    else search.positionCounts.delete(key);
  }
}

function searchRepetitionCount(search, key) {
  return search.positionCounts.get(key) || 0;
}

// חמש הופעות הן תיקו אוטומטי; שלוש הופעות מאפשרות לדרוש תיקו.
function isSearchDraw(position, search, key) {
  return position.halfmoveClock >= 150 ||
    insufficientMaterial(position.board) ||
    searchRepetitionCount(search, key) >= 5;
}

function canClaimSearchDraw(position, search, key) {
  return position.halfmoveClock >= 100 ||
    searchRepetitionCount(search, key) >= 3;
}

// ---------------------------------------------------------------------
// 3. Quiescence search — only captures, until the position is "quiet".
// חיפוש "שקט" — ממשיכים לבדוק רק הכאות, עד שהעמדה נרגעת.
// ---------------------------------------------------------------------

// הסבר: למה צריך את זה? דמיינו שהחיפוש נעצר בדיוק אחרי שהמלכה שלנו
// אכלה רגלי. הציון ייראה מצוין — אבל אולי בתור הבא היריב אוכל את
// המלכה! זו "בעיית האופק": המחשב לא רואה מה שקורה מעבר לעומק שלו.
// הפתרון: בסוף החיפוש הרגיל, ממשיכים לבדוק רק הכאות, עד שאין יותר
// הכאות מעניינות — ורק אז סומכים על פונקציית ההערכה.
//
// "עמידה במקום" (stand pat): לשחקן תמיד מותר לא להכות. לכן הציון
// הנוכחי הוא "רצפה" — הוא לפחות יכול לקבל אותו.
//   • אם הציון הזה כבר גבוה מ-beta — היריב לא ייתן לנו להגיע לכאן,
//     אז אפשר לעצור מיד.
//   • אם הוא טוב מ-alpha — מעדכנים את alpha.
// אחר כך מנסים כל הכאה (מסודרות — הטובות קודם), ובודקים רקורסיבית
// מה קורה אחריה, עם היפוך סימן והיפוך החלון (-beta, -alpha) לפי נגהמקס.
function quiescence(position, alpha, beta, ply, search, qPly, positionKey) {
  search.nodes++;

  const key = positionKey;
  const canClaimDraw = canClaimSearchDraw(position, search, key);
  const inCheck = isInCheck(position);
  let moves;

  if (inCheck) {
    // בשח חייבים לבדוק את כל ההתחמקויות החוקיות, גם מהלכים שקטים.
    moves = orderMoves(position, generateLegalMoves(position));
    if (moves.length === 0) return -(MATE_SCORE - ply);
  }

  // מט נבדק לפני תיקו אוטומטי, כדי שמט לא יהפוך בטעות לתיקו.
  if (isSearchDraw(position, search, key)) return 0;

  // גם חזרה שלישית מאפשרת לשחקן לבחור בתיקו, אפילו כשהוא בשח.
  if (canClaimDraw && alpha < 0) alpha = 0;
  if (alpha >= beta) return alpha;

  // גבול בטיחות לחיפוש השקט. בשח בודקים את כל ההתחמקויות החוקיות.
  if (qPly >= MAX_QUIESCENCE_PLY) {
    if (!inCheck) {
      return hasLegalMove(position)
        ? Math.max(evaluate(position), canClaimDraw ? 0 : -Infinity)
        : 0;
    }

    let bestScore = canClaimDraw ? 0 : -Infinity;
    for (const move of moves) {
      const child = move.nextPosition;
      let score;

      if (!hasLegalMove(child)) {
        score = isInCheck(child) ? MATE_SCORE - (ply + 1) : 0;
      } else {
        const childKey = repetitionKey(child);
        const childRepetitions = searchRepetitionCount(search, childKey) + 1;
        if (child.halfmoveClock >= 150 || childRepetitions >= 5 ||
            insufficientMaterial(child.board)) {
          score = 0;
        } else {
          const childScore = evaluate(child);
          const childCanClaim = child.halfmoveClock >= 100 || childRepetitions >= 3;
          score = -(childCanClaim ? Math.max(0, childScore) : childScore);
        }
      }

      if (score > bestScore) bestScore = score;
    }
    return bestScore;
  }

  if (!inCheck) {
    // Stand pat: אפשר להעריך את העמדה בלי לבצע הכאה, ולכלול אפשרות תיקו.
    const standPat = Math.max(evaluate(position), canClaimDraw ? 0 : -Infinity);
    if (standPat >= beta) {
      // גם בחיתוך מוקדם צריך לוודא שזו לא עמדת פט.
      return hasLegalMove(position) ? standPat : 0;
    }
    if (standPat > alpha) alpha = standPat;

    // ללא שח בודקים רק הכאות והכתרות.
    moves = orderMoves(position, generateLegalMoves(position, true));
    if (moves.length === 0 && !hasLegalMove(position)) return 0;
  }

  for (const move of moves) {
    const child = move.nextPosition;
    const score = -withSearchPosition(child, search, childKey =>
      quiescence(child, -beta, -alpha, ply + 1, search, qPly + 1, childKey)
    );
    if (score >= beta) return score;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

// ---------------------------------------------------------------------
// 2. Alpha-beta search (negamax form)
//   depth = how many more half-moves to look ahead
//   alpha = the best score we are already guaranteed elsewhere
//   beta  = the best score the opponent will allow us
//   If a move reaches beta, the opponent will avoid this line anyway,
//   so we can stop searching it ("beta cut-off").
//   ply   = distance from the root, used to prefer faster checkmates
// ---------------------------------------------------------------------

// הסבר: זה לב המחשב — חיפוש אלפא-בטא. נבין אותו בעזרת דוגמה:
//
// נניח שבדקתי מהלך A ומצאתי שהוא מבטיח לי ציון 5 (זה alpha — "הכי טוב
// שכבר מובטח לי"). עכשיו אני בודק מהלך B, ומגלה שליריב יש תשובה
// שמורידה אותי ל-3. האם אני צריך לבדוק את שאר התשובות של היריב
// למהלך B? לא! כבר ברור ש-B גרוע מ-A, כי היריב יכול להוריד אותי
// לפחות ל-3. אז מפסיקים לבדוק את B — זה "גיזום" (חיתוך).
//
// beta הוא הצד השני: "הכי טוב שהיריב יסכים לתת לי". אם מצאתי מהלך
// שנותן לי יותר מ-beta — היריב פשוט לא ייכנס לקו הזה, אז אין טעם
// להמשיך לחפש בו (beta cut-off).
//
// שלבי הפונקציה:
//   1. אם העומק הגיע ל-0 — עוברים ל-quiescence(), שסופרת את הצומת בעצמה.
//   2. אחרת סופרים כאן צומת רגיל פעם אחת בלבד.
//   3. אם אין מהלכים חוקיים: אם אנחנו בשח — זה מט (ציון נוראי);
//      אחרת — פט (תיקו, ציון 0).
//      שימו לב ל-(MATE_SCORE - ply): מט קרוב (ply קטן) גרוע יותר
//      מאשר מט רחוק. כך המחשב מעדיף לתת מט מהר ולדחות מט נגדו.
//   4. אחרי 75 מהלכים בלי הכאה או מהלך רגלי — תיקו אוטומטי;
//      אחרי 50 מהלכים אפשר לדרוש תיקו, ולכן ציון 0 נשאר אפשרות.
//   5. לכל מהלך (מסודר): משחקים אותו, קוראים לעצמנו רקורסיבית עם
//      עומק קטן ב-1, הופכים סימן, ומעדכנים את הציון הטוב ביותר ואת
//      alpha. אם alpha הגיע ל-beta — חותכים (break).
function alphaBeta(position, alpha, beta, ply, search, positionKey) {
  const key = positionKey;

  // maxPly הוא גבול החיפוש הרגיל; אחריו ממשיכים ב-quiescence.
  if (ply >= search.maxPly) return quiescence(position, alpha, beta, ply, search, 0, key);

  search.nodes++;

  const moves = generateLegalMoves(position);
  if (moves.length === 0) {
    // No legal moves: checkmate (very bad for us) or stalemate (draw).
    return isInCheck(position) ? -(MATE_SCORE - ply) : 0;
  }
  if (isSearchDraw(position, search, key)) return 0;

  // תיקו בחזרה שלישית או לפי כלל 50 המהלכים הוא אפשרות בחירה, לא חובה.
  const canClaimDraw = canClaimSearchDraw(position, search, key);
  let bestScore = canClaimDraw ? 0 : -Infinity;
  if (canClaimDraw && alpha < 0) alpha = 0;
  if (alpha >= beta) return alpha;

  for (const move of orderMoves(position, moves)) {
    const child = move.nextPosition;
    const score = -withSearchPosition(child, search, childKey =>
      alphaBeta(child, -beta, -alpha, ply + 1, search, childKey)
    );
    if (score > bestScore) bestScore = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break; // beta cut-off
  }
  return bestScore;
}

/** Searches every root move to `depth` and returns the best one. */
// הסבר: "השורש" הוא העמדה הנוכחית על הלוח. הפונקציה הזו דומה מאוד
// ל-alphaBeta, אבל עם הבדל חשוב: היא צריכה לזכור לא רק את הציון
// הטוב ביותר, אלא גם *איזה מהלך* הוביל אליו — כי זה המהלך שהמחשב
// באמת ישחק.
// לכל מהלך אפשרי: משחקים אותו, מחפשים לעומק depth-1, הופכים סימן.
// אם הציון הכי טוב עד עכשיו — זוכרים גם את הציון וגם את המהלך.
// בשורש אין beta (אין "יריב" מעלינו שמגביל), ולכן beta הוא אינסוף.
function searchRoot(position, rootMoves, search) {
  const key = repetitionKey(position);
  let alpha = canClaimSearchDraw(position, search, key) ? 0 : -Infinity;
  let bestMove = rootMoves[0];

  for (const move of rootMoves) {
    const child = move.nextPosition;
    const score = -withSearchPosition(child, search, childKey =>
      alphaBeta(child, -Infinity, -alpha, 1, search, childKey)
    );

    if (score > alpha) {
      alpha = score;
      bestMove = move;
    }
  }

  return { move: bestMove, score: alpha };
}

// ---------------------------------------------------------------------
// 5. Iterative deepening — the function the game calls.
// העמקה הדרגתית — הפונקציה שהמשחק קורא לה כשהוא רוצה מהלך מהמחשב.
// ---------------------------------------------------------------------

/**
 * Finds a move by searching to the requested maximum depth (in half-moves).
 * Returns { move, score, depth, nodes, timeMs }; timeMs is measurement only.
 */
// הסבר: "העמקה הדרגתית": מחפשים לעומק 1, אחר כך 2, אחר כך 3,
// וכן הלאה עד לעומק שהשחקן בחר. בכל שלב שומרים את התשובה המלאה
// של העומק האחרון. כאן אין מגבלת זמן; עומק גדול יותר עשוי לדרוש
// הרבה יותר זמן חישוב.
//
// "אבל זה בזבוז — אנחנו מחפשים שוב ושוב!" — לא ממש. כל עומק לוקח
// בדרך כלל הרבה יותר מהקודם, ולכן העמקים הקודמים הם חלק קטן יחסית
// מהחיפוש הכולל. סדר המהלכים בכל עומק נקבע לפי השינוי בהערכת העמדה.
//
// עוד פרטים:
//   • אם אין מהלכים חוקיים בכלל — מחזירים move: null.
//   • אם מצאנו מט כפוי — אין טעם לחפש עמוק יותר, עוצרים.
// בסוף מחזירים את המהלך, העומק שהושלם, מספר העמדות שנבדקו ומשך החיפוש.
function findBestMove(position, maxDepth, history = []) {
  // מתקנים את הקלט לטווח המותר ושומרים על עומק שלם.
  const targetDepth = Math.max(1, Math.min(MAX_DEPTH, Math.floor(Number(maxDepth) || 5)));
  const startTime = Date.now();
  const search = createSearchState(position, history);
  const rootKey = repetitionKey(position);

  let rootMoves = orderMoves(position, generateLegalMoves(position));
  if (rootMoves.length === 0 || isSearchDraw(position, search, rootKey)) {
    return { move: null, score: 0, depth: 0, nodes: 0, timeMs: 0 };
  }

  let bestMove = rootMoves[0];
  let bestScore = 0;
  let completedDepth = 0;

  // מעמיקים בהדרגה; maxPly מגדיר את מספר חצאי-המהלכים מהשורש.
  for (let depth = 1; depth <= targetDepth; depth++) {
    search.maxPly = depth;
    const result = searchRoot(position, rootMoves, search);
    bestMove = result.move;
    bestScore = result.score;
    completedDepth = depth;

    // המהלך המוביל מהעומק הקודם נבדק ראשון בעומק הבא.
    rootMoves = [bestMove, ...rootMoves.filter(move => move !== bestMove)];

    // אם נמצא מט כפוי, אין צורך להמשיך לחפש.
    if (Math.abs(result.score) > MATE_SCORE - 1000) break;
  }

  // הזמן נמדד ומוצג למשתמש, אך אינו משפיע על משך החיפוש.
  return { move: bestMove, score: bestScore, depth: completedDepth, nodes: search.nodes, timeMs: Date.now() - startTime };
}

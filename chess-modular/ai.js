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
//   4. orderMoves()   — rank moves with a fast estimate; use full evaluation in lone-king endings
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

// Minimum number of king moves between two squares on an empty board.
function kingMoveDistance(rowA, colA, rowB, colB) {
  return Math.max(Math.abs(rowA - rowB), Math.abs(colA - colB));
}

/** Score contributed by one piece, including its color and placement. */
// הסבר: מקבלת את הכלי עצמו (למשל "N" או "n") ואת מיקומו.
// אות גדולה מייצגת לבן ואות קטנה מייצגת שחור.
// הפונקציה מחשבת את ערך הכלי ואת בונוס המיקום, ואז מחזירה
// ציון חיובי לכלי לבן וציון שלילי לכלי שחור.
// כך אין צורך להעביר בנפרד סוג וצבע או לחשב אותם ב-evaluate().
function pieceScore(piece, row, col, type = typeOf(piece)) {
  const isWhite = piece === type;

  let score = PIECE_VALUES[type];

  if (type === "N" || type === "B") {
    score += centrality(row, col) * (type === "N" ? 4 : 2);
  } else if (type === "P") {
    const rowsAdvanced = isWhite ? 6 - row : row - 1;
    score += rowsAdvanced * 7 + centrality(row, col);
  }

  return isWhite ? score : -score;
}

/** Adds a signed bonus for a passed pawn based on its progress and king support. */
// הסבר: הפונקציה נותנת בונוס לרגלי חופשי — רגלי שאין מולו רגלי יריב
// באותו טור או באחד משני הטורים הסמוכים.
// תוך כדי סריקה בודקים גם אם הדרך להכתרה חסומה בכלי אחר.
// ככל שהרגלי מתקדם, המלך שלו קרוב אליו והמלך היריב רחוק מההכתרה,
// כך הבונוס גדל. אם הדרך חסומה, הבונוס מצטמצם למחצית.
function passedPawnBonus(position, isWhite, row, col) {
  const direction = isWhite ? -1 : 1;
  const promotionRow = isWhite ? 0 : 7;
  const enemyPawn = isWhite ? "p" : "P";
  let pathIsClear = true;

  for (let scanRow = row + direction; scanRow >= 0 && scanRow < 8; scanRow += direction) {
    const scan = position.board[scanRow];
    if (scan[col - 1] === enemyPawn ||
        scan[col] === enemyPawn || scan[col + 1] === enemyPawn) return 0;
    if (scan[col]) pathIsClear = false;
  }

  const ownKing = position.kingSquares[isWhite ? "w" : "b"];
  const enemyKing = position.kingSquares[isWhite ? "b" : "w"];
  const movesToPromotion = Math.abs(row - promotionRow);
  const kingDistanceToPawn = kingMoveDistance(ownKing.row, ownKing.col, row, col);
  const enemyDistanceToPromotion = kingMoveDistance(enemyKing.row, enemyKing.col, promotionRow, col);

  const rowsAdvanced = 6 - movesToPromotion;
  const advancementBonus = rowsAdvanced * rowsAdvanced * 4;
  const kingSupportBonus = (7 - kingDistanceToPawn) * 5;
  const promotionRaceBonus = enemyDistanceToPromotion > movesToPromotion ? 30 : 0;
  const bonus = advancementBonus + kingSupportBonus + promotionRaceBonus;
  return (pathIsClear ? bonus : Math.floor(bonus / 2)) * (isWhite ? 1 : -1);
}

// בונוס לסיום שבו לצד אחד יש לפחות חומר בשווי צריח ולצד השני נשאר רק המלך.
// המטרה: לקרב את המלך התוקף ולדחוק את המלך המתגונן אל שפת הלוח.
function loneKingEndgameBonus(position, whiteMaterial, blackMaterial) {
  const winnerColor = whiteMaterial >= PIECE_VALUES.R && blackMaterial === 0 ? "w"
    : blackMaterial >= PIECE_VALUES.R && whiteMaterial === 0 ? "b"
    : null;
  if (!winnerColor) return 0;

  const winningKing = position.kingSquares[winnerColor];
  const defendingKing = position.kingSquares[opponent(winnerColor)];
  const kingDistance = kingMoveDistance(winningKing.row, winningKing.col, defendingKing.row, defendingKing.col);
  const edgeDistance = Math.min(
    defendingKing.row,
    7 - defendingKing.row,
    defendingKing.col,
    7 - defendingKing.col
  );

  const approachBonus = (7 - kingDistance) * 12;
  const edgeBonus = (3 - edgeDistance) * 18;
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

      const type = typeOf(piece);
      const isWhite = piece === type;
      whiteScore += pieceScore(piece, row, col, type);

      const value = PIECE_VALUES[type];
      if (isWhite) whiteMaterial += value;
      else blackMaterial += value;

      if (type === "P") {
        whiteScore += passedPawnBonus(position, isWhite, row, col);
      }
    }
  }

  whiteScore += loneKingEndgameBonus(position, whiteMaterial, blackMaterial);
  return position.turn === "w" ? whiteScore : -whiteScore;
}

// ---------------------------------------------------------------------
// 4. Move ordering
// Fast incremental move ordering; lone-king endings use full child-position evaluation.
//
// הסבר: סידור מהלכים לפי השינוי בציון שמביא כל מהלך.
// מחשבים רק את השינוי: הכלי עוזב משבצת, מגיע ליעד, ואם הייתה הכאה
// מפחיתים את ערך הכלי שנאכל. בהצרחה מזיזים גם את הצריח.
// הציון של העמדה המקורית זהה לכל המהלכים, ולכן אין צורך לחשב אותו.
// כך הסידור אינו מעתיק לוח ואינו סורק 64 משבצות עבור כל מהלך.
// הסידור משפיע על סדר הבדיקה בלבד; החיפוש המלא קובע את התוצאה.
// ---------------------------------------------------------------------

// בודקים פעם אחת בתחילת החיפוש אם אחד הצדדים נשאר עם מלך בלבד.
// במצב כזה בונוס הסיום של evaluate() עשוי להשתנות מאוד בעקבות מהלך,
// ולכן כדאי למיין לפי ההערכה המלאה במקום לפי שינוי חומר ומיקום בלבד.
function hasLoneKingEndgameMaterial(position) {
  let whiteMaterial = 0;
  let blackMaterial = 0;

  for (const row of position.board) {
    for (const piece of row) {
      if (!piece) continue;
      const value = PIECE_VALUES[typeOf(piece)];
      if (piece === piece.toUpperCase()) whiteMaterial += value;
      else blackMaterial += value;
    }
  }

  return (whiteMaterial >= PIECE_VALUES.R && blackMaterial === 0) ||
    (blackMaterial >= PIECE_VALUES.R && whiteMaterial === 0);
}

// הסבר: זהו ציון מהיר ומשוער לשינוי בחומר ובמיקום של הכלים שהמהלך נוגע בהם.
// הוא אינו מחשב מחדש בונוסים שמשפיעים על כל הלוח, כמו רגלי חופשי.
// לכן הוא משמש ברוב העמדות; בסיום מול מלך בודד משתמשים ב-evaluate() המלאה.
function moveOrderScore(position, move) {
  const board = position.board;
  const { fromRow, fromCol, toRow, toCol, promotion } = move;
  const piece = board[fromRow][fromCol];
  const type = typeOf(piece);
  let delta = -pieceScore(piece, fromRow, fromCol, type);

  const captured = board[toRow][toCol];
  if (captured) {
    delta -= pieceScore(captured, toRow, toCol);
  } else if (type === "P" && fromCol !== toCol) {
    // הכאה דרך הילוכו: הרגלי שנאכל נמצא לצד משבצת הנחיתה.
    delta -= pieceScore(board[fromRow][toCol], fromRow, toCol);
  }

  const movedPiece = promotion
    ? (position.turn === "w" ? promotion : promotion.toLowerCase())
    : piece;
  delta += pieceScore(movedPiece, toRow, toCol, promotion || type);

  if (type === "K" && Math.abs(toCol - fromCol) === 2) {
    const [rookFromCol, rookToCol] = CASTLING_ROOK_COLUMNS[toCol];
    const rook = board[fromRow][rookFromCol];
    delta -= pieceScore(rook, fromRow, rookFromCol);
    delta += pieceScore(rook, fromRow, rookToCol);
  }

  return position.turn === "w" ? delta : -delta;
}

// הסבר: שומרת לכל מהלך את ציונו פעם אחת, ממיינת, ומחזירה רק את המהלכים.
// בסידור המהיר הציון הוא מנקודת המבט של השחקן שתורו ולכן ממיינים מהגבוה לנמוך.
// בהערכה המלאה הציון מנקודת מבט היריב, ולכן ממיינים מהנמוך לגבוה.
function orderMoves(position, moves, useFullEvaluation = false) {
  if (moves.length < 2) return moves;

  if (useFullEvaluation) {
    // evaluate() מסתכלת מנקודת המבט של מי שתורו אחרי המהלך (היריב).
    // לכן הציון הנמוך ביותר הוא הטוב ביותר לשחקן שעומד לבצע את המהלך.
    return moves
      .map(move => ({ move, score: evaluate(move.nextPosition) }))
      .sort((a, b) => a.score - b.score)
      .map(item => item.move);
  }

  return moves
    .map(move => ({ move, score: moveOrderScore(position, move) }))
    .sort((a, b) => b.score - a.score)
    .map(item => item.move);
}

// בונה מונה חזרות מתוך ההיסטוריה האמיתית של המשחק.
function createSearchState(position, history) {
  const positionCounts = new Map();

  for (const fen of history) {
    const key = repetitionKey(parseFEN(fen));
    positionCounts.set(key, (positionCounts.get(key) || 0) + 1);
  }

  const currentKey = repetitionKey(position);
  positionCounts.set(currentKey, positionCounts.get(currentKey) || 1);

  return { nodes: 0, positionCounts, rootKey: currentKey };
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

// חמש הופעות הן תיקו אוטומטי; שלוש הופעות מאפשרות לדרוש תיקו.
function isSearchDraw(position, search, key) {
  return position.halfmoveClock >= 150 ||
    insufficientMaterial(position.board) ||
    search.positionCounts.get(key) >= 5;
}

function canClaimSearchDraw(position, search, key) {
  return position.halfmoveClock >= 100 ||
    search.positionCounts.get(key) >= 3;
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

  const canClaimDraw = canClaimSearchDraw(position, search, positionKey);
  const drawScore = canClaimDraw ? 0 : -Infinity;
  const inCheck = isInCheck(position);
  let moves;

  if (inCheck) {
    // בשח חייבים לבדוק את כל ההתחמקויות החוקיות, גם מהלכים שקטים.
    moves = generateLegalMoves(position);
    if (moves.length === 0) return -(MATE_SCORE - ply);
  }

  // מט נבדק לפני תיקו אוטומטי, כדי שמט לא יהפוך בטעות לתיקו.
  if (isSearchDraw(position, search, positionKey)) return 0;
  if (inCheck) moves = orderMoves(position, moves, search.useFullMoveOrdering);

  // גם חזרה שלישית מאפשרת לשחקן לבחור בתיקו, אפילו כשהוא בשח.
  if (canClaimDraw && alpha < 0) alpha = 0;
  if (alpha >= beta) return alpha;

  // גבול בטיחות לחיפוש השקט. בשח בודקים את כל ההתחמקויות החוקיות.
  if (qPly >= MAX_QUIESCENCE_PLY) {
    if (!inCheck) {
      return hasLegalMove(position)
        ? Math.max(evaluate(position), drawScore)
        : 0;
    }

    let bestScore = drawScore;
    for (const move of moves) {
      const child = move.nextPosition;
      let score;

      if (!hasLegalMove(child)) {
        score = isInCheck(child) ? MATE_SCORE - (ply + 1) : 0;
      } else {
        score = withSearchPosition(child, search, childKey => {
          if (isSearchDraw(child, search, childKey)) return 0;
          const childScore = evaluate(child);
          return -(canClaimSearchDraw(child, search, childKey)
            ? Math.max(0, childScore)
            : childScore);
        });
      }

      if (score > bestScore) bestScore = score;
    }
    return bestScore;
  }

  if (!inCheck) {
    // Stand pat: אפשר להעריך את העמדה בלי לבצע הכאה, ולכלול אפשרות תיקו.
    const standPat = Math.max(evaluate(position), drawScore);
    if (standPat >= beta) {
      // גם בחיתוך מוקדם צריך לוודא שזו לא עמדת פט.
      return hasLegalMove(position) ? standPat : 0;
    }
    if (standPat > alpha) alpha = standPat;

    // ללא שח בודקים רק הכאות והכתרות.
    moves = orderMoves(position, generateLegalMoves(position, true), search.useFullMoveOrdering);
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
  // maxPly הוא גבול החיפוש הרגיל; אחריו ממשיכים ב-quiescence.
  if (ply >= search.maxPly) return quiescence(position, alpha, beta, ply, search, 0, positionKey);

  search.nodes++;

  const moves = generateLegalMoves(position);
  if (moves.length === 0) {
    // No legal moves: checkmate (very bad for us) or stalemate (draw).
    return isInCheck(position) ? -(MATE_SCORE - ply) : 0;
  }
  if (isSearchDraw(position, search, positionKey)) return 0;

  // תיקו בחזרה שלישית או לפי כלל 50 המהלכים הוא אפשרות בחירה, לא חובה.
  const canClaimDraw = canClaimSearchDraw(position, search, positionKey);
  let bestScore = canClaimDraw ? 0 : -Infinity;
  if (canClaimDraw && alpha < 0) alpha = 0;
  if (alpha >= beta) return alpha;

  for (const move of orderMoves(position, moves, search.useFullMoveOrdering)) {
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
  let alpha = canClaimSearchDraw(position, search, search.rootKey) ? 0 : -Infinity;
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
// מהחיפוש הכולל. ברוב העמדות סדר המהלכים נקבע לפי הערכה מהירה; מול מלך בודד — לפי הערכה מלאה.
//
// עוד פרטים:
//   • אם אין מהלכים חוקיים בכלל — מחזירים move: null.
//   • אם מצאנו מט כפוי — אין טעם לחפש עמוק יותר, עוצרים.
// בסוף מחזירים את המהלך, העומק שהושלם, מספר העמדות שנבדקו ומשך החיפוש.
function findBestMove(position, maxDepth, history) {
  // עומק החיפוש כבר נבדק במסך ההגדרות לפני הקריאה לכאן.
  const startTime = performance.now();
  const search = createSearchState(position, history);
  search.useFullMoveOrdering = hasLoneKingEndgameMaterial(position);

  let rootMoves = generateLegalMoves(position);
  if (rootMoves.length === 0 || isSearchDraw(position, search, search.rootKey)) {
    const score = rootMoves.length === 0 && isInCheck(position) ? -MATE_SCORE : 0;
    return { move: null, score, depth: 0, nodes: 0, timeMs: 0 };
  }
  rootMoves = orderMoves(position, rootMoves, search.useFullMoveOrdering);

  let bestMove = rootMoves[0];
  let bestScore = 0;
  let completedDepth = 0;

  // מעמיקים בהדרגה; maxPly מגדיר את מספר חצאי-המהלכים מהשורש.
  for (let depth = 1; depth <= maxDepth; depth++) {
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
  return { move: bestMove, score: bestScore, depth: completedDepth, nodes: search.nodes, timeMs: performance.now() - startTime };
}

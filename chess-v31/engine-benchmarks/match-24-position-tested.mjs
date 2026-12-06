import fs from 'node:fs';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { performance } from 'node:perf_hooks';

const args = process.argv.slice(2);
const htmlPath = args[0], stockfishPath = args[1], outputDir = args[2];
if (!htmlPath || !stockfishPath || !outputDir) {
  console.error('Usage: node match-24.mjs <V31.html> <stockfish> <output-directory>');
  process.exit(2);
}
const MOVE_TIME_MS = Number(process.env.MOVE_TIME_MS || 5000);
const JUDGE_DEPTH = Number(process.env.JUDGE_DEPTH || 15);
const OPENING_PLIES = Number(process.env.OPENING_PLIES || 8);
const OPENING_SEED_OFFSET = Number(process.env.OPENING_SEED_OFFSET || 0);
const GAME_COUNT = 24, PAIRS = 12, MAX_PLIES = 200;
if (!Number.isInteger(MOVE_TIME_MS) || MOVE_TIME_MS < 100 || MOVE_TIME_MS > 60000) throw new Error('MOVE_TIME_MS must be 100–60000');
if (!Number.isInteger(JUDGE_DEPTH) || JUDGE_DEPTH < 1 || JUDGE_DEPTH > 40) throw new Error('JUDGE_DEPTH must be 1–40');
if (!Number.isInteger(OPENING_PLIES) || OPENING_PLIES < 2 || OPENING_PLIES > 20 || OPENING_PLIES % 2) throw new Error('OPENING_PLIES must be an even number from 2 to 20');
if (!Number.isInteger(OPENING_SEED_OFFSET) || OPENING_SEED_OFFSET < 0) throw new Error('OPENING_SEED_OFFSET must be a non-negative integer');

const html = fs.readFileSync(htmlPath, 'utf8');
const scriptMatch = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('Could not extract #engine-source from V31');
const baselineSource = scriptMatch[1];

function patchCandidate(source, name) {
  function replaceOnce(text, oldText, newText, label) {
    const count=text.split(oldText).length-1;
    if(count!==1) throw new Error(name+": expected exactly one "+label+" anchor, found "+count);
    return text.replace(oldText,newText);
  }

  if (name === "root-ordering") {
    source = replaceOnce(source,
      "this.pathCounts = new Map();",
      "this.pathCounts = new Map();\\n    this.rootScoreHistory = new Map();\\n    this.currentRootScores = new Map();",
      "root iteration score memory");
    const rootStart = source.indexOf("  searchRoot(position, rootMoves, depth) {");
    const searchStart = source.indexOf("  search(position", rootStart);
    if (rootStart < 0 || searchStart < 0) throw new Error("Could not isolate searchRoot");
    let root = source.slice(rootStart, searchStart);
    root = replaceOnce(root, "const key = position.hash;",
      "const key = position.hash;\\n    this.currentRootScores = new Map();", "root score map");
    root = replaceOnce(root, "if (score > bestScore) {",
      "this.currentRootScores.set(move, score);\\n      if (score > bestScore) {", "record root scores");
    source = source.slice(0, rootStart) + root + source.slice(searchStart);
    const orderLine = "this.orderMoves(position, rootMoves, this.ttMove[position.hash & this.ttMask], 0);";
    const orderReplacement = [
      orderLine,
      "        // Order root moves by scores from the previous completed iteration.",
      "        if (this.rootScoreHistory.size) {",
      "          const previousScores = this.rootScoreHistory;",
      "          rootMoves.sort((a, b) => {",
      "            const scoreA = previousScores.get(a), scoreB = previousScores.get(b);",
      "            if (scoreA === undefined) return scoreB === undefined ? 0 : 1;",
      "            if (scoreB === undefined) return -1;",
      "            return scoreB - scoreA;",
      "          });",
      "        }"
    ].join("\\n");
    source = replaceOnce(source, orderLine, orderReplacement, "root iteration reordering");
    const resultLine = "const result = this.searchRoot(position, rootMoves, depth);";
    source = replaceOnce(source, resultLine,
      resultLine + "\\n        this.rootScoreHistory = new Map(this.currentRootScores);",
      "save completed root iteration scores");
    return source;
  }
  if (name === "lmp-plus-8" || name === "lmp-plus-11") {
    const amount = name === "lmp-plus-8" ? 8 : 11;
    return replaceOnce(source, "const lmpThreshold = depth * depth + 5;",
      "const lmpThreshold = depth * depth + " + amount + ";", "LMP threshold");
  }
  if (name === "no-lmp") {
    const oldLmp = "const considerLMP = !inCheck && !pvNode && quiet && movingType !== X88.KING && move !== ttMove\\n        && bestScore <= originalAlpha && bestScore > -MATE + MAX_PLY\\n        && depth <= 3 && index >= lmpThreshold;";
    return replaceOnce(source, oldLmp, "const considerLMP = false;", "disable LMP");
  }
  if (name === "lmr-delay-index-6") {
    const oldReduction = "const reduction = !inCheck && quiet && movingType !== X88.KING\\n          && !givesCheck && depth >= 3 && index >= 4\\n          ? (depth >= 5 && index >= 10 ? 2 : 1) : 0;";
    const nextReduction = "const reduction = !inCheck && quiet && movingType !== X88.KING\\n          && !givesCheck && depth >= 3 && index >= 6\\n          ? (depth >= 5 && index >= 10 ? 2 : 1) : 0;";
    return replaceOnce(source, oldReduction, nextReduction, "LMR start index");
  }
  if (name === "lmr-cap-one-ply") {
    const oldReduction = "const reduction = !inCheck && quiet && movingType !== X88.KING\\n          && !givesCheck && depth >= 3 && index >= 4\\n          ? (depth >= 5 && index >= 10 ? 2 : 1) : 0;";
    const nextReduction = "const reduction = !inCheck && quiet && movingType !== X88.KING\\n          && !givesCheck && depth >= 3 && index >= 4\\n          ? 1 : 0;";
    return replaceOnce(source, oldReduction, nextReduction, "LMR cap one ply");
  }
  if (name === "lmr-delay6-cap-one") {
    const oldReduction = "const reduction = !inCheck && quiet && movingType !== X88.KING\\n          && !givesCheck && depth >= 3 && index >= 4\\n          ? (depth >= 5 && index >= 10 ? 2 : 1) : 0;";
    const nextReduction = "const reduction = !inCheck && quiet && movingType !== X88.KING\\n          && !givesCheck && depth >= 3 && index >= 6\\n          ? 1 : 0;";
    return replaceOnce(source, oldReduction, nextReduction, "LMR combined conservative variant");
  }
  if (name === "no-lmr") {
    const oldReduction = "const reduction = !inCheck && quiet && movingType !== X88.KING\\n          && !givesCheck && depth >= 3 && index >= 4\\n          ? (depth >= 5 && index >= 10 ? 2 : 1) : 0;";
    return replaceOnce(source, oldReduction, "const reduction = 0;", "disable LMR");
  }
  if (name === "no-null") {
    return replaceOnce(source,
      "if (allowNull && depth >= 3 && !inCheck && this.hasNullMoveMaterial(position)) {",
      "if (false) {", "disable Null Move Pruning");
  }
  if (name === "king-safety-25") {
    const evalEnd = "    return position.turn === 0 ? score : -score;";
    const patch = [
      "    // Experimental king-zone safety: 25 cp per attacked adjacent square.",
      "    if (nonPawnMaterial >= 1500) {",
      "      for (let side = 0; side < 2; side += 1) {",
      "        const kingSquare = kingSquares[side];",
      "        let attackedKingZoneSquares = 0;",
      "        for (const step of KING_STEPS) {",
      "          const target = kingSquare + step;",
      "          if (isBoardSquare(target) && position.isSquareAttacked(target, side ^ 1)) {",
      "            attackedKingZoneSquares += 1;",
      "          }",
      "        }",
      "        score += (side === 0 ? -1 : 1) * attackedKingZoneSquares * 25;",
      "      }",
      "    }",
      evalEnd
    ].join("\\n");
    return replaceOnce(source, evalEnd, patch, "king-safety evaluation");
  }

  if(name==="probcut") {
    const insertion=[
      "    // ProbCut: בודק כמה הכאות מבטיחות בחיפוש קצר לפני החיפוש המלא.",
      "    // אם גם החיפוש המקוצר עובר את הסף בבירור, אפשר לחתוך את הענף.",
      "    if (!pvNode && !inCheck && depth >= 4 && beta < MATE - MAX_PLY) {",
      "      const probBeta = Math.min(INF - 1, beta + 180);",
      "      const probMoves = position.generateLegalMoves(true);",
      "      this.orderMoves(position, probMoves, ttMove, ply);",
      "      let testedProbMoves = 0;",
      "      for (const probMove of probMoves) {",
      "        if (!this.capturedPiece(position, probMove)) continue;",
      "        if (testedProbMoves >= 4) break;",
      "        testedProbMoves += 1;",
      "        const probUndo = position.makeMove(probMove);",
      "        const probKey = position.repetitionKey();",
      "        let probScore = -INF;",
      "        let probPathAdded = false;",
      "        try {",
      "          this.pushPath(probKey);",
      "          probPathAdded = true;",
      "          probScore = -this.negamax(position, Math.max(0, depth - 4), -probBeta, -probBeta + 1,",
      "            ply + 1, true, childCheckExtensionBudget);",
      "        } finally {",
      "          if (probPathAdded) this.popPath(probKey);",
      "          position.unmakeMove(probUndo);",
      "        }",
      "        if (probScore >= probBeta) {",
      "          this.storeTT(key, depth, probScore, originalAlpha, beta, probMove, ply);",
      "          return probScore;",
      "        }",
      "      }",
      "    }",
      ""
    ].join("\n");
    return replaceOnce(source,
      "    // מייצרים מהלכים חוקיים. רשימה ריקה פירושה מט או פט.",
      insertion+"    // מייצרים מהלכים חוקיים. רשימה ריקה פירושה מט או פט.",
      "ProbCut insertion");
  }
  if(name==="continuation-capture-history") {
    source=replaceOnce(source,
      "    this.history = new Int16Array(2 * 128 * 128);",
      "    this.history = new Int16Array(2 * 128 * 128);\n"+
      "    // היסטוריית הכאות לפי צד, כלי תוקף, יעד וכלי שנלכד.\n"+
      "    this.captureHistory = new Int16Array(2 * 7 * 128 * 7);\n"+
      "    // טבלת המשך קומפקטית: צמד המהלך הקודם והמהלך הנוכחי.\n"+
      "    this.continuationHistory = new Int16Array(1 << 16);\n"+
      "    this.previousMoves = new Int32Array(MAX_PLY);\n"+
      "    this.previousMoves.fill(-1);","history arrays");
    source=replaceOnce(source,
      "  moveScore(position, move, ttMove, ply) {",
      `  continuationIndex(previousMove, move) {
    if (previousMove < 0) return -1;
    const previous = moveFrom(previousMove) * 128 + moveTo(previousMove);
    const current = moveFrom(move) * 128 + moveTo(move);
    return (Math.imul(previous ^ 0x9e37, 0x85ebca6b)
      ^ Math.imul(current, 0xc2b2ae35)) & (this.continuationHistory.length - 1);
  }

  captureHistoryIndex(position, move) {
    const victim = this.capturedPiece(position, move);
    if (!victim) return -1;
    const moving = position.squares[moveFrom(move)];
    return (((position.turn * 7 + typeOf(moving)) * 128 + moveTo(move)) * 7
      + typeOf(victim));
  }

  moveScore(position, move, ttMove, ply) {`,"history helper insertion");
    source=replaceOnce(source,
      "      return 50000 + victimValue * 10 - attackerValue\n        + (promotion ? MATERIAL[PROMOTION_TYPE[promotion]] : 0);",
      `      const captureIndex = this.captureHistoryIndex(position, move);
      const captureBonus = captureIndex >= 0 ? this.captureHistory[captureIndex] : 0;
      return 50000 + victimValue * 10 - attackerValue + captureBonus
        + (promotion ? MATERIAL[PROMOTION_TYPE[promotion]] : 0);`,"capture ordering");
    source=replaceOnce(source,
      "    return this.history[(position.turn * 128 + from) * 128 + to];",
      `    const historyScore = this.history[(position.turn * 128 + from) * 128 + to];
    const continuationIndex = this.continuationIndex(this.previousMoves[ply], move);
    return historyScore + (continuationIndex >= 0
      ? this.continuationHistory[continuationIndex] : 0);`,"quiet ordering");
    source=replaceOnce(source,
      "    this.history[index] = Math.max(-16000, Math.min(16000,\n      this.history[index] + depth * depth * 12));",
      `    this.history[index] = Math.max(-16000, Math.min(16000,
      this.history[index] + depth * depth * 12));
    const continuationIndex = this.continuationIndex(this.previousMoves[ply], move);
    if (continuationIndex >= 0) {
      this.continuationHistory[continuationIndex] = Math.max(-16000, Math.min(16000,
        this.continuationHistory[continuationIndex] + depth * depth * 8));
    }`,"continuation update");
    source=replaceOnce(source,
      "  // בודק אם המצב קיים בטבלת הטרנספוזיציה.",
      `  updateCaptureHistory(position, move, depth) {
    const index = this.captureHistoryIndex(position, move);
    if (index < 0) return;
    this.captureHistory[index] = Math.max(-16000, Math.min(16000,
      this.captureHistory[index] + depth * depth * 8));
  }

  // בודק אם המצב קיים בטבלת הטרנספוזיציה.`,"capture history update method");
    source=replaceOnce(source,
      "        this.pushPath(childKey);\n        if (index === 0) score = -this.negamax(position, depth - 1, -beta, -alpha, 1);",
      "        this.pushPath(childKey);\n        this.previousMoves[1] = move;\n        if (index === 0) score = -this.negamax(position, depth - 1, -beta, -alpha, 1);","root previous move");
    source=replaceOnce(source,
      "        this.pushPath(childKey);\n        pathAdded = true;\n        // בודקים אם המהלך נותן שח אחרי שבוצע זמנית.",
      "        this.pushPath(childKey);\n        pathAdded = true;\n        this.previousMoves[ply + 1] = move;\n        // בודקים אם המהלך נותן שח אחרי שבוצע זמנית.","negamax previous move");
    source=replaceOnce(source,
      "        this.pushPath(childKey);\n        pathAdded = true;\n        score = -this.quiescence(position, -beta, -alpha, ply + 1, qDepth + 1);",
      "        this.pushPath(childKey);\n        pathAdded = true;\n        this.previousMoves[ply + 1] = move;\n        score = -this.quiescence(position, -beta, -alpha, ply + 1, qDepth + 1);","quiescence previous move");
    source=replaceOnce(source,
      "        if (quiet) this.updateQuietHistory(side, move, depth, ply);\n        break;",
      "        if (quiet) this.updateQuietHistory(side, move, depth, ply);\n        else this.updateCaptureHistory(position, move, depth);\n        break;","capture history cutoff update");
    return source;
  }
  if(name==="singular-extensions") {
    const singularBlock=`    this.orderMoves(position, moves, ttMove, ply);
    let singularMove = -1;
    const singularIndex = key & this.ttMask;
    // אם מהלך ה-TT בולט ויש לו חסם תחתון עמוק, בודקים אם החלופות נכשלות.
    if (!inCheck && depth >= 5 && ttMove !== -1
      && this.ttDepth[singularIndex] >= depth - 1
      && this.ttBound[singularIndex] === TT_LOWER
      && Math.abs(this.ttScore[singularIndex]) < MATE - MAX_PLY) {
      const singularBeta = this.ttScore[singularIndex] - 80;
      let isSingular = true;
      for (const testMove of moves) {
        if (testMove === ttMove) continue;
        const testUndo = position.makeMove(testMove);
        const testKey = position.repetitionKey();
        let testPathAdded = false;
        let testScore = -INF;
        try {
          this.pushPath(testKey);
          testPathAdded = true;
          testScore = -this.negamax(position, Math.max(0, depth - 2),
            -singularBeta, -singularBeta + 1, ply + 1, true, childCheckExtensionBudget);
        } finally {
          if (testPathAdded) this.popPath(testKey);
          position.unmakeMove(testUndo);
        }
        if (testScore >= singularBeta) {
          isSingular = false;
          break;
        }
      }
      if (isSingular) singularMove = ttMove;
    }
    let bestScore = -INF, bestMove = moves[0];
    for (let index = 0; index < moves.length; index += 1) {
      const move = moves[index];
      const side = position.turn;
      // מהלך שקט = לא לכידה ולא קידום; רק מהלכים כאלה עשויים להיות מדולגים.
      const quiet = !this.capturedPiece(position, move) && !movePromotion(move);
      const extension = move === singularMove ? 1 : 0;
      const childDepth = depth - 1 + extension;`;
    source=replaceOnce(source,
      "    this.orderMoves(position, moves, ttMove, ply);\n    let bestScore = -INF, bestMove = moves[0];\n    for (let index = 0; index < moves.length; index += 1) {\n      const move = moves[index];\n      const side = position.turn;\n      // מהלך שקט = לא לכידה ולא קידום; רק מהלכים כאלה עשויים להיות מדולגים.\n      const quiet = !this.capturedPiece(position, move) && !movePromotion(move);",
      singularBlock,"singular extension block");
    source=replaceOnce(source,
      `        if (index === 0) {
          score = -this.negamax(position, depth - 1, -beta, -alpha, ply + 1, true, childCheckExtensionBudget);
        } else {
          score = -this.negamax(position, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget);
          if (score > alpha && reduction) {
            score = -this.negamax(position, depth - 1, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget);
          }
          if (score > alpha && score < beta) {
            score = -this.negamax(position, depth - 1, -beta, -alpha, ply + 1, true, childCheckExtensionBudget);
          }
        }`,
      `        if (index === 0) {
          score = -this.negamax(position, childDepth, -beta, -alpha, ply + 1, true, childCheckExtensionBudget);
        } else {
          score = -this.negamax(position, childDepth - reduction, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget);
          if (score > alpha && reduction) {
            score = -this.negamax(position, childDepth, -alpha - 1, -alpha, ply + 1, true, childCheckExtensionBudget);
          }
          if (score > alpha && score < beta) {
            score = -this.negamax(position, childDepth, -beta, -alpha, ply + 1, true, childCheckExtensionBudget);
          }
        }`,"singular child depth");
    return source;
  }
  if(name==="correction-history") {
    source=replaceOnce(source,
      "    this.history = new Int16Array(2 * 128 * 128);",
      "    this.history = new Int16Array(2 * 128 * 128);\n"+
      "    // תיקון נלמד קטן להטיות חוזרות בהערכה הסטטית.\n"+
      "    this.evalCorrection = new Int16Array(1 << 14);","correction table");
    source=replaceOnce(source,
      "    return position.turn === 0 ? score : -score;",
      `    const correctionIndex = (position.hash ^ (position.hash >>> 16))
      & (this.evalCorrection.length - 1);
    return (position.turn === 0 ? score : -score)
      + this.evalCorrection[correctionIndex] / 16;`,"corrected evaluation");
    source=replaceOnce(source,
      "    if (depth <= 0) return this.quiescence(position, alpha, beta, ply);\n\n    // Null Move Pruning:",
      "    if (depth <= 0) return this.quiescence(position, alpha, beta, ply);\n"+
      "    const staticEval = inCheck ? 0 : this.evaluate(position);\n\n"+
      "    // Null Move Pruning:","static evaluation capture");
    source=replaceOnce(source,
      "    this.storeTT(key, depth, bestScore, originalAlpha, beta, bestMove, ply);\n    return bestScore;",
      `    // לומדים תיקון רק מתוצאה שאינה חסם, כדי לא ללמוד מציונים חלקיים.
    if (!inCheck && depth >= 2 && bestScore > originalAlpha && bestScore < beta
      && Math.abs(bestScore) < MATE - MAX_PLY && Math.abs(staticEval) < MATE - MAX_PLY) {
      const correctionIndex = (key ^ (key >>> 16)) & (this.evalCorrection.length - 1);
      const error = Math.max(-400, Math.min(400, bestScore - staticEval));
      const target = error * 16;
      const oldCorrection = this.evalCorrection[correctionIndex];
      this.evalCorrection[correctionIndex] = Math.max(-6000, Math.min(6000,
        oldCorrection + Math.trunc((target - oldCorrection) / 16)));
    }
    this.storeTT(key, depth, bestScore, originalAlpha, beta, bestMove, ply);
    return bestScore;`,"correction learning");
    return source;
  }
  if(name==="see-pruning") {
    source=replaceOnce(source,
      "  moveScore(position, move, ttMove, ply) {",
      `  staticExchangeEval(position, move) {
    const from = moveFrom(move), to = moveTo(move), promotion = movePromotion(move);
    const moving = position.squares[from], side = position.turn;
    const victim = this.capturedPiece(position, move);
    if (!victim && !promotion) return 0;
    const board = position.squares.slice();
    let capturedSquare = to;
    if (!board[to] && typeOf(moving) === X88.PAWN && to === position.epSquare) {
      capturedSquare = to - (side === 0 ? -16 : 16);
    }
    const promotedPiece = promotion
      ? (side === 0 ? PROMOTION_TYPE[promotion] : PROMOTION_TYPE[promotion] + 6)
      : moving;
    const gain = [ (victim ? MATERIAL[typeOf(victim)] : 0)
      + (promotion ? MATERIAL[typeOf(promotedPiece)] - MATERIAL[X88.PAWN] : 0) ];
    board[from] = 0;
    board[capturedSquare] = 0;
    board[to] = promotedPiece;

    const attacksTarget = (square, piece) => {
      const type = typeOf(piece), attackerSide = sideOf(piece);
      const dr = (to >> 4) - (square >> 4);
      const df = (to & 7) - (square & 7);
      const adr = Math.abs(dr), adf = Math.abs(df);
      if (type === X88.PAWN) return attackerSide === 0
        ? dr === -1 && adf === 1 : dr === 1 && adf === 1;
      if (type === X88.KNIGHT) return (adr === 2 && adf === 1) || (adr === 1 && adf === 2);
      if (type === X88.KING) return Math.max(adr, adf) === 1;
      const diagonal = adr === adf && adr > 0;
      const straight = (dr === 0) !== (df === 0);
      if (type === X88.BISHOP && !diagonal) return false;
      if (type === X88.ROOK && !straight) return false;
      if (type === X88.QUEEN && !diagonal && !straight) return false;
      if (type !== X88.BISHOP && type !== X88.ROOK && type !== X88.QUEEN) return false;
      const step = Math.sign(dr) * 16 + Math.sign(df);
      for (let sq = square + step; sq !== to; sq += step) {
        if (board[sq]) return false;
      }
      return true;
    };

    let sideToMove = side ^ 1;
    let depth = 0;
    let occupantValue = MATERIAL[typeOf(promotedPiece)];
    while (depth < 30) {
      let attackerSquare = -1, attackerValue = Infinity;
      for (let square = 0; square < 128; square += 1) {
        if (square & 0x88) { square += 7; continue; }
        const piece = board[square];
        if (!piece || sideOf(piece) !== sideToMove || !attacksTarget(square, piece)) continue;
        const type = typeOf(piece);
        if (type === X88.KING) continue; // סינון שמרני: לא מניחים שמלך רשאי להיכנס למשבצת מותקפת.
        const value = MATERIAL[type];
        if (value < attackerValue) {
          attackerValue = value;
          attackerSquare = square;
        }
      }
      if (attackerSquare < 0) break;
      const attacker = board[attackerSquare];
      const promotes = typeOf(attacker) === X88.PAWN
        && ((sideToMove === 0 && (to >> 4) === 0) || (sideToMove === 1 && (to >> 4) === 7));
      const placedAttacker = promotes ? (sideToMove === 0 ? X88.QUEEN : X88.QUEEN + 6) : attacker;
      depth += 1;
      gain[depth] = occupantValue - gain[depth - 1]
        + (promotes ? MATERIAL[X88.QUEEN] - MATERIAL[X88.PAWN] : 0);
      board[to] = placedAttacker;
      board[attackerSquare] = 0;
      occupantValue = MATERIAL[typeOf(placedAttacker)];
      sideToMove ^= 1;
    }
    while (depth > 0) {
      gain[depth - 1] = -Math.max(-gain[depth - 1], gain[depth]);
      depth -= 1;
    }
    return gain[0];
  }

  moveScore(position, move, ttMove, ply) {`,"SEE method insertion");
    source=replaceOnce(source,
      "      const isPromotion = movePromotion(move) !== 0;\n      const undo = position.makeMove(move);",
      "      const isPromotion = movePromotion(move) !== 0;\n"+
      "      const seeScore = victim && !inCheck ? this.staticExchangeEval(position, move) : 0;\n"+
      "      const undo = position.makeMove(move);","quiescence SEE score");
    source=replaceOnce(source,
      "        const givesCheck = position.isInCheck();\n        if (!inCheck && !isPromotion && !givesCheck && best + gain + 160 < alpha) continue;",
      "        const givesCheck = position.isInCheck();\n"+
      "        if (!inCheck && !isPromotion && !givesCheck\n"+
      "          && (best + gain + 160 < alpha || seeScore < -120)) continue;","quiescence SEE pruning");
    source=replaceOnce(source,
      "      const quiet = !this.capturedPiece(position, move) && !movePromotion(move);\n      // LMP:",
      "      const quiet = !this.capturedPiece(position, move) && !movePromotion(move);\n"+
      "      const seePrune = !inCheck && !pvNode && depth <= 5 && !quiet\n"+
      "        && !movePromotion(move) && this.staticExchangeEval(position, move) < -100;\n"+
      "      // LMP:","main SEE pruning flag");
    source=replaceOnce(source,
      "        const givesCheck = quiet && position.isInCheck();\n        if (considerLMP && !givesCheck) continue;",
      "        const givesCheck = (quiet || seePrune) && position.isInCheck();\n"+
      "        if (considerLMP && !givesCheck) continue;\n"+
      "        if (seePrune && !givesCheck) continue;","main SEE pruning check");
    return source;
  }
  throw new Error("Unknown candidate: "+name);
}
function loadEngine(source, label) {
  const context = vm.createContext({
    console, performance, Date, Math, Map, Set, Object, Array, Number,
    String, Boolean, Error, Infinity, NaN
  });
  vm.runInContext(source + '\n;globalThis.__bench = { ChessPositionX88, ChessSearchEngineX88 };', context,
    { timeout: 10000, filename: label + '.js' });
  return context.__bench;
}
const baseline = loadEngine(baselineSource, 'V31-baseline');
const candidateName = process.env.CANDIDATE || 'probcut';
const candidateSource = patchCandidate(baselineSource, candidateName);
const candidate = loadEngine(candidateSource, 'V31-' + candidateName);
console.log('Verified candidate: ' + candidateName + ' patch applied; V31 source is unchanged.');

function makeRng(seed) {
  let state = seed >>> 0;
  return function() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function generateOpenings(PositionClass) {
  const openings = [];
  for (let index = 1; index <= PAIRS; index++) {
    const seed = OPENING_SEED_OFFSET + index;
    const position = new PositionClass();
    const random = makeRng(seed * 7919 + 20261204);
    for (let ply = 0; ply < OPENING_PLIES; ply++) {
      const legal = position.generateLegalMoves();
      if (!legal.length) break;
      position.makeMove(legal[Math.floor(random() * legal.length)]);
    }
    openings.push({ id: 'opening-' + String(seed).padStart(2, '0'), fen: position.toFEN() });
  }
  return openings;
}

class Stockfish {
  constructor(binary) {
    this.proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.lines = readline.createInterface({ input: this.proc.stdout });
    this.waiters = [];
    this.lastInfo = null;
    this.lines.on('line', line => {
      if (line.startsWith('info ')) {
        const depthMatch = line.match(/\bdepth (\d+)/);
        const scoreMatch = line.match(/\bscore (cp|mate) (-?\d+)/);
        if (depthMatch && scoreMatch && !/\b(lowerbound|upperbound)\b/.test(line)) {
          const depth = Number(depthMatch[1]);
          if (!this.lastInfo || depth >= this.lastInfo.depth) {
            this.lastInfo = { depth, type: scoreMatch[1], value: Number(scoreMatch[2]), line };
          }
        }
      }
      for (const waiter of [...this.waiters]) {
        if (waiter.test(line)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(line);
        }
      }
    });
  }
  send(line) { this.proc.stdin.write(line + '\n'); }
  wait(test, timeoutMs) {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve: line => { clearTimeout(timer); resolve(line); } };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(item => item !== waiter);
        reject(new Error('Stockfish timeout waiting for protocol response'));
      }, timeoutMs || 60000);
      this.waiters.push(waiter);
    });
  }
  async init() {
    const uci = this.wait(line => line === 'uciok', 30000);
    this.send('uci');
    await uci;
    this.send('setoption name Threads value 1');
    this.send('setoption name Hash value 256');
    const ready = this.wait(line => line === 'readyok', 30000);
    this.send('isready');
    await ready;
  }
  async evaluate(fen, depth) {
    this.lastInfo = null;
    const done = this.wait(line => line.startsWith('bestmove '), 600000);
    this.send('position fen ' + fen);
    this.send('go depth ' + depth);
    await done;
    if (!this.lastInfo) throw new Error('Stockfish returned no usable score for FEN: ' + fen);
    return this.lastInfo;
  }
  close() { try { this.send('quit'); } finally { this.proc.kill(); } }
}
const sf = new Stockfish(stockfishPath);
await sf.init();
const judgeCache = new Map();
async function judgeFen(fen) {
  if (!judgeCache.has(fen)) judgeCache.set(fen, await sf.evaluate(fen, JUDGE_DEPTH));
  return judgeCache.get(fen);
}
function scoreToCp(score) {
  // Mate scores are not centipawns. Exclude them from CPL and record them separately.
  return score.type === 'cp' ? score.value : null;
}
function csvCell(value) {
  return '"' + String(value == null ? '' : value).replaceAll('"', '""') + '"';
}
function insufficientMaterial(position) {
  const pieces = [];
  for (let square = 0; square < 128; square++) {
    if (square & 0x88) { square += 7; continue; }
    const piece = position.squares[square];
    if (!piece) continue;
    const type = ((piece - 1) % 6) + 1;
    if (type !== 6) pieces.push({ type, square });
  }
  if (pieces.length === 0) return true;
  if (pieces.length === 1 && (pieces[0].type === 2 || pieces[0].type === 3)) return true;
  if (pieces.every(piece => piece.type === 3)) {
    const colors = new Set(pieces.map(piece => ((piece.square & 7) + (piece.square >> 4)) % 2));
    if (colors.size === 1) return true;
  }
  return false;
}
function repetitionCount(history, PositionClass) {
  const counts = new Map();
  for (const fen of history) {
    const key = new PositionClass(fen).repetitionKey();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const current = history[history.length - 1];
  return counts.get(new PositionClass(current).repetitionKey()) || 0;
}
function gameResult(position, history, PositionClass, plies) {
  const legal = position.generateLegalMoves();
  if (!legal.length) {
    if (!position.isInCheck()) return { result: '1/2-1/2', reason: 'stalemate' };
    return { result: position.turn === 0 ? '0-1' : '1-0', reason: 'checkmate' };
  }
  if (position.halfmoveClock >= 100) return { result: '1/2-1/2', reason: '50-move rule' };
  if (repetitionCount(history, PositionClass) >= 3) return { result: '1/2-1/2', reason: 'threefold repetition' };
  if (insufficientMaterial(position)) return { result: '1/2-1/2', reason: 'insufficient material' };
  if (plies >= MAX_PLIES) return { result: '1/2-1/2', reason: '200-ply safety cap' };
  return null;
}

fs.mkdirSync(outputDir, { recursive: true });
const openings = generateOpenings(baseline.ChessPositionX88);
const moveRows = [['game','pair','opening','move_number','ply','engine','color','fen_before','uci','fen_after','stockfish_before_cp','stockfish_after_for_mover_cp','stockfish_before_type','stockfish_before_value','stockfish_after_type','stockfish_after_value','cpl','search_depth','search_nodes','search_time_ms']];
const gameRows = [['game','pair','opening','baseline_color','result','reason','plies','baseline_moves','candidate_moves','baseline_avg_cpl','candidate_avg_cpl','baseline_avg_time_ms','candidate_avg_time_ms']];
const totals = {
  baseline: { wins: 0, draws: 0, losses: 0, moves: 0, cpl: 0, cplSamples: 0, mateBefore: 0, mateAfter: 0, blunders100: 0, blunders300: 0, nodes: 0, timeMs: 0, depthTotal: 0 },
  candidate: { wins: 0, draws: 0, losses: 0, moves: 0, cpl: 0, cplSamples: 0, mateBefore: 0, mateAfter: 0, blunders100: 0, blunders300: 0, nodes: 0, timeMs: 0, depthTotal: 0 }
};
const gameSummaries = [];

for (let pair = 0; pair < PAIRS; pair++) {
  for (let leg = 0; leg < 2; leg++) {
    const gameNumber = pair * 2 + leg + 1;
    const baselineColor = leg === 0 ? 'white' : 'black';
    const whiteLabel = baselineColor === 'white' ? 'baseline' : 'candidate';
    const blackLabel = baselineColor === 'black' ? 'baseline' : 'candidate';
    const position = new baseline.ChessPositionX88(openings[pair].fen);
    const history = [position.toFEN()];
    const searchers = {
      baseline: new baseline.ChessSearchEngineX88(MOVE_TIME_MS, 64),
      candidate: new candidate.ChessSearchEngineX88(MOVE_TIME_MS, 64)
    };
    const perGame = { baseline: { moves: 0, cpl: 0, cplSamples: 0, timeMs: 0 }, candidate: { moves: 0, cpl: 0, cplSamples: 0, timeMs: 0 } };
    let plies = 0, ending = null;
    console.log('\nGame ' + gameNumber + '/24 | pair ' + (pair + 1) + ' | baseline ' + baselineColor + ' | ' + openings[pair].id);
    while (!ending) {
      const mover = position.turn === 0 ? 'white' : 'black';
      const label = mover === 'white' ? whiteLabel : blackLabel;
      const beforeFen = position.toFEN();
      const searchResult = searchers[label].search(position, history);
      if (!searchResult || !searchResult.move || !searchResult.uci) throw new Error(label + ' returned no move at game ' + gameNumber + ', ply ' + (plies + 1));
      const legal = position.generateLegalMoves();
      if (!legal.includes(searchResult.move)) throw new Error(label + ' returned illegal move ' + searchResult.uci);
      const sfBefore = await judgeFen(beforeFen);
      position.makeMove(searchResult.move);
      // This move is now committed, not pending an undo. Reset the undo-stack depth
      // so a long real game cannot exhaust the fixed search undoStack capacity.
      position.ply = 0;
      const afterFen = position.toFEN();
      history.push(afterFen);
      plies++;
      const sfAfter = await judgeFen(afterFen);
      const beforeCp = scoreToCp(sfBefore);
      const afterCp = scoreToCp(sfAfter);
      const afterForMoverCp = afterCp === null ? null : -afterCp;
      const cpl = beforeCp !== null && afterForMoverCp !== null
        ? Math.max(0, beforeCp - afterForMoverCp) : null;
      moveRows.push([gameNumber,pair + 1,openings[pair].id,Math.floor((plies + 1) / 2),plies,label,mover,beforeFen,searchResult.uci,afterFen,beforeCp,afterForMoverCp,sfBefore.type,sfBefore.value,sfAfter.type,sfAfter.value,cpl,searchResult.depth,searchResult.nodes,searchResult.timeMs]);
      perGame[label].moves++;
      perGame[label].timeMs += searchResult.timeMs;
      totals[label].moves++;
      totals[label].timeMs += searchResult.timeMs;
      totals[label].nodes += searchResult.nodes;
      totals[label].depthTotal += searchResult.depth;
      if (sfBefore.type === 'mate') totals[label].mateBefore++;
      if (sfAfter.type === 'mate') totals[label].mateAfter++;
      if (cpl !== null) {
        perGame[label].cpl += cpl;
        perGame[label].cplSamples++;
        totals[label].cpl += cpl;
        totals[label].cplSamples++;
        if (cpl >= 100) totals[label].blunders100++;
        if (cpl >= 300) totals[label].blunders300++;
      }
      ending = gameResult(position, history, baseline.ChessPositionX88, plies);
      if (plies % 20 === 0) console.log('  game ' + gameNumber + ': ' + plies + ' plies completed');
    }
    if (ending.result === '1/2-1/2') {
      totals.baseline.draws++;
      totals.candidate.draws++;
    } else {
      const baselineWon = (ending.result === '1-0' && baselineColor === 'white') ||
        (ending.result === '0-1' && baselineColor === 'black');
      const winner = baselineWon ? 'baseline' : 'candidate';
      const loser = baselineWon ? 'candidate' : 'baseline';
      totals[winner].wins++;
      totals[loser].losses++;
    }
    const baselineAvg = perGame.baseline.cplSamples ? perGame.baseline.cpl / perGame.baseline.cplSamples : null;
    const candidateAvg = perGame.candidate.cplSamples ? perGame.candidate.cpl / perGame.candidate.cplSamples : null;
    const baselineAvgTime = perGame.baseline.moves ? perGame.baseline.timeMs / perGame.baseline.moves : 0;
    const candidateAvgTime = perGame.candidate.moves ? perGame.candidate.timeMs / perGame.candidate.moves : 0;
    gameRows.push([gameNumber,pair + 1,openings[pair].id,baselineColor,ending.result,ending.reason,plies,
      perGame.baseline.moves,perGame.candidate.moves,baselineAvg === null ? '' : baselineAvg.toFixed(2),candidateAvg === null ? '' : candidateAvg.toFixed(2),
      baselineAvgTime.toFixed(1),candidateAvgTime.toFixed(1)]);
    gameSummaries.push({ game: gameNumber, pair: pair + 1, opening: openings[pair].id, baselineColor,
      result: ending.result, reason: ending.reason, plies,
      baselineAvgCpl: baselineAvg === null ? null : Number(baselineAvg.toFixed(2)),
      candidateAvgCpl: candidateAvg === null ? null : Number(candidateAvg.toFixed(2)),
      baselineCplSamples: perGame.baseline.cplSamples, candidateCplSamples: perGame.candidate.cplSamples,
      baselineAvgTimeMs: Number(baselineAvgTime.toFixed(1)), candidateAvgTimeMs: Number(candidateAvgTime.toFixed(1)) });
    console.log('  finished: ' + ending.result + ' (' + ending.reason + '), ' + plies + ' plies');
  }
}

sf.close();
const writeCsv = (name, rows) => fs.writeFileSync(outputDir + '/' + name, rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n');
writeCsv('moves-stockfish-cpl.csv', moveRows);
writeCsv('games.csv', gameRows);
const summary = {
  candidate: candidateName,
  engineA: 'V31 baseline',
  engineB: 'V31 + ' + candidateName,
  gameCount: GAME_COUNT,
  pairCount: PAIRS,
  moveTimeMs: MOVE_TIME_MS,
  judgeDepth: JUDGE_DEPTH,
  openingPlies: OPENING_PLIES,
  openingSeedOffset: OPENING_SEED_OFFSET,
  ponderIncluded: false,
  openingPositions: openings,
  totals,
  games: gameSummaries,
  averageCpl: {
    baseline: Number((totals.baseline.cpl / Math.max(1, totals.baseline.cplSamples)).toFixed(2)),
    candidate: Number((totals.candidate.cpl / Math.max(1, totals.candidate.cplSamples)).toFixed(2))
  },
  cplSampleCounts: { baseline: totals.baseline.cplSamples, candidate: totals.candidate.cplSamples },
  mateScoreCounts: {
    baseline: { before: totals.baseline.mateBefore, after: totals.baseline.mateAfter },
    candidate: { before: totals.candidate.mateBefore, after: totals.candidate.mateAfter }
  },
  searchPerformance: {
    baseline: { averageTimeMs: Number((totals.baseline.timeMs / Math.max(1, totals.baseline.moves)).toFixed(1)),
      averageNodes: Math.round(totals.baseline.nodes / Math.max(1, totals.baseline.moves)),
      averageCompletedDepth: Number((totals.baseline.depthTotal / Math.max(1, totals.baseline.moves)).toFixed(2)) },
    candidate: { averageTimeMs: Number((totals.candidate.timeMs / Math.max(1, totals.candidate.moves)).toFixed(1)),
      averageNodes: Math.round(totals.candidate.nodes / Math.max(1, totals.candidate.moves)),
      averageCompletedDepth: Number((totals.candidate.depthTotal / Math.max(1, totals.candidate.moves)).toFixed(2)) }
  },
  note: 'Both engines receive a 5000 ms maximum thinking budget per move. Stockfish 19 depth-limited to depth 15 before/after estimates are recorded for every played move. CPL is calculated only when both Stockfish scores are centipawns; mate scores are retained in raw form and excluded from CPL. Each paired opening is played twice with engine colors reversed.'
};
fs.writeFileSync(outputDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
fs.writeFileSync(outputDir + '/openings.json', JSON.stringify(openings, null, 2) + '\n');
console.log('\n=== FINAL ===');
console.log(JSON.stringify({ baseline: totals.baseline, candidate: totals.candidate, averageCpl: summary.averageCpl, searchPerformance: summary.searchPerformance }, null, 2));

"use strict";

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

// טוענים את ליבת V31 מתוך קובץ המשחק העצמאי, בדיוק כפי שהדפדפן טוען אותה.
const htmlPath = fileURLToPath(new URL("../AI-STANDALONE-CHESS-V31-PONDER-ONLINE.html", import.meta.url));
const html = fs.readFileSync(htmlPath, "utf8");
const engineMatch = html.match(/<script id="engine-source">([\\s\\S]*?)<\\/script>/);
assert.ok(engineMatch, "Missing V31 engine-source script");

const context = vm.createContext({
  console, performance, Date, Math, Map, Set, Object, Array, Number, String,
  Boolean, Error, Infinity, NaN
});
vm.runInContext(
  engineMatch[1] + "\\nglobalThis.__perftTest = { ChessPositionX88 };",
  context,
  { timeout: 10000, filename: "v31-engine-source.js" }
);
const { ChessPositionX88 } = context.__perftTest;

// Perft נשאר כלי בדיקה בלבד ולא חלק ממחלקת הלוח שבמשחק.
function perft(position, depth) {
  if (depth === 0) return 1;
  let nodes = 0;
  for (const move of position.generateLegalMoves()) {
    const undo = position.makeMove(move);
    try {
      nodes += perft(position, depth - 1);
    } finally {
      position.unmakeMove(undo);
    }
  }
  return nodes;
}

const suites = [
  {
    name: "starting position",
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    counts: [20, 400, 8902, 197281]
  },
  {
    name: "Kiwipete",
    fen: "r3k2r/p1ppqpb1/bn2pnp1/2pP4/1p2P3/2N2N2/PPQBBPPP/R3K2R w KQkq - 0 1",
    counts: [48, 2039, 97862]
  },
  {
    name: "perft position 3",
    fen: "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    counts: [14, 191, 2812, 43238]
  }
];

for (const suite of suites) {
  const position = new ChessPositionX88(suite.fen);
  const originalFen = position.toFEN();
  for (let depth = 1; depth <= suite.counts.length; depth += 1) {
    assert.equal(
      perft(position, depth),
      suite.counts[depth - 1],
      suite.name + " perft(" + depth + ")"
    );
    assert.equal(position.toFEN(), originalFen, suite.name + " position must be restored");
  }
}

// חוקיות הכאה דרך הילוכו: מקרה רגיל ומקרה שבו ההכאה חושפת את המלך לצריח.
const legalEp = new ChessPositionX88("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
const legalEpFen = legalEp.toFEN();
assert.equal(legalEp.hasLegalEnPassantCapture(), true);
assert.equal(legalEp.toFEN(), legalEpFen);
assert.notEqual(
  legalEp.repetitionKey(),
  new ChessPositionX88("4k3/8/8/3pP3/8/8/8/4K3 w - - 0 1").repetitionKey()
);

const pinnedEp = new ChessPositionX88("k3r3/8/8/3pPp2/8/8/8/4K3 w - f6 0 1");
const pinnedEpFen = pinnedEp.toFEN();
assert.equal(pinnedEp.hasLegalEnPassantCapture(), false);
assert.equal(pinnedEp.toFEN(), pinnedEpFen);
assert.equal(
  pinnedEp.repetitionKey(),
  new ChessPositionX88("k3r3/8/8/3pPp2/8/8/8/4K3 w - - 0 1").repetitionKey()
);

console.log("V31 Perft and en-passant tests passed.");

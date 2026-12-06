"use strict";

const fs = require("node:fs");
const path = require("node:path");

const sourceDir = path.resolve(process.argv[2] || "tournament-results/shards");
const files = [];
function findJson(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const item = path.join(dir, entry.name);
    if (entry.isDirectory()) findJson(item);
    else if (entry.isFile() && /^shard-\d+\.json$/.test(entry.name)) files.push(item);
  }
}
findJson(sourceDir);
if (files.length !== 6) throw new Error("Expected six shard JSON files; found " + files.length);

const shards = files.map(file => JSON.parse(fs.readFileSync(file, "utf8")));
const games = shards.flatMap(shard => shard.games).sort((a, b) =>
  a.seed - b.seed || (a.newColor === "white" ? -1 : 1)
);
if (games.length !== 24) throw new Error("Expected exactly 24 games; found " + games.length);

const tally = { win: 0, draw: 0, loss: 0, points: 0 };
const reasons = new Map();
const colors = {
  white: { win: 0, draw: 0, loss: 0 },
  black: { win: 0, draw: 0, loss: 0 }
};
const totals = {
  newNodes: 0, oldNodes: 0, newSearchMs: 0, oldSearchMs: 0,
  newTurns: 0, oldTurns: 0, plies: 0, wallMs: 0
};

for (const game of games) {
  tally[game.newResult]++;
  tally.points += game.newResult === "win" ? 1 : game.newResult === "draw" ? 0.5 : 0;
  colors[game.newColor][game.newResult]++;
  reasons.set(game.reason, (reasons.get(game.reason) || 0) + 1);
  for (const key of Object.keys(totals)) {
    const field = key === "plies" ? "totalPlies" : key === "wallMs" ? "totalWallMs" : key;
    totals[key] += game[field] || 0;
  }
}

const paired = new Map();
for (const game of games) {
  if (!paired.has(game.seed)) paired.set(game.seed, []);
  paired.get(game.seed).push(game);
}
const pairedRows = [...paired.entries()].sort((a, b) => a[0] - b[0]).map(([seed, pair]) => {
  if (pair.length !== 2 || pair[0].newColor === pair[1].newColor) {
    throw new Error("Seed " + seed + " does not contain a color-swapped pair.");
  }
  const points = pair.reduce((sum, game) =>
    sum + (game.newResult === "win" ? 1 : game.newResult === "draw" ? 0.5 : 0), 0);
  return { seed, newPoints: points, results: pair.map(g => g.newResult).join(" / ") };
});

function pct(value) { return (100 * value / games.length).toFixed(1) + "%"; }
function msPerTurn(which) {
  const ms = totals[which + "SearchMs"], turns = totals[which + "Turns"];
  return turns ? (ms / turns).toFixed(1) : "0";
}
function nodesPerTurn(which) {
  const nodes = totals[which + "Nodes"], turns = totals[which + "Turns"];
  return turns ? Math.round(nodes / turns).toLocaleString("en-US") : "0";
}

let md = "# SHACH — עומק 5: טורניר השוואתי של 24 משחקים\n\n";
md += "**הגרסאות:** המנוע הישן מול המנוע המעודכן (רגלים חופשיים וסיומי מלך/צריח)\n\n";
md += "**תנאים:** עומק 5; 12 פתיחות דטרמיניסטיות; כל פתיחה שוחקה פעמיים עם החלפת צבעים; אותה מדיניות לתיקו, חזרה משולשת וכלל 50/75 המהלכים.\n\n";
md += "## תוצאה למנוע החדש\n\n";
md += "- ניצחונות: **" + tally.win + "** (" + pct(tally.win) + ")\n";
md += "- תיקו: **" + tally.draw + "** (" + pct(tally.draw) + ")\n";
md += "- הפסדים: **" + tally.loss + "** (" + pct(tally.loss) + ")\n";
md += "- נקודות: **" + tally.points.toFixed(1) + " מתוך 24** (" + (100 * tally.points / 24).toFixed(1) + "%)\n\n";
md += "| צבע המנוע החדש | ניצחונות | תיקו | הפסדים |\n|---|---:|---:|---:|\n";
for (const color of ["white", "black"]) {
  const row = colors[color];
  md += "| " + (color === "white" ? "לבן" : "שחור") + " | " + row.win + " | " + row.draw + " | " + row.loss + " |\n";
}
md += "\n## ביצועים\n\n";
md += "| מדד | מנוע ישן | מנוע חדש |\n|---|---:|---:|\n";
md += "| סך צמתים | " + totals.oldNodes.toLocaleString("en-US") + " | " + totals.newNodes.toLocaleString("en-US") + " |\n";
md += "| זמן חיפוש מצטבר | " + (totals.oldSearchMs / 1000).toFixed(1) + " שנ׳ | " + (totals.newSearchMs / 1000).toFixed(1) + " שנ׳ |\n";
md += "| זמן ממוצע לכל מהלך | " + msPerTurn("old") + "ms | " + msPerTurn("new") + "ms |\n";
md += "| צמתים ממוצעים לכל מהלך | " + nodesPerTurn("old") + " | " + nodesPerTurn("new") + " |\n";
md += "| זמן כולל של 24 המשחקים (סכום הרצות) | — | " + (totals.wallMs / 1000).toFixed(1) + " שנ׳ |\n\n";
md += "## תוצאות לפי משחק\n\n";
md += "| פתיחה | צבע חדש | תוצאה לחדש | סיום | חצאי־מהלכים |\n|---:|---|---|---|---:|\n";
for (const game of games) {
  const result = game.newResult === "win" ? "ניצחון" : game.newResult === "loss" ? "הפסד" : "תיקו";
  md += "| " + game.seed + " | " + (game.newColor === "white" ? "לבן" : "שחור") + " | " + result + " | " + game.reason + " | " + game.totalPlies + " |\n";
}
md += "\n## זוגות עם החלפת צבעים\n\n";
md += "| פתיחה | נקודות למנוע החדש מתוך 2 | תוצאות המשחקים |\n|---:|---:|---|\n";
for (const row of pairedRows) md += "| " + row.seed + " | " + row.newPoints.toFixed(1) + " | " + row.results + " |\n";
md += "\n## סיבות סיום\n\n";
for (const [reason, count] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) {
  md += "- " + reason + ": " + count + "\n";
}
md += "\n> זמני החיפוש נמדדו בכל תור; הם משתנים לפי עומס ה-runner. כל המשחקים שוחקו בעומק 5, ללא מגבלת 100 מהלכים.\n";

const outputDir = path.resolve("tournament-results");
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, "depth5-results.json"), JSON.stringify({
  depth: 5,
  games: games.length,
  summary: { ...tally, percentages: {
    wins: 100 * tally.win / games.length,
    draws: 100 * tally.draw / games.length,
    losses: 100 * tally.loss / games.length
  }},
  colors,
  totals,
  endReasons: Object.fromEntries(reasons),
  paired: pairedRows,
  games
}, null, 2));
fs.writeFileSync(path.join(outputDir, "depth5-report.md"), md);

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
}
console.log(md);

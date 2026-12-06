"use strict";
const fs = require("node:fs");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const path = require("node:path");

const [stockfishPath, outputDir] = process.argv.slice(2);
if (!stockfishPath || !outputDir) throw new Error("Usage: node compare-modular.cjs <stockfish> <output>");
const DEPTH = Number(process.env.DEPTH || 5);
const NODES = Number(process.env.NODES || 300000);
if (!Number.isInteger(DEPTH) || DEPTH < 1 || DEPTH > 12) throw new Error("DEPTH must be 1..12");
if (!Number.isInteger(NODES) || NODES < 10000) throw new Error("NODES must be >= 10000");

function loadPositions(file) {
  const b64 = fs.readFileSync(file, "utf8").trim();
  return JSON.parse(zlib.gunzipSync(Buffer.from(b64, "base64")).toString("utf8"));
}
const critical = loadPositions("chess-modular/critical-min.json.gz.b64");
const context = loadPositions("chess-modular/context-positions.json.gz.b64");
const positions = [...critical, ...context];
fs.mkdirSync(outputDir, { recursive: true });

const vmContext = vm.createContext({ console, Math, Date, performance, Map, Set, Object, Array, Number, String, Boolean, Error, Infinity, NaN });
for (const file of ["chess-modular/chess-rules.js", "chess-modular/ai.js"]) {
  vm.runInContext(fs.readFileSync(file, "utf8"), vmContext, { filename: file, timeout: 10000 });
}
const engine = vm.runInContext("({ parseFEN, findBestMove, toFEN, repetitionKey, makeMove, moveToText: move => String.fromCharCode(97 + move.fromCol) + (8 - move.fromRow) + String.fromCharCode(97 + move.toCol) + (8 - move.toRow) + (move.promotion ? move.promotion.toLowerCase() : '') })", vmContext);

class UCI {
  constructor(binary) {
    this.proc = spawn(binary, [], { stdio: ["pipe", "pipe", "inherit"] });
    this.lines = readline.createInterface({ input: this.proc.stdout });
    this.waiters = [];
    this.infoLines = [];
    this.lines.on("line", line => {
      if (line.startsWith("info ")) this.infoLines.push(line);
      for (const waiter of [...this.waiters]) {
        if (waiter.test(line)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(line);
        }
      }
    });
    this.proc.on("exit", code => {
      for (const waiter of this.waiters.splice(0)) waiter.reject(new Error("Stockfish exited with " + code));
    });
  }
  send(text) { this.proc.stdin.write(text + "\n"); }
  wait(test, timeout = 180000) {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve: line => { clearTimeout(timer); resolve(line); }, reject };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(item => item !== waiter);
        reject(new Error("Stockfish timeout"));
      }, timeout);
      this.waiters.push(waiter);
    });
  }
  async init() {
    const uci = this.wait(line => line === "uciok", 30000);
    this.send("uci");
    await uci;
    this.send("setoption name Threads value 1");
    this.send("setoption name Hash value 512");
    const ready = this.wait(line => line === "readyok", 30000);
    this.send("isready");
    await ready;
  }
  async analyze(fen, move = null) {
    this.infoLines = [];
    const done = this.wait(line => line.startsWith("bestmove "));
    this.send("ucinewgame");
    this.send("position fen " + fen + (move ? " moves " + move : ""));
    this.send("go nodes " + NODES);
    const bestLine = await done;
    const parsed = this.infoLines.map(line => {
      const score = line.match(/\bscore (cp|mate) (-?\d+)/);
      const depth = line.match(/\bdepth (\d+)/);
      const pv = line.match(/\bpv (.+)$/);
      if (!score || !depth) return null;
      return {
        depth: Number(depth[1]),
        scoreType: score[1],
        score: Number(score[2]),
        nodes: Number(line.match(/\bnodes (\d+)/)?.[1] || 0),
        pv: pv ? pv[1].trim().split(/\s+/) : []
      };
    }).filter(Boolean);
    const maxDepth = parsed.reduce((max, x) => Math.max(max, x.depth), 0);
    return {
      bestmove: bestLine.split(/\s+/)[1] || null,
      depth: maxDepth,
      lines: parsed.filter(x => x.depth === maxDepth).slice(-3)
    };
  }
  close() { try { this.send("quit"); } finally { this.proc.kill(); } }
}

async function runComparison() {
const sf = new UCI(stockfishPath);
await sf.init();
const stockfishCache = new Map();
async function judge(fen, move = null) {
  const key = fen + (move ? " moves " + move : "");
  if (!stockfishCache.has(key)) stockfishCache.set(key, await sf.analyze(fen, move));
  return stockfishCache.get(key);
}
const results = [];
for (let i = 0; i < positions.length; i++) {
  const item = positions[i];
  const position = engine.parseFEN(item.fen_before);
  const history = [item.fen_before];
  const search = engine.findBestMove(position, DEPTH, history);
  const move = search.move ? engine.moveToText(search.move) : null;
  const root = await judge(item.fen_before);
  const after = move ? await judge(item.fen_before, move) : null;
  const top = root.lines[0] || null;
  const afterTop = after?.lines[0] || null;
  let cpl = null;
  if (top && afterTop && top.scoreType === "cp" && afterTop.scoreType === "cp") {
    cpl = Math.max(0, top.score + afterTop.score);
  } else if (top && afterTop) {
    cpl = "mate-score";
  }
  results.push({
    id:item.id, game:item.game, engine:item.engine, color:item.color, ply:item.ply,
    previousMove:item.move, previousOldCpl:item.old_cpl, wasGameLoser:item.was_game_loser,
    classification:item.classification, fen:item.fen_before,
    modularMove:move, modularDepth:search.depth, modularNodes:search.nodes,
    modularScore:search.score, modularTimeMs:search.timeMs,
    stockfishBestMove:root.bestmove, agreesWithStockfish:move === root.bestmove,
    stockfishDepth:root.depth, stockfishRoot:top,
    stockfishAfter:afterTop, cpl
  });
  if ((i+1)%10===0 || i+1===positions.length) console.log("Compared "+(i+1)+"/"+positions.length+" positions");
}
sf.close();

const normal = results.filter(r => typeof r.cpl === "number");
const avg = arr => arr.length ? arr.reduce((n,r)=>n+r.cpl,0)/arr.length : null;
const summary = {
  engine:"SHACH modular main",
  depth:DEPTH, stockfishNodes:NODES,
  positions:results.length,
  criticalPositions:critical.length,
  preMateContextPositions:context.length,
  legalMoves:results.filter(r=>r.modularMove).length,
  stockfishTopMoveAgreement:results.filter(r=>r.agreesWithStockfish).length,
  cplComparable:normal.length,
  averageCpl:avg(normal),
  averageCplOnPreviousLosers:avg(normal.filter(r=>r.wasGameLoser)),
  averageCplOnOldLargeSwings:avg(normal.filter(r=>r.classification.includes("large_position_swing"))),
  averageCplOnPreMateContext:avg(normal.filter(r=>r.classification.includes("pre_mate_context"))),
  oldMoveRetained:results.filter(r=>r.modularMove===r.previousMove).length,
  worst:normal.slice().sort((a,b)=>b.cpl-a.cpl).slice(0,30),
  results
};
fs.writeFileSync(path.join(outputDir,"modular-comparison.json"),JSON.stringify(summary,null,2)+"\n");
const quote=x=>'"'+String(x??"").replaceAll('"','""')+'"';
const cols=["id","game","engine","color","ply","previous_move","modular_move","stockfish_best","agrees_stockfish","depth","nodes","time_ms","cpl","previous_cpl","was_loser","classification","root_pv","after_pv"];
const rows=[cols,...results.map(r=>[
r.id,r.game,r.engine,r.color,r.ply,r.previousMove,r.modularMove,r.stockfishBestMove,r.agreesWithStockfish,
r.modularDepth,r.modularNodes,r.modularTimeMs,r.cpl,r.previousOldCpl,r.wasGameLoser,(r.classification||[]).join(";"),
(r.stockfishRoot?.pv||[]).join(" "),(r.stockfishAfter?.pv||[]).join(" ")
])];
fs.writeFileSync(path.join(outputDir,"modular-comparison.csv"),rows.map(row=>row.map(quote).join(",")).join("\n")+"\n");
console.log(JSON.stringify({
 positions:summary.positions,stockfishTopMoveAgreement:summary.stockfishTopMoveAgreement,
 averageCpl:summary.averageCpl,averageCplOnPreviousLosers:summary.averageCplOnPreviousLosers,
 averageCplOnOldLargeSwings:summary.averageCplOnOldLargeSwings,
 averageCplOnPreMateContext:summary.averageCplOnPreMateContext
},null,2));
}
runComparison().catch(error => { console.error(error); process.exitCode = 1; });

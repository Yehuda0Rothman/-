import fs from 'node:fs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const branch = process.env.GITHUB_REF_NAME || 'diagnostic';
const shard = Number(process.env.SHARD || 0);
const depths = [5, 6, 7, 8, 10];
const positions = JSON.parse(fs.readFileSync(
  'chess-v31/engine-benchmarks/depth-probe-games.json', 'utf8'
));

const htmlPath = 'chess-v31/AI-STANDALONE-CHESS-V31-PONDER-ONLINE.html';
const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="engine-source">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Could not extract #engine-source from the V31 HTML file');
const baselineSource = match[1];

function patchAspiration(source) {
  const signature = 'searchRoot(position, rootMoves, depth) {';
  const init = 'let alpha = -INF, beta = INF, bestScore = -INF;';
  const store = 'this.storeTT(key, depth, bestScore, -INF, INF, bestMove, 0);';
  const call = 'const result = this.searchRoot(position, rootMoves, depth);';
  for (const pair of [['signature', signature], ['root initialization', init], ['root TT store', store], ['iterative-deepening call', call]]) {
    if (source.split(pair[1]).length !== 2) throw new Error('Aspiration patch expected exactly one ' + pair[0] + ' occurrence');
  }
  let candidate = source.replace(signature, 'searchRoot(position, rootMoves, depth, alpha = -INF, beta = INF) {');
  candidate = candidate.replace(init, 'const alphaOriginal = alpha, betaOriginal = beta;\n    let bestScore = -INF;');
  candidate = candidate.replace(store, 'this.storeTT(key, depth, bestScore, alphaOriginal, betaOriginal, bestMove, 0);');
  const aspirationLoop = [
    'let result;',
    '        if (depth > 1 && this.completedDepth > 0) {',
    '          let window = 50;',
    '          let alpha = Math.max(-INF, this.bestScore - window);',
    '          let beta = Math.min(INF, this.bestScore + window);',
    '          while (true) {',
    '            result = this.searchRoot(position, rootMoves, depth, alpha, beta);',
    '            if (result.score <= alpha && alpha > -INF) {',
    '              window *= 2;',
    '              alpha = Math.max(-INF, alpha - window);',
    '              continue;',
    '            }',
    '            if (result.score >= beta && beta < INF) {',
    '              window *= 2;',
    '              beta = Math.min(INF, beta + window);',
    '              continue;',
    '            }',
    '            break;',
    '          }',
    '        } else {',
    '          result = this.searchRoot(position, rootMoves, depth);',
    '        }'
  ].join('\n');
  return candidate.replace(call, aspirationLoop);
}

function loadEngine(source, label) {
  const context = vm.createContext({
    console, performance, Date, Math, Map, Set, Object, Array, Number,
    String, Boolean, Error, Infinity, NaN,
    Uint8Array, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array
  });
  vm.runInContext(source + '\n;globalThis.__depthProbe = { ChessPositionX88, ChessSearchEngineX88 };',
    context, { timeout: 10000, filename: label + '.js' });
  return context.__depthProbe;
}

const baseline = loadEngine(baselineSource, 'V31-baseline');
const aspiration = loadEngine(patchAspiration(baselineSource), 'V31-aspiration');
console.log('Loaded V31 and applied the exact Aspiration patch used in the 24-game match.');

function engineForColor(color, baselineColor) {
  return (color === baselineColor) ? 'baseline' : 'aspiration';
}

function findLegalMove(position, uci, PositionClass) {
  return position.generateLegalMoves().find(move => PositionClass.moveToUci(move) === uci);
}

const selected = positions.filter((_, index) => index % 2 === shard);
fs.mkdirSync('depth-results', { recursive: true });
const rows = [];

for (const item of selected) {
  console.log('REPLAY_START game=' + item.game + ' targetPly=' + item.targetPly);
  const position = new baseline.ChessPositionX88(item.openingFen);
  const history = [position.toFEN()];
  const searchers = {
    baseline: new baseline.ChessSearchEngineX88(0, 5),
    aspiration: new aspiration.ChessSearchEngineX88(0, 5)
  };
  const mismatches = [];

  const moves = item.moves.split(',');
  for (let index = 0; index < moves.length; index += 1) {
    const expectedUci = moves[index];
    const color = position.turn === 0 ? 'white' : 'black';
    const label = engineForColor(color, item.baselineColor);
    const searched = searchers[label].search(position, history);
    if (searched.uci !== expectedUci) {
      mismatches.push({
        ply: index + 1,
        engine: label,
        expected: expectedUci,
        actual: searched.uci
      });
      console.log('REPLAY_MISMATCH ' + JSON.stringify(mismatches[mismatches.length - 1]));
    }
    const move = findLegalMove(position, expectedUci, baseline.ChessPositionX88);
    if (move === undefined) {
      throw new Error('Recorded move ' + expectedUci + ' is not legal at game ' + item.game + ', ply ' + (index + 1));
    }
    position.makeMove(move);
    position.ply = 0;
    history.push(position.toFEN());
  }

  const reachedFen = position.toFEN();
  if (reachedFen !== item.targetFen) {
    throw new Error('Replay FEN mismatch in game ' + item.game + ': ' + reachedFen + ' != ' + item.targetFen);
  }

  const targetColor = position.turn === 0 ? 'white' : 'black';
  const actualTargetEngine = engineForColor(targetColor, item.baselineColor);
  if (actualTargetEngine !== item.targetEngine) {
    throw new Error('Target engine mismatch in game ' + item.game);
  }
  const searcher = searchers[item.targetEngine];
  console.log('REPLAY_READY game=' + item.game + ' priorMoves=' + moves.length +
    ' replayMismatches=' + mismatches.length + ' targetEngine=' + item.targetEngine);

  for (let index = 0; index < depths.length; index += 1) {
    const depth = depths[index];
    searcher.maxDepth = depth;
    const started = performance.now();
    const result = searcher.search(position, history, index > 0);
    const wallMs = Math.round(performance.now() - started);
    const row = {
      game: item.game, targetPly: item.targetPly, engine: item.targetEngine,
      played: item.played, targetDepth: depth, completedDepth: result.depth,
      move: result.uci, scoreCp: result.score, nodes: result.nodes,
      engineTimeMs: result.timeMs, wallTimeMs: wallMs,
      replayMismatches: mismatches.length,
      replayExact: mismatches.length === 0,
      reachedTarget: result.depth === depth
    };
    rows.push(row);
    console.log('DEPTH_RESULT ' + JSON.stringify(row));
  }
  console.log('REPLAY_DONE game=' + item.game);
}

const csvHead = [
  'game','targetPly','engine','played','targetDepth','completedDepth',
  'move','scoreCp','nodes','engineTimeMs','wallTimeMs',
  'replayMismatches','replayExact','reachedTarget'
];
const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
const csv = [
  csvHead.map(quote).join(','),
  ...rows.map(row => csvHead.map(key => quote(row[key])).join(','))
].join('\n') + '\n';
const csvPath = 'depth-results/depth-replay-shard-' + shard + '.csv';
const jsonPath = 'depth-results/depth-replay-shard-' + shard + '.json';
fs.writeFileSync(csvPath, csv);
fs.writeFileSync(jsonPath, JSON.stringify({ branch, shard, depths, positions: selected, results: rows }, null, 2) + '\n');
console.log('SHARD_DONE ' + JSON.stringify({ shard, positions: selected.length, rows: rows.length }));

// src/stockfish.js
// Objective chess analysis using the Stockfish engine (WASM, runs locally in Node).
// Used to "ground" the AI coach: before calling Gemini we compute the real evaluation
// and best move, so the coaching rests on facts instead of the language model's guesses.

import { createRequire } from 'node:module';
import { Chess } from 'chess.js';

const require = createRequire(import.meta.url);

const DEFAULT_DEPTH = Number(process.env.STOCKFISH_DEPTH) || 12;
const ENGINE_FLAVOR = process.env.STOCKFISH_FLAVOR || 'lite-single';
const INIT_TIMEOUT_MS = 15000;

let enginePromise = null; // Promise<engine>, created once (lazy)
let analysisChain = Promise.resolve(); // serialises analyses (one engine instance)

// Load the engine and complete the UCI handshake, once.
function initEngine() {
  if (enginePromise) return enginePromise;
  enginePromise = new Promise((resolve, reject) => {
    let engine;
    try {
      engine = require('stockfish')(ENGINE_FLAVOR);
    } catch (err) {
      reject(err);
      return;
    }
    let ready = false;
    engine.listener = (line) => {
      if (typeof line === 'string' && line.trim() === 'uciok') {
        ready = true;
        resolve(engine);
      }
    };
    const timer = setTimeout(() => {
      if (!ready) reject(new Error('Stockfish initialisation timed out'));
    }, INIT_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    engine.processCommand('uci');
  });
  return enginePromise;
}

// Run one analysis of a FEN to a fixed depth.
function analyzeRaw(engine, fen, depth) {
  return new Promise((resolve) => {
    let score = null; // { type: 'cp' | 'mate', value }
    let pv = null;
    engine.listener = (line) => {
      if (typeof line !== 'string') return;
      if (line.startsWith('info')) {
        const s = line.match(/score (cp|mate) (-?\d+)/);
        if (s) score = { type: s[1], value: parseInt(s[2], 10) };
        const p = line.match(/ pv (.+)$/);
        if (p) pv = p[1].trim().split(/\s+/);
      } else if (line.startsWith('bestmove')) {
        const m = line.match(/bestmove (\S+)/);
        resolve({ bestMoveUci: m && m[1] !== '(none)' ? m[1] : null, score, pv });
      }
    };
    engine.processCommand(`position fen ${fen}`);
    engine.processCommand(`go depth ${depth}`);
  });
}

// Analyse one FEN. Calls are serialised because there is a single engine instance.
export function analyze(fen, depth = DEFAULT_DEPTH) {
  const run = async () => {
    const engine = await initEngine();
    return analyzeRaw(engine, fen, depth);
  };
  analysisChain = analysisChain.then(run, run);
  return analysisChain;
}

// Convert a UCI move (e2e4, e7e8q) to SAN (Nf3, e8=Q) for human-readable coaching.
function uciToSan(fen, uci) {
  if (!uci || !fen) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci.slice(4, 5) : undefined,
    });
    return move ? move.san : null;
  } catch {
    return null;
  }
}

// A UCI score is from the side-to-move's perspective. Normalise to White's perspective,
// in centipawns. Mates become large signed values.
function toWhiteCp(score, sideToMove) {
  if (!score) return null;
  let cp;
  if (score.type === 'mate') {
    cp = score.value >= 0 ? 100000 - score.value : -100000 - score.value;
  } else {
    cp = score.value;
  }
  return sideToMove === 'w' ? cp : -cp;
}

function classifyLoss(cpLoss) {
  if (cpLoss <= 20) return 'an excellent move';
  if (cpLoss <= 50) return 'a good move';
  if (cpLoss <= 100) return 'a slight inaccuracy';
  if (cpLoss <= 250) return 'a mistake';
  return 'a blunder';
}

// Format a centipawn score from the chosen player's perspective as readable text.
// A positive number means the player (playerColor) is doing well, whether they are
// White or Black. cpWhite is the raw White-perspective score from the engine.
function formatEvalForPlayer(cpWhite, playerColor) {
  if (cpWhite === null) return 'unknown';
  const sign = playerColor === 'Black' ? -1 : 1;
  const cp = cpWhite * sign;
  if (Math.abs(cp) >= 90000) {
    const mateIn = 100000 - Math.abs(cp);
    return cp > 0
      ? `a forced mate for ${playerColor} (in ~${mateIn})`
      : `a forced mate against ${playerColor} (in ~${mateIn})`;
  }
  const pawns = cp / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;
}

// Main helper: analyse the position before and after the player's move and return
// objective, coach-ready facts. Never throws — on any failure returns { available:false }
// so the coach can still respond without engine grounding.
export async function groundMove({ previousFen, fen, playerColor, depth = DEFAULT_DEPTH }) {
  try {
    const sideBefore = previousFen ? previousFen.split(' ')[1] : null; // the side that moved
    const sideAfter = fen.split(' ')[1];

    const before = previousFen ? await analyze(previousFen, depth) : null;
    const after = await analyze(fen, depth);

    const evalAfterWhite = toWhiteCp(after?.score, sideAfter);
    const bestEvalBeforeWhite = before ? toWhiteCp(before.score, sideBefore) : null;
    const bestMoveSan = before ? uciToSan(previousFen, before.bestMoveUci) : null;
    // The engine's best move in the resulting position = a strong reply for the opponent.
    const opponentBestSan = after && after.bestMoveUci ? uciToSan(fen, after.bestMoveUci) : null;

    let cpLoss = null;
    let quality = null;
    if (bestEvalBeforeWhite !== null && evalAfterWhite !== null && sideBefore) {
      const moverSign = sideBefore === 'w' ? 1 : -1;
      const bestForMover = bestEvalBeforeWhite * moverSign;
      const afterForMover = evalAfterWhite * moverSign;
      cpLoss = Math.max(0, Math.round(bestForMover - afterForMover));
      quality = classifyLoss(cpLoss);
    }

    return {
      available: true,
      playerColor,
      evalAfter: formatEvalForPlayer(evalAfterWhite, playerColor), // "+0.30" from playerColor's view
      evalAfterCpWhite: evalAfterWhite, // raw White-perspective score, kept for reference
      bestMoveSan, // the move the engine preferred in the previous position
      cpLoss, // centipawns the player's move gave up (0 = best)
      quality, // "a mistake", "an excellent move", ...
      opponentBestSan, // engine's best reply in the new position (for the opponent)
    };
  } catch (err) {
    return { available: false, reason: err && err.message };
  }
}

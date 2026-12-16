import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Chess } from 'chess.js';
import { TRAINING_PHASES } from './src/phases.js';
import {
  getApiKey,
  getModelName,
  requestMoveCoaching,
  requestFollowUpReply,
  requestOpponentExplanation,
} from './src/gemini.js';
import { groundMove } from './src/stockfish.js';
import { listGames, getGame, saveGame, deleteGame } from './src/gameStorage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const VENDOR_FILES = new Map([
  [
    '/vendor/jquery/jquery.min.js',
    {
      filePath: path.join(__dirname, 'node_modules/jquery/dist/jquery.min.js'),
      contentType: 'application/javascript; charset=utf-8',
    },
  ],
  [
    '/vendor/chessboardjs/chessboard.min.js',
    {
      filePath: path.join(__dirname, 'node_modules/@chrisoakman/chessboardjs/dist/chessboard-1.0.0.min.js'),
      contentType: 'application/javascript; charset=utf-8',
    },
  ],
  [
    '/vendor/chessboardjs/chessboard.min.css',
    {
      filePath: path.join(__dirname, 'node_modules/@chrisoakman/chessboardjs/dist/chessboard-1.0.0.min.css'),
      contentType: 'text/css; charset=utf-8',
    },
  ],
  [
    '/vendor/chess.js/chess.js',
    {
      filePath: path.join(__dirname, 'node_modules/chess.js/dist/esm/chess.js'),
      contentType: 'application/javascript; charset=utf-8',
    },
  ],
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function loadDotEnv(envPath = path.join(__dirname, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error('Request body too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error('Invalid JSON request body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function describeGameStatus(chess) {
  if (chess.isCheckmate()) return 'Checkmate';
  if (chess.isStalemate()) return 'Stalemate (draw)';
  if (chess.isDraw()) return 'Draw';
  if (chess.isCheck()) return 'Check';
  return 'In progress';
}

function resolveLegalOpponentMove(chess, suggestedMove) {
  const legalMoves = chess.moves();
  if (legalMoves.length === 0) return null;

  if (suggestedMove) {
    if (legalMoves.includes(suggestedMove)) return suggestedMove;
    const cleaned = suggestedMove.replace(/[+#?!]+$/g, '');
    const matched = legalMoves.find((m) => m.replace(/[+#?!]+$/g, '') === cleaned);
    if (matched) return matched;
  }

  // Fallback to a legal move if the LLM suggested an invalid or unavailable move.
  return legalMoves[Math.floor(Math.random() * legalMoves.length)];
}

// Pick a "concept to learn" that fits how good the move actually was, so the
// engine-only fallback varies instead of repeating one generic line.
function conceptForQuality(quality) {
  switch (quality) {
    case 'a blunder':
      return 'Blunder-check: before you move, scan what your opponent can capture, check, or fork.';
    case 'a mistake':
      return 'Threats first: spot what your opponent is attacking before you carry out your own plan.';
    case 'a slight inaccuracy':
      return 'Small edges: a slightly more active piece or square adds up over a whole game.';
    case 'a good move':
      return 'Solid choice: compare it with the engine’s top move to see whether something was even stronger.';
    case 'an excellent move':
      return 'Well judged: notice why this move works so you can reach for the same idea again.';
    default:
      return 'Engine comparison: measure your move against the engine’s choice to sharpen your judgement.';
  }
}

// Build a coaching response from Stockfish facts alone, used when the Gemini API
// is rate-limited ("busy"). Keeps the app responsive and grounded in engine truth.
function engineOnlyCoaching({ grounding, playerColor, move }) {
  const g = grounding;
  const parts = [
    `Stockfish evaluates the position after ${move} at ${g.evalAfter} from ${playerColor}'s perspective.`,
  ];
  if (g.quality) parts.push(`That makes ${move} ${g.quality}.`);
  if (g.bestMoveSan && typeof g.cpLoss === 'number' && g.cpLoss > 20) {
    parts.push(`The engine preferred ${g.bestMoveSan}.`);
  }

  const concept = conceptForQuality(g.quality);

  const playedBest =
    !g.bestMoveSan || g.bestMoveSan === move || (typeof g.cpLoss === 'number' && g.cpLoss <= 20);
  const followUpQuestion =
    !playedBest && g.bestMoveSan
      ? `Why might ${g.bestMoveSan} be stronger than ${move} here?`
      : 'What is your plan for the next few moves?';

  return {
    assessment: parts.join(' '),
    concept,
    followUpQuestion,
    opponentMove: g.opponentBestSan || null,
    model: 'stockfish-engine',
  };
}

const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const CENTRE_SQUARES = new Set(['d4', 'e4', 'd5', 'e5', 'c4', 'c5', 'f4', 'f5']);

// Describe, in words, what the opponent's move concretely does — derived from chess.js
// move flags. Used by the engine-only fallback so it reads specifically, not generically.
function describeOpponentMove(previousFen, san) {
  if (!previousFen) return null;
  try {
    const chess = new Chess(previousFen);
    const m = chess.move(san);
    if (!m) return null;

    const piece = PIECE_NAMES[m.piece] || 'piece';
    const ideas = [];

    if (m.flags.includes('k') || m.flags.includes('q')) {
      ideas.push('castles, tucking the king away and connecting the rooks');
    } else if (m.flags.includes('c') || m.flags.includes('e')) {
      ideas.push(`captures your ${PIECE_NAMES[m.captured] || 'piece'} on ${m.to}`);
    } else if (m.flags.includes('p')) {
      ideas.push(`promotes a pawn on ${m.to}`);
    } else if ((m.piece === 'n' || m.piece === 'b') && (m.from[1] === '1' || m.from[1] === '8')) {
      ideas.push(`develops the ${piece} to ${m.to}, bringing a new piece into play`);
    } else if (m.piece === 'p' && CENTRE_SQUARES.has(m.to)) {
      ideas.push(`pushes a pawn to ${m.to}, fighting for the centre`);
    } else if (m.piece === 'p') {
      ideas.push(`advances a pawn to ${m.to}`);
    } else {
      ideas.push(`repositions the ${piece} to ${m.to}`);
    }

    if (chess.isCheck()) ideas.push('and gives check, forcing your reply');
    return ideas.join(' ');
  } catch {
    return null;
  }
}

// Explain the opponent's move from Stockfish facts alone, when the AI is busy.
function engineOnlyOpponentExplanation({ grounding, playerColor, move, previousFen }) {
  const g = grounding;
  const idea = describeOpponentMove(previousFen, move);
  const bits = [];
  bits.push(idea ? `With ${move}, your opponent ${idea}.` : `Your opponent played ${move}.`);
  bits.push(
    `Stockfish rates the position at ${g.evalAfter} from ${playerColor}'s perspective${
      g.opponentBestSan ? `, and a strong reply for you is ${g.opponentBestSan}` : ''
    }.`
  );
  bits.push('(This is Stockfish’s read — for the deeper plan behind the move, try again when the AI coach is free.)');
  return bits.join(' ');
}

function serveFile(res, filePath, contentType) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': data.length,
    });
    res.end(data);
  });
}

export function createRequestHandler({
  coachMoveFn = requestMoveCoaching,
  coachReplyFn = requestFollowUpReply,
  explainOpponentFn = requestOpponentExplanation,
} = {}) {
  return async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(reqUrl.pathname);

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          apiKeyConfigured: Boolean(getApiKey()),
          model: getModelName(),
        });
      }

      if (req.method === 'GET' && pathname === '/api/phases') {
        return sendJson(res, 200, { phases: Object.values(TRAINING_PHASES) });
      }

      if (req.method === 'POST' && pathname === '/api/coach') {
        const body = await readJsonBody(req);
        const {
          fen,
          previousFen,
          move,
          playerColor,
          phase = 'full',
          pgn = '',
          wantOpponentMove = false,
        } = body;

        if (!fen || !move) {
          return sendJson(res, 400, { error: 'Both "fen" and "move" are required.' });
        }

        let chess;
        try {
          chess = new Chess(fen);
        } catch {
          return sendJson(res, 400, { error: 'Invalid FEN position.' });
        }

        const legalReplyMoves =
          wantOpponentMove && !chess.isGameOver() ? chess.moves() : [];
        const gameStatus = describeGameStatus(chess);
        const resolvedPlayerColor =
          playerColor || (chess.turn() === 'w' ? 'Black' : 'White');

        // Ground the coaching in an objective Stockfish evaluation. Never throws:
        // if the engine is unavailable it returns { available:false } and coaching
        // continues without engine facts.
        const grounding = await groundMove({
          previousFen,
          fen,
          playerColor: resolvedPlayerColor,
        });

        let coaching;
        let coachSource = 'ai';
        try {
          coaching = await coachMoveFn({
            fen,
            previousFen,
            move,
            playerColor: resolvedPlayerColor,
            phase,
            pgn,
            legalReplyMoves,
            wantOpponentMove: Boolean(wantOpponentMove) && !chess.isGameOver(),
            gameStatus,
            grounding,
          });
        } catch (coachErr) {
          // If the AI is just rate-limited ("busy") and we have an engine evaluation,
          // answer from Stockfish instead of failing. Real config errors still surface.
          if (coachErr.code === 'COACH_BUSY' && grounding.available) {
            coaching = engineOnlyCoaching({ grounding, playerColor: resolvedPlayerColor, move });
            coachSource = 'engine';
          } else {
            throw coachErr;
          }
        }

        let validatedOpponentMove = null;
        if (wantOpponentMove && !chess.isGameOver()) {
          validatedOpponentMove = resolveLegalOpponentMove(chess, coaching.opponentMove);
        }

        return sendJson(res, 200, {
          assessment: coaching.assessment,
          concept: coaching.concept,
          followUpQuestion: coaching.followUpQuestion,
          opponentMove: validatedOpponentMove,
          model: coaching.model,
          source: coachSource,
          gameStatus,
          engine: grounding.available
            ? {
                available: true,
                eval: grounding.evalAfter,
                bestMove: grounding.bestMoveSan,
                cpLoss: grounding.cpLoss,
                quality: grounding.quality,
              }
            : { available: false },
        });
      }

      if (req.method === 'POST' && pathname === '/api/coach/reply') {
        const body = await readJsonBody(req);
        const { fen, move, phase = 'full', coachEntry, studentReply } = body;

        if (!fen || !studentReply || !String(studentReply).trim()) {
          return sendJson(res, 400, { error: 'A non-empty "studentReply" and "fen" are required.' });
        }

        const result = await coachReplyFn({
          fen,
          move: move || 'Current position',
          phase,
          coachEntry,
          studentReply: String(studentReply).trim(),
        });

        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/explain-opponent') {
        const body = await readJsonBody(req);
        const { fen, previousFen, move, playerColor, phase = 'full' } = body;

        if (!fen || !move) {
          return sendJson(res, 400, { error: 'Both "fen" and "move" are required.' });
        }
        try {
          new Chess(fen);
        } catch {
          return sendJson(res, 400, { error: 'Invalid FEN position.' });
        }

        const resolvedPlayerColor = playerColor || 'White';
        const grounding = await groundMove({ previousFen, fen, playerColor: resolvedPlayerColor });

        let explanation;
        let source = 'ai';
        try {
          const result = await explainOpponentFn({
            fen,
            previousFen,
            move,
            playerColor: resolvedPlayerColor,
            phase,
            grounding,
          });
          explanation = result.explanation;
        } catch (explainErr) {
          if (explainErr.code === 'COACH_BUSY' && grounding.available) {
            explanation = engineOnlyOpponentExplanation({
              grounding,
              playerColor: resolvedPlayerColor,
              move,
              previousFen,
            });
            source = 'engine';
          } else {
            throw explainErr;
          }
        }

        return sendJson(res, 200, {
          explanation,
          source,
          engine: grounding.available ? { eval: grounding.evalAfter } : { available: false },
        });
      }

      // --- Saved games (persistence) ---
      if (pathname === '/api/games' && req.method === 'GET') {
        return sendJson(res, 200, { games: listGames() });
      }

      if (pathname === '/api/games' && req.method === 'POST') {
        const body = await readJsonBody(req, 512 * 1024);
        const saved = saveGame(body);
        return sendJson(res, 201, { game: saved });
      }

      if (pathname.startsWith('/api/games/') && req.method === 'GET') {
        const id = pathname.slice('/api/games/'.length);
        const game = getGame(id);
        if (!game) return sendJson(res, 404, { error: 'Saved game not found.' });
        return sendJson(res, 200, { game });
      }

      if (pathname.startsWith('/api/games/') && req.method === 'DELETE') {
        const id = pathname.slice('/api/games/'.length);
        const removed = deleteGame(id);
        return removed
          ? sendJson(res, 200, { ok: true })
          : sendJson(res, 404, { error: 'Saved game not found.' });
      }

      if (req.method === 'GET') {
        const vendor = VENDOR_FILES.get(pathname);
        if (vendor) {
          return serveFile(res, vendor.filePath, vendor.contentType);
        }

        const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolvedPath = path.resolve(PUBLIC_DIR, relativePath);
        if (!resolvedPath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }

        const ext = path.extname(resolvedPath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        return serveFile(res, resolvedPath, contentType);
      }

      sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, {
        error: err.message || 'Internal server error',
        code: err.code || 'INTERNAL_ERROR',
      });
    }
  };
}

export function createAppServer(options = {}) {
  return http.createServer(createRequestHandler(options));
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  loadDotEnv();
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`ChessCoach running at http://localhost:${port}`);
    if (!getApiKey()) {
      console.warn(
        'Warning: GEMINI_API_KEY is not set. Set it in your environment or .env file to enable AI coaching.'
      );
    }
  });
}

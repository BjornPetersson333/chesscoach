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
} from './src/gemini.js';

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

        const coaching = await coachMoveFn({
          fen,
          previousFen,
          move,
          playerColor: playerColor || (chess.turn() === 'w' ? 'Black' : 'White'),
          phase,
          pgn,
          legalReplyMoves,
          wantOpponentMove: Boolean(wantOpponentMove) && !chess.isGameOver(),
          gameStatus,
        });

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
          gameStatus,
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

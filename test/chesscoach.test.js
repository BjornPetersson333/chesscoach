import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Chess } from 'chess.js';
import { TRAINING_PHASES, getPhaseConfig } from '../src/phases.js';
import { buildCoachingPrompt, getModelName, requestMoveCoaching } from '../src/gemini.js';
import { createRequestHandler } from '../server.js';

function invokeHandler(handler, { method = 'GET', url = '/', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const rawBody = body === null ? '' : JSON.stringify(body);
    const req = Readable.from(rawBody ? [Buffer.from(rawBody, 'utf8')] : []);
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost' };

    const chunks = [];
    let statusCode = 200;
    let headers = {};

    const res = {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        headers = { ...headers, ...hdrs };
      },
      end(data) {
        if (data !== undefined) {
          chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'));
        }
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: statusCode,
          headers,
          text,
          json() {
            return JSON.parse(text);
          },
        });
      },
    };

    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test('all training phase FENs are valid chess positions', () => {
  for (const phase of Object.values(TRAINING_PHASES)) {
    const chess = new Chess(phase.fen);
    assert.ok(chess.moves().length > 0, `Phase ${phase.id} should have legal moves`);
  }
  assert.equal(
    TRAINING_PHASES.opening.fen,
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
  );
  assert.notEqual(TRAINING_PHASES.middlegame.fen, TRAINING_PHASES.opening.fen);
  assert.notEqual(TRAINING_PHASES.endgame.fen, TRAINING_PHASES.opening.fen);
});

test('coaching prompt includes phase focus, FEN, and move', () => {
  const { systemInstruction, userPrompt } = buildCoachingPrompt({
    fen: TRAINING_PHASES.endgame.fen,
    previousFen: TRAINING_PHASES.endgame.fen,
    move: 'Kd4',
    playerColor: 'White',
    phase: 'endgame',
    pgn: '38. Kd4',
    legalReplyMoves: ['Ke7', 'Rd6'],
    wantOpponentMove: true,
    gameStatus: 'In progress',
  });

  assert.match(systemInstruction, /ENDGAME principles/i);
  assert.match(userPrompt, /Kd4/);
  assert.match(userPrompt, /8\/7p\/4k1p1/);
  assert.match(userPrompt, /Ke7, Rd6/);
});

test('requestMoveCoaching fails cleanly when GEMINI_API_KEY is missing', async () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGoogle = process.env.GOOGLE_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;

  try {
    await assert.rejects(
      () =>
        requestMoveCoaching({
          fen: TRAINING_PHASES.opening.fen,
          move: 'e4',
          playerColor: 'White',
          phase: 'opening',
        }),
      (err) => err.code === 'MISSING_API_KEY' && err.statusCode === 503
    );
  } finally {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    if (prevGoogle !== undefined) process.env.GOOGLE_API_KEY = prevGoogle;
  }
});

test('server endpoints return phases, validate FEN, and validate opponentMove', async () => {
  let capturedParams = null;
  const handler = createRequestHandler({
    coachMoveFn: async (params) => {
      capturedParams = params;
      return {
        assessment: 'Solid central advance claiming space.',
        concept: 'Center control: Pawns on e4/d4 restrict opponent development.',
        followUpQuestion: 'Which knight do you plan to develop next?',
        opponentMove: 'ILLEGAL_MOVE_XYZ',
        model: 'mock-gemini',
      };
    },
    coachReplyFn: async ({ studentReply }) => ({
      reply: `Good thought on "${studentReply}"!`,
      model: 'mock-gemini',
    }),
  });

  // Phases endpoint
  const phasesRes = await invokeHandler(handler, { method: 'GET', url: '/api/phases' });
  assert.equal(phasesRes.status, 200);
  const phasesData = phasesRes.json();
  assert.equal(phasesData.phases.length, 4);

  // Invalid FEN rejected
  const badRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/coach',
    body: { fen: 'invalid-fen', move: 'e4' },
  });
  assert.equal(badRes.status, 400);

  // Valid move after 1. e4: illegal LLM reply falls back to a real legal move
  const chess = new Chess();
  chess.move('e4');
  const legalReplies = chess.moves();

  const coachRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/coach',
    body: {
      fen: chess.fen(),
      move: 'e4',
      playerColor: 'White',
      phase: 'opening',
      wantOpponentMove: true,
    },
  });
  assert.equal(coachRes.status, 200);
  const coachData = coachRes.json();
  assert.equal(capturedParams.phase, 'opening');
  assert.equal(coachData.assessment, 'Solid central advance claiming space.');
  assert.ok(legalReplies.includes(coachData.opponentMove));

  // Follow-up reply endpoint
  const replyRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/coach/reply',
    body: { fen: chess.fen(), move: 'e4', phase: 'opening', studentReply: 'Nf3' },
  });
  assert.equal(replyRes.status, 200);
  assert.match(replyRes.json().reply, /Nf3/);

  // Static assets & vendor routes resolve
  const htmlRes = await invokeHandler(handler, { method: 'GET', url: '/' });
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.text, /ChessCoach/);
  assert.match(htmlRes.text, /Stockfish/);

  const chessJsRes = await invokeHandler(handler, {
    method: 'GET',
    url: '/vendor/chess.js/chess.js',
  });
  assert.equal(chessJsRes.status, 200);

  const svgRes = await invokeHandler(handler, {
    method: 'GET',
    url: '/img/chesspieces/wN.svg',
  });
  assert.equal(svgRes.status, 200);
});

test('getPhaseConfig falls back to full game for unknown phase', () => {
  assert.equal(getPhaseConfig('unknown').id, 'full');
});

test('getModelName defaults to gemini-flash-lite-latest when GEMINI_MODEL is unset', () => {
  const prevModel = process.env.GEMINI_MODEL;
  delete process.env.GEMINI_MODEL;
  try {
    assert.equal(getModelName(), 'gemini-flash-lite-latest');
  } finally {
    if (prevModel !== undefined) process.env.GEMINI_MODEL = prevModel;
  }
});

test('requestMoveCoaching retries transient 503 errors with exponential backoff and succeeds', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';

  let calls = 0;
  const delays = [];

  const mockFetch = async () => {
    calls += 1;
    if (calls < 3) {
      return new Response(JSON.stringify({ error: { code: 503, message: 'High demand' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    assessment: 'Good central move.',
                    concept: 'Center control.',
                    followUpQuestion: 'What next?',
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    const result = await requestMoveCoaching(
      {
        fen: TRAINING_PHASES.opening.fen,
        move: 'e4',
        playerColor: 'White',
        phase: 'opening',
      },
      {
        fetchImpl: mockFetch,
        maxRetries: 3,
        baseDelayMs: 100,
        randomFn: () => 0,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      }
    );

    assert.equal(calls, 3);
    assert.deepEqual(delays, [100, 200]);
    assert.equal(result.assessment, 'Good central move.');
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test('requestMoveCoaching returns friendly busy error after exhausting retries on 503', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';

  let calls = 0;
  const delays = [];
  const mockFetch = async () => {
    calls += 1;
    return new Response('{"error":{"code":503,"message":"UNAVAILABLE"}}', {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    await assert.rejects(
      () =>
        requestMoveCoaching(
          {
            fen: TRAINING_PHASES.opening.fen,
            move: 'e4',
            playerColor: 'White',
            phase: 'opening',
          },
          {
            fetchImpl: mockFetch,
            maxRetries: 3,
            baseDelayMs: 50,
            randomFn: () => 0,
            sleepFn: async (ms) => {
              delays.push(ms);
            },
          }
        ),
      (err) =>
        err.code === 'COACH_BUSY' &&
        err.statusCode === 503 &&
        err.message === 'Coach is busy, try again shortly.'
    );
    assert.equal(calls, 4);
    assert.deepEqual(delays, [50, 100, 200]);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test('requestMoveCoaching does not retry non-transient 400 errors', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';

  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return new Response('Bad Request', { status: 400 });
  };

  try {
    await assert.rejects(
      () =>
        requestMoveCoaching(
          {
            fen: TRAINING_PHASES.opening.fen,
            move: 'e4',
            playerColor: 'White',
            phase: 'opening',
          },
          {
            fetchImpl: mockFetch,
            maxRetries: 3,
            sleepFn: async () => {},
          }
        ),
      (err) => err.code === 'GEMINI_API_ERROR' && err.statusCode === 400
    );
    assert.equal(calls, 1);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

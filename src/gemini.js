import { getPhaseConfig } from './phases.js';

const DEFAULT_MODEL = 'gemini-flash-lite-latest';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const TRANSIENT_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const FRIENDLY_BUSY_MESSAGE = 'Coach is busy, try again shortly.';

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientStatus(status) {
  return TRANSIENT_STATUS_CODES.has(status);
}

function computeBackoffMs(attempt, { baseDelayMs = 600, maxDelayMs = 5000, jitterRatio = 0.2, randomFn = Math.random } = {}) {
  const exp = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
  const jitter = Math.floor(randomFn() * exp * jitterRatio);
  return exp + jitter;
}

export function getApiKey() {
  return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}

export function getModelName() {
  return (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
}

export function buildCoachingPrompt({
  fen,
  previousFen,
  move,
  playerColor,
  phase,
  pgn,
  legalReplyMoves,
  wantOpponentMove,
  gameStatus,
  grounding,
}) {
  const phaseConfig = getPhaseConfig(phase);
  const hasEngine = grounding && grounding.available;

  const systemInstruction = [
    'You are ChessCoach, a supportive, concise chess teacher helping an improving player learn from their own moves.',
    'Write in plain, encouraging language. Avoid dense engine jargon or long move trees.',
    hasEngine
      ? 'A chess engine (Stockfish) has analysed the position. Treat its evaluation and best-move facts as ground truth and explain them simply; do not contradict them.'
      : 'Be honest about uncertainty, since no engine evaluation is available for this position.',
    `The player you are coaching is playing ${playerColor}. Always speak from ${playerColor}'s point of view and never switch to the other side's perspective within this game.`,
    `All numeric evaluations are given from ${playerColor}'s perspective: a positive number means ${playerColor} is doing well, a negative number means ${playerColor} is worse off.`,
    phaseConfig.coachFocus,
    'Return valid JSON matching the requested schema.',
  ].join(' ');

  const lines = [
    `Training mode: ${phaseConfig.label}`,
    `You are coaching the player with the ${playerColor} pieces.`,
    `Move just played by ${playerColor}: ${move}`,
    previousFen ? `Position before move (FEN): ${previousFen}` : null,
    `Current position after move (FEN): ${fen}`,
    pgn ? `Moves so far: ${pgn}` : null,
    gameStatus ? `Game state after move: ${gameStatus}` : null,
  ];

  if (hasEngine) {
    lines.push('', 'Engine facts (Stockfish — objective, trust these over your own calculation):');
    lines.push(`- Evaluation after the move: ${grounding.evalAfter} (from ${playerColor}'s perspective).`);
    if (grounding.bestMoveSan) {
      lines.push(`- The engine's preferred move in the previous position was: ${grounding.bestMoveSan}.`);
    }
    if (grounding.cpLoss !== null && grounding.cpLoss !== undefined && grounding.quality) {
      lines.push(
        `- Compared with the engine's best, ${playerColor}'s move gave up about ${grounding.cpLoss} centipawns, which counts as ${grounding.quality}.`
      );
    }
    lines.push('Base your assessment on these engine facts.');
  }

  lines.push(
    '',
    'Provide brief coaching with:',
    '1. "assessment": 1-2 short sentences on what this move did well or badly in this position.',
    '2. "concept": 1 short concept name and a 1-sentence explanation relevant to this move and training mode.',
    '3. "followUpQuestion": 1 short question asking the student to reflect on the position or plan next.'
  );

  if (wantOpponentMove && Array.isArray(legalReplyMoves) && legalReplyMoves.length > 0) {
    lines.push(
      `4. "opponentMove": Choose ONE sensible legal reply move for the opponent strictly from this list: ${legalReplyMoves.join(', ')}`
    );
  }

  return {
    systemInstruction,
    userPrompt: lines.filter((line) => line !== null).join('\n'),
  };
}

export function buildFollowUpReplyPrompt({ fen, move, phase, coachEntry, studentReply }) {
  const phaseConfig = getPhaseConfig(phase);

  const systemInstruction = [
    'You are ChessCoach, a supportive, concise chess teacher.',
    'Keep your answer to 2-3 short, plain-language sentences.',
    phaseConfig.coachFocus,
  ].join(' ');

  const userPrompt = [
    `Position (FEN): ${fen}`,
    `Last move discussed: ${move}`,
    coachEntry?.assessment ? `Your previous assessment: ${coachEntry.assessment}` : null,
    coachEntry?.followUpQuestion ? `Your follow-up question: ${coachEntry.followUpQuestion}` : null,
    `Student's answer/question: ${studentReply}`,
    '',
    'Respond directly to the student in 2-3 short plain-language sentences: validate what they got right, gently clarify anything off, and give one practical takeaway.',
  ]
    .filter((line) => line !== null)
    .join('\n');

  return { systemInstruction, userPrompt };
}

export function buildOpponentExplanationPrompt({
  fen,
  previousFen,
  move,
  playerColor,
  phase,
  grounding,
}) {
  const phaseConfig = getPhaseConfig(phase);
  const opponentColor = playerColor === 'White' ? 'Black' : 'White';
  const hasEngine = grounding && grounding.available;

  const systemInstruction = [
    'You are ChessCoach, a supportive, concise chess teacher.',
    `The student is playing ${playerColor}; the opponent is ${opponentColor}.`,
    `Your job is to get inside the opponent's head: explain the concrete idea behind ${opponentColor}'s last move — what they are developing, attacking, defending, controlling, preparing, or threatening, and what plan it points to.`,
    `Name specific pieces and squares. Then, in one short clause, say what ${playerColor} should watch out for.`,
    'Write 2-3 short, plain-language sentences. Do not give generic safety advice, and do not give long move variations.',
    hasEngine
      ? 'A chess engine (Stockfish) has analysed the position; use its evaluation as ground truth, but focus your answer on the human idea behind the move, not on engine numbers.'
      : 'No engine evaluation is available; be honest about uncertainty.',
    phaseConfig.coachFocus,
  ].join(' ');

  const lines = [
    `Opponent (${opponentColor}) just played: ${move}`,
    previousFen ? `Position before their move (FEN): ${previousFen}` : null,
    `Position after their move (FEN): ${fen}`,
  ];

  if (hasEngine) {
    lines.push('', 'Engine context (for your judgement only — do not just repeat these):');
    lines.push(`- Evaluation now: ${grounding.evalAfter} (from ${playerColor}'s perspective).`);
    if (grounding.opponentBestSan) {
      lines.push(`- A strong reply for ${playerColor} would be: ${grounding.opponentBestSan}.`);
    }
  }

  lines.push(
    '',
    `In 2-3 sentences, explain the idea and plan behind ${opponentColor}'s move ${move} (what it develops, attacks, controls, or threatens), then what ${playerColor} should watch out for.`
  );

  return { systemInstruction, userPrompt: lines.filter((line) => line !== null).join('\n') };
}

export async function requestOpponentExplanation(params, optionsOrFetch = fetch) {
  const opts =
    typeof optionsOrFetch === 'function' ? { fetchImpl: optionsOrFetch } : optionsOrFetch || {};
  const { systemInstruction, userPrompt } = buildOpponentExplanationPrompt(params);
  const { text, model } = await callGemini({ systemInstruction, userPrompt, ...opts });
  return { explanation: text, model };
}

function buildResponseSchema(includeOpponentMove) {
  const properties = {
    assessment: {
      type: 'STRING',
      description: '1-2 short sentences on what the move did well or badly.',
    },
    concept: {
      type: 'STRING',
      description: 'One chess concept to learn from this position, briefly explained.',
    },
    followUpQuestion: {
      type: 'STRING',
      description: 'One brief follow-up question for the player.',
    },
  };

  const required = ['assessment', 'concept', 'followUpQuestion'];

  if (includeOpponentMove) {
    properties.opponentMove = {
      type: 'STRING',
      description: 'One legal SAN reply move chosen strictly from the provided legal moves list.',
    };
    required.push('opponentMove');
  }

  return {
    type: 'OBJECT',
    properties,
    required,
  };
}

export async function callGemini({
  systemInstruction,
  userPrompt,
  responseSchema,
  fetchImpl = fetch,
  maxRetries = 3,
  baseDelayMs = 600,
  maxDelayMs = 5000,
  sleepFn = defaultSleep,
  randomFn = Math.random,
}) {
  const apiKey = getApiKey();
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY is not set. Add GEMINI_API_KEY to your environment or .env file and restart the server.'
    );
    err.statusCode = 503;
    err.code = 'MISSING_API_KEY';
    throw err;
  }

  const model = getModelName();
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;

  const body = {
    systemInstruction: {
      parts: [{ text: systemInstruction }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: 450,
      ...(responseSchema
        ? {
            responseMimeType: 'application/json',
            responseSchema,
          }
        : {}),
    },
  };

  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        if (isTransientStatus(response.status)) {
          const busyErr = new Error(FRIENDLY_BUSY_MESSAGE);
          busyErr.statusCode = 503;
          busyErr.code = 'COACH_BUSY';
          lastError = busyErr;

          if (attempt < maxRetries) {
            const delayMs = computeBackoffMs(attempt, { baseDelayMs, maxDelayMs, randomFn });
            await sleepFn(delayMs, attempt);
            continue;
          }
          throw busyErr;
        }

        const err = new Error(
          `Gemini API request failed (${response.status}): ${errorText || response.statusText}`
        );
        err.statusCode = response.status === 401 || response.status === 403 ? 502 : response.status;
        err.code = 'GEMINI_API_ERROR';
        throw err;
      }

      const payload = await response.json();
      const text = payload?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || '')
        .join('')
        .trim();

      if (!text) {
        const err = new Error('Gemini API returned an empty response.');
        err.statusCode = 502;
        err.code = 'EMPTY_GEMINI_RESPONSE';
        throw err;
      }

      return { text, model };
    } catch (err) {
      if (err.code === 'GEMINI_API_ERROR' || err.code === 'EMPTY_GEMINI_RESPONSE') {
        throw err;
      }

      const transientErr =
        err.code === 'COACH_BUSY'
          ? err
          : Object.assign(new Error(FRIENDLY_BUSY_MESSAGE), {
              statusCode: 503,
              code: 'COACH_BUSY',
            });
      lastError = transientErr;

      if (attempt < maxRetries) {
        const delayMs = computeBackoffMs(attempt, { baseDelayMs, maxDelayMs, randomFn });
        await sleepFn(delayMs, attempt);
        continue;
      }
      throw transientErr;
    }
  }

  throw lastError || Object.assign(new Error(FRIENDLY_BUSY_MESSAGE), { statusCode: 503, code: 'COACH_BUSY' });
}

export async function requestMoveCoaching(params, optionsOrFetch = fetch) {
  const opts =
    typeof optionsOrFetch === 'function' ? { fetchImpl: optionsOrFetch } : optionsOrFetch || {};
  const includeOpponentMove =
    Boolean(params.wantOpponentMove) &&
    Array.isArray(params.legalReplyMoves) &&
    params.legalReplyMoves.length > 0;

  const { systemInstruction, userPrompt } = buildCoachingPrompt(params);
  const { text, model } = await callGemini({
    systemInstruction,
    userPrompt,
    responseSchema: buildResponseSchema(includeOpponentMove),
    ...opts,
  });

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = {
      assessment: text,
      concept: 'Review piece activity and king safety after each move.',
      followUpQuestion: 'What is your opponent threatening on the next turn?',
    };
  }

  return {
    assessment: String(parsed.assessment || '').trim(),
    concept: String(parsed.concept || '').trim(),
    followUpQuestion: String(parsed.followUpQuestion || '').trim(),
    opponentMove: parsed.opponentMove ? String(parsed.opponentMove).trim() : null,
    model,
  };
}

export async function requestFollowUpReply(params, optionsOrFetch = fetch) {
  const opts =
    typeof optionsOrFetch === 'function' ? { fetchImpl: optionsOrFetch } : optionsOrFetch || {};
  const { systemInstruction, userPrompt } = buildFollowUpReplyPrompt(params);
  const { text, model } = await callGemini({
    systemInstruction,
    userPrompt,
    ...opts,
  });
  return { reply: text, model };
}

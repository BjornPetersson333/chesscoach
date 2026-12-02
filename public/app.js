import { Chess } from '/vendor/chess.js/chess.js';

const boardEl = document.getElementById('board');
const turnIndicatorEl = document.getElementById('turn-indicator');
const gameStatusEl = document.getElementById('game-status-text');
const moveHistoryEl = document.getElementById('move-history');
const phaseFocusTagEl = document.getElementById('phase-focus-tag');
const activeModeBadgeEl = document.getElementById('active-mode-badge');
const coachModeSummaryEl = document.getElementById('coach-mode-summary');
const coachLoadingEl = document.getElementById('coach-loading');
const coachErrorEl = document.getElementById('coach-error');
const feedbackListEl = document.getElementById('feedback-list');
const feedbackEmptyEl = document.getElementById('feedback-empty');
const apiKeyBannerEl = document.getElementById('api-key-banner');
const autoReplyToggleEl = document.getElementById('auto-reply-toggle');

const undoBtn = document.getElementById('undo-btn');
const resetBtn = document.getElementById('reset-btn');
const flipBtn = document.getElementById('flip-btn');
const openModeModalBtn = document.getElementById('open-mode-modal-btn');
const closeModeModalBtn = document.getElementById('close-mode-modal-btn');
const modeModalEl = document.getElementById('mode-modal');
const modeGridEl = document.getElementById('mode-grid');

let phases = [];
let activePhase = {
  id: 'full',
  label: 'Full game',
  tagline: 'End-to-end play from move 1 with adaptive coaching',
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
};

let game = new Chess(activePhase.fen);
let board = null;
let selectedSquare = null;
let isBusy = false;
let hasChosenModeOnce = false;
let suppressNextClick = false;
let lastMoveSquares = null;
let sessionEntries = [];

function clearHighlights() {
  $('#board .square-55d63').removeClass('square-selected square-legal');
}

function applyLastMoveHighlight() {
  $('#board .square-55d63').removeClass('square-last-move');
  if (!lastMoveSquares) return;
  $(`#board .square-${lastMoveSquares.from}`).addClass('square-last-move');
  $(`#board .square-${lastMoveSquares.to}`).addClass('square-last-move');
}

function highlightLegalTargets(square) {
  clearHighlights();
  const legalMoves = game.moves({ square, verbose: true });
  if (legalMoves.length === 0) return false;

  $(`#board .square-${square}`).addClass('square-selected');
  for (const move of legalMoves) {
    $(`#board .square-${move.to}`).addClass('square-legal');
  }
  return true;
}

function updateBoardStatus() {
  const turnLabel = game.turn() === 'w' ? 'White to move' : 'Black to move';
  turnIndicatorEl.textContent = game.isGameOver() ? 'Game over' : turnLabel;

  let statusText = 'In progress';
  if (game.isCheckmate()) {
    const winner = game.turn() === 'w' ? 'Black' : 'White';
    statusText = `Checkmate — ${winner} wins`;
  } else if (game.isStalemate()) {
    statusText = 'Draw by stalemate';
  } else if (game.isDraw()) {
    statusText = 'Draw';
  } else if (game.isCheck()) {
    statusText = 'Check!';
  }
  gameStatusEl.textContent = statusText;

  const pgn = game.pgn();
  moveHistoryEl.textContent = pgn || 'No moves played yet.';
  undoBtn.disabled = isBusy || game.history().length === 0;
  resetBtn.disabled = isBusy;
  applyLastMoveHighlight();
}

function renderFeedbackList() {
  feedbackListEl.innerHTML = '';

  if (sessionEntries.length === 0) {
    feedbackListEl.appendChild(feedbackEmptyEl);
    feedbackEmptyEl.classList.remove('hidden');
    return;
  }

  // Render newest coaching feedback first so the latest move is immediately visible.
  const ordered = [...sessionEntries].reverse();
  ordered.forEach((entry, index) => {
    const card = document.createElement('article');
    card.className = `feedback-card${index === 0 ? ' latest' : ''}`;

    const meta = document.createElement('div');
    meta.className = 'feedback-meta';

    const movePill = document.createElement('span');
    movePill.className = 'move-pill';
    movePill.textContent = `${entry.moveLabel}${entry.opponentReply ? `  (Reply: ${entry.opponentReply})` : ''}`;

    const phasePill = document.createElement('span');
    phasePill.className = 'phase-pill';
    phasePill.textContent = entry.phaseLabel;

    meta.append(movePill, phasePill);
    card.appendChild(meta);

    const sections = [
      { label: 'What the move did', value: entry.assessment },
      { label: 'Concept to learn', value: entry.concept },
      { label: 'Follow-up question', value: entry.followUpQuestion },
    ];

    for (const sec of sections) {
      const block = document.createElement('div');
      block.className = 'feedback-section';
      const lbl = document.createElement('span');
      lbl.className = 'feedback-label';
      lbl.textContent = sec.label;
      const text = document.createElement('span');
      text.textContent = sec.value;
      block.append(lbl, text);
      card.appendChild(block);
    }

    const replyBox = document.createElement('div');
    replyBox.className = 'reply-box';

    if (entry.followUpAnswer) {
      const ans = document.createElement('div');
      ans.className = 'reply-answer';
      ans.innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = 'Coach reply: ';
      ans.append(strong, document.createTextNode(entry.followUpAnswer));
      replyBox.appendChild(ans);
    } else {
      const form = document.createElement('form');
      form.className = 'reply-form';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'reply-input';
      input.placeholder = 'Answer the coach’s question…';
      input.setAttribute('aria-label', 'Answer the coach follow-up question');

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn btn-secondary';
      submitBtn.textContent = 'Ask';

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const studentReply = input.value.trim();
        if (!studentReply || isBusy) return;
        await handleFollowUpReply(entry, studentReply, submitBtn, input);
      });

      form.append(input, submitBtn);
      replyBox.appendChild(form);
    }

    card.appendChild(replyBox);
    feedbackListEl.appendChild(card);
  });
}

function extractCoachErrorMessage(res, data) {
  if (data?.code === 'MISSING_API_KEY') {
    return data.error;
  }
  if (data?.code === 'COACH_BUSY' || res.status === 429 || res.status >= 500) {
    return 'Coach is busy, try again shortly.';
  }
  return data?.error || 'Coach is busy, try again shortly.';
}

async function handleFollowUpReply(entry, studentReply, submitBtn, input) {
  submitBtn.disabled = true;
  input.disabled = true;
  coachErrorEl.classList.add('hidden');

  try {
    const res = await fetch('/api/coach/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fen: entry.fenAfterMove,
        move: entry.san,
        phase: activePhase.id,
        coachEntry: {
          assessment: entry.assessment,
          followUpQuestion: entry.followUpQuestion,
        },
        studentReply,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(extractCoachErrorMessage(res, data));
    }

    entry.followUpAnswer = data.reply;
    renderFeedbackList();
  } catch (err) {
    coachErrorEl.textContent = err.message || 'Coach is busy, try again shortly.';
    coachErrorEl.classList.remove('hidden');
    submitBtn.disabled = false;
    input.disabled = false;
  }
}

function setBusy(nextBusy) {
  isBusy = nextBusy;
  coachLoadingEl.classList.toggle('hidden', !nextBusy);
  updateBoardStatus();
}

async function handleUserMove(moveResult, previousFen) {
  const playerColor = moveResult.color === 'w' ? 'White' : 'Black';
  const moveNumber = Math.ceil(game.history().length / 2);
  const moveLabel = `${moveNumber}${moveResult.color === 'w' ? '.' : '...'} ${moveResult.san}`;
  const fenAfterMove = game.fen();
  const wantOpponentMove = autoReplyToggleEl.checked && !game.isGameOver();

  lastMoveSquares = { from: moveResult.from, to: moveResult.to };
  selectedSquare = null;
  clearHighlights();
  coachErrorEl.classList.add('hidden');
  setBusy(true);

  try {
    const res = await fetch('/api/coach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fen: fenAfterMove,
        previousFen,
        move: moveResult.san,
        playerColor,
        phase: activePhase.id,
        pgn: game.pgn(),
        wantOpponentMove,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(extractCoachErrorMessage(res, data));
    }

    let opponentReplySan = null;
    if (wantOpponentMove && data.opponentMove && !game.isGameOver()) {
      try {
        const replyMove = game.move(data.opponentMove);
        if (replyMove) {
          opponentReplySan = replyMove.san;
          lastMoveSquares = { from: replyMove.from, to: replyMove.to };
          board.position(game.fen(), true);
        }
      } catch {
        // Ignore if opponent move could not be applied cleanly.
      }
    }

    sessionEntries.push({
      id: Date.now(),
      san: moveResult.san,
      moveLabel,
      phaseLabel: activePhase.label,
      fenAfterMove,
      assessment: data.assessment,
      concept: data.concept,
      followUpQuestion: data.followUpQuestion,
      opponentReply: opponentReplySan,
      movesAdded: opponentReplySan ? 2 : 1,
      historyLenAfter: game.history().length,
      followUpAnswer: null,
    });

    renderFeedbackList();
  } catch (err) {
    coachErrorEl.textContent = err.message || 'Coach is busy, try again shortly.';
    coachErrorEl.classList.remove('hidden');
  } finally {
    setBusy(false);
  }
}

function tryPlayMove(from, to) {
  const previousFen = game.fen();
  try {
    const moveResult = game.move({ from, to, promotion: 'q' });
    if (!moveResult) return null;
    return { moveResult, previousFen };
  } catch {
    return null;
  }
}

function onDragStart(_source, piece) {
  if (isBusy || game.isGameOver()) return false;
  if (game.turn() === 'w' && piece.startsWith('b')) return false;
  if (game.turn() === 'b' && piece.startsWith('w')) return false;
  return true;
}

function onDrop(source, target) {
  if (source === target) {
    handleSquareClick(source);
    suppressNextClick = true;
    setTimeout(() => {
      suppressNextClick = false;
    }, 100);
    return 'snapback';
  }

  clearHighlights();
  selectedSquare = null;

  const played = tryPlayMove(source, target);
  if (!played) {
    return 'snapback';
  }

  suppressNextClick = true;
  setTimeout(() => {
    suppressNextClick = false;
  }, 100);

  handleUserMove(played.moveResult, played.previousFen);
}

function onSnapEnd() {
  board.position(game.fen(), false);
  applyLastMoveHighlight();
}

function handleSquareClick(square) {
  if (suppressNextClick || isBusy || game.isGameOver()) return;

  // Attempt move if a piece is already selected and user clicked a destination square.
  if (selectedSquare && selectedSquare !== square) {
    const played = tryPlayMove(selectedSquare, square);
    if (played) {
      board.position(game.fen(), true);
      handleUserMove(played.moveResult, played.previousFen);
      return;
    }
  }

  // Toggle off if clicking the already-selected square.
  if (selectedSquare === square) {
    selectedSquare = null;
    clearHighlights();
    return;
  }

  const piece = game.get(square);
  if (piece && piece.color === game.turn()) {
    selectedSquare = square;
    highlightLegalTargets(square);
  } else {
    selectedSquare = null;
    clearHighlights();
  }
}

function startPhase(phase) {
  activePhase = phase;
  hasChosenModeOnce = true;
  game = new Chess(phase.fen);
  selectedSquare = null;
  lastMoveSquares = null;
  sessionEntries = [];
  coachErrorEl.classList.add('hidden');

  activeModeBadgeEl.textContent = `Mode: ${phase.label}`;
  phaseFocusTagEl.textContent = `${phase.label} focus`;
  coachModeSummaryEl.textContent = `${phase.label}: ${phase.tagline}`;

  if (board) {
    board.position(game.fen(), false);
  }
  clearHighlights();
  updateBoardStatus();
  renderFeedbackList();
  renderModeCards();
  modeModalEl.classList.add('hidden');
  closeModeModalBtn.classList.remove('hidden');
}

function renderModeCards() {
  modeGridEl.innerHTML = '';
  for (const phase of phases) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mode-option${phase.id === activePhase.id && hasChosenModeOnce ? ' selected' : ''}`;
    btn.dataset.phaseId = phase.id;

    const title = document.createElement('span');
    title.className = 'mode-option-title';
    title.textContent = phase.label;

    const tagline = document.createElement('span');
    tagline.className = 'mode-option-tagline';
    tagline.textContent = phase.tagline;

    btn.append(title, tagline);
    btn.addEventListener('click', () => startPhase(phase));
    modeGridEl.appendChild(btn);
  }
}

function initBoard() {
  board = window.Chessboard(boardEl, {
    draggable: true,
    snapbackSpeed: 0,
    position: game.fen(),
    pieceTheme: '/img/chesspieces/{piece}.svg',
    onDragStart,
    onDrop,
    onSnapEnd,
  });

  $('#board').on('click', '.square-55d63', function onSquareClicked() {
    const square = $(this).attr('data-square');
    if (square) {
      handleSquareClick(square);
    }
  });

  window.addEventListener('resize', () => {
    if (board) board.resize();
  });
}

undoBtn.addEventListener('click', () => {
  if (isBusy || game.history().length === 0) return;
  const lastEntry = sessionEntries[sessionEntries.length - 1];
  if (lastEntry && lastEntry.historyLenAfter === game.history().length) {
    for (let i = 0; i < lastEntry.movesAdded; i += 1) {
      game.undo();
    }
    sessionEntries.pop();
  } else {
    game.undo();
  }
  selectedSquare = null;
  lastMoveSquares = null;
  clearHighlights();
  board.position(game.fen(), false);
  updateBoardStatus();
  renderFeedbackList();
});

resetBtn.addEventListener('click', () => {
  if (isBusy) return;
  startPhase(activePhase);
});

flipBtn.addEventListener('click', () => {
  if (board) {
    board.flip();
    applyLastMoveHighlight();
  }
});

openModeModalBtn.addEventListener('click', () => {
  renderModeCards();
  modeModalEl.classList.remove('hidden');
});

closeModeModalBtn.addEventListener('click', () => {
  modeModalEl.classList.add('hidden');
});

async function bootstrap() {
  initBoard();
  updateBoardStatus();

  try {
    const [healthRes, phasesRes] = await Promise.all([
      fetch('/api/health'),
      fetch('/api/phases'),
    ]);

    const health = await healthRes.json();
    apiKeyBannerEl.classList.toggle('hidden', Boolean(health.apiKeyConfigured));

    const phasesData = await phasesRes.json();
    phases = phasesData.phases || [];
    renderModeCards();
  } catch (err) {
    coachErrorEl.textContent = `Could not initialize ChessCoach: ${err.message}`;
    coachErrorEl.classList.remove('hidden');
  }
}

bootstrap();

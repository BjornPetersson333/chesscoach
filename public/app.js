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
const saveGameBtn = document.getElementById('save-game-btn');
const savedGamesListEl = document.getElementById('saved-games-list');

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

  // Show just the moves in the history panel. The full PGN (with the standard header
  // tags and result token) is still used internally for saving and reloading games.
  const fullPgn = game.pgn();
  const movesOnly = fullPgn
    .replace(/\[[^\]]*\]\s*/g, '') // drop [Event "?"], [Date ...], etc.
    .replace(/\s*\*\s*$/, '') // drop a trailing "*" (game-in-progress result)
    .trim();
  moveHistoryEl.textContent = movesOnly || 'No moves played yet.';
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

    // Opponent explanation — sits above the follow-up question.
    if (entry.opponentReply) {
      const oppBlock = document.createElement('div');
      oppBlock.className = 'opponent-explain';

      if (entry.opponentExplanation) {
        const lbl = document.createElement('span');
        lbl.className = 'feedback-label';
        lbl.textContent = `Why the opponent played ${entry.opponentReply}`;
        const text = document.createElement('div');
        text.className = 'opponent-answer';
        text.textContent = entry.opponentExplanation;
        oppBlock.append(lbl, text);
      } else {
        const explainBtn = document.createElement('button');
        explainBtn.type = 'button';
        explainBtn.className = 'explain-btn';
        explainBtn.textContent = `Why did the opponent play ${entry.opponentReply}?`;
        explainBtn.addEventListener('click', () => handleExplainOpponent(entry, explainBtn));
        oppBlock.appendChild(explainBtn);
      }

      card.appendChild(oppBlock);
    }

    // Follow-up question (after the opponent explanation).
    if (entry.followUpQuestion) {
      const fuBlock = document.createElement('div');
      fuBlock.className = 'feedback-section';
      const lbl = document.createElement('span');
      lbl.className = 'feedback-label';
      lbl.textContent = 'Follow-up question';
      const text = document.createElement('span');
      text.textContent = entry.followUpQuestion;
      fuBlock.append(lbl, text);
      card.appendChild(fuBlock);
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
      submitBtn.textContent = 'Send answer';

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

async function handleExplainOpponent(entry, btn) {
  if (isBusy) return;
  btn.disabled = true;
  const originalLabel = btn.textContent;
  btn.textContent = 'Thinking…';
  coachErrorEl.classList.add('hidden');

  try {
    const res = await fetch('/api/explain-opponent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fen: entry.fenAfterOpponent,
        previousFen: entry.fenAfterMove,
        move: entry.opponentReply,
        playerColor: entry.playerColor,
        phase: activePhase.id,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(extractCoachErrorMessage(res, data));
    }

    entry.opponentExplanation = data.explanation;
    renderFeedbackList();
  } catch (err) {
    coachErrorEl.textContent = err.message || 'Coach is busy, try again shortly.';
    coachErrorEl.classList.remove('hidden');
    btn.disabled = false;
    btn.textContent = originalLabel;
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
      playerColor,
      fenAfterMove,
      fenAfterOpponent: opponentReplySan ? game.fen() : null,
      assessment: data.assessment,
      concept: data.concept,
      followUpQuestion: data.followUpQuestion,
      engine: data.engine || null,
      opponentReply: opponentReplySan,
      opponentExplanation: null,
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

// --- Saved games (persistence) ---

function describeSavedGame(summary) {
  const when = summary.updatedAt ? new Date(summary.updatedAt).toLocaleString('sv-SE') : '';
  const moves = `${summary.moves || 0} move${summary.moves === 1 ? '' : 's'}`;
  return `${summary.phase || 'full'} · ${moves}${when ? ` · ${when}` : ''}`;
}

function renderSavedGames(list) {
  savedGamesListEl.innerHTML = '';

  if (!Array.isArray(list) || list.length === 0) {
    savedGamesListEl.textContent = 'No saved games yet.';
    return;
  }

  for (const summary of list) {
    const row = document.createElement('div');
    row.className = 'saved-game-row';

    const info = document.createElement('div');
    info.className = 'saved-game-info';
    const title = document.createElement('span');
    title.className = 'saved-game-title';
    title.textContent = summary.title;
    const meta = document.createElement('span');
    meta.className = 'saved-game-meta';
    meta.textContent = describeSavedGame(summary);
    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'saved-game-actions';

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'btn btn-secondary';
    loadBtn.textContent = 'Open';
    loadBtn.addEventListener('click', () => handleLoadGame(summary.id));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-secondary saved-game-delete';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => handleDeleteSavedGame(summary.id, summary.title));

    actions.append(loadBtn, delBtn);
    row.append(info, actions);
    savedGamesListEl.appendChild(row);
  }
}

async function refreshSavedGames() {
  try {
    const res = await fetch('/api/games');
    const data = await res.json().catch(() => ({}));
    renderSavedGames(data.games || []);
  } catch {
    savedGamesListEl.textContent = 'Could not load saved games.';
  }
}

async function handleSaveGame() {
  if (isBusy) return;
  if (game.history().length === 0) {
    coachErrorEl.textContent = 'Play at least one move before saving a game.';
    coachErrorEl.classList.remove('hidden');
    return;
  }

  saveGameBtn.disabled = true;
  const originalLabel = saveGameBtn.textContent;
  saveGameBtn.textContent = 'Saving…';
  coachErrorEl.classList.add('hidden');

  // Record the side the human has been playing (from the latest coached move).
  const lastEntry = sessionEntries[sessionEntries.length - 1];
  const payload = {
    title: `${activePhase.label} · ${new Date().toLocaleString('sv-SE')}`,
    playerColor: lastEntry ? lastEntry.playerColor : 'White',
    phase: activePhase.id,
    phaseLabel: activePhase.label,
    pgn: game.pgn(),
    fen: game.fen(),
    status: gameStatusEl.textContent,
    entries: sessionEntries,
  };

  try {
    const res = await fetch('/api/games', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Save failed');
    await refreshSavedGames();
  } catch {
    coachErrorEl.textContent = 'Could not save the game. Please try again.';
    coachErrorEl.classList.remove('hidden');
  } finally {
    saveGameBtn.disabled = false;
    saveGameBtn.textContent = originalLabel;
  }
}

async function handleLoadGame(id) {
  if (isBusy) return;
  coachErrorEl.classList.add('hidden');
  try {
    const res = await fetch(`/api/games/${encodeURIComponent(id)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.game) throw new Error('Load failed');
    applyLoadedGame(data.game);
  } catch {
    coachErrorEl.textContent = 'Could not open that saved game.';
    coachErrorEl.classList.remove('hidden');
  }
}

async function handleDeleteSavedGame(id, title) {
  if (!window.confirm(`Delete saved game "${title}"?`)) return;
  try {
    const res = await fetch(`/api/games/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Delete failed');
    await refreshSavedGames();
  } catch {
    coachErrorEl.textContent = 'Could not delete that saved game.';
    coachErrorEl.classList.remove('hidden');
  }
}

function applyLoadedGame(saved) {
  const phase = phases.find((p) => p.id === saved.phase) || activePhase;
  activePhase = phase;
  hasChosenModeOnce = true;

  // Prefer replaying the PGN so the full move history is restored; fall back to the FEN.
  let restored = new Chess();
  let ok = false;
  if (saved.pgn) {
    try {
      restored.loadPgn(saved.pgn);
      ok = true;
    } catch {
      ok = false;
    }
  }
  if (!ok && saved.fen) {
    try {
      restored = new Chess(saved.fen);
      ok = true;
    } catch {
      ok = false;
    }
  }
  if (!ok) restored = new Chess(phase.fen);
  game = restored;

  sessionEntries = Array.isArray(saved.entries) ? saved.entries : [];
  selectedSquare = null;
  lastMoveSquares = null;
  coachErrorEl.classList.add('hidden');

  activeModeBadgeEl.textContent = `Mode: ${phase.label}`;
  phaseFocusTagEl.textContent = `${phase.label} focus`;
  coachModeSummaryEl.textContent = `Opened: ${saved.title}`;

  if (board) board.position(game.fen(), false);
  clearHighlights();
  updateBoardStatus();
  renderFeedbackList();
  modeModalEl.classList.add('hidden');
}

if (saveGameBtn) {
  saveGameBtn.addEventListener('click', handleSaveGame);
}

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
    await refreshSavedGames();
  } catch (err) {
    coachErrorEl.textContent = `Could not initialize ChessCoach: ${err.message}`;
    coachErrorEl.classList.remove('hidden');
  }
}

bootstrap();

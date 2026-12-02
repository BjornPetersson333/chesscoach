export const TRAINING_PHASES = {
  opening: {
    id: 'opening',
    label: 'Opening',
    tagline: 'Development, center control, and king safety',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    coachFocus:
      'Focus specifically on OPENING principles: controlling the center, rapid piece development, avoiding moving the same piece twice unnecessarily, and getting the king castled safely.',
  },
  middlegame: {
    id: 'middlegame',
    label: 'Middlegame',
    tagline: 'Piece coordination, plans, and tactical awareness',
    fen: 'r1bq1rk1/bpp2ppp/p1np1n2/4p3/4P3/1BPP1N2/PP1N1PPP/R1BQ1RK1 w - - 0 9',
    coachFocus:
      'Focus specifically on MIDDLEGAME principles: improving your worst-placed piece, creating or preventing pawn breaks, piece coordination, king safety, and spotting tactical threats.',
  },
  endgame: {
    id: 'endgame',
    label: 'Endgame',
    tagline: 'King activity, passed pawns, and rook placement',
    fen: '8/7p/4k1p1/p2r1p2/P4P1P/4K1P1/2R5/8 w - - 0 38',
    coachFocus:
      'Focus specifically on ENDGAME principles: activating the king toward the center, putting rooks behind passed pawns or on open files, avoiding pawn weaknesses, and converting or holding space.',
  },
  full: {
    id: 'full',
    label: 'Full game',
    tagline: 'End-to-end play from move 1 with adaptive coaching',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    coachFocus:
      'Adapt your feedback to whatever phase the game is currently in (opening principles early, planning and tactics in the middlegame, king activity and pawn technique in the endgame).',
  },
};

export function getPhaseConfig(phaseId) {
  return TRAINING_PHASES[phaseId] || TRAINING_PHASES.full;
}

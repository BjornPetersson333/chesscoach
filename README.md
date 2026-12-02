# ChessCoach

ChessCoach is a minimal AI-powered chess training web app that helps players improve by learning directly from their own moves.

## Features

- **Interactive legal-move chessboard** powered by [`chessboard.js`](https://chessboardjs.com/) and [`chess.js`](https://github.com/jhlywa/chess.js), supporting both **drag-and-drop** and **click-to-move** with legal target highlighting.
- **Gemini AI Coach** (`POST /api/coach`): after each move, sends the board position (FEN), move played, and selected training phase to the Google Gemini API and displays brief, plain-language feedback:
  - What the move did well or badly
  - One chess concept to learn
  - A short follow-up question (with an inline reply box to discuss your answer with the coach)
- **Phase-focused training modes**:
  - **Opening** — starts from the standard initial position (`rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1`) and focuses on development, center control, and king safety.
  - **Middlegame** — starts from a representative Giuoco Pianissimo middlegame FEN and focuses on piece coordination, plans, and tactics.
  - **Endgame** — starts from a representative rook-and-pawn endgame FEN and focuses on king activity, rook placement, and pawn structure.
  - **Full game** — starts from move 1 and adapts coaching as the game progresses.
- **Running session feedback list**: keeps all coaching cards from the current session visible so you can review how your decisions evolved.
- **Optional opponent auto-reply**: let the AI play a legal reply move automatically, or uncheck **Opponent auto-reply** to play both sides manually.

## Setup

### Prerequisites

- Node.js 20+ (tested on Node 26)
- A Google Gemini API key (`GEMINI_API_KEY`)

### Installation

```bash
npm install
```

### Configuration

Copy `.env.example` to `.env` (or export `GEMINI_API_KEY` in your shell):

```bash
cp .env.example .env
```

Edit `.env` and set your key:

```env
GEMINI_API_KEY=your_actual_gemini_api_key
# Optional: override the default model (defaults to gemini-flash-lite-latest)
# GEMINI_MODEL=gemini-flash-lite-latest
# Optional: override port (defaults to 3000)
# PORT=3000
```

> **Security note:** Never hardcode your API key or commit `.env` to version control. `.gitignore` excludes `.env` and `.env.local`.

### Running the App

```bash
npm start
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

### Running Tests

```bash
npm test
```

## Architecture

- `server.js` — Node HTTP server serving static assets, vendored frontend dependencies (`chessboard.js`, `chess.js`, `jquery`), and JSON API endpoints (`/api/health`, `/api/phases`, `/api/coach`, `/api/coach/reply`).
- `src/phases.js` — Starting FENs and coaching focus instructions for Opening, Middlegame, Endgame, and Full game modes.
- `src/gemini.js` — Prompt builders and structured JSON calls to the Google Gemini `generateContent` API using `process.env.GEMINI_API_KEY`.
- `public/` — Browser UI (`index.html`, `styles.css`, `app.js`, and local SVG piece assets under `public/img/chesspieces/`).

## Planned next steps

Currently, ChessCoach sends positions directly to Gemini without an engine or opening database, and includes an explicit UI notice explaining these limitations. Planned next steps are:

1. **Stockfish engine grounding for accurate evaluation**: Run Stockfish (e.g., via WebAssembly or a local UCI worker) before calling Gemini so the coach receives objective centipawn/mate evaluations, missed tactics, and best-move alternatives—eliminating tactical hallucinations and grounding plain-language explanations in real chess truth.
2. **Master/grandmaster move data from similar positions**: Query master game databases (such as the **Lichess Masters opening explorer** API) to show what strong master and grandmaster players played in the current or similar positions, along with win/draw/loss statistics.
3. **Deeper per-phase training**: Expand each mode (Opening, Middlegame, Endgame) from a single representative FEN into curated puzzle/sparring themes (e.g., pawn breaks, bishop vs. knight endgames, king opposition, and specific opening repertoires).
4. **Learning from the user's recurring mistakes over time**: Persist anonymized session summaries and mistake tags (e.g., hanging pieces, delayed castling, passive rooks) across sessions so the coach can highlight recurring habits and tailor future training positions to the player's weaknesses.

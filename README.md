# ♟️ ChessCoach

ChessCoach is an AI-powered chess training web app that helps players improve by learning directly from their own moves — with coaching **grounded in a real chess engine**, so the advice is accurate instead of guesswork.

**Live demo:** http://13.61.189.77:3000 — running on AWS EC2.
![ChessCoach — engine-grounded AI chess coaching](chesscoach-screenshot.png)

## Features

- **Engine-grounded AI coaching.** Before every tip, the position is analysed by **Stockfish 19** (WebAssembly, running locally in Node). Stockfish's objective evaluation and best move are passed to the Google Gemini API as ground truth, so the coach explains real chess facts in plain language instead of hallucinating tactics.
- **Interactive legal-move chessboard** powered by [`chessboard.js`](https://chessboardjs.com/) and [`chess.js`](https://github.com/jhlywa/chess.js), with **drag-and-drop** and **click-to-move**, legal-target highlighting, and board flipping.
- **Per-move coaching** (`POST /api/coach`): what the move did well or badly, one chess concept to learn, and a short follow-up question — with an inline reply box to discuss your answer with the coach.
- **Opponent-move explanations** (`POST /api/explain-opponent`): get inside the opponent's head — what their last move develops, attacks, controls, or threatens, and what you should watch out for.
- **Graceful engine-only fallback.** If the AI service is busy or rate-limited, ChessCoach still gives useful, position-specific feedback from the engine alone — coaching never just fails.
- **Phase-focused training modes:**
  - **Opening** — development, center control, and king safety.
  - **Middlegame** — piece coordination, plans, and tactics.
  - **Endgame** — king activity, rook placement, and pawn structure.
  - **Full game** — starts from move 1 and adapts as the game progresses.
- **Save & revisit games** (`/api/games`): games are persisted as JSON so you can reopen and review earlier sessions.
- **Running session feedback:** all coaching cards from the current session stay visible, so you can see how your decisions evolved.

## Tech stack

Node.js (ES modules, built-in `http` server) · Google Gemini API · **Stockfish 19** (WASM) · chess.js · chessboard.js · deployed on **AWS EC2** as a systemd service.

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

> **Security note:** Never hardcode your API key or commit `.env` to version control. `.gitignore` excludes `.env` and `.env.local`, and the key is read only from the environment.

### Running the app

```bash
npm start
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

### Running tests

```bash
npm test
```

## Architecture

- `server.js` — Node HTTP server serving static assets, vendored frontend dependencies (`chessboard.js`, `chess.js`, `jquery`), and the JSON API (`/api/health`, `/api/phases`, `/api/coach`, `/api/coach/reply`, `/api/explain-opponent`, `/api/games`). Also contains the engine-only fallback coaching used when the AI service is unavailable.
- `src/stockfish.js` — objective analysis via the Stockfish engine (WASM, runs locally in Node); grounds the coach in real evaluations and best moves before Gemini is called.
- `src/gemini.js` — prompt builders and structured JSON calls to the Google Gemini `generateContent` API, using `process.env.GEMINI_API_KEY`.
- `src/phases.js` — starting FENs and coaching focus for Opening, Middlegame, Endgame, and Full game modes.
- `src/gameStorage.js` — save, list, load, and delete persisted games.
- `public/` — browser UI (`index.html`, `styles.css`, `app.js`, and local SVG piece assets under `public/img/chesspieces/`).
- `test/` — tests run with the built-in Node test runner.

## Deployment

ChessCoach runs live on **AWS EC2** as a `systemd` service (auto-restart on failure), serving on port 3000. The Gemini API key is supplied through an environment variable on the server — never committed to the repository.

## Roadmap

- **Master/grandmaster move data** from similar positions (e.g. the Lichess Masters opening explorer API), with win/draw/loss statistics.
- **Deeper per-phase training**: expand each mode from a single representative position into curated puzzle/sparring themes (pawn breaks, bishop vs. knight endgames, king opposition, specific opening repertoires).
- **Learning from recurring mistakes over time**: persist per-move engine data and mistake tags across sessions so the coach can surface recurring habits (e.g. hanging pieces, delayed castling, passive rooks) and tailor future training to the player's weaknesses.
- **Multi-provider AI fallback**: support additional AI providers so coaching stays available if one service is down.

## License

See [`LICENSE`](LICENSE). All rights reserved — please ask before reusing the code.

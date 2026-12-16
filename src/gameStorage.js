// src/gameStorage.js
// Simple, dependency-free persistence for saved games. Stores everything in a single
// JSON file (data/games.json) so a whole game — moves, position, and the full coaching
// history — survives a page reload or server restart ("minne av allt").
//
// Deliberately file-based: no database server and no native modules to install, which
// keeps setup trivial on Windows. The small API below (listGames / getGame / saveGame /
// deleteGame) is what the rest of the app talks to, so swapping JSON for SQLite later
// would only mean reimplementing these four functions.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');
const GAMES_FILE = path.join(DATA_DIR, 'games.json');

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(GAMES_FILE)) fs.writeFileSync(GAMES_FILE, '[]', 'utf8');
}

function readAll() {
  ensureStore();
  try {
    const raw = fs.readFileSync(GAMES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    // If the file is somehow corrupt, don't crash the app — start from empty.
    return [];
  }
}

function writeAll(games) {
  ensureStore();
  fs.writeFileSync(GAMES_FILE, JSON.stringify(games, null, 2), 'utf8');
}

function makeId() {
  return `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function defaultTitle(now) {
  return `Game ${new Date(now).toLocaleString('sv-SE')}`;
}

// A lightweight summary used for the "Saved games" list (no heavy coaching payload).
function toSummary(g) {
  return {
    id: g.id,
    title: g.title,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
    playerColor: g.playerColor,
    phase: g.phase,
    status: g.status,
    moves: Array.isArray(g.entries) ? g.entries.length : 0,
  };
}

// Saved games, newest first.
export function listGames() {
  return readAll()
    .map(toSummary)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export function getGame(id) {
  return readAll().find((g) => g.id === id) || null;
}

// Create a new saved game, or update an existing one when a matching id is supplied.
export function saveGame(game = {}) {
  const games = readAll();
  const now = new Date().toISOString();

  if (game.id) {
    const idx = games.findIndex((g) => g.id === game.id);
    if (idx !== -1) {
      games[idx] = {
        ...games[idx],
        ...game,
        id: games[idx].id,
        createdAt: games[idx].createdAt,
        updatedAt: now,
      };
      writeAll(games);
      return games[idx];
    }
  }

  const record = {
    id: makeId(),
    title: (game.title && String(game.title).trim()) || defaultTitle(now),
    createdAt: now,
    updatedAt: now,
    playerColor: game.playerColor || 'White',
    phase: game.phase || 'full',
    phaseLabel: game.phaseLabel || '',
    pgn: game.pgn || '',
    fen: game.fen || '',
    status: game.status || '',
    entries: Array.isArray(game.entries) ? game.entries : [],
  };
  games.push(record);
  writeAll(games);
  return record;
}

export function deleteGame(id) {
  const games = readAll();
  const next = games.filter((g) => g.id !== id);
  if (next.length === games.length) return false;
  writeAll(next);
  return true;
}

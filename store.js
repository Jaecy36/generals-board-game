// All-time leaderboard storage. Two back ends with the same interface:
//   - Postgres when DATABASE_URL is set (needed on Render, whose disk is wiped on every restart);
//   - a JSON file in DATA_DIR (default ./data) otherwise, for local play.
// Players are keyed by callsign, case-insensitive. Win = 3 points, draw = 1, loss = 0.
const fs = require('fs');
const path = require('path');

const POINTS = { win: 3, draw: 1, loss: 0 };

const playerKey = (name) => String(name || '').trim().toLowerCase();

// result: { blue: name, red: name, winner: 'blue' | 'red' | 'draw' } -> per-player outcomes.
// Returns null when the game should not count (missing names, or the same callsign on both sides).
function outcomes(result) {
  const names = { blue: String(result.blue || '').trim(), red: String(result.red || '').trim() };
  if (!names.blue || !names.red || playerKey(names.blue) === playerKey(names.red)) return null;
  return ['blue', 'red'].map((color) => ({
    key: playerKey(names[color]),
    name: names[color],
    outcome: result.winner === 'draw' ? 'draw' : result.winner === color ? 'win' : 'loss'
  }));
}

function applyOutcome(row, { name, outcome }, now) {
  const r = row || { name, wins: 0, losses: 0, draws: 0, points: 0, streak: 0, bestStreak: 0, lastPlayed: null };
  r.name = name; // keep the latest spelling of the callsign
  if (outcome === 'win') r.wins += 1;
  if (outcome === 'loss') r.losses += 1;
  if (outcome === 'draw') r.draws += 1;
  r.points += POINTS[outcome];
  r.streak = outcome === 'win' ? r.streak + 1 : 0;
  r.bestStreak = Math.max(r.bestStreak, r.streak);
  r.lastPlayed = now;
  return r;
}

function sortRows(rows) {
  return rows.sort((a, b) => b.points - a.points || b.wins - a.wins || a.losses - b.losses || a.name.localeCompare(b.name));
}

// ---------- JSON file ----------

function fileStore(dir) {
  const file = path.join(dir, 'leaderboard.json');
  let players = {};
  let queue = Promise.resolve(); // writes happen one at a time

  return {
    kind: 'file',
    async init() {
      fs.mkdirSync(dir, { recursive: true });
      try {
        players = JSON.parse(fs.readFileSync(file, 'utf8')).players || {};
      } catch (e) {
        if (e.code !== 'ENOENT') console.error('Leaderboard file unreadable, starting empty:', e.message);
        players = {};
      }
    },
    record(result) {
      const rows = outcomes(result);
      if (!rows) return Promise.resolve(false);
      const now = new Date().toISOString();
      for (const o of rows) players[o.key] = applyOutcome(players[o.key], o, now);
      const json = JSON.stringify({ players }, null, 2);
      queue = queue.then(() => {
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, json); // write then rename, so a crash never leaves half a file
        fs.renameSync(tmp, file);
      });
      return queue.then(() => true);
    },
    async top(limit = 50) {
      return sortRows(Object.values(players).map((p) => ({ ...p }))).slice(0, limit);
    }
  };
}

// ---------- Postgres ----------

const CREATE_SQL = `CREATE TABLE IF NOT EXISTS players (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  last_played TIMESTAMPTZ
)`;

const UPSERT_SQL = `INSERT INTO players (key, name, wins, losses, draws, points, streak, best_streak, last_played)
VALUES ($1, $2, $3, $4, $5, $6, $3, $3, $7)
ON CONFLICT (key) DO UPDATE SET
  name = EXCLUDED.name,
  wins = players.wins + EXCLUDED.wins,
  losses = players.losses + EXCLUDED.losses,
  draws = players.draws + EXCLUDED.draws,
  points = players.points + EXCLUDED.points,
  -- best_streak comes before streak: Postgres reads the old row for every SET, but pg-mem
  -- (used in the tests) applies them in order.
  best_streak = CASE WHEN EXCLUDED.wins > 0 AND players.streak + 1 > players.best_streak
    THEN players.streak + 1 ELSE players.best_streak END,
  streak = CASE WHEN EXCLUDED.wins > 0 THEN players.streak + 1 ELSE 0 END,
  last_played = EXCLUDED.last_played`;

const TOP_SQL = `SELECT name, wins, losses, draws, points, streak, best_streak, last_played FROM players
ORDER BY points DESC, wins DESC, losses ASC, name ASC LIMIT $1`;

// pool: anything with query(text, params) -> { rows }, e.g. a pg.Pool.
function pgStore(pool) {
  return {
    kind: 'postgres',
    async init() {
      await pool.query(CREATE_SQL);
    },
    async record(result) {
      const rows = outcomes(result);
      if (!rows) return false;
      const now = new Date();
      for (const o of rows) {
        const win = o.outcome === 'win' ? 1 : 0;
        await pool.query(UPSERT_SQL, [o.key, o.name, win, o.outcome === 'loss' ? 1 : 0, o.outcome === 'draw' ? 1 : 0, POINTS[o.outcome], now]);
      }
      return true;
    },
    async top(limit = 50) {
      const { rows } = await pool.query(TOP_SQL, [limit]);
      return rows.map((r) => ({
        name: r.name,
        wins: r.wins,
        losses: r.losses,
        draws: r.draws,
        points: r.points,
        streak: r.streak,
        bestStreak: r.best_streak,
        lastPlayed: r.last_played instanceof Date ? r.last_played.toISOString() : r.last_played
      }));
    }
  };
}

function createStore(env = process.env) {
  if (env.DATABASE_URL) {
    const { Pool } = require('pg');
    const local = /localhost|127\.0\.0\.1/.test(env.DATABASE_URL);
    const pool = new Pool({ connectionString: env.DATABASE_URL, ssl: local ? false : { rejectUnauthorized: false } });
    return pgStore(pool);
  }
  return fileStore(env.DATA_DIR || path.join(__dirname, 'data'));
}

module.exports = { createStore, fileStore, pgStore, outcomes, playerKey, POINTS };

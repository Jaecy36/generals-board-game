// Storage for accounts, guests, sessions, per-user stats and saved layouts.
// Two back ends with the same async interface:
//   - Postgres when DATABASE_URL is set (needed on Render, whose disk is wiped on every restart);
//   - a JSON file in DATA_DIR (default ./data) otherwise, for local play.
// Scoring: win = 3 points, draw = 1, loss = 0. Users are keyed by usernameKey (case-insensitive).
// The v0.3 `players` table and data/leaderboard.json are left alone (neither read nor dropped).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { usernameKey } = require('./auth');
const { validateLayout } = require('./game');

const POINTS = { win: 3, draw: 1, loss: 0 };
const MAX_LAYOUTS = 5;
const MAX_LAYOUT_NAME = 24;

const newId = () => crypto.randomBytes(6).toString('hex');
const toDate = (v) => (v == null ? null : v instanceof Date ? v : new Date(v));

// result: { blue: userId, red: userId, winner } -> per-user outcomes, or null if it should not count.
function outcomes(result) {
  if (!result.blue || !result.red || result.blue === result.red) return null;
  return ['blue', 'red'].map((color) => ({
    userId: result[color],
    outcome: result.winner === 'draw' ? 'draw' : result.winner === color ? 'win' : 'loss'
  }));
}

function applyOutcome(row, outcome, now) {
  const r = row || { wins: 0, losses: 0, draws: 0, points: 0, streak: 0, bestStreak: 0 };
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
  return rows.sort((a, b) => b.points - a.points || b.wins - a.wins || a.losses - b.losses || a.username.localeCompare(b.username));
}

// Shared layout-name check. Returns { name } (trimmed) or { error }.
function cleanLayoutName(name) {
  const n = String(name == null ? '' : name).trim();
  if (!n) return { error: 'Give the layout a name.' };
  if (n.length > MAX_LAYOUT_NAME) return { error: `Layout names can be at most ${MAX_LAYOUT_NAME} characters.` };
  return { name: n };
}

const notFound = { ok: false, error: 'Layout not found.' };
const nameTaken = { ok: false, error: 'You already have a layout with that name.' };

// ---------- JSON file ----------

const lockPath = (dir) => path.join(dir, 'server.lock');

function lockPid(dir) {
  try {
    return parseInt(fs.readFileSync(lockPath(dir), 'utf8'), 10);
  } catch {
    return NaN;
  }
}

function isFileLocked(dir) {
  const pid = lockPid(dir);
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // alive but owned by someone else
  }
}

function fileStore(dir) {
  const file = path.join(dir, 'store.json');
  let db = { users: {}, sessions: {}, stats: {}, layouts: {} };
  let queue = Promise.resolve(); // writes happen one at a time

  const persist = () => {
    const json = JSON.stringify(db, null, 2);
    const p = queue.then(() => {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, json); // write then rename, so a crash never leaves half a file
      fs.renameSync(tmp, file);
    });
    queue = p.catch(() => {}); // one failed write must not fail every later one
    return p;
  };

  const pubUser = (u) => ({
    id: u.id,
    username: u.username,
    guest: u.guest,
    skin: u.skin || null,
    createdAt: new Date(u.createdAt),
    lastPlayed: toDate(u.lastPlayed),
    renamedAt: toDate(u.renamedAt)
  });
  const byKey = (key) => Object.values(db.users).find((u) => usernameKey(u.username) === key);
  const userLayouts = (userId) => Object.values(db.layouts).filter((l) => l.userId === userId);
  const pubLayout = (l) => ({ id: l.id, name: l.name, isDefault: l.isDefault, cells: l.cells.map((c) => ({ ...c })) });

  function removeUser(id) {
    delete db.users[id];
    delete db.stats[id];
    for (const [t, s] of Object.entries(db.sessions)) if (s.userId === id) delete db.sessions[t];
    for (const [lid, l] of Object.entries(db.layouts)) if (l.userId === id) delete db.layouts[lid];
  }

  return {
    kind: 'file',
    async init() {
      fs.mkdirSync(dir, { recursive: true });
      if (isFileLocked(dir) && lockPid(dir) !== process.pid) {
        throw new Error(`Another server is using this data folder (${lockPath(dir)}). Stop it first, or delete that file if no server is running.`);
      }
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        db = { users: {}, sessions: {}, stats: {}, layouts: {}, ...data };
      } catch (e) {
        if (e.code !== 'ENOENT') console.error('Store file unreadable, starting empty:', e.message);
      }
      fs.writeFileSync(lockPath(dir), String(process.pid));
    },
    async close() {
      await queue;
      try { fs.unlinkSync(lockPath(dir)); } catch { /* already gone */ }
    },

    async createUser({ username, passwordHash, createdAt }) {
      if (byKey(usernameKey(username))) return null;
      const u = {
        id: newId(),
        username,
        passwordHash: passwordHash || null,
        guest: !passwordHash,
        createdAt: toDate(createdAt || new Date()).toISOString(),
        lastPlayed: null
      };
      db.users[u.id] = u;
      await persist();
      return pubUser(u);
    },
    async getUser(id) {
      return db.users[id] ? pubUser(db.users[id]) : null;
    },
    async getUserByName(name) {
      const u = byKey(usernameKey(name));
      return u ? { ...pubUser(u), passwordHash: u.passwordHash } : null;
    },
    async setSkin(id, skin) {
      const u = db.users[id];
      if (!u) return;
      u.skin = skin;
      await persist();
    },
    async setPassword(id, hash) {
      const u = db.users[id];
      if (!u) return;
      u.passwordHash = hash;
      u.guest = false;
      await persist();
    },
    // The one change of username: { user } | { taken: true } | { used: true }, or null for an unknown id.
    async renameUser(id, username) {
      const u = db.users[id];
      if (!u) return null;
      if (u.renamedAt) return { used: true };
      const clash = byKey(usernameKey(username));
      if (clash && clash.id !== id) return { taken: true };
      u.username = username;
      u.renamedAt = new Date().toISOString();
      await persist();
      return { user: pubUser(u) };
    },
    async deleteUser(id) {
      removeUser(id);
      await persist();
    },

    async createSession(tokenHash, userId, expiresAt) {
      db.sessions[tokenHash] = { userId, expiresAt: toDate(expiresAt).toISOString(), renewedAt: new Date().toISOString() };
      await persist();
    },
    async getSession(tokenHash, now = new Date()) {
      const s = db.sessions[tokenHash];
      if (!s || new Date(s.expiresAt) <= now) return null;
      return { userId: s.userId, expiresAt: new Date(s.expiresAt), renewedAt: new Date(s.renewedAt) };
    },
    async renewSession(tokenHash, expiresAt, renewedAt = new Date()) {
      const s = db.sessions[tokenHash];
      if (!s) return;
      s.expiresAt = toDate(expiresAt).toISOString();
      s.renewedAt = toDate(renewedAt).toISOString();
      await persist();
    },
    async deleteSession(tokenHash) {
      delete db.sessions[tokenHash];
      await persist();
    },
    async deleteUserSessions(userId) {
      for (const [t, s] of Object.entries(db.sessions)) if (s.userId === userId) delete db.sessions[t];
      await persist();
    },
    async purgeSessions(now) {
      let n = 0;
      for (const [t, s] of Object.entries(db.sessions)) {
        if (new Date(s.expiresAt) <= now) { delete db.sessions[t]; n += 1; }
      }
      if (n) await persist();
      return n;
    },

    async record(result) {
      const rows = outcomes(result);
      if (!rows || !rows.every((o) => db.users[o.userId])) return false;
      const now = new Date().toISOString();
      for (const o of rows) {
        db.stats[o.userId] = applyOutcome(db.stats[o.userId], o.outcome, now);
        db.users[o.userId].lastPlayed = now;
      }
      await persist();
      return true;
    },
    async top(limit = 50) {
      const rows = Object.entries(db.stats)
        .filter(([id]) => db.users[id])
        .map(([id, s]) => ({
          username: db.users[id].username,
          guest: db.users[id].guest,
          wins: s.wins,
          losses: s.losses,
          draws: s.draws,
          points: s.points,
          streak: s.streak,
          bestStreak: s.bestStreak,
          lastPlayed: toDate(s.lastPlayed)
        }));
      return sortRows(rows).slice(0, limit);
    },

    async listLayouts(userId) {
      return userLayouts(userId)
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
        .map(pubLayout);
    },
    async saveLayout(userId, { name, cells, replaceId }) {
      const clean = cleanLayoutName(name);
      if (clean.error) return { ok: false, error: clean.error };
      const problem = validateLayout(cells);
      if (problem) return { ok: false, error: problem };
      const mine = userLayouts(userId);
      const key = clean.name.toLowerCase();
      if (mine.some((l) => l.id !== replaceId && l.name.toLowerCase() === key)) return nameTaken;
      if (replaceId) {
        const l = db.layouts[replaceId];
        if (!l || l.userId !== userId) return notFound;
        l.name = clean.name;
        l.cells = cells.map((c) => ({ type: c.type, row: c.row, col: c.col }));
        await persist();
        return { ok: true, id: l.id };
      }
      if (mine.length >= MAX_LAYOUTS) return { ok: false, error: `You can save up to ${MAX_LAYOUTS} layouts. Replace one instead.` };
      const l = {
        id: newId(),
        userId,
        name: clean.name,
        isDefault: false,
        cells: cells.map((c) => ({ type: c.type, row: c.row, col: c.col })),
        createdAt: new Date().toISOString()
      };
      db.layouts[l.id] = l;
      await persist();
      return { ok: true, id: l.id };
    },
    async renameLayout(userId, id, name) {
      const clean = cleanLayoutName(name);
      if (clean.error) return { ok: false, error: clean.error };
      const l = db.layouts[id];
      if (!l || l.userId !== userId) return notFound;
      const key = clean.name.toLowerCase();
      if (userLayouts(userId).some((o) => o.id !== id && o.name.toLowerCase() === key)) return nameTaken;
      l.name = clean.name;
      await persist();
      return { ok: true };
    },
    async deleteLayout(userId, id) {
      const l = db.layouts[id];
      if (!l || l.userId !== userId) return notFound;
      delete db.layouts[id];
      await persist();
      return { ok: true };
    },
    async setDefaultLayout(userId, id) {
      if (id != null) {
        const l = db.layouts[id];
        if (!l || l.userId !== userId) return notFound;
      }
      for (const l of userLayouts(userId)) l.isDefault = l.id === id;
      await persist();
      return { ok: true };
    },
    async getDefaultLayout(userId) {
      const l = userLayouts(userId).find((x) => x.isDefault);
      return l ? pubLayout(l).cells : null;
    },

    async releaseGuests(cutoff, keepIds) {
      const doomed = Object.values(db.users).filter(
        (u) => u.guest && !keepIds.has(u.id) && new Date(u.lastPlayed || u.createdAt) < cutoff
      );
      for (const u of doomed) removeUser(u.id);
      if (doomed.length) await persist();
      return doomed.length;
    }
  };
}

// ---------- Postgres ----------

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    password_hash TEXT,
    guest BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    last_played TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    renewed_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_stats (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    points INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    best_streak INTEGER NOT NULL DEFAULT 0,
    last_played TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS layouts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    cells TEXT NOT NULL,
    is_default BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL
  )`,
  // The live database already has users, so the skin column is added separately.
  'ALTER TABLE users ADD COLUMN IF NOT EXISTS skin TEXT',
  // Set by the one change of username a user is allowed (null until then).
  'ALTER TABLE users ADD COLUMN IF NOT EXISTS renamed_at TIMESTAMPTZ'
];

const UPSERT_SQL = `INSERT INTO user_stats (user_id, wins, losses, draws, points, streak, best_streak, last_played)
VALUES ($1, $2, $3, $4, $5, $2, $2, $6)
ON CONFLICT (user_id) DO UPDATE SET
  wins = user_stats.wins + EXCLUDED.wins,
  losses = user_stats.losses + EXCLUDED.losses,
  draws = user_stats.draws + EXCLUDED.draws,
  points = user_stats.points + EXCLUDED.points,
  -- best_streak comes before streak: Postgres reads the old row for every SET, but pg-mem
  -- (used in the tests) applies them in order.
  best_streak = CASE WHEN EXCLUDED.wins > 0 AND user_stats.streak + 1 > user_stats.best_streak
    THEN user_stats.streak + 1 ELSE user_stats.best_streak END,
  streak = CASE WHEN EXCLUDED.wins > 0 THEN user_stats.streak + 1 ELSE 0 END,
  last_played = EXCLUDED.last_played`;

const TOP_SQL = `SELECT u.username, u.guest, s.wins, s.losses, s.draws, s.points, s.streak, s.best_streak, s.last_played
FROM user_stats s JOIN users u ON u.id = s.user_id
ORDER BY s.points DESC, s.wins DESC, s.losses ASC, u.username ASC LIMIT $1`;

// pool: anything with query(text, params) -> { rows }, e.g. a pg.Pool.
function pgStore(pool) {
  const q = (text, params) => pool.query(text, params);
  const userFrom = (r) => ({
    id: r.id,
    username: r.username,
    guest: r.guest,
    skin: r.skin || null,
    createdAt: toDate(r.created_at),
    lastPlayed: toDate(r.last_played),
    renamedAt: toDate(r.renamed_at)
  });
  const layoutFrom = (r) => ({ id: r.id, name: r.name, isDefault: r.is_default, cells: JSON.parse(r.cells) });
  const getLayoutRow = async (userId, id) => (await q('SELECT * FROM layouts WHERE id = $1 AND user_id = $2', [id, userId])).rows[0];
  const nameClash = async (userId, key, exceptId) =>
    (await q('SELECT id FROM layouts WHERE user_id = $1 AND name_key = $2', [userId, key])).rows.some((r) => r.id !== exceptId);

  // Children are removed explicitly as well as by ON DELETE CASCADE, so this works on any engine.
  async function removeUsers(ids) {
    for (const id of ids) {
      await q('DELETE FROM sessions WHERE user_id = $1', [id]);
      await q('DELETE FROM layouts WHERE user_id = $1', [id]);
      await q('DELETE FROM user_stats WHERE user_id = $1', [id]);
      await q('DELETE FROM users WHERE id = $1', [id]);
    }
  }

  return {
    kind: 'postgres',
    async init() {
      for (const sql of SCHEMA_SQL) await q(sql);
    },
    async close() {
      if (typeof pool.end === 'function') await pool.end();
    },

    async createUser({ username, passwordHash, createdAt }) {
      const key = usernameKey(username);
      if ((await q('SELECT id FROM users WHERE name_key = $1', [key])).rows.length) return null;
      const id = newId();
      try {
        await q('INSERT INTO users (id, username, name_key, password_hash, guest, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
          [id, username, key, passwordHash || null, !passwordHash, toDate(createdAt || new Date())]);
      } catch (e) {
        if (e.code === '23505' || /unique|duplicate/i.test(e.message)) return null; // lost a race for the name
        throw e;
      }
      return userFrom((await q('SELECT * FROM users WHERE id = $1', [id])).rows[0]);
    },
    async getUser(id) {
      const r = (await q('SELECT * FROM users WHERE id = $1', [id])).rows[0];
      return r ? userFrom(r) : null;
    },
    async getUserByName(name) {
      const r = (await q('SELECT * FROM users WHERE name_key = $1', [usernameKey(name)])).rows[0];
      return r ? { ...userFrom(r), passwordHash: r.password_hash } : null;
    },
    async setSkin(id, skin) {
      await q('UPDATE users SET skin = $2 WHERE id = $1', [id, skin]);
    },
    async setPassword(id, hash) {
      await q('UPDATE users SET password_hash = $2, guest = false WHERE id = $1', [id, hash]);
    },
    // One statement, so two requests at once can't both rename: the unique name_key refuses a taken name,
    // and `renamed_at IS NULL` refuses a second change.
    async renameUser(id, username) {
      let rows;
      try {
        ({ rows } = await q('UPDATE users SET username = $2, name_key = $3, renamed_at = now() WHERE id = $1 AND renamed_at IS NULL RETURNING *',
          [id, username, usernameKey(username)]));
      } catch (e) {
        if (e.code === '23505' || /unique|duplicate/i.test(e.message)) return { taken: true };
        throw e;
      }
      if (rows.length) return { user: userFrom(rows[0]) };
      return (await q('SELECT id FROM users WHERE id = $1', [id])).rows.length ? { used: true } : null;
    },
    async deleteUser(id) {
      await removeUsers([id]);
    },

    async createSession(tokenHash, userId, expiresAt) {
      await q('INSERT INTO sessions (token_hash, user_id, expires_at, renewed_at) VALUES ($1, $2, $3, $4)',
        [tokenHash, userId, toDate(expiresAt), new Date()]);
    },
    async getSession(tokenHash, now = new Date()) {
      const r = (await q('SELECT * FROM sessions WHERE token_hash = $1', [tokenHash])).rows[0];
      if (!r || toDate(r.expires_at) <= now) return null;
      return { userId: r.user_id, expiresAt: toDate(r.expires_at), renewedAt: toDate(r.renewed_at) };
    },
    async renewSession(tokenHash, expiresAt, renewedAt = new Date()) {
      await q('UPDATE sessions SET expires_at = $2, renewed_at = $3 WHERE token_hash = $1', [tokenHash, toDate(expiresAt), toDate(renewedAt)]);
    },
    async deleteSession(tokenHash) {
      await q('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    },
    async deleteUserSessions(userId) {
      await q('DELETE FROM sessions WHERE user_id = $1', [userId]);
    },
    async purgeSessions(now) {
      const expired = (await q('SELECT token_hash FROM sessions WHERE expires_at <= $1', [now])).rows;
      for (const r of expired) await q('DELETE FROM sessions WHERE token_hash = $1', [r.token_hash]);
      return expired.length;
    },

    async record(result) {
      const rows = outcomes(result);
      if (!rows) return false;
      for (const o of rows) if (!(await q('SELECT id FROM users WHERE id = $1', [o.userId])).rows.length) return false;
      const now = new Date();
      for (const o of rows) {
        await q(UPSERT_SQL, [o.userId, o.outcome === 'win' ? 1 : 0, o.outcome === 'loss' ? 1 : 0, o.outcome === 'draw' ? 1 : 0, POINTS[o.outcome], now]);
        await q('UPDATE users SET last_played = $2 WHERE id = $1', [o.userId, now]);
      }
      return true;
    },
    async top(limit = 50) {
      const { rows } = await q(TOP_SQL, [limit]);
      return rows.map((r) => ({
        username: r.username,
        guest: r.guest,
        wins: r.wins,
        losses: r.losses,
        draws: r.draws,
        points: r.points,
        streak: r.streak,
        bestStreak: r.best_streak,
        lastPlayed: toDate(r.last_played)
      }));
    },

    async listLayouts(userId) {
      const { rows } = await q('SELECT * FROM layouts WHERE user_id = $1', [userId]);
      return rows
        .sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.name.localeCompare(b.name))
        .map(layoutFrom);
    },
    async saveLayout(userId, { name, cells, replaceId }) {
      const clean = cleanLayoutName(name);
      if (clean.error) return { ok: false, error: clean.error };
      const problem = validateLayout(cells);
      if (problem) return { ok: false, error: problem };
      const key = clean.name.toLowerCase();
      const json = JSON.stringify(cells.map((c) => ({ type: c.type, row: c.row, col: c.col })));
      if (await nameClash(userId, key, replaceId)) return nameTaken;
      if (replaceId) {
        if (!(await getLayoutRow(userId, replaceId))) return notFound;
        await q('UPDATE layouts SET name = $2, name_key = $3, cells = $4 WHERE id = $1', [replaceId, clean.name, key, json]);
        return { ok: true, id: replaceId };
      }
      const { rows } = await q('SELECT id FROM layouts WHERE user_id = $1', [userId]);
      if (rows.length >= MAX_LAYOUTS) return { ok: false, error: `You can save up to ${MAX_LAYOUTS} layouts. Replace one instead.` };
      const id = newId();
      await q('INSERT INTO layouts (id, user_id, name, name_key, cells, is_default, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, userId, clean.name, key, json, false, new Date()]);
      return { ok: true, id };
    },
    async renameLayout(userId, id, name) {
      const clean = cleanLayoutName(name);
      if (clean.error) return { ok: false, error: clean.error };
      if (!(await getLayoutRow(userId, id))) return notFound;
      const key = clean.name.toLowerCase();
      if (await nameClash(userId, key, id)) return nameTaken;
      await q('UPDATE layouts SET name = $2, name_key = $3 WHERE id = $1', [id, clean.name, key]);
      return { ok: true };
    },
    async deleteLayout(userId, id) {
      if (!(await getLayoutRow(userId, id))) return notFound;
      await q('DELETE FROM layouts WHERE id = $1', [id]);
      return { ok: true };
    },
    async setDefaultLayout(userId, id) {
      if (id != null && !(await getLayoutRow(userId, id))) return notFound;
      if (id == null) await q('UPDATE layouts SET is_default = false WHERE user_id = $1', [userId]);
      else await q('UPDATE layouts SET is_default = (id = $2) WHERE user_id = $1', [userId, id]);
      return { ok: true };
    },
    async getDefaultLayout(userId) {
      const r = (await q('SELECT * FROM layouts WHERE user_id = $1 AND is_default = true', [userId])).rows[0];
      return r ? layoutFrom(r).cells : null;
    },

    async releaseGuests(cutoff, keepIds) {
      const { rows } = await q('SELECT id, created_at, last_played FROM users WHERE guest = true');
      const doomed = rows.filter((r) => !keepIds.has(r.id) && toDate(r.last_played || r.created_at) < cutoff).map((r) => r.id);
      await removeUsers(doomed);
      return doomed.length;
    }
  };
}

function createStore(env = process.env) {
  if (env.DATABASE_URL) {
    const { Pool } = require('pg');
    const local = /localhost|127\.0\.0\.1/.test(env.DATABASE_URL);
    const pool = new Pool({
      connectionString: env.DATABASE_URL,
      ssl: local ? false : { rejectUnauthorized: false },
      connectionTimeoutMillis: 10000 // an unreachable database fails fast at startup
    });
    pool.on('error', (e) => console.error('Database connection error:', e.message)); // an idle client dropping must not crash the process
    return pgStore(pool);
  }
  return fileStore(env.DATA_DIR || path.join(__dirname, 'data'));
}

module.exports = { createStore, fileStore, pgStore, isFileLocked, outcomes, POINTS };

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileStore, pgStore, isFileLocked } = require('../store');
const { PIECES, PIECE_TYPES, validateLayout } = require('../game');

// A valid 21-piece layout; `shift` rotates the pieces so layouts differ.
function layout(shift = 0) {
  const types = [];
  for (const t of PIECE_TYPES) for (let i = 0; i < PIECES[t].count; i++) types.push(t);
  const cells = types.map((type, i) => {
    const n = (i + shift) % 27;
    return { type, row: Math.floor(n / 9), col: n % 9 };
  });
  assert.equal(validateLayout(cells), null);
  return cells;
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// The same checks run against both back ends.
async function exercise(store) {
  await store.init();

  // users
  const alex = await store.createUser({ username: 'Alex', passwordHash: 'h1' });
  assert.equal(alex.username, 'Alex');
  assert.equal(alex.guest, false);
  assert.match(alex.id, /^[0-9a-f]{12}$/);
  assert.ok(alex.createdAt instanceof Date);
  assert.equal(alex.lastPlayed, null);
  assert.equal(await store.createUser({ username: 'alex', passwordHash: 'x' }), null);
  const byName = await store.getUserByName('ALEX');
  assert.equal(byName.username, 'Alex');
  assert.equal(byName.passwordHash, 'h1');
  assert.equal(await store.getUserByName('nobody'), null);
  assert.equal((await store.getUser(alex.id)).username, 'Alex');
  assert.equal(await store.getUser('ffffffffffff'), null);
  const sam = await store.createUser({ username: 'Sam', passwordHash: null });
  assert.equal(sam.guest, true);
  const jo = await store.createUser({ username: 'Jo', passwordHash: 'h3' });

  // sessions
  const now = new Date();
  await store.createSession('t1', alex.id, new Date(now.getTime() + HOUR));
  const s = await store.getSession('t1');
  assert.equal(s.userId, alex.id);
  assert.ok(s.expiresAt instanceof Date && s.renewedAt instanceof Date);
  assert.equal(await store.getSession('t1', new Date(now.getTime() + 2 * HOUR)), null);
  const later = new Date(now.getTime() + 5 * HOUR);
  await store.renewSession('t1', later);
  assert.equal((await store.getSession('t1')).expiresAt.getTime(), later.getTime());
  const old = new Date(now.getTime() - DAY);
  await store.renewSession('t1', later, old);
  assert.equal((await store.getSession('t1')).renewedAt.getTime(), old.getTime());
  await store.deleteSession('t1');
  assert.equal(await store.getSession('t1'), null);
  await store.createSession('t2', alex.id, later);
  await store.createSession('t3', alex.id, later);
  await store.createSession('t4', jo.id, later);
  await store.deleteUserSessions(alex.id);
  assert.equal(await store.getSession('t2'), null);
  assert.equal(await store.getSession('t3'), null);
  assert.ok(await store.getSession('t4'));
  await store.deleteSession('t4');

  // purgeSessions removes only expired ones
  await store.createSession('p1', jo.id, new Date(now.getTime() - HOUR));
  await store.createSession('p2', jo.id, new Date(now.getTime() + HOUR));
  assert.equal(await store.purgeSessions(now), 1);
  assert.ok(await store.getSession('p2'));
  assert.equal(await store.getSession('p1', new Date(now.getTime() - 2 * HOUR)), null);
  await store.deleteSession('p2');

  // stats
  assert.equal((await store.getUser(sam.id)).skin, null);
  await store.setSkin(sam.id, 'field');
  assert.equal((await store.getUser(sam.id)).skin, 'field');
  assert.equal((await store.getUserByName('sam')).skin, 'field');
  await store.setPassword(sam.id, 'h2');
  assert.equal((await store.getUser(sam.id)).guest, false);
  assert.equal(await store.record({ blue: alex.id, red: sam.id, winner: 'blue' }), true);
  assert.equal(await store.record({ blue: sam.id, red: alex.id, winner: 'red' }), true);
  assert.equal(await store.record({ blue: alex.id, red: jo.id, winner: 'draw' }), true);
  assert.equal(await store.record({ blue: alex.id, red: alex.id, winner: 'blue' }), false);
  assert.equal(await store.record({ blue: alex.id, red: 'ffffffffffff', winner: 'blue' }), false);
  const rows = await store.top(10);
  assert.deepEqual(rows.map((r) => r.username), ['Alex', 'Jo', 'Sam']);
  const a = rows[0];
  assert.equal(a.wins, 2);
  assert.equal(a.draws, 1);
  assert.equal(a.losses, 0);
  assert.equal(a.points, 7);
  assert.equal(a.streak, 0);
  assert.equal(a.bestStreak, 2);
  assert.equal(a.guest, false);
  assert.equal(rows[2].guest, false);
  assert.equal(rows[2].losses, 2);
  assert.ok(a.lastPlayed);
  assert.ok((await store.getUser(jo.id)).lastPlayed instanceof Date);
  assert.equal((await store.top(1)).length, 1);

  // layouts
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const r = await store.saveLayout(alex.id, { name: `L${i}`, cells: layout(i) });
    assert.equal(r.ok, true);
    ids.push(r.id);
  }
  assert.equal((await store.saveLayout(alex.id, { name: 'L5', cells: layout(5) })).ok, false);
  assert.equal((await store.saveLayout(alex.id, { name: 'L5', cells: layout(5), replaceId: ids[4] })).ok, true);
  assert.equal((await store.listLayouts(alex.id)).length, 5);
  assert.equal((await store.saveLayout(alex.id, { name: 'l0', cells: layout(1), replaceId: ids[1] })).ok, false);
  assert.equal((await store.saveLayout(alex.id, { name: 'Bad', cells: [], replaceId: ids[1] })).ok, false);
  assert.equal((await store.renameLayout(alex.id, ids[1], 'L2')).ok, false);
  assert.equal((await store.renameLayout(alex.id, ids[1], 'Fresh')).ok, true);
  assert.equal((await store.setDefaultLayout(alex.id, ids[0])).ok, true);
  assert.equal((await store.setDefaultLayout(alex.id, ids[2])).ok, true);
  let list = await store.listLayouts(alex.id);
  assert.deepEqual(list.filter((l) => l.isDefault).map((l) => l.id), [ids[2]]);
  assert.equal(list[0].id, ids[2]);
  assert.deepEqual(await store.getDefaultLayout(alex.id), layout(2));
  assert.equal((await store.setDefaultLayout(alex.id, null)).ok, true);
  assert.equal(await store.getDefaultLayout(alex.id), null);
  assert.equal((await store.listLayouts(alex.id)).filter((l) => l.isDefault).length, 0);
  assert.equal((await store.renameLayout(jo.id, ids[0], 'Mine')).ok, false);
  assert.equal((await store.deleteLayout(jo.id, ids[0])).ok, false);
  assert.equal((await store.setDefaultLayout(jo.id, ids[0])).ok, false);
  assert.equal((await store.deleteLayout(alex.id, ids[0])).ok, true);
  assert.equal((await store.listLayouts(alex.id)).length, 4);

  // layout names: 1-24 characters
  const n24 = 'x'.repeat(24);
  assert.equal((await store.saveLayout(alex.id, { name: 'y'.repeat(25), cells: layout(0), replaceId: ids[1] })).ok, false);
  assert.equal((await store.renameLayout(alex.id, ids[1], 'z'.repeat(25))).ok, false);
  assert.equal((await store.renameLayout(alex.id, ids[1], n24)).ok, true);
  assert.equal((await store.saveLayout(alex.id, { name: 'w'.repeat(24), cells: layout(0), replaceId: ids[2] })).ok, true);
  assert.equal((await store.renameLayout(alex.id, ids[1], '   ')).ok, false);
  assert.equal((await store.renameLayout(alex.id, ids[1], 'Fresh')).ok, true);

  // release guests
  const cutoff = new Date(now.getTime() - 30 * DAY);
  const created = new Date(now.getTime() - 31 * DAY);
  const g1 = await store.createUser({ username: 'Gone', passwordHash: null, createdAt: created });
  const g2 = await store.createUser({ username: 'Kept', passwordHash: null, createdAt: created });
  const acct = await store.createUser({ username: 'Acct', passwordHash: 'h', createdAt: created });
  await store.createSession('g1s', g1.id, new Date(now.getTime() + HOUR));
  await store.saveLayout(g1.id, { name: 'x', cells: layout(0) });
  assert.equal(await store.releaseGuests(cutoff, new Set([g2.id])), 1);
  assert.equal(await store.getUser(g1.id), null);
  assert.equal(await store.getSession('g1s'), null);
  assert.deepEqual(await store.listLayouts(g1.id), []);
  assert.ok(await store.getUser(g2.id));
  assert.ok(await store.getUser(acct.id));
  const again = await store.createUser({ username: 'gone', passwordHash: null });
  assert.ok(again);

  // a guest with a game, a layout and a live session is released with all of it
  const g3 = await store.createUser({ username: 'Played', passwordHash: null });
  assert.equal(await store.record({ blue: g3.id, red: acct.id, winner: 'blue' }), true);
  assert.equal((await store.saveLayout(g3.id, { name: 'mine', cells: layout(3) })).ok, true);
  await store.createSession('g3s', g3.id, new Date(now.getTime() + HOUR));
  assert.ok((await store.top(10)).some((r) => r.username === 'Played'));
  assert.equal(await store.releaseGuests(new Date(now.getTime() + DAY), new Set([g2.id, again.id])), 1);
  assert.equal(await store.getUser(g3.id), null);
  assert.equal(await store.getSession('g3s'), null);
  assert.deepEqual(await store.listLayouts(g3.id), []);
  assert.ok(!(await store.top(10)).some((r) => r.username === 'Played'));
  assert.ok(await store.getUser(g2.id));

  // change your username once
  const ren = await store.createUser({ username: 'Renny', passwordHash: 'hr' });
  assert.equal(ren.renamedAt, null);
  const other = await store.createUser({ username: 'Other', passwordHash: null });
  assert.equal(await store.record({ blue: ren.id, red: other.id, winner: 'blue' }), true);
  assert.deepEqual(await store.renameUser(ren.id, 'other'), { taken: true });
  assert.equal((await store.getUser(ren.id)).renamedAt, null, 'a taken name does not use up the change');
  const renamed = await store.renameUser(ren.id, 'Renamed');
  assert.equal(renamed.user.id, ren.id);
  assert.equal(renamed.user.username, 'Renamed');
  assert.equal(renamed.user.guest, false);
  assert.ok(renamed.user.renamedAt instanceof Date);
  assert.ok((await store.getUser(ren.id)).renamedAt instanceof Date);
  assert.equal((await store.getUserByName('RENAMED')).id, ren.id);
  assert.equal((await store.getUserByName('renamed')).passwordHash, 'hr', 'the password stays');
  assert.equal(await store.getUserByName('Renny'), null);
  assert.deepEqual(await store.renameUser(ren.id, 'Third'), { used: true });
  assert.deepEqual(await store.renameUser(ren.id, 'renamed'), { used: true });
  assert.equal((await store.getUser(ren.id)).username, 'Renamed');
  const lb = (await store.top(50)).find((r) => r.username === 'Renamed');
  assert.equal(lb && lb.points, 3, 'the record follows the id');
  assert.ok(!(await store.top(50)).some((r) => r.username === 'Renny'));
  assert.ok(await store.createUser({ username: 'renny', passwordHash: null }), 'the old name is free at once');
  // changing only the letter case of your own name is the one change
  const cased = await store.renameUser(other.id, 'OTHER');
  assert.equal(cased.user.username, 'OTHER');
  assert.equal(cased.user.guest, true);
  assert.deepEqual(await store.renameUser(other.id, 'Other'), { used: true });
  assert.equal(await store.renameUser('ffffffffffff', 'Ghost'), null);

  // deleteUser cascades
  await store.createSession('alexs', alex.id, new Date(now.getTime() + HOUR));
  await store.deleteUser(alex.id);
  assert.equal(await store.getUser(alex.id), null);
  assert.equal(await store.getSession('alexs'), null);
  assert.deepEqual(await store.listLayouts(alex.id), []);
  assert.ok(!(await store.top(10)).some((r) => r.username === 'Alex'));
  await store.close();
}

test('file store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generals-st-'));
  try {
    const store = fileStore(dir);
    assert.equal(store.kind, 'file');
    await exercise(store);
    assert.equal(isFileLocked(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file store persists and locks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generals-st-'));
  try {
    const s1 = fileStore(dir);
    await s1.init();
    assert.equal(isFileLocked(dir), true);
    const u = await s1.createUser({ username: 'Persist', passwordHash: 'h' });
    await s1.renameUser(u.id, 'Persisted');
    await s1.close();
    assert.equal(isFileLocked(dir), false);
    const s2 = fileStore(dir);
    await s2.init();
    const back = await s2.getUserByName('persisted');
    assert.equal(back.id, u.id);
    assert.ok(back.renamedAt instanceof Date);
    assert.deepEqual(await s2.renameUser(u.id, 'Again'), { used: true });
    await s2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file store keeps writing after one write fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generals-st-'));
  const orig = fs.writeFileSync;
  try {
    const s = fileStore(dir);
    await s.init();
    let fail = true;
    fs.writeFileSync = function (p, ...rest) {
      if (fail && String(p).endsWith('store.json.tmp')) { fail = false; throw new Error('disk full'); }
      return orig.call(this, p, ...rest);
    };
    await assert.rejects(s.createUser({ username: 'Broken', passwordHash: 'h' }), /disk full/);
    const u = await s.createUser({ username: 'Fine', passwordHash: 'h' });
    fs.writeFileSync = orig;
    await s.close();
    const again = fileStore(dir);
    await again.init();
    assert.equal((await again.getUserByName('fine')).id, u.id);
    await again.close();
  } finally {
    fs.writeFileSync = orig;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file store refuses a folder another live server holds', async () => {
  const { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generals-st-'));
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(path.join(dir, 'server.lock'), String(child.pid));
    await assert.rejects(fileStore(dir).init(), /Another server is using this data folder/);
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await exited;
    const s = fileStore(dir); // the lock is now stale
    await s.init();
    await s.close();
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('postgres store (in-memory Postgres)', async () => {
  const { newDb } = require('pg-mem');
  const { Pool } = newDb().adapters.createPg();
  const store = pgStore(new Pool());
  assert.equal(store.kind, 'postgres');
  await exercise(store);
});

test('postgres schema upgrades a live users table, and init can run twice', async () => {
  const { newDb } = require('pg-mem');
  // pg-mem cannot skip a CREATE TABLE IF NOT EXISTS for a table that exists unless its AST check is off.
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg();
  const pool = new Pool();
  // The users table as the live database had it before skins and renames.
  await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
    password_hash TEXT, guest BOOLEAN NOT NULL, created_at TIMESTAMPTZ NOT NULL, last_played TIMESTAMPTZ)`);
  await pool.query("INSERT INTO users (id, username, name_key, password_hash, guest, created_at) VALUES ('aaaaaaaaaaaa', 'Old', 'old', 'h', false, now())");
  const store = pgStore(pool);
  await store.init();
  await store.init();
  const old = await store.getUser('aaaaaaaaaaaa');
  assert.equal(old.renamedAt, null);
  assert.equal((await store.renameUser(old.id, 'Older')).user.username, 'Older');
  assert.deepEqual(await store.renameUser(old.id, 'Oldest'), { used: true });
  await store.close();
});

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createStore } = require('../store');
const { hashPassword, verifyPassword } = require('../auth');
const { resetPassword } = require('../scripts/reset-password');

const HOUR = 3600 * 1000;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'generals-reset-'));
}

test('resetPassword sets a new password and signs the account out', async () => {
  const dir = tempDir();
  const store = createStore({ DATA_DIR: dir });
  await store.init();
  try {
    const alex = await store.createUser({ username: 'Alex', passwordHash: await hashPassword('old password') });
    const exp = new Date(Date.now() + HOUR);
    await store.createSession('t1', alex.id, exp);
    await store.createSession('t2', alex.id, exp);

    const res = await resetPassword(store, 'alex');
    assert.equal(res.error, undefined);
    assert.match(res.password, /^[A-Za-z0-9]{12}$/);
    const after = await store.getUserByName('Alex');
    assert.equal(await verifyPassword(res.password, after.passwordHash), true);
    assert.equal(await verifyPassword('old password', after.passwordHash), false);
    assert.equal(await store.getSession('t1'), null);
    assert.equal(await store.getSession('t2'), null);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resetPassword refuses guests and unknown names', async () => {
  const dir = tempDir();
  const store = createStore({ DATA_DIR: dir });
  await store.init();
  try {
    await store.createUser({ username: 'Sam', passwordHash: null });
    const guest = await resetPassword(store, 'Sam');
    assert.match(guest.error, /guests have no password/);
    assert.equal(guest.password, undefined);
    const unknown = await resetPassword(store, 'Nobody');
    assert.ok(unknown.error);
    assert.equal(unknown.password, undefined);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI refuses to touch a file store the server is using', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'server.lock'), String(process.pid));
    const env = { ...process.env, DATA_DIR: dir };
    delete env.DATABASE_URL;
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'reset-password.js'), 'Alex'], {
      env,
      encoding: 'utf8'
    });
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /Stop the server first/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

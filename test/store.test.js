const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileStore, pgStore, outcomes } = require('../store');

test('outcomes: needs two different callsigns', () => {
  assert.equal(outcomes({ blue: 'Alex', red: '', winner: 'blue' }), null);
  assert.equal(outcomes({ blue: 'Alex', red: ' alex ', winner: 'blue' }), null);
  const o = outcomes({ blue: 'Alex', red: 'Sam', winner: 'red' });
  assert.deepEqual(o.map((x) => [x.key, x.outcome]), [['alex', 'loss'], ['sam', 'win']]);
});

// The same checks run against both back ends.
async function exercise(store) {
  await store.init();
  assert.equal(await store.record({ blue: 'Alex', red: 'Sam', winner: 'blue' }), true);
  assert.equal(await store.record({ blue: 'Sam', red: 'ALEX', winner: 'red' }), true); // callsigns are case-insensitive
  assert.equal(await store.record({ blue: 'Alex', red: 'Jo', winner: 'draw' }), true);
  assert.equal(await store.record({ blue: 'Jo', red: 'jo', winner: 'blue' }), false); // playing yourself never counts
  const rows = await store.top(10);
  assert.deepEqual(rows.map((r) => r.name), ['Alex', 'Jo', 'Sam']);
  const alex = rows[0];
  assert.equal(alex.wins, 2);
  assert.equal(alex.draws, 1);
  assert.equal(alex.losses, 0);
  assert.equal(alex.points, 7);
  assert.equal(alex.streak, 0); // the draw ended the streak
  assert.equal(alex.bestStreak, 2);
  assert.equal(rows[2].losses, 2);
  assert.equal(rows[2].points, 0);
  assert.ok(alex.lastPlayed);
}

test('file store keeps the all-time table on disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generals-lb-'));
  try {
    await exercise(fileStore(dir));
    const again = fileStore(dir); // a server restart reads the same file
    await again.init();
    assert.equal((await again.top())[0].points, 7);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('postgres store (in-memory Postgres)', async () => {
  const { newDb } = require('pg-mem');
  const { Pool } = newDb().adapters.createPg();
  await exercise(pgStore(new Pool()));
});

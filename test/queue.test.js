const test = require('node:test');
const assert = require('node:assert/strict');
const { roomy, startServer, next, stateWhere, quiet } = require('./helpers');

let h;
test.before(async () => { h = await startServer(roomy()); });
test.after(async () => { await h.close(); });

async function guest(name) {
  const g = await h.post('/api/auth/guest', { username: name });
  assert.equal(g.status, 200);
  return g.cookie;
}

// Resolves with the next `queue` event matching `pred`.
function queueWhere(s, pred, ms = 2000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { s.off('queue', on); reject(new Error('timed out waiting for queue')); }, ms);
    function on(q) { if (pred(q)) { clearTimeout(t); s.off('queue', on); resolve(q); } }
    s.on('queue', on);
  });
}

async function connectAs(name) {
  return h.connect(await guest(name));
}

test('two players are matched', async () => {
  const a = await connectAs('Qa1');
  const b = await connectAs('Qb1');
  const wait = queueWhere(a, (q) => q.waiting === true);
  a.emit('queue:join', { timeControl: 'none' });
  const q = await wait;
  assert.equal(q.tc, 'none');
  assert.ok(q.since > 0);
  const ja = next(a, 'joined');
  const jb = next(b, 'joined');
  const sa = stateWhere(a, (x) => x.kind === 'quick');
  const sb = stateWhere(b, (x) => x.kind === 'quick');
  b.emit('queue:join', { timeControl: 'none' });
  const [x, y] = [await ja, await jb];
  assert.equal(x.code, y.code);
  assert.notEqual(x.color, y.color);
  assert.deepEqual([x.color, y.color].sort(), ['blue', 'red']);
  const [st1, st2] = [await sa, await sb];
  assert.equal(st1.kind, 'quick');
  assert.equal(st2.kind, 'quick');
  const room = h.srv.rooms.get(x.code);
  assert.equal(room.kind, 'quick');
  assert.equal(room.openSeat, false);
  assert.equal(room.tc, 'none');
});

test('neither matched player is ever sent a half-empty table', async () => {
  const a = await connectAs('Qhalf1');
  const b = await connectAs('Qhalf2');
  a.emit('queue:join', { timeControl: 'none' });
  await queueWhere(a, (q) => q.waiting === true);
  const seen = { a: [], b: [] };
  a.on('state', (st) => seen.a.push(st));
  b.on('state', (st) => seen.b.push(st));
  b.emit('queue:join', { timeControl: 'none' });
  await quiet(300);
  for (const who of ['a', 'b']) {
    const quick = seen[who].filter((st) => st.kind === 'quick');
    assert.ok(quick.length > 0, `${who} got a state`);
    for (const st of quick) {
      assert.ok(st.seats.blue && st.seats.red, `${who} saw a free seat`);
      assert.ok(st.seats.blue.online && st.seats.red.online, `${who} saw an offline opponent`);
      assert.equal(st.openSeat, false);
    }
  }
});

test('different time controls wait', async () => {
  const a = await connectAs('Qa2');
  const b = await connectAs('Qb2');
  a.emit('queue:join', { timeControl: 'none' });
  await queueWhere(a, (q) => q.waiting === true);
  b.emit('queue:join', { timeControl: 'blitz' });
  const q = await queueWhere(b, (x) => x.waiting === true);
  assert.equal(q.tc, 'blitz');
  await quiet();
  assert.equal(h.srv.rooms.size === 0 || ![...h.srv.rooms.values()].some((r) => r.kind === 'quick' && r.tc === 'blitz' && r.seats.blue), true);
  a.emit('queue:leave'); b.emit('queue:leave');
  await queueWhere(a, (x) => x.waiting === false);
  await queueWhere(b, (x) => x.waiting === false);
});

test('unknown time control falls back to the default', async () => {
  const a = await connectAs('Qa2b');
  a.emit('queue:join', { timeControl: 'bogus' });
  const q = await queueWhere(a, (x) => x.waiting === true);
  assert.equal(q.tc, 'standard');
  a.emit('queue:leave');
  await queueWhere(a, (x) => x.waiting === false);
});

test('no self match', async () => {
  const cookie = await guest('Qa3');
  const s1 = await h.connect(cookie);
  const s2 = await h.connect(cookie);
  let joined = 0;
  s1.on('joined', () => joined++); s2.on('joined', () => joined++);
  s1.emit('queue:join', { timeControl: 'none' });
  await queueWhere(s1, (q) => q.waiting === true);
  const dropped = queueWhere(s1, (q) => q.waiting === false);
  const waits = queueWhere(s2, (q) => q.waiting === true);
  s2.emit('queue:join', { timeControl: 'none' });
  await dropped;
  await waits;
  await quiet();
  assert.equal(joined, 0);
  s2.emit('queue:leave');
  await queueWhere(s2, (q) => q.waiting === false);
});

test('disconnected queuer is dropped', async () => {
  const a = await connectAs('Qa4');
  const b = await connectAs('Qb4');
  a.emit('queue:join', { timeControl: 'none' });
  await queueWhere(a, (q) => q.waiting === true);
  a.close();
  await quiet();
  let joined = false;
  b.on('joined', () => { joined = true; });
  b.emit('queue:join', { timeControl: 'none' });
  await queueWhere(b, (q) => q.waiting === true);
  await quiet();
  assert.equal(joined, false);
  b.emit('queue:leave');
  await queueWhere(b, (q) => q.waiting === false);
});

test('cancel', async () => {
  const a = await connectAs('Qa5');
  const b = await connectAs('Qb5');
  a.emit('queue:join', { timeControl: 'none' });
  await queueWhere(a, (q) => q.waiting === true);
  a.emit('queue:leave');
  await queueWhere(a, (q) => q.waiting === false);
  b.emit('queue:join', { timeControl: 'none' });
  const q = await queueWhere(b, (x) => x.waiting === true);
  assert.equal(q.waiting, true);
  b.emit('queue:leave');
  await queueWhere(b, (x) => x.waiting === false);
});

test('create and join take the socket out of the queue', async () => {
  const a = await connectAs('Qa6');
  const b = await connectAs('Qb6');
  a.emit('queue:join', { timeControl: 'none' });
  await queueWhere(a, (q) => q.waiting === true);
  a.emit('create', { timeControl: 'none' });
  await next(a, 'joined');
  let joinedQuick = false;
  b.on('joined', () => { joinedQuick = true; });
  b.emit('queue:join', { timeControl: 'none' });
  await queueWhere(b, (q) => q.waiting === true);
  await quiet();
  assert.equal(joinedQuick, false);
  b.emit('queue:leave');
  await queueWhere(b, (q) => q.waiting === false);
});

test('outsider can\'t open a quick room', async () => {
  const a = await connectAs('Qa7');
  const b = await connectAs('Qb7');
  const ja = next(a, 'joined');
  a.emit('queue:join', { timeControl: 'none' });
  await quiet();
  b.emit('queue:join', { timeControl: 'none' });
  const { code } = await ja;
  const c = await connectAs('Qc7');
  c.emit('join', { code });
  assert.equal(await next(c, 'problem'), "That's a quick match; only its two players can open it.");
  c.emit('sit');
  assert.equal(await next(c, 'problem'), 'Join a game first.');
  a.emit('invite', { username: 'Qc7' });
  assert.equal(await next(a, 'problem'), 'Quick matches have no spectators.');
});

test('queuing mid-battle is refused; from a setup table it leaves the room', async () => {
  const a = await connectAs('Qa8');
  const b = await connectAs('Qb8');
  const ja = next(a, 'joined');
  a.emit('queue:join', { timeControl: 'none' });
  await quiet();
  b.emit('queue:join', { timeControl: 'none' });
  const { code } = await ja;
  const playing = stateWhere(a, (st) => st.phase === 'playing');
  a.emit('randomize'); b.emit('randomize');
  await quiet();
  a.emit('ready', { ready: true }); b.emit('ready', { ready: true });
  await playing;
  a.emit('queue:join', { timeControl: 'none' });
  assert.equal(await next(a, 'problem'), 'Finish or resign the game before leaving the table.');
  assert.ok(h.srv.rooms.has(code));
  const over = stateWhere(a, (st) => st.phase === 'over');
  a.emit('resign');
  await over;
  const left = next(a, 'left');
  const waiting = queueWhere(a, (q) => q.waiting === true);
  a.emit('queue:join', { timeControl: 'none' });
  await left;
  await waiting;
  a.emit('queue:leave');
  await queueWhere(a, (q) => q.waiting === false);
});

test('leaving a quick game leaves the room', async () => {
  const a = await connectAs('Qa9');
  const b = await connectAs('Qb9');
  const ja = next(a, 'joined');
  const jb = next(b, 'joined');
  a.emit('queue:join', { timeControl: 'none' });
  await quiet();
  b.emit('queue:join', { timeControl: 'none' });
  const [x, y] = [await ja, await jb];
  const playing = stateWhere(a, (st) => st.phase === 'playing');
  a.emit('randomize'); b.emit('randomize');
  await quiet();
  a.emit('ready', { ready: true }); b.emit('ready', { ready: true });
  await playing;
  const over = stateWhere(a, (st) => st.phase === 'over');
  a.emit('resign');
  await over;
  const left = next(a, 'left');
  const seen = stateWhere(b, (st) => !st.members.some((m) => m.name === 'Qa9'));
  a.emit('leaveTable');
  assert.equal((await left).code, x.code);
  const st = await seen;
  assert.equal(st.seats[x.color], null);
  assert.equal(st.members.length, 1);
  assert.equal(y.code, x.code);
});

// ---- Final review fixes ----

// Two players matched and into the battle; resolves with { a, b, code, cookieA }.
async function quickBattle(nameA, nameB) {
  const cookieA = await guest(nameA);
  const a = await h.connect(cookieA);
  const b = await connectAs(nameB);
  const ja = next(a, 'joined');
  a.emit('queue:join', { timeControl: 'none' });
  await queueWhere(a, (q) => q.waiting === true);
  b.emit('queue:join', { timeControl: 'none' });
  const { code } = await ja;
  const playing = stateWhere(a, (st) => st.phase === 'playing');
  a.emit('randomize'); b.emit('randomize');
  await quiet();
  a.emit('ready', { ready: true }); b.emit('ready', { ready: true });
  await playing;
  return { a, b, code, cookieA };
}

test('a second tab cannot queue while the account is mid-battle', async () => {
  const { code, cookieA } = await quickBattle('Qm1', 'Qm2');
  const tab = await h.connect(cookieA);
  let queued = false;
  tab.on('queue', (q) => { if (q.waiting) queued = true; });
  tab.emit('queue:join', { timeControl: 'none' });
  assert.equal(await next(tab, 'problem'), 'Finish your current game first.');
  // Nobody is paired with the refused tab.
  const c = await connectAs('Qm3');
  c.emit('queue:join', { timeControl: 'none' });
  await queueWhere(c, (q) => q.waiting === true);
  await quiet();
  assert.equal(queued, false);
  assert.equal(h.srv.rooms.get(code).game.phase, 'playing');
  c.emit('queue:leave');
  await queueWhere(c, (q) => q.waiting === false);
});

test('a tab watching another room cannot queue while the account is mid-battle', async () => {
  const { cookieA } = await quickBattle('Qm4', 'Qm5');
  const host = await connectAs('Qm6');
  host.emit('create', { timeControl: 'none' });
  const { code } = await next(host, 'joined');
  const tab = await h.connect(cookieA);
  tab.emit('join', { code, watch: true });
  assert.equal((await next(tab, 'joined')).role, 'spectator');
  tab.emit('queue:join', { timeControl: 'none' });
  assert.equal(await next(tab, 'problem'), 'Finish your current game first.');
  await quiet();
  assert.equal(h.srv.rooms.get(code).members.size, 2, 'the tab is still watching');
});

test('a failed join keeps the search; a successful join ends it', async () => {
  const a = await connectAs('Qj1');
  a.emit('queue:join', { timeControl: 'none' });
  await queueWhere(a, (q) => q.waiting === true);
  let dropped = false;
  const onQueue = (q) => { if (!q.waiting) dropped = true; };
  a.on('queue', onQueue);
  a.emit('join', { code: 'NOPE1' }); // 1 is never in a room code
  assert.equal(await next(a, 'problem'), 'No room with that code. Check it or create a new room.');
  await quiet();
  assert.equal(dropped, false, 'a mistyped code cancelled the search');
  a.off('queue', onQueue);
  // Still queued: the next player with the same time control is paired with a.
  const b = await connectAs('Qj2');
  const ja = next(a, 'joined');
  b.emit('queue:join', { timeControl: 'none' });
  assert.ok(['blue', 'red'].includes((await ja).role));

  const c = await connectAs('Qj3');
  c.emit('queue:join', { timeControl: 'none' });
  await queueWhere(c, (q) => q.waiting === true);
  const host = await connectAs('Qj4');
  host.emit('create', { timeControl: 'none' });
  const { code } = await next(host, 'joined');
  const left = queueWhere(c, (q) => q.waiting === false);
  c.emit('join', { code });
  await next(c, 'joined');
  await left;
  const d = await connectAs('Qj5');
  let paired = false;
  c.on('joined', () => { paired = true; });
  d.emit('queue:join', { timeControl: 'none' });
  await queueWhere(d, (q) => q.waiting === true);
  await quiet();
  assert.equal(paired, false);
  d.emit('queue:leave');
  await queueWhere(d, (q) => q.waiting === false);
});

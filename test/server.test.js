const test = require('node:test');
const assert = require('node:assert/strict');
const { hashToken, SESSION_MS } = require('../auth');
const G = require('../game');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const { roomy, startServer, next, stateWhere, quiet } = require('./helpers');

let h;
let alexCookie;
test.before(async () => { h = await startServer(roomy()); });
test.after(async () => { await h.close(); });

test('register, me, logout', async () => {
  const reg = await h.post('/api/auth/register', { username: 'Alex', password: 'password1' });
  assert.equal(reg.status, 200);
  assert.deepEqual(reg.json, { user: { username: 'Alex', guest: false, skin: 'command', canRename: true } });
  assert.ok(reg.cookie, 'gsid cookie set');
  assert.match(reg.setCookie, /HttpOnly/);
  assert.match(reg.setCookie, /SameSite=Lax/);
  assert.match(reg.setCookie, /Max-Age=2592000/);

  const me = await h.get('/api/auth/me', reg.cookie);
  assert.equal(me.status, 200);
  assert.deepEqual(me.json, { user: { username: 'Alex', guest: false, skin: 'command', canRename: true } });

  const out = await h.post('/api/auth/logout', {}, reg.cookie);
  assert.equal(out.status, 200);
  assert.match(out.setCookie, /Max-Age=0/);

  const after = await h.get('/api/auth/me', reg.cookie);
  assert.equal(after.status, 401);
  assert.match(after.setCookie || '', /Max-Age=0/, 'invalid cookie is cleared');
});

test('non-JSON bodies are refused', async () => {
  const r = await h.post('/api/auth/login', undefined);
  assert.equal(r.status, 415);
  assert.ok(r.json.error);
});

test('login', async () => {
  const wrong = await h.post('/api/auth/login', { username: 'Alex', password: 'nope-nope' });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.json, { error: 'Wrong username or password.' });
  assert.equal(wrong.cookie, null);

  const unknown = await h.post('/api/auth/login', { username: 'Nobody', password: 'password1' });
  assert.equal(unknown.status, 401);
  assert.deepEqual(unknown.json, { error: 'Wrong username or password.' });

  const ok = await h.post('/api/auth/login', { username: 'ALEX', password: 'password1' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { user: { username: 'Alex', guest: false, skin: 'command', canRename: true } });
  assert.ok(ok.cookie);
  alexCookie = ok.cookie;
});

test('duplicate names', async () => {
  const dup = await h.post('/api/auth/register', { username: 'alex', password: 'password1' });
  assert.equal(dup.status, 409);
  assert.ok(dup.json.error);
  const g = await h.post('/api/auth/guest', { username: ' Alex ' });
  assert.equal(g.status, 409);
});

test('skin preference is saved on the account', async () => {
  const reg = await h.post('/api/auth/register', { username: 'Skinny', password: 'password1' });
  assert.equal(reg.json.user.skin, 'command');
  const ok = await h.post('/api/auth/skin', { skin: 'keep' }, reg.cookie);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { user: { username: 'Skinny', guest: false, skin: 'keep', canRename: true } });
  assert.equal((await h.get('/api/auth/me', reg.cookie)).json.user.skin, 'keep');
  const bad = await h.post('/api/auth/skin', { skin: 'neon' }, reg.cookie);
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json, { error: 'Unknown skin.' });
  assert.equal((await h.get('/api/auth/me', reg.cookie)).json.user.skin, 'keep');
  const anon = await h.post('/api/auth/skin', { skin: 'field' });
  assert.equal(anon.status, 401);
  assert.deepEqual(anon.json, { error: 'Sign in first.' });
});

test('guest and upgrade', async () => {
  const g = await h.post('/api/auth/guest', { username: 'Sam' });
  assert.equal(g.status, 200);
  assert.deepEqual(g.json, { user: { username: 'Sam', guest: true, skin: 'command', canRename: true } });

  const guestLogin = await h.post('/api/auth/login', { username: 'Sam', password: 'password1' });
  assert.equal(guestLogin.status, 401);
  assert.deepEqual(guestLogin.json, { error: 'Wrong username or password.' });

  const short = await h.post('/api/auth/upgrade', { password: 'short' }, g.cookie);
  assert.equal(short.status, 400);
  const up = await h.post('/api/auth/upgrade', { password: 'password2' }, g.cookie);
  assert.equal(up.status, 200);
  assert.deepEqual(up.json, { user: { username: 'Sam', guest: false, skin: 'command', canRename: true } });
  const again = await h.post('/api/auth/upgrade', { password: 'password3' }, g.cookie);
  assert.equal(again.status, 400);

  const login = await h.post('/api/auth/login', { username: 'sam', password: 'password2' });
  assert.equal(login.status, 200);
});

test('rate limit', async () => {
  const r = await startServer(); // the real limits
  try {
    await r.post('/api/auth/register', { username: 'Target', password: 'password1' });
    for (let i = 0; i < 10; i++) {
      const res = await r.post('/api/auth/login', { username: 'Target', password: `wrong-${i}-pw` });
      assert.equal(res.status, 401);
    }
    const blocked = await r.post('/api/auth/login', { username: 'Target', password: 'password1' });
    assert.equal(blocked.status, 429);
    assert.match(blocked.json.error, /^Too many attempts, try again in \d+ minutes?\.?$/);
  } finally {
    await r.close();
  }
});

test('sign-up limit', async () => {
  const r = await startServer();
  try {
    let first = null;
    for (let i = 0; i < 10; i++) {
      const res = await r.post('/api/auth/guest', { username: `Guest${i}` });
      assert.equal(res.status, 200);
      first ||= res.cookie;
    }
    const blocked = await r.post('/api/auth/guest', { username: 'Guest10' });
    assert.equal(blocked.status, 429);
    const reg = await r.post('/api/auth/register', { username: 'Late', password: 'password1' });
    assert.equal(reg.status, 429);
    const rename = await r.post('/api/auth/rename', { username: 'Renamed' }, first);
    assert.equal(rename.status, 429, 'a rename counts against the sign-up limit');
  } finally {
    await r.close();
  }
});

test('parallel wrong logins cannot get past the limit', async () => {
  const r = await startServer(); // the real limits
  try {
    await r.post('/api/auth/register', { username: 'Rush', password: 'password1' });
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      r.post('/api/auth/login', { username: 'Rush', password: `wrong-${i}-pw` })));
    const counts = { 401: 0, 429: 0 };
    for (const res of all) counts[res.status] = (counts[res.status] || 0) + 1;
    assert.ok(counts[401] <= 10, `at most 10 guesses checked, got ${counts[401]}`);
    assert.equal(counts[401] + counts[429], 20);
    // Still locked out with the right password.
    assert.equal((await r.post('/api/auth/login', { username: 'Rush', password: 'password1' })).status, 429);
  } finally {
    await r.close();
  }
});

test('parallel sign-ups cannot get past the limit', async () => {
  const r = await startServer();
  try {
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      r.post('/api/auth/guest', { username: `Rush${i}` })));
    const ok = all.filter((res) => res.status === 200).length;
    assert.equal(ok, 10);
    assert.ok(all.every((res) => res.status === 200 || res.status === 429));
  } finally {
    await r.close();
  }
});

test('parallel renames cannot get past the sign-up limit', async () => {
  const r = await startServer(); // the real limits: 10 an hour
  try {
    const cookies = [];
    for (let i = 0; i < 5; i++) cookies.push((await r.post('/api/auth/guest', { username: `Par${i}` })).cookie);
    // A slow session read (as with a remote database) opens the window between the check and the count.
    const getSession = r.store.getSession.bind(r.store);
    r.store.getSession = async (...args) => { await new Promise((res) => setTimeout(res, 30)); return getSession(...args); };
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      r.post('/api/auth/rename', { username: `Para${i}` }, cookies[i % 5])));
    const counts = {};
    for (const res of all) counts[res.status] = (counts[res.status] || 0) + 1;
    assert.equal(counts[429], 5, `5 of 10 over the limit, got ${JSON.stringify(counts)}`);
    assert.ok(all.every((res) => [200, 403, 429].includes(res.status)));
  } finally {
    await r.close();
  }
});

test('a taken name does not count against the sign-up limit', async () => {
  const r = await startServer();
  try {
    assert.equal((await r.post('/api/auth/guest', { username: 'Taken' })).status, 200);
    for (let i = 0; i < 12; i++) assert.equal((await r.post('/api/auth/guest', { username: 'taken' })).status, 409);
    assert.equal((await r.post('/api/auth/guest', { username: 'Fresh' })).status, 200);
  } finally {
    await r.close();
  }
});

test('malformed socket payloads do not crash the server', async () => {
  const anon = await h.connect(null);
  for (const bad of [null, 5]) {
    anon.emit('create', bad);
    assert.equal(await next(anon, 'problem'), 'Sign in or play as a guest first.');
    anon.emit('join', bad);
    assert.equal(await next(anon, 'problem'), 'Sign in or play as a guest first.');
  }
  const a = await h.connect(alexCookie);
  a.emit('join', null);
  assert.equal(await next(a, 'problem'), 'No room with that code. Check it or create a new room.');
  a.emit('join', 7);
  assert.equal(await next(a, 'problem'), 'No room with that code. Check it or create a new room.');
  a.emit('randomize', null);
  assert.equal(await next(a, 'problem'), 'Join a game first.');
  a.emit('create', null);
  assert.equal((await next(a, 'joined')).color, 'blue');
  a.emit('place', 3);
  assert.equal(await next(a, 'problem'), 'Bad square.');
  // The server is still up.
  assert.equal((await h.get('/api/auth/me', alexCookie)).status, 200);
});

test('signed-out socket cannot play', async () => {
  const s = await h.connect(null);
  s.emit('create', { timeControl: 'none' });
  assert.equal(await next(s, 'problem'), 'Sign in or play as a guest first.');
  s.emit('join', { code: 'ABCDE' });
  assert.equal(await next(s, 'problem'), 'Sign in or play as a guest first.');
});

// Signs in a fresh guest and returns its cookie.
async function guest(name) {
  const g = await h.post('/api/auth/guest', { username: name });
  assert.equal(g.status, 200);
  return g.cookie;
}

// Alex creates a game; `other` (cookie) joins it. Returns the sockets and the code.
async function startGame(otherCookie) {
  const a = await h.connect(alexCookie);
  a.emit('create', { timeControl: 'none' });
  const aj = await next(a, 'joined');
  assert.equal(aj.color, 'blue');
  assert.equal(aj.token, undefined);
  const b = await h.connect(otherCookie);
  const bState = stateWhere(b, (st) => st.seats.red);
  const aState = stateWhere(a, (st) => st.seats.red);
  b.emit('join', { code: aj.code });
  const bj = await next(b, 'joined');
  assert.equal(bj.color, 'red');
  return { a, b, code: aj.code, aState: await aState, bState: await bState };
}

test('create and join', async () => {
  const kip = await guest('Kip');
  const { aState, bState } = await startGame(kip);
  for (const st of [aState, bState]) {
    assert.equal(st.seats.blue.name, 'Alex');
    assert.equal(st.seats.blue.guest, false);
    assert.equal(st.seats.red.name, 'Kip');
    assert.equal(st.seats.red.guest, true);
    assert.equal(st.seats.blue.userId, undefined, 'no user ids sent');
    assert.equal(st.seats.blue.socketId, undefined);
  }
  // During setup neither side sees the other's pieces.
  assert.ok(aState.units.every((u) => u.color === 'blue'));
  assert.ok(bState.units.every((u) => u.color === 'red'));
});

test('same user second socket takes own seat back', async () => {
  const pat = await guest('Pat');
  const { a, b, code } = await startGame(pat);
  const a2 = await h.connect(alexCookie);
  const kicked = next(a, 'problem');
  const gone = next(a, 'disconnect');
  const bSeesBack = stateWhere(b, (st) => st.seats.blue && st.seats.blue.online);
  a2.emit('join', { code });
  const j = await next(a2, 'joined');
  assert.equal(j.color, 'blue');
  assert.equal(await kicked, 'This game was opened in another tab.');
  await gone;
  const st = await bSeesBack;
  assert.equal(st.seats.red.name, 'Pat');
  assert.equal(st.seats.red.online, true);
  assert.equal(st.you, 'red');
});

test('one user cannot take both seats', async () => {
  const a = await h.connect(alexCookie);
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const a2 = await h.connect(alexCookie);
  const stateP = next(a2, 'state');
  a2.emit('join', { code });
  const j = await next(a2, 'joined');
  assert.equal(j.color, 'blue');
  const st = await stateP;
  assert.equal(st.you, 'blue');
  assert.equal(st.seats.red, null);
  assert.equal(h.srv.rooms.get(code).seats.red, null);
});

test('rejoinOnly', async () => {
  const a = await h.connect(alexCookie);
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const jo = await h.connect(await guest('Joe')); // 'Jo' is below the 3-character minimum
  let joined = false;
  jo.on('joined', () => { joined = true; });
  jo.emit('join', { code, rejoinOnly: true });
  assert.deepEqual(await next(jo, 'invited'), { code });
  await quiet();
  assert.equal(joined, false);
  assert.equal(h.srv.rooms.get(code).seats.red, null);
  // Rejoin-only gives back a seat you already hold.
  const a2 = await h.connect(alexCookie);
  a2.emit('join', { code, rejoinOnly: true });
  assert.equal((await next(a2, 'joined')).color, 'blue');
});

test('session ended elsewhere', async () => {
  const c1 = (await h.post('/api/auth/login', { username: 'Alex', password: 'password1' })).cookie;
  const c2 = (await h.post('/api/auth/login', { username: 'Alex', password: 'password1' })).cookie;
  assert.notEqual(c1, c2);
  const s1 = await h.connect(c1);
  s1.emit('create', { timeControl: 'none' });
  await next(s1, 'joined');
  const out = await h.post('/api/auth/logout', {}, c1);
  assert.equal(out.status, 200);
  const signedOut = next(s1, 'signedOut');
  const gone = next(s1, 'disconnect');
  s1.emit('randomize');
  await signedOut;
  await gone;
  assert.equal((await h.get('/api/auth/me', c2)).status, 200, 'the other session still works');
});

test('finished game reaches the leaderboard', async () => {
  const { a, b } = await startGame(await guest('Kim'));
  const playing = stateWhere(a, (st) => st.phase === 'playing');
  for (const s of [a, b]) {
    s.emit('randomize');
    s.emit('ready', { ready: true });
  }
  await playing;
  const watcher = await h.connect(null);
  const changed = next(watcher, 'leaderboardChanged');
  b.emit('resign');
  await changed;
  const lb = await h.get('/api/leaderboard');
  const alex = lb.json.players.find((p) => p.username === 'Alex');
  const kim = lb.json.players.find((p) => p.username === 'Kim');
  assert.equal(alex.points, 3);
  assert.equal(alex.guest, false);
  assert.equal(kim.points, 0);
  assert.equal(kim.guest, true);
});

test('change your username once', async () => {
  const anon = await h.post('/api/auth/rename', { username: 'Nobody' });
  assert.equal(anon.status, 401);
  assert.deepEqual(anon.json, { error: 'Sign in first.' });

  const reg = await h.post('/api/auth/register', { username: 'Before', password: 'password1' });
  assert.equal(reg.json.user.canRename, true);
  const short = await h.post('/api/auth/rename', { username: 'xy' }, reg.cookie);
  assert.equal(short.status, 400);
  assert.deepEqual(short.json, { error: 'Username must be 3 to 20 characters.' });
  const odd = await h.post('/api/auth/rename', { username: 'no spaces' }, reg.cookie);
  assert.equal(odd.status, 400);
  assert.deepEqual(odd.json, { error: 'Username can only use letters, numbers, - and _.' });
  const same = await h.post('/api/auth/rename', { username: ' Before ' }, reg.cookie);
  assert.equal(same.status, 400);
  assert.deepEqual(same.json, { error: "That's already your username." });
  assert.equal((await h.get('/api/auth/me', reg.cookie)).json.user.canRename, true, 'the same name does not use up the change');
  const taken = await h.post('/api/auth/rename', { username: 'ALEX' }, reg.cookie);
  assert.equal(taken.status, 409);
  assert.deepEqual(taken.json, { error: 'That username is taken.' });

  // A record made under the old name follows the account.
  const foil = await guest('Foil');
  const ids = { before: (await h.store.getUserByName('Before')).id, foil: (await h.store.getUserByName('Foil')).id };
  assert.equal(await h.store.record({ blue: ids.before, red: ids.foil, winner: 'blue' }), true);

  const watcher = await h.connect(null);
  const lbChanged = next(watcher, 'leaderboardChanged');
  const ok = await h.post('/api/auth/rename', { username: ' After ' }, reg.cookie);
  assert.equal(ok.status, 200);
  await lbChanged; // every open leaderboard reloads and shows the new name
  assert.deepEqual(ok.json, { user: { username: 'After', guest: false, skin: 'command', canRename: false } });
  assert.deepEqual((await h.get('/api/auth/me', reg.cookie)).json, ok.json, 'the session carries on under the new name');
  const again = await h.post('/api/auth/rename', { username: 'Later' }, reg.cookie);
  assert.equal(again.status, 403);
  assert.deepEqual(again.json, { error: "You've already changed your username once." });

  assert.equal((await h.post('/api/auth/login', { username: 'Before', password: 'password1' })).status, 401);
  const login = await h.post('/api/auth/login', { username: 'after', password: 'password1' });
  assert.equal(login.status, 200);
  assert.equal(login.json.user.username, 'After');
  assert.equal(login.json.user.canRename, false);
  assert.equal((await h.post('/api/auth/guest', { username: 'before' })).status, 200, 'the old name is free');

  const lb = (await h.get('/api/leaderboard')).json.players;
  assert.equal(lb.find((p) => p.username === 'After').points, 3);
  assert.ok(!lb.some((p) => p.username === 'Before'));

  // A guest can change theirs too; a case-only change counts.
  const g = await h.post('/api/auth/guest', { username: 'casey' });
  const cased = await h.post('/api/auth/rename', { username: 'Casey' }, g.cookie);
  assert.deepEqual(cased.json, { user: { username: 'Casey', guest: true, skin: 'command', canRename: false } });
  assert.equal((await h.post('/api/auth/rename', { username: 'CASEY' }, g.cookie)).status, 403);
  assert.equal((await h.post('/api/auth/rename', undefined, foil)).status, 415);
});

test('a rename shows at once in the rooms you are in', async () => {
  const ren = await guest('Ren');
  const { a, b, code } = await startGame(ren);
  const said = stateWhere(a, (st) => st.chat.some((c) => c.text === 'hello'));
  b.emit('chat', { text: 'hello' });
  assert.equal((await said).chat.find((c) => c.text === 'hello').name, 'Ren');

  const notice = next(a, 'renamed');
  const seen = stateWhere(a, (st) => st.seats.red && st.seats.red.name === 'Renata');
  const res = await h.post('/api/auth/rename', { username: 'Renata' }, ren);
  assert.equal(res.status, 200);
  assert.deepEqual(await notice, { from: 'Ren', to: 'Renata' });
  const st = await seen;
  assert.ok(st.members.some((m) => m.name === 'Renata' && m.role === 'red'));
  assert.ok(!st.members.some((m) => m.name === 'Ren'));
  const hello = st.chat.find((c) => c.text === 'hello');
  assert.equal(hello.name, 'Renata', 'chat history shows the new name');
  assert.equal(hello.userId, undefined, 'no user ids sent');

  // The socket now acts under the new name: a new message and a rejoin both carry it.
  const later = stateWhere(a, (x) => x.chat.some((c) => c.text === 'again'));
  b.emit('chat', { text: 'again' });
  assert.equal((await later).chat.find((c) => c.text === 'again').name, 'Renata');
  const rejoined = stateWhere(a, (x) => x.seats.red && x.seats.red.online, 2000);
  b.emit('join', { code });
  await next(b, 'joined');
  assert.equal((await rejoined).seats.red.name, 'Renata');
  await quiet();
  assert.equal(h.srv.rooms.get(code).seats.red.username, 'Renata');
});

test('a rename also renames your chat lines in rooms you have left', async () => {
  const lea = await guest('Leaver');
  const { a, b, code } = await startGame(lea);
  const said = stateWhere(a, (st) => st.chat.some((c) => c.text === 'bye'));
  b.emit('chat', { text: 'bye' });
  await said;
  const gone = stateWhere(a, (st) => !st.seats.red);
  b.emit('leaveRoom');
  await next(b, 'left');
  await gone;
  assert.equal(h.srv.rooms.get(code).members.size, 1);
  const renamed = stateWhere(a, (st) => st.chat.some((c) => c.text === 'bye' && c.name === 'Departed'));
  assert.equal((await h.post('/api/auth/rename', { username: 'Departed' }, lea)).status, 200);
  const st = await renamed;
  assert.ok(!st.chat.some((c) => c.name === 'Leaver'), 'the freed name is on no old line');
});

test('a rename updates an open invitation', async () => {
  const kipCookie = await guest('Kipper');
  const a = await h.connect(alexCookie);
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const k = await h.connect(kipCookie);
  k.emit('join', { code, watch: true });
  assert.equal((await next(k, 'joined')).role, 'spectator');
  await quiet();
  const invited = stateWhere(a, (st) => st.invite && st.invite.to === 'Kipper');
  a.emit('invite', { username: 'Kipper' });
  await invited;
  const renamed = stateWhere(a, (st) => st.invite && st.invite.to === 'Kipling');
  assert.equal((await h.post('/api/auth/rename', { username: 'Kipling' }, kipCookie)).status, 200);
  await renamed;
});

test('sliding renewal', async () => {
  const login = await h.post('/api/auth/login', { username: 'Alex', password: 'password1' });
  const token = login.cookie.slice('gsid='.length);
  const th = hashToken(token);
  const now = Date.now();
  const oldExpiry = new Date(now + SESSION_MS - 2 * DAY);
  await h.store.renewSession(th, oldExpiry, new Date(now - 2 * DAY));
  const me = await h.get('/api/auth/me', login.cookie);
  assert.equal(me.status, 200);
  assert.ok(me.setCookie, 'cookie re-sent');
  assert.match(me.setCookie, new RegExp(`gsid=${token}`));
  assert.match(me.setCookie, /Max-Age=2592000/);
  const s = await h.store.getSession(th);
  assert.ok(s.expiresAt > oldExpiry);

  await h.store.renewSession(th, oldExpiry, new Date(now - HOUR));
  const me2 = await h.get('/api/auth/me', login.cookie);
  assert.equal(me2.status, 200);
  assert.equal(me2.setCookie, null);
});

// ---------- saved layouts ----------

// Registers a fresh account and returns its cookie.
async function player(name) {
  const r = await h.post('/api/auth/register', { username: name, password: 'password1' });
  assert.equal(r.status, 200);
  return r.cookie;
}

// `a` creates a game (no clock) and `b` joins it, on harness `hh`. Returns the sockets and the code.
async function pair(hh, cookieA, cookieB, timeControl = 'none') {
  const a = await hh.connect(cookieA);
  a.emit('create', { timeControl });
  const { code } = await next(a, 'joined');
  const b = await hh.connect(cookieB);
  b.emit('join', { code });
  await next(b, 'joined');
  return { a, b, code };
}

const placed = (st) => st.units.filter((u) => u.color === st.you && u.pos);
// The layout (cells) a player's own pieces make, as the server should report it.
const cellsOf = (st) => placed(st).map((u) => `${u.type}@${u.pos}`).sort();
const squaresOf = (color, cells) => cells.map((c) => `${c.type}@${G.squareFor(color, c.row, c.col)}`).sort();

test('layouts list on connect', async () => {
  const s = await h.connect(await player('Lena'));
  await quiet();
  assert.deepEqual(s.lastLayouts, []);
  const anon = await h.connect(null);
  await quiet();
  assert.equal(anon.lastLayouts, undefined);
});

test('save requires a full army', async () => {
  const { a } = await pair(h, await player('Mara'), await guest('Nell'));
  a.emit('layouts:save', { name: 'A' });
  assert.equal(typeof await next(a, 'problem'), 'string');
  a.emit('randomize');
  const st = await stateWhere(a, (x) => placed(x).length === 21);
  a.emit('layouts:save', { name: 'A' });
  const list = await next(a, 'layouts');
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'A');
  assert.deepEqual(squaresOf(st.you, list[0].cells), cellsOf(st));
});

test('cap of five', async () => {
  const { a } = await pair(h, await player('Orla'), await guest('Pia'));
  a.emit('randomize');
  for (let i = 1; i <= 5; i++) {
    a.emit('layouts:save', { name: `L${i}` });
    assert.equal((await next(a, 'layouts')).length, i);
  }
  a.emit('layouts:save', { name: 'L6' });
  assert.equal(typeof await next(a, 'problem'), 'string');
  const first = a.lastLayouts[0];
  a.emit('layouts:save', { name: 'L6', replaceId: first.id });
  const list = await next(a, 'layouts');
  assert.equal(list.length, 5);
  assert.ok(list.some((l) => l.name === 'L6'));
});

test('load', async () => {
  const { a, b, code } = await pair(h, await player('Quin'), await guest('Rex'));
  a.emit('randomize');
  const st = await stateWhere(a, (x) => placed(x).length === 21);
  const before = cellsOf(st);
  a.emit('layouts:save', { name: 'Keep' });
  const [layout] = await next(a, 'layouts');
  a.emit('clear');
  await stateWhere(a, (x) => placed(x).length === 0);
  a.emit('layouts:load', { id: layout.id });
  const loaded = await stateWhere(a, (x) => placed(x).length === 21);
  assert.deepEqual(cellsOf(loaded), before);
  // Ready: loading is refused and the board stays.
  a.emit('ready', { ready: true });
  await stateWhere(a, (x) => x.ready && x.ready[x.you]);
  a.emit('layouts:load', { id: layout.id });
  assert.equal(typeof await next(a, 'problem'), 'string');
  const mine = h.srv.rooms.get(code).game.units.filter((u) => u.color === 'blue');
  assert.deepEqual(mine.map((u) => `${u.type}@${u.pos}`).sort(), before, 'board unchanged');
  // During play: refused too.
  b.emit('randomize');
  b.emit('ready', { ready: true });
  await stateWhere(a, (x) => x.phase === 'playing');
  a.emit('layouts:load', { id: layout.id });
  assert.equal(typeof await next(a, 'problem'), 'string');
});

test("another user's id", async () => {
  const { a } = await pair(h, await player('Sal'), await guest('Tess'));
  a.emit('randomize');
  await stateWhere(a, (x) => placed(x).length === 21);
  a.emit('layouts:save', { name: 'Mine' });
  const [layout] = await next(a, 'layouts');
  const other = await h.connect(await player('Uma'));
  other.emit('create', { timeControl: 'none' });
  await next(other, 'joined');
  for (const [ev, body] of [['layouts:load', { id: layout.id }], ['layouts:rename', { id: layout.id, name: 'X' }], ['layouts:delete', { id: layout.id }], ['layouts:default', { id: layout.id }]]) {
    other.emit(ev, body);
    assert.equal(typeof await next(other, 'problem'), 'string', ev);
  }
  a.emit('layouts:rename', { id: layout.id, name: 'Renamed' });
  assert.equal((await next(a, 'layouts'))[0].name, 'Renamed');
});

test('default placed when setup begins, and after a rematch', async () => {
  const alex = await player('Vera');
  const sam = await guest('Walt');
  const first = await pair(h, alex, sam);
  first.a.emit('randomize');
  await stateWhere(first.a, (x) => placed(x).length === 21);
  first.a.emit('layouts:save', { name: 'Fav' });
  const [layout] = await next(first.a, 'layouts');
  first.a.emit('layouts:default', { id: layout.id });
  assert.equal((await next(first.a, 'layouts'))[0].isDefault, true);

  const a = await h.connect(alex);
  const seen = stateWhere(a, (x) => placed(x).length === 21);
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  assert.deepEqual(cellsOf(await seen), squaresOf('blue', layout.cells));
  const b = await h.connect(sam);
  const bSeen = stateWhere(b, (x) => x.seats.blue && x.seats.red);
  b.emit('join', { code });
  await next(b, 'joined');
  assert.equal(placed(await bSeen).length, 0, 'no default, nothing placed');

  // Rematch: the default goes down again.
  a.emit('ready', { ready: true });
  b.emit('randomize');
  b.emit('ready', { ready: true });
  await stateWhere(a, (x) => x.phase === 'playing');
  b.emit('resign');
  await stateWhere(a, (x) => x.phase === 'over');
  const again = stateWhere(a, (x) => x.phase === 'setup' && placed(x).length === 21);
  a.emit('rematch');
  b.emit('rematch');
  const st = await again;
  assert.deepEqual(cellsOf(st), squaresOf(st.you, layout.cells));
});

test('setup timeout uses the default', async () => {
  const timeControls = {
    none: { label: 'No clock', clock: null, setupMs: null },
    fast: { label: 'Fast', clock: null, setupMs: 300 }
  };
  const t = await startServer(roomy(), timeControls);
  try {
    const reg = async (name) => (await t.post('/api/auth/register', { username: name, password: 'password1' })).cookie;
    const alex = await reg('Xena');
    const sam = await reg('Yuri');
    const first = await pair(t, alex, await reg('Zed'));
    first.a.emit('randomize');
    await stateWhere(first.a, (x) => placed(x).length === 21);
    first.a.emit('layouts:save', { name: 'Fav' });
    const [layout] = await next(first.a, 'layouts');
    first.a.emit('layouts:default', { id: layout.id });
    await next(first.a, 'layouts');

    const a = await t.connect(alex);
    const full = stateWhere(a, (x) => placed(x).length === 21);
    a.emit('create', { timeControl: 'fast' });
    const { code } = await next(a, 'joined');
    await full;
    a.emit('clear');
    await stateWhere(a, (x) => placed(x).length === 0);
    const b = await t.connect(sam);
    b.emit('join', { code });
    await next(b, 'joined');
    b.emit('randomize');
    const done = await stateWhere(a, (x) => x.phase === 'playing', 3000);
    assert.deepEqual(cellsOf(done), squaresOf(done.you, layout.cells));
    assert.ok(done.log.some((l) => /from the default layout first, then at random/.test(l)), 'log mentions the default');
  } finally {
    await t.close();
  }
});

test('setup view never carries enemy ranks', async () => {
  const { a, b } = await pair(h, await player('Hide1'), await player('Hide2'));
  a.emit('randomize');
  b.emit('randomize');
  const st = await stateWhere(a, (x) => placed(x).length === 21 && x.ready.red === false);
  assert.equal(st.phase, 'setup');
  for (const u of st.units.filter((x) => x.color !== st.you)) assert.equal('type' in u, false, 'enemy unit leaks its rank');
});

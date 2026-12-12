const test = require('node:test');
const assert = require('node:assert/strict');
const { roomy, startServer, next, stateWhere, quiet } = require('./helpers');
const G = require('../game');

let h;
test.before(async () => { h = await startServer(roomy()); });
test.after(async () => { await h.close(); });

// Signs in a fresh guest and returns its cookie.
async function guest(name) {
  const g = await h.post('/api/auth/guest', { username: name });
  assert.equal(g.status, 200);
  return g.cookie;
}

// Connects `cookie`, joins `code` and returns { s, joined, state }.
async function enter(cookie, code, extra = {}) {
  const s = await h.connect(cookie);
  const state = next(s, 'state');
  s.emit('join', { code, ...extra });
  const joined = await next(s, 'joined');
  return { s, joined, state: await state };
}

// Alex (blue) creates a room and Kip joins (red).
async function table(alex, kip) {
  const a = await h.connect(await guest(alex));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const k = await enter(await guest(kip), code);
  assert.equal(k.joined.color, 'red');
  return { a, b: k.s, code };
}

// Both sides randomize and ready; resolves once the battle is on.
async function startBattle(a, b) {
  const playing = stateWhere(a, (st) => st.phase === 'playing');
  a.emit('randomize'); b.emit('randomize');
  await quiet();
  a.emit('ready', { ready: true }); b.emit('ready', { ready: true });
  return playing;
}

// Puts a General next to a Private and has the side to move attack it.
async function challenge(code, a, b) {
  const game = h.srv.rooms.get(code).game;
  game.turn = 'blue';
  const blue = game.units.find((u) => u.color === 'blue' && u.pos);
  const red = game.units.find((u) => u.color === 'red' && u.pos);
  blue.type = 'general1'; blue.pos = [3, 4];
  red.type = 'private'; red.pos = [4, 4];
  a.emit('move', { from: [3, 4], to: [4, 4] });
}

test('third person to enter the code spectates', async () => {
  const { code } = await table('Alex', 'Kip');
  const z = await enter(await guest('Zed'), code);
  assert.equal(z.joined.role, 'spectator');
  assert.equal(z.joined.color, null);
  const st = z.state;
  assert.equal(st.role, 'spectator');
  assert.equal(st.you, null);
  assert.deepEqual(st.members.map((m) => m.name), ['Alex', 'Kip', 'Zed']);
  assert.deepEqual(st.members.map((m) => m.role), ['blue', 'red', 'spectator']);
});

test('watch keeps the open seat free', async () => {
  const a = await h.connect(await guest('Alva'));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const k = await enter(await guest('Kipp'), code, { watch: true });
  assert.equal(k.joined.role, 'spectator');
  const room = h.srv.rooms.get(code);
  assert.equal(room.seats.red, null);
  assert.equal(room.openSeat, true);
  assert.equal(room.kind, 'private');
  assert.equal(room.invite, null);
  const lee = await enter(await guest('Leeo'), code);
  assert.equal(lee.joined.color, 'red');
  assert.equal(room.openSeat, false);
});

test('spectator view never carries ranks', async () => {
  const { a, b, code } = await table('Anna', 'Bobb');
  const z = await enter(await guest('Spec1'), code);
  assert.equal(z.state.units.length, 0);
  a.emit('randomize');
  const setup = await stateWhere(z.s, (x) => x.placed && x.placed.blue === 21);
  assert.equal(setup.units.length, 0);
  assert.deepEqual(setup.placed, { blue: 21, red: 0 });
  b.emit('randomize');
  await quiet();
  a.emit('ready', { ready: true }); b.emit('ready', { ready: true });
  const play = await stateWhere(z.s, (x) => x.phase === 'playing');
  assert.equal(play.units.length, 42);
  assert.ok(play.units.every((u) => !('type' in u)));
  const after = stateWhere(z.s, (x) => x.battles.length === 1);
  await challenge(code, a, b);
  const st = await after;
  assert.equal(st.battles[0].attacker.type, undefined);
  assert.equal(st.battles[0].defender.type, undefined);
  assert.equal(st.battles[0].result, 'attacker');
  assert.deepEqual(st.lostCount, { blue: 0, red: 1 });
  const labels = Object.values(G.PIECES).map((p) => p.label);
  assert.ok(st.log.length > 0);
  for (const line of st.log) for (const l of labels) assert.ok(!line.includes(l), `${line} names ${l}`);
  assert.ok(st.units.every((u) => !('type' in u)));
  const over = stateWhere(z.s, (x) => x.phase === 'over');
  a.emit('resign');
  const end = await over;
  assert.ok(end.units.every((u) => typeof u.type === 'string'));
  assert.ok(end.battles[0].attacker.type);
});

test('players see only their own ranks in battles', async () => {
  const { a, b, code } = await table('Cyrus', 'Dee');
  await startBattle(a, b);
  const aSees = stateWhere(a, (x) => x.battles.length === 1);
  const bSees = stateWhere(b, (x) => x.battles.length === 1);
  await challenge(code, a, b);
  const as = await aSees;
  const bs = await bSees;
  assert.equal(as.battles[0].attacker.type, 'general1');
  assert.equal(as.battles[0].defender.type, undefined);
  assert.equal(bs.battles[0].attacker.type, undefined);
  assert.equal(bs.battles[0].defender.type, 'private');
});

test("spectators can't act but can chat", async () => {
  const { a, code } = await table('Eve', 'Fay');
  const z = await enter(await guest('Zed2'), code);
  for (const ev of ['place', 'unplace', 'randomize', 'clear', 'ready', 'move', 'resign', 'offerDraw', 'declineDraw', 'rematch', 'layouts:save', 'layouts:load']) {
    z.s.emit(ev, {});
    assert.equal(await next(z.s, 'problem'), "Spectators can't do that.", ev);
  }
  const chat = stateWhere(a, (x) => x.chat.length === 1);
  z.s.emit('chat', { text: 'hi' });
  const st = await chat;
  const last = st.chat[st.chat.length - 1];
  assert.equal(last.name, 'Zed2');
  assert.equal(last.role, 'spectator');
  assert.equal(last.color, null);
  assert.equal(last.text, 'hi');
});

test('seated player rejoins their seat, not as spectator', async () => {
  const kipCookie = await guest('Kay');
  const a = await h.connect(await guest('Gus'));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const first = await enter(kipCookie, code);
  assert.equal(first.joined.color, 'red');
  await enter(await guest('Zed3'), code);
  const gone = next(first.s, 'disconnect');
  const again = await enter(kipCookie, code);
  assert.equal(again.joined.color, 'red');
  assert.equal(again.joined.role, 'red');
  assert.equal(again.state.you, 'red');
  await gone;
  assert.equal(h.srv.rooms.get(code).members.size, 3);
});

test('room full', async () => {
  const a = await h.connect(await guest('Hostt'));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  for (let i = 1; i < 30; i++) await enter(await guest(`Mem${i}`), code);
  assert.equal(h.srv.rooms.get(code).members.size, 30);
  const s = await h.connect(await guest('Late1'));
  s.emit('join', { code });
  assert.equal(await next(s, 'problem'), 'This room is full.');
});

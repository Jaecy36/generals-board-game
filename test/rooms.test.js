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
  const blue = game.units.find((u) => u.color === 'blue' && u.pos && u.type !== 'flag'); // never a Flag: losing it ends the game
  const red = game.units.find((u) => u.color === 'red' && u.pos && u.type !== 'flag');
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

// ---- Task 2: leave table, leave room, take a seat, invitations ----


test('leave table after a game, invite a spectator, accept', async () => {
  const { a, b, code } = await table('Alex2', 'Kipper');
  const z = await enter(await guest('Zedd'), code);
  await startBattle(a, b);
  const over = stateWhere(b, (x) => x.phase === 'over');
  b.emit('resign');
  await over;
  const kipLeft = stateWhere(b, (x) => x.role === 'spectator');
  b.emit('leaveTable');
  const st = await kipLeft;
  assert.equal(st.seats.red, null);
  assert.equal(st.phase, 'setup');
  assert.deepEqual(st.score, { blue: 0, red: 0, draw: 0 });
  assert.equal(st.invite, null);
  const zInv = stateWhere(z.s, (x) => x.invite);
  const aInv = stateWhere(a, (x) => x.invite);
  a.emit('invite', { username: 'zedd' });
  const zi = await zInv;
  assert.equal(zi.invite.from, 'Alex2');
  assert.ok(zi.invite.expiresIn > 0 && zi.invite.expiresIn <= 60000);
  assert.deepEqual(Object.keys(zi.invite).sort(), ['expiresIn', 'from']);
  const ai = await aInv;
  assert.equal(ai.invite.to, 'Zedd');
  assert.deepEqual(Object.keys(ai.invite).sort(), ['expiresIn', 'to']);
  const seated = stateWhere(a, (x) => x.seats.red && x.seats.red.name === 'Zedd');
  const zSeated = stateWhere(z.s, (x) => x.role === 'red');
  z.s.emit('inviteAnswer', { accept: true });
  const as = await seated;
  assert.equal(as.invite, null);
  const zs = await zSeated;
  assert.equal(zs.you, 'red');
  assert.equal(zs.phase, 'setup');
  assert.ok(zs.setupLeft === null || zs.setupLeft > 0);
  z.s.emit('ready', { ready: true });
  await quiet();
  assert.equal(h.srv.rooms.get(code).game.ready.red, false); // not enough pieces, but no spectator refusal
});

test('a player who left the table is a spectator; an accepted invitee can act', async () => {
  const { a, b, code } = await table('Gwen', 'Hal');
  const z = await enter(await guest('Zed5'), code);
  b.emit('leaveTable');
  await stateWhere(b, (x) => x.role === 'spectator');
  b.emit('ready', { ready: true });
  assert.equal(await next(b, 'problem'), "Spectators can't do that.");
  a.emit('invite', { username: 'Zed5' });
  await stateWhere(z.s, (x) => x.invite);
  z.s.emit('inviteAnswer', { accept: true });
  await stateWhere(z.s, (x) => x.role === 'red');
  z.s.emit('randomize');
  const st = await stateWhere(z.s, (x) => x.units.length === 21);
  assert.equal(st.you, 'red');
  z.s.emit('ready', { ready: true });
  await stateWhere(z.s, (x) => x.ready.red === true);
});

test('decline keeps the spectator watching', async () => {
  const { a, b, code } = await table('Ivan', 'Joel');
  const z = await enter(await guest('Zed6'), code);
  b.emit('leaveTable');
  await stateWhere(a, (x) => x.seats.red === null);
  a.emit('invite', { username: 'Zed6' });
  await stateWhere(z.s, (x) => x.invite);
  const note = next(a, 'notice');
  const zOff = stateWhere(z.s, (x) => x.invite === null);
  const aOff = stateWhere(a, (x) => x.invite === null);
  z.s.emit('inviteAnswer', { accept: false });
  assert.equal(await note, 'Zed6 declined the invitation.');
  assert.equal((await zOff).role, 'spectator');
  assert.equal((await aOff).invite, null);
});

test('leaving mid-battle is refused', async () => {
  const { a, b } = await table('Kate', 'Lou');
  await startBattle(a, b);
  for (const ev of ['leaveTable', 'leaveRoom']) {
    a.emit(ev);
    assert.equal(await next(a, 'problem'), 'Finish or resign the game before leaving the table.', ev);
  }
});

test('invite cleared when the invitee leaves', async () => {
  const { a, b, code } = await table('Mona', 'Ned');
  const z = await enter(await guest('Zed7'), code);
  const lee = await enter(await guest('Lee7'), code);
  b.emit('leaveTable');
  await stateWhere(a, (x) => x.seats.red === null);
  a.emit('invite', { username: 'Zed7' });
  await stateWhere(a, (x) => x.invite);
  a.emit('invite', { username: 'Lee7' });
  assert.equal(await next(a, 'problem'), 'Wait for the current invitation.');
  const left = next(z.s, 'left');
  z.s.emit('leaveRoom');
  await left;
  const st = await stateWhere(a, (x) => x.invite === null && !x.members.some((m) => m.name === 'Zed7'));
  assert.equal(st.invite, null);
  a.emit('invite', { username: 'Lee7' });
  const li = await stateWhere(lee.s, (x) => x.invite);
  assert.equal(li.invite.from, 'Mona');
});

test('invite refusals', async () => {
  const { a, b, code } = await table('Oona', 'Pete');
  const z = await enter(await guest('Zed8'), code);
  z.s.emit('invite', { username: 'Oona' });
  assert.equal(await next(z.s, 'problem'), 'Only a seated player can invite.');
  a.emit('invite', { username: 'Zed8' });
  assert.equal(await next(a, 'problem'), 'The other seat is taken.');
  b.emit('leaveTable');
  await stateWhere(a, (x) => x.seats.red === null);
  a.emit('invite', { username: 'nobody' });
  assert.equal(await next(a, 'problem'), "They're not watching this room.");
  a.emit('invite', { username: 'Pete' }); // Pete left the table but is still watching, online
  const st = await stateWhere(b, (x) => x.invite);
  assert.equal(st.invite.from, 'Oona');
});

test('invitation expires', async () => {
  const r = await startServer(roomy(), undefined, { inviteMs: 200 });
  try {
    const g = async (n) => (await r.post('/api/auth/guest', { username: n })).cookie;
    const a = await r.connect(await g('Quin'));
    a.emit('create', { timeControl: 'none' });
    const { code } = await next(a, 'joined');
    const k = await r.connect(await g('Rex'));
    k.emit('join', { code });
    await next(k, 'joined');
    const z = await r.connect(await g('Zed9'));
    z.emit('join', { code });
    await next(z, 'joined');
    k.emit('leaveTable');
    await stateWhere(a, (x) => x.seats.red === null);
    a.emit('invite', { username: 'Zed9' });
    await stateWhere(a, (x) => x.invite);
    const st = await stateWhere(a, (x) => x.invite === null, 1000);
    assert.equal(st.invite, null);
    assert.equal((await stateWhere(z, (x) => x.invite === null)).invite, null);
    assert.equal(r.srv.rooms.get(code).invite, null);
  } finally { await r.close(); }
});

test('sit at an empty table', async () => {
  const { a, b, code } = await table('Sara', 'Tom');
  const z = await enter(await guest('Zed10'), code);
  const lee = await enter(await guest('Lee10'), code);
  a.emit('leaveTable'); b.emit('leaveTable');
  await stateWhere(z.s, (x) => x.seats.blue === null && x.seats.red === null);
  const sat = stateWhere(z.s, (x) => x.role === 'blue');
  z.s.emit('sit');
  assert.equal((await sat).you, 'blue');
  lee.s.emit('sit');
  assert.equal(await next(lee.s, 'problem'), 'Seats are filled by invitation.');
});

test('spectator leaves the room', async () => {
  const { a, code } = await table('Uma', 'Vic');
  const z = await enter(await guest('Zed11'), code);
  const left = next(z.s, 'left');
  z.s.emit('leaveRoom');
  await left;
  const st = await stateWhere(a, (x) => !x.members.some((m) => m.name === 'Zed11'));
  assert.equal(st.members.length, 2);
  assert.equal(h.srv.rooms.get(code).members.size, 2);
});

test('a room with no members left is deleted', async () => {
  const a = await h.connect(await guest('Wren'));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const left = next(a, 'left');
  a.emit('leaveRoom');
  await left;
  assert.equal(h.srv.rooms.has(code), false);
});

test('a non-member cannot open a quick room', async () => {
  const { code } = await table('Xena', 'Yul');
  h.srv.rooms.get(code).kind = 'quick';
  const s = await h.connect(await guest('Zed12'));
  s.emit('join', { code });
  assert.equal(await next(s, 'problem'), "That's a quick match; only its two players can open it.");
});

// ---- Task 3 carry-overs ----

test('sit from a seated player says they already have a seat', async () => {
  const { a } = await table('Seat1', 'Seat2');
  a.emit('sit');
  assert.equal(await next(a, 'problem'), 'You already have a seat.');
});

test('invitation cleared when the invitee disconnects', async () => {
  const { a, b, code } = await table('Disc1', 'Disc2');
  const z = await enter(await guest('Disc3'), code);
  b.emit('leaveTable');
  await stateWhere(b, (x) => x.role === 'spectator');
  a.emit('invite', { username: 'Disc3' });
  await stateWhere(a, (x) => x.invite);
  z.s.close();
  const st = await stateWhere(a, (x) => x.invite === null);
  assert.equal(st.invite, null);
  assert.equal(h.srv.rooms.get(code).invite, null);
});

test("the remaining player's default layout is placed when the second seat is filled", async () => {
  const alex = await guest('Dflt1');
  const a = await h.connect(alex);
  const seen = stateWhere(a, (x) => x.units.length === 21);
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  a.emit('randomize');
  await seen;
  a.emit('layouts:save', { name: 'Fav' });
  const [layout] = await next(a, 'layouts');
  a.emit('layouts:default', { id: layout.id });
  await next(a, 'layouts');
  const k = await enter(await guest('Dflt2'), code);
  const z = await enter(await guest('Dflt3'), code);
  await stateWhere(a, (x) => x.seats.red);
  k.s.emit('leaveTable');
  await stateWhere(a, (x) => x.units.filter((u) => u.pos).length === 0 && !x.seats.red);
  a.emit('invite', { username: 'Dflt3' });
  await stateWhere(z.s, (x) => x.invite);
  z.s.emit('inviteAnswer', { accept: true });
  const st = await stateWhere(a, (x) => x.seats.red && x.units.filter((u) => u.pos).length === 21);
  assert.equal(st.you, 'blue');
});

// ---- Task 5 fix round: the open seat and fresh setups ----

test('every view says whether the open seat is still free', async () => {
  const a = await h.connect(await guest('Open1'));
  const first = next(a, 'state');
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  assert.equal((await first).openSeat, true);
  const z = await enter(await guest('Open2'), code, { watch: true });
  assert.equal(z.state.role, 'spectator');
  assert.equal(z.state.openSeat, true);
  const zFull = stateWhere(z.s, (x) => x.seats.red);
  const k = await enter(await guest('Open3'), code);
  assert.equal(k.state.openSeat, false);
  assert.equal((await zFull).openSeat, false);
});

test('an accepted invitation uses up the open seat', async () => {
  const a = await h.connect(await guest('Inv1'));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const z = await enter(await guest('Inv2'), code, { watch: true });
  const room = h.srv.rooms.get(code);
  assert.equal(room.openSeat, true);
  a.emit('invite', { username: 'Inv2' });
  await stateWhere(z.s, (x) => x.invite);
  const seated = stateWhere(z.s, (x) => x.role === 'red');
  z.s.emit('inviteAnswer', { accept: true });
  assert.equal((await seated).openSeat, false);
  assert.equal(room.openSeat, false);
  const backToWatching = stateWhere(z.s, (x) => x.role === 'spectator');
  z.s.emit('leaveTable');
  await backToWatching;
  const late = await enter(await guest('Inv3'), code); // not watching: still only a spectator
  assert.equal(late.joined.role, 'spectator');
  assert.equal(late.state.openSeat, false);
  assert.equal(room.seats.red, null);
  late.s.emit('sit');
  assert.equal(await next(late.s, 'problem'), 'Seats are filled by invitation.');
});

test("the remaining player's default layout is placed when the other player leaves the table", async () => {
  const a = await h.connect(await guest('Stay1'));
  const placed = stateWhere(a, (x) => x.units.filter((u) => u.pos).length === 21);
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  a.emit('randomize');
  await placed;
  a.emit('layouts:save', { name: 'Stay' });
  const [layout] = await next(a, 'layouts');
  a.emit('layouts:default', { id: layout.id });
  await next(a, 'layouts');
  const k = await enter(await guest('Stay2'), code);
  const wiped = stateWhere(a, (x) => !x.seats.red && x.units.filter((u) => u.pos).length === 0);
  const restored = stateWhere(a, (x) => !x.seats.red && x.units.filter((u) => u.pos).length === 21, 3000);
  k.s.emit('leaveTable');
  await wiped; // the fresh game first...
  const st = await restored; // ...then the default layout goes down
  const cells = Object.fromEntries(layout.cells.map((c) => [`${c.row},${c.col}`, c.type])); // blue: rows as on the board
  for (const u of st.units.filter((x) => x.pos)) assert.equal(u.type, cells[`${u.pos}`]);
  assert.equal(st.ready.blue, false);
});

// ---- Final review fixes ----

// The army as the server knows it, in rank order (PIECE_TYPES order, with counts).
const RANKED = G.PIECE_TYPES.flatMap((t) => Array(G.PIECES[t].count).fill(t));
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Checks that the hidden units in a view give nothing away by their position in the array.
function assertHiddenOrderSaysNothing(view, room, colors) {
  const real = new Map(room.game.units.map((u) => [u.id, u.type]));
  assert.deepEqual(view.units.map((u) => u.id), [...view.units].sort(byId).map((u) => u.id), 'units come in id order');
  for (const c of colors) {
    const hidden = view.units.filter((u) => u.color === c && !('type' in u));
    assert.equal(hidden.length, 21);
    assert.notDeepEqual(hidden.map((u) => real.get(u.id)), RANKED, `${c}'s hidden units come in rank order`);
  }
}

test("a player's view: the order of the enemy's hidden units does not reveal ranks", async () => {
  const { a, b, code } = await table('Ord1', 'Ord2');
  const [sa, sb] = await Promise.all([startBattle(a, b), stateWhere(b, (x) => x.phase === 'playing')]);
  const room = h.srv.rooms.get(code);
  assertHiddenOrderSaysNothing(sa, room, ['red']);
  assertHiddenOrderSaysNothing(sb, room, ['blue']);
});

test("a spectator's view: the order of both hidden armies does not reveal ranks", async () => {
  const { a, b, code } = await table('Ord3', 'Ord4');
  const z = await enter(await guest('Ord5'), code);
  const play = stateWhere(z.s, (x) => x.phase === 'playing');
  await startBattle(a, b);
  assertHiddenOrderSaysNothing(await play, h.srv.rooms.get(code), ['blue', 'red']);
});

test('an invitation is cleared when someone else takes the open seat', async () => {
  const a = await h.connect(await guest('Opn1'));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const w = await enter(await guest('Opn2'), code, { watch: true });
  a.emit('invite', { username: 'Opn2' });
  await stateWhere(w.s, (x) => x.invite);
  const wOff = stateWhere(w.s, (x) => x.invite === null);
  const aOff = stateWhere(a, (x) => x.invite === null && x.seats.red);
  const t = await enter(await guest('Opn3'), code);
  assert.equal(t.joined.color, 'red');
  assert.equal(h.srv.rooms.get(code).invite, null);
  assert.equal((await wOff).invite, null);
  assert.equal((await aOff).seats.red.name, 'Opn3');
  w.s.emit('inviteAnswer', { accept: true });
  assert.equal(await next(w.s, 'problem'), 'There is no invitation for you.');
});

test('a lone seated player cannot resign or offer a draw', async () => {
  const a = await h.connect(await guest('Lone1'));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  for (const ev of ['resign', 'offerDraw']) {
    a.emit(ev);
    assert.equal(await next(a, 'problem'), 'Wait for an opponent to sit down first.', ev);
  }
  const room = h.srv.rooms.get(code);
  assert.equal(room.game.phase, 'setup');
  assert.deepEqual(room.score, { blue: 0, red: 0, draw: 0 });
  const k = await enter(await guest('Lone2'), code);
  assert.equal(k.joined.color, 'red');
  assert.equal(k.state.phase, 'setup');
});

test('the next sitter never lands in a finished game', async () => {
  const a = await h.connect(await guest('Lone3'));
  a.emit('create', { timeControl: 'none' });
  const { code } = await next(a, 'joined');
  const room = h.srv.rooms.get(code);
  G.resign(room.game, 'blue'); // as if a game had ended with the other seat empty
  const k = await enter(await guest('Lone4'), code);
  assert.equal(k.joined.color, 'red');
  assert.equal(k.state.phase, 'setup');
  assert.equal(room.game.phase, 'setup');
});

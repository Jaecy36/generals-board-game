const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../game');
const Bot = require('../bot');
const { roomy, startServer, next, stateWhere, quiet } = require('./helpers');

// A small seeded random source, so a test can replay the bot's choices exactly.
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deployed(blue, red) {
  const g = G.createGame('blue');
  for (const [c, level] of [['blue', blue], ['red', red]]) {
    const cells = Bot.chooseLayout(level);
    if (cells) assert.equal(G.setupApply(g, c, cells).ok, true);
    else G.setupRandomize(g, c);
    assert.equal(G.setReady(g, c, true).ok, true);
  }
  return g;
}

function playOut(blue, red, maxPlies = 3000) {
  const g = deployed(blue, red);
  while (g.phase === 'playing' && g.plies < maxPlies) {
    const m = Bot.chooseMove(g, g.turn, g.turn === 'blue' ? blue : red);
    assert.ok(m, 'a bot always has a move while the game is on');
    const res = G.move(g, g.turn, m.from, m.to);
    assert.equal(res.ok, true, res.error);
  }
  return g;
}

test('medium and hard layouts are legal armies with the Flag at the back', () => {
  for (const level of ['medium', 'hard']) {
    for (let i = 0; i < 50; i++) {
      const cells = Bot.chooseLayout(level);
      assert.equal(G.validateLayout(cells), null);
      assert.ok(cells.find((c) => c.type === 'flag').row <= 1);
    }
  }
  assert.equal(Bot.chooseLayout('easy'), null); // easy deploys at random
});

test('every level plays legal moves through whole games', () => {
  for (const [a, b] of [['easy', 'easy'], ['medium', 'easy'], ['hard', 'medium'], ['hard', 'hard']]) {
    const g = playOut(a, b);
    assert.equal(g.phase, 'over');
  }
});

test('hard beats easy nearly every time', () => {
  let wins = 0;
  for (let i = 0; i < 10; i++) {
    const blueIsHard = i % 2 === 0;
    const g = playOut(blueIsHard ? 'hard' : 'easy', blueIsHard ? 'easy' : 'hard');
    if (g.winner === (blueIsHard ? 'blue' : 'red')) wins++;
  }
  assert.ok(wins >= 8, `hard won ${wins} of 10`);
});

test('a bot never uses the enemy ranks: shuffling them changes nothing', () => {
  for (const level of ['easy', 'medium', 'hard']) {
    for (let trial = 0; trial < 5; trial++) {
      const g = deployed('easy', 'easy');
      for (let i = 0; i < 40 && g.phase === 'playing'; i++) {
        const m = Bot.chooseMove(g, g.turn, 'easy');
        G.move(g, g.turn, m.from, m.to);
      }
      if (g.phase !== 'playing') continue;
      const color = g.turn;
      const a = structuredClone(g);
      const b = structuredClone(g);
      a.positionCounts = {};
      b.positionCounts = {};
      // Swap ranks among the enemy pieces still on the board (the events, which keep the true ranks, stay as they were).
      const foes = b.units.filter((u) => u.color !== color && u.pos);
      const types = foes.map((u) => u.type).reverse();
      foes.forEach((u, i) => { u.type = types[i]; });
      assert.deepEqual(Bot.chooseMove(a, color, level, seeded(trial)), Bot.chooseMove(b, color, level, seeded(trial)));
      assert.ok(Bot.knowledge(a, color).foes.every((f) => !('type' in f)));
    }
  }
});

test('a hard bot challenges an enemy Flag on its back row', () => {
  const g = G.createGame('blue');
  // Red's Flag sits on blue's back row next to a blue Private; it is blue's turn and blue must challenge it.
  const place = (color, type, pos) => { g.units.find((u) => u.color === color && u.type === type && !u.pos).pos = pos; };
  place('red', 'flag', [0, 4]);
  place('blue', 'private', [0, 3]);
  place('blue', 'flag', [0, 8]);
  place('red', 'general5', [7, 0]);
  g.units = g.units.filter((u) => u.pos);
  g.phase = 'playing';
  g.started = true;
  g.pendingFlag = 'red';
  for (const level of ['medium', 'hard']) {
    assert.deepEqual(Bot.chooseMove(g, 'blue', level), { from: [0, 3], to: [0, 4] });
  }
});

// ---------- solo games on the server ----------

test('solo games against a bot', async (t) => {
  const h = await startServer(roomy(), undefined, { botDelayMs: 5 });
  t.after(() => h.close());
  const guest = async (name) => h.connect((await h.post('/api/auth/guest', { username: name })).cookie);

  const s = await guest('Solo1');
  let lbChanges = 0;
  s.on('leaderboardChanged', () => { lbChanges++; });
  const joined = next(s, 'joined');
  const first = stateWhere(s, (st) => st.kind === 'bot');
  s.emit('bot:start', { level: 'hard', timeControl: 'none' });
  const { code, color } = await joined;
  const st = await first;
  const botSide = G.opponent(color);

  await t.test('the bot is seated, deployed and ready, and its ranks stay hidden', () => {
    assert.equal(st.seats[botSide].bot, 'hard');
    assert.equal(st.seats[botSide].name, 'Hard Bot');
    assert.equal(st.ready[botSide], true);
    assert.equal(st.openSeat, false);
    assert.ok(st.units.every((u) => u.color === color || !('type' in u)));
    const room = h.srv.rooms.get(code);
    assert.equal(room.members.size, 1); // the bot holds a seat but is not a member
  });

  await t.test('nobody else can open the game', async () => {
    const other = await guest('Solo2');
    const problem = next(other, 'problem');
    other.emit('join', { code });
    assert.match(await problem, /solo game/);
  });

  await t.test('the bot moves, declines draws, and the game never reaches the leaderboard', async () => {
    s.emit('randomize');
    const playing = stateWhere(s, (x) => x.phase === 'playing');
    s.emit('ready', { ready: true });
    let now = await playing;
    if (now.turn !== color) now = await stateWhere(s, (x) => x.turn === color); // the bot moved first
    const offerDeclined = stateWhere(s, (x) => x.log.some((l) => /Hard Bot declined the draw/.test(l)));
    s.emit('offerDraw');
    await offerDeclined;
    // Make one move of our own and wait for the bot's reply.
    const game = h.srv.rooms.get(code).game;
    const m = Bot.chooseMove(game, color, 'easy');
    const plies = game.plies;
    const replied = stateWhere(s, (x) => x.phase === 'over' || (x.turn === color && x.lastMove && x.lastMove.color === botSide));
    s.emit('move', { from: m.from, to: m.to });
    await replied;
    assert.ok(game.plies >= plies + 1);
    if (game.phase === 'playing') {
      const over = stateWhere(s, (x) => x.phase === 'over');
      s.emit('resign');
      await over;
    }
    await quiet(100);
    assert.equal(lbChanges, 0);
    const lb = await h.get('/api/leaderboard');
    assert.ok(!lb.json.players.some((p) => p.username === 'Solo1'));
  });

  await t.test('the bot accepts a rematch at once and deploys again', async () => {
    const fresh = stateWhere(s, (x) => x.phase === 'setup');
    s.emit('rematch');
    const x = await fresh;
    assert.equal(x.ready[botSide], true);
    assert.equal(x.ready[color], false);
  });

  await t.test('Lobby removes the room', async () => {
    const left = next(s, 'left');
    s.emit('leaveRoom');
    await left;
    assert.equal(h.srv.rooms.has(code), false);
  });
});

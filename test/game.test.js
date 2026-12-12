const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../game');

// Builds a game already in the playing phase with only the given units on the board.
function board(units, turn = 'blue') {
  const s = G.createGame(turn);
  s.units = units.map(([color, type, r, c], i) => ({ id: `u${i}`, color, type, pos: [r, c] }));
  s.phase = 'playing';
  s.turn = turn;
  s.positionCounts = { [G.positionKey(s)]: 1 };
  return s;
}

test('challenge matrix', () => {
  const R = G.resolveChallenge;
  assert.equal(R('general5', 'general4'), 'attacker');
  assert.equal(R('captain', 'major'), 'defender');
  assert.equal(R('major', 'major'), 'both');
  assert.equal(R('private', 'private'), 'both');
  assert.equal(R('spy', 'spy'), 'both');
  // Spy beats officers both when attacking and when defending.
  assert.equal(R('spy', 'general5'), 'attacker');
  assert.equal(R('general5', 'spy'), 'defender');
  assert.equal(R('spy', 'sergeant'), 'attacker');
  assert.equal(R('sergeant', 'spy'), 'defender');
  // Private beats Spy both ways.
  assert.equal(R('private', 'spy'), 'attacker');
  assert.equal(R('spy', 'private'), 'defender');
  assert.equal(R('sergeant', 'private'), 'attacker');
  // Flag loses to everything; attacking flag beats defending flag.
  assert.equal(R('private', 'flag'), 'attacker');
  assert.equal(R('spy', 'flag'), 'attacker');
  assert.equal(R('flag', 'private'), 'defender');
  assert.equal(R('flag', 'flag'), 'attacker');
});

test('every pair of types resolves to a valid result', () => {
  for (const a of G.PIECE_TYPES) for (const d of G.PIECE_TYPES) {
    assert.ok(['attacker', 'defender', 'both'].includes(G.resolveChallenge(a, d)), `${a} vs ${d}`);
  }
});

test('army has 21 pieces and fits the 27-square setup zone', () => {
  const s = G.createGame();
  assert.equal(s.units.filter((u) => u.color === 'blue').length, 21);
  assert.equal(G.COLS * G.SETUP_ROWS.blue.length, 27);
  assert.ok(G.setupRandomize(s, 'blue').ok);
  assert.ok(G.setupRandomize(s, 'red').ok);
  assert.ok(s.units.every((u) => u.pos && G.SETUP_ROWS[u.color].includes(u.pos[0])));
  assert.ok(G.setReady(s, 'blue', true).ok);
  assert.equal(s.phase, 'setup');
  assert.ok(G.setReady(s, 'red', true).ok);
  assert.equal(s.phase, 'playing');
});

test('each army is shuffled, so the order of the units says nothing about rank', () => {
  const ranked = G.PIECE_TYPES.flatMap((t) => Array(G.PIECES[t].count).fill(t)).join();
  const seen = new Set();
  for (let i = 0; i < 20; i++) {
    const s = G.createGame();
    for (const c of G.COLORS) {
      const types = s.units.filter((u) => u.color === c).map((u) => u.type);
      assert.equal(types.length, 21);
      assert.deepEqual([...types].sort(), ranked.split(',').sort(), 'the army still has the right pieces');
      seen.add(types.join());
    }
  }
  assert.ok(!seen.has(ranked), 'an army came out in rank order');
  assert.ok(seen.size > 30, 'armies should come out in different orders');
});

test('cannot ready with pieces unplaced; setup swap works', () => {
  const s = G.createGame();
  assert.equal(G.setReady(s, 'blue', true).ok, false);
  const [a, b] = s.units.filter((u) => u.color === 'blue');
  G.setupPlace(s, 'blue', a.id, [0, 0]);
  G.setupPlace(s, 'blue', b.id, [0, 1]);
  G.setupPlace(s, 'blue', a.id, [0, 1]); // swap
  assert.deepEqual(a.pos, [0, 1]);
  assert.deepEqual(b.pos, [0, 0]);
  assert.equal(G.setupPlace(s, 'blue', a.id, [5, 0]).ok, false); // enemy zone
});

test('moves must be one orthogonal step onto a non-friendly square', () => {
  const s = board([['blue', 'major', 3, 3], ['blue', 'private', 3, 4], ['red', 'flag', 7, 8], ['blue', 'flag', 0, 0]]);
  assert.match(G.moveError(s, 'blue', [3, 3], [4, 4]), /one square/);
  assert.match(G.moveError(s, 'blue', [3, 3], [5, 3]), /one square/);
  assert.match(G.moveError(s, 'blue', [3, 3], [3, 4]), /own piece/);
  assert.match(G.moveError(s, 'red', [7, 8], [6, 8]), /not your turn/);
  assert.equal(G.moveError(s, 'blue', [3, 3], [4, 3]), null);
});

test('capturing the flag wins', () => {
  const s = board([['blue', 'private', 4, 4], ['red', 'flag', 5, 4], ['blue', 'flag', 0, 0], ['red', 'major', 7, 0]]);
  G.move(s, 'blue', [4, 4], [5, 4]);
  assert.equal(s.winner, 'blue');
  assert.equal(s.reason, 'flag_captured');
});

test('flag reaching back row with no adjacent enemy wins at once', () => {
  const s = board([['blue', 'flag', 6, 4], ['red', 'flag', 0, 0], ['red', 'major', 6, 5]]);
  // (6,5) is adjacent to (6,4) but not to (7,4); a diagonal enemy does not count.
  G.move(s, 'blue', [6, 4], [7, 4]);
  assert.equal(s.winner, 'blue');
  assert.equal(s.reason, 'flag_reached');
});

test('flag next to an enemy must survive one turn', () => {
  const s = board([['blue', 'flag', 6, 4], ['red', 'flag', 0, 0], ['red', 'private', 7, 5], ['blue', 'private', 3, 3]]);
  G.move(s, 'blue', [6, 4], [7, 4]);
  assert.equal(s.phase, 'playing');
  assert.equal(s.pendingFlag, 'blue');
  G.move(s, 'red', [0, 0], [1, 0]); // red ignores it
  assert.equal(s.winner, 'blue');
});

test('flag next to an enemy can be stopped', () => {
  const s = board([['blue', 'flag', 6, 4], ['red', 'flag', 0, 0], ['red', 'private', 7, 5], ['blue', 'private', 3, 3]]);
  G.move(s, 'blue', [6, 4], [7, 4]);
  G.move(s, 'red', [7, 5], [7, 4]);
  assert.equal(s.winner, 'red');
  assert.equal(s.reason, 'flag_captured');
});

test('red flag runs to row 0', () => {
  const s = board([['red', 'flag', 1, 2], ['blue', 'flag', 7, 8], ['blue', 'private', 5, 5]], 'red');
  G.move(s, 'red', [1, 2], [0, 2]);
  assert.equal(s.winner, 'red');
});

test('a move that repeats a position a third time is refused', () => {
  const s = board([['blue', 'major', 3, 0], ['red', 'major', 4, 8], ['blue', 'flag', 0, 0], ['red', 'flag', 7, 0]]);
  const shuffle = () => {
    assert.ok(G.move(s, 'blue', [3, 0], [3, 1]).ok);
    assert.ok(G.move(s, 'red', [4, 8], [4, 7]).ok);
    assert.ok(G.move(s, 'blue', [3, 1], [3, 0]).ok);
    assert.ok(G.move(s, 'red', [4, 7], [4, 8]).ok);
  };
  shuffle(); // start position now seen twice
  assert.ok(G.move(s, 'blue', [3, 0], [3, 1]).ok);
  assert.ok(G.move(s, 'red', [4, 8], [4, 7]).ok);
  assert.ok(G.move(s, 'blue', [3, 1], [3, 0]).ok);
  const res = G.move(s, 'red', [4, 7], [4, 8]);
  assert.equal(res.ok, false);
  assert.match(res.error, /third time/);
  assert.ok(G.move(s, 'red', [4, 7], [5, 7]).ok); // a different move is fine
});

test('100 plies without a challenge is a draw', () => {
  const s = board([['blue', 'major', 3, 0], ['red', 'major', 4, 8], ['blue', 'flag', 0, 0], ['red', 'flag', 7, 0]]);
  s.quietPlies = G.NO_PROGRESS_LIMIT - 1;
  G.move(s, 'blue', [3, 0], [2, 0]);
  assert.equal(s.winner, 'draw');
  assert.equal(s.reason, 'no_progress');
});

test('a lone flag still has legal moves (game continues, R6.2)', () => {
  const t = board([['red', 'flag', 7, 8], ['blue', 'flag', 0, 0], ['blue', 'major', 3, 3]]);
  assert.ok(G.hasLegalMove(t, 'red'));
});

test('resign and draw offers', () => {
  const s = board([['blue', 'flag', 0, 0], ['red', 'flag', 7, 0]]);
  G.offerDraw(s, 'blue');
  assert.equal(s.drawOffer, 'blue');
  G.declineDraw(s, 'red');
  assert.equal(s.drawOffer, null);
  G.offerDraw(s, 'blue');
  G.offerDraw(s, 'red'); // counter-offer = accept
  assert.equal(s.winner, 'draw');
  const t = board([['blue', 'flag', 0, 0], ['red', 'flag', 7, 0]]);
  G.resign(t, 'red');
  assert.equal(t.winner, 'blue');
});

// ---------- clocks (R2.2) and setup timer (R1.1/R1.2) ----------

const TC = { clock: { base: 60000, inc: 2000 }, setupMs: 30000 };

function clockedGame(now = 1000) {
  const s = G.createGame('blue', TC);
  G.setupRandomize(s, 'blue');
  G.setupRandomize(s, 'red');
  G.setReady(s, 'blue', true, now);
  G.setReady(s, 'red', true, now);
  return s;
}

function firstLegalMove(s, color) {
  for (const u of s.units.filter((x) => x.color === color && x.pos)) {
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const to = [u.pos[0] + dr, u.pos[1] + dc];
      if (!G.moveError(s, color, u.pos, to)) return [u.pos, to];
    }
  }
  return null;
}

test('a game without a time control has no clock', () => {
  const s = G.createGame('blue');
  assert.equal(s.clock, null);
  assert.equal(G.clockView(s, 0), null);
  assert.equal(G.checkClock(s, 1e12), false);
});

test('the clock starts with play, charges the mover and adds the increment', () => {
  const s = clockedGame(1000);
  assert.equal(s.phase, 'playing');
  assert.equal(s.clock.since, 1000);
  const [from, to] = firstLegalMove(s, 'blue');
  assert.ok(G.move(s, 'blue', from, to, 11000).ok); // blue thought for 10 s
  assert.equal(s.clock.remaining.blue, 60000 - 10000 + 2000);
  assert.equal(s.clock.remaining.red, 60000);
  const view = G.clockView(s, 15000);
  assert.equal(view.running, 'red');
  assert.equal(view.remaining.red, 56000);
  assert.equal(view.remaining.blue, 52000);
});

test('running out of time loses the game', () => {
  const s = clockedGame(0);
  assert.equal(G.checkClock(s, 59999), false);
  assert.equal(G.checkClock(s, 60000), true);
  assert.equal(s.phase, 'over');
  assert.equal(s.winner, 'red');
  assert.equal(s.reason, 'timeout');
  assert.equal(s.clock.remaining.blue, 0);
});

test('a move sent after the flag fell does not count', () => {
  const s = clockedGame(0);
  const [from, to] = firstLegalMove(s, 'blue');
  const res = G.move(s, 'blue', from, to, 70000);
  assert.ok(res.ok);
  assert.equal(s.winner, 'red');
  assert.equal(s.reason, 'timeout');
  assert.equal(s.plies, 0);
});

test('setup timer: starts once, then deploys and readies whoever is late', () => {
  const s = G.createGame('blue', TC);
  assert.equal(G.setupTimeout(s, 1e9), false); // not started yet
  G.startSetupTimer(s, 1000);
  G.startSetupTimer(s, 5000); // a second call does not restart it
  assert.equal(s.setup.deadline, 31000);
  G.setupRandomize(s, 'blue');
  G.setReady(s, 'blue', true, 2000);
  const red = s.units.find((u) => u.color === 'red');
  G.setupPlace(s, 'red', red.id, [7, 0]); // red placed one piece only
  assert.equal(G.setupTimeout(s, 30999), false);
  assert.equal(G.setupTimeout(s, 31000), true);
  assert.equal(s.phase, 'playing');
  assert.deepEqual(red.pos, [7, 0]); // pieces already placed stay where they were
  assert.ok(s.units.every((u) => u.pos && G.SETUP_ROWS[u.color].includes(u.pos[0])));
  assert.equal(s.clock.since, 31000);
  assert.ok(s.events.some((e) => e.kind === 'setupTimeout' && e.colors.join() === 'red'));
});

test('started is set only once play begins', () => {
  const s = G.createGame('blue', TC);
  assert.equal(s.started, false);
  G.resign(s, 'blue');
  assert.equal(s.started, false);
  assert.equal(clockedGame().started, true);
});

// ---------- saved layouts ----------

test('squareFor maps own view to board', () => {
  assert.deepEqual(G.squareFor('blue', 0, 0), [0, 0]);
  assert.deepEqual(G.squareFor('red', 0, 0), [7, 8]);
  assert.deepEqual(G.squareFor('red', 2, 8), [5, 0]);
});

test('layout round trip for both colours', () => {
  const s = G.createGame('blue', TC);
  G.setupRandomize(s, 'blue');
  const cells = G.layoutFromState(s, 'blue');
  assert.equal(cells.length, 21);
  const s2 = G.createGame('blue', TC);
  assert.equal(G.setupApply(s2, 'red', cells).ok, true);
  assert.deepEqual(G.layoutFromState(s2, 'red'), cells);
  assert.ok(s2.units.filter((u) => u.color === 'red').every((u) => G.SETUP_ROWS.red.includes(u.pos[0])));
});

test('validateLayout rejects bad armies', () => {
  const s = G.createGame('blue', TC);
  G.setupRandomize(s, 'blue');
  const good = () => G.layoutFromState(s, 'blue').map((c) => ({ ...c }));
  assert.equal(G.validateLayout(good()), null);
  assert.equal(typeof G.validateLayout(good().slice(1)), 'string');
  const wrongCount = good();
  wrongCount.find((c) => c.type === 'spy').type = 'private'; // 7 privates, 1 spy
  assert.equal(typeof G.validateLayout(wrongCount), 'string');
  const dup = good();
  dup[1].row = dup[0].row;
  dup[1].col = dup[0].col;
  assert.equal(typeof G.validateLayout(dup), 'string');
  const badRow = good();
  badRow[0].row = 3;
  assert.equal(typeof G.validateLayout(badRow), 'string');
  const badCol = good();
  badCol[0].col = 9;
  assert.equal(typeof G.validateLayout(badCol), 'string');
  const badType = good();
  badType[0].type = 'dragon';
  assert.equal(typeof G.validateLayout(badType), 'string');
});

test('layoutFromState is null with pieces unplaced', () => {
  const s = G.createGame('blue', TC);
  assert.equal(G.layoutFromState(s, 'blue'), null);
  G.setupRandomize(s, 'blue');
  G.setupRemove(s, 'blue', s.units.find((u) => u.color === 'blue').id);
  assert.equal(G.layoutFromState(s, 'blue'), null);
});

test('setupApply refused when ready or playing', () => {
  const s = G.createGame('blue', TC);
  G.setupRandomize(s, 'blue');
  const cells = G.layoutFromState(s, 'blue');
  G.setReady(s, 'blue', true);
  assert.equal(G.setupApply(s, 'blue', cells).ok, false);
  G.setupRandomize(s, 'red');
  G.setReady(s, 'red', true);
  assert.equal(s.phase, 'playing');
  assert.equal(G.setupApply(s, 'red', cells).ok, false);
});

test('setup timeout uses the default for free squares only', () => {
  const src = G.createGame('blue', TC);
  G.setupRandomize(src, 'blue');
  const cells = G.layoutFromState(src, 'blue');
  const s = G.createGame('blue', TC);
  G.startSetupTimer(s, 1000);
  const general = cells.find((c) => c.type === 'general5');
  const flag = s.units.find((u) => u.color === 'blue' && u.type === 'flag');
  G.setupPlace(s, 'blue', flag.id, G.squareFor('blue', general.row, general.col));
  G.setupRandomize(s, 'red');
  G.setReady(s, 'red', true, 2000);
  assert.equal(G.setupTimeout(s, 31000, { blue: cells }), true);
  assert.equal(s.phase, 'playing');
  const taken = G.squareFor('blue', general.row, general.col);
  assert.deepEqual(flag.pos, taken);
  assert.notDeepEqual(s.units.find((u) => u.color === 'blue' && u.type === 'general5').pos, taken);
  const blue = s.units.filter((u) => u.color === 'blue');
  assert.ok(blue.every((u) => u.pos && G.SETUP_ROWS.blue.includes(u.pos[0])));
  // Every default cell whose square was free and type still unplaced lands on its default square.
  const onDefault = cells.filter((c) => {
    const [r, col] = G.squareFor('blue', c.row, c.col);
    const u = G.unitAt(s, r, col);
    return u && u.type === c.type;
  });
  assert.ok(onDefault.length >= 19, `only ${onDefault.length} on default`);
  const sq = (c) => G.squareFor('blue', c.row, c.col).join();
  for (const c of cells.filter((c) => c.type !== 'flag' && c.type !== 'general5' && sq(c) !== taken.join())) {
    if (c.type === 'private' || c.type === 'spy') continue; // same-type units are interchangeable
    assert.equal(G.unitAt(s, ...G.squareFor('blue', c.row, c.col)).type, c.type);
  }
});

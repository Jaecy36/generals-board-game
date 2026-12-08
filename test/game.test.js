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

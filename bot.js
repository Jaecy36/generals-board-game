// Computer opponents for solo play: easy, medium and hard. No sockets, no I/O.
// A bot knows only what a human in its seat would know: its own ranks, where the enemy pieces stand
// (by id, never their ranks), which enemy pieces have moved, and the result of every challenge.
// It never reads an enemy rank from the game state; test/bot.test.js checks this.
const G = require('./game');

const LEVELS = ['easy', 'medium', 'hard'];
const LEVEL_NAMES = { easy: 'Easy Bot', medium: 'Medium Bot', hard: 'Hard Bot' };

// What a piece is worth to the bot. The Flag's figures are kept moderate so a guess at it doesn't swamp
// every other reason to move; when it really is at stake (a capture, a run home) the bot adds a bonus.
const VALUE = {
  general5: 20, general4: 16, general3: 13, general2: 11, general1: 9.5, colonel: 8, lt_colonel: 7, major: 6,
  captain: 5, lieutenant1: 4, lieutenant2: 3.5, sergeant: 3, private: 2, spy: 11, flag: 40
};
const FLAG_RISK = 150; // how much the bot fears losing its own Flag
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SMALL = new Set(['private', 'sergeant', 'lieutenant2', 'lieutenant1']);

const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

// Everything the bot's seat may know, built only from its own pieces, enemy positions and challenge results.
function knowledge(game, color) {
  const enemy = G.opponent(color);
  const mine = game.units.filter((u) => u.color === color && u.pos).map((u) => ({ id: u.id, type: u.type, pos: u.pos }));
  const foes = game.units.filter((u) => u.color === enemy && u.pos).map((u) => ({ id: u.id, pos: u.pos }));
  const info = new Map(); // enemy id -> { allowed: types still possible or null, moved }
  const rec = (id) => {
    if (!info.has(id)) info.set(id, { allowed: null, moved: false });
    return info.get(id);
  };
  let lastOwn = null;
  for (const ev of game.events) {
    if (ev.kind === 'move' || ev.kind === 'challenge') {
      if (ev.color === enemy) rec(ev.unitId).moved = true;
      else lastOwn = { from: ev.from, to: ev.to };
    }
    if (ev.kind !== 'challenge') continue;
    // Judged from our own piece's rank and the result alone, as a player would.
    const weAttacked = ev.attacker.color === color;
    const ours = weAttacked ? ev.attacker : ev.defender;
    const theirId = weAttacked ? ev.defender.id : ev.attacker.id;
    const fits = G.PIECE_TYPES.filter((t) => (weAttacked ? G.resolveChallenge(ours.type, t) : G.resolveChallenge(t, ours.type)) === ev.result);
    const r = rec(theirId);
    r.allowed = r.allowed ? r.allowed.filter((t) => fits.includes(t)) : fits;
  }
  // Enemy pieces still unaccounted for: the army less every eliminated piece whose rank is certain.
  const remaining = Object.fromEntries(G.PIECE_TYPES.map((t) => [t, G.PIECES[t].count]));
  const onBoard = new Set(foes.map((f) => f.id));
  for (const [id, r] of info) {
    if (!onBoard.has(id) && r.allowed && r.allowed.length === 1) remaining[r.allowed[0]] = Math.max(0, remaining[r.allowed[0]] - 1);
  }
  return { color, enemy, mine, foes, info, remaining, lastOwn, pendingEnemyFlag: game.pendingFlag === enemy, quiet: game.quietPlies };
}

// Chance of each rank for one enemy piece. Medium uses the plain army count; hard also uses what challenges
// showed and guesses that the Flag sits deep and still.
function belief(k, foe, hard) {
  const r = k.info.get(foe.id);
  const depth = Math.abs(foe.pos[0] - G.BACK_ROW[k.color]); // rows from the enemy's own back row
  const w = {};
  let sum = 0;
  for (const t of G.PIECE_TYPES) {
    let x = hard ? k.remaining[t] : G.PIECES[t].count;
    if (hard && r && r.allowed && !r.allowed.includes(t)) x = 0;
    if (hard && t === 'flag') x *= (r && r.moved ? 0.1 : 1) * (depth === 0 ? 2.5 : depth === 1 ? 1 : 0.3);
    w[t] = x;
    sum += x;
  }
  if (sum === 0) { // nothing fits (shouldn't happen): fall back to the plain count
    for (const t of G.PIECE_TYPES) { w[t] = G.PIECES[t].count; sum += w[t]; }
  }
  for (const t of G.PIECE_TYPES) w[t] /= sum;
  return w;
}

// Expected gain when our `type` attacks a piece with belief `p`.
function attackValue(type, p) {
  let ev = 0;
  for (const t of G.PIECE_TYPES) {
    if (!p[t]) continue;
    const res = G.resolveChallenge(type, t);
    const mineV = type === 'flag' ? FLAG_RISK : VALUE[type];
    ev += p[t] * (res === 'attacker' ? VALUE[t] : res === 'defender' ? -mineV : VALUE[t] - mineV);
  }
  return ev;
}

// Chance that a piece with belief `p` beats our `type` if it attacks.
function beatChance(type, p) {
  let c = 0;
  for (const t of G.PIECE_TYPES) {
    const res = G.resolveChallenge(t, type);
    if (res === 'attacker') c += p[t];
    else if (res === 'both') c += p[t] / 2;
  }
  return c;
}

// The worst an adjacent enemy can do to our `type` standing on `sq` (ignoring the piece `skipId`).
function danger(k, beliefs, type, sq, skipId) {
  let worst = 0;
  const worth = type === 'flag' ? FLAG_RISK : VALUE[type];
  for (const f of k.foes) {
    if (f.id === skipId || dist(f.pos, sq) !== 1) continue;
    worst = Math.max(worst, beatChance(type, beliefs.get(f.id)) * worth);
  }
  return worst;
}

function legalMoves(game, color) {
  const out = [];
  for (const u of game.units) {
    if (u.color !== color || !u.pos) continue;
    for (const [dr, dc] of STEPS) {
      const to = [u.pos[0] + dr, u.pos[1] + dc];
      if (!G.moveError(game, color, u.pos, to)) out.push({ from: [...u.pos], to });
    }
  }
  return out;
}

/** The bot's next move as { from, to }, or null if it has none. */
function chooseMove(game, color, level, rng = Math.random) {
  const moves = legalMoves(game, color);
  if (!moves.length) return null;
  const k = knowledge(game, color);
  const foeAt = (sq) => k.foes.find((f) => same(f.pos, sq));

  if (level === 'easy') { // random, with a taste for attacking
    const attacks = moves.filter((m) => foeAt(m.to));
    const pool = attacks.length && rng() < 0.4 ? attacks : moves;
    return pool[Math.floor(rng() * pool.length)];
  }

  const hard = level === 'hard';
  const beliefs = new Map(k.foes.map((f) => [f.id, belief(k, f, hard)]));
  const myFlag = k.mine.find((u) => u.type === 'flag');
  const homeRow = G.BACK_ROW[k.enemy]; // our own back row
  const goalRow = G.BACK_ROW[color]; // where our Flag wins
  const forward = color === 'blue' ? 1 : -1;
  const near = (sq) => k.foes.reduce((d, f) => Math.min(d, dist(f.pos, sq)), Infinity);
  const noise = hard ? 0.3 : 1.5;
  const urge = k.quiet / 25; // the longer nothing happens, the keener the bot is to make contact (and avoid a draw)

  let best = null;
  let bestScore = -Infinity;
  for (const m of moves) {
    const unit = k.mine.find((u) => same(u.pos, m.from));
    const foe = foeAt(m.to);
    let s = 0;
    if (foe) {
      const p = beliefs.get(foe.id);
      s += attackValue(unit.type, p) + urge * 2;
      if (k.pendingEnemyFlag && foe.pos[0] === homeRow) s += 500; // their Flag wins next turn unless challenged
      else if (foe.pos[0] === homeRow) s += hard ? 6 : 3;
      if (myFlag && dist(foe.pos, myFlag.pos) === 1) s += hard ? 8 : 3;
      if (hard) { // if we win, our piece stands where the next enemy can reach it
        let win = 0;
        for (const t of G.PIECE_TYPES) if (G.resolveChallenge(unit.type, t) === 'attacker') win += p[t];
        s -= win * danger(k, beliefs, unit.type, m.to, foe.id) * 0.6;
      }
    } else {
      s += (danger(k, beliefs, unit.type, m.from) - danger(k, beliefs, unit.type, m.to)) / (1 + urge);
      if (unit.type !== 'flag') { // standing next to an enemy is also a chance to attack it next turn
        let chance = 0;
        for (const f of k.foes) if (dist(f.pos, m.to) === 1) chance = Math.max(chance, attackValue(unit.type, beliefs.get(f.id)));
        s += 0.6 * Math.max(0, chance);
      }
      const ahead = (m.to[0] - m.from[0]) * forward;
      if (unit.type === 'flag') {
        if (m.to[0] === goalRow) s += near(m.to) > 1 ? 1000 : 40; // home safe wins at once; next to an enemy it must survive a turn
        else if (hard && near(m.to) > 3) s += 0.6 * ahead;
        else s -= 0.4; // otherwise the Flag stays put
      } else {
        s += ahead * (SMALL.has(unit.type) ? 0.35 : unit.type === 'spy' ? 0.1 : 0.2);
        if (unit.type !== 'spy') s += (0.1 + urge * 0.5) * (near(m.from) - near(m.to));
      }
      if (k.lastOwn && same(m.from, k.lastOwn.to) && same(m.to, k.lastOwn.from)) s -= 0.5; // don't shuffle back and forth
    }
    s += (rng() * 2 - 1) * noise;
    if (s > bestScore) { bestScore = s; best = m; }
  }
  return best;
}

/** A starting layout (cells in the bot's own view, row 0 its back row) for medium and hard; null means random. */
function chooseLayout(level, rng = Math.random) {
  if (level === 'easy') return null;
  const pick = (n) => Math.floor(rng() * n);
  const cells = [];
  const taken = new Set();
  const free = (row, col) => row >= 0 && row <= 2 && col >= 0 && col < G.COLS && !taken.has(`${row},${col}`);
  const put = (type, row, col) => { cells.push({ type, row, col }); taken.add(`${row},${col}`); };
  const pool = [];
  for (const t of G.PIECE_TYPES) for (let i = 0; i < G.PIECES[t].count; i++) pool.push(t);
  const take = (t) => pool.splice(pool.indexOf(t), 1);

  // The Flag deep, away from the edges (hard sometimes keeps it one row up), with guards beside it.
  const flagRow = level === 'hard' && rng() < 0.25 ? 1 : 0;
  const flagCol = 1 + pick(G.COLS - 2);
  put('flag', flagRow, flagCol); take('flag');
  const guards = level === 'hard' ? ['spy', 'private', 'sergeant'] : ['private', 'private', 'sergeant'];
  const around = [[flagRow, flagCol - 1], [flagRow, flagCol + 1], [flagRow + 1, flagCol]];
  around.forEach(([r, c], i) => { if (free(r, c)) { put(guards[i], r, c); take(guards[i]); } });

  // The three top generals spread along the front row.
  const front = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((c) => free(2, c));
  for (const g of ['general5', 'general4', 'general3']) {
    const c = front.splice(pick(front.length), 1)[0];
    put(g, 2, c); take(g);
  }

  // Everything else at random on the squares left.
  const squares = [];
  for (let r = 0; r <= 2; r++) for (let c = 0; c < G.COLS; c++) if (free(r, c)) squares.push([r, c]);
  for (let i = squares.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [squares[i], squares[j]] = [squares[j], squares[i]];
  }
  for (const t of pool.splice(0)) {
    const [r, c] = squares.pop();
    put(t, r, c);
  }
  return cells;
}

module.exports = { LEVELS, LEVEL_NAMES, chooseMove, chooseLayout, knowledge };

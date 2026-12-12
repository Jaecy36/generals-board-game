// Pure rules engine: no sockets, no I/O. Every function takes a state and returns
// a result, so the whole ruleset can be unit-tested (see test/game.test.js).
const crypto = require('crypto');

const ROWS = 8;
const COLS = 9;
const COLORS = ['blue', 'red'];
const SETUP_ROWS = { blue: [0, 1, 2], red: [5, 6, 7] };
const BACK_ROW = { blue: ROWS - 1, red: 0 }; // the row each colour's Flag must reach
const NO_PROGRESS_LIMIT = 100; // plies (50 moves each) without a challenge -> draw
const REPETITION_LIMIT = 3; // a move may not create the same position a 3rd time

// rank: higher beats lower. Spy and Flag are special-cased in resolveChallenge.
const PIECES = {
  general5: { label: '5★ General', short: '5★ Gen.', rank: 13, count: 1 },
  general4: { label: '4★ General', short: '4★ Gen.', rank: 12, count: 1 },
  general3: { label: '3★ General', short: '3★ Gen.', rank: 11, count: 1 },
  general2: { label: '2★ General', short: '2★ Gen.', rank: 10, count: 1 },
  general1: { label: '1★ General', short: '1★ Gen.', rank: 9, count: 1 },
  colonel: { label: 'Colonel', short: 'Col.', rank: 8, count: 1 },
  lt_colonel: { label: 'Lt. Colonel', short: 'Lt. Col.', rank: 7, count: 1 },
  major: { label: 'Major', short: 'Major', rank: 6, count: 1 },
  captain: { label: 'Captain', short: 'Capt.', rank: 5, count: 1 },
  lieutenant1: { label: '1st Lieutenant', short: '1st Lt.', rank: 4, count: 1 },
  lieutenant2: { label: '2nd Lieutenant', short: '2nd Lt.', rank: 3, count: 1 },
  sergeant: { label: 'Sergeant', short: 'Sgt.', rank: 2, count: 1 },
  private: { label: 'Private', short: 'Private', rank: 1, count: 6 },
  spy: { label: 'Spy', short: 'Spy', rank: 0, count: 2 },
  flag: { label: 'Flag', short: 'Flag', rank: -1, count: 1 }
};
const PIECE_TYPES = Object.keys(PIECES);

const opponent = (color) => (color === 'blue' ? 'red' : 'blue');
const inBounds = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS;
const inSetupZone = (color, r, c) => inBounds(r, c) && SETUP_ROWS[color].includes(r);
const newId = () => crypto.randomBytes(6).toString('hex');
const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * Who wins a challenge. Returns 'attacker', 'defender' or 'both'.
 * - Any piece beats a Flag (so a Flag attacking a Flag wins).
 * - Equal ranks eliminate each other.
 * - Private beats Spy; Spy beats every officer from Sergeant up.
 * - Otherwise the higher rank wins.
 */
function resolveChallenge(attackerType, defenderType) {
  if (defenderType === 'flag') return 'attacker';
  if (attackerType === 'flag') return 'defender';
  if (attackerType === defenderType) return 'both';
  const a = PIECES[attackerType].rank;
  const d = PIECES[defenderType].rank;
  if (attackerType === 'spy') return defenderType === 'private' ? 'defender' : 'attacker';
  if (defenderType === 'spy') return attackerType === 'private' ? 'attacker' : 'defender';
  return a > d ? 'attacker' : 'defender';
}

// The army in a random order (Fisher-Yates with a crypto source): built in rank order, an unshuffled army
// would let anyone who sees the units' order (hidden pieces included) work out the ranks.
function createArmy(color) {
  const units = [];
  for (const type of PIECE_TYPES) {
    for (let i = 0; i < PIECES[type].count; i++) units.push({ id: newId(), type, color, pos: null });
  }
  for (let i = units.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [units[i], units[j]] = [units[j], units[i]];
  }
  return units;
}

/**
 * options.clock: { base, inc } in ms for a chess-style clock (R2.2), or null for untimed play.
 * options.setupMs: deployment time limit in ms (R1.1/R1.2), or null for no limit.
 */
function createGame(firstTurn = 'blue', options = {}) {
  const clock = options.clock
    ? { base: options.clock.base, inc: options.clock.inc, remaining: { blue: options.clock.base, red: options.clock.base }, since: null }
    : null;
  return {
    phase: 'setup', // setup -> playing -> over
    started: false, // true once both armies are deployed and play begins
    clock,
    setup: options.setupMs ? { ms: options.setupMs, deadline: null } : null,
    firstTurn,
    turn: firstTurn,
    units: [...createArmy('blue'), ...createArmy('red')],
    ready: { blue: false, red: false },
    winner: null, // 'blue' | 'red' | 'draw'
    reason: null,
    pendingFlag: null, // colour whose Flag is on the enemy back row, waiting to survive a turn
    plies: 0,
    quietPlies: 0,
    positionCounts: {},
    lastMove: null,
    drawOffer: null,
    events: [] // newest last; turned into per-player text by the server
  };
}

const unitAt = (state, r, c) => state.units.find((u) => u.pos && u.pos[0] === r && u.pos[1] === c);
const alive = (state, color) => state.units.filter((u) => u.color === color && u.pos);

function positionKey(state) {
  const parts = state.units
    .filter((u) => u.pos)
    .map((u) => `${u.color[0]}${u.type}@${u.pos[0]},${u.pos[1]}`)
    .sort();
  return `${state.turn}|${parts.join(';')}`;
}

// ---------- setup phase ----------

function err(message) {
  return { ok: false, error: message };
}

function setupPlace(state, color, pieceId, to) {
  if (state.phase !== 'setup') return err('Setup is over.');
  if (state.ready[color]) return err('Click "Not ready" to change your setup.');
  const piece = state.units.find((u) => u.id === pieceId && u.color === color);
  if (!piece) return err('Unknown piece.');
  const [r, c] = to;
  if (!inSetupZone(color, r, c)) return err('Place pieces on your first three rows.');
  const occupant = unitAt(state, r, c);
  if (occupant && occupant.color !== color) return err('Square taken.');
  if (occupant === piece) return { ok: true };
  if (occupant) occupant.pos = piece.pos ? [...piece.pos] : null; // swap (or send back to tray)
  piece.pos = [r, c];
  return { ok: true };
}

function setupRemove(state, color, pieceId) {
  if (state.phase !== 'setup' || state.ready[color]) return err('Cannot change setup now.');
  const piece = state.units.find((u) => u.id === pieceId && u.color === color);
  if (!piece) return err('Unknown piece.');
  piece.pos = null;
  return { ok: true };
}

function setupClear(state, color) {
  if (state.phase !== 'setup' || state.ready[color]) return err('Cannot change setup now.');
  state.units.filter((u) => u.color === color).forEach((u) => { u.pos = null; });
  return { ok: true };
}

// Randomly places every unplaced piece; with all=true reshuffles the whole army.
function setupRandomize(state, color, all = true, rng = Math.random) {
  if (state.phase !== 'setup' || state.ready[color]) return err('Cannot change setup now.');
  const mine = state.units.filter((u) => u.color === color);
  if (all) mine.forEach((u) => { u.pos = null; });
  const free = [];
  for (const r of SETUP_ROWS[color]) for (let c = 0; c < COLS; c++) if (!unitAt(state, r, c)) free.push([r, c]);
  for (let i = free.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [free[i], free[j]] = [free[j], free[i]];
  }
  mine.filter((u) => !u.pos).forEach((u) => { u.pos = free.pop(); });
  return { ok: true };
}

function setReady(state, color, ready, now = Date.now()) {
  if (state.phase !== 'setup') return err('Setup is over.');
  if (ready && state.units.some((u) => u.color === color && !u.pos)) return err('Place all 21 pieces first.');
  state.ready[color] = ready;
  if (state.ready.blue && state.ready.red) {
    state.phase = 'playing';
    state.started = true;
    if (state.clock) state.clock.since = now;
    state.turn = state.firstTurn;
    state.positionCounts = { [positionKey(state)]: 1 };
    state.events.push({ kind: 'start', first: state.firstTurn });
  }
  return { ok: true };
}

// The setup countdown starts once both seats are filled; calling it again does nothing.
function startSetupTimer(state, now = Date.now()) {
  if (state.setup && state.phase === 'setup' && state.setup.deadline === null) state.setup.deadline = now + state.setup.ms;
}

// ---------- saved layouts ----------
// A layout is 21 cells {type,row,col} in the player's own view: row 0 is their back row, 2 their
// front row; col 0 is the leftmost column as they look at the board.

// Board square for a cell in a colour's own view (red sees the board rotated half a turn).
function squareFor(color, row, col) {
  return color === 'blue' ? [row, col] : [ROWS - 1 - row, COLS - 1 - col];
}

// Error text if the cells are not a legal full army inside the setup zone, else null.
function validateLayout(cells) {
  if (!Array.isArray(cells) || cells.length !== 21) return 'A layout needs exactly 21 pieces.';
  const counts = {};
  const seen = new Set();
  for (const cell of cells) {
    if (!cell || !PIECES[cell.type]) return 'Unknown piece type.';
    if (!Number.isInteger(cell.row) || cell.row < 0 || cell.row > 2) return 'Pieces must be on your first three rows.';
    if (!Number.isInteger(cell.col) || cell.col < 0 || cell.col >= COLS) return 'A piece is off the board.';
    const key = `${cell.row},${cell.col}`;
    if (seen.has(key)) return 'Two pieces share a square.';
    seen.add(key);
    counts[cell.type] = (counts[cell.type] || 0) + 1;
  }
  for (const type of PIECE_TYPES) if (counts[type] !== PIECES[type].count) return 'The army must have the right pieces.';
  return null;
}

// The colour's placement as cells (sorted by piece order, then row, col), or null if any piece is unplaced.
function layoutFromState(state, color) {
  const mine = state.units.filter((u) => u.color === color);
  if (mine.some((u) => !u.pos)) return null;
  const cells = mine.map((u) => {
    const [row, col] = color === 'blue' ? u.pos : [ROWS - 1 - u.pos[0], COLS - 1 - u.pos[1]];
    return { type: u.type, row, col };
  });
  const order = (t) => PIECE_TYPES.indexOf(t);
  return cells.sort((a, b) => order(a.type) - order(b.type) || a.row - b.row || a.col - b.col);
}

// Replaces the colour's whole placement with a validated layout.
function setupApply(state, color, cells) {
  if (state.phase !== 'setup' || state.ready[color]) return err('Cannot change setup now.');
  const problem = validateLayout(cells);
  if (problem) return err(problem);
  const mine = state.units.filter((u) => u.color === color);
  mine.forEach((u) => { u.pos = null; });
  for (const cell of cells) mine.find((u) => u.type === cell.type && !u.pos).pos = squareFor(color, cell.row, cell.col);
  return { ok: true };
}

// When setup time is up, anyone not ready gets their remaining pieces placed (on their default
// layout's free squares first, then at random) and is made ready. Returns true if it changed the game.
function setupTimeout(state, now = Date.now(), defaults = {}) {
  if (!state.setup || state.phase !== 'setup' || state.setup.deadline === null || now < state.setup.deadline) return false;
  const late = COLORS.filter((c) => !state.ready[c]);
  if (!late.length) return false;
  const defaulted = []; // colours whose default layout put at least one piece down
  state.events.push({ kind: 'setupTimeout', colors: late, defaulted });
  for (const c of late) {
    for (const cell of defaults[c] || []) {
      const [r, col] = squareFor(c, cell.row, cell.col);
      if (!inSetupZone(c, r, col) || unitAt(state, r, col)) continue;
      const unit = state.units.find((u) => u.color === c && u.type === cell.type && !u.pos);
      if (unit) {
        unit.pos = [r, col];
        if (!defaulted.includes(c)) defaulted.push(c);
      }
    }
    setupRandomize(state, c, false);
    setReady(state, c, true, now);
  }
  return true;
}

// ---------- playing phase ----------

// Reason a move is illegal, or null if it is legal. Does not change the state.
function moveError(state, color, from, to) {
  if (state.phase !== 'playing') return 'The game is not in progress.';
  if (state.turn !== color) return 'It is not your turn.';
  const unit = from && unitAt(state, from[0], from[1]);
  if (!unit || unit.color !== color) return 'Select one of your own pieces.';
  const [r, c] = to;
  if (!inBounds(r, c)) return 'Off the board.';
  if (Math.abs(from[0] - r) + Math.abs(from[1] - c) !== 1) return 'Pieces move one square forward, back, left or right.';
  const target = unitAt(state, r, c);
  if (target && target.color === color) return 'That square holds your own piece.';
  if (!target && wouldRepeat(state, unit, to)) {
    return 'That move would repeat the same position a third time. Make a different move.';
  }
  return null;
}

function wouldRepeat(state, unit, to) {
  const saved = unit.pos;
  const savedTurn = state.turn;
  unit.pos = [...to];
  state.turn = opponent(state.turn);
  const key = positionKey(state);
  unit.pos = saved;
  state.turn = savedTurn;
  return (state.positionCounts[key] || 0) + 1 >= REPETITION_LIMIT;
}

function hasLegalMove(state, color) {
  for (const u of alive(state, color)) {
    for (const [dr, dc] of NEIGHBOURS) {
      const to = [u.pos[0] + dr, u.pos[1] + dc];
      if (!moveError({ ...state, turn: color }, color, u.pos, to)) return true;
    }
  }
  return false;
}

function finish(state, winner, reason) {
  state.phase = 'over';
  state.winner = winner;
  state.reason = reason;
  state.pendingFlag = null;
  state.drawOffer = null;
  state.events.push({ kind: 'over', winner, reason });
}

function flagExposed(state, flag) {
  return NEIGHBOURS.some(([dr, dc]) => {
    const n = unitAt(state, flag.pos[0] + dr, flag.pos[1] + dc);
    return n && n.color !== flag.color;
  });
}

// Time the player to move has left at `now`.
function timeLeft(state, color, now) {
  const left = state.clock.remaining[color];
  return state.phase === 'playing' && state.turn === color ? left - (now - state.clock.since) : left;
}

// Ends the game if the player to move has run out of time. Returns true if it did.
function checkClock(state, now = Date.now()) {
  if (!state.clock || state.phase !== 'playing') return false;
  if (timeLeft(state, state.turn, now) > 0) return false;
  const loser = state.turn;
  state.clock.remaining[loser] = 0;
  finish(state, opponent(loser), 'timeout');
  return true;
}

// What the players see: time left for each side and whose clock is running.
function clockView(state, now = Date.now()) {
  if (!state.clock) return null;
  return {
    base: state.clock.base,
    inc: state.clock.inc,
    remaining: { blue: Math.max(0, timeLeft(state, 'blue', now)), red: Math.max(0, timeLeft(state, 'red', now)) },
    running: state.phase === 'playing' ? state.turn : null
  };
}

function move(state, color, from, to, now = Date.now()) {
  // A move that arrives after the mover's time ran out does not count: the game is lost on time.
  if (state.turn === color && checkClock(state, now)) return { ok: true, event: null };
  const problem = moveError(state, color, from, to);
  if (problem) return err(problem);

  if (state.clock) {
    state.clock.remaining[color] = timeLeft(state, color, now) + state.clock.inc;
    state.clock.since = now;
  }

  const unit = unitAt(state, from[0], from[1]);
  const target = unitAt(state, to[0], to[1]);
  const event = { kind: 'move', color, from: [...from], to: [...to], unitId: unit.id };

  if (target) {
    const result = resolveChallenge(unit.type, target.type);
    Object.assign(event, {
      kind: 'challenge',
      result,
      attacker: { id: unit.id, type: unit.type, color },
      defender: { id: target.id, type: target.type, color: target.color }
    });
    if (result === 'attacker' || result === 'both') target.pos = null;
    if (result === 'defender' || result === 'both') unit.pos = null;
    if (result === 'attacker') unit.pos = [...to];
    state.quietPlies = 0;
  } else {
    unit.pos = [...to];
    state.quietPlies += 1;
  }

  state.plies += 1;
  state.lastMove = { color, from: [...from], to: [...to], challenge: event.result || null };
  state.drawOffer = null;
  state.events.push(event);

  // 1. Flag captured.
  for (const c of COLORS) {
    if (!state.units.some((u) => u.color === c && u.type === 'flag' && u.pos)) {
      finish(state, opponent(c), 'flag_captured');
      return { ok: true, event };
    }
  }

  // 2. The opponent's Flag survived our turn on our back row (R4.3).
  const enemy = opponent(color);
  if (state.pendingFlag === enemy) {
    finish(state, enemy, 'flag_reached');
    return { ok: true, event };
  }

  // 3. Our Flag reached the enemy back row (R4.2 / R4.3).
  if (unit.type === 'flag' && unit.pos && unit.pos[0] === BACK_ROW[color]) {
    if (!flagExposed(state, unit)) {
      finish(state, color, 'flag_reached');
      return { ok: true, event };
    }
    state.pendingFlag = color;
    state.events.push({ kind: 'flagThreat', color });
  }

  state.turn = enemy;
  const key = positionKey(state);
  state.positionCounts[key] = (state.positionCounts[key] || 0) + 1;

  // 4. No-progress draw (R5.1).
  if (state.quietPlies >= NO_PROGRESS_LIMIT) {
    finish(state, 'draw', 'no_progress');
    return { ok: true, event };
  }

  // 5. Next player has no legal move (R6.1).
  if (!hasLegalMove(state, enemy)) {
    finish(state, color, 'no_moves');
  }
  return { ok: true, event };
}

function resign(state, color) {
  if (state.phase === 'over') return err('The game is already over.');
  finish(state, opponent(color), 'resigned');
  return { ok: true };
}

function offerDraw(state, color) {
  if (state.phase !== 'playing') return err('You can only offer a draw during play.');
  if (state.drawOffer === opponent(color)) {
    finish(state, 'draw', 'agreed');
    return { ok: true };
  }
  state.drawOffer = color;
  state.events.push({ kind: 'drawOffer', color });
  return { ok: true };
}

function declineDraw(state, color) {
  if (state.drawOffer !== opponent(color)) return err('There is no draw offer to decline.');
  state.drawOffer = null;
  state.events.push({ kind: 'drawDeclined', color });
  return { ok: true };
}

module.exports = {
  ROWS,
  COLS,
  COLORS,
  SETUP_ROWS,
  BACK_ROW,
  PIECES,
  PIECE_TYPES,
  NO_PROGRESS_LIMIT,
  opponent,
  resolveChallenge,
  createGame,
  unitAt,
  positionKey,
  setupPlace,
  setupRemove,
  setupClear,
  setupRandomize,
  setReady,
  startSetupTimer,
  setupTimeout,
  squareFor,
  validateLayout,
  layoutFromState,
  setupApply,
  checkClock,
  clockView,
  moveError,
  hasLegalMove,
  move,
  resign,
  offerDraw,
  declineDraw
};

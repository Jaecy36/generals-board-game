const path = require('path');
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const G = require('./game');
const { createStore } = require('./store');

const PORT = process.env.PORT || 3000;
const ROOM_IDLE_MS = 2 * 60 * 60 * 1000; // rooms with nobody online are removed after 2 hours
const LOG_LIMIT = 60;
const CHAT_LIMIT = 50;

const MIN = 60 * 1000;
// Chess-style clocks: base time each plus an increment per move, and a deployment time limit.
const TIME_CONTROLS = {
  blitz: { label: 'Blitz · 5 min + 3 s', clock: { base: 5 * MIN, inc: 3000 }, setupMs: 90 * 1000 },
  standard: { label: 'Standard · 10 min + 5 s', clock: { base: 10 * MIN, inc: 5000 }, setupMs: 120 * 1000 },
  long: { label: 'Long · 20 min + 10 s', clock: { base: 20 * MIN, inc: 10000 }, setupMs: 180 * 1000 },
  none: { label: 'No clock', clock: null, setupMs: null }
};
const DEFAULT_TC = 'standard';

const store = createStore();

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.set('query parser', 'simple'); // avoid the qs parser; the app reads no query strings server-side
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.send('ok'));

app.get('/api/leaderboard', async (req, res) => {
  try {
    res.json({ players: await store.top(100), storage: store.kind });
  } catch (e) {
    console.error('Leaderboard read failed:', e.message);
    res.status(503).json({ error: 'Leaderboard unavailable' });
  }
});

// The "who beats whom" chart is derived from the rules engine, so it can never disagree with it.
app.get('/api/rules', (req, res) => {
  const result = {};
  for (const a of G.PIECE_TYPES) {
    result[a] = { beats: [], losesTo: [], ties: [] };
    for (const d of G.PIECE_TYPES) {
      const r = G.resolveChallenge(a, d);
      result[a][r === 'attacker' ? 'beats' : r === 'defender' ? 'losesTo' : 'ties'].push(d);
    }
  }
  res.json({ order: G.PIECE_TYPES, pieces: G.PIECES, attacking: result });
});

app.get('/api/time-controls', (req, res) => {
  res.json({ default: DEFAULT_TC, options: Object.entries(TIME_CONTROLS).map(([id, t]) => ({ id, label: t.label })) });
});

/** code -> { code, seats: {blue, red}, game, score, rematch, log, chat, lastActive } */
const rooms = new Map();

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newRoomCode() {
  let code;
  do {
    code = Array.from(crypto.randomBytes(5), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
  } while (rooms.has(code));
  return code;
}

function createRoom(tc) {
  const room = {
    code: newRoomCode(),
    tc,
    seats: { blue: null, red: null },
    game: G.createGame(Math.random() < 0.5 ? 'blue' : 'red', TIME_CONTROLS[tc]),
    score: { blue: 0, red: 0, draw: 0 },
    rematch: { blue: false, red: false },
    log: [], // { text: {blue, red} } built from game events
    chat: [],
    eventsSeen: 0,
    timer: null, // fires when a clock or the setup timer runs out
    lastActive: Date.now()
  };
  rooms.set(room.code, room);
  return room;
}

const COLS = 'ABCDEFGHI';
const square = ([r, c]) => `${COLS[c]}${r + 1}`;
const label = (type) => G.PIECES[type].label;
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const REASONS = {
  flag_captured: 'the opposing Flag was eliminated',
  flag_reached: 'their Flag reached the far side',
  resigned: 'the opponent resigned',
  no_moves: 'the opponent had no legal move',
  no_progress: '50 moves each without a challenge',
  agreed: 'agreed by both players',
  timeout: 'the opponent ran out of time'
};

// Turns one game event into the text each player is allowed to see.
function describe(event, room) {
  const name = (color) => room.seats[color]?.name || cap(color);
  const both = (t) => ({ blue: t, red: t });
  switch (event.kind) {
    case 'start':
      return both(`Game on. ${name(event.first)} moves first.`);
    case 'move': {
      const t = `${square(event.from)} → ${square(event.to)}`;
      const unit = room.game.units.find((u) => u.id === event.unitId);
      const own = `You moved your ${unit ? label(unit.type) : 'piece'} ${t}.`;
      const other = `${name(event.color)} moved ${t}.`;
      return { [event.color]: own, [G.opponent(event.color)]: other };
    }
    case 'challenge': {
      const a = event.attacker;
      const d = event.defender;
      const at = square(event.to);
      const atkText = {
        attacker: `Your ${label(a.type)} attacked ${at} and won.`,
        defender: `Your ${label(a.type)} attacked ${at} and was eliminated.`,
        both: `Your ${label(a.type)} attacked ${at}: both pieces eliminated (same rank).`
      }[event.result];
      const defText = {
        attacker: `${name(a.color)} attacked ${at}: your ${label(d.type)} was eliminated.`,
        defender: `${name(a.color)} attacked ${at}: your ${label(d.type)} held and won.`,
        both: `${name(a.color)} attacked ${at}: your ${label(d.type)} and the attacker were both eliminated (same rank).`
      }[event.result];
      return { [a.color]: atkText, [d.color]: defText };
    }
    case 'flagThreat':
      return {
        [event.color]: 'Your Flag reached the far side next to an enemy. Survive one more turn to win!',
        [G.opponent(event.color)]: '⚠ An enemy piece reached your back row. If it is the Flag, it wins after your turn unless you challenge it.'
      };
    case 'setupTimeout': {
      const who = event.colors.map(name).join(' and ');
      const text = both(`Setup time is up: ${who}'s remaining pieces were placed at random.`);
      for (const c of event.colors) text[c] = 'Setup time is up: your remaining pieces were placed at random.';
      return text;
    }
    case 'drawOffer':
      return both(`${name(event.color)} offered a draw.`);
    case 'drawDeclined':
      return both(`${name(event.color)} declined the draw.`);
    case 'over':
      if (event.winner === 'draw') return both(`Draw: ${REASONS[event.reason]}.`);
      return both(`${name(event.winner)} wins: ${REASONS[event.reason]}.`);
    default:
      return null;
  }
}

function syncLog(room) {
  const events = room.game.events;
  for (; room.eventsSeen < events.length; room.eventsSeen++) {
    const ev = events[room.eventsSeen];
    const text = describe(ev, room);
    if (text) room.log.push(text);
    if (ev.kind === 'over') {
      room.score[ev.winner] += 1;
      recordResult(room, ev.winner);
    }
  }
  if (room.log.length > LOG_LIMIT) room.log.splice(0, room.log.length - LOG_LIMIT);
}

// Adds a finished game to the all-time leaderboard. Games that never got past setup don't count.
function recordResult(room, winner) {
  if (!room.game.started) return;
  const result = { blue: room.seats.blue?.name, red: room.seats.red?.name, winner };
  store.record(result)
    .then((counted) => { if (counted) io.emit('leaderboardChanged'); })
    .catch((e) => console.error('Could not save the result to the leaderboard:', e.message));
}

// Wakes the room up when the player to move, or setup, runs out of time.
function schedule(room) {
  clearTimeout(room.timer);
  room.timer = null;
  const g = room.game;
  let at = null;
  if (g.phase === 'playing' && g.clock) at = g.clock.since + g.clock.remaining[g.turn];
  else if (g.phase === 'setup' && g.setup && g.setup.deadline !== null) at = g.setup.deadline;
  if (at === null) return;
  room.timer = setTimeout(() => {
    const now = Date.now();
    if (G.checkClock(room.game, now) || G.setupTimeout(room.game, now)) broadcast(room);
    else schedule(room);
  }, Math.max(0, at - Date.now()) + 25);
}

// The state one player is allowed to see. Enemy ranks are never included while the game is on.
function viewFor(room, color, now = Date.now()) {
  const g = room.game;
  const over = g.phase === 'over';
  const units = [];
  for (const u of g.units) {
    if (u.color === color || over) units.push({ id: u.id, color: u.color, type: u.type, pos: u.pos });
    else if (g.phase === 'playing' && u.pos) units.push({ id: u.id, color: u.color, pos: u.pos });
  }
  const enemy = G.opponent(color);
  const seat = (c) => room.seats[c] && { name: room.seats[c].name, online: room.seats[c].online };
  return {
    code: room.code,
    you: color,
    seats: { blue: seat('blue'), red: seat('red') },
    phase: g.phase,
    turn: g.turn,
    firstTurn: g.firstTurn,
    winner: g.winner,
    reason: g.reason,
    ready: g.ready,
    units,
    lost: g.units.filter((u) => u.color === color && !u.pos && g.phase !== 'setup').map((u) => u.type),
    enemyLost: g.phase === 'setup' ? 0 : g.units.filter((u) => u.color === enemy && !u.pos).length,
    myFlagPending: g.pendingFlag === color,
    lastMove: g.lastMove,
    quietPlies: g.quietPlies,
    timeControl: TIME_CONTROLS[room.tc].label,
    clock: G.clockView(g, now),
    setupLeft: g.phase === 'setup' && g.setup && g.setup.deadline !== null ? Math.max(0, g.setup.deadline - now) : null,
    drawOffer: g.drawOffer,
    rematch: room.rematch,
    score: room.score,
    log: room.log.map((entry) => entry[color]).filter(Boolean).slice(-40),
    chat: room.chat
  };
}

function broadcast(room) {
  syncLog(room);
  schedule(room);
  room.lastActive = Date.now();
  for (const color of G.COLORS) {
    const seat = room.seats[color];
    if (seat && seat.socketId) io.to(seat.socketId).emit('state', viewFor(room, color));
  }
}

const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 20);
const isSquare = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isInteger);

io.on('connection', (socket) => {
  let room = null;
  let color = null;

  function fail(message) {
    socket.emit('problem', message);
  }

  function attach(r, c, token, name) {
    room = r;
    color = c;
    const seat = room.seats[c] || (room.seats[c] = { token, name: name || cap(c) });
    seat.socketId = socket.id;
    seat.online = true;
    if (room.seats.blue && room.seats.red) G.startSetupTimer(room.game); // both commanders present
    socket.emit('joined', { code: room.code, color: c, token: seat.token });
    broadcast(room);
  }

  socket.on('create', ({ name, timeControl } = {}) => {
    name = cleanName(name);
    if (!name) return fail('Enter your callsign first: it is your name on the leaderboard.');
    const tc = Object.hasOwn(TIME_CONTROLS, timeControl) ? timeControl : DEFAULT_TC;
    attach(createRoom(tc), 'blue', crypto.randomUUID(), name);
  });

  socket.on('join', ({ code, token, name } = {}) => {
    const r = rooms.get(String(code || '').trim().toUpperCase());
    if (!r) return fail('No game with that code. Check it or create a new game.');
    name = cleanName(name);
    const free = G.COLORS.find((c) => !r.seats[c]);
    // Rejoining after a refresh or dropped connection.
    const mineSeat = token && G.COLORS.find((c) => r.seats[c] && r.seats[c].token === token);
    if (mineSeat) {
      const seat = r.seats[mineSeat];
      const elsewhere = seat.socketId && seat.socketId !== socket.id;
      // Same browser, second tab (e.g. testing alone): take the empty seat instead of stealing this one.
      if (elsewhere && free) {
        if (!name) return fail('Enter your callsign first: it is your name on the leaderboard.');
        return attach(r, free, crypto.randomUUID(), name);
      }
      if (elsewhere) {
        io.to(seat.socketId).emit('problem', 'This game was opened in another tab.');
        io.sockets.sockets.get(seat.socketId)?.disconnect(true);
      }
      return attach(r, mineSeat, token, name);
    }
    if (!free) return fail('That game already has two players.');
    if (!name) return fail('Enter your callsign first: it is your name on the leaderboard.');
    attach(r, free, crypto.randomUUID(), name);
  });

  // Every game action goes through here: the engine validates it, then both players get a fresh view.
  function act(fn) {
    return (payload = {}) => {
      if (!room || !color) return fail('Join a game first.');
      const res = fn(payload);
      if (res && res.ok === false) return fail(res.error);
      broadcast(room);
    };
  }

  socket.on('place', act(({ pieceId, to }) => (isSquare(to) ? G.setupPlace(room.game, color, String(pieceId), to) : { ok: false, error: 'Bad square.' })));
  socket.on('unplace', act(({ pieceId }) => G.setupRemove(room.game, color, String(pieceId))));
  socket.on('randomize', act(() => G.setupRandomize(room.game, color, true)));
  socket.on('clear', act(() => G.setupClear(room.game, color)));
  socket.on('ready', act(({ ready }) => G.setReady(room.game, color, Boolean(ready))));
  socket.on('move', act(({ from, to }) => (isSquare(from) && isSquare(to) ? G.move(room.game, color, from, to) : { ok: false, error: 'Bad move.' })));
  socket.on('resign', act(() => G.resign(room.game, color)));
  socket.on('offerDraw', act(() => G.offerDraw(room.game, color)));
  socket.on('declineDraw', act(() => G.declineDraw(room.game, color)));

  socket.on('rematch', act(() => {
    if (room.game.phase !== 'over') return { ok: false, error: 'Finish this game first.' };
    room.rematch[color] = true;
    if (room.rematch.blue && room.rematch.red) {
      room.game = G.createGame(G.opponent(room.game.firstTurn), TIME_CONTROLS[room.tc]); // alternate who moves first
      G.startSetupTimer(room.game);
      room.rematch = { blue: false, red: false };
      room.log = [];
      room.eventsSeen = 0;
    }
    return { ok: true };
  }));

  socket.on('chat', act(({ text }) => {
    const t = String(text || '').trim().slice(0, 200);
    if (!t) return { ok: true };
    room.chat.push({ color, name: room.seats[color].name, text: t, at: Date.now() });
    if (room.chat.length > CHAT_LIMIT) room.chat.shift();
    return { ok: true };
  }));

  socket.on('disconnect', () => {
    if (!room || !color) return;
    const seat = room.seats[color];
    if (seat && seat.socketId === socket.id) {
      seat.online = false;
      seat.socketId = null;
      broadcast(room);
    }
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyoneOnline = G.COLORS.some((c) => room.seats[c]?.online);
    if (!anyoneOnline && now - room.lastActive > ROOM_IDLE_MS) {
      clearTimeout(room.timer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000).unref();

store.init()
  .catch((e) => console.error(`Leaderboard storage (${store.kind}) failed to start:`, e.message))
  .finally(() => {
    server.listen(PORT, () => {
      console.log(`Generals Online listening on http://localhost:${PORT} (leaderboard: ${store.kind})`);
    });
  });

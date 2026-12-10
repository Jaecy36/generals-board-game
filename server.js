const path = require('path');
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const G = require('./game');
const { createStore } = require('./store');
const { RateLimiter } = require('./auth');
const { accountRoutes, userFromCookie } = require('./accounts');

const ROOM_IDLE_MS = 2 * 60 * 60 * 1000; // rooms with nobody online are removed after 2 hours
const LOG_LIMIT = 60;
const CHAT_LIMIT = 50;

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const GUEST_IDLE_MS = 30 * DAY; // a guest with no games for this long is released
const SESSION_CHECK_MS = MIN; // connected sockets re-check their session this often

// Chess-style clocks: base time each plus an increment per move, and a deployment time limit.
const TIME_CONTROLS = {
  blitz: { label: 'Blitz · 5 min + 3 s', clock: { base: 5 * MIN, inc: 3000 }, setupMs: 90 * 1000 },
  standard: { label: 'Standard · 10 min + 5 s', clock: { base: 10 * MIN, inc: 5000 }, setupMs: 120 * 1000 },
  long: { label: 'Long · 20 min + 10 s', clock: { base: 20 * MIN, inc: 10000 }, setupMs: 180 * 1000 },
  none: { label: 'No clock', clock: null, setupMs: null }
};
const DEFAULT_TC = 'standard';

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

const isSquare = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isInteger);

const SIGN_IN_FIRST = 'Sign in or play as a guest first.';
const SIGNED_OUT = "You've been signed out.";

// The rate limits from the design: failed logins per IP and per username, new users per IP.
function defaultLimits() {
  return {
    loginLimiter: new RateLimiter({ limit: 10, windowMs: 15 * MIN }),
    signupLimiter: new RateLimiter({ limit: 10, windowMs: HOUR })
  };
}

// Builds the whole game server around a store (already initialised by the caller, who also closes it).
// Nothing listens until listen() is called.
function createServer({ store, env = {}, limits, timeControls = TIME_CONTROLS } = {}) {
  void env; // reserved for per-deployment settings
  const tcs = timeControls; // tests may inject short setup times
  limits = limits || defaultLimits();

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);

  app.set('trust proxy', 1); // Render's HTTPS proxy: req.secure and req.ip come from X-Forwarded-*
  app.set('query parser', 'simple'); // avoid the qs parser; the app reads no query strings server-side
  app.use('/api/auth', accountRoutes(store, limits));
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
    res.json({ default: DEFAULT_TC, options: Object.entries(tcs).map(([id, t]) => ({ id, label: t.label })) });
  });

  /** code -> { code, seats: {blue, red}, game, score, rematch, log, chat, lastActive }
   *  seat = { userId, username, guest, socketId, online } */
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
      game: G.createGame(Math.random() < 0.5 ? 'blue' : 'red', tcs[tc]),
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

  // Turns one game event into the text each player is allowed to see.
  function describe(event, room) {
    const name = (color) => room.seats[color]?.username || cap(color);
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
        const used = event.defaulted || [];
        const how = (c) => (used.includes(c) ? 'from the default layout first, then at random' : 'at random');
        const text = {};
        for (const c of G.COLORS) {
          if (event.colors.includes(c)) { text[c] = `Setup time is up: your remaining pieces were placed ${how(c)}.`; continue; }
          const who = event.colors.map((x) => `${name(x)}'s remaining pieces were placed ${how(x)}`).join(' and ');
          text[c] = `Setup time is up: ${who}.`;
        }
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

  // Adds a finished game to the all-time leaderboard, per user id. Games that never got past setup don't
  // count; a result the store refuses (e.g. a released guest) is skipped quietly.
  function recordResult(room, winner) {
    if (!room.game.started) return;
    const result = { blue: room.seats.blue?.userId, red: room.seats.red?.userId, winner };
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
      onTimer(room).catch((e) => console.error('Room timer failed:', e.message));
    }, Math.max(0, at - Date.now()) + 25);
  }

  async function onTimer(room) {
    const game = room.game;
    if (G.checkClock(game, Date.now())) return broadcast(room);
    if (game.phase === 'setup' && game.setup && game.setup.deadline !== null && Date.now() >= game.setup.deadline) {
      // Late players' default layouts go down first; the rest is placed at random.
      const defaults = {};
      for (const c of G.COLORS) {
        const seat = room.seats[c];
        if (!seat || game.ready[c]) continue;
        try {
          const cells = await store.getDefaultLayout(seat.userId);
          if (cells) defaults[c] = cells;
        } catch (e) {
          console.error('Could not read a default layout:', e.message);
        }
      }
      if (room.game !== game) return; // a rematch replaced the game while we waited
      if (G.setupTimeout(game, Date.now(), defaults)) return broadcast(room);
    }
    schedule(room);
  }

  // Puts the player's default layout on the board, if they have one and have not placed anything yet.
  async function applyDefault(room, color) {
    const game = room.game;
    const seat = room.seats[color];
    const open = () => room.game === game && room.seats[color] === seat && game.phase === 'setup'
      && !game.ready[color] && !game.units.some((u) => u.color === color && u.pos);
    if (!seat || !open()) return;
    let cells;
    try {
      cells = await store.getDefaultLayout(seat.userId);
    } catch (e) {
      console.error('Could not read a default layout:', e.message);
      return;
    }
    if (!cells || !open()) return; // the player (or a rematch) moved on while we read the store
    if (G.setupApply(game, color, cells).ok) broadcast(room);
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
    const seat = (c) => room.seats[c] && { name: room.seats[c].username, guest: room.seats[c].guest, online: room.seats[c].online };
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
      timeControl: tcs[room.tc].label,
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

  // Who is on each socket: read from the session cookie once, on connect.
  io.use(async (socket, next) => {
    try {
      const found = await userFromCookie(store, socket.request.headers.cookie);
      if (found) {
        socket.data.user = found.user;
        socket.data.tokenHash = found.tokenHash;
      }
    } catch (e) {
      console.error('Could not read the session for a socket:', e.message);
    }
    next(); // signed-out sockets may still connect (leaderboard updates); they just can't play
  });

  function signOutSocket(socket) {
    socket.emit('signedOut', SIGNED_OUT);
    socket.disconnect(true);
  }

  // Sessions end elsewhere (sign-out on another device, password reset, guest released): re-check before
  // acting. Returns true if this socket's user is still signed in; otherwise tells the socket and returns false.
  async function stillSignedIn(socket) {
    const { user, tokenHash } = socket.data;
    if (!user || !tokenHash) {
      socket.emit('problem', SIGN_IN_FIRST);
      return false;
    }
    let session;
    try {
      session = await store.getSession(tokenHash);
    } catch (e) {
      console.error('Session check failed:', e.message);
      socket.emit('problem', 'The server could not check your sign-in. Try again.');
      return false;
    }
    if (!session || session.userId !== user.id) {
      signOutSocket(socket);
      return false;
    }
    return socket.connected;
  }

  io.on('connection', (socket) => {
    let room = null;
    let color = null;

    function fail(message) {
      socket.emit('problem', message);
    }

    // Every socket handler goes through here: the payload is normalised (clients can send anything,
    // including null or a number) and errors are caught, so one bad message can never crash the server.
    function handle(fn) {
      return async (payload) => {
        try {
          await fn(payload && typeof payload === 'object' ? payload : {});
        } catch (e) {
          console.error('Socket handler failed:', e.message);
          fail('Something went wrong. Try again.');
        }
      };
    }

    // Leaves the seat this socket held in another room, so two rooms never send it state.
    function leaveCurrent(nextRoom, nextColor) {
      if (!room || (room === nextRoom && color === nextColor)) return;
      const seat = room.seats[color];
      if (seat && seat.socketId === socket.id) {
        seat.socketId = null;
        seat.online = false;
        broadcast(room);
      }
    }

    function attach(r, c) {
      leaveCurrent(r, c);
      const user = socket.data.user;
      room = r;
      color = c;
      const fresh = !room.seats[c];
      const seat = room.seats[c] || (room.seats[c] = { userId: user.id });
      seat.username = user.username;
      seat.guest = user.guest;
      seat.socketId = socket.id;
      seat.online = true;
      if (room.seats.blue && room.seats.red) G.startSetupTimer(room.game); // both commanders present
      socket.emit('joined', { code: room.code, color: c });
      broadcast(room);
      if (fresh) applyDefault(room, c).catch((e) => console.error('Default layout failed:', e.message));
    }

    socket.on('create', handle(async ({ timeControl }) => {
      if (!(await stillSignedIn(socket))) return;
      const tc = Object.hasOwn(tcs, timeControl) ? timeControl : DEFAULT_TC;
      attach(createRoom(tc), 'blue');
    }));

    socket.on('join', handle(async ({ code, rejoinOnly }) => {
      if (!(await stillSignedIn(socket))) return;
      const r = rooms.get(String(code || '').trim().toUpperCase());
      if (!r) return fail('No game with that code. Check it or create a new game.');
      const userId = socket.data.user.id;
      // A seat you already hold is yours again (refresh, dropped connection, another tab or device).
      const mine = G.COLORS.find((c) => r.seats[c] && r.seats[c].userId === userId);
      if (mine) {
        const seat = r.seats[mine];
        if (seat.socketId && seat.socketId !== socket.id) {
          io.to(seat.socketId).emit('problem', 'This game was opened in another tab.');
          io.sockets.sockets.get(seat.socketId)?.disconnect(true);
        }
        return attach(r, mine);
      }
      if (rejoinOnly) return socket.emit('invited', { code: r.code });
      const free = G.COLORS.find((c) => !r.seats[c]);
      if (!free) return fail('That game already has two players.');
      attach(r, free);
    }));

    // Every game action goes through here: the session is re-checked, the engine validates the action,
    // then both players get a fresh view.
    function act(fn) {
      return handle(async (payload) => {
        if (!(await stillSignedIn(socket))) return;
        if (!room || !color) return fail('Join a game first.');
        const res = fn(payload);
        if (res && res.ok === false) return fail(res.error);
        broadcast(room);
      });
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
        room.game = G.createGame(G.opponent(room.game.firstTurn), tcs[room.tc]); // alternate who moves first
        G.startSetupTimer(room.game);
        room.rematch = { blue: false, red: false };
        room.log = [];
        room.eventsSeen = 0;
        for (const c of G.COLORS) applyDefault(room, c).catch((e) => console.error('Default layout failed:', e.message));
      }
      return { ok: true };
    }));

    socket.on('chat', act(({ text }) => {
      const t = String(text || '').trim().slice(0, 200);
      if (!t) return { ok: true };
      room.chat.push({ color, name: room.seats[color].username, text: t, at: Date.now() });
      if (room.chat.length > CHAT_LIMIT) room.chat.shift();
      return { ok: true };
    }));

    // ---- saved layouts: the session is re-checked, the store validates, the reply is the full list ----
    async function sendLayouts() {
      socket.emit('layouts', await store.listLayouts(socket.data.user.id));
    }

    function layoutAct(fn) {
      return handle(async (payload) => {
        if (!(await stillSignedIn(socket))) return;
        const res = await fn(payload, socket.data.user.id);
        if (res && res.ok === false) return fail(res.error);
        await sendLayouts();
      });
    }

    const layoutId = (v) => (v === null || v === undefined ? null : String(v));

    // The layout is read from the server's own board, never from anything the client sends.
    socket.on('layouts:save', layoutAct(async ({ name, replaceId }, userId) => {
      if (!room || !color) return { ok: false, error: 'Join a game first.' };
      if (room.game.phase !== 'setup') return { ok: false, error: 'You can only save a layout during setup.' };
      const cells = G.layoutFromState(room.game, color);
      if (!cells) return { ok: false, error: 'Place all 21 pieces before saving a layout.' };
      return store.saveLayout(userId, { name: String(name ?? ''), cells, replaceId: layoutId(replaceId) ?? undefined });
    }));

    socket.on('layouts:load', layoutAct(async ({ id }, userId) => {
      if (!room || !color) return { ok: false, error: 'Join a game first.' };
      const layout = (await store.listLayouts(userId)).find((l) => l.id === layoutId(id));
      if (!layout) return { ok: false, error: 'Layout not found.' };
      const res = G.setupApply(room.game, color, layout.cells); // refuses unless in setup and not ready
      if (res.ok) broadcast(room);
      return res;
    }));

    socket.on('layouts:rename', layoutAct(({ id, name }, userId) => store.renameLayout(userId, layoutId(id), String(name ?? ''))));
    socket.on('layouts:delete', layoutAct(({ id }, userId) => store.deleteLayout(userId, layoutId(id))));
    socket.on('layouts:default', layoutAct(({ id }, userId) => store.setDefaultLayout(userId, layoutId(id))));

    if (socket.data.user) {
      sendLayouts().catch((e) => console.error('Could not read layouts:', e.message));
    }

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

  // Once a minute, connected sockets whose session has ended are signed out.
  const sessionTimer = setInterval(async () => {
    for (const socket of io.sockets.sockets.values()) {
      const { tokenHash, user } = socket.data;
      if (!tokenHash) continue;
      try {
        const session = await store.getSession(tokenHash);
        if (!session || session.userId !== user.id) signOutSocket(socket);
      } catch (e) {
        console.error('Session check failed:', e.message);
        return;
      }
    }
  }, SESSION_CHECK_MS);
  sessionTimer.unref();

  const idleTimer = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      const anyoneOnline = G.COLORS.some((c) => room.seats[c]?.online);
      if (!anyoneOnline && now - room.lastActive > ROOM_IDLE_MS) {
        clearTimeout(room.timer);
        rooms.delete(code);
      }
    }
  }, 10 * MIN);
  idleTimer.unref();

  // Ids of users holding a seat in any room in memory: the guest release job leaves these alone.
  function seatedUserIds() {
    const ids = new Set();
    for (const room of rooms.values()) for (const c of G.COLORS) if (room.seats[c]) ids.add(room.seats[c].userId);
    return ids;
  }

  function listen(port = 0) {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, () => {
        server.off('error', reject);
        resolve(server.address().port);
      });
    });
  }

  function close() {
    clearInterval(sessionTimer);
    clearInterval(idleTimer);
    for (const room of rooms.values()) clearTimeout(room.timer);
    return new Promise((resolve) => {
      io.close(() => resolve()); // disconnects every socket and closes the HTTP server
      server.closeAllConnections?.();
    });
  }

  return { app, server, io, rooms, seatedUserIds, listen, close };
}

// Releases idle guests (not those seated in a live game) and purges expired sessions.
async function housekeeping(store, srv, now = Date.now()) {
  try {
    await store.releaseGuests(new Date(now - GUEST_IDLE_MS), srv.seatedUserIds());
    await store.purgeSessions(new Date(now));
  } catch (e) {
    console.error('Housekeeping failed:', e.message);
  }
}

async function main(env = process.env) {
  if (env.RENDER && !env.DATABASE_URL) {
    console.error('DATABASE_URL is not set. On Render, accounts must live in the Postgres database: set DATABASE_URL and redeploy.');
    process.exit(1);
  }
  const store = createStore(env);
  try {
    await store.init();
  } catch (e) {
    console.error(`Storage (${store.kind}) failed to start:`, e.message);
    process.exit(1);
  }
  const srv = createServer({ store, env });
  await housekeeping(store, srv);
  setInterval(() => housekeeping(store, srv), HOUR).unref();

  const shutdown = () => {
    srv.close().then(() => store.close()).finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  const port = await srv.listen(env.PORT || 3000);
  console.log(`Generals Online listening on http://localhost:${port} (storage: ${store.kind})`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('Server failed to start:', e.message);
    process.exit(1);
  });
}

module.exports = { createServer, TIME_CONTROLS, DEFAULT_TC };

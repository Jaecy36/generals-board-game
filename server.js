const path = require('path');
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const G = require('./game');
const Bot = require('./bot');
const { createStore } = require('./store');
const { RateLimiter } = require('./auth');
const { accountRoutes, userFromCookie } = require('./accounts');

const ROOM_IDLE_MS = 2 * 60 * 60 * 1000; // rooms with nobody online are removed after 2 hours
const LOG_LIMIT = 60;
const CHAT_LIMIT = 50;
const BATTLE_LIMIT = 60;
const MEMBER_LIMIT = 30; // people (players and spectators) in one room
const INVITE_MS = 60 * 1000; // an invitation to take a seat lasts this long
const LEAVE_REFUSAL = 'Finish or resign the game before leaving the table.';
const NO_SPECTATORS = 'Quick matches have no spectators.';
const NO_SPECTATORS_BOT = 'Games against a bot have no spectators.';
const BOT_DELAY_MS = 700; // about how long a bot "thinks" before it moves
const SPECTATOR_REFUSAL = "Spectators can't do that.";
const NO_OPPONENT = 'Wait for an opponent to sit down first.';
const IN_A_GAME = 'Finish your current game first.';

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
function createServer({ store, env = {}, limits, timeControls = TIME_CONTROLS, inviteMs = INVITE_MS, botDelayMs = BOT_DELAY_MS } = {}) {
  void env; // reserved for per-deployment settings
  const tcs = timeControls; // tests may inject short setup times
  limits = limits || defaultLimits();

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);

  app.set('trust proxy', 1); // Render's HTTPS proxy: req.secure and req.ip come from X-Forwarded-*
  app.set('query parser', 'simple'); // avoid the qs parser; the app reads no query strings server-side
  app.use('/api/auth', accountRoutes(store, limits, { onRename: (user) => renameLive(user) }));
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

  /** code -> { code, kind, tc, members, seats: {blue, red}, openSeat, game, score, rematch, log, battles, invite,
   *  chat, lastActive }
   *  members: Map userId -> member = { userId, username, guest, socketId, online }; a seat is a member (or null) */
  const rooms = new Map();

  // userId -> { userId, tc, since, socketId }: people waiting for a quick match (one entry per user).
  const queue = new Map();

  const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  function newRoomCode() {
    let code;
    do {
      code = Array.from(crypto.randomBytes(5), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
    } while (rooms.has(code));
    return code;
  }

  // The role a user holds in a room: a colour, 'spectator', or null if they are not a member.
  function roleOf(room, userId) {
    const m = room.members.get(userId);
    if (!m) return null;
    return G.COLORS.find((c) => room.seats[c] === m) || 'spectator';
  }

  function createRoom(tc, kind = 'private') {
    const room = {
      code: newRoomCode(),
      kind, // 'private' (made with Create room), 'quick' (made by the queue) or 'bot' (solo against a bot)
      tc,
      members: new Map(),
      seats: { blue: null, red: null },
      openSeat: kind === 'private', // the first person to enter the code takes the free seat
      invite: null, // { toUserId, toName, fromColor, expiresAt } while an invitation is open
      inviteTimer: null,
      battles: [], // who-eats-whom feed, with the ranks (the server alone sees them)
      game: G.createGame(Math.random() < 0.5 ? 'blue' : 'red', tcs[tc]),
      score: { blue: 0, red: 0, draw: 0 },
      rematch: { blue: false, red: false },
      log: [], // { text: {blue, red} } built from game events
      chat: [],
      eventsSeen: 0,
      timer: null, // fires when a clock or the setup timer runs out
      botTimer: null, // fires when the bot (solo games) is due to act
      lastActive: Date.now()
    };
    rooms.set(room.code, room);
    return room;
  }

  // Turns one game event into the text each player is allowed to see.
  function describe(event, room) {
    const name = (color) => room.seats[color]?.username || cap(color);
    const both = (t) => ({ blue: t, red: t, spectator: t });
    switch (event.kind) {
      case 'start':
        return both(`Game on. ${name(event.first)} moves first.`);
      case 'move': {
        const t = `${square(event.from)} → ${square(event.to)}`;
        const unit = room.game.units.find((u) => u.id === event.unitId);
        const own = `You moved your ${unit ? label(unit.type) : 'piece'} ${t}.`;
        const other = `${name(event.color)} moved ${t}.`;
        return { [event.color]: own, [G.opponent(event.color)]: other, spectator: other };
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
        const watchText = {
          attacker: `${name(a.color)} attacked ${at}: the attacker won.`,
          defender: `${name(a.color)} attacked ${at}: the defender held.`,
          both: `${name(a.color)} attacked ${at}: both pieces fell.`
        }[event.result];
        return { [a.color]: atkText, [d.color]: defText, spectator: watchText };
      }
      case 'flagThreat':
        return {
          [event.color]: 'Your Flag reached the far side next to an enemy. Survive one more turn to win!',
          [G.opponent(event.color)]: '⚠ An enemy piece reached your back row. If it is the Flag, it wins after your turn unless you challenge it.',
          spectator: `A piece of ${name(event.color)}'s reached the far side.`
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
        text.spectator = 'Setup time is up: the remaining pieces were placed automatically.';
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
      if (ev.kind === 'challenge') {
        const last = room.battles[room.battles.length - 1];
        room.battles.push({
          n: last ? last.n + 1 : 1,
          at: square(ev.to),
          attacker: { color: ev.attacker.color, type: ev.attacker.type },
          defender: { color: ev.defender.color, type: ev.defender.type },
          result: ev.result
        });
      }
      if (ev.kind === 'over') {
        room.score[ev.winner] += 1;
        recordResult(room, ev.winner);
      }
    }
    if (room.log.length > LOG_LIMIT) room.log.splice(0, room.log.length - LOG_LIMIT);
    if (room.battles.length > BATTLE_LIMIT) room.battles.splice(0, room.battles.length - BATTLE_LIMIT);
  }

  // Adds a finished game to the all-time leaderboard, per user id. Games that never got past setup don't
  // count; a result the store refuses (e.g. a released guest) is skipped quietly.
  // Games against a bot never count: the leaderboard is for games between people.
  function recordResult(room, winner) {
    if (!room.game.started || room.kind === 'bot') return;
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
        if (!seat || seat.bot || game.ready[c]) continue;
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
    if (!seat || seat.bot || !open()) return;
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

  // ---- solo games: the bot sits in a seat but is not a member (it has no socket and keeps no room alive) ----
  function botMember(level) {
    return { userId: `bot:${level}`, username: Bot.LEVEL_NAMES[level], guest: false, socketId: null, online: true, bot: level };
  }

  const botColor = (room) => G.COLORS.find((c) => room.seats[c] && room.seats[c].bot) || null;

  // The bot deploys (a planned layout, or at random on easy) and says it's ready.
  function botSetup(room) {
    const c = botColor(room);
    if (!c || room.game.phase !== 'setup') return;
    const cells = Bot.chooseLayout(room.seats[c].bot);
    if (!cells || !G.setupApply(room.game, c, cells).ok) G.setupRandomize(room.game, c, true);
    G.setReady(room.game, c, true);
  }

  // After every broadcast: if the bot is to move, or has a draw offer to answer, it acts after a short pause.
  function botNudge(room) {
    const c = botColor(room);
    const g = room.game;
    if (!c || room.botTimer || g.phase !== 'playing') return;
    if (g.turn !== c && g.drawOffer !== G.opponent(c)) return;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (rooms.get(room.code) !== room || room.game !== g || g.phase !== 'playing' || botColor(room) !== c) return;
      if (G.checkClock(g, Date.now())) return broadcast(room);
      if (g.drawOffer === G.opponent(c)) G.declineDraw(g, c); // bots play on
      if (g.turn === c) {
        const m = Bot.chooseMove(g, c, room.seats[c].bot);
        if (m) G.move(g, c, m.from, m.to);
      }
      broadcast(room);
    }, Math.round(botDelayMs * (0.7 + Math.random() * 0.6)));
    room.botTimer.unref?.();
  }

  function dropRoom(room) {
    clearTimeout(room.timer);
    clearTimeout(room.botTimer);
    clearInvite(room);
    rooms.delete(room.code);
  }

  // The invitation as one member may see it: the invitee and the inviter each get their half, nobody else anything.
  function inviteView(room, userId, now) {
    const inv = room.invite;
    if (!inv || !userId) return null;
    const expiresIn = Math.max(0, inv.expiresAt - now);
    if (inv.toUserId === userId) return { from: room.seats[inv.fromColor]?.username || '', expiresIn };
    if (room.seats[inv.fromColor]?.userId === userId) return { to: inv.toName, expiresIn };
    return null;
  }

  // Closes any open invitation (no broadcast: the caller decides).
  function clearInvite(room) {
    clearTimeout(room.inviteTimer);
    room.inviteTimer = null;
    room.invite = null;
  }

  // Clears an invitation that is to or from this member (they left or went offline).
  function dropInviteOf(room, m) {
    const inv = room.invite;
    if (inv && (inv.toUserId === m.userId || room.seats[inv.fromColor] === m)) clearInvite(room);
  }

  // Once both seats are filled, by any route (open seat, Take a seat, accepted invitation, quick match), a free
  // seat is filled only by invitation from then on, and any open invitation is void (no broadcast: the caller
  // sends the new state).
  function useOpenSeat(room) {
    if (room.seats.blue && room.seats.red) {
      room.openSeat = false;
      clearInvite(room);
    }
  }

  // A new member record for a user who has just come into a room.
  function newMember(user) {
    return { userId: user.id, username: user.username, guest: user.guest, socketId: null, online: false };
  }

  // A fresh game waiting in setup, as after someone leaves the table (the score belongs to a pairing).
  function resetTable(room) {
    room.game = G.createGame(Math.random() < 0.5 ? 'blue' : 'red', tcs[room.tc]);
    room.rematch = { blue: false, red: false };
    room.score = { blue: 0, red: 0, draw: 0 };
    room.log = [];
    room.battles = [];
    room.eventsSeen = 0;
    clearInvite(room);
  }

  // The state one member is allowed to see; `role` is a colour or 'spectator'. Enemy ranks are never included
  // while the game is on, and a spectator never gets a rank for either side until the game is over.
  function viewFor(room, role, now = Date.now(), userId = null) {
    const g = room.game;
    const over = g.phase === 'over';
    const watching = role === 'spectator';
    const units = [];
    for (const u of g.units) {
      if (over || (!watching && u.color === role)) units.push({ id: u.id, color: u.color, type: u.type, pos: u.pos });
      else if (g.phase === 'playing' && u.pos) units.push({ id: u.id, color: u.color, pos: u.pos });
    }
    // Sorted by id (random), so the order of the hidden pieces can never hint at their ranks.
    units.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const enemy = watching ? null : G.opponent(role);
    const seat = (c) => room.seats[c] && { name: room.seats[c].username, guest: room.seats[c].guest, online: room.seats[c].online, bot: room.seats[c].bot || null };
    const members = [
      ...G.COLORS.filter((c) => room.seats[c]).map((c) => ({ m: room.seats[c], role: c })),
      ...[...room.members.values()].filter((m) => !G.COLORS.some((c) => room.seats[c] === m)).map((m) => ({ m, role: 'spectator' }))
    ].map(({ m, role: r }) => ({ name: m.username, guest: m.guest, online: m.online, role: r }));
    // A piece's rank is shown only to its owner, or to everyone once the game is over.
    const shown = (side) => {
      const out = { color: side.color };
      if (over || (!watching && side.color === role)) out.type = side.type;
      return out;
    };
    const view = {
      code: room.code,
      kind: room.kind,
      role,
      you: watching ? null : role,
      openSeat: room.openSeat, // a free seat goes to whoever enters the code (or sits) until both seats are filled once
      seats: { blue: seat('blue'), red: seat('red') },
      members,
      invite: inviteView(room, userId, now),
      phase: g.phase,
      turn: g.turn,
      firstTurn: g.firstTurn,
      winner: g.winner,
      reason: g.reason,
      ready: g.ready,
      units,
      myFlagPending: !watching && g.pendingFlag === role,
      lastMove: g.lastMove,
      quietPlies: g.quietPlies,
      timeControl: tcs[room.tc].label,
      clock: G.clockView(g, now),
      setupLeft: g.phase === 'setup' && g.setup && g.setup.deadline !== null ? Math.max(0, g.setup.deadline - now) : null,
      drawOffer: g.drawOffer,
      rematch: room.rematch,
      score: room.score,
      battles: room.battles.map((b) => ({ n: b.n, at: b.at, attacker: shown(b.attacker), defender: shown(b.defender), result: b.result })),
      log: room.log.map((entry) => entry[role]).filter(Boolean).slice(-40),
      chat: room.chat.map(({ userId: _id, ...line }) => line) // who wrote each line stays on the server
    };
    if (watching) {
      const count = (c, f) => g.units.filter((u) => u.color === c && f(u)).length;
      if (g.phase === 'setup') view.placed = { blue: count('blue', (u) => u.pos), red: count('red', (u) => u.pos) };
      else view.lostCount = { blue: count('blue', (u) => !u.pos), red: count('red', (u) => !u.pos) };
    } else {
      view.lost = g.units.filter((u) => u.color === role && !u.pos && g.phase !== 'setup').map((u) => u.type);
      view.enemyLost = g.phase === 'setup' ? 0 : g.units.filter((u) => u.color === enemy && !u.pos).length;
    }
    return view;
  }

  function broadcast(room) {
    syncLog(room);
    schedule(room);
    room.lastActive = Date.now();
    for (const m of room.members.values()) {
      if (m.socketId) io.to(m.socketId).emit('state', viewFor(room, roleOf(room, m.userId), Date.now(), m.userId));
    }
    if (room.kind === 'bot') botNudge(room);
  }

  // A user changed their name (POST /api/auth/rename): their sockets act under the new one from now on, and
  // every room shows it at once. Where they are a member: member and seat (one record) and an open invitation
  // to them; the members are told who became whom. In every room, member or not: their past chat lines (the old
  // name is free at once, so lines left under it must not look like someone else's). Each room that changed gets
  // the new state, and every open leaderboard reloads. Game log lines already written keep the old name.
  function renameLive(user) {
    for (const s of io.sockets.sockets.values()) {
      if (s.data.user && s.data.user.id === user.id) s.data.user = user;
    }
    for (const room of rooms.values()) {
      let changed = false;
      for (const line of room.chat) {
        if (line.userId === user.id) { line.name = user.username; changed = true; }
      }
      const m = room.members.get(user.id);
      if (m) {
        const from = m.username;
        m.username = user.username;
        m.guest = user.guest;
        if (room.invite && room.invite.toUserId === user.id) room.invite.toName = user.username;
        for (const other of room.members.values()) {
          if (other.socketId) io.to(other.socketId).emit('renamed', { from, to: user.username });
        }
        changed = true;
      }
      if (changed) broadcast(room);
    }
    io.emit('leaderboardChanged');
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

  // True if the user is seated in a game in progress anywhere (another tab or device): one game at a time.
  function inBattle(userId) {
    return [...rooms.values()].some((r) => r.game.phase === 'playing' && G.COLORS.some((c) => r.seats[c]?.userId === userId));
  }

  // Takes a user out of the queue; `notify` tells the socket that was waiting.
  function dequeue(userId, notify = true) {
    const entry = queue.get(userId);
    if (!entry) return;
    queue.delete(userId);
    if (notify) io.to(entry.socketId).emit('queue', { waiting: false });
  }

  io.on('connection', (socket) => {
    let room = null;
    let color = null;

    function fail(message) {
      socket.emit('problem', message);
    }

    // Seats change while a socket is connected (leave table, sit, invitations): the role is read fresh at every use.
    function syncColor() {
      color = room ? roleOf(room, socket.data.user.id) : null;
      if (color === 'spectator') color = null;
      return color;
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

    // Lets go of the member record this socket held in another room, so two rooms never send it state.
    function leaveCurrent(nextRoom) {
      if (!room || room === nextRoom) return;
      const m = room.members.get(socket.data.user.id);
      if (m && m.socketId === socket.id) {
        m.socketId = null;
        m.online = false;
        dropInviteOf(room, m);
        broadcast(room);
      }
    }

    // Puts this socket on a member's record and says `joined`; no state is sent yet.
    function bind(r, member) {
      leaveCurrent(r);
      const user = socket.data.user;
      room = r;
      color = G.COLORS.find((c) => r.seats[c] === member) || null;
      member.username = user.username;
      member.guest = user.guest;
      member.socketId = socket.id;
      member.online = true;
      socket.emit('joined', { code: r.code, color, role: color || 'spectator' });
    }

    // Puts this socket on a member's record: `fresh` is true when the member has just been seated.
    function attach(r, member, fresh) {
      bind(r, member);
      if (r.seats.blue && r.seats.red) G.startSetupTimer(r.game); // both commanders present
      broadcast(r);
      if (fresh && color) applyDefault(r, color).catch((e) => console.error('Default layout failed:', e.message));
    }

    // Lets the quick-match queue put this socket in the room: it gets a member record in `role`'s seat.
    // The queue seats both players before anyone is sent a state, so no one sees a half-empty table.
    socket.data.seatMember = (r, role) => {
      const member = newMember(socket.data.user);
      r.members.set(member.userId, member);
      r.seats[role] = member;
      return member;
    };
    socket.data.bind = (r, member) => bind(r, member);

    socket.on('create', handle(async ({ timeControl }) => {
      if (!(await stillSignedIn(socket))) return;
      dequeue(socket.data.user.id);
      const tc = Object.hasOwn(tcs, timeControl) ? timeControl : DEFAULT_TC;
      const r = createRoom(tc, 'private');
      const user = socket.data.user;
      const member = newMember(user);
      r.members.set(user.id, member);
      r.seats.blue = member;
      attach(r, member, true);
    }));

    socket.on('join', handle(async ({ code, watch, rejoinOnly }) => {
      if (!(await stillSignedIn(socket))) return;
      const r = rooms.get(String(code || '').trim().toUpperCase());
      if (!r) return fail('No room with that code. Check it or create a new room.');
      const user = socket.data.user;
      // A place you already hold is yours again (refresh, dropped connection, another tab or device).
      const mine = r.members.get(user.id);
      if (mine) {
        if (mine.socketId && mine.socketId !== socket.id) {
          io.to(mine.socketId).emit('problem', 'This game was opened in another tab.');
          io.sockets.sockets.get(mine.socketId)?.disconnect(true);
        }
        dequeue(user.id); // only a join that succeeds ends a search (a mistyped code keeps it)
        return attach(r, mine, false);
      }
      if (r.kind === 'quick') return fail("That's a quick match; only its two players can open it.");
      if (r.kind === 'bot') return fail("That's a solo game against a bot; only its player can open it.");
      if (r.members.size >= MEMBER_LIMIT) return fail('This room is full.');
      if (rejoinOnly) return socket.emit('invited', { code: r.code });
      dequeue(user.id);
      const member = newMember(user);
      r.members.set(user.id, member);
      const free = r.openSeat && !watch ? G.COLORS.find((c) => !r.seats[c]) : null;
      if (free) {
        if (r.game.phase === 'over') resetTable(r); // a new face never lands in a finished game
        r.seats[free] = member;
        useOpenSeat(r);
      }
      attach(r, member, Boolean(free));
    }));

    // Every game action goes through here: the session is re-checked, the engine validates the action,
    // then both players get a fresh view.
    function act(fn) {
      return handle(async (payload) => {
        if (!(await stillSignedIn(socket))) return;
        if (!room) return fail('Join a game first.');
        if (!syncColor()) return fail(SPECTATOR_REFUSAL);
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
    // Actions against the opponent are refused while a seat is empty (setup alone is fine).
    const facing = (fn) => (payload) => (room.seats.blue && room.seats.red ? fn(payload) : { ok: false, error: NO_OPPONENT });
    socket.on('move', act(facing(({ from, to }) => (isSquare(from) && isSquare(to) ? G.move(room.game, color, from, to) : { ok: false, error: 'Bad move.' }))));
    socket.on('resign', act(facing(() => G.resign(room.game, color))));
    socket.on('offerDraw', act(facing(() => G.offerDraw(room.game, color))));
    socket.on('declineDraw', act(facing(() => G.declineDraw(room.game, color))));

    socket.on('rematch', act(() => {
      if (room.game.phase !== 'over') return { ok: false, error: 'Finish this game first.' };
      room.rematch[color] = true;
      const bc = botColor(room);
      if (bc) room.rematch[bc] = true; // a bot always wants another game
      if (room.rematch.blue && room.rematch.red) {
        room.game = G.createGame(G.opponent(room.game.firstTurn), tcs[room.tc]); // alternate who moves first
        G.startSetupTimer(room.game);
        room.rematch = { blue: false, red: false };
        room.log = [];
        room.battles = [];
        room.eventsSeen = 0;
        botSetup(room);
        for (const c of G.COLORS) applyDefault(room, c).catch((e) => console.error('Default layout failed:', e.message));
      }
      return { ok: true };
    }));

    // ---- leaving the table or the room, taking a seat, invitations ----
    // Each of these re-checks the sign-in; `seated` handlers look at the role as it is right now.
    function table(fn) {
      return handle(async (payload) => {
        if (!(await stillSignedIn(socket))) return;
        if (!room) return fail('Join a game first.');
        if (!room.members.has(socket.data.user.id)) return fail('Join a game first.');
        await fn(payload, room.members.get(socket.data.user.id), roleOf(room, socket.data.user.id));
      });
    }

    const mayLeaveTable = (r) => r.game.phase === 'over' || r.game.phase === 'setup';

    // The member gives up their seat (it stays free; the other player waits in a fresh game, with their
    // default layout placed as at any new setup).
    function vacate(r, member) {
      for (const c of G.COLORS) if (r.seats[c] === member) r.seats[c] = null;
      resetTable(r);
      for (const c of G.COLORS) {
        if (r.seats[c]) applyDefault(r, c).catch((e) => console.error('Default layout failed:', e.message));
      }
    }

    function removeFromRoom(r, member) {
      const wasSeated = G.COLORS.some((c) => r.seats[c] === member);
      if (wasSeated) vacate(r, member);
      dropInviteOf(r, member);
      r.members.delete(member.userId);
      socket.emit('left', { code: r.code });
      room = null;
      color = null;
      if (r.members.size === 0) {
        dropRoom(r);
      } else {
        broadcast(r);
      }
    }

    socket.on('leaveTable', table((_, member, role) => {
      if (role === 'spectator') return fail(SPECTATOR_REFUSAL);
      if (!mayLeaveTable(room)) return fail(LEAVE_REFUSAL);
      if (room.kind !== 'private') return removeFromRoom(room, member);
      vacate(room, member);
      syncColor();
      broadcast(room);
    }));

    socket.on('leaveRoom', table((_, member, role) => {
      if (role !== 'spectator' && !mayLeaveTable(room)) return fail(LEAVE_REFUSAL);
      removeFromRoom(room, member);
    }));

    // ---- quick match: one waiting list, paired by time control ----
    socket.on('queue:join', handle(async ({ timeControl }) => {
      if (!(await stillSignedIn(socket))) return;
      const user = socket.data.user;
      const tc = Object.hasOwn(tcs, timeControl) ? timeControl : DEFAULT_TC;
      const member = room && room.members.get(user.id);
      if (member && roleOf(room, user.id) !== 'spectator' && !mayLeaveTable(room)) return fail(LEAVE_REFUSAL);
      // Seated in a battle anywhere (another tab or device): one game at a time.
      if (inBattle(user.id)) return fail(IN_A_GAME);
      if (member) removeFromRoom(room, member);
      dequeue(user.id); // a second tab replaces the first
      for (const [id, other] of queue) {
        const theirs = io.sockets.sockets.get(other.socketId);
        if (!theirs || !theirs.connected) { queue.delete(id); continue; }
        if (id === user.id || other.tc !== tc) continue;
        queue.delete(id);
        const r = createRoom(tc, 'quick');
        const [mine, yours] = Math.random() < 0.5 ? ['blue', 'red'] : ['red', 'blue'];
        const theirMember = theirs.data.seatMember(r, yours);
        const myMember = socket.data.seatMember(r, mine);
        theirs.data.bind(r, theirMember);
        socket.data.bind(r, myMember);
        G.startSetupTimer(r.game); // both commanders present
        broadcast(r);
        for (const c of G.COLORS) applyDefault(r, c).catch((e) => console.error('Default layout failed:', e.message));
        return;
      }
      const entry = { userId: user.id, tc, since: Date.now(), socketId: socket.id };
      queue.set(user.id, entry);
      socket.emit('queue', { waiting: true, tc, since: entry.since });
    }));

    // ---- solo: a game against a bot (easy, medium or hard); it never counts on the leaderboard ----
    socket.on('bot:start', handle(async ({ level, timeControl }) => {
      if (!(await stillSignedIn(socket))) return;
      const user = socket.data.user;
      const lvl = Bot.LEVELS.includes(level) ? level : 'medium';
      const tc = Object.hasOwn(tcs, timeControl) ? timeControl : DEFAULT_TC;
      const member = room && room.members.get(user.id);
      if (member && roleOf(room, user.id) !== 'spectator' && !mayLeaveTable(room)) return fail(LEAVE_REFUSAL);
      if (inBattle(user.id)) return fail(IN_A_GAME);
      if (member) removeFromRoom(room, member);
      dequeue(user.id);
      const r = createRoom(tc, 'bot');
      r.openSeat = false;
      const [mine, theirs] = Math.random() < 0.5 ? ['blue', 'red'] : ['red', 'blue'];
      r.seats[theirs] = botMember(lvl);
      const me = newMember(user);
      r.members.set(user.id, me);
      r.seats[mine] = me;
      botSetup(r);
      attach(r, me, true); // both seats are filled, so the setup timer starts
    }));

    socket.on('queue:leave', handle(async () => {
      const entry = queue.get(socket.data.user?.id);
      if (entry && entry.socketId === socket.id) dequeue(entry.userId);
    }));

    socket.on('sit', table((_, member, role) => {
      if (role !== 'spectator') return fail('You already have a seat.');
      if (room.kind !== 'private') return fail(room.kind === 'bot' ? NO_SPECTATORS_BOT : NO_SPECTATORS);
      const free = G.COLORS.find((c) => !room.seats[c]);
      const empty = !room.seats.blue && !room.seats.red;
      if (!free || !(room.openSeat || empty)) return fail('Seats are filled by invitation.');
      seat(room, member, free);
    }));

    // Seats a member in a free colour: the open seat is used up once both are taken, and setup starts.
    function seat(r, member, c) {
      if (r.game.phase === 'over') resetTable(r); // a new face never lands in a finished game
      r.seats[c] = member;
      useOpenSeat(r); // also voids any open invitation once both seats are filled
      if (r.seats.blue && r.seats.red) G.startSetupTimer(r.game);
      syncColor();
      broadcast(r);
      // A new face at the table: whoever has nothing placed gets their default layout (as after a rematch).
      for (const col of G.COLORS) applyDefault(r, col).catch((e) => console.error('Default layout failed:', e.message));
    }

    socket.on('invite', table(({ username }, member, role) => {
      if (role === 'spectator') return fail('Only a seated player can invite.');
      if (room.kind !== 'private') return fail(room.kind === 'bot' ? NO_SPECTATORS_BOT : NO_SPECTATORS);
      if (G.COLORS.every((c) => room.seats[c])) return fail('The other seat is taken.');
      if (room.invite) return fail('Wait for the current invitation.');
      const want = String(username ?? '').trim().toLowerCase();
      const target = [...room.members.values()].find((m) => m.online && m.username.toLowerCase() === want && roleOf(room, m.userId) === 'spectator');
      if (!want || !target) return fail("They're not watching this room.");
      const r = room;
      r.invite = { toUserId: target.userId, toName: target.username, fromColor: role, expiresAt: Date.now() + inviteMs };
      r.inviteTimer = setTimeout(() => {
        clearInvite(r);
        if (rooms.get(r.code) === r) broadcast(r);
      }, inviteMs);
      r.inviteTimer.unref?.();
      broadcast(r);
    }));

    socket.on('inviteAnswer', table(({ accept }, member) => {
      const inv = room.invite;
      if (!inv || inv.toUserId !== member.userId) return fail('There is no invitation for you.');
      const inviter = room.seats[inv.fromColor];
      clearInvite(room);
      if (!accept) {
        if (inviter?.socketId) io.to(inviter.socketId).emit('notice', `${member.username} declined the invitation.`);
        return broadcast(room);
      }
      const free = G.COLORS.find((c) => !room.seats[c]);
      if (!free) return fail('The other seat is taken.');
      seat(room, member, free);
    }));

    // Chat is the one thing spectators may do.
    socket.on('chat', handle(async ({ text }) => {
      if (!(await stillSignedIn(socket))) return;
      if (!room) return fail('Join a game first.');
      if (!room.members.has(socket.data.user.id)) return fail('Join a game first.');
      const t = String(text || '').trim().slice(0, 200);
      if (!t) return;
      const member = room.members.get(socket.data.user.id);
      syncColor();
      room.chat.push({ userId: member.userId, color, role: color || 'spectator', name: member.username, text: t, at: Date.now() });
      if (room.chat.length > CHAT_LIMIT) room.chat.shift();
      broadcast(room);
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
      if (!room) return { ok: false, error: 'Join a game first.' };
      if (!syncColor()) return { ok: false, error: SPECTATOR_REFUSAL };
      if (room.game.phase !== 'setup') return { ok: false, error: 'You can only save a layout during setup.' };
      const cells = G.layoutFromState(room.game, color);
      if (!cells) return { ok: false, error: 'Place all 21 pieces before saving a layout.' };
      return store.saveLayout(userId, { name: String(name ?? ''), cells, replaceId: layoutId(replaceId) ?? undefined });
    }));

    socket.on('layouts:load', layoutAct(async ({ id }, userId) => {
      if (!room) return { ok: false, error: 'Join a game first.' };
      if (!syncColor()) return { ok: false, error: SPECTATOR_REFUSAL };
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
      const queued = queue.get(socket.data.user?.id);
      if (queued && queued.socketId === socket.id) queue.delete(queued.userId);
      if (!room) return;
      const m = room.members.get(socket.data.user.id);
      if (m && m.socketId === socket.id) {
        m.online = false;
        m.socketId = null;
        dropInviteOf(room, m);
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
    for (const room of rooms.values()) {
      const anyoneOnline = [...room.members.values()].some((m) => m.online);
      if (!anyoneOnline && now - room.lastActive > ROOM_IDLE_MS) dropRoom(room);
    }
  }, 10 * MIN);
  idleTimer.unref();

  // Ids of users who are members of any room in memory: the guest release job leaves these alone.
  function seatedUserIds() {
    const ids = new Set();
    for (const room of rooms.values()) for (const id of room.members.keys()) ids.add(id);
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
    for (const room of rooms.values()) { clearTimeout(room.timer); clearTimeout(room.botTimer); clearInvite(room); }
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
  console.log(`Generals: The Strategy Game listening on http://localhost:${port} (storage: ${store.kind})`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('Server failed to start:', e.message);
    process.exit(1);
  });
}

module.exports = { createServer, TIME_CONTROLS, DEFAULT_TC };

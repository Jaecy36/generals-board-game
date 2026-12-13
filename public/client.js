/* global io, FX, Sound, Account, ORDER, nextHeldType, Pieces */
const socket = io();

const ROWS = 8;
const COLS = 9;
const COL_NAMES = 'ABCDEFGHI';
const SETUP_ROWS = { blue: [0, 1, 2], red: [5, 6, 7] };
const BACK_ROW = { blue: 7, red: 0 };

const PIECES = {
  general5: { label: '5★ General', badge: '5★' },
  general4: { label: '4★ General', badge: '4★' },
  general3: { label: '3★ General', badge: '3★' },
  general2: { label: '2★ General', badge: '2★' },
  general1: { label: '1★ General', badge: '1★' },
  colonel: { label: 'Colonel', badge: 'COL' },
  lt_colonel: { label: 'Lt. Colonel', badge: 'LTC' },
  major: { label: 'Major', badge: 'MAJ' },
  captain: { label: 'Captain', badge: 'CPT' },
  lieutenant1: { label: '1st Lieutenant', badge: '1LT' },
  lieutenant2: { label: '2nd Lieutenant', badge: '2LT' },
  sergeant: { label: 'Sergeant', badge: 'SGT' },
  private: { label: 'Private', badge: 'PVT' },
  spy: { label: 'Spy', badge: 'SPY' },
  flag: { label: 'Flag', badge: 'FLAG' }
};
// Piece faces are drawn by pieces.js for the current skin; images tagged data-piece follow skin changes.
function pieceImg(img, type) {
  img.src = Pieces.src(type);
  img.dataset.piece = type;
  return img;
}
const EMBLEM = '<svg class="emblem" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="20"/><path d="M24 10l4.2 9.1 9.9 1.1-7.4 6.7 2.1 9.8L24 31.6l-8.8 5.1 2.1-9.8-7.4-6.7 9.9-1.1z"/></svg>';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

let state = null;
let selectedTray = null; // type of piece picked from the tray (setup)
let selectedSquare = null; // [r, c] of own piece picked on the board
let resumeTray = null; // rank whose hold is paused while a placed piece is picked up (setup)
let pendingJoin = null;
let receivedAt = 0; // performance.now() when the latest state arrived; clocks count down from here
let hoverRank = null; // rank row under the pointer in the "who beats whom" chart
// saved layouts (see "saved layouts" below)
let layouts = null; // [{id, name, isDefault, cells}] from the server; null until it has sent them
let layoutMenu = null; // id of the layout whose ⋯ menu is open
let layoutFocus = null; // {id, role} of a panel button to focus after the next rebuild
let layoutsKey = ''; // what the panel last showed, so unrelated updates don't rebuild it (and steal focus)
let layoutLoadAt = 0; // when Load was clicked: the board change that follows plays the shuffle sound
let savePrefill = ''; // the name the save dialog filled in for the layout picked to replace
// rooms, spectators and quick match
let tcOptions = []; // [{id, label}] from the server
let queueing = null; // {tc, startedAt} while the server holds us in the quick-match queue
let queueWanted = null; // time control to queue for again after a dropped connection
let queuePending = false; // Find a match clicked, the server has not answered yet
let spectatorFlip = false; // spectators see the board from blue's side unless they flip it (local only)
let roomKey = ''; // what the room list last showed, so unrelated updates don't rebuild it (and steal focus)
let inviteAnswered = false; // Accept/Decline clicked: don't reopen the dialog before the server's answer
let focusMode = false; // fullscreen battle mode: body.focus-mode, plus browser fullscreen where it is allowed
let battlesKey = ''; // what the battle feed last showed

// ---------- sound toggle ----------

// Two buttons: the header's, and the battle view's top bar copy (shown where the header is hidden).
function syncSoundBtn() {
  for (const id of ['soundBtn', 'soundBtnHud']) {
    $(id).setAttribute('aria-pressed', String(!Sound.isMuted()));
    $(id).title = Sound.isMuted() ? 'Sound off' : 'Sound on';
  }
}
for (const id of ['soundBtn', 'soundBtnHud']) {
  $(id).addEventListener('click', () => {
    Sound.setMuted(!Sound.isMuted());
    syncSoundBtn();
    Sound.play('select');
  });
}
syncSoundBtn();

// ---------- account & lobby ----------
// Seats belong to the signed-in user (account or guest), so a refresh or a second device gets the seat
// back by joining the same code. account.js owns sign-in; the socket must reconnect after any change so
// the server reads the new session cookie.

function lobbyStatus(text) {
  $('lobbyStatus').textContent = text;
}

// Quick match, Create and Join need an identity: the server refuses them otherwise.
function syncLobbyLock() {
  const signedIn = Boolean(Account.user);
  $('createBtn').disabled = !signedIn;
  $('botBtn').disabled = !signedIn;
  $('joinBtn').disabled = !signedIn;
  $('lockHint').classList.toggle('hidden', signedIn);
  renderQueue();
}

function needSignIn() {
  lobbyStatus('Sign in or play as a guest first.');
  (Account.user ? $('codeInput') : $('loginUser')).focus();
}

const gameInUrl = () => (new URLSearchParams(location.search).get('game') || '').trim().toUpperCase();

function returnToLobby() {
  // kept in the box so you can rejoin after signing back in (a quick match can't be opened by code)
  const code = state && state.kind === 'private' && state.code;
  state = null;
  selectedTray = null;
  resumeTray = null;
  selectedSquare = null;
  pendingJoin = null;
  spectatorFlip = false;
  roomKey = '';
  inviteAnswered = false;
  const url = new URL(location.href);
  url.searchParams.delete('game');
  history.replaceState(null, '', url);
  battlesKey = '';
  setFocusMode(false); // the lobby has no battle view
  delete document.body.dataset.color;
  delete document.body.dataset.role;
  delete document.body.dataset.phase;
  document.title = 'Generals: The Strategy Game';
  $('game').classList.add('hidden');
  $('lobby').classList.remove('hidden');
  lobbyStatus('');
  if (code) $('codeInput').value = code;
  if ($('inviteDialog').open) $('inviteDialog').close();
  FX.clearTitle(); // a game-over title must not follow you to the lobby
  renderLayouts(); // hides the panel and closes the save dialog
}

function onAccountChange(user) {
  if (!user && state) returnToLobby();
  setQueue(null); // signing out (or in as someone else) leaves the queue; the server drops it with the old socket
  queueWanted = null;
  resetLayouts(); // the new socket gets the new user's list on connect
  lobbyStatus('');
  syncLobbyLock();
  socket.disconnect();
  socket.connect();
  loadLeaderboard();
}

const accountReady = Account.init(onAccountChange, {
  notify: (text, kind) => toast(text, kind),
  // The server sends the room's new state before the HTTP reply, so that render still had the old name: draw
  // again now that Account.user has the new one (the room panel's key includes it, so the "you" tag comes back),
  // and reload the leaderboard so its "you" row follows too.
  onRename: () => {
    loadLeaderboard();
    if (state) render();
  }
})
  .catch(() => null)
  .then(() => {
    syncLobbyLock();
    loadLeaderboard(); // the "you" row needs to know who is signed in
  });

// Time controls come from the server so the lobby always matches what it supports.
fetch('/api/time-controls').then((r) => r.json()).then(({ default: def, options }) => {
  tcOptions = options;
  for (const [select, key] of [['tcSelect', 'generals:tc'], ['qmTc', 'generals:qmTc'], ['botTc', 'generals:botTc']]) {
    const saved = localStorage.getItem(key);
    for (const o of options) $(select).append(new Option(o.label, o.id));
    $(select).value = options.some((o) => o.id === saved) ? saved : def;
  }
  renderQueue();
}).catch(() => {});
$('tcSelect').addEventListener('change', () => localStorage.setItem('generals:tc', $('tcSelect').value));
$('qmTc').addEventListener('change', () => localStorage.setItem('generals:qmTc', $('qmTc').value));
$('botTc').addEventListener('change', () => localStorage.setItem('generals:botTc', $('botTc').value));
if (['easy', 'medium', 'hard'].includes(localStorage.getItem('generals:botLevel'))) $('botLevel').value = localStorage.getItem('generals:botLevel');
$('botLevel').addEventListener('change', () => localStorage.setItem('generals:botLevel', $('botLevel').value));

// "Standard · 10 min + 5 s" -> "Standard"
const tcShort = (id) => {
  const o = tcOptions.find((x) => x.id === id);
  return o ? o.label.split(' · ')[0] : id;
};
// The room's state carries the time control's label; the queue wants its id.
const tcIdOf = (labelText) => (tcOptions.find((o) => o.label === labelText) || {}).id || $('qmTc').value;

// Solo: the server seats a bot opposite you; the game arrives as `joined` and `state` like any room.
$('botBtn').addEventListener('click', () => {
  if (!Account.user) return needSignIn();
  lobbyStatus('Setting up a game against the bot…');
  socket.emit('bot:start', { level: $('botLevel').value, timeControl: $('botTc').value });
});

$('createBtn').addEventListener('click', () => {
  if (!Account.user) return needSignIn();
  lobbyStatus('Creating room…');
  socket.emit('create', { timeControl: $('tcSelect').value });
});

function joinCode(code) {
  code = String(code || '').trim().toUpperCase();
  if (!code) return lobbyStatus('Type the room code your friend sent you.');
  if (!Account.user) return needSignIn();
  pendingJoin = code;
  lobbyStatus(`Joining ${code}…`);
  socket.emit('join', { code, watch: $('watchBox').checked });
}

// ---------- quick match ----------
// The server keeps the waiting list; it answers `queue {waiting, tc, since}`. A match arrives as `joined`
// and `state` like any room. A dropped connection drops the place in the queue, so it is asked for again.

function setQueue(q) {
  queueing = q;
  queuePending = false;
  renderQueue();
}

function renderQueue() {
  const btn = $('qmBtn');
  const waiting = Boolean(queueing);
  btn.textContent = waiting ? 'Cancel' : 'Find a match';
  btn.classList.toggle('primary', !waiting);
  btn.classList.toggle('ghost', waiting);
  btn.disabled = !Account.user || queuePending;
  $('qmTc').disabled = waiting || queuePending;
  // #qmStatus is a polite live region: its words are announced when they change, but the elapsed time that ticks
  // every second sits in an aria-hidden span so screen readers don't read it out each second.
  const status = $('qmStatus');
  let parts = [];
  if (waiting) {
    const secs = Math.floor((Date.now() - queueing.startedAt) / 1000);
    parts = ['Looking for an opponent… ', `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, ` (${tcShort(queueing.tc)})`];
  } else if (queuePending) {
    parts = ['Joining the queue…'];
  }
  const key = parts.length === 3 ? `${parts[0]}|${parts[2]}` : parts.join('');
  if (status.dataset.key !== key) {
    status.dataset.key = key;
    status.textContent = '';
    if (parts.length === 3) {
      const time = el('span', 'qm-elapsed', parts[1]);
      time.setAttribute('aria-hidden', 'true');
      status.append(parts[0], time, parts[2]);
    } else if (parts.length) {
      status.append(parts[0]);
    }
  } else if (parts.length === 3) {
    const time = status.querySelector('.qm-elapsed');
    if (time.textContent !== parts[1]) time.textContent = parts[1];
  }
}

function findMatch(timeControl) {
  if (!Account.user) return needSignIn();
  queuePending = true;
  queueWanted = timeControl;
  renderQueue();
  socket.emit('queue:join', { timeControl });
}

$('qmBtn').addEventListener('click', () => {
  if (queueing) {
    queueWanted = null;
    setQueue(null);
    socket.emit('queue:leave');
    return;
  }
  lobbyStatus('');
  findMatch($('qmTc').value);
});

socket.on('queue', ({ waiting, tc } = {}) => {
  if (waiting) {
    queueWanted = tc;
    setQueue({ tc, startedAt: Date.now() });
  } else {
    queueWanted = null;
    setQueue(null);
  }
});

// Takes back a seat this user already holds; if they have none there, the server answers `invited`.
function rejoin(code) {
  pendingJoin = code;
  socket.emit('join', { code, rejoinOnly: true });
}

$('joinBtn').addEventListener('click', () => joinCode($('codeInput').value));
$('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinCode($('codeInput').value); });

// Invite links carry ?game=CODE. If you already hold a seat there (refresh, another device) you get it
// back; otherwise the lobby says you've been invited.
if (gameInUrl()) $('codeInput').value = gameInUrl();

socket.on('connect', async () => {
  await accountReady; // the sign-in check runs alongside the first connection
  if (!Account.user) {
    const code = gameInUrl();
    if (code) lobbyStatus(`You've been invited to room ${code}. Sign in or play as a guest, then click Join.`);
    return;
  }
  if (state) return rejoin(state.code); // reconnecting after a dropped connection
  if (queueWanted) return findMatch(queueWanted); // the old socket's place in the queue went with it
  if (gameInUrl()) rejoin(gameInUrl());
});

socket.on('invited', ({ code }) => {
  if (state) returnToLobby();
  pendingJoin = null;
  $('codeInput').value = code;
  lobbyStatus(`You've been invited to room ${code}. Click Join.`);
});

socket.on('signedOut', (message) => {
  if (Account.user) return Account.signedOutByServer(message); // -> onAccountChange: lobby, fresh socket
  returnToLobby();
  socket.connect();
});

// The role (seat colour or spectator) is not taken from here: it changes without a new `joined` (leaving the
// table, an accepted invitation, Take a seat), so every `state` sets it.
socket.on('joined', ({ code }) => {
  pendingJoin = null;
  queueWanted = null; // a quick match (or any room) ends the search
  setQueue(null);
  lobbyStatus('');
  if (!state || state.code !== code) {
    spectatorFlip = false;
    roomKey = '';
  }
  const url = new URL(location.href);
  url.searchParams.set('game', code);
  history.replaceState(null, '', url);
  $('lobby').classList.add('hidden');
  $('game').classList.remove('hidden');
  $('codeLabel').textContent = code;
});

// Out of the room (Leave room, Find new match, Lobby): back to the lobby.
socket.on('left', () => {
  if (state) returnToLobby();
});

socket.on('notice', (text) => {
  Sound.play('alert');
  toast(String(text), '', 3500);
});

// Someone in the room changed their username (the new state follows). Others are told; you already were.
let renamedSince = []; // { from, to } since the last state, so a renamed seat isn't taken for a new player
socket.on('renamed', (r) => {
  if (!r || typeof r.from !== 'string' || typeof r.to !== 'string') return;
  renamedSince.push({ from: r.from, to: r.to });
  const me = myName();
  if (me !== r.from.toLowerCase() && me !== r.to.toLowerCase()) toast(`${r.from} is now ${r.to}.`, '', 3000);
});

socket.on('problem', (message) => {
  Sound.play('error');
  layoutLoadAt = 0; // a refused Load must not make the next placement play the shuffle sound
  if (queuePending) {
    queueWanted = null;
    setQueue(null);
  }
  if (pendingJoin && state) returnToLobby(); // rejoining failed: that game is gone
  if (pendingJoin || !state) lobbyStatus(message);
  else toast(message, 'error');
  pendingJoin = null;
});

socket.on('disconnect', (reason) => {
  if (queueing) setQueue(null); // the server dropped us from the queue; `connect` asks again
  if (!state) return;
  // The server only closes a playing socket itself when the same user opened this game somewhere else.
  if (reason === 'io server disconnect') showBanner('This game was opened in another tab. Reload this page to play here.', 'warn');
  else showBanner('Connection lost. Reconnecting…', 'warn');
});

$('copyLinkBtn').addEventListener('click', async () => {
  const link = `${location.origin}${location.pathname}?game=${state.code}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied');
  } catch {
    prompt('Copy this invite link:', link);
  }
});

// ---------- room controls: leave, sit, flip, invitations ----------

$('leaveTableBtn').addEventListener('click', () => socket.emit('leaveTable'));
$('leaveRoomBtn').addEventListener('click', () => socket.emit('leaveRoom'));
$('findMatchBtn').addEventListener('click', () => { if (state) findMatch(tcIdOf(state.timeControl)); }); // the server takes us out of the room first
$('sitBtn').addEventListener('click', () => socket.emit('sit'));
$('flipBtn').addEventListener('click', () => {
  if (!state) return;
  spectatorFlip = !spectatorFlip;
  Sound.play('select');
  render();
});

function answerInvite(accept) {
  inviteAnswered = true;
  if ($('inviteDialog').open) $('inviteDialog').close();
  socket.emit('inviteAnswer', { accept });
}
$('inviteAccept').addEventListener('click', () => answerInvite(true));
$('inviteDecline').addEventListener('click', () => answerInvite(false));
// Escape means Decline: the dialog would otherwise reopen at the next update.
$('inviteDialog').addEventListener('cancel', (e) => {
  e.preventDefault();
  answerInvite(false);
});
$('rulesBtn').addEventListener('click', () => $('rulesDialog').showModal());

// ---------- fullscreen battle mode ----------
// The F key or the HUD button switches the page to a focus layout (body.focus-mode: the board as large as the
// screen allows, the battle feed and losses beside it) and asks the browser to put the game section in
// fullscreen. iPhone Safari has no element fullscreen, so the layout must stand on its own; a refused request
// is ignored. Leaving browser fullscreen (Esc, F11) leaves the focus layout too, and so does the lobby.

// In browser fullscreen only #game is drawn, so the toast, title overlay and effects canvas move into it while
// it lasts (fx.js puts its ghost tiles and floating text in the fullscreen element as well).
const LAYERS = ['toast', 'overlay', 'fxCanvas'].map((id) => ({ node: $(id), parent: $(id).parentNode, next: $(id).nextSibling }));
function syncLayers() {
  const game = $('game');
  const inside = document.fullscreenElement === game;
  for (const l of LAYERS) {
    if (inside && l.node.parentNode !== game) game.append(l.node);
    else if (!inside && l.node.parentNode !== l.parent) l.parent.insertBefore(l.node, l.next);
  }
}

function setFocusMode(on) {
  on = Boolean(on && state);
  if (on === focusMode) return;
  focusMode = on;
  document.body.classList.toggle('focus-mode', on);
  const btn = $('fullscreenBtn');
  btn.textContent = on ? 'Exit fullscreen' : 'Fullscreen';
  btn.setAttribute('aria-pressed', String(on));
  const game = $('game');
  if (on) {
    window.scrollTo(0, 0);
    if (game.requestFullscreen && !document.fullscreenElement) {
      try {
        const asked = game.requestFullscreen();
        if (asked && asked.catch) asked.catch(() => {});
      } catch { /* not allowed here: the focus layout alone will do */ }
    }
  } else if (document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }
}

$('fullscreenBtn').addEventListener('click', () => setFocusMode(!focusMode));

// Touch screens held upright get the "turn sideways" notice (style.css). Where the browser can lock the screen
// (Android Chrome, in fullscreen only), its button opens the fullscreen battle view and locks it to landscape.
let wantLandscape = false;
const canLockLandscape = Boolean(screen.orientation && screen.orientation.lock && $('game').requestFullscreen);
$('rotateLockBtn').classList.toggle('hidden', !canLockLandscape);
function lockLandscape() {
  try {
    const locked = screen.orientation.lock('landscape');
    if (locked && locked.catch) locked.catch(() => {}); // refused: the notice stays until the device turns
  } catch { /* not supported */ }
}
$('rotateLockBtn').addEventListener('click', () => {
  if (document.fullscreenElement) { lockLandscape(); return; } // already fullscreen (the battle view): just lock
  wantLandscape = true;
  setFocusMode(true);
  // If the browser refused fullscreen there is no fullscreenchange: don't let a later Fullscreen tap lock unasked.
  setTimeout(() => { if (!document.fullscreenElement) wantLandscape = false; }, 1500);
});

document.addEventListener('fullscreenchange', () => {
  syncLayers();
  if (document.fullscreenElement && wantLandscape) lockLandscape();
  if (!document.fullscreenElement) wantLandscape = false; // the browser drops the lock with fullscreen
  if (!document.fullscreenElement) setFocusMode(false); // Esc / F11 / the browser's own exit
  else if (!focusMode && document.exitFullscreen) document.exitFullscreen().catch(() => {}); // left focus mode before the browser answered
});

// F toggles (not while typing or with a dialog open); Esc leaves. In browser fullscreen the browser itself
// takes Esc and `fullscreenchange` does the rest.
document.addEventListener('keydown', (e) => {
  if (!state || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') {
    if (focusMode) setFocusMode(false);
    return;
  }
  if ((e.key === 'f' || e.key === 'F') && !e.repeat) {
    const t = e.target;
    if (t && t.closest && t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    e.preventDefault();
    setFocusMode(!focusMode);
  }
});

// ---------- leaderboard ----------

function openLeaderboard() {
  loadLeaderboard();
  $('boardDialog').showModal();
}
$('boardBtn').addEventListener('click', openLeaderboard);
$('hallMoreBtn').addEventListener('click', openLeaderboard);

async function loadLeaderboard() {
  try {
    const res = await fetch('/api/leaderboard');
    if (!res.ok) throw new Error(res.statusText);
    const { players } = await res.json();
    renderLeaderboard($('lobbyBoard'), players, 10);
    renderLeaderboard($('fullBoard'), players, Infinity);
  } catch {
    for (const id of ['lobbyBoard', 'fullBoard']) {
      $(id).innerHTML = '';
      $(id).append(el('p', 'empty', 'The leaderboard is unavailable right now.'));
    }
  }
}

function renderLeaderboard(box, players, limit) {
  box.innerHTML = '';
  if (!players.length) {
    box.append(el('p', 'empty', 'No games recorded yet. Finish a game to get on the board.'));
    return;
  }
  const me = Account.user ? Account.user.username.toLowerCase() : null;
  const table = el('table');
  const head = el('tr');
  [['#'], ['Commander'], ['Pts'], ['W'], ['D'], ['L'], ['Win %', 'opt'], ['Streak', 'opt']].forEach(([t, cls]) => head.append(el('th', cls, t)));
  table.append(head);
  players.slice(0, limit).forEach((p, i) => {
    const games = p.wins + p.draws + p.losses;
    const tr = el('tr', `${i < 3 ? `top${i + 1}` : ''}${p.username.toLowerCase() === me ? ' me' : ''}`);
    const who = el('td', 'who', p.username);
    if (p.guest) who.append(el('span', 'tag guest-tag', 'guest'));
    tr.append(
      el('td', '', String(i + 1)),
      who,
      el('td', 'pts', String(p.points)),
      el('td', '', String(p.wins)),
      el('td', '', String(p.draws)),
      el('td', '', String(p.losses)),
      el('td', 'opt', games ? `${Math.round((p.wins / games) * 100)}%` : '–'),
      el('td', 'opt', `${p.streak}${p.bestStreak > p.streak ? ` (best ${p.bestStreak})` : ''}`)
    );
    table.append(tr);
  });
  box.append(table);
}

socket.on('leaderboardChanged', loadLeaderboard);

// ---------- who beats whom (derived from the server's rules engine) ----------

let rules = null;
fetch('/api/rules').then((r) => r.json()).then((data) => {
  rules = data;
  buildRankChart();
}).catch(() => { $('rankPanel').classList.add('hidden'); });

if (localStorage.getItem('generals:rankPanel') === 'closed') $('rankPanel').open = false;
$('rankPanel').addEventListener('toggle', () => localStorage.setItem('generals:rankPanel', $('rankPanel').open ? 'open' : 'closed'));

// ['general4', ..., 'private', 'flag'] -> '4★–PVT · FLAG' (runs of 3+ consecutive ranks become a range)
function rankRanges(types) {
  const set = new Set(types);
  const runs = [];
  let run = [];
  for (const t of ORDER) {
    if (set.has(t)) run.push(t);
    else if (run.length) { runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  const b = (t) => PIECES[t].badge;
  return runs.map((r) => (r.length >= 3 ? `${b(r[0])}–${b(r[r.length - 1])}` : r.map(b).join(' · '))).join(' · ');
}

function buildRankChart() {
  const list = $('rankChart');
  list.innerHTML = '';
  for (const type of ORDER) {
    const row = el('li', 'rank-row');
    row.dataset.type = type;
    const img = el('img');
    pieceImg(img, type);
    img.alt = '';
    const name = el('span', 'rn', PIECES[type].label);
    const n = rules.pieces[type].count;
    if (n > 1) name.append(el('small', '', `×${n}`));
    row.append(img, name, el('span', 'rb', rankRanges(rules.attacking[type].beats) || 'nothing'));
    row.addEventListener('pointerenter', () => { hoverRank = type; renderRankFocus(); });
    row.addEventListener('pointerleave', () => { if (hoverRank === type) hoverRank = null; renderRankFocus(); });
    row.addEventListener('click', () => { hoverRank = hoverRank === type ? null : type; renderRankFocus(); }); // touch screens
    list.append(row);
  }
  renderRankFocus();
}

function selectedType() {
  if (hoverRank) return hoverRank;
  if (!state) return null;
  if (selectedTray) return selectedTray;
  const u = selectedSquare && unitAt(selectedSquare[0], selectedSquare[1]);
  return u && u.type ? u.type : null;
}

function renderRankFocus() {
  if (!rules) return;
  const type = selectedType();
  const list = $('rankChart');
  list.classList.toggle('focused', Boolean(type));
  const info = type && rules.attacking[type];
  for (const row of list.children) {
    const t = row.dataset.type;
    row.classList.toggle('focus', t === type);
    row.classList.toggle('prey', Boolean(info && t !== type && info.beats.includes(t)));
    row.classList.toggle('threat', Boolean(info && info.losesTo.includes(t)));
  }
  const box = $('rankFocus');
  box.innerHTML = '';
  if (!type) {
    box.textContent = 'Hover a rank, or select a piece, to see what it beats.';
    return;
  }
  const part = (cls, word, types) => {
    if (!types.length) return;
    if (box.childNodes.length > 1) box.append(document.createTextNode(' · '));
    box.append(el('span', cls, word), document.createTextNode(` ${rankRanges(types)}`));
  };
  box.append(el('b', '', `${PIECES[type].label}: `));
  part('k-beats', 'beats', info.beats);
  part('k-loses', 'loses to', info.losesTo);
  part('k-ties', 'ties with', info.ties);
  if (type === 'flag') box.append(document.createTextNode(' (it only wins against the Flag when it attacks)'));
}

// ---------- actions ----------

$('randomBtn').addEventListener('click', () => {
  selectedTray = null;
  resumeTray = null;
  socket.emit('randomize');
});
$('clearBtn').addEventListener('click', () => {
  selectedTray = null;
  resumeTray = null;
  socket.emit('clear');
});
$('readyBtn').addEventListener('click', () => socket.emit('ready', { ready: !state.ready[state.you] }));
$('resignBtn').addEventListener('click', () => { if (confirm('Resign this game?')) socket.emit('resign'); });
$('drawBtn').addEventListener('click', () => socket.emit('offerDraw'));
$('declineBtn').addEventListener('click', () => socket.emit('declineDraw'));
$('rematchBtn').addEventListener('click', () => socket.emit('rematch'));
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim();
  if (text) socket.emit('chat', { text });
  $('chatInput').value = '';
});

// ---------- saved layouts (setup only) ----------
// The server keeps each user's layouts (guests too) and sends the whole list on connect and after every
// change. Saving reads the board on the server, never from here; loading replaces the whole setup and
// comes back as a normal `state` update. Failures arrive as `problem` and toast like any other.

const MAX_LAYOUTS = 5;
const MAX_LAYOUT_NAME = 24;

socket.on('layouts', (list) => {
  layouts = Array.isArray(list) ? list : [];
  if (layoutMenu && !layouts.some((l) => l.id === layoutMenu)) layoutMenu = null;
  renderLayouts();
});

function resetLayouts() {
  layouts = null;
  layoutMenu = null;
  renderLayouts();
}

// Where the player stands in setup, as far as the panel cares.
function layoutStatus() {
  const show = Boolean(state && state.you && state.phase === 'setup' && Account.user && layouts);
  const ready = show && Boolean(state.ready[state.you]);
  const placed = show && state.units.every((u) => !mine(u) || u.pos);
  return { show, ready, placed, canSave: show && !ready && placed };
}

// Same rules and wording as the server (store.js), so most mistakes are caught before sending.
function layoutNameProblem(name, exceptId) {
  const n = String(name).trim();
  if (!n) return 'Give the layout a name.';
  if (n.length > MAX_LAYOUT_NAME) return `Layout names can be at most ${MAX_LAYOUT_NAME} characters.`;
  const key = n.toLowerCase();
  if ((layouts || []).some((l) => l.id !== exceptId && l.name.toLowerCase() === key)) return 'You already have a layout with that name.';
  return null;
}

function layoutJustLoaded() {
  const recent = layoutLoadAt > 0 && performance.now() - layoutLoadAt < 3000;
  layoutLoadAt = 0;
  return recent;
}

function renderLayouts() {
  const s = layoutStatus();
  if (!s.show) {
    layoutMenu = null;
    layoutFocus = null;
    if ($('saveLayoutDialog').open) $('saveLayoutDialog').close();
  }
  const key = JSON.stringify([s, layouts, layoutMenu]);
  if (key === layoutsKey && !layoutFocus) return;
  layoutsKey = key;
  $('layoutsPanel').classList.toggle('hidden', !s.show);
  if (!s.show) return;

  // keep keyboard focus on the same control across the rebuild
  const list = $('layoutList');
  const active = document.activeElement;
  const row = list.contains(active) ? active.closest('[data-id]') : null;
  const focus = layoutFocus || (row ? { id: row.dataset.id, role: active.dataset.role } : null);
  layoutFocus = null;

  list.innerHTML = '';
  if (!layouts.length) list.append(el('li', 'hint layout-empty', 'No saved layouts yet.'));
  for (const l of layouts) list.append(layoutRow(l, s));

  $('saveLayoutBtn').disabled = !s.canSave;
  $('saveLayoutBtn').title = s.ready ? 'Click "Not ready" to change your setup' : s.placed ? '' : 'Place all 21 pieces first';
  $('layoutCount').textContent = `(${layouts.length} of ${MAX_LAYOUTS})`;
  $('layoutNote').classList.toggle('hidden', s.placed || s.ready);

  if (focus) {
    const target = [...list.querySelectorAll('[data-role]')].find((b) => b.closest('[data-id]').dataset.id === focus.id && b.dataset.role === focus.role);
    if (target) target.focus();
  }
}

function layoutButton(cls, text, role, onClick) {
  const b = el('button', cls, text);
  b.type = 'button';
  b.dataset.role = role;
  b.addEventListener('click', onClick);
  return b;
}

function layoutRow(l, s) {
  const row = el('li', `layout-row${l.isDefault ? ' is-default' : ''}`);
  row.dataset.id = l.id;
  const star = el('span', 'layout-star', l.isDefault ? '★' : '');
  if (l.isDefault) star.title = 'Default: placed for you when setup begins';
  star.setAttribute('aria-hidden', 'true');
  const name = el('span', 'layout-name', l.name);
  name.title = l.name;
  if (l.isDefault) name.append(el('span', 'sr-only', ' (default)'));

  const load = layoutButton('btn ghost small', 'Load', 'load', () => loadLayout(l));
  load.disabled = s.ready;
  load.title = s.ready ? 'Click "Not ready" to change your setup' : 'Replace your setup with this layout';
  load.setAttribute('aria-label', `Load ${l.name}`);

  const more = el('div', 'layout-more');
  const open = layoutMenu === l.id;
  const menuId = `layoutMenu-${l.id}`;
  const toggle = layoutButton('btn ghost small layout-more-btn', '⋯', 'more', () => {
    layoutMenu = open ? null : l.id;
    layoutFocus = { id: l.id, role: open ? 'more' : 'rename' };
    renderLayouts();
  });
  toggle.setAttribute('aria-label', `More for ${l.name}`);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-controls', menuId);
  more.append(toggle);
  if (open) {
    const menu = el('div', 'layout-menu');
    menu.id = menuId;
    menu.append(
      layoutButton('', 'Rename', 'rename', () => renameLayout(l)),
      layoutButton('', l.isDefault ? 'Remove default' : 'Set as default', 'default', () => layoutMenuDone(l, () => {
        socket.emit('layouts:default', { id: l.isDefault ? null : l.id });
      })),
      layoutButton('danger', 'Delete', 'delete', () => layoutMenuDone(l, () => {
        if (confirm(`Delete the layout "${l.name}"? This can't be undone.`)) socket.emit('layouts:delete', { id: l.id });
      }))
    );
    more.append(menu);
  }

  row.append(star, name, load, more);
  return row;
}

// Closes the ⋯ menu (focus back on its button), then does the action.
function layoutMenuDone(l, action) {
  layoutMenu = null;
  layoutFocus = { id: l.id, role: 'more' };
  renderLayouts();
  action();
}

function renameLayout(l) {
  layoutMenuDone(l, () => {
    const name = prompt(`Rename "${l.name}" (up to ${MAX_LAYOUT_NAME} characters):`, l.name);
    if (name === null || name.trim() === l.name) return;
    const problem = layoutNameProblem(name, l.id);
    if (problem) {
      Sound.play('error');
      return toast(problem, 'error');
    }
    socket.emit('layouts:rename', { id: l.id, name: name.trim() });
  });
}

function loadLayout(l) {
  if (!layoutStatus().show || state.ready[state.you]) return;
  layoutLoadAt = performance.now();
  selectedTray = null;
  resumeTray = null;
  selectedSquare = null;
  socket.emit('layouts:load', { id: l.id });
}

// The ⋯ menu closes on a click elsewhere or on Escape.
document.addEventListener('click', (e) => {
  if (layoutMenu && !e.target.closest('.layout-more')) {
    layoutMenu = null;
    renderLayouts();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !layoutMenu) return;
  layoutFocus = { id: layoutMenu, role: 'more' };
  layoutMenu = null;
  renderLayouts();
});

// Save dialog: a new name, or a layout to overwrite. At the 5-layout cap only overwriting is possible,
// and the overwritten layout keeps its name (rename it from its ⋯ menu).
function openSaveLayout() {
  if (!layoutStatus().canSave) return;
  layoutMenu = null;
  renderLayouts();
  const full = layouts.length >= MAX_LAYOUTS;
  savePrefill = '';
  $('saveLayoutFull').classList.toggle('hidden', !full);
  $('saveLayoutNameField').classList.toggle('hidden', full);
  $('saveLayoutChoices').classList.toggle('hidden', !layouts.length);
  $('saveLayoutName').value = '';
  $('saveLayoutError').textContent = '';
  const box = $('saveLayoutOptions');
  box.innerHTML = '';
  const option = (id, text, checked) => {
    const label = el('label', 'layout-choice');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'saveLayoutTarget';
    radio.value = id;
    radio.checked = checked;
    radio.addEventListener('change', () => pickSaveTarget(id));
    label.append(radio, el('span', '', text));
    box.append(label);
  };
  if (!full) option('', 'A new layout', true);
  for (const l of layouts) option(l.id, `Replace “${l.name}”`, false);
  $('saveLayoutDialog').showModal();
  (full ? box.querySelector('input') : $('saveLayoutName')).focus();
}

// Picking a layout to replace fills in its name, unless the player already typed their own.
function pickSaveTarget(id) {
  const input = $('saveLayoutName');
  const l = layouts.find((x) => x.id === id);
  const next = l ? l.name : '';
  if (!input.value.trim() || input.value === savePrefill) input.value = next;
  savePrefill = next;
}

function submitSaveLayout(e) {
  e.preventDefault();
  const fail = (text, focus) => {
    Sound.play('error');
    $('saveLayoutError').textContent = text;
    if (focus) focus.focus();
  };
  if (!layoutStatus().canSave) return fail('You can only save during setup, with all 21 pieces placed and before you click Ready.');
  const picked = $('saveLayoutOptions').querySelector('input:checked');
  const replaceId = picked ? picked.value : '';
  const target = replaceId ? layouts.find((l) => l.id === replaceId) : null;
  const full = layouts.length >= MAX_LAYOUTS;
  if (replaceId && !target) return fail('That layout was just deleted. Pick another.');
  if (full && !target) return fail('Pick a layout to replace.', $('saveLayoutOptions').querySelector('input'));
  const name = full ? target.name : $('saveLayoutName').value.trim();
  const problem = layoutNameProblem(name, target ? target.id : null);
  if (problem) return fail(problem, $('saveLayoutName'));
  socket.emit('layouts:save', target ? { name, replaceId: target.id } : { name });
  $('saveLayoutDialog').close();
}

$('saveLayoutBtn').addEventListener('click', openSaveLayout);
$('saveLayoutForm').addEventListener('submit', submitSaveLayout);
$('saveLayoutCancel').addEventListener('click', () => $('saveLayoutDialog').close());

// ---------- state updates: render, then animate and play sounds for what changed ----------

const sameMove = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const settingUp = (s) => Boolean(s && s.you) && s.phase === 'setup'; // your own seat, placing pieces

socket.on('state', (next) => {
  const prev = state && state.code === next.code ? state : null;
  const before = prev ? FX.snapshot($('board')) : null;
  state = next;
  receivedAt = performance.now();
  if (prev && prev.role !== state.role) {
    // Left the table, or sat down: nothing held or selected belongs to the new role.
    selectedTray = null;
    resumeTray = null;
    selectedSquare = null;
    layoutMenu = null;
  }
  if (state.phase !== 'setup') { selectedTray = null; resumeTray = null; }
  if (state.phase === 'over') selectedSquare = null;
  if (!state.invite || !state.invite.from) inviteAnswered = false;
  if (state.you) document.body.dataset.color = state.you;
  else delete document.body.dataset.color; // spectators: no team colour for the page
  document.body.dataset.role = state.role;
  document.body.dataset.phase = state.phase;
  $('codeLabel').textContent = state.code;
  const renames = renamedSince;
  renamedSince = [];
  render();
  react(prev, before, renames);
  if (settingUp(state) && !(settingUp(prev) && prev.you === state.you)) trayInView();
});

// Setup starts (you sat down, a rematch, a new room): the page lands where the whole tray and your three rows
// are in view together. On a wide screen that is the top of the page; on a phone the tray sits under the
// board, so the page scrolls down just far enough for it (never so far that your rows leave the top).
function trayInView() {
  if (focusMode || !state || !settingUp(state) || $('game').classList.contains('hidden')) return;
  const cards = [...$('pieceTray').children];
  const zone = [...document.querySelectorAll('#board .cell.zone')];
  if (!cards.length || !zone.length) return;
  const y = window.scrollY;
  const rects = [...cards, ...zone].map((n) => n.getBoundingClientRect());
  const top = Math.min(...rects.map((r) => r.top)) + y;
  const bottom = Math.max(...rects.map((r) => r.bottom)) + y;
  const want = Math.min(Math.max(0, bottom + 8 - window.innerHeight), Math.max(0, top - 8));
  if (Math.abs(want - y) > 1) window.scrollTo({ top: want, behavior: 'instant' });
}

// The names in the seats; `renames` reads an old state's names as they are now.
const seatsKey = (s, renames = []) => G2.map((c) => {
  const name = s.seats[c] ? s.seats[c].name : '';
  const r = renames.find((x) => x.from === name);
  return r ? r.to : name;
}).join('|');

// Someone sat down or got up: the board was reset, so no move FX (and no stale game-over title), just say who.
function announceSeats(prev) {
  FX.clearTitle();
  for (const c of G2) {
    const was = prev.seats[c] && prev.seats[c].name;
    const now = state.seats[c] && state.seats[c].name;
    if (was === now) continue;
    if (now) {
      Sound.play('alert');
      toast(state.you ? `${now} joined` : `${now} sat down as ${cap(c)}`);
    } else if (was && c !== state.you) {
      toast(`${was} left the table`);
    }
  }
}

// Your own role changed (left the table, invitation accepted, took a seat).
function announceRole() {
  FX.clearTitle();
  if (state.you) {
    Sound.play('alert');
    toast(`You're playing as ${cap(state.you)}`);
  } else {
    toast("You're watching now");
  }
}

function react(prev, before, renames = []) {
  if (!prev) return;
  if (prev.role !== state.role) return announceRole();
  if (seatsKey(prev, renames) !== seatsKey(state)) return announceSeats(prev);
  const me = state.you; // null for spectators: no "your turn", no won/lost, no Victory/Defeat
  const newMove = state.lastMove && !sameMove(state.lastMove, prev.lastMove) && state.phase !== 'setup' ? state.lastMove : null;
  const startedBattle = prev.phase === 'setup' && state.phase === 'playing';
  const newGame = prev.phase === 'over' && state.phase === 'setup';
  const placedBefore = me ? prev.units.filter((u) => u.color === me && u.pos).length : 0;
  const placedNow = me ? state.units.filter((u) => u.color === me && u.pos).length : 0;
  const setupBurst = state.phase === 'setup' && Math.abs(placedNow - placedBefore) > 1;

  FX.animateBoard($('board'), newGame ? null : before, { move: newMove, you: me, setupBurst: setupBurst || startedBattle });

  // invitation to take a seat
  if (state.invite && state.invite.from && !(prev.invite && prev.invite.from)) Sound.play('alert');

  // setup sounds
  if (me && state.phase === 'setup' && !newGame) {
    const changed = placedNow !== placedBefore || movedInSetup(prev);
    const loaded = changed && layoutJustLoaded();
    if (setupBurst || loaded) Sound.play('shuffle');
    else if (changed) Sound.play('place');
    if (state.ready[me] && !prev.ready[me]) Sound.play('select');
  }
  if (newGame) {
    FX.clearTitle(); // the old result's title gives way (FX.title below replaces it too)
    Sound.play('shuffle');
    FX.title('Rematch', me ? 'Set up your army' : 'The commanders are deploying', '');
  }

  // moves and challenges
  if (newMove) {
    if (newMove.challenge) {
      Sound.play('clash', 0.2);
      if (me) {
        const mine = newMove.color === me;
        const res = newMove.challenge === 'both' ? 'tie' : (newMove.challenge === 'attacker') === mine ? 'won' : 'lost';
        Sound.play(res, 0.55);
      }
    } else {
      Sound.play('move');
    }
  }

  let yourTurn = false;
  if (startedBattle) {
    Sound.play('start');
    FX.title('Battle begins', `${nameOf(state.firstTurn)} moves first`);
    if (me && state.turn === me) Sound.play('turn', 1.6);
  } else if (me && state.phase === 'playing' && prev.phase === 'playing' && prev.turn !== state.turn && state.turn === me) {
    Sound.play('turn', newMove && newMove.challenge ? 1.1 : 0.45);
    yourTurn = true;
  }
  // In the battle view the side panels are out of sight, so each new challenge result gets a short toast.
  const battle = focusMode && state.phase !== 'setup' ? newBattle(prev) : null;
  if (battle) toast(`⚔ ${battleOutcome(battle).text} · ${battle.at}${yourTurn ? ' · Your turn' : ''}`, '', 2400);
  else if (yourTurn) toast('Your turn');

  // game over
  if (prev.phase !== 'over' && state.phase === 'over') {
    const delay = newMove && newMove.challenge ? 900 : 300;
    const code = state.code;
    setTimeout(() => {
      if (!state || state.code !== code || state.phase !== 'over') return; // back in the lobby, another room, or a reset table
      const why = reasonText();
      if (state.winner === 'draw') {
        Sound.play('draw');
        FX.title('Draw', why, 'draw', true);
      } else if (!state.you) {
        // spectators: who won, with a neutral sound
        Sound.play('draw');
        FX.title(`${cap(state.winner)} wins`, `${nameOf(state.winner)} · ${why}`, 'draw', true);
      } else if (state.winner === state.you) {
        Sound.play('victory');
        FX.title('Victory', why, 'win', true);
        FX.confetti([...FX.TEAM_COLORS[me], ...FX.colors('confetti', ['#f0c76a', '#ffe39a', '#ffffff'])]);
      } else {
        Sound.play('defeat');
        FX.title('Defeat', why, 'lose', true);
      }
    }, delay);
  }

  // alerts
  if (me) {
    const opp = enemy();
    if (state.drawOffer === opp && prev.drawOffer !== opp) Sound.play('alert');
    if (threatened() && !threatened(prev)) Sound.play('alert', 0.5);
  }
  if (state.chat.length > prev.chat.length && !isMe(state.chat[state.chat.length - 1].name)) Sound.play('chat');
}

function movedInSetup(prev) {
  const key = (s) => s.units.filter((u) => u.color === s.you && u.pos).map((u) => `${u.id}@${u.pos}`).sort().join();
  return key(prev) !== key(state);
}

function reasonText() {
  if (!state.you) return watchReasonText();
  const loserIsMe = state.winner !== 'draw' && state.winner !== state.you;
  return {
    flag_captured: loserIsMe ? 'Your Flag was captured' : 'The enemy Flag was captured',
    flag_reached: loserIsMe ? 'Their Flag broke through your lines' : 'Your Flag reached the far side',
    resigned: loserIsMe ? 'You resigned' : 'The enemy resigned',
    no_moves: 'No legal moves left',
    no_progress: '50 moves each without a challenge',
    agreed: 'Agreed by both commanders',
    timeout: loserIsMe ? 'You ran out of time' : 'The enemy ran out of time'
  }[state.reason] || '';
}

// The same reasons, told from no one's side.
function watchReasonText() {
  const w = state.winner === 'draw' ? null : state.winner;
  const loser = w ? nameOf(w === 'blue' ? 'red' : 'blue') : '';
  return {
    flag_captured: `${loser}'s Flag was captured`,
    flag_reached: w ? `${nameOf(w)}'s Flag reached the far side` : '',
    resigned: `${loser} resigned`,
    no_moves: 'No legal moves left',
    no_progress: '50 moves each without a challenge',
    agreed: 'Agreed by both commanders',
    timeout: `${loser} ran out of time`
  }[state.reason] || '';
}

const G2 = ['blue', 'red'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const unitAt = (r, c, s = state) => s.units.find((u) => u.pos && u.pos[0] === r && u.pos[1] === c);
const mine = (u) => Boolean(u && state.you && u.color === state.you);
const nameOf = (color) => (state.seats[color] && state.seats[color].name) || cap(color);
const enemy = () => (state.you === 'blue' ? 'red' : 'blue'); // only meaningful for players
const threatened = (s = state) => Boolean(s.you) && s.phase === 'playing' && s.units.some((u) => u.color !== s.you && u.pos && u.pos[0] === BACK_ROW[u.color]);
const myName = () => (Account.user ? Account.user.username.toLowerCase() : null);
const isMe = (name) => Boolean(myName()) && String(name || '').toLowerCase() === myName();
// Same rule as the server's `sit`: a free seat, and either the open seat is unused or no one is seated.
function canSit() {
  if (!state || state.role !== 'spectator' || state.kind !== 'private') return false;
  const free = G2.filter((c) => !state.seats[c]).length;
  return free > 0 && (Boolean(state.openSeat) || free === 2);
}

function resultText() {
  if (!state.winner) return '';
  if (state.winner === 'draw') return 'Draw.';
  return state.winner === state.you ? 'Victory!' : `${nameOf(state.winner)} wins.`;
}

// ---------- rendering ----------

function render() {
  renderPlayers();
  renderBanner();
  renderBoard();
  renderSide();
  renderRoomControls();
  renderRoom();
  renderInvite();
  renderBattles();
  renderLog();
  renderChat();
  renderRankFocus();
  renderLayouts();
  tick();
  const myTurn = Boolean(state.you) && state.phase === 'playing' && state.turn === state.you;
  $('boardWrapper').classList.toggle('my-turn', myTurn);
  $('boardWrapper').classList.toggle('lost', Boolean(state.you) && state.phase === 'over' && state.winner !== 'draw' && state.winner !== state.you);
  $('copyLinkBtn').classList.toggle('hidden', state.kind !== 'private'); // nobody else can open a quick match or a solo game
  document.title = myTurn ? '● Your turn · Generals: The Strategy Game' : 'Generals: The Strategy Game';
}

function renderPlayers() {
  for (const color of ['blue', 'red']) {
    const box = $(color === 'blue' ? 'playerBlue' : 'playerRed');
    const seat = state.seats[color];
    box.innerHTML = '';
    if (state.clock) box.append(el('span', 'clock'));
    box.append(el('span', `dot ${seat && seat.online ? 'on' : ''}`), el('span', 'pname', seat ? seat.name : 'Waiting…'));
    if (color === state.you) box.append(el('span', 'you-tag', 'you'));
    if (seat && seat.bot) box.append(el('span', 'tag bot-tag', 'bot'));
    if (state.phase === 'setup' && seat) box.append(el('span', `tag ${state.ready[color] ? 'ready' : ''}`, state.ready[color] ? 'ready' : 'deploying'));
    if (state.phase === 'setup' && seat && state.placed && !state.ready[color]) {
      const n = el('span', 'tag placed-tag', `${state.placed[color]}/21`);
      n.title = `${state.placed[color]} of 21 pieces placed`;
      box.append(n);
    }
    box.classList.toggle('active', state.phase === 'playing' && state.turn === color);
  }
  $('scoreLabel').textContent = `${state.score.blue} – ${state.score.red}`;
  $('scoreLabel').title = state.score.draw ? `${state.score.draw} draw(s)` : 'Score';
}

function showBanner(text, kind = '') {
  const b = $('banner');
  b.textContent = text;
  b.className = `banner ${kind}`;
}

function renderBanner() {
  if (!state.you) return renderWatchBanner();
  const opp = enemy();
  if (state.invite && state.invite.to) return showBanner(`Waiting for ${state.invite.to} to answer…`, 'wait');
  if (!state.seats[opp]) {
    if (state.kind === 'quick') return showBanner('Your opponent left the room. Click "Find new match" to play someone else.', 'warn');
    // Once the open seat has been used, a friend arriving by link only watches until invited.
    const watchers = state.members.some((m) => m.role === 'spectator' && m.online);
    if (!state.openSeat) {
      return showBanner(watchers
        ? 'The other seat is free. Invite someone watching from "In this room".'
        : 'The other seat is free. Friends who open the invite link can watch; invite one from "In this room" to play.', 'info');
    }
    if (watchers) return showBanner('The other seat is free. Invite someone watching from "In this room", or send the invite link to a friend.', 'info');
    return showBanner('Waiting for your friend. Click "Copy invite link" and send it to them. You can deploy your army meanwhile.', 'info');
  }
  if (!state.seats[opp].online && state.phase !== 'over') {
    return showBanner(`${nameOf(opp)} disconnected. The game is saved; they can rejoin with the same link.`, 'warn');
  }
  if (state.phase === 'setup') {
    const left = state.units.filter((u) => mine(u) && !u.pos).length;
    if (state.ready[state.you]) return showBanner(`You're ready. Waiting for ${nameOf(opp)} to deploy…`, 'wait');
    if (left) return showBanner(`Deploy ${left} more piece${left === 1 ? '' : 's'} on your three rows, or click Random setup.`, 'info');
    return showBanner('Army deployed. Click Ready when you are happy with your setup.', 'info');
  }
  if (state.phase === 'over') {
    const won = state.winner === state.you;
    return showBanner(`${resultText()} ${reasonText()}. All pieces are revealed.`, state.winner === 'draw' ? 'info' : won ? 'win' : 'lose');
  }
  if (state.drawOffer === opp) return showBanner(`${nameOf(opp)} offers a draw. Click "Accept draw" or "Decline draw".`, 'warn');
  if (state.myFlagPending) return showBanner('Your Flag is on the far side! Survive this turn and you win.', 'win');
  const quietLeft = 100 - state.quietPlies;
  const quietNote = quietLeft <= 20 ? ` (${Math.ceil(quietLeft / 2)} moves each left before a draw)` : '';
  if (state.turn === state.you) {
    return showBanner(threatened()
      ? 'Your move. An enemy piece is on your back row: if it is their Flag, deal with it now!'
      : `Your move${quietNote}.`, threatened() ? 'warn' : 'turn');
  }
  return showBanner(`${nameOf(opp)} is thinking…${quietNote}`, 'wait');
}

// What spectators read above the board: who is playing and what is going on, from no one's side.
function renderWatchBanner() {
  const b = state.seats.blue;
  const r = state.seats.red;
  if (state.invite && state.invite.from) return showBanner(`${state.invite.from} invites you to play.`, 'info');
  if (!b && !r) return showBanner(canSit() ? 'Waiting for players… The table is empty: click "Take a seat" to play.' : 'Waiting for players…', 'wait');
  if (!b || !r) {
    const seated = (b || r).name;
    return showBanner(canSit() ? `Waiting for players… ${seated} is at the table. Click "Take a seat" to play them.` : `Waiting for players… ${seated} is at the table.`, 'wait');
  }
  if (state.phase === 'over') {
    const why = reasonText();
    return showBanner(`${resultText()}${why ? ` ${why}.` : ''} All pieces are revealed.`, 'info');
  }
  const vs = `You're watching ${b.name} vs ${r.name}.`;
  const away = G2.find((c) => !state.seats[c].online);
  if (away) return showBanner(`${vs} ${nameOf(away)} disconnected; they can rejoin with the same link.`, 'warn');
  if (state.phase === 'setup') {
    const ready = G2.filter((c) => state.ready[c]);
    const note = ready.length === 1 ? `${nameOf(ready[0])} is ready.` : 'Both armies are deploying.';
    return showBanner(`${vs} ${note}`, 'wait');
  }
  if (state.drawOffer) return showBanner(`${vs} ${nameOf(state.drawOffer)} offers a draw.`, 'wait');
  return showBanner(`${vs} ${nameOf(state.turn)} to move.`, 'wait');
}

function legalTargets(from) {
  if (!from) return [];
  const out = [];
  for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const r = from[0] + dr;
    const c = from[1] + dc;
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS) continue;
    const u = unitAt(r, c);
    if (!mine(u)) out.push({ r, c, attack: Boolean(u) });
  }
  return out;
}

function renderLabels(flip) {
  const rows = $('rowLabels');
  const cols = $('colLabels');
  rows.innerHTML = '';
  cols.innerHTML = '';
  for (let d = 0; d < ROWS; d++) rows.append(el('span', '', String((flip ? ROWS - 1 - d : d) + 1)));
  for (let d = 0; d < COLS; d++) cols.append(el('span', '', COL_NAMES[flip ? d : COLS - 1 - d]));
}

function renderBoard() {
  const board = $('board');
  board.innerHTML = '';
  // your own rows are always at the bottom; spectators see blue's side unless they flip the board
  const side = state.you || (spectatorFlip ? 'red' : 'blue');
  const flip = side === 'blue';
  renderLabels(flip);
  const me = state.you;
  const setup = Boolean(me) && state.phase === 'setup' && !state.ready[me];
  const targets = me && state.phase === 'playing' && state.turn === me ? legalTargets(selectedSquare) : [];
  const last = state.phase !== 'setup' ? state.lastMove : null;
  const myBack = me ? BACK_ROW[enemy()] : null;
  const threat = threatened();

  for (let dr = 0; dr < ROWS; dr++) {
    const r = flip ? ROWS - 1 - dr : dr;
    for (let dc = 0; dc < COLS; dc++) {
      const c = flip ? dc : COLS - 1 - dc;
      const cell = el('button', `cell${(r + c) % 2 ? ' alt' : ''}`);
      cell.type = 'button';
      cell.dataset.r = r;
      cell.dataset.c = c;
      cell.setAttribute('aria-label', `${COL_NAMES[c]}${r + 1}`);
      if (me && state.phase === 'setup' && SETUP_ROWS[me].includes(r)) cell.classList.add('zone');
      else if (SETUP_ROWS.blue.includes(r)) cell.classList.add('home-blue');
      else if (SETUP_ROWS.red.includes(r)) cell.classList.add('home-red');
      if (dr === 4) cell.classList.add('front');
      if (last && last.from[0] === r && last.from[1] === c) cell.classList.add('last-from');
      if (last && last.to[0] === r && last.to[1] === c) cell.classList.add('last-to');
      if (selectedSquare && selectedSquare[0] === r && selectedSquare[1] === c) cell.classList.add('selected');
      const t = targets.find((x) => x.r === r && x.c === c);
      if (t) cell.classList.add(t.attack ? 'attackable' : 'movable');
      if (setup && (selectedTray || selectedSquare) && SETUP_ROWS[me].includes(r)) cell.classList.add('placeable');
      if (threat && r === myBack) cell.classList.add('threat');

      const u = unitAt(r, c);
      if (u) {
        cell.classList.add('occupied');
        cell.append(renderUnit(u));
      }
      cell.addEventListener('click', () => onCell(r, c));
      cell.addEventListener('dblclick', () => {
        const unit = unitAt(r, c);
        if (setup && mine(unit)) {
          selectedSquare = null;
          socket.emit('unplace', { pieceId: unit.id });
        }
      });
      board.append(cell);
    }
  }
}

function renderUnit(u) {
  const wrap = el('div', `unit ${u.color}${mine(u) ? ' mine' : ''}`);
  wrap.dataset.id = u.id;
  if (u.type) {
    const face = el('div', 'unit-face');
    const img = el('img', 'unit-image');
    pieceImg(img, u.type);
    img.alt = PIECES[u.type].label;
    img.draggable = false;
    face.append(img);
    wrap.append(face, el('span', 'rank-badge', PIECES[u.type].badge));
    wrap.title = PIECES[u.type].label;
    if (!mine(u)) wrap.classList.add('revealed');
  } else {
    wrap.classList.add('enemy'); // a tile back: an enemy piece, or (for spectators) any piece in battle
    wrap.innerHTML = EMBLEM;
    wrap.title = state.you ? 'Unknown enemy piece' : `Hidden ${u.color} piece`;
  }
  return wrap;
}

// Give the paused rank back if it still has pieces in the tray.
function restoreHold() {
  const type = resumeTray;
  resumeTray = null;
  if (type && state && state.units.some((x) => mine(x) && !x.pos && x.type === type)) selectedTray = type;
}

function onCell(r, c) {
  if (!state || !state.you) return; // spectators only watch
  const u = unitAt(r, c);

  if (state.phase === 'setup') {
    if (state.ready[state.you]) return toast('Click "Not ready" to change your setup');
    const inZone = SETUP_ROWS[state.you].includes(r);
    if (selectedTray && inZone && !mine(u)) {
      const piece = state.units.find((x) => mine(x) && !x.pos && x.type === selectedTray);
      if (piece) {
        socket.emit('place', { pieceId: piece.id, to: [r, c] });
        // hold the same rank while more of it are left (Privates), then the next rank in order
        selectedTray = nextHeldType(state.units.filter(mine), selectedTray);
      }
      return render();
    }
    if (selectedSquare && inZone) {
      const from = unitAt(selectedSquare[0], selectedSquare[1]);
      if (!(selectedSquare[0] === r && selectedSquare[1] === c) && from) socket.emit('place', { pieceId: from.id, to: [r, c] });
      selectedSquare = null;
      restoreHold();
      return render();
    }
    if (mine(u)) {
      Sound.play('select');
      // picking up a placed piece pauses the held rank; it comes back after the move, swap or deselect
      if (selectedTray) resumeTray = selectedTray;
      selectedSquare = [r, c];
      selectedTray = null;
      return render();
    }
    return;
  }

  if (state.phase !== 'playing') return;
  if (mine(u)) {
    const same = selectedSquare && selectedSquare[0] === r && selectedSquare[1] === c;
    selectedSquare = same ? null : [r, c];
    if (!same) Sound.play('select');
    return render();
  }
  if (!selectedSquare) return;
  if (state.turn !== state.you) {
    selectedSquare = null;
    render();
    return toast(`Wait for ${nameOf(enemy())} to move`);
  }
  const ok = legalTargets(selectedSquare).some((t) => t.r === r && t.c === c);
  if (!ok) {
    selectedSquare = null;
    return render();
  }
  socket.emit('move', { from: selectedSquare, to: [r, c] });
  selectedSquare = null;
}

function renderSide() {
  const setup = state.phase === 'setup';
  const watching = !state.you;
  const ready = !watching && state.ready[state.you];
  $('setupPanel').classList.toggle('hidden', !setup || watching);
  $('lossPanel').classList.toggle('hidden', setup);
  $('battleFeed').classList.toggle('hidden', setup);
  $('setupControls').classList.toggle('hidden', !setup || watching);
  $('playControls').classList.toggle('hidden', state.phase !== 'playing' || watching);
  $('overControls').classList.toggle('hidden', state.phase !== 'over' || watching);
  $('playerLoss').classList.toggle('hidden', watching);
  $('watchLoss').classList.toggle('hidden', !watching);

  if (watching) {
    if (!setup) renderWatchLosses();
    return;
  }
  if (setup) {
    const left = state.units.filter((u) => mine(u) && !u.pos).length;
    $('readyBtn').textContent = ready ? 'Not ready' : 'Ready';
    $('readyBtn').disabled = !ready && left > 0;
    $('randomBtn').disabled = ready;
    $('clearBtn').disabled = ready;
    renderTray();
  } else {
    const pips = $('enemyPips');
    pips.innerHTML = '';
    for (let i = 0; i < 21; i++) pips.append(el('span', `pip${i < state.enemyLost ? ' down' : ''}`));
    pips.title = `${state.enemyLost} of 21 enemy pieces eliminated`;
    const box = $('ownLost');
    box.innerHTML = '';
    if (!state.lost.length) box.append(el('p', 'hint', 'No losses yet.'));
    for (const type of ORDER) {
      const n = state.lost.filter((t) => t === type).length;
      if (!n) continue;
      const item = el('div', 'lost-item');
      item.title = PIECES[type].label;
      const img = el('img');
      pieceImg(img, type);
      img.alt = PIECES[type].label;
      item.append(img);
      if (n > 1) item.append(el('span', 'n', `×${n}`));
      box.append(item);
    }
  }

  if (state.phase === 'playing') {
    const offered = state.drawOffer === state.you;
    const incoming = state.drawOffer === enemy();
    $('drawBtn').textContent = incoming ? 'Accept draw' : offered ? 'Draw offered' : 'Offer draw';
    $('drawBtn').disabled = offered;
    $('declineBtn').classList.toggle('hidden', !incoming);
  }
  if (state.phase === 'over') {
    const me = state.rematch[state.you];
    const them = state.rematch[enemy()];
    $('rematchBtn').textContent = me ? 'Waiting…' : them ? 'Accept rematch' : 'Rematch';
    $('rematchBtn').disabled = me;
  }
}

// Spectators: how many pieces each army has lost (no ranks until the game is over).
function renderWatchLosses() {
  const lost = state.lostCount || { blue: 0, red: 0 };
  for (const c of G2) {
    $(`${c}LossTitle`).textContent = `${nameOf(c)} (${cap(c)}) losses`;
    const pips = $(`${c}LossPips`);
    pips.innerHTML = '';
    for (let i = 0; i < 21; i++) pips.append(el('span', `pip${i < lost[c] ? ' down' : ''}`));
    pips.title = `${lost[c]} of 21 ${c} pieces eliminated`;
    pips.setAttribute('aria-label', pips.title);
  }
}

// The buttons below the game controls: leave, find a new match, and for spectators flip and sit.
function renderRoomControls() {
  const watching = !state.you;
  const quick = state.kind === 'quick';
  const solo = state.kind !== 'private'; // quick matches and games against a bot: leaving the table leaves the room
  const calm = state.phase !== 'playing'; // the table can be left in setup or after the game
  const oppGone = !watching && !state.seats[enemy()];
  const show = {
    flipBtn: watching,
    sitBtn: watching && canSit(),
    findMatchBtn: !watching && quick && (state.phase === 'over' || oppGone),
    leaveTableBtn: !watching && !solo && calm,
    leaveRoomBtn: watching || calm
  };
  for (const [id, on] of Object.entries(show)) $(id).classList.toggle('hidden', !on);
  $('leaveRoomBtn').textContent = solo ? 'Lobby' : 'Leave room';
  $('flipBtn').setAttribute('aria-pressed', String(spectatorFlip));
  $('roomControls').classList.toggle('hidden', !Object.values(show).some(Boolean));
}

// "In this room": everyone with an online dot, guest and role tags, and Invite buttons for the seated player.
function renderRoom() {
  const panel = $('roomPanel');
  const quick = state.kind !== 'private'; // no room panel for quick matches or solo games
  const free = Boolean(state.you) && !state.seats[enemy()];
  const canInvite = !quick && free && state.phase !== 'playing';
  const pendingTo = state.invite && state.invite.to;
  const key = JSON.stringify([quick, state.members, canInvite, pendingTo || null, myName()]);
  if (key === roomKey) return;
  roomKey = key;
  panel.classList.toggle('hidden', quick);
  if (quick) return;

  // keep keyboard focus on the same Invite button across the rebuild
  const list = $('memberList');
  const active = document.activeElement;
  const focusName = list.contains(active) && active.dataset.name ? active.dataset.name : null;

  list.innerHTML = '';
  let refocus = null;
  for (const m of state.members) {
    const row = el('li', 'member-row');
    const dot = el('span', `dot ${m.online ? 'on' : ''}`);
    dot.title = m.online ? 'Online' : 'Offline';
    const name = el('span', 'member-name', m.name);
    name.title = m.name;
    row.append(dot, el('span', 'sr-only', m.online ? 'online, ' : 'offline, '), name);
    if (isMe(m.name)) row.append(el('span', 'you-tag', 'you'));
    if (m.guest) row.append(el('span', 'tag guest-tag', 'guest'));
    row.append(el('span', `tag role-tag role-${m.role}`, m.role === 'spectator' ? 'Watching' : cap(m.role)));
    if (canInvite && m.role === 'spectator' && m.online && !isMe(m.name)) {
      const invited = pendingTo && pendingTo.toLowerCase() === m.name.toLowerCase();
      const b = el('button', 'btn ghost small member-invite', invited ? 'Invited…' : 'Invite');
      b.type = 'button';
      b.dataset.name = m.name;
      // aria-disabled rather than disabled, so keyboard focus stays on the button after it is clicked
      b.setAttribute('aria-disabled', String(Boolean(pendingTo)));
      b.title = pendingTo ? 'Wait for the current invitation' : `Invite ${m.name} to take the free seat`;
      b.setAttribute('aria-label', invited ? `Invited ${m.name}` : `Invite ${m.name} to play`);
      b.addEventListener('click', () => {
        if (state && state.invite) return;
        socket.emit('invite', { username: m.name });
      });
      row.append(b);
      if (focusName === m.name) refocus = b;
    }
    list.append(row);
  }
  if (refocus) refocus.focus();
}

// The invited spectator's Accept / Decline dialog.
function renderInvite() {
  const dialog = $('inviteDialog');
  const inv = state.invite && state.invite.from ? state.invite : null;
  if (!inv || inviteAnswered) {
    if (dialog.open) dialog.close();
    return;
  }
  $('inviteText').textContent = `${inv.from} invites you to play.`;
  if (!dialog.open) {
    dialog.showModal();
    $('inviteAccept').focus();
  }
  tickInvite();
}

function tickInvite() {
  const inv = state && state.invite;
  if (!inv || !$('inviteDialog').open) return;
  const left = Math.max(0, Math.ceil((inv.expiresIn - (performance.now() - receivedAt)) / 1000));
  const text = left ? `This invitation expires in ${left} s.` : 'This invitation has expired.';
  if ($('inviteCountdown').textContent !== text) $('inviteCountdown').textContent = text;
}

function renderTray() {
  const tray = $('pieceTray');
  const focused = tray.contains(document.activeElement) ? document.activeElement.dataset.type : null;
  tray.innerHTML = '';
  const unplaced = state.units.filter((u) => mine(u) && !u.pos);
  if (!unplaced.length) {
    tray.append(el('p', 'hint', 'All 21 pieces deployed.'));
    return;
  }
  // Every rank keeps its place in the grid, so the tray never reflows under the pointer; a rank that is all
  // placed stays as a dimmed, disabled button. On screen the short code (COL, SGT…); the full name is spoken.
  for (const type of ORDER) {
    const n = unplaced.filter((u) => u.type === type).length;
    const held = selectedTray === type;
    const card = el('button', `piece-card${held ? ' selected' : ''}${n ? '' : ' empty'}`);
    card.type = 'button';
    card.dataset.type = type;
    card.disabled = !n;
    card.title = PIECES[type].label;
    // the spoken name starts with what is on screen (SGT ×1), so voice control can use it, then the full name
    card.setAttribute('aria-label', `${PIECES[type].badge} ×${n}, ${PIECES[type].label}, ${n ? `${n} to place` : 'all placed'}`);
    card.setAttribute('aria-pressed', String(held));
    const img = el('img', 'piece-image');
    pieceImg(img, type);
    img.alt = '';
    const meta = el('span', 'piece-meta');
    meta.append(el('span', 'piece-label', PIECES[type].badge), el('span', 'count', `×${n}`));
    card.append(img, meta);
    card.addEventListener('click', () => {
      selectedTray = selectedTray === type ? null : type;
      resumeTray = null;
      selectedSquare = null;
      Sound.play('select');
      render();
    });
    tray.append(card);
  }
  // The tray is rebuilt on every update: keep the keyboard on the rank it was on.
  if (focused) {
    const again = tray.querySelector(`[data-type="${focused}"]:not(:disabled)`) || tray.querySelector('button:not(:disabled)');
    if (again) again.focus({ preventScroll: true });
  }
}

function logClass(line) {
  if (/ wins|^Draw|^Game on/.test(line)) return 'big';
  if (!state.you) {
    // spectators: no "you" lines; colour by the player who acted
    const by = G2.find((c) => state.seats[c] && line.startsWith(`${state.seats[c].name} `));
    return by ? `by-${by}` : '';
  }
  if (/^Your .* won\.$|held and won|attacked .* and won/.test(line)) return 'won';
  if (/eliminated\.$|was eliminated/.test(line) && !/both/.test(line)) return 'lost';
  if (/both/.test(line)) return 'tie';
  if (/^You/.test(line)) return 'mine';
  return 'theirs';
}

function renderLog() {
  const log = $('log');
  log.innerHTML = '';
  for (const line of [...state.log].reverse()) log.append(el('li', logClass(line), line));
}

// ---------- who eats whom: the battle feed ----------
// The server sends every challenge with only the ranks this viewer may see: their own pieces, or all of them
// once the game is over (spectators see none before then). Outcomes are told from the viewer's side.

function battleOutcome(b) {
  if (b.result === 'both') return { text: 'both fell', cls: 'tie' };
  const attackerWon = b.result === 'attacker';
  const me = state.you;
  if (me && b.attacker.color === me) return attackerWon ? { text: 'won', cls: 'won' } : { text: 'lost', cls: 'lost' };
  if (me && b.defender.color === me) return attackerWon ? { text: 'fell', cls: 'lost' } : { text: 'held', cls: 'won' };
  return attackerWon ? { text: 'attacker won', cls: 'neutral' } : { text: 'defender held', cls: 'neutral' };
}

// The latest challenge, if it arrived with this update.
function newBattle(prev) {
  const last = (s) => (s.battles && s.battles.length ? s.battles[s.battles.length - 1] : null);
  const now = last(state);
  const before = last(prev);
  return now && (!before || before.n !== now.n) ? now : null;
}

// A small tile like the board's: the piece image when this viewer may know it, otherwise the tile back.
function battlePiece(side) {
  const box = el('div', 'bf-piece');
  const unit = el('div', `unit ${side.color}`);
  const who = state.you ? (side.color === state.you ? 'Your' : 'Enemy') : cap(side.color);
  if (side.type) {
    const face = el('div', 'unit-face');
    const img = el('img', 'unit-image');
    pieceImg(img, side.type);
    img.alt = `${who} ${PIECES[side.type].label}`;
    img.draggable = false;
    face.append(img);
    unit.append(face);
    box.title = img.alt;
  } else {
    unit.classList.add('enemy');
    unit.innerHTML = EMBLEM;
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', state.you ? 'unknown enemy piece' : `hidden ${side.color} piece`);
    box.title = state.you ? 'Unknown enemy piece' : `Hidden ${side.color} piece`;
  }
  box.append(unit);
  return box;
}

function battleItem(b) {
  const out = battleOutcome(b);
  const li = el('li', `battle-item out-${out.cls}`);
  const vs = el('span', 'bf-vs', '⚔');
  vs.setAttribute('aria-hidden', 'true');
  const text = el('div', 'bf-text');
  text.append(el('span', 'sr-only', ': '), el('span', 'bf-out', out.text), el('span', 'sr-only', ' at '), el('span', 'bf-at', b.at));
  li.append(battlePiece(b.attacker), vs, el('span', 'sr-only', ' attacked '), battlePiece(b.defender), text);
  return li;
}

function renderBattles() {
  const battles = state.battles || [];
  const key = JSON.stringify([state.role, battles]);
  if (key === battlesKey) return;
  battlesKey = key;
  const list = $('battleList');
  list.innerHTML = '';
  if (!battles.length) list.append(el('li', 'hint battle-empty', 'No challenges yet.'));
  for (const b of [...battles].reverse()) list.append(battleItem(b));
}

function renderChat() {
  const box = $('chat');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.innerHTML = '';
  if (!state.chat.length) box.append(el('p', 'hint', 'No messages yet.'));
  for (const m of state.chat) {
    const line = el('div', 'chat-line');
    line.append(el('strong', m.color || 'spectator', `${m.name}`));
    if (m.role === 'spectator') line.append(el('span', 'tag spectator-tag', 'spectator'));
    line.append(document.createTextNode(`: ${m.text}`));
    box.append(line);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ---------- clocks: the server keeps the real time; the browser just counts down between updates ----------

function formatClock(ms) {
  if (ms <= 0) return '0:00';
  if (ms < 10000) return (Math.floor(ms / 100) / 10).toFixed(1);
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

let lastTickSecond = null;
function tick() {
  if (queueing) renderQueue();
  if (!state) return;
  tickInvite();
  const elapsed = performance.now() - receivedAt;
  $('tcLabel').textContent = state.timeControl || '';

  // setup countdown
  const sc = $('setupClock');
  const setupTimed = state.phase === 'setup' && state.clock;
  sc.classList.toggle('hidden', !setupTimed);
  let beep = null;
  if (setupTimed) {
    if (state.setupLeft === null) {
      sc.textContent = 'Setup timer starts when both players are in';
      sc.classList.remove('low');
    } else {
      const left = Math.max(0, state.setupLeft - elapsed);
      sc.textContent = `Deploy · ${formatClock(left)}`;
      sc.classList.toggle('low', left < 15000);
      if (state.you && left > 0 && left < 10000 && !state.ready[state.you]) beep = Math.ceil(left / 1000);
    }
  }

  // game clocks
  if (state.clock) {
    for (const color of ['blue', 'red']) {
      const c = $(color === 'blue' ? 'playerBlue' : 'playerRed').querySelector('.clock');
      if (!c) continue;
      const running = state.clock.running === color;
      const left = Math.max(0, state.clock.remaining[color] - (running ? elapsed : 0));
      c.textContent = formatClock(left);
      c.className = `clock${running ? ' running' : ''}${left < 30000 ? ' low' : ''}${left < 10000 ? ' critical' : ''}${left <= 0 ? ' out' : ''}`;
      c.title = `${nameOf(color)}: ${formatClock(left)} left`;
      if (running && color === state.you && left > 0 && left < 10000) beep = Math.ceil(left / 1000);
    }
  }
  if (beep !== null && beep !== lastTickSecond) Sound.play('tick');
  lastTickSecond = beep;
}
setInterval(tick, 100);

let toastTimer = null;
function toast(message, kind = '', ms = 1700) {
  const t = $('toast');
  t.textContent = message;
  t.className = `toast visible ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, ms);
}

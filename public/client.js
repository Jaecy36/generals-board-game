/* global io, FX, Sound, Account */
const socket = io();

const ROWS = 8;
const COLS = 9;
const COL_NAMES = 'ABCDEFGHI';
const SETUP_ROWS = { blue: [0, 1, 2], red: [5, 6, 7] };
const BACK_ROW = { blue: 7, red: 0 };
const ORDER = ['general5', 'general4', 'general3', 'general2', 'general1', 'colonel', 'lt_colonel', 'major',
  'captain', 'lieutenant1', 'lieutenant2', 'sergeant', 'private', 'spy', 'flag'];

const PIECES = {
  general5: { label: '5★ General', badge: '5★', img: 'G5.png' },
  general4: { label: '4★ General', badge: '4★', img: 'G4.png' },
  general3: { label: '3★ General', badge: '3★', img: 'G3.png' },
  general2: { label: '2★ General', badge: '2★', img: 'G2.png' },
  general1: { label: '1★ General', badge: '1★', img: 'G1.png' },
  colonel: { label: 'Colonel', badge: 'COL', img: 'CL.png' },
  lt_colonel: { label: 'Lt. Colonel', badge: 'LTC', img: 'LtCol.png' },
  major: { label: 'Major', badge: 'MAJ', img: 'Major.png' },
  captain: { label: 'Captain', badge: 'CPT', img: 'CAPT.png' },
  lieutenant1: { label: '1st Lieutenant', badge: '1LT', img: '1LT.png' },
  lieutenant2: { label: '2nd Lieutenant', badge: '2LT', img: '2LT.png' },
  sergeant: { label: 'Sergeant', badge: 'SGT', img: 'SGT.png' },
  private: { label: 'Private', badge: 'PVT', img: 'PRVT.png' },
  spy: { label: 'Spy', badge: 'SPY', img: 'SPY.png' },
  flag: { label: 'Flag', badge: 'FLAG', img: 'FLAG.png' }
};
const imgSrc = (type) => `images/${PIECES[type].img}?v=2`;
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
let pendingJoin = null;
let receivedAt = 0; // performance.now() when the latest state arrived; clocks count down from here
let hoverRank = null; // rank row under the pointer in the "who beats whom" chart

// ---------- sound toggle ----------

function syncSoundBtn() {
  $('soundBtn').setAttribute('aria-pressed', String(!Sound.isMuted()));
  $('soundBtn').title = Sound.isMuted() ? 'Sound off' : 'Sound on';
}
$('soundBtn').addEventListener('click', () => {
  Sound.setMuted(!Sound.isMuted());
  syncSoundBtn();
  Sound.play('select');
});
syncSoundBtn();

// ---------- account & lobby ----------
// Seats belong to the signed-in user (account or guest), so a refresh or a second device gets the seat
// back by joining the same code. account.js owns sign-in; the socket must reconnect after any change so
// the server reads the new session cookie.

function lobbyStatus(text) {
  $('lobbyStatus').textContent = text;
}

// Create and Join need an identity: the server refuses them otherwise.
function syncLobbyLock() {
  const signedIn = Boolean(Account.user);
  $('createBtn').disabled = !signedIn;
  $('joinBtn').disabled = !signedIn;
  $('lockHint').classList.toggle('hidden', signedIn);
}

function needSignIn() {
  lobbyStatus('Sign in or play as a guest first.');
  (Account.user ? $('codeInput') : $('loginUser')).focus();
}

const gameInUrl = () => (new URLSearchParams(location.search).get('game') || '').trim().toUpperCase();

function returnToLobby() {
  state = null;
  selectedTray = null;
  selectedSquare = null;
  pendingJoin = null;
  const url = new URL(location.href);
  url.searchParams.delete('game');
  history.replaceState(null, '', url);
  delete document.body.dataset.color;
  document.title = 'Generals Online';
  $('game').classList.add('hidden');
  $('lobby').classList.remove('hidden');
  lobbyStatus('');
}

function onAccountChange(user) {
  if (!user && state) returnToLobby();
  lobbyStatus('');
  syncLobbyLock();
  socket.disconnect();
  socket.connect();
  loadLeaderboard();
}

const accountReady = Account.init(onAccountChange, { notify: (text, kind) => toast(text, kind) })
  .catch(() => null)
  .then(() => {
    syncLobbyLock();
    loadLeaderboard(); // the "you" row needs to know who is signed in
  });

// Time controls come from the server so the lobby always matches what it supports.
fetch('/api/time-controls').then((r) => r.json()).then(({ default: def, options }) => {
  const saved = localStorage.getItem('generals:tc');
  for (const o of options) $('tcSelect').append(new Option(o.label, o.id));
  $('tcSelect').value = options.some((o) => o.id === saved) ? saved : def;
}).catch(() => {});
$('tcSelect').addEventListener('change', () => localStorage.setItem('generals:tc', $('tcSelect').value));

$('createBtn').addEventListener('click', () => {
  if (!Account.user) return needSignIn();
  lobbyStatus('Creating game…');
  socket.emit('create', { timeControl: $('tcSelect').value });
});

function joinCode(code) {
  code = String(code || '').trim().toUpperCase();
  if (!code) return lobbyStatus('Type the game code your friend sent you.');
  if (!Account.user) return needSignIn();
  pendingJoin = code;
  lobbyStatus(`Joining ${code}…`);
  socket.emit('join', { code });
}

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
    if (code) lobbyStatus(`You've been invited to game ${code}. Sign in or play as a guest, then click Join.`);
    return;
  }
  if (state) return rejoin(state.code); // reconnecting after a dropped connection
  if (gameInUrl()) rejoin(gameInUrl());
});

socket.on('invited', ({ code }) => {
  if (state) returnToLobby();
  pendingJoin = null;
  $('codeInput').value = code;
  lobbyStatus(`You've been invited to game ${code}. Click Join.`);
});

socket.on('signedOut', (message) => {
  if (Account.user) return Account.signedOutByServer(message); // -> onAccountChange: lobby, fresh socket
  returnToLobby();
  socket.connect();
});

socket.on('joined', ({ code, color }) => {
  pendingJoin = null;
  lobbyStatus('');
  const url = new URL(location.href);
  url.searchParams.set('game', code);
  history.replaceState(null, '', url);
  $('lobby').classList.add('hidden');
  $('game').classList.remove('hidden');
  $('codeLabel').textContent = code;
  document.body.dataset.color = color;
});

socket.on('problem', (message) => {
  Sound.play('error');
  if (pendingJoin && state) returnToLobby(); // rejoining failed: that game is gone
  if (pendingJoin || !state) lobbyStatus(message);
  else toast(message, 'error');
  pendingJoin = null;
});

socket.on('disconnect', (reason) => {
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

$('leaveBtn').addEventListener('click', () => { location.href = location.pathname; });
$('rulesBtn').addEventListener('click', () => $('rulesDialog').showModal());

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
    img.src = imgSrc(type);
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

$('randomBtn').addEventListener('click', () => socket.emit('randomize'));
$('clearBtn').addEventListener('click', () => socket.emit('clear'));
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

// ---------- state updates: render, then animate and play sounds for what changed ----------

const sameMove = (a, b) => JSON.stringify(a) === JSON.stringify(b);

socket.on('state', (next) => {
  const prev = state;
  const before = prev ? FX.snapshot($('board')) : null;
  state = next;
  receivedAt = performance.now();
  if (state.phase !== 'setup') selectedTray = null;
  if (state.phase === 'over') selectedSquare = null;
  render();
  react(prev, before);
});

function react(prev, before) {
  if (!prev) return;
  const me = state.you;
  const newMove = state.lastMove && !sameMove(state.lastMove, prev.lastMove) && state.phase !== 'setup' ? state.lastMove : null;
  const startedBattle = prev.phase === 'setup' && state.phase === 'playing';
  const newGame = prev.phase === 'over' && state.phase === 'setup';
  const placedBefore = prev.units.filter((u) => u.color === me && u.pos).length;
  const placedNow = state.units.filter((u) => u.color === me && u.pos).length;
  const setupBurst = state.phase === 'setup' && Math.abs(placedNow - placedBefore) > 1;

  FX.animateBoard($('board'), newGame ? null : before, { move: newMove, you: me, setupBurst: setupBurst || startedBattle });

  // setup sounds
  if (state.phase === 'setup' && !newGame) {
    if (setupBurst) Sound.play('shuffle');
    else if (placedNow !== placedBefore || movedInSetup(prev)) Sound.play('place');
    if (state.ready[me] && !prev.ready[me]) Sound.play('select');
  }
  if (newGame) {
    Sound.play('shuffle');
    FX.title('Rematch', 'Set up your army', '');
  }

  // moves and challenges
  if (newMove) {
    if (newMove.challenge) {
      Sound.play('clash', 0.2);
      const mine = newMove.color === me;
      const res = newMove.challenge === 'both' ? 'tie' : (newMove.challenge === 'attacker') === mine ? 'won' : 'lost';
      Sound.play(res, 0.55);
    } else {
      Sound.play('move');
    }
  }

  if (startedBattle) {
    Sound.play('start');
    FX.title('Battle begins', `${nameOf(state.firstTurn)} moves first`);
    if (state.turn === me) Sound.play('turn', 1.6);
  } else if (state.phase === 'playing' && prev.phase === 'playing' && prev.turn !== state.turn && state.turn === me) {
    Sound.play('turn', newMove && newMove.challenge ? 1.1 : 0.45);
    toast('Your turn');
  }

  // game over
  if (prev.phase !== 'over' && state.phase === 'over') {
    const delay = newMove && newMove.challenge ? 900 : 300;
    setTimeout(() => {
      if (!state) return; // signed out and back in the lobby meanwhile
      const why = reasonText();
      if (state.winner === 'draw') {
        Sound.play('draw');
        FX.title('Draw', why, 'draw', true);
      } else if (state.winner === me) {
        Sound.play('victory');
        FX.title('Victory', why, 'win', true);
        FX.confetti([...FX.TEAM_COLORS[me], '#f0c76a', '#ffe39a', '#ffffff']);
      } else {
        Sound.play('defeat');
        FX.title('Defeat', why, 'lose', true);
      }
    }, delay);
  }

  // alerts
  const opp = enemy();
  if (state.drawOffer === opp && prev.drawOffer !== opp) Sound.play('alert');
  if (threatened() && !threatened(prev)) Sound.play('alert', 0.5);
  if (state.chat.length > prev.chat.length && state.chat[state.chat.length - 1].color !== me) Sound.play('chat');
  if (state.seats[opp] && !prev.seats[opp]) {
    Sound.play('alert');
    toast(`${state.seats[opp].name} joined`);
  }
}

function movedInSetup(prev) {
  const key = (s) => s.units.filter((u) => u.color === s.you && u.pos).map((u) => `${u.id}@${u.pos}`).sort().join();
  return key(prev) !== key(state);
}

function reasonText() {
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

const unitAt = (r, c, s = state) => s.units.find((u) => u.pos && u.pos[0] === r && u.pos[1] === c);
const mine = (u) => u && u.color === state.you;
const nameOf = (color) => (state.seats[color] && state.seats[color].name) || color[0].toUpperCase() + color.slice(1);
const enemy = () => (state.you === 'blue' ? 'red' : 'blue');
const threatened = (s = state) => s.phase === 'playing' && s.units.some((u) => u.color !== s.you && u.pos && u.pos[0] === BACK_ROW[u.color]);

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
  renderLog();
  renderChat();
  renderRankFocus();
  tick();
  const myTurn = state.phase === 'playing' && state.turn === state.you;
  $('boardWrapper').classList.toggle('my-turn', myTurn);
  $('boardWrapper').classList.toggle('lost', state.phase === 'over' && state.winner !== 'draw' && state.winner !== state.you);
  document.title = myTurn ? '● Your turn · Generals Online' : 'Generals Online';
}

function renderPlayers() {
  for (const color of ['blue', 'red']) {
    const box = $(color === 'blue' ? 'playerBlue' : 'playerRed');
    const seat = state.seats[color];
    box.innerHTML = '';
    if (state.clock) box.append(el('span', 'clock'));
    box.append(el('span', `dot ${seat && seat.online ? 'on' : ''}`), el('span', 'pname', seat ? seat.name : 'Waiting…'));
    if (color === state.you) box.append(el('span', 'you-tag', 'you'));
    if (state.phase === 'setup' && seat) box.append(el('span', `tag ${state.ready[color] ? 'ready' : ''}`, state.ready[color] ? 'ready' : 'deploying'));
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
  const opp = enemy();
  if (!state.seats[opp]) return showBanner('Waiting for your friend. Click "Copy invite link" and send it to them. You can deploy your army meanwhile.', 'info');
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
  const flip = state.you === 'blue'; // your own rows are always at the bottom
  renderLabels(flip);
  const setup = state.phase === 'setup' && !state.ready[state.you];
  const targets = state.phase === 'playing' && state.turn === state.you ? legalTargets(selectedSquare) : [];
  const last = state.phase !== 'setup' ? state.lastMove : null;
  const myBack = BACK_ROW[enemy()];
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
      if (state.phase === 'setup' && SETUP_ROWS[state.you].includes(r)) cell.classList.add('zone');
      else if (SETUP_ROWS.blue.includes(r)) cell.classList.add('home-blue');
      else if (SETUP_ROWS.red.includes(r)) cell.classList.add('home-red');
      if (dr === 4) cell.classList.add('front');
      if (last && last.from[0] === r && last.from[1] === c) cell.classList.add('last-from');
      if (last && last.to[0] === r && last.to[1] === c) cell.classList.add('last-to');
      if (selectedSquare && selectedSquare[0] === r && selectedSquare[1] === c) cell.classList.add('selected');
      const t = targets.find((x) => x.r === r && x.c === c);
      if (t) cell.classList.add(t.attack ? 'attackable' : 'movable');
      if (setup && (selectedTray || selectedSquare) && SETUP_ROWS[state.you].includes(r)) cell.classList.add('placeable');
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
    img.src = imgSrc(u.type);
    img.alt = PIECES[u.type].label;
    img.draggable = false;
    face.append(img);
    wrap.append(face, el('span', 'rank-badge', PIECES[u.type].badge));
    wrap.title = PIECES[u.type].label;
    if (!mine(u)) wrap.classList.add('revealed');
  } else {
    wrap.classList.add('enemy');
    wrap.innerHTML = EMBLEM;
    wrap.title = 'Unknown enemy piece';
  }
  return wrap;
}

function onCell(r, c) {
  if (!state) return;
  const u = unitAt(r, c);

  if (state.phase === 'setup') {
    if (state.ready[state.you]) return toast('Click "Not ready" to change your setup');
    const inZone = SETUP_ROWS[state.you].includes(r);
    if (selectedTray && inZone) {
      const piece = state.units.find((x) => mine(x) && !x.pos && x.type === selectedTray);
      if (piece) socket.emit('place', { pieceId: piece.id, to: [r, c] });
      // keep the same type selected while more of it are left (handy for Privates)
      const remaining = state.units.filter((x) => mine(x) && !x.pos && x.type === selectedTray).length;
      if (remaining <= 1) selectedTray = null;
      return;
    }
    if (selectedSquare && inZone) {
      const from = unitAt(selectedSquare[0], selectedSquare[1]);
      if (!(selectedSquare[0] === r && selectedSquare[1] === c) && from) socket.emit('place', { pieceId: from.id, to: [r, c] });
      selectedSquare = null;
      return render();
    }
    if (mine(u)) {
      Sound.play('select');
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
  const ready = state.ready[state.you];
  $('setupPanel').classList.toggle('hidden', !setup);
  $('lossPanel').classList.toggle('hidden', setup);
  $('setupControls').classList.toggle('hidden', !setup);
  $('playControls').classList.toggle('hidden', state.phase !== 'playing');
  $('overControls').classList.toggle('hidden', state.phase !== 'over');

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
      img.src = imgSrc(type);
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

function renderTray() {
  const tray = $('pieceTray');
  tray.innerHTML = '';
  const unplaced = state.units.filter((u) => mine(u) && !u.pos);
  if (!unplaced.length) {
    tray.append(el('p', 'hint', 'All 21 pieces deployed.'));
    return;
  }
  for (const type of ORDER) {
    const n = unplaced.filter((u) => u.type === type).length;
    if (!n) continue;
    const card = el('button', `piece-card${selectedTray === type ? ' selected' : ''}`);
    card.type = 'button';
    const img = el('img', 'piece-image');
    img.src = imgSrc(type);
    img.alt = '';
    card.append(img, el('span', 'piece-label', PIECES[type].label));
    if (n > 1) card.append(el('span', 'count', `×${n}`));
    card.addEventListener('click', () => {
      selectedTray = selectedTray === type ? null : type;
      selectedSquare = null;
      Sound.play('select');
      render();
    });
    tray.append(card);
  }
}

function logClass(line) {
  if (/ wins|^Draw|^Game on/.test(line)) return 'big';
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

function renderChat() {
  const box = $('chat');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.innerHTML = '';
  if (!state.chat.length) box.append(el('p', 'hint', 'No messages yet.'));
  for (const m of state.chat) {
    const line = el('div', 'chat-line');
    line.append(el('strong', m.color, `${m.name}: `), document.createTextNode(m.text));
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
  if (!state) return;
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
      if (left > 0 && left < 10000 && !state.ready[state.you]) beep = Math.ceil(left / 1000);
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
function toast(message, kind = '') {
  const t = $('toast');
  t.textContent = message;
  t.className = `toast visible ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 1700);
}

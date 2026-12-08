/* global io */
const socket = io();

const ROWS = 8;
const COLS = 9;
const COL_NAMES = 'ABCDEFGHI';
const SETUP_ROWS = { blue: [0, 1, 2], red: [5, 6, 7] };
const BACK_ROW = { blue: 7, red: 0 };
const ORDER = ['general5', 'general4', 'general3', 'general2', 'general1', 'colonel', 'lt_colonel', 'major',
  'captain', 'lieutenant1', 'lieutenant2', 'sergeant', 'private', 'spy', 'flag'];

const PIECES = {
  general5: { label: '5★ General', img: 'G5.png' },
  general4: { label: '4★ General', img: 'G4.png' },
  general3: { label: '3★ General', img: 'G3.png' },
  general2: { label: '2★ General', img: 'G2.png' },
  general1: { label: '1★ General', img: 'G1.png' },
  colonel: { label: 'Colonel', img: 'CL.png' },
  lt_colonel: { label: 'Lt. Colonel', img: 'LtCol.png' },
  major: { label: 'Major', img: 'Major.png' },
  captain: { label: 'Captain', img: 'CAPT.png' },
  lieutenant1: { label: '1st Lieutenant', img: '1LT.png' },
  lieutenant2: { label: '2nd Lieutenant', img: '2LT.png' },
  sergeant: { label: 'Sergeant', img: 'SGT.png' },
  private: { label: 'Private', img: 'PRVT.png' },
  spy: { label: 'Spy', img: 'SPY.png' },
  flag: { label: 'Flag', img: 'FLAG.png' }
};
const imgSrc = (type) => `images/${PIECES[type].img}?v=2`;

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

// ---------- identity & lobby ----------

const storedName = localStorage.getItem('generals:name') || '';
$('nameInput').value = storedName;
const myName = () => {
  const n = $('nameInput').value.trim().slice(0, 20);
  localStorage.setItem('generals:name', n);
  return n;
};
const tokenKey = (code) => `generals:token:${code}`;

function lobbyStatus(text) {
  $('lobbyStatus').textContent = text;
}

$('createBtn').addEventListener('click', () => {
  lobbyStatus('Creating game…');
  socket.emit('create', { name: myName() });
});

function joinCode(code) {
  code = String(code || '').trim().toUpperCase();
  if (!code) return lobbyStatus('Type the game code your friend sent you.');
  pendingJoin = code;
  lobbyStatus(`Joining ${code}…`);
  const token = sessionStorage.getItem(tokenKey(code)) || localStorage.getItem(tokenKey(code));
  socket.emit('join', { code, name: myName(), token });
}

$('joinBtn').addEventListener('click', () => joinCode($('codeInput').value));
$('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinCode($('codeInput').value); });

// Rejoin automatically: invite links carry ?game=CODE, and the token in localStorage gives you your seat back.
const urlCode = new URLSearchParams(location.search).get('game');
if (urlCode) {
  $('codeInput').value = urlCode.toUpperCase();
}

socket.on('connect', () => {
  if (state) return joinCode(state.code); // reconnecting after a dropped connection
  if (!urlCode) return;
  const code = urlCode.toUpperCase();
  if (sessionStorage.getItem(tokenKey(code)) || localStorage.getItem(tokenKey(code))) return joinCode(code); // rejoin
  // First visit from an invite link: let them type their name first.
  lobbyStatus(`You've been invited to game ${code}. Enter your name and click Join.`);
  $('nameInput').focus();
});

socket.on('joined', ({ code, color, token }) => {
  sessionStorage.setItem(tokenKey(code), token); // this tab
  localStorage.setItem(tokenKey(code), token); // survives closing the browser
  pendingJoin = null;
  const url = new URL(location.href);
  url.searchParams.set('game', code);
  history.replaceState(null, '', url);
  $('lobby').classList.add('hidden');
  $('game').classList.remove('hidden');
  $('codeLabel').textContent = code;
  document.body.dataset.color = color;
});

socket.on('problem', (message) => {
  if (pendingJoin || !state) lobbyStatus(message);
  else toast(message, 'error');
  pendingJoin = null;
});

socket.on('disconnect', () => {
  if (state) showBanner('Connection lost. Reconnecting…', 'warn');
});

$('copyLinkBtn').addEventListener('click', async () => {
  const link = `${location.origin}${location.pathname}?game=${state.code}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied. Send it to your friend!');
  } catch {
    prompt('Copy this invite link:', link);
  }
});

$('leaveBtn').addEventListener('click', () => {
  location.href = location.pathname;
});

$('rulesBtn').addEventListener('click', () => $('rulesDialog').showModal());

// ---------- actions ----------

$('randomBtn').addEventListener('click', () => socket.emit('randomize'));
$('clearBtn').addEventListener('click', () => socket.emit('clear'));
$('readyBtn').addEventListener('click', () => socket.emit('ready', { ready: !state.ready[state.you] }));
$('resignBtn').addEventListener('click', () => {
  if (confirm('Resign this game?')) socket.emit('resign');
});
$('drawBtn').addEventListener('click', () => socket.emit('offerDraw'));
$('declineBtn').addEventListener('click', () => socket.emit('declineDraw'));
$('rematchBtn').addEventListener('click', () => socket.emit('rematch'));
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim();
  if (text) socket.emit('chat', { text });
  $('chatInput').value = '';
});

// ---------- state ----------

socket.on('state', (next) => {
  const prev = state;
  state = next;
  if (state.phase !== 'setup') selectedTray = null;
  if (prev && prev.phase === 'playing' && state.phase === 'playing' && prev.turn !== state.turn && state.turn === state.you) {
    toast("Your turn");
  }
  if (prev && prev.phase === 'setup' && state.phase === 'playing') toast('Battle begins!');
  if (prev && prev.phase !== 'over' && state.phase === 'over') toast(resultText(), 'big');
  render();
});

const unitAt = (r, c) => state.units.find((u) => u.pos && u.pos[0] === r && u.pos[1] === c);
const mine = (u) => u && u.color === state.you;
const nameOf = (color) => (state.seats[color] && state.seats[color].name) || color[0].toUpperCase() + color.slice(1);
const enemy = () => (state.you === 'blue' ? 'red' : 'blue');

function resultText() {
  if (!state.winner) return '';
  if (state.winner === 'draw') return 'Draw.';
  return state.winner === state.you ? 'You win!' : `${nameOf(state.winner)} wins.`;
}

function render() {
  renderPlayers();
  renderBanner();
  renderBoard();
  renderSide();
  renderLog();
  renderChat();
  document.title = state.phase === 'playing' && state.turn === state.you ? '● Your turn · Generals Online' : 'Generals Online';
}

function renderPlayers() {
  for (const color of ['blue', 'red']) {
    const box = $(color === 'blue' ? 'playerBlue' : 'playerRed');
    const seat = state.seats[color];
    box.innerHTML = '';
    const dot = el('span', `dot ${seat && seat.online ? 'on' : ''}`);
    box.append(dot, el('span', 'pname', seat ? seat.name : 'Waiting for friend…'));
    if (color === state.you) box.append(el('span', 'you-tag', 'you'));
    if (state.phase === 'setup' && seat) box.append(el('span', 'tag', state.ready[color] ? 'ready' : 'setting up'));
    box.classList.toggle('active', state.phase === 'playing' && state.turn === color);
  }
  $('scoreLabel').textContent = `${state.score.blue} – ${state.score.red}${state.score.draw ? ` (${state.score.draw} draw)` : ''}`;
}

function showBanner(text, kind = '') {
  const b = $('banner');
  b.textContent = text;
  b.className = `banner ${kind}`;
}

function renderBanner() {
  const opp = enemy();
  if (!state.seats[opp]) return showBanner('Waiting for your friend to join. Click "Copy invite link" and send it to them. You can set up your army meanwhile.', 'info');
  if (state.seats[opp] && !state.seats[opp].online && state.phase !== 'over') {
    return showBanner(`${nameOf(opp)} disconnected. The game is saved; they can rejoin with the same link.`, 'warn');
  }
  if (state.phase === 'setup') {
    const left = state.units.filter((u) => mine(u) && !u.pos).length;
    if (state.ready[state.you]) return showBanner(`You're ready. Waiting for ${nameOf(opp)}…`, 'info');
    if (left) return showBanner(`Setup: place ${left} more piece${left === 1 ? '' : 's'} on your three rows (or click Random setup).`, 'info');
    return showBanner('All pieces placed. Click Ready when you are happy with your setup.', 'info');
  }
  if (state.phase === 'over') {
    const won = state.winner === state.you;
    return showBanner(`${resultText()} All pieces are now revealed.`, state.winner === 'draw' ? 'info' : won ? 'win' : 'lose');
  }
  if (state.drawOffer === opp) return showBanner(`${nameOf(opp)} offers a draw. Click "Accept draw" or "Decline draw".`, 'warn');
  if (state.myFlagPending) return showBanner('Your Flag is on the far side! Survive this turn and you win.', 'win');
  const threat = state.units.some((u) => u.color === opp && u.pos && u.pos[0] === BACK_ROW[opp]);
  const quietLeft = 100 - state.quietPlies;
  const quietNote = quietLeft <= 20 ? ` (${Math.ceil(quietLeft / 2)} moves each left before a draw)` : '';
  if (state.turn === state.you) {
    return showBanner(threat
      ? '⚠ Your move. An enemy piece is on your back row: if it is their Flag, deal with it now.'
      : `Your move${quietNote}.`, threat ? 'warn' : 'turn');
  }
  return showBanner(`${nameOf(opp)} is thinking…${quietNote}`);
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

function renderBoard() {
  const board = $('board');
  board.innerHTML = '';
  const flip = state.you === 'blue'; // your own rows are always at the bottom
  const setup = state.phase === 'setup' && !state.ready[state.you];
  const targets = state.phase === 'playing' && state.turn === state.you ? legalTargets(selectedSquare) : [];
  const last = state.lastMove;

  for (let dr = 0; dr < ROWS; dr++) {
    const r = flip ? ROWS - 1 - dr : dr;
    for (let dc = 0; dc < COLS; dc++) {
      const c = flip ? dc : COLS - 1 - dc;
      const cell = el('button', `cell ${(r + c) % 2 ? 'dark' : 'light'}`);
      cell.type = 'button';
      cell.dataset.r = r;
      cell.dataset.c = c;
      cell.setAttribute('aria-label', `${COL_NAMES[c]}${r + 1}`);
      if (SETUP_ROWS[state.you].includes(r) && state.phase === 'setup') cell.classList.add('zone');
      if (last && ((last.from[0] === r && last.from[1] === c) || (last.to[0] === r && last.to[1] === c))) cell.classList.add('last');
      if (selectedSquare && selectedSquare[0] === r && selectedSquare[1] === c) cell.classList.add('selected');
      const t = targets.find((x) => x.r === r && x.c === c);
      if (t) cell.classList.add(t.attack ? 'attackable' : 'movable');
      if (setup && (selectedTray || selectedSquare) && SETUP_ROWS[state.you].includes(r)) cell.classList.add('placeable');

      const u = unitAt(r, c);
      if (u) cell.append(renderUnit(u));
      if (dc === 0) cell.append(el('span', 'coord row', String(r + 1)));
      if (dr === ROWS - 1) cell.append(el('span', 'coord col', COL_NAMES[c]));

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
  const wrap = el('div', `unit ${u.color}`);
  if (u.type) {
    const img = el('img', 'unit-image');
    img.src = imgSrc(u.type);
    img.alt = PIECES[u.type].label;
    img.draggable = false;
    wrap.append(img, el('span', 'label', PIECES[u.type].label));
    wrap.title = PIECES[u.type].label;
    if (!mine(u)) wrap.classList.add('revealed');
  } else {
    wrap.classList.add('hidden-enemy');
    wrap.append(el('span', 'label', '?'));
    wrap.title = 'Unknown enemy piece';
  }
  return wrap;
}

function onCell(r, c) {
  if (!state) return;
  const u = unitAt(r, c);

  if (state.phase === 'setup') {
    if (state.ready[state.you]) return toast('Click "Not ready" to change your setup.');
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
      selectedSquare = [r, c];
      selectedTray = null;
      return render();
    }
    return;
  }

  if (state.phase !== 'playing') return;
  if (mine(u)) {
    selectedSquare = selectedSquare && selectedSquare[0] === r && selectedSquare[1] === c ? null : [r, c];
    return render();
  }
  if (!selectedSquare) return;
  if (state.turn !== state.you) {
    selectedSquare = null;
    render();
    return toast(`Wait for ${nameOf(enemy())} to move.`);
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
    $('enemyLost').textContent = `Enemy pieces eliminated: ${state.enemyLost} of 21`;
    const box = $('ownLost');
    box.innerHTML = '';
    if (!state.lost.length) box.append(el('p', 'hint', 'You have lost no pieces yet.'));
    for (const type of ORDER) {
      const n = state.lost.filter((t) => t === type).length;
      if (n) box.append(el('div', 'lost-item', `${PIECES[type].label}${n > 1 ? ` ×${n}` : ''}`));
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
    $('rematchBtn').textContent = me ? 'Waiting for rematch…' : them ? 'Accept rematch' : 'Rematch';
    $('rematchBtn').disabled = me;
  }
}

function renderTray() {
  const tray = $('pieceTray');
  tray.innerHTML = '';
  const unplaced = state.units.filter((u) => mine(u) && !u.pos);
  if (!unplaced.length) {
    tray.append(el('p', 'hint', 'All 21 pieces placed.'));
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
      render();
    });
    tray.append(card);
  }
}

function renderLog() {
  const log = $('log');
  log.innerHTML = '';
  for (const line of [...state.log].reverse()) log.append(el('li', '', line));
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

let toastTimer = null;
function toast(message, kind = '') {
  const t = $('toast');
  t.textContent = message;
  t.className = `turn-toast visible ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'turn-toast'; }, kind === 'big' ? 2600 : 1700);
}

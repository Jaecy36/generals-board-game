/* Who is signed in, and the controls for it: the lobby sign-in card, the header badge, the guest
   "Add password" dialog, the one-time "Change username" dialog and Sign out. The session is an HttpOnly cookie set by the server, so this file
   never sees a token: it only calls /api/auth/* and shows the answers. The server's own error text is
   always what the player reads. */
const Account = (() => {
  const $ = (id) => document.getElementById(id);
  const GUEST_SIGN_OUT = "You're a guest: signing out loses this name and its record unless you add a password first.";
  const OFFLINE = "Can't reach the server. Check your connection and try again.";
  const BUTTONS = ['loginBtn', 'registerBtn', 'guestBtn', 'addPwBtn', 'renameBtn', 'signOutBtn', 'upgradeSubmit', 'renameSubmit'];

  let user = null; // { username, guest, skin, canRename } or null
  let onChange = () => {};
  let notify = () => {};
  let onRename = () => {};

  const fromServer = (u) => (u ? { username: String(u.username), guest: Boolean(u.guest), skin: u.skin, canRename: Boolean(u.canRename) } : null);
  let busy = false;

  async function call(method, path, body) {
    let res;
    try {
      res = await fetch(`/api/auth/${path}`, {
        method,
        credentials: 'same-origin',
        headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
        body: method === 'POST' ? JSON.stringify(body || {}) : undefined
      });
    } catch {
      return { ok: false, status: 0, error: OFFLINE };
    }
    let data = {};
    try {
      data = await res.json();
    } catch {
      // not JSON (e.g. a proxy error page): fall through with the generic message
    }
    if (!res.ok) return { ok: false, status: res.status, error: data.error || 'Something went wrong. Try again.' };
    return { ok: true, status: res.status, data };
  }

  function setStatus(text, kind = '') {
    $('authStatus').textContent = text;
    $('authStatus').className = `status${kind ? ` ${kind}` : ''}`;
  }

  function setBusy(on) {
    busy = on;
    for (const id of BUTTONS) $(id).disabled = on;
  }

  function render() {
    const signedIn = Boolean(user);
    $('signinCard').classList.toggle('hidden', signedIn);
    $('signedInCard').classList.toggle('hidden', !signedIn);
    $('accountBox').classList.toggle('hidden', !signedIn);
    if (!signedIn) return;
    $('signedInName').textContent = user.username;
    $('userName').textContent = user.username;
    $('userBadge').title = `Signed in as ${user.username}${user.guest ? ' (guest)' : ''}`;
    for (const id of ['signedInGuest', 'userGuest', 'guestNote', 'addPwBtn']) $(id).classList.toggle('hidden', !user.guest);
    $('renameBtn').classList.toggle('hidden', !user.canRename);
  }

  // Changes who is signed in and tells client.js (which reconnects its socket so the server sees the cookie).
  // how tells skins.js which skin wins: 'new' account, 'login' to an existing one, 'same' account, 'signout'.
  function setUser(next, how) {
    user = fromServer(next);
    if (typeof Skins !== 'undefined') Skins.fromUser(user, user ? how : 'signout');
    render();
    onChange(user);
  }

  async function signIn(path, body) {
    if (busy) return;
    setBusy(true);
    setStatus(path === 'login' ? 'Signing in…' : path === 'register' ? 'Creating your account…' : 'Joining as a guest…');
    const res = await call('POST', path, body);
    setBusy(false);
    if (!res.ok) {
      setStatus(res.error, 'error');
      return;
    }
    $('loginPass').value = '';
    setStatus('');
    setUser(res.data.user, path === 'login' ? 'login' : 'new');
  }

  const credentials = () => ({ username: $('loginUser').value, password: $('loginPass').value });

  async function signOut() {
    if (!user || busy) return;
    if (user.guest && !confirm(`${GUEST_SIGN_OUT}\n\nSign out anyway?`)) return;
    setBusy(true);
    const res = await call('POST', 'logout', {});
    setBusy(false);
    if (!res.ok) {
      notify(res.error, 'error');
      return;
    }
    setUser(null);
    setStatus('Signed out.'); // after the card is shown, so screen readers announce it
  }

  // The server ended this session (signed out elsewhere, password reset, guest released).
  function signedOutByServer(message) {
    if (!user) return;
    for (const id of ['upgradeDialog', 'renameDialog']) if ($(id).open) $(id).close();
    setUser(null);
    setStatus(message || "You've been signed out.", 'error');
  }

  // ---------- add a password (guests) ----------

  function openUpgrade() {
    if (!user || !user.guest) return;
    $('upgradeName').textContent = user.username;
    $('upgradeUser').value = user.username;
    $('upgradePass').value = '';
    $('upgradeConfirm').value = '';
    $('upgradeError').textContent = '';
    $('upgradeDialog').showModal();
    $('upgradePass').focus();
  }

  async function submitUpgrade(e) {
    e.preventDefault();
    if (busy) return;
    const password = $('upgradePass').value;
    if (password !== $('upgradeConfirm').value) {
      $('upgradeError').textContent = "The two passwords don't match.";
      $('upgradeConfirm').focus();
      return;
    }
    setBusy(true);
    $('upgradeError').textContent = '';
    const res = await call('POST', 'upgrade', { password });
    setBusy(false);
    if (!res.ok) {
      if (res.status === 401) { // the session is gone: show the sign-in card again
        $('upgradeDialog').close();
        signedOutByServer(res.error);
        return;
      }
      $('upgradeError').textContent = res.error;
      $('upgradePass').focus();
      return;
    }
    $('upgradeDialog').close();
    setUser(res.data.user, 'same');
    notify('Password added. Sign in with it on any device.');
  }

  // ---------- change username (once) ----------

  function openRename() {
    if (!user || !user.canRename) return;
    $('renameCurrent').textContent = user.username;
    $('renameInput').value = '';
    $('renameError').textContent = '';
    $('renameDialog').showModal();
    $('renameInput').focus();
  }

  async function submitRename(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    $('renameError').textContent = '';
    const res = await call('POST', 'rename', { username: $('renameInput').value });
    setBusy(false);
    if (!res.ok) {
      if (res.status === 401) { // the session is gone: show the sign-in card again
        $('renameDialog').close();
        signedOutByServer(res.error);
        return;
      }
      if (res.status === 403) { // already used (in another tab or device): the button goes
        user.canRename = false;
        render();
      }
      $('renameError').textContent = res.error;
      $('renameInput').focus();
      return;
    }
    // Same account, same socket (the server renames it in every room), so no reconnect: just show the name.
    user = fromServer(res.data.user);
    render();
    $('renameDialog').close();
    $('signOutBtn').focus(); // the Change username button that opened the dialog is gone now
    notify(`You're now ${user.username}.`);
    onRename(user);
  }

  // ---------- start ----------

  // Wires the controls and asks the server who this browser is. Resolves once that is known.
  async function init(changeHandler, options = {}) {
    onChange = changeHandler || onChange;
    notify = options.notify || notify;
    onRename = options.onRename || onRename;

    $('loginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      signIn('login', credentials());
    });
    $('registerBtn').addEventListener('click', () => signIn('register', credentials()));
    $('guestForm').addEventListener('submit', (e) => {
      e.preventDefault();
      signIn('guest', { username: $('guestName').value });
    });
    $('signOutBtn').addEventListener('click', signOut);
    $('addPwBtn').addEventListener('click', openUpgrade);
    $('upgradeForm').addEventListener('submit', submitUpgrade);
    $('upgradeCancel').addEventListener('click', () => $('upgradeDialog').close());
    $('renameBtn').addEventListener('click', openRename);
    $('renameForm').addEventListener('submit', submitRename);
    $('renameCancel').addEventListener('click', () => $('renameDialog').close());

    const res = await call('GET', 'me');
    user = res.ok ? fromServer(res.data.user) : null;
    if (typeof Skins !== 'undefined') Skins.fromUser(user, 'me');
    if (!res.ok && res.status !== 401) setStatus("Couldn't check your sign-in. Reload the page to try again.", 'error');
    render();
    return user;
  }

  return {
    get user() { return user; },
    init,
    signOut,
    signedOutByServer
  };
})();

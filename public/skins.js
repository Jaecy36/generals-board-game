/* Skins: how this page looks to you, and only to you. A skin is a `data-skin` attribute on <body> (mirrored on
   <html> so the page background can follow it) plus that skin's block in skins.css. Nothing here is sent to
   other players; the choice is kept in localStorage and, when signed in, on the account (POST /api/auth/skin).
   This file is loaded at the very top of <body>, so the stored skin is applied before anything is drawn. */
const Skins = (() => {
  const KEY = 'generals:skin';
  // A skin picked while signed out is carried into the account at the next sign-in instead of being replaced.
  const PENDING = 'generals:skinPending';
  const SAVE_FAILED = "Couldn't save your skin; it's kept on this device.";

  const list = [
    { id: 'command', label: 'Command', blurb: 'Night command table: dark steel and brass.' },
    { id: 'field', label: 'Field Manual', blurb: 'Printed field manual: paper, ink and cardboard counters.' },
    { id: 'keep', label: 'Keep', blurb: 'A medieval keep: oak, parchment and heraldry.' }
  ];
  const FONTS = {
    field: 'https://fonts.googleapis.com/css2?family=Archivo+Black&family=Archivo+Narrow:wght@500;600;700&family=Courier+Prime:wght@400;700&display=swap',
    keep: 'https://fonts.googleapis.com/css2?family=Cinzel:wght@500;700&family=IM+Fell+English:ital@0;1&display=swap'
  };
  const THEME = { command: '#0a0e13', field: '#efe7d4', keep: '#2b1d12' };

  const known = (id) => list.some((s) => s.id === id);
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode: this page only */ } },
    remove(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } }
  };

  function loadFonts(id) {
    const href = FONTS[id];
    if (!href || document.querySelector(`link[data-skin-fonts="${id}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.skinFonts = id;
    document.head.append(link);
  }

  const signedIn = () => typeof Account !== 'undefined' && Boolean(Account.user);

  function notify(text) {
    if (typeof toast === 'function') toast(text, 'error', 3500); // client.js
  }

  async function saveToAccount(id) {
    try {
      const res = await fetch('/api/auth/skin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skin: id })
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      notify(SAVE_FAILED);
    }
  }

  const current = () => (known(document.body.dataset.skin) ? document.body.dataset.skin : 'command');

  /** Equips a skin on this page. save: also remember it on the account (when signed in). */
  function apply(id, { save = false } = {}) {
    if (!known(id)) id = 'command';
    document.body.dataset.skin = id;
    document.documentElement.dataset.skin = id;
    loadFonts(id);
    store.set(KEY, id);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME[id]);
    syncMenu();
    if (save) {
      if (signedIn()) {
        store.remove(PENDING);
        saveToAccount(id);
      } else {
        store.set(PENDING, '1');
      }
    }
    return id;
  }

  /** Called with the signed-in user (from /me or a sign-in): their saved skin wins, unless one was picked while signed out. */
  function fromUser(user) {
    if (!user) return current();
    if (store.get(PENDING)) {
      store.remove(PENDING);
      return apply(current(), { save: true });
    }
    return apply(known(user.skin) ? user.skin : 'command');
  }

  // ---------- the header menu ----------

  let btn = null;
  let menu = null;
  const items = () => (menu ? [...menu.querySelectorAll('[role="menuitemradio"]')] : []);

  function syncMenu() {
    const on = document.body.dataset.skin;
    for (const item of items()) item.setAttribute('aria-checked', String(item.dataset.skin === on));
  }

  const isOpen = () => Boolean(menu && !menu.hidden);

  function open(focusWhich = 'current') {
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    const all = items();
    const start = focusWhich === 'last' ? all[all.length - 1] : all.find((i) => i.dataset.skin === current()) || all[0];
    start.focus();
  }

  function close(returnFocus = true) {
    if (!isOpen()) return;
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (returnFocus) btn.focus();
  }

  function choose(id) {
    apply(id, { save: true });
    close();
  }

  function buildMenu() {
    btn = document.getElementById('skinBtn');
    menu = document.getElementById('skinMenu');
    if (!btn || !menu) return;
    for (const s of list) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'skin-item';
      item.setAttribute('role', 'menuitemradio');
      item.tabIndex = -1;
      item.dataset.skin = s.id;
      const check = document.createElement('span');
      check.className = 'skin-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      const name = document.createElement('span');
      name.className = 'skin-name';
      name.textContent = s.label;
      const blurb = document.createElement('span');
      blurb.className = 'skin-blurb';
      blurb.textContent = s.blurb;
      item.append(check, name, blurb);
      item.addEventListener('click', () => choose(s.id));
      menu.append(item);
    }
    syncMenu();

    btn.addEventListener('click', () => (isOpen() ? close() : open()));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        open(e.key === 'ArrowUp' ? 'last' : 'current');
      }
    });
    menu.addEventListener('keydown', (e) => {
      const all = items();
      const i = all.indexOf(document.activeElement);
      let next = null;
      if (e.key === 'ArrowDown') next = all[(i + 1) % all.length];
      else if (e.key === 'ArrowUp') next = all[(i - 1 + all.length) % all.length];
      else if (e.key === 'Home') next = all[0];
      else if (e.key === 'End') next = all[all.length - 1];
      else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // the menu takes this Escape, not the page
        close();
        return;
      } else if (e.key === 'Tab') {
        close(false);
        return;
      } else if ((e.key === 'Enter' || e.key === ' ') && i >= 0) {
        e.preventDefault();
        choose(all[i].dataset.skin);
        return;
      }
      if (next) {
        e.preventDefault();
        next.focus();
      }
    });
    document.addEventListener('click', (e) => {
      if (isOpen() && !e.target.closest('.skin-wrap')) close(false);
    });
  }

  // Applied now, before the page is drawn: the last skin used on this device.
  apply(store.get(KEY));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildMenu);
  else buildMenu();

  return { list, current, apply, fromUser };
})();

/* Skins: how this page looks to you, and only to you. A skin is a `data-skin` attribute on <body> (mirrored on
   <html> so the page background can follow it) plus that skin's block in skins.css. Nothing here is sent to
   other players; the choice is kept in localStorage and, when signed in (guests too), on the account
   (POST /api/auth/skin). A tiny script in <head> already put the stored skin on <html>; this file is loaded at
   the very top of <body>, so the body has it too before anything is drawn. */
const Skins = (() => {
  const KEY = 'generals:skin';
  // Set when saving to the account failed: the next sign-in check retries with this device's skin instead of
  // taking the account's (older) one.
  const DIRTY = 'generals:skinDirty';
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

  // A pick made before the page knew whether you are signed in (during the /me round trip). If /me then says you
  // are, that pick is your latest choice and is saved rather than replaced by the account's skin.
  let unsavedPick = false;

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
      if (current() === id) store.remove(DIRTY); // a later pick may still be on its way
    } catch {
      store.set(DIRTY, '1');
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
    document.dispatchEvent(new CustomEvent('skinchange', { detail: id })); // pieces.js redraws the piece faces
    if (save) {
      if (signedIn()) {
        unsavedPick = false;
        saveToAccount(id);
      } else {
        unsavedPick = true;
      }
    }
    return id;
  }

  /**
   * Called by account.js whenever who is signed in changes.
   * how: 'new'   a new account (Create account, Play as guest): it takes this device's skin and saves it;
   *      'login' signing in to an existing account: the account's saved skin;
   *      'me'    the sign-in check on page load: the account's saved skin, unless you picked one meanwhile;
   *      'same'  the same account again (Add password): no change;
   *      'signout' (user null): this device's skin stays.
   * In every case a skin whose save failed earlier (DIRTY) is retried instead of being replaced.
   */
  function fromUser(user, how = 'login') {
    const pickedMeanwhile = unsavedPick;
    unsavedPick = false;
    if (!user) {
      if (how === 'signout') store.remove(DIRTY); // that failed save belonged to the account just left
      return current(); // signed out: keep this device's skin
    }
    if (how === 'new' || store.get(DIRTY) || (how === 'me' && pickedMeanwhile)) return apply(current(), { save: true });
    if (how === 'same') return current();
    return apply(known(user.skin) ? user.skin : 'command');
  }

  // ---------- the menu: one popover, opened from the header button or the one in the battle view ----------
  // The popover moves into the wrapper of the button that opened it, so in browser fullscreen (only #game is
  // drawn) it is inside #game.

  let menu = null;
  let triggers = [];
  let active = null; // the button that opened the menu
  let spaceOn = null; // the item Space went down on: it is chosen on keyup, so the keyup can't reopen the menu
  const items = () => (menu ? [...menu.querySelectorAll('[role="menuitemradio"]')] : []);

  function syncMenu() {
    const on = document.body.dataset.skin;
    for (const item of items()) item.setAttribute('aria-checked', String(item.dataset.skin === on));
  }

  const isOpen = () => Boolean(menu && !menu.hidden);

  function open(btn, focusWhich = 'current') {
    if (isOpen()) close(false);
    active = btn;
    btn.parentElement.append(menu);
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    const all = items();
    const start = focusWhich === 'last' ? all[all.length - 1] : all.find((i) => i.dataset.skin === current()) || all[0];
    start.focus();
  }

  function close(returnFocus = true) {
    if (!isOpen()) return;
    menu.hidden = true;
    spaceOn = null;
    const btn = active;
    active = null;
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      if (returnFocus) btn.focus();
    }
  }

  function choose(id) {
    apply(id, { save: true });
    close();
  }

  function wireTrigger(btn) {
    btn.addEventListener('click', () => (isOpen() && active === btn ? close() : open(btn)));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        open(btn, e.key === 'ArrowUp' ? 'last' : 'current');
      }
    });
    // Tabbing (or clicking) to something outside this button and the menu closes it. A null relatedTarget
    // (a click on nothing focusable, or Safari not focusing buttons on click) is left to the click handler.
    btn.parentElement.addEventListener('focusout', (e) => {
      if (isOpen() && active === btn && e.relatedTarget && !btn.parentElement.contains(e.relatedTarget)) close(false);
    });
  }

  function buildMenu() {
    menu = document.getElementById('skinMenu');
    triggers = ['skinBtn', 'skinBtnFocus'].map((id) => document.getElementById(id)).filter(Boolean);
    if (!menu || !triggers.length) return;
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
    triggers.forEach(wireTrigger);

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
        e.stopPropagation(); // the menu takes this Escape, not the page (it would leave the battle view)
        close();
        return;
      } else if (e.key === 'Tab') {
        close(false);
        return;
      } else if (e.key === 'Enter' && i >= 0) {
        e.preventDefault(); // no native click as well
        choose(all[i].dataset.skin);
        return;
      } else if (e.key === ' ' && i >= 0) {
        e.preventDefault();
        spaceOn = all[i];
        return;
      }
      if (next) {
        e.preventDefault();
        spaceOn = null;
        next.focus();
      }
    });
    menu.addEventListener('keyup', (e) => {
      if (e.key !== ' ') return;
      e.preventDefault(); // no native click from this keyup
      const item = spaceOn;
      spaceOn = null;
      if (item && item === document.activeElement) choose(item.dataset.skin);
    });
    document.addEventListener('click', (e) => {
      if (isOpen() && !e.target.closest('.skin-wrap')) close(false);
    });
    // Entering or leaving the battle view (or browser fullscreen) moves things around: close the menu.
    let focusMode = document.body.classList.contains('focus-mode');
    new MutationObserver(() => {
      const now = document.body.classList.contains('focus-mode');
      if (now !== focusMode) {
        focusMode = now;
        close(false);
      }
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    document.addEventListener('fullscreenchange', () => close(false));
  }

  // Applied now, before the page is drawn: the last skin used on this device.
  apply(store.get(KEY));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildMenu);
  else buildMenu();

  return { list, current, apply, fromUser };
})();

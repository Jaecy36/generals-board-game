const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: ioClient } = require('socket.io-client');
const { fileStore } = require('../store');
const { RateLimiter } = require('../auth');
const { createServer } = require('../server');

const roomy = () => ({
  loginLimiter: new RateLimiter({ limit: 1000, windowMs: 60 * 1000 }),
  signupLimiter: new RateLimiter({ limit: 1000, windowMs: 60 * 1000 })
});

// One server + store; closed (with every socket) in `after` so `npm test` exits cleanly.
async function startServer(limits, timeControls, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generals-server-'));
  const store = fileStore(dir);
  await store.init();
  const srv = createServer({ store, env: {}, limits, timeControls, ...extra });
  const port = await srv.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const sockets = [];

  async function request(method, p, body, cookie) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const setCookie = res.headers.get('set-cookie');
    let json = null;
    try { json = await res.json(); } catch { /* no body */ }
    const m = setCookie && /gsid=([^;]*)/.exec(setCookie);
    return { status: res.status, json, setCookie, cookie: m && m[1] ? `gsid=${m[1]}` : null };
  }
  const post = (p, body, cookie) => request('POST', p, body, cookie);
  const get = (p, cookie) => request('GET', p, undefined, cookie);

  function connect(cookie) {
    const s = ioClient(base, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: cookie ? { cookie } : {}
    });
    sockets.push(s);
    s.on('layouts', (list) => { s.lastLayouts = list; }); // kept so a test never misses the one sent on connect
    return new Promise((resolve, reject) => {
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });
  }

  async function close() {
    for (const s of sockets) s.close();
    await srv.close();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { srv, store, post, get, connect, close };
}

// Resolves with the next `event` on socket `s`, or rejects after `ms`.
function next(s, event, ms = 2000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
    s.once(event, (data) => { clearTimeout(t); resolve(data); });
  });
}

// Waits until `pred(state)` holds for a `state` event on `s`.
function stateWhere(s, pred, ms = 2000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { s.off('state', on); reject(new Error('timed out waiting for state')); }, ms);
    function on(st) {
      if (pred(st)) { clearTimeout(t); s.off('state', on); resolve(st); }
    }
    s.on('state', on);
  });
}

const quiet = (ms = 150) => new Promise((r) => setTimeout(r, ms));

module.exports = { roomy, startServer, next, stateWhere, quiet };

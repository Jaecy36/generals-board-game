'use strict';
// HTTP sign-in routes (mounted at /api/auth) and the cookie -> user lookup shared with the sockets.
// Passwords are never logged or echoed. Sessions: the browser holds a random token in an HttpOnly cookie;
// the store keeps only its SHA-256 hash.
const express = require('express');
const A = require('./auth');

const WRONG = 'Wrong username or password.';
const USED = "You've already changed your username once.";

// Unknown users (and guests, who have no password) still cost one scrypt run, so the response time
// doesn't tell anyone which usernames exist. Made once, on first use.
let dummyHash = null;
const getDummyHash = () => (dummyHash ||= A.hashPassword(A.newToken()));

const SKINS = ['command', 'field', 'keep'];

const publicUser = (u) => ({ username: u.username, guest: u.guest, skin: u.skin || 'command', canRename: !u.renamedAt });

// Reads the session cookie. Returns { user, tokenHash, token, session } or null (no cookie, unknown or
// expired session, or a user who no longer exists).
async function userFromCookie(store, cookieHeader) {
  const token = A.parseCookies(cookieHeader)[A.COOKIE_NAME];
  if (!token) return null;
  const tokenHash = A.hashToken(token);
  const session = await store.getSession(tokenHash);
  if (!session) return null;
  const user = await store.getUser(session.userId);
  if (!user) return null;
  return { user, tokenHash, token, session };
}

// Sliding expiry: a session last renewed more than a day ago gets 30 more days. Returns true if renewed.
async function renewIfDue(store, found, now = Date.now()) {
  if (now - found.session.renewedAt.getTime() <= A.RENEW_AFTER_MS) return false;
  await store.renewSession(found.tokenHash, new Date(now + A.SESSION_MS), new Date(now));
  return true;
}

function tooMany(res, ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  res.set('Retry-After', String(Math.ceil(ms / 1000)));
  return res.status(429).json({ error: `Too many attempts, try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
}

// onRename(user) is called after a user changes their name, so the game server can update the rooms they are in.
function accountRoutes(store, { loginLimiter, signupLimiter }, { onRename = () => {} } = {}) {
  const router = express.Router();

  // JSON only: with SameSite=Lax this keeps cross-site forms from posting here with the cookie.
  router.use((req, res, next) => {
    if (req.method === 'POST' && !req.is('application/json')) return res.status(415).json({ error: 'Send JSON.' });
    next();
  });
  router.use(express.json({ limit: '10kb' }));

  const body = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

  async function signIn(req, res, user) {
    const token = A.newToken();
    await store.createSession(A.hashToken(token), user.id, new Date(Date.now() + A.SESSION_MS));
    res.set('Set-Cookie', A.sessionCookie(token, { secure: req.secure }));
    res.json({ user: publicUser(user) });
  }

  // Creates an account (with a password) or a guest (without one). Counts against the sign-up limit.
  // Validation is synchronous; the attempt is counted before the first await so parallel requests
  // can't all slip past the limit, and taken back if the name turns out to be taken.
  async function createUser(req, res, password) {
    const wait = signupLimiter.retryAfter(req.ip);
    if (wait) return tooMany(res, wait);
    const name = A.cleanUsername(body(req).username);
    if (name.error) return res.status(400).json({ error: name.error });
    if (password !== undefined) {
      const problem = A.checkPassword(password);
      if (problem) return res.status(400).json({ error: problem });
    }
    signupLimiter.hit(req.ip);
    const passwordHash = password !== undefined ? await A.hashPassword(password) : null;
    const user = await store.createUser({ username: name.username, passwordHash });
    if (!user) {
      signupLimiter.undo(req.ip);
      return res.status(409).json({ error: 'That username is taken.' });
    }
    return signIn(req, res, user);
  }

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

  router.post('/register', wrap((req, res) => {
    const pw = body(req).password;
    return createUser(req, res, typeof pw === 'string' ? pw : null);
  }));

  router.post('/guest', wrap((req, res) => createUser(req, res, undefined)));

  router.post('/login', wrap(async (req, res) => {
    const { username, password } = body(req);
    const raw = typeof username === 'string' ? username.trim() : '';
    const ipKey = `ip:${req.ip}`;
    const nameKey = `user:${A.usernameKey(raw)}`;
    const wait = Math.max(loginLimiter.retryAfter(ipKey), loginLimiter.retryAfter(nameKey));
    if (wait) return tooMany(res, wait);
    // Count the attempt as a failure before the first await, so parallel guesses can't all pass the
    // check above; a success takes it back.
    loginLimiter.hit(ipKey);
    loginLimiter.hit(nameKey);

    const user = raw && raw.length <= 20 ? await store.getUserByName(raw) : null;
    const pwOk = typeof password === 'string' && password.length <= 200;
    const stored = user && user.passwordHash;
    const match = await A.verifyPassword(pwOk ? password : '', stored || (await getDummyHash()));
    if (!match || !stored || !pwOk) return res.status(401).json({ error: WRONG });
    loginLimiter.undo(ipKey);
    loginLimiter.reset(nameKey);
    return signIn(req, res, user);
  }));

  router.post('/upgrade', wrap(async (req, res) => {
    const found = await userFromCookie(store, req.headers.cookie);
    if (!found) return res.status(401).json({ error: 'Sign in first.' });
    if (!found.user.guest) return res.status(400).json({ error: 'You already have a password.' });
    const problem = A.checkPassword(body(req).password);
    if (problem) return res.status(400).json({ error: problem });
    await store.setPassword(found.user.id, await A.hashPassword(body(req).password));
    res.json({ user: publicUser({ ...found.user, guest: false }) });
  }));

  router.post('/skin', wrap(async (req, res) => {
    const found = await userFromCookie(store, req.headers.cookie);
    if (!found) return res.status(401).json({ error: 'Sign in first.' });
    const { skin } = body(req);
    if (typeof skin !== 'string' || !SKINS.includes(skin)) return res.status(400).json({ error: 'Unknown skin.' });
    await store.setSkin(found.user.id, skin);
    res.json({ user: publicUser({ ...found.user, skin }) });
  }));

  // The one change of username. Same rules as a new name; counts against the sign-up limit like a new user:
  // the name is checked synchronously and the attempt counted before the first await, so parallel requests
  // can't all slip past the limit, and the count is taken back if the name is taken. Your own name, spelled
  // exactly the same, is refused without using up the change (a change of letter case is a real change).
  // The log line names the user id only.
  router.post('/rename', wrap(async (req, res) => {
    const wait = signupLimiter.retryAfter(req.ip);
    if (wait) return tooMany(res, wait);
    const name = A.cleanUsername(body(req).username);
    if (name.error) return res.status(400).json({ error: name.error });
    signupLimiter.hit(req.ip);
    const found = await userFromCookie(store, req.headers.cookie);
    if (!found) return res.status(401).json({ error: 'Sign in first.' });
    if (found.user.renamedAt) return res.status(403).json({ error: USED });
    if (name.username === found.user.username) return res.status(400).json({ error: "That's already your username." });
    const result = await store.renameUser(found.user.id, name.username);
    if (!result) return res.status(401).json({ error: 'Sign in first.' });
    if (result.used) return res.status(403).json({ error: USED });
    if (result.taken) {
      signupLimiter.undo(req.ip);
      return res.status(409).json({ error: 'That username is taken.' });
    }
    console.log(`User ${result.user.id} changed their username.`);
    try {
      onRename(result.user);
    } catch (e) {
      console.error('Could not update rooms after a rename:', e.message);
    }
    res.json({ user: publicUser(result.user) });
  }));

  router.post('/logout', wrap(async (req, res) => {
    const token = A.parseCookies(req.headers.cookie)[A.COOKIE_NAME];
    if (token) await store.deleteSession(A.hashToken(token));
    res.set('Set-Cookie', A.clearSessionCookie({ secure: req.secure }));
    res.json({ ok: true });
  }));

  router.get('/me', wrap(async (req, res) => {
    const found = await userFromCookie(store, req.headers.cookie);
    if (!found) {
      if (A.parseCookies(req.headers.cookie)[A.COOKIE_NAME]) {
        res.set('Set-Cookie', A.clearSessionCookie({ secure: req.secure }));
      }
      return res.status(401).json({ error: 'Not signed in.' });
    }
    if (await renewIfDue(store, found)) res.set('Set-Cookie', A.sessionCookie(found.token, { secure: req.secure }));
    res.json({ user: publicUser(found.user) });
  }));

  // Bad JSON, a body over the limit, or a storage failure: answer in JSON, never with a stack trace.
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Bad request.' });
    console.error('Sign-in request failed:', err && err.message);
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  });

  return router;
}

module.exports = { SKINS, accountRoutes, userFromCookie, renewIfDue };

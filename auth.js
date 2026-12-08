'use strict';
// Pure helpers for sign-in: validation, password hashing, session tokens, cookies, rate limiting.
const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);
const N = 16384, R = 8, P = 1, KEYLEN = 64, SALT_BYTES = 16;
const SESSION_MS = 30 * 24 * 3600 * 1000;
const RENEW_AFTER_MS = 24 * 3600 * 1000;
const COOKIE_NAME = 'gsid';

function cleanUsername(raw) {
  if (typeof raw !== 'string') return { error: 'Enter a username.' };
  const username = raw.trim();
  if (username.length < 3 || username.length > 20) return { error: 'Username must be 3 to 20 characters.' };
  if (!/^[A-Za-z0-9_-]{3,20}$/.test(username)) return { error: 'Username can only use letters, numbers, - and _.' };
  return { username };
}

function usernameKey(name) {
  return String(name).toLowerCase();
}

function checkPassword(pw) {
  if (typeof pw !== 'string') return 'Enter a password.';
  if (pw.length < 8) return 'Password must be at least 8 characters.';
  if (pw.length > 200) return 'Password must be at most 200 characters.';
  return null;
}

function derive(pw, salt) {
  return scrypt(pw, salt, KEYLEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
}

async function hashPassword(pw) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = await derive(pw, salt);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function verifyPassword(pw, stored) {
  if (typeof pw !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  if (Number(parts[1]) !== N || Number(parts[2]) !== R || Number(parts[3]) !== P) return false;
  try {
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    if (!salt.length || expected.length !== KEYLEN) return false;
    const actual = await derive(pw, salt);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    let v = part.slice(i + 1).trim();
    try { v = decodeURIComponent(v); } catch { /* keep raw */ }
    out[k] = v;
  }
  return out;
}

function cookieString(value, maxAgeSec, secure) {
  return `${COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

function sessionCookie(token, { secure } = {}) {
  return cookieString(token, SESSION_MS / 1000, secure);
}

function clearSessionCookie({ secure } = {}) {
  return cookieString('', 0, secure);
}

class RateLimiter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }
  _prune(key, now) {
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (arr.length) this.hits.set(key, arr); else this.hits.delete(key);
    return arr;
  }
  hit(key, now = Date.now()) {
    const arr = this._prune(key, now);
    arr.push(now);
    this.hits.set(key, arr);
  }
  retryAfter(key, now = Date.now()) {
    const arr = this._prune(key, now);
    if (arr.length < this.limit) return 0;
    return Math.max(1, arr[arr.length - this.limit] + this.windowMs - now);
  }
  // Takes back the most recent hit (an attempt counted up front that turned out not to count).
  undo(key) {
    const arr = this.hits.get(key);
    if (!arr) return;
    arr.pop();
    if (!arr.length) this.hits.delete(key);
  }
  reset(key) {
    this.hits.delete(key);
  }
}

module.exports = {
  cleanUsername, usernameKey, checkPassword, hashPassword, verifyPassword,
  newToken, hashToken, parseCookies, sessionCookie, clearSessionCookie,
  SESSION_MS, RENEW_AFTER_MS, COOKIE_NAME, RateLimiter,
};

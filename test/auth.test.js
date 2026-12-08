const test = require('node:test');
const assert = require('node:assert');
const auth = require('../auth');

test('cleanUsername', () => {
  assert.deepStrictEqual(auth.cleanUsername('  Alex '), { username: 'Alex' });
  for (const bad of ['al', 'a'.repeat(21), 'Al ex', 'Álex', '', null]) {
    assert.ok(auth.cleanUsername(bad).error, String(bad));
  }
  assert.strictEqual(auth.usernameKey('Alex_1'), 'alex_1');
});

test('checkPassword', () => {
  assert.strictEqual(typeof auth.checkPassword('1234567'), 'string');
  assert.strictEqual(auth.checkPassword('12345678'), null);
  assert.strictEqual(typeof auth.checkPassword('a'.repeat(201)), 'string');
  assert.strictEqual(typeof auth.checkPassword(12345678), 'string');
});

test('hash and verify', async () => {
  const h = await auth.hashPassword('correct horse');
  assert.ok(h.startsWith('scrypt$16384$8$1$'));
  assert.strictEqual(await auth.verifyPassword('correct horse', h), true);
  assert.strictEqual(await auth.verifyPassword('wrong', h), false);
  assert.notStrictEqual(h, await auth.hashPassword('correct horse'));
  assert.strictEqual(await auth.verifyPassword('x', null), false);
  assert.strictEqual(await auth.verifyPassword('x', 'garbage'), false);
});

test('tokens', () => {
  const t = auth.newToken();
  assert.match(t, /^[A-Za-z0-9_-]{43}$/);
  assert.match(auth.hashToken(t), /^[0-9a-f]{64}$/);
  assert.strictEqual(auth.hashToken(t), auth.hashToken(t));
});

test('cookies', () => {
  assert.deepStrictEqual(auth.parseCookies('a=1; gsid=abc'), { a: '1', gsid: 'abc' });
  assert.deepStrictEqual(auth.parseCookies(undefined), {});
  const c = auth.sessionCookie('t', { secure: true });
  for (const s of ['gsid=t', 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=2592000', 'Secure']) assert.ok(c.includes(s), s);
  assert.ok(!auth.sessionCookie('t', { secure: false }).includes('Secure'));
  assert.ok(auth.clearSessionCookie({ secure: false }).includes('Max-Age=0'));
});

test('RateLimiter', () => {
  const r = new auth.RateLimiter({ limit: 2, windowMs: 1000 });
  assert.strictEqual(r.retryAfter('k', 0), 0);
  r.hit('k', 0); r.hit('k', 10);
  assert.ok(r.retryAfter('k', 20) > 0);
  assert.strictEqual(r.retryAfter('k', 1001), 0);
  r.hit('k', 2000); r.hit('k', 2001);
  assert.ok(r.retryAfter('k', 2002) > 0);
  r.reset('k');
  assert.strictEqual(r.retryAfter('k', 2002), 0);
  r.hit('k', 3000); r.hit('k', 3001);
  r.undo('k');
  assert.strictEqual(r.retryAfter('k', 3002), 0);
  r.undo('k'); r.undo('k'); r.undo('missing');
  assert.strictEqual(r.retryAfter('k', 3002), 0);
});

'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { startServer, client } = require('./helpers');

// Reads the tables directly, the way someone with a copy of the database would.
const rawQuery = (sql) => require('../server/db').query(sql, []);

let srv;
// This file checks behaviour, not limits (ratelimit.test.js does that), so allow more requests.
process.env.RATE_LIMIT_SCALE = '50';
before(async () => { srv = await startServer({ registration: 'open' }); });
after(async () => { await srv.close(); });

const PW = 'correct horse battery';

test('security headers are set on pages', async () => {
  const res = await fetch(srv.base + '/');
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.match(res.headers.get('permissions-policy'), /camera=\(self\)/);
});

test('API rejects unauthenticated access', async () => {
  const c = client(srv.base);
  assert.equal((await c.req('GET', '/api/codes')).status, 401);
  assert.equal((await c.req('GET', '/api/auth/me')).status, 401);
  assert.equal((await c.req('POST', '/api/codes', { body: { code: 'ABCDEF' } })).status, 401);
});

test('registration validates input', async () => {
  const c = client(srv.base);
  const bad = [
    [{ username: 'ab', password: PW }, 'username'],
    [{ username: 'bad name!', password: PW }, 'username'],
    [{ username: '<script>', password: PW }, 'username'],
    [{ username: "admin'--", password: PW }, 'username'],
    [{ username: 'a'.repeat(33), password: PW }, 'username'],
    [{ username: 'alice', password: 'short' }, 'password'],
    [{ username: 'alice', password: 'password123' }, 'password'],
    [{ username: 'alice', password: 'x'.repeat(129) }, 'password'],
    [{ username: 'alice', password: 'aaaaaaaaaaaa' }, 'password'],
    [{ username: 'alice', password: 'alice-is-great-1' }, 'password'],
    [{ username: 'alice', password: PW, admin: true }, null],
    [{ username: ['alice'], password: PW }, 'username'],
    [{ username: 'alice', password: { $gt: '' } }, 'password'],
  ];
  for (const [body, field] of bad) {
    const r = await c.req('POST', '/api/auth/register', { body });
    assert.equal(r.status, 400, JSON.stringify(body));
    if (field) assert.ok(r.data.fields[field], `expected error on ${field} for ${JSON.stringify(body)}`);
  }
});

test('requests must be JSON, well-formed and small', async () => {
  const c = client(srv.base);
  let r = await c.req('POST', '/api/auth/login', { raw: 'username=a&password=b', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 415);
  r = await c.req('POST', '/api/auth/login', { raw: 'username=a', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(r.status, 415);
  r = await c.req('POST', '/api/auth/login', { raw: '{"username":', headers: { 'Content-Type': 'application/json' } });
  assert.equal(r.status, 400);
  r = await c.req('POST', '/api/auth/login', { raw: JSON.stringify({ username: 'a', password: 'x'.repeat(20000) }), headers: { 'Content-Type': 'application/json' } });
  assert.equal(r.status, 413);
});

test('cross-site requests are blocked by the origin check', async () => {
  const c = client(srv.base);
  let r = await c.req('POST', '/api/auth/register', { body: { username: 'mallory', password: PW }, origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  r = await c.req('POST', '/api/auth/register', { body: { username: 'mallory', password: PW }, origin: null });
  assert.equal(r.status, 403);
});

let alice, aliceCodeId;

test('register sets a secure session cookie', async () => {
  alice = client(srv.base);
  const r = await alice.req('POST', '/api/auth/register', { body: { username: 'Alice', password: PW } });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.username, 'alice');
  assert.match(r.setCookie, /HttpOnly/i);
  assert.match(r.setCookie, /SameSite=Strict/i);
  assert.match(r.setCookie, /Path=\//);
  assert.ok(r.data.csrfToken);
  const me = await alice.req('GET', '/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.username, 'alice');
});

test('usernames are unique regardless of case', async () => {
  const r = await client(srv.base).req('POST', '/api/auth/register', { body: { username: 'ALICE', password: PW } });
  assert.equal(r.status, 409);
});

test('writes require the CSRF token', async () => {
  let r = await alice.req('POST', '/api/codes', { body: { code: 'NLQ3KZN594' }, csrf: false });
  assert.equal(r.status, 403);
  r = await alice.req('POST', '/api/codes', { body: { code: 'NLQ3KZN594' }, csrf: false, headers: { 'X-CSRF-Token': 'forged-token' } });
  assert.equal(r.status, 403);
});

test('codes are validated and normalised', async () => {
  let r = await alice.req('POST', '/api/codes', { body: { code: ' nlq3-kzn594 ', note: 'Red\u0000 pack‮  \n Saturday' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.code.code, 'NLQ3KZN594');
  assert.equal(r.data.code.note, 'Red pack Saturday');
  aliceCodeId = r.data.code.id;

  r = await alice.req('POST', '/api/codes', { body: { code: 'NLQ3KZN594' } });
  assert.equal(r.status, 409);

  for (const code of ['<script>alert(1)</script>', "' OR 1=1 --", 'ABC', 'A'.repeat(33), 'ÄBCDEF', 123456, null]) {
    r = await alice.req('POST', '/api/codes', { body: { code } });
    assert.equal(r.status, 400, String(code));
  }
  r = await alice.req('POST', '/api/codes', { body: { code: 'GOODCODE1', note: 'n'.repeat(81) } });
  assert.equal(r.status, 400);
  r = await alice.req('POST', '/api/codes', { body: { code: 'GOODCODE1', createdAt: Date.now() + 10 * 86400000 } });
  assert.equal(r.status, 400);
  r = await alice.req('POST', '/api/codes', { body: { code: 'GOODCODE1', userId: 'someone-else' } });
  assert.equal(r.status, 400);

  // HTML in notes is stored as plain text (the page renders it with textContent)
  r = await alice.req('POST', '/api/codes', { body: { code: 'XSSNOTE1', note: '<img src=x onerror=alert(1)>' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.code.note, '<img src=x onerror=alert(1)>');
});

test('codes are encrypted in the database', async () => {
  const rows = await rawQuery('SELECT * FROM codes');
  assert.ok(rows.length >= 2);
  for (const row of rows) {
    assert.ok(!Buffer.from(row.code_enc).toString('latin1').includes('NLQ3KZN594'));
    assert.ok(!Buffer.from(row.code_enc).toString('latin1').includes('XSSNOTE1'));
  }
});

test('users cannot read or change each other’s codes', async () => {
  const bob = client(srv.base);
  assert.equal((await bob.req('POST', '/api/auth/register', { body: { username: 'bob', password: PW } })).status, 201);
  const list = await bob.req('GET', '/api/codes');
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.codes, []);
  assert.equal((await bob.req('PATCH', '/api/codes/' + aliceCodeId, { body: { used: true } })).status, 404);
  assert.equal((await bob.req('DELETE', '/api/codes/' + aliceCodeId)).status, 404);
  // Bob can save the same code: duplicates are per user
  assert.equal((await bob.req('POST', '/api/codes', { body: { code: 'NLQ3KZN594' } })).status, 201);
  // Bob's CSRF token doesn't work with Alice's session
  const r = await alice.req('POST', '/api/codes', { body: { code: 'ZZZZ9999' }, csrf: false, headers: { 'X-CSRF-Token': bob.csrf } });
  assert.equal(r.status, 403);
});

test('update and delete validate ids and fields', async () => {
  assert.equal((await alice.req('PATCH', '/api/codes/not-a-uuid', { body: { used: true } })).status, 400);
  assert.equal((await alice.req('PATCH', '/api/codes/' + aliceCodeId, { body: {} })).status, 400);
  assert.equal((await alice.req('PATCH', '/api/codes/' + aliceCodeId, { body: { used: 'yes' } })).status, 400);
  let r = await alice.req('PATCH', '/api/codes/' + aliceCodeId, { body: { used: true, note: 'done' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.code.used, true);
  assert.equal(r.data.code.note, 'done');
  r = await alice.req('GET', '/api/codes');
  assert.equal(r.data.codes.find(c => c.id === aliceCodeId).used, true);
});

test('import is validated and capped', async () => {
  let r = await alice.req('POST', '/api/codes/import', { body: { codes: Array.from({ length: 1001 }, (_, i) => ({ code: 'IMP' + String(i).padStart(5, '0') })) } });
  assert.equal(r.status, 400);
  r = await alice.req('POST', '/api/codes/import', { body: { codes: [{ code: 'IMPORT0001' }, { code: 'IMPORT0002', used: true }, { code: 'NLQ3KZN594' }] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { added: 2, skipped: 1 });
  r = await alice.req('POST', '/api/codes/import', { body: { codes: [{ code: 'bad!' }] } });
  assert.equal(r.status, 400);
});

test('login: generic errors, fresh session, logout revokes it', async () => {
  const c = client(srv.base);
  const wrong = await c.req('POST', '/api/auth/login', { body: { username: 'alice', password: 'wrong password!' } });
  const nobody = await c.req('POST', '/api/auth/login', { body: { username: 'nobody', password: 'wrong password!' } });
  assert.equal(wrong.status, 401);
  assert.equal(nobody.status, 401);
  assert.equal(wrong.data.error, nobody.data.error);

  const ok = await c.req('POST', '/api/auth/login', { body: { username: 'ALICE', password: PW } });
  assert.equal(ok.status, 200);
  const stolen = c.cookie;
  assert.notEqual(stolen, alice.cookie);
  assert.equal((await c.req('POST', '/api/auth/logout')).status, 200);
  assert.equal((await c.req('GET', '/api/codes', { cookie: stolen })).status, 401);
});

test('tampered or garbage session cookies are rejected', async () => {
  const c = client(srv.base);
  const name = alice.cookie.split('=')[0];
  const value = alice.cookie.split('=')[1];
  const flipped = value.slice(0, -1) + (value.endsWith('A') ? 'B' : 'A');
  for (const ck of [`${name}=${flipped}`, `${name}=../../etc/passwd`, `${name}=' OR '1'='1`, `${name}=${'x'.repeat(5000)}`]) {
    assert.equal((await c.req('GET', '/api/codes', { cookie: ck })).status, 401);
  }
});

test('changing password signs out other sessions', async () => {
  const other = client(srv.base);
  assert.equal((await other.req('POST', '/api/auth/login', { body: { username: 'alice', password: PW } })).status, 200);
  let r = await alice.req('POST', '/api/auth/password', { body: { currentPassword: 'not it at all', newPassword: 'a brand new passphrase' } });
  assert.equal(r.status, 401);
  r = await alice.req('POST', '/api/auth/password', { body: { currentPassword: PW, newPassword: 'short' } });
  assert.equal(r.status, 400);
  r = await alice.req('POST', '/api/auth/password', { body: { currentPassword: PW, newPassword: 'a brand new passphrase' } });
  assert.equal(r.status, 200);
  assert.equal((await other.req('GET', '/api/codes')).status, 401);
  assert.equal((await alice.req('GET', '/api/codes')).status, 200);
  assert.equal((await client(srv.base).req('POST', '/api/auth/login', { body: { username: 'alice', password: PW } })).status, 401);
});

test('a temporary password must be changed before using the app', async () => {
  const { q } = require('../server/db');
  const { hashPassword } = require('../server/crypto');
  const temp = 'temporary pass 123';
  await q.insertUser(require('crypto').randomUUID(), 'invitee', await hashPassword(temp), Date.now(), true);
  const c = client(srv.base);
  let r = await c.req('POST', '/api/auth/login', { body: { username: 'invitee', password: temp } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.mustChangePassword, true);
  assert.equal((await c.req('GET', '/api/auth/me')).data.user.mustChangePassword, true);
  assert.equal((await c.req('GET', '/api/codes')).status, 403);
  r = await c.req('POST', '/api/auth/password', { body: { currentPassword: temp, newPassword: temp } });
  assert.equal(r.status, 400, 'keeping the temporary password is not a change');
  assert.ok(r.data.fields.newPassword);
  r = await c.req('POST', '/api/auth/password', { body: { currentPassword: temp, newPassword: 'my own passphrase' } });
  assert.equal(r.status, 200);
  assert.equal((await c.req('GET', '/api/auth/me')).data.user.mustChangePassword, false);
  assert.equal((await c.req('GET', '/api/codes')).status, 200);
});

test('deleting the account removes everything', async () => {
  let r = await alice.req('POST', '/api/auth/delete-account', { body: { password: 'wrong one here' } });
  assert.equal(r.status, 401);
  const cookie = alice.cookie;
  r = await alice.req('POST', '/api/auth/delete-account', { body: { password: 'a brand new passphrase' } });
  assert.equal(r.status, 200);
  assert.equal((await alice.req('GET', '/api/codes', { cookie })).status, 401);
  const [users] = await rawQuery("SELECT COUNT(*) AS n FROM users WHERE username = 'alice'");
  const [codes] = await rawQuery('SELECT COUNT(*) AS n FROM codes WHERE user_id NOT IN (SELECT id FROM users)');
  const [sessions] = await rawQuery('SELECT COUNT(*) AS n FROM sessions WHERE user_id NOT IN (SELECT id FROM users)');
  assert.equal(Number(users.n), 0);
  assert.equal(Number(codes.n), 0, 'no codes left behind');
  assert.equal(Number(sessions.n), 0, 'no sessions left behind');
});

test('unknown routes and files are not exposed', async () => {
  for (const p of ['/api/nope', '/../server/config.js', '/server/config.js', '/data/packscanner.db', '/.env', '/package.json', '/%2e%2e/package.json']) {
    const res = await fetch(srv.base + p);
    assert.equal(res.status, 404, p);
  }
});

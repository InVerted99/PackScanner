'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { generateKeyPair, SignJWT } = require('jose');
const { startServer, client } = require('./helpers');

let srv;
// This file checks behaviour, not limits (ratelimit.test.js does that), so allow more requests.
process.env.RATE_LIMIT_SCALE = '50';
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

// Reads the tables directly, the way someone with a copy of the database would.
const rawQuery = (sql, params = []) => srv.db.query(sql, params);

test('security headers are set on pages, and the CSP allows only Supabase as an extra origin', async () => {
  const res = await fetch(srv.base + '/');
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, new RegExp(`connect-src 'self' ${process.env.SUPABASE_URL.replace(/[.]/g, '\\.')}(;|$)`));
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.match(res.headers.get('permissions-policy'), /camera=\(self\)/);
});

test('the page gets the public Supabase settings, and nothing secret', async () => {
  const r = await client(srv.base).req('GET', '/api/config');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { supabaseUrl: process.env.SUPABASE_URL, supabaseAnonKey: 'test-anon-key' });
});

test('API rejects requests without a valid Supabase token', async () => {
  const c = client(srv.base);
  assert.equal((await c.req('GET', '/api/codes')).status, 401);
  assert.equal((await c.req('POST', '/api/codes', { body: { code: 'ABCDEF' } })).status, 401);

  const good = await srv.signIn();
  const [h, p, s] = good.token.split('.');
  const otherKey = (await generateKeyPair('ES256')).privateKey;
  const forged = await srv.signIn({ key: otherKey });
  const wrongIssuer = await srv.signIn({ issuer: 'https://evil.example/auth/v1' });
  const expired = await srv.signIn({ expiresIn: '-1m' });
  const hmac = await new SignJWT({ role: 'authenticated', session_id: good.session })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(good.id).setAudience('authenticated')
    .setIssuer(process.env.SUPABASE_URL + '/auth/v1').setExpirationTime('1h').sign(Buffer.from('test-anon-key'));
  const none = Buffer.from('{"alg":"none"}').toString('base64url') + '.' + p + '.';
  const tampered = h + '.' + Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: crypto.randomUUID() })).toString('base64url') + '.' + s;

  for (const [name, token] of [['forged signature', forged.token], ['wrong issuer', wrongIssuer.token], ['expired', expired.token],
    ['HS256 signed with the public key', hmac], ['alg none', none], ['tampered subject', tampered], ['garbage', 'x'.repeat(5000)]]) {
    assert.equal((await c.req('GET', '/api/codes', { auth: token })).status, 401, name);
  }
  assert.equal((await c.req('GET', '/api/codes', { auth: good.token })).status, 200);
});

test('signing out (or signing out everywhere) and deleting the account end access at once', async () => {
  const u = await srv.signIn();
  const c = client(srv.base, u.token);
  assert.equal((await c.req('GET', '/api/codes')).status, 200);
  await rawQuery('DELETE FROM auth.sessions WHERE id = $1', [u.session]);
  assert.equal((await c.req('GET', '/api/codes')).status, 401, 'token outlives its session');

  const v = await srv.signIn();
  const cv = client(srv.base, v.token);
  assert.equal((await cv.req('POST', '/api/codes', { body: { code: 'GONE0001' } })).status, 201);
  await rawQuery('DELETE FROM auth.users WHERE id = $1', [v.id]); // e.g. deleted in Flashtastic
  assert.equal((await cv.req('GET', '/api/codes')).status, 401);
  const [left] = await rawQuery('SELECT COUNT(*) AS n FROM packscanner.codes WHERE user_id = $1', [v.id]);
  assert.equal(Number(left.n), 0, 'codes go with the account');
});

test('sign-up check says whether the email is invited and the username is free', async () => {
  const c = client(srv.base);
  const someone = await srv.signIn();
  await rawQuery("INSERT INTO public.allowed_emails (email) VALUES ('friend@example.com')");
  await rawQuery("INSERT INTO public.profiles (id, username) VALUES ($1, 'taken_name')", [someone.id]);
  let r = await c.req('POST', '/api/signup-check', { body: { email: ' Friend@Example.com ', username: 'New_Friend' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { invited: true, usernameTaken: false });
  r = await c.req('POST', '/api/signup-check', { body: { email: 'stranger@example.com', username: 'TAKEN_NAME' } });
  assert.deepEqual(r.data, { invited: false, usernameTaken: true });
  for (const body of [{ email: 'not-an-email', username: 'abc' }, { email: 'a@b.co', username: 'no spaces!' }, { email: 'a@b.co', username: 'admin' }, { email: 'a@b.co' }]) {
    assert.equal((await c.req('POST', '/api/signup-check', { body })).status, 400, JSON.stringify(body));
  }
});

test('requests must be JSON, well-formed and small', async () => {
  const c = client(srv.base);
  let r = await c.req('POST', '/api/signup-check', { raw: 'email=a', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 415);
  r = await c.req('POST', '/api/signup-check', { raw: '{"email":', headers: { 'Content-Type': 'application/json' } });
  assert.equal(r.status, 400);
  r = await c.req('POST', '/api/signup-check', { raw: JSON.stringify({ email: 'x'.repeat(20000) }), headers: { 'Content-Type': 'application/json' } });
  assert.equal(r.status, 413);
});

test('cross-site requests are blocked by the origin check', async () => {
  const u = await srv.signIn();
  const c = client(srv.base, u.token);
  assert.equal((await c.req('POST', '/api/codes', { body: { code: 'CROSS001' }, origin: 'https://evil.example' })).status, 403);
  assert.equal((await c.req('POST', '/api/codes', { body: { code: 'CROSS001' }, origin: null })).status, 403);
});

let alice, aliceCodeId;

test('codes are validated and normalised', async () => {
  alice = client(srv.base, (await srv.signIn()).token);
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
  const rows = await rawQuery('SELECT * FROM packscanner.codes');
  assert.ok(rows.length >= 2);
  for (const row of rows) {
    assert.ok(!Buffer.from(row.code_enc).toString('latin1').includes('NLQ3KZN594'));
    assert.ok(!Buffer.from(row.code_enc).toString('latin1').includes('XSSNOTE1'));
  }
});

test('users cannot read or change each other’s codes', async () => {
  const bob = client(srv.base, (await srv.signIn()).token);
  const list = await bob.req('GET', '/api/codes');
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.codes, []);
  assert.equal((await bob.req('PATCH', '/api/codes/' + aliceCodeId, { body: { used: true } })).status, 404);
  assert.equal((await bob.req('DELETE', '/api/codes/' + aliceCodeId)).status, 404);
  // Bob can save the same code: duplicates are per user
  assert.equal((await bob.req('POST', '/api/codes', { body: { code: 'NLQ3KZN594' } })).status, 201);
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

test('codes can be put in a collection, moved and taken out', async () => {
  let r = await alice.req('POST', '/api/codes', { body: { code: 'COLL0001', collection: '  Red\u0000 packs ' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.code.collection, 'Red packs');
  const id = r.data.code.id;
  assert.equal((await alice.req('POST', '/api/codes', { body: { code: 'COLL0002' } })).data.code.collection, '');

  r = await alice.req('PATCH', '/api/codes/' + id, { body: { collection: 'Blue' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.code.collection, 'Blue');
  assert.equal(r.data.code.note, '', 'other fields are kept');
  r = await alice.req('PATCH', '/api/codes/' + id, { body: { collection: '' } });
  assert.equal(r.data.code.collection, '');
  assert.equal((await alice.req('PATCH', '/api/codes/' + id, { body: { collection: 'x'.repeat(41) } })).status, 400);

  r = await alice.req('POST', '/api/codes/import', { body: { codes: [{ code: 'COLL0003', collection: 'Blue' }] } });
  assert.equal(r.data.added, 1);
  assert.equal((await alice.req('GET', '/api/codes')).data.codes.find(c => c.code === 'COLL0003').collection, 'Blue');
  const [row] = await rawQuery("SELECT collection_enc FROM packscanner.codes WHERE collection_enc IS NOT NULL LIMIT 1");
  assert.ok(!Buffer.from(row.collection_enc).toString('latin1').includes('Blue'), 'collection names are encrypted');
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

test('"delete all my PackScanner data" removes only that user’s codes', async () => {
  const before = (await alice.req('GET', '/api/codes')).data.codes.length;
  assert.ok(before > 0);
  const [others] = await rawQuery('SELECT COUNT(*) AS n FROM packscanner.codes');
  const r = await alice.req('DELETE', '/api/codes');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { deleted: before });
  assert.deepEqual((await alice.req('GET', '/api/codes')).data.codes, []);
  const [after] = await rawQuery('SELECT COUNT(*) AS n FROM packscanner.codes');
  assert.equal(Number(after.n), Number(others.n) - before, 'other users keep their codes');
});

test('old username-login routes are gone', async () => {
  const c = client(srv.base);
  for (const p of ['/api/auth/login', '/api/auth/register', '/api/auth/me']) {
    assert.equal((await c.req(p.endsWith('me') ? 'GET' : 'POST', p, { body: p.endsWith('me') ? undefined : {} })).status, 404, p);
  }
});

test('unknown routes and files are not exposed', async () => {
  for (const p of ['/api/nope', '/../server/config.js', '/server/config.js', '/db/packscanner.sql', '/.env', '/package.json', '/%2e%2e/package.json']) {
    const res = await fetch(srv.base + p);
    assert.equal(res.status, 404, p);
  }
});

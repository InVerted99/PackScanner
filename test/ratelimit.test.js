'use strict';
// Runs in its own process (node --test isolates files), so the in-memory rate limits start fresh.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client } = require('./helpers');

let srv;
before(async () => { srv = await startServer({ registration: 'open' }); });
after(async () => { await srv.close(); });

const PW = 'correct horse battery';

test('an account locks after 10 wrong passwords, even for the right one', async () => {
  const c = client(srv.base);
  assert.equal((await c.req('POST', '/api/auth/register', { body: { username: 'victim', password: PW } })).status, 201);
  const attacker = client(srv.base);
  for (let i = 0; i < 10; i++) {
    assert.equal((await attacker.req('POST', '/api/auth/login', { body: { username: 'victim', password: 'guess number ' + i } })).status, 401);
  }
  const r = await attacker.req('POST', '/api/auth/login', { body: { username: 'victim', password: PW } });
  assert.equal(r.status, 429);
  assert.match(r.data.error, /Try again in \d+ minutes?/);
});

test('sign-in attempts are rate limited per client', async () => {
  const c = client(srv.base);
  let last;
  for (let i = 0; i < 12; i++) last = await c.req('POST', '/api/auth/login', { body: { username: 'user' + i, password: 'whatever 123' } });
  assert.equal(last.status, 429);
  assert.match(last.data.error, /Too many sign-in attempts/);
  assert.ok(last.headers.get('ratelimit') || last.headers.get('ratelimit-policy'));
});

let signedIn;
test('account creation is rate limited per client', async () => {
  // one account was created in the first test; four more are allowed this hour
  for (let i = 0; i < 4; i++) {
    const c = client(srv.base);
    assert.equal((await c.req('POST', '/api/auth/register', { body: { username: 'bulk' + i, password: PW } })).status, 201);
    signedIn = c;
  }
  const r = await client(srv.base).req('POST', '/api/auth/register', { body: { username: 'bulk9', password: PW } });
  assert.equal(r.status, 429);
});

test('saving codes is rate limited per user', async () => {
  const c = signedIn; // signed in by registration above
  let last;
  for (let i = 0; i < 61; i++) last = await c.req('POST', '/api/codes', { body: { code: 'RATE' + String(i).padStart(4, '0') } });
  assert.equal(last.status, 429);
});

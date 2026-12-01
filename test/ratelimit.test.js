'use strict';
// Runs in its own process (node --test isolates files), so the in-memory rate limits start fresh.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

test('sign-up checks are rate limited per client (limits probing for invited emails)', async () => {
  const c = client(srv.base);
  let last;
  for (let i = 0; i < 31; i++) last = await c.req('POST', '/api/signup-check', { body: { email: `probe${i}@example.com`, username: 'probe' + i } });
  assert.equal(last.status, 429);
  assert.ok(last.headers.get('ratelimit') || last.headers.get('ratelimit-policy'));
});

test('saving codes is rate limited per user', async () => {
  const c = client(srv.base, (await srv.signIn()).token);
  let last;
  for (let i = 0; i < 61; i++) last = await c.req('POST', '/api/codes', { body: { code: 'RATE' + String(i).padStart(4, '0') } });
  assert.equal(last.status, 429);
});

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

test('limits are counted in the database, so every server instance shares them', async () => {
  const { PgStore } = require('../server/rateLimitStore');
  const one = new PgStore('shared'), two = new PgStore('shared'); // e.g. two serverless instances
  one.init({ windowMs: 60000 }); two.init({ windowMs: 60000 });
  assert.equal((await one.increment('1.2.3.4')).totalHits, 1);
  const r = await two.increment('1.2.3.4');
  assert.equal(r.totalHits, 2);
  assert.ok(r.resetTime > new Date());
  await two.decrement('1.2.3.4');
  assert.equal((await one.increment('1.2.3.4')).totalHits, 2);
  await one.resetKey('1.2.3.4');
  assert.equal((await two.increment('1.2.3.4')).totalHits, 1);
  const other = new PgStore('other');
  other.init({ windowMs: 60000 });
  assert.equal((await other.increment('1.2.3.4')).totalHits, 1, 'each limiter counts separately');
});

test('a window that has ended starts again from one', async () => {
  const { PgStore } = require('../server/rateLimitStore');
  const s = new PgStore('short');
  s.init({ windowMs: 50 });
  await s.increment('5.6.7.8'); await s.increment('5.6.7.8');
  await new Promise(r => setTimeout(r, 80));
  assert.equal((await s.increment('5.6.7.8')).totalHits, 1);
});

test('saving codes is rate limited per user', async () => {
  const c = client(srv.base, (await srv.signIn()).token);
  let last;
  for (let i = 0; i < 61; i++) last = await c.req('POST', '/api/codes', { body: { code: 'RATE' + String(i).padStart(4, '0') } });
  assert.equal(last.status, 429);
});

'use strict';
// Default setup: website sign-up is off; the owner account is made with the create-user script.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, client, tempDir } = require('./helpers');

const script = path.join(__dirname, '..', 'scripts', 'create-user.js');
const runCreateUser = (dir, args) => execFileSync(process.execPath, [script, ...args],
  { env: { ...process.env, DATA_DIR: dir, NODE_ENV: 'test' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let srv, password;
before(async () => {
  // The local embedded database allows one process at a time, so create the user before starting the server.
  const dir = tempDir();
  password = runCreateUser(dir, ['Owner']).match(/Temporary password: (\S+)/)[1];
  assert.throws(() => runCreateUser(dir, ['owner']), /already exists/);
  assert.throws(() => runCreateUser(dir, ['bad name!']));
  srv = await startServer({ dir });
});
after(async () => { await srv.close(); });

test('sign-up is closed by default', async () => {
  const c = client(srv.base);
  assert.deepEqual((await c.req('GET', '/api/auth/options')).data, { registration: false });
  const r = await c.req('POST', '/api/auth/register', { body: { username: 'intruder', password: 'a long enough passphrase' } });
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'Registration is closed.');
});

test('create-user script makes an account that can sign in', async () => {
  const c = client(srv.base);
  const r = await c.req('POST', '/api/auth/login', { body: { username: 'owner', password } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.username, 'owner');
  assert.equal(r.data.user.mustChangePassword, true, 'a temporary password must be changed at first sign-in');
});

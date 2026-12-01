'use strict';
// Starts the app on a random port with a throwaway PGlite database standing in for Supabase,
// plus a tiny key server so tests can sign their own Supabase-style access tokens.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { generateKeyPair, exportJWK, SignJWT } = require('jose');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'packscanner-test-'));

// The bits of Supabase (auth) and Flashtastic (allowlist, profiles) that PackScanner relies on.
const SUPABASE_STUB = `
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
  CREATE TABLE public.allowed_emails (email text PRIMARY KEY);
  CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, username text UNIQUE);
`;

async function startServer({ dir = tempDir() } = {}) {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'ES256', use: 'sig' };
  const keyServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise(r => keyServer.listen(0, '127.0.0.1', r));
  const supabaseUrl = `http://127.0.0.1:${keyServer.address().port}`;

  process.env.DATA_DIR = dir;
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = supabaseUrl;
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';
  const db = require('../server/db');
  await db.exec(SUPABASE_STUB + fs.readFileSync(path.join(__dirname, '..', 'db', 'packscanner.sql'), 'utf8'));
  const app = require('../server/server');

  // Creates a user (with a live session) and returns a signed access token for them.
  async function signIn({ id = crypto.randomUUID(), email = id.slice(0, 8) + '@example.com', session = crypto.randomUUID(), alg = 'ES256', key = privateKey, issuer = supabaseUrl + '/auth/v1', expiresIn = '1h' } = {}) {
    await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, email]);
    await db.query('INSERT INTO auth.sessions (id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [session, id]);
    const token = await new SignJWT({ email, role: 'authenticated', session_id: session })
      .setProtectedHeader({ alg, kid: 'test' })
      .setSubject(id).setAudience('authenticated').setIssuer(issuer)
      .setIssuedAt().setExpirationTime(expiresIn)
      .sign(key);
    return { id, email, session, token };
  }

  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        base, dir, db, signIn,
        close: () => new Promise(r => server.close(async () => {
          keyServer.close();
          await db.close();
          // Windows may hold the file briefly after closing; temp folders are cleaned up best-effort
          setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} r(); }, 100);
        })),
      });
    });
  });
}

// Minimal API client. Sends the access token the way the page does (Authorization: Bearer).
function client(base, token) {
  return {
    token,
    async req(method, url, { body, raw, headers = {}, origin = base, auth } = {}) {
      const h = { ...headers };
      if (origin) h.Origin = origin;
      const t = auth !== undefined ? auth : this.token;
      if (t) h.Authorization = 'Bearer ' + t;
      let payload;
      if (raw !== undefined) payload = raw;
      else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = h['Content-Type'] || 'application/json'; }
      const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' });
      let data = null;
      const text = await res.text();
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data, headers: res.headers };
    },
  };
}

module.exports = { startServer, client, tempDir };

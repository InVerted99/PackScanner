'use strict';
// Accounts live in the shared Supabase project. The page signs in with Supabase and sends its
// access token as "Authorization: Bearer <token>"; this checks it on every API request.
const { jwtVerify, createRemoteJWKSet } = require('jose');
const config = require('./config');
const { q } = require('./db');

// Supabase's public signing keys (fetched once, cached, refreshed when a new key id shows up).
const keys = createRemoteJWKSet(new URL(config.supabaseUrl + '/auth/v1/.well-known/jwks.json'));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function requireUser(req, res, next) {
  const m = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(req.get('authorization') || '');
  if (!m || m[1].length > 4096) return res.status(401).json({ error: 'Please sign in' });
  let payload;
  try {
    ({ payload } = await jwtVerify(m[1], keys, {
      issuer: config.supabaseUrl + '/auth/v1',
      audience: 'authenticated',
      algorithms: ['ES256', 'RS256'], // asymmetric only: the anon key must never be able to sign
    }));
  } catch {
    return res.status(401).json({ error: 'Please sign in' });
  }
  if (!UUID.test(payload.sub || '') || !UUID.test(payload.session_id || '')) return res.status(401).json({ error: 'Please sign in' });
  // Tokens live up to an hour; checking the session makes sign-out, "sign out everywhere" and account deletion take effect at once.
  if ((await q.sessionUserId(payload.session_id)) !== payload.sub) return res.status(401).json({ error: 'Your session ended. Please sign in again.' });
  req.user = { id: payload.sub };
  next();
}

module.exports = { requireUser };

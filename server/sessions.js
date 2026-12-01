'use strict';
const config = require('./config');
const { q } = require('./db');
const { randomToken, sha256 } = require('./crypto');

// Only a SHA-256 hash of the session token is stored, so a leaked database can't be used to log in.
async function createSession(res, userId) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  await q.insertSession(sha256(token), userId, csrfToken, Date.now());
  res.cookie(config.cookieName, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'strict',
    path: '/',
    maxAge: config.sessionMaxMs,
  });
  return csrfToken;
}

function clearSessionCookie(res) {
  res.clearCookie(config.cookieName, { httpOnly: true, secure: config.isProd, sameSite: 'strict', path: '/' });
}

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header || header.length > 8192) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// Attaches req.user / req.session when a valid session cookie is present.
async function loadSession(req, res, next) {
  const token = readCookie(req, config.cookieName);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return next();
  const hash = sha256(token);
  const s = await q.sessionByHash(hash);
  const now = Date.now();
  if (!s) { clearSessionCookie(res); return next(); }
  if (now - s.last_seen > config.sessionIdleMs || now - s.created_at > config.sessionMaxMs) {
    await q.deleteSession(hash);
    clearSessionCookie(res);
    return next();
  }
  if (now - s.last_seen > 5 * 60 * 1000) await q.touchSession(now, hash);
  req.session = { tokenHash: hash, csrf_token: s.csrf_token };
  req.user = { id: s.user_id, username: s.username, mustChangePassword: !!s.must_change_password };
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in' });
  next();
}

// Accounts on a temporary password can only reach the auth routes until they change it.
function requirePasswordChanged(req, res, next) {
  if (req.user.mustChangePassword) return res.status(403).json({ error: 'Change your temporary password first' });
  next();
}

module.exports = { createSession, clearSessionCookie, loadSession, requireAuth, requirePasswordChanged };

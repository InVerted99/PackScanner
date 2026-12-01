'use strict';
const express = require('express');
const crypto = require('crypto');
const config = require('../config');
const { q } = require('../db');
const { hashPassword, verifyPassword, burnPasswordCheck } = require('../crypto');
const { schemas, validate } = require('../validate');
const { limits, csrf } = require('../security');
const { createSession, clearSessionCookie, requireAuth } = require('../sessions');

const router = express.Router();
const GENERIC_LOGIN_ERROR = 'Incorrect username or password';

router.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in' });
  res.json({ user: { username: req.user.username, mustChangePassword: req.user.mustChangePassword }, csrfToken: req.session.csrf_token });
});

router.get('/options', (req, res) => {
  res.json({ registration: config.registrationOpen });
});

router.post('/register', limits.registerAttempts, (req, res, next) => {
  if (!config.registrationOpen) return res.status(403).json({ error: 'Registration is closed.' });
  next();
}, limits.register, validate(schemas.register), async (req, res) => {
  const { username, password } = req.body;
  if ((await q.userCount()) >= config.maxUsers) {
    return res.status(503).json({ error: 'Registration is closed right now.' });
  }
  if (await q.userByName(username)) {
    return res.status(409).json({ error: 'That username is taken', fields: { username: 'That username is taken' } });
  }
  const hash = await hashPassword(password);
  const id = crypto.randomUUID();
  try {
    await q.insertUser(id, username, hash, Date.now());
  } catch (e) {
    if (e.code === '23505') { // Postgres unique_violation: someone took the name a moment ago
      return res.status(409).json({ error: 'That username is taken', fields: { username: 'That username is taken' } });
    }
    throw e;
  }
  const csrfToken = await createSession(res, id);
  res.status(201).json({ user: { username }, csrfToken });
});

router.post('/login', limits.auth, validate(schemas.login), async (req, res) => {
  const { username, password } = req.body;
  const user = await q.userByName(username);
  if (!user) {
    await burnPasswordCheck(password);
    return res.status(401).json({ error: GENERIC_LOGIN_ERROR });
  }
  const now = Date.now();
  if (user.locked_until > now) {
    const mins = Math.ceil((user.locked_until - now) / 60000);
    return res.status(429).json({ error: `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.` });
  }
  if (!(await verifyPassword(password, user.password_hash))) {
    await q.recordFailure(user.id, config.lockoutThreshold, now + config.lockoutMs);
    return res.status(401).json({ error: GENERIC_LOGIN_ERROR });
  }
  await q.clearFailures(user.id);
  const csrfToken = await createSession(res, user.id); // always a fresh session (prevents session fixation)
  res.json({ user: { username: user.username, mustChangePassword: !!user.must_change_password }, csrfToken });
});

router.post('/logout', requireAuth, csrf, async (req, res) => {
  await q.deleteSession(req.session.tokenHash);
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.post('/password', requireAuth, csrf, limits.auth, validate(schemas.changePassword), async (req, res) => {
  const user = await q.userById(req.user.id);
  if (!(await verifyPassword(req.body.currentPassword, user.password_hash))) {
    return res.status(401).json({ error: 'Current password is incorrect', fields: { currentPassword: 'Current password is incorrect' } });
  }
  if (req.body.newPassword === req.body.currentPassword) {
    return res.status(400).json({ error: 'Choose a password different from your current one', fields: { newPassword: 'Choose a password different from your current one' } });
  }
  if (req.body.newPassword.toLowerCase().includes(user.username)) {
    return res.status(400).json({ error: 'Password must not contain your username', fields: { newPassword: 'Password must not contain your username' } });
  }
  const hash = await hashPassword(req.body.newPassword);
  await q.setPasswordAndRevoke(hash, user.id); // signs out every device...
  const csrfToken = await createSession(res, user.id); // ...then signs this one back in
  res.json({ ok: true, csrfToken });
});

router.post('/delete-account', requireAuth, csrf, limits.auth, validate(schemas.deleteAccount), async (req, res) => {
  const user = await q.userById(req.user.id);
  if (!(await verifyPassword(req.body.password, user.password_hash))) {
    return res.status(401).json({ error: 'Password is incorrect', fields: { password: 'Password is incorrect' } });
  }
  await q.deleteUser(user.id); // removes the user, their codes and sessions
  clearSessionCookie(res);
  res.json({ ok: true });
});

module.exports = router;

'use strict';
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const net = require('net');
const config = require('./config');
const { safeEqual } = require('./crypto');

/* ---------- security headers ---------- */
const headers = [
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"], // wasm is needed by the on-device OCR engine
        workerSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        mediaSrc: ["'self'", 'blob:'],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(config.isProd ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    strictTransportSecurity: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
  }),
  (req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    next();
  },
];

/* ---------- request origin check (blocks cross-site requests) ---------- */
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function expectedOrigin(req) {
  return config.appOrigin || `${req.protocol}://${req.get('host')}`;
}

function sameOrigin(req, res, next) {
  if (!UNSAFE.has(req.method)) return next();
  const origin = req.get('origin');
  if (!origin || origin !== expectedOrigin(req)) {
    return res.status(403).json({ error: 'Request blocked: wrong origin' });
  }
  next();
}

/* ---------- body must be JSON ---------- */
function requireJson(req, res, next) {
  if (!UNSAFE.has(req.method)) return next();
  const hasBody = Number(req.get('content-length') || 0) > 0 || req.get('transfer-encoding');
  if (hasBody && !req.is('application/json')) return res.status(415).json({ error: 'Content-Type must be application/json' });
  next();
}

/* ---------- CSRF token (per session, sent in a header) ---------- */
function csrf(req, res, next) {
  if (!UNSAFE.has(req.method)) return next();
  const token = req.get('x-csrf-token');
  if (!req.session || !token || !safeEqual(token, req.session.csrf_token)) {
    return res.status(403).json({ error: 'Invalid or missing CSRF token. Reload the page and try again.' });
  }
  next();
}

/* ---------- rate limits ---------- */
// Group IPv6 addresses by /64 so one client can't dodge limits by rotating addresses.
function clientKey(req) {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (net.isIPv6(ip) && !ip.startsWith('::ffff:')) {
    const full = ip.split('::').length === 2
      ? (() => { const [a, b] = ip.split('::'); const A = a ? a.split(':') : [], B = b ? b.split(':') : []; return [...A, ...Array(8 - A.length - B.length).fill('0'), ...B]; })()
      : ip.split(':');
    return full.slice(0, 4).join(':') + '::/64';
  }
  return ip.replace(/^::ffff:/, '');
}

function limiter({ windowMs, limit, message, key, ...extra }) {
  return rateLimit({
    ...extra,
    windowMs,
    limit: Math.max(1, Math.round(limit * config.rateLimitScale)),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: key || clientKey,
    validate: { trustProxy: false, xForwardedForHeader: false },
    handler: (req, res, next, options) => {
      res.status(429).json({ error: message || 'Too many requests. Please slow down and try again shortly.', retryAfterSeconds: Math.ceil(options.windowMs / 1000) });
    },
  });
}

const limits = {
  // every API call, per client
  api: limiter({ windowMs: 15 * 60 * 1000, limit: 900 }),
  // failed logins and password checks, per client (accounts are also locked after repeated failures)
  auth: limiter({ windowMs: 15 * 60 * 1000, limit: 20, skipSuccessfulRequests: true, message: 'Too many sign-in attempts. Try again in 15 minutes.' }),
  // sign-up attempts of any outcome, per client (limits username probing)
  registerAttempts: limiter({ windowMs: 60 * 60 * 1000, limit: 30, message: 'Too many sign-up attempts. Try again later.' }),
  // accounts actually created, per client
  register: limiter({ windowMs: 60 * 60 * 1000, limit: 5, skipFailedRequests: true, message: 'Too many accounts created from this network. Try again later.' }),
  // changes to saved codes, per signed-in user
  writes: limiter({ windowMs: 60 * 1000, limit: 60, key: req => (req.user ? 'u:' + req.user.id : clientKey(req)), message: 'Too many changes at once. Wait a minute and try again.' }),
};

module.exports = { headers, sameOrigin, requireJson, csrf, limits, clientKey };

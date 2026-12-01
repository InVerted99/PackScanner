'use strict';
const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const security = require('./security');
const { schemas, validate } = require('./validate');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);
app.set('etag', false);

app.use(security.headers);

/* ---------- API ---------- */
const jsonSmall = express.json({ limit: '16kb', strict: true });
const jsonLarge = express.json({ limit: '256kb', strict: true });

app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use('/api', security.limits.api);
app.use('/api', security.sameOrigin);
app.use('/api', security.requireJson);
app.use('/api', (req, res, next) => (req.path === '/codes/import' ? jsonLarge : jsonSmall)(req, res, next));
// Health check for the host. Shows the caller's own IP so you can confirm rate limits see real addresses.
app.get('/api/health', (req, res) => res.json({ ok: true, yourIp: req.ip }));
// Public Supabase settings for the page's sign-in (the anon key is meant to be public).
app.get('/api/config', (req, res) => res.json({ supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.supabaseAnonKey }));
// Same pre-check as Flashtastic's sign-up: clear messages for "not invited" and "username taken".
app.post('/api/signup-check', security.limits.signupCheck, validate(schemas.signupCheck), async (req, res) => {
  const r = await db.q.signupCheck(req.body.email, req.body.username);
  res.json({ invited: r.invited, usernameTaken: r.username_taken });
});
app.use('/api/codes', require('./routes/codes'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

/* ---------- website ---------- */
// The page is served here (not from public/) so it always gets the security headers above, CSP included.
// On Vercel, public/ is served by the CDN and only "/" and /api/* reach this app (see vercel.json).
const page = path.join(__dirname, '..', 'views', 'index.html');
app.get('/', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(page); });
const publicDir = path.join(__dirname, '..', 'public');
app.use('/vendor', express.static(path.join(publicDir, 'vendor'), { maxAge: '30d', immutable: true, index: false }));
app.use(express.static(publicDir, {
  index: false,
  dotfiles: 'deny',
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
}));
app.use((req, res) => res.status(404).type('text').send('Not found'));

/* ---------- errors: never leak internals ---------- */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON' });
  if (err.code === '23503') return res.status(401).json({ error: 'Please sign in again' }); // account was deleted mid-request
  if (err.type === 'encoding.unsupported' || err.type === 'charset.unsupported') return res.status(415).json({ error: 'Unsupported encoding' });
  console.error(`[error] ${req.method} ${req.path}:`, err.message);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

if (require.main === module) {
  db.init().then(() => start(), (e) => {
    console.error('[fatal] could not open the database:', e.message);
    process.exit(1);
  });
}

function start() {
  const server = app.listen(config.port, () => {
    console.log(`PackScanner running on port ${config.port} (${config.isProd ? 'production, ' + config.appOrigin : 'development, http://localhost:' + config.port})`);
  });
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;
  const shutdown = () => server.close(() => { db.close(); process.exit(0); });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = app;

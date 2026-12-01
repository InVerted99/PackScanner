'use strict';
// Database: PostgreSQL.
// Production uses Neon (or any Postgres) via DATABASE_URL=postgresql://...
// Without DATABASE_URL (development and tests) it uses PGlite, an embedded Postgres stored in DATA_DIR.
const path = require('path');
const config = require('./config');

/* ---------- driver adapter: query(sql, params) and tx(fn) for both drivers ---------- */
function postgresDriver(url) {
  const pg = require('pg');
  pg.types.setTypeParser(20, v => Number(v)); // BIGINT/COUNT -> number (all our values fit)
  const u = new URL(url);
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  // TLS is configured below; drop sslmode from the URL so it can never weaken certificate checks.
  u.searchParams.delete('sslmode');
  const pool = new pg.Pool({
    connectionString: u.toString(),
    // Neon requires TLS; verify the certificate so the connection can't be intercepted
    ssl: local ? false : { rejectUnauthorized: true },
    max: config.dbPoolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000, // Neon's free compute can take a moment to wake up
  });
  // Neon closes idle connections; log instead of crashing
  pool.on('error', (e) => console.error('[db] idle connection error:', e.message));
  const wrap = (r) => ({ rows: r.rows, count: r.rowCount });
  // A pooled connection can be dropped (Neon closes idle ones and suspends when unused); retry once on a new one.
  const dropped = (e) => ['57P01', '08000', '08003', '08006'].includes(e.code) ||
    /Connection terminated|ECONNRESET|EPIPE|connection error/i.test(String(e.message));
  return {
    query: async (sql, params) => {
      try { return wrap(await pool.query(sql, params)); }
      catch (e) {
        if (!dropped(e)) throw e;
        return wrap(await pool.query(sql, params));
      }
    },
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: async (sql, params) => wrap(await client.query(sql, params)) });
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { client.release(); }
    },
    exec: (sql) => pool.query(sql),
    close: () => pool.end(),
  };
}

function pgliteDriver(dir) {
  const { PGlite } = require('@electric-sql/pglite');
  const db = new PGlite(dir);
  const wrap = (r) => ({ rows: r.rows, count: r.affectedRows ?? r.rows.length });
  return {
    query: async (sql, params) => wrap(await db.query(sql, params)),
    tx: (fn) => db.transaction(t => fn({ query: async (sql, params) => wrap(await t.query(sql, params)) })),
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
  };
}

const driver = config.databaseUrl
  ? postgresDriver(config.databaseUrl)
  : pgliteDriver(path.join(config.dataDir, 'pgdata'));

/* ---------- schema ---------- */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    BIGINT NOT NULL,
    failed_logins INTEGER NOT NULL DEFAULT 0,
    locked_until  BIGINT NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    last_seen  BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
  CREATE TABLE IF NOT EXISTS codes (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    code_enc    BYTEA NOT NULL,
    note_enc    BYTEA,
    used        SMALLINT NOT NULL DEFAULT 0 CHECK (used IN (0, 1)),
    created_at  BIGINT NOT NULL,
    UNIQUE (user_id, fingerprint)
  );
  CREATE INDEX IF NOT EXISTS codes_user ON codes (user_id, created_at DESC);
  -- set for accounts given a temporary password (create-user, reset-password)
  ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
`;

let ready = null;
function init() {
  if (!ready) ready = Promise.resolve(driver.exec(SCHEMA)).catch(e => { ready = null; throw e; });
  return ready;
}

// All queries use bound parameters ($1, $2, ...); no string-built SQL.
const one = async (sql, params) => { await init(); return (await driver.query(sql, params)).rows[0] || null; };
const all = async (sql, params) => { await init(); return (await driver.query(sql, params)).rows; };
const run = async (sql, params) => { await init(); return (await driver.query(sql, params)).count; };
const tx = async (fn) => { await init(); return driver.tx(fn); };

const INSERT_CODE = `INSERT INTO codes (id, user_id, fingerprint, code_enc, note_enc, used, created_at)
                     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`;
const codeArgs = (r) => [r.id, r.userId, r.fingerprint, r.codeEnc, r.noteEnc, r.used, r.createdAt];

const q = {
  init,
  userCount: async () => Number((await one('SELECT COUNT(*) AS n FROM users', [])).n),
  userByName: (username) => one('SELECT * FROM users WHERE lower(username) = lower($1)', [username]),
  userById: (id) => one('SELECT * FROM users WHERE id = $1', [id]),
  insertUser: (id, username, hash, createdAt, mustChange = false) =>
    run('INSERT INTO users (id, username, password_hash, created_at, must_change_password) VALUES ($1, $2, $3, $4, $5)', [id, username, hash, createdAt, mustChange]),
  // count a failed login; lock the account once the threshold is reached
  recordFailure: (id, threshold, lockUntil) => run(`UPDATE users SET
      locked_until  = CASE WHEN failed_logins + 1 >= $1 THEN $2 ELSE locked_until END,
      failed_logins = CASE WHEN failed_logins + 1 >= $1 THEN 0 ELSE failed_logins + 1 END
    WHERE id = $3`, [threshold, lockUntil, id]),
  clearFailures: (id) => run('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = $1', [id]),
  deleteUser: (id) => tx(async (t) => {
    await t.query('DELETE FROM codes WHERE user_id = $1', [id]);
    await t.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    await t.query('DELETE FROM users WHERE id = $1', [id]);
  }),
  // change password and sign out every device, atomically
  setPasswordAndRevoke: (hash, id, mustChange = false) => tx(async (t) => {
    await t.query('UPDATE users SET password_hash = $1, failed_logins = 0, locked_until = 0, must_change_password = $3 WHERE id = $2', [hash, id, mustChange]);
    await t.query('DELETE FROM sessions WHERE user_id = $1', [id]);
  }),

  insertSession: (tokenHash, userId, csrf, now) =>
    run('INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, last_seen) VALUES ($1, $2, $3, $4, $4)', [tokenHash, userId, csrf, now]),
  sessionByHash: (hash) => one('SELECT s.*, u.username, u.must_change_password FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1', [hash]),
  touchSession: (now, hash) => run('UPDATE sessions SET last_seen = $1 WHERE token_hash = $2', [now, hash]),
  deleteSession: (hash) => run('DELETE FROM sessions WHERE token_hash = $1', [hash]),
  purgeSessions: (idleBefore, createdBefore) =>
    run('DELETE FROM sessions WHERE last_seen < $1 OR created_at < $2', [idleBefore, createdBefore]),

  listCodes: (userId) => all('SELECT * FROM codes WHERE user_id = $1 ORDER BY created_at DESC', [userId]),
  countCodes: async (userId) => Number((await one('SELECT COUNT(*) AS n FROM codes WHERE user_id = $1', [userId])).n),
  codeById: (id, userId) => one('SELECT * FROM codes WHERE id = $1 AND user_id = $2', [id, userId]),
  insertCode: (row) => run(INSERT_CODE, codeArgs(row)),
  // inserts in one transaction; returns rows affected per item (0 = duplicate)
  insertCodes: (rows) => tx(async (t) => {
    const out = [];
    for (const r of rows) out.push((await t.query(INSERT_CODE, codeArgs(r))).count);
    return out;
  }),
  updateCode: (id, userId, used, noteEnc) =>
    run('UPDATE codes SET used = $1, note_enc = $2 WHERE id = $3 AND user_id = $4', [used, noteEnc, id, userId]),
  deleteCode: (id, userId) => run('DELETE FROM codes WHERE id = $1 AND user_id = $2', [id, userId]),
};

async function purgeExpiredSessions() {
  const now = Date.now();
  try { await q.purgeSessions(now - config.sessionIdleMs, now - config.sessionMaxMs); }
  catch (e) { console.error('[db] session cleanup failed:', e.message); }
}
setInterval(purgeExpiredSessions, 3600 * 1000).unref();

const close = () => driver.close();

module.exports = { q, init, close, purgeExpiredSessions, query: all };

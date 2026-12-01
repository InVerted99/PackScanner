'use strict';
// Database: the shared Supabase Postgres (tables in the "packscanner" schema, see db/packscanner.sql).
// Without DATABASE_URL (the test suite) it uses PGlite, an embedded Postgres stored in DATA_DIR.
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
    // Verify the certificate so the connection can't be intercepted. Supabase signs it with its own CA (DATABASE_CA_CERT).
    ssl: local ? false : { rejectUnauthorized: true, ...(config.databaseCaCert ? { ca: config.databaseCaCert } : {}) },
    max: config.dbPoolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  });
  // The pooler closes idle connections; log instead of crashing
  pool.on('error', (e) => console.error('[db] idle connection error:', e.message));
  const wrap = (r) => ({ rows: r.rows, count: r.rowCount });
  // A pooled connection can be dropped (the pooler closes idle ones); retry once on a new one.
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

/* ---------- queries ---------- */
// The tables come from db/packscanner.sql (run once on Supabase). Fail at startup if it hasn't been run.
let ready = null;
function init() {
  if (!ready) ready = driver.query('SELECT 1 FROM packscanner.codes LIMIT 0', []).catch(e => { ready = null; throw e; });
  return ready;
}

// All queries use bound parameters ($1, $2, ...); no string-built SQL.
const one = async (sql, params) => { await init(); return (await driver.query(sql, params)).rows[0] || null; };
const all = async (sql, params) => { await init(); return (await driver.query(sql, params)).rows; };
const run = async (sql, params) => { await init(); return (await driver.query(sql, params)).count; };
const tx = async (fn) => { await init(); return driver.tx(fn); };

const INSERT_CODE = `INSERT INTO packscanner.codes (id, user_id, fingerprint, code_enc, note_enc, used, created_at, collection_enc)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`;
const codeArgs = (r) => [r.id, r.userId, r.fingerprint, r.codeEnc, r.noteEnc, r.used, r.createdAt, r.collectionEnc];

const q = {
  init,
  sessionUserId: async (sessionId) => (await one('SELECT packscanner.session_user_id($1) AS id', [sessionId])).id,
  signupCheck: (email, username) => one('SELECT invited, username_taken FROM packscanner.signup_check($1, $2)', [email, username]),

  listCodes: (userId) => all('SELECT * FROM packscanner.codes WHERE user_id = $1 ORDER BY created_at DESC', [userId]),
  countCodes: async (userId) => Number((await one('SELECT COUNT(*) AS n FROM packscanner.codes WHERE user_id = $1', [userId])).n),
  codeById: (id, userId) => one('SELECT * FROM packscanner.codes WHERE id = $1 AND user_id = $2', [id, userId]),
  insertCode: (row) => run(INSERT_CODE, codeArgs(row)),
  // inserts in one transaction; returns rows affected per item (0 = duplicate)
  insertCodes: (rows) => tx(async (t) => {
    const out = [];
    for (const r of rows) out.push((await t.query(INSERT_CODE, codeArgs(r))).count);
    return out;
  }),
  updateCode: (id, userId, used, noteEnc, collectionEnc) =>
    run('UPDATE packscanner.codes SET used = $1, note_enc = $2, collection_enc = $3 WHERE id = $4 AND user_id = $5', [used, noteEnc, collectionEnc, id, userId]),
  deleteCode: (id, userId) => run('DELETE FROM packscanner.codes WHERE id = $1 AND user_id = $2', [id, userId]),
  deleteAllCodes: (userId) => run('DELETE FROM packscanner.codes WHERE user_id = $1', [userId]),

  // Counts one hit in a fixed window; a window that has ended starts again from one.
  rateLimitHit: (key, now, windowMs) => one(`INSERT INTO packscanner.rate_limits (key, hits, reset_at) VALUES ($1, 1, $2::bigint + $3::bigint)
      ON CONFLICT (key) DO UPDATE SET
        hits     = CASE WHEN rate_limits.reset_at <= $2::bigint THEN 1 ELSE rate_limits.hits + 1 END,
        reset_at = CASE WHEN rate_limits.reset_at <= $2::bigint THEN $2::bigint + $3::bigint ELSE rate_limits.reset_at END
      RETURNING hits, reset_at`, [key, now, windowMs]),
  rateLimitUndo: (key) => run('UPDATE packscanner.rate_limits SET hits = GREATEST(hits - 1, 0) WHERE key = $1', [key]),
  rateLimitReset: (key) => run('DELETE FROM packscanner.rate_limits WHERE key = $1', [key]),
  rateLimitPurge: (now) => run('DELETE FROM packscanner.rate_limits WHERE reset_at < $1::bigint', [now]),
};

const close = () => driver.close();

// exec and query (no init check) are for the test suite, which builds the schema itself.
module.exports = { q, init, close, exec: (sql) => driver.exec(sql), query: async (sql, params) => (await driver.query(sql, params)).rows };

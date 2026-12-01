'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const isProd = process.env.NODE_ENV === 'production';
// Only used in development and tests (dev key file, PGlite); production (Vercel) has a read-only filesystem.
const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));

// 32-byte master key (base64). Encrypts saved codes; losing it means losing the codes.
function loadMasterKey() {
  let b64 = process.env.ENCRYPTION_KEY;
  if (!b64) {
    if (isProd) throw new Error('ENCRYPTION_KEY must be set in production. Generate one with: npm run gen-key');
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, 'dev-encryption.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    b64 = fs.readFileSync(file, 'utf8').trim();
  }
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be exactly 32 bytes, base64-encoded (npm run gen-key)');
  return key;
}

function parseTrustProxy(v) {
  if (v === undefined || v === '') return isProd ? 1 : false;
  if (/^\d+$/.test(v)) return Number(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v; // e.g. "loopback" or a subnet list
}

function parseOrigin(v) {
  if (!v) {
    if (isProd) throw new Error('APP_ORIGIN must be set in production, e.g. APP_ORIGIN=https://packscanner.example.com');
    return null;
  }
  const u = new URL(v);
  if (isProd && u.protocol !== 'https:') throw new Error('APP_ORIGIN must use https in production');
  return u.origin;
}

// Shared Supabase project (Flashtastic's): accounts, email confirmation and password resets.
function parseSupabaseUrl(v) {
  if (!v) throw new Error('SUPABASE_URL must be set, e.g. https://abcd.supabase.co (or http://127.0.0.1:54321 for local Supabase)');
  const u = new URL(v);
  if (isProd && u.protocol !== 'https:') throw new Error('SUPABASE_URL must use https in production');
  return u.origin;
}
function requiredEnv(name) {
  if (!process.env[name]) throw new Error(`${name} must be set`);
  return process.env[name];
}

// PostgreSQL connection string for the shared Supabase database, logged in as the packscanner_app role.
function parseDatabaseUrl(v) {
  if (!v) {
    if (isProd) throw new Error('DATABASE_URL must be set in production (the Supabase connection string for the packscanner_app role, postgresql://...)');
    return null;
  }
  let u;
  try { u = new URL(v); } catch { throw new Error('DATABASE_URL is not a valid connection string'); }
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') throw new Error('DATABASE_URL must start with postgresql://');
  return v;
}

const intEnv = (name, def) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : def;
};

module.exports = Object.freeze({
  isProd,
  port: intEnv('PORT', 3000),
  dataDir,
  databaseUrl: parseDatabaseUrl(process.env.DATABASE_URL),
  dbPoolMax: intEnv('DB_POOL_MAX', 5), // max open database connections
  // Supabase's database CA certificate (PEM text, from Project Settings → Database → SSL). Literal \n are turned into newlines.
  databaseCaCert: process.env.DATABASE_CA_CERT ? process.env.DATABASE_CA_CERT.replace(/\\n/g, '\n') : null,
  masterKey: loadMasterKey(),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  // Public URL of the site, e.g. https://packscanner.example.com. Used to verify request origins.
  appOrigin: parseOrigin(process.env.APP_ORIGIN),
  supabaseUrl: parseSupabaseUrl(process.env.SUPABASE_URL),
  supabaseAnonKey: requiredEnv('SUPABASE_ANON_KEY'), // public by design; Row Level Security protects Flashtastic's data
  // Multiplies every rate limit (e.g. 2 = twice as many requests allowed). The test suite raises it.
  rateLimitScale: Number(process.env.RATE_LIMIT_SCALE) > 0 ? Number(process.env.RATE_LIMIT_SCALE) : 1,
  maxCodesPerUser: intEnv('MAX_CODES_PER_USER', 5000),
});

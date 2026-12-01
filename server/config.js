'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const isProd = process.env.NODE_ENV === 'production';
const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
fs.mkdirSync(dataDir, { recursive: true });

// 32-byte master key (base64). Encrypts saved codes; losing it means losing the codes.
function loadMasterKey() {
  let b64 = process.env.ENCRYPTION_KEY;
  if (!b64) {
    if (isProd) throw new Error('ENCRYPTION_KEY must be set in production. Generate one with: npm run gen-key');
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

// PostgreSQL connection string, e.g. Neon's postgresql://user:password@ep-xxx.neon.tech/neondb?sslmode=require
function parseDatabaseUrl(v) {
  if (!v) {
    if (isProd) throw new Error('DATABASE_URL must be set in production (your Neon connection string, postgresql://...)');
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
  masterKey: loadMasterKey(),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  // Public URL of the site, e.g. https://packscanner.example.com. Used to verify request origins.
  appOrigin: parseOrigin(process.env.APP_ORIGIN),
  // Sign-up from the website is off unless REGISTRATION=open. Create accounts with: npm run create-user -- <name>
  registrationOpen: process.env.REGISTRATION === 'open',
  maxUsers: intEnv('MAX_USERS', 1000),
  // Multiplies every rate limit (e.g. 2 = twice as many requests allowed). The test suite raises it.
  rateLimitScale: Number(process.env.RATE_LIMIT_SCALE) > 0 ? Number(process.env.RATE_LIMIT_SCALE) : 1,
  maxCodesPerUser: intEnv('MAX_CODES_PER_USER', 5000),
  sessionIdleMs: 7 * 24 * 3600 * 1000,      // log out after 7 days of no use
  sessionMaxMs: 30 * 24 * 3600 * 1000,      // and always after 30 days
  lockoutThreshold: 10,                     // failed logins before a temporary lock
  lockoutMs: 15 * 60 * 1000,
  cookieName: isProd ? '__Host-psid' : 'psid',
});

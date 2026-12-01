'use strict';
const crypto = require('crypto');
const { promisify } = require('util');
const config = require('./config');

const scrypt = promisify(crypto.scrypt);

// Separate keys for encryption and lookup hashes, both derived from the master key.
const encKey = Buffer.from(crypto.hkdfSync('sha256', config.masterKey, Buffer.alloc(0), 'packscanner:enc:v1', 32));
const macKey = Buffer.from(crypto.hkdfSync('sha256', config.masterKey, Buffer.alloc(0), 'packscanner:mac:v1', 32));

/* ---------- passwords: scrypt (OWASP: N=2^14, r=8, p=5, ~16 MB per hash) ---------- */
const SCRYPT = { N: 2 ** 14, r: 8, p: 5, keylen: 32 };

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, SCRYPT.keylen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(actual, expected);
}

// Used when a username doesn't exist, so failed logins take the same time either way.
let dummyHash = null;
async function burnPasswordCheck(password) {
  if (!dummyHash) dummyHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword(password, dummyHash);
  return false;
}

/* ---------- field encryption: AES-256-GCM, bound to the owner via AAD ---------- */
function encrypt(plaintext, userId) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), ct]); // [version][iv 12][tag 16][ciphertext]
}

function decrypt(blob, userId) {
  const buf = Buffer.from(blob);
  if (buf[0] !== 1) throw new Error('Unknown ciphertext version');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, buf.subarray(1, 13));
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(buf.subarray(13, 29));
  return Buffer.concat([decipher.update(buf.subarray(29)), decipher.final()]).toString('utf8');
}

// Deterministic per-user fingerprint of a code, so duplicates can be detected without decrypting.
function codeFingerprint(userId, code) {
  return crypto.createHmac('sha256', macKey).update(userId + '\n' + code).digest('hex');
}

/* ---------- tokens ---------- */
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { hashPassword, verifyPassword, burnPasswordCheck, encrypt, decrypt, codeFingerprint, randomToken, sha256, safeEqual };

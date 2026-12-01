'use strict';
const crypto = require('crypto');
const config = require('./config');

// Separate keys for encryption and lookup hashes, both derived from the master key.
const encKey = Buffer.from(crypto.hkdfSync('sha256', config.masterKey, Buffer.alloc(0), 'packscanner:enc:v1', 32));
const macKey = Buffer.from(crypto.hkdfSync('sha256', config.masterKey, Buffer.alloc(0), 'packscanner:mac:v1', 32));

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

module.exports = { encrypt, decrypt, codeFingerprint };

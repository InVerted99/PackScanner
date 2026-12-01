'use strict';
// Usage: npm run reset-password -- <username>
// Sets a new random password, unlocks the account and signs out all of its devices.
const crypto = require('crypto');
const db = require('../server/db');
const { q } = db;
const { hashPassword } = require('../server/crypto');

async function main() {
  const username = String(process.argv[2] || '').trim().toLowerCase();
  if (!username) { console.error('Usage: npm run reset-password -- <username>'); return 1; }
  const user = await q.userByName(username);
  if (!user) { console.error(`No user named "${username}"`); return 1; }
  const password = crypto.randomBytes(12).toString('base64url');
  await q.setPasswordAndRevoke(await hashPassword(password), user.id);
  console.log(`New temporary password for ${user.username}: ${password}`);
  console.log('Ask them to sign in and change it under Account → Change password.');
  return 0;
}

main()
  .catch(e => { console.error('Failed:', e.message); return 1; })
  .then(async (code) => { await db.close().catch(() => {}); process.exitCode = code; });

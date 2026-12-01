'use strict';
// Usage: npm run create-user -- <username>
// Creates an account with a random temporary password. Works even when website sign-up is closed.
const crypto = require('crypto');
const db = require('../server/db');
const { q } = db;
const { hashPassword } = require('../server/crypto');
const { schemas } = require('../server/validate');

async function main() {
  const password = crypto.randomBytes(12).toString('base64url');
  const parsed = schemas.register.safeParse({ username: String(process.argv[2] || ''), password });
  if (!parsed.success) {
    console.error('Usage: npm run create-user -- <username>');
    console.error(parsed.error.issues.map(i => '  ' + i.message).join('\n'));
    return 1;
  }
  const { username } = parsed.data;
  if (await q.userByName(username)) { console.error(`A user named "${username}" already exists.`); return 1; }
  await q.insertUser(crypto.randomUUID(), username, await hashPassword(password), Date.now(), true);
  console.log(`Created account "${username}".`);
  console.log(`Temporary password: ${password}`);
  console.log('They will be asked to choose their own password at first sign-in.');
  return 0;
}

main()
  .catch(e => { console.error('Failed:', e.message); return 1; })
  .then(async (code) => { await db.close().catch(() => {}); process.exitCode = code; });

// Reset an account's password: npm run reset-password -- <username>
// Prints a new random password and signs the account out everywhere.
// With the file store, stop the server first (it keeps the data file locked).
const crypto = require('node:crypto');
const path = require('node:path');
const { createStore, isFileLocked } = require('../store');
const { hashPassword } = require('../auth');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const LENGTH = 12;

// Random alphanumeric password; rejection sampling avoids modulo bias.
function generatePassword() {
  const limit = 256 - (256 % ALPHABET.length);
  let out = '';
  while (out.length < LENGTH) {
    for (const b of crypto.randomBytes(LENGTH * 2)) {
      if (b < limit && out.length < LENGTH) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return out;
}

async function resetPassword(store, username) {
  const user = await store.getUserByName(username);
  if (!user) return { error: `No account named "${username}".` };
  if (user.guest || !user.passwordHash) {
    return { error: 'That account is a guest: guests have no password; they can add one in the game.' };
  }
  const password = generatePassword();
  await store.setPassword(user.id, await hashPassword(password));
  await store.deleteUserSessions(user.id);
  return { password };
}

async function main() {
  const name = process.argv[2];
  if (!name) {
    console.error('Usage: npm run reset-password -- <username>');
    return 1;
  }
  if (!process.env.DATABASE_URL) {
    const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
    if (isFileLocked(dir)) {
      console.error('The game server is using this data folder. Stop the server first, then run this again.');
      return 1;
    }
  }
  const store = createStore(process.env);
  await store.init();
  try {
    const res = await resetPassword(store, name);
    if (res.error) {
      console.error(res.error);
      return 1;
    }
    console.log(`New password for ${name}: ${res.password}`);
    return 0;
  } finally {
    await store.close();
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error('Reset failed:', e.message);
      process.exit(1);
    }
  );
}

module.exports = { resetPassword, generatePassword };

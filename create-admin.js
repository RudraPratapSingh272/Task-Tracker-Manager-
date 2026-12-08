/**
 * Create (or reset the password of) an administrator from the command line.
 *   npm run create-admin -- <username> <password> "<Full Name>" [email]
 */
import bcrypt from 'bcryptjs';
import { pool, q, qOne } from '../db.js';

const [username, password, name = 'Administrator', email = null] = process.argv.slice(2);
if (!username || !password || password.length < 8) {
  console.error('Usage: npm run create-admin -- <username> <password(min 8)> "<Full Name>" [email]');
  process.exit(1);
}
try {
  const hash = await bcrypt.hash(password, 12);
  // Reuse the account that already has this username or email, so no duplicate admins are created
  const existing = await qOne('SELECT id FROM users WHERE username = ? OR (? IS NOT NULL AND LOWER(email) = LOWER(?)) ORDER BY username = ? DESC LIMIT 1', [username.toLowerCase(), email, email, username.toLowerCase()]);
  if (existing) {
    await q("UPDATE users SET password_hash = ?, role = 'admin', is_active = 1 WHERE id = ?", [hash, existing.id]);
    console.log(`✔ Updated existing account #${existing.id} → admin, password reset.`);
  } else {
    await q("INSERT INTO users (name, username, email, password_hash, role, designation) VALUES (?,?,?,?, 'admin', 'Administrator')",
      [name, username.toLowerCase(), email, hash]);
    console.log(`✔ Created admin "${username}".`);
  }
} catch (e) {
  console.error('✖', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}

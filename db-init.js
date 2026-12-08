/** Creates all tables and seed data from database/schema.sql, then applies database/migrations/*.sql. Safe to re-run. */
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { ROOT, config } from '../config.js';
import { pool } from '../db.js';
import { ensureSchema } from '../schema-upgrade.js';

const conn = await mysql.createConnection({ ...config.db, multipleStatements: true, charset: 'utf8mb4' });
try {
  await conn.query(fs.readFileSync(path.join(ROOT, 'database/schema.sql'), 'utf8'));
  const dir = path.join(ROOT, 'database/migrations');
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort() : []) {
    await conn.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    console.log('  applied', f);
  }
  await ensureSchema();
  console.log('✔ Database schema is ready. Next: open /setup in the browser or run "npm run create-admin".');
} catch (e) {
  console.error('✖ Database setup failed:', e.message);
  process.exitCode = 1;
} finally {
  await conn.end();
  await pool.end();
}

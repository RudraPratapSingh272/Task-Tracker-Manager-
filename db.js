import mysql from 'mysql2/promise';
import { config } from './config.js';

/** MySQL offset string for the app timezone, e.g. "+05:30". */
export function tzOffset() {
  const min = -new Date().getTimezoneOffset();
  const sign = min >= 0 ? '+' : '-';
  const a = Math.abs(min);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

export const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 8,
  charset: 'utf8mb4',
  dateStrings: true,          // DATE/DATETIME come back as 'YYYY-MM-DD[ HH:MM:SS]' strings
  supportBigNumbers: true,
  bigNumberStrings: false,
  decimalNumbers: true,
});

// Keep MySQL NOW()/CURDATE() in the same timezone as Node.
pool.pool.on('connection', (conn) => conn.query(`SET time_zone = '${tzOffset()}'`));

/** Run a statement. Returns rows for SELECT, ResultSetHeader otherwise. */
export async function q(sql, params = [], conn = pool) {
  const [res] = await conn.query(sql, params);
  return res;
}
export async function qOne(sql, params = [], conn = pool) {
  const rows = await q(sql, params, conn);
  return rows[0] ?? null;
}
export async function qAll(sql, params = [], conn = pool) {
  return q(sql, params, conn);
}
export async function qVal(sql, params = [], conn = pool) {
  const row = await qOne(sql, params, conn);
  return row ? Object.values(row)[0] : null;
}

/** Run fn(conn) inside a transaction. */
export async function tx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

let settingsCache = null;
let settingsAt = 0;
export async function setting(name, def = null) {
  if (!settingsCache || Date.now() - settingsAt > 30000) {
    settingsCache = Object.fromEntries((await qAll('SELECT name, value FROM settings')).map((r) => [r.name, r.value]));
    settingsAt = Date.now();
  }
  return settingsCache[name] ?? def;
}
export function clearSettingsCache() { settingsCache = null; }

/**
 * Run the whole app locally with ONE command:   npm run local
 *
 *  1. starts a private MySQL server for this project (data kept in ./.localdb, port 3307)
 *  2. creates / upgrades the database tables
 *  3. starts the app on http://localhost:3000
 *
 * Press Ctrl+C to stop both. Your data stays in ./.localdb for next time.
 * For Hostinger / production use a real MySQL database instead (see INSTALL.md).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = path.join(ROOT, '.localdb', 'data');
const PORT = Number(process.env.LOCAL_DB_PORT || 3307);
const DB_NAME = 'fgtasks';
const exe = os.platform() === 'win32' ? '.exe' : '';
const log = (m) => console.log(`\x1b[36m[local]\x1b[0m ${m}`);

/** Find a MySQL server binary: env override → previously downloaded copy → download one. */
async function findMysqld() {
  if (process.env.MYSQLD_PATH && fs.existsSync(process.env.MYSQLD_PATH)) return process.env.MYSQLD_PATH;
  const cache = path.join(os.tmpdir(), 'mysqlmsn', 'binaries');
  const scan = () => {
    if (!fs.existsSync(cache)) return null;
    for (const v of fs.readdirSync(cache).sort().reverse()) {
      const p = path.join(cache, v, 'mysql', 'bin', 'mysqld' + exe);
      if (fs.existsSync(p)) return p;
    }
    return null;
  };
  let found = scan();
  if (found) return found;
  log('Downloading MySQL (first run only, ~200 MB)…');
  const { createDB } = await import('mysql-memory-server');
  const tmp = await createDB({ logLevel: 'ERROR' });
  await tmp.stop();
  found = scan();
  if (!found) throw new Error('Could not download MySQL. Install MySQL yourself and set MYSQLD_PATH to mysqld' + exe);
  return found;
}

const portOpen = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.once('connect', () => { s.end(); resolve(true); });
  s.once('error', () => resolve(false));
});

async function waitForMysql(timeoutMs = 60000) {
  const mysql = (await import('mysql2/promise')).default;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const c = await mysql.createConnection({ host: '127.0.0.1', port: PORT, user: 'root' });
      await c.query(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      const [[{ n }]] = await c.query(`SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = ? AND table_name = 'users'`, [DB_NAME]);
      let users = 0;
      if (n) [[{ users }]] = await c.query(`SELECT COUNT(*) users FROM \`${DB_NAME}\`.users`);
      await c.end();
      return users;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`MySQL did not start on port ${PORT}. See .localdb/error.log`);
}

const mysqld = await findMysqld();
const bin = path.dirname(mysqld);
let db = null;

// ---------------------------------------------------------------- 1. MySQL
if (await portOpen(PORT)) {
  log(`MySQL is already running on port ${PORT} – using it.`);
} else {
  if (!fs.existsSync(path.join(DATA, 'mysql'))) {
    log('Creating the local database folder (.localdb) – first run only…');
    fs.mkdirSync(DATA, { recursive: true });
    const r = spawnSync(mysqld, ['--no-defaults', `--datadir=${DATA}`, '--initialize-insecure'], { encoding: 'utf8' });
    if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
  }
  log(`Starting MySQL on port ${PORT}…`);
  db = spawn(mysqld, ['--no-defaults', `--datadir=${DATA}`, `--port=${PORT}`, '--bind-address=127.0.0.1', '--mysqlx=OFF',
    `--log-error=${path.join(ROOT, '.localdb', 'error.log')}`, '--innodb-doublewrite=OFF'], { stdio: 'ignore' });
  db.on('exit', (code) => { if (!stopping) { log(`MySQL stopped unexpectedly (code ${code}). See .localdb/error.log`); process.exit(1); } });
}
let stopping = false;
const users = await waitForMysql();
log('MySQL is ready.');

// ---------------------------------------------------------------- 2. tables
const env = { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: String(PORT), DB_USER: 'root', DB_PASS: '', DB_NAME };
const init = spawnSync(process.execPath, [path.join(ROOT, 'server', 'scripts', 'db-init.js')], { env, encoding: 'utf8' });
if (init.status !== 0) { console.error(init.stdout, init.stderr); await stop(1); }
log('Database tables are ready.');

// ---------------------------------------------------------------- 3. app
const APP_PORT = Number(process.env.PORT || 3000);
if (await portOpen(APP_PORT)) {
  log(`\x1b[33mPort ${APP_PORT} is already in use – the app may already be running in another window.\x1b[0m`);
  log(`Close that window (Ctrl+C), or start on another port:  set PORT=3001 && npm run local`);
  await stop(1);
}
const app = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { env, stdio: 'inherit' });
app.on('exit', (code) => { if (!stopping) stop(code ?? 0); });
setTimeout(() => {
  log('──────────────────────────────────────────────');
  log('App running at  \x1b[1mhttp://localhost:3000\x1b[0m');
  if (!users) log('No accounts yet – open http://localhost:3000/setup to create the administrator.');
  log('Press Ctrl+C to stop.');
  log('──────────────────────────────────────────────');
}, 1500);

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  log('Stopping…');
  try { app?.kill(); } catch { /* already stopped */ }
  if (db) {
    // Graceful MySQL shutdown so data is flushed to disk
    spawnSync(path.join(bin, 'mysqladmin' + exe), ['-u', 'root', '-h', '127.0.0.1', `-P${PORT}`, 'shutdown'], { stdio: 'ignore' });
    await new Promise((r) => { const t = setTimeout(() => { try { db.kill(); } catch { /* gone */ } r(); }, 15000); db.once('exit', () => { clearTimeout(t); r(); }); });
  }
  process.exit(code);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

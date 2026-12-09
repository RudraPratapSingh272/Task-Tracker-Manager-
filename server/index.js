/**
 * Task Tracker
 * Node.js (Express) server: HTML pages, REST API, AI endpoints, background jobs.
 */
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { ROOT, config } from './config.js';
import { pool, q, qVal, setting } from './db.js';
import { sessionMiddleware, loadUser, requirePage, csrfToken, csrfValid, attemptLogin, hashPassword } from './auth.js';
import { apiRouter } from './routes/api.js';
import { renderPage } from './views/layout.js';
import { pages } from './views/pages.js';
import { loginPage, setupPage } from './views/auth.js';
import { accountRouter, signupAllowed } from './routes/account.js';
import { isAdmin, canEditTasks, membersCanCreate } from './services/tasks.js';
import { runDueJobs, startScheduler } from './jobs/scheduler.js';
import { ensureSchema } from './schema-upgrade.js';

const app = express();
const isVercel = process.env.VERCEL === '1';
if (config.app.trustProxy) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // blob: is needed for the voice microphone's AudioWorklet module (created in the browser)
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'blob:'],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://cdn.jsdelivr.net', 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      // Gemini Live WebSocket + AudioWorklet loaded from a blob URL
      connectSrc: ["'self'", 'https://cdn.jsdelivr.net', 'wss://generativelanguage.googleapis.com'],
      workerSrc: ["'self'", 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      frameAncestors: ["'self'"],
      upgradeInsecureRequests: config.env === 'production' ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use((_req, res, next) => { res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()'); next(); });

app.use('/assets', express.static(path.join(ROOT, 'public/assets'), { maxAge: config.env === 'production' ? '7d' : 0 }));
app.get('/favicon.ico', (_req, res) => res.redirect(301, '/assets/img/favicon.svg'));
app.get('/healthz', async (_req, res) => {
  try { await qVal('SELECT 1'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
});
app.get('/api/cron', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(503).json({ ok: false, error: 'CRON_SECRET is not configured.' });
  if (req.get('authorization') !== `Bearer ${secret}`) return res.status(401).json({ ok: false, error: 'Unauthorized.' });
  try {
    await runDueJobs();
    res.json({ ok: true });
  } catch (e) {
    console.error('[cron]', e);
    res.status(500).json({ ok: false, error: 'Scheduled jobs failed.' });
  }
});

app.use(sessionMiddleware());
app.use(loadUser);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

// ---------------------------------------------------------------- API
app.use('/api', apiRouter);

// ---------------------------------------------------------------- account pages (sign-up, password reset)
app.use(accountRouter);

// ---------------------------------------------------------------- auth pages
const usersExist = async () => Number(await qVal('SELECT COUNT(*) FROM users')) > 0;

app.get('/', (req, res) => res.redirect(req.user ? '/dashboard' : '/login'));

app.get('/login', async (req, res, next) => {
  try {
    if (!(await usersExist())) return res.redirect('/setup');
    if (req.user) return res.redirect('/dashboard');
    res.send(loginPage({ csrf: csrfToken(req), allowSignup: await signupAllowed() }));
  } catch (e) { next(e); }
});

app.post('/login', async (req, res, next) => {
  try {
    const username = String(req.body.username || '');
    if (!csrfValid(req, req.body._csrf)) return res.status(419).send(loginPage({ csrf: csrfToken(req), error: 'Your session expired. Please try again.', username, allowSignup: await signupAllowed() }));
    const [ok, error] = await attemptLogin(req, username, String(req.body.password || ''));
    if (ok) return req.session.save(() => res.redirect('/dashboard'));
    res.status(401).send(loginPage({ csrf: csrfToken(req), error, username, allowSignup: await signupAllowed() }));
  } catch (e) { next(e); }
});

app.get('/logout', (req, res) => req.session.destroy(() => { res.clearCookie('fgsid'); res.redirect('/login'); }));

async function setupState() {
  const checks = { 'Node.js 20+': Number(process.versions.node.split('.')[0]) >= 20 };
  let dbError = null, schemaOk = false;
  try {
    schemaOk = Number(await qVal("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('users','tasks','ai_action_logs')")) >= 3;
  } catch (e) { dbError = e.message; }
  checks['Database connection'] = dbError === null;
  checks['Schema imported'] = schemaOk;
  checks['Gemini API key set'] = !!config.ai.apiKey && config.ai.apiKey !== 'CHANGE_ME';
  checks['SMTP enabled'] = config.mail.enabled;
  return { checks, dbError, schemaOk };
}

app.get('/setup', async (req, res, next) => {
  try {
    const st = await setupState();
    if (st.schemaOk && (await usersExist())) return res.redirect('/login');
    res.send(setupPage({ csrf: csrfToken(req), ...st }));
  } catch (e) { next(e); }
});

app.post('/setup', async (req, res, next) => {
  try {
    const st = await setupState();
    if (!st.schemaOk) return res.send(setupPage({ csrf: csrfToken(req), ...st }));
    if (await usersExist()) return res.redirect('/login');
    const b = req.body;
    const name = String(b.name || '').trim();
    const username = String(b.username || '').trim().toLowerCase();
    const email = String(b.email || '').trim();
    const password = String(b.password || '');
    let error = null;
    if (!csrfValid(req, b._csrf)) error = 'Session expired, please retry.';
    else if (!name || !/^[a-z0-9._-]{3,60}$/.test(username)) error = 'Enter a name and a username of 3–60 letters/numbers.';
    else if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) error = 'Invalid email address.';
    else if (password.length < 8) error = 'Password must be at least 8 characters.';
    if (error) return res.send(setupPage({ csrf: csrfToken(req), ...st, error, values: b }));

    // INSERT … SELECT guarded by NOT EXISTS so two concurrent submissions cannot create two admins
    await q(`INSERT INTO users (name, username, email, password_hash, role, designation)
      SELECT ?, ?, ?, ?, 'admin', 'Administrator' FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM users)`,
    [name, username, email || null, await hashPassword(password)]);
    await attemptLogin(req, username, password);
    req.session.save(() => res.redirect('/dashboard'));
  } catch (e) { next(e); }
});

// ---------------------------------------------------------------- app pages
async function page(req, res, key, opts = {}) {
  const u = req.user;
  const canCreate = canEditTasks(u) || (await membersCanCreate());
  const p = pages[key](u, { canCreate, ...opts });
  if (p.adminOnly && !isAdmin(u)) return res.redirect('/dashboard?denied=1');
  if (p.editorsOnly && !canEditTasks(u)) return res.redirect('/dashboard?denied=1');
  res.send(renderPage({
    ...p, user: u, csrf: csrfToken(req), canCreate,
    voiceRepliesDefault: (await setting('voice_replies_default', '0')) === '1',
    denied: req.query.denied === '1',
  }));
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const mineFlag = (req) => req.query.mine === '1';

app.get('/dashboard', requirePage(), wrap((req, res) => page(req, res, 'dashboard')));
app.get('/tasks', requirePage(), wrap((req, res) => page(req, res, 'tasks')));
app.get('/my-tasks', requirePage(), wrap((req, res) => page(req, res, 'tasks', { mine: true })));
app.get('/task', requirePage(), wrap((req, res) => page(req, res, 'task', { taskId: Number(req.query.id) || 0 })));
app.get('/task-create', requirePage(), wrap(async (req, res) => {
  const editId = Number(req.query.id) || 0;
  if (editId && !canEditTasks(req.user)) return res.redirect(`/task?id=${editId}`);
  if (!editId && !canEditTasks(req.user) && !(await membersCanCreate())) return res.redirect('/dashboard?denied=1');
  return page(req, res, 'task-create', { editId });
}));
app.get('/board', requirePage(), wrap((req, res) => page(req, res, 'kanban', { mine: mineFlag(req) })));
app.get('/kanban', (req, res) => res.redirect(301, '/board' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '')));
app.get('/calendar', requirePage(), wrap((req, res) => page(req, res, 'calendar', { mine: mineFlag(req) })));
app.get('/team', requirePage(), wrap((req, res) => page(req, res, 'team')));
app.get('/reports', requirePage(), wrap((req, res) => page(req, res, 'reports')));
app.get('/notifications', requirePage(), wrap((req, res) => page(req, res, 'notifications')));
app.get('/activity', requirePage(), wrap((req, res) => page(req, res, 'activity')));
app.get('/settings', requirePage(true), wrap((req, res) => page(req, res, 'settings')));
app.get('/profile', requirePage(), wrap((req, res) => page(req, res, 'profile')));

// Old .php / .html links → clean URLs
app.get(/^\/([a-z-]+)\.(php|html)$/, (req, res) => res.redirect(301, '/' + req.params[0] + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '')));

app.use((req, res) => {
  if (req.path.startsWith('/api')) return res.status(404).json({ ok: false, error: 'Not found' });
  res.status(404).send('<!doctype html><meta charset="utf-8"><title>Not found</title><div style="font-family:system-ui;padding:60px;text-align:center"><h1>404</h1><p>Page not found.</p><a href="/dashboard">Go to dashboard</a></div>');
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  console.error('[server]', err);
  if (res.headersSent) return;
  const dbDown = ['ECONNREFUSED', 'ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'ENOTFOUND'].includes(err.code);
  const msg = dbDown ? 'Database connection failed. Check DB_* settings in .env.' : (config.env === 'production' ? 'Something went wrong.' : err.message);
  if (req.path.startsWith('/api')) return res.status(500).json({ ok: false, error: msg });
  res.status(500).send(`<!doctype html><meta charset="utf-8"><title>Error</title><div style="font-family:system-ui;padding:60px;text-align:center"><h1>Something went wrong</h1><p>${msg.replace(/</g, '&lt;')}</p></div>`);
});

// Upgrade older databases before accepting requests (no-op when already current).
try { await ensureSchema(); } catch (e) { console.error('[schema] upgrade check failed:', e.message); }

export default app;

if (!isVercel) {
  const server = app.listen(config.port, () => {
    console.log(`[app] ${config.app.name} listening on port ${config.port} (${config.env}, TZ ${config.app.tz})`);
    if (config.internalScheduler) startScheduler();
  });

  const shutdown = () => server.close(() => pool.end().finally(() => process.exit(0)));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

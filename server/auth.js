import crypto from 'node:crypto';
import session from 'express-session';
import MySQLStoreFactory from 'express-mysql-session';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { pool, q, qOne, qAll } from './db.js';

const IDLE_MS = 8 * 60 * 60 * 1000;

const MySQLStore = MySQLStoreFactory(session);

export function sessionMiddleware() {
  const store = new MySQLStore({ createDatabaseTable: true, clearExpired: true, checkExpirationInterval: 15 * 60 * 1000, expiration: IDLE_MS }, pool);
  return session({
    name: 'fgsid',
    secret: config.app.sessionSecret,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    proxy: config.app.trustProxy,
    cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge: IDLE_MS },
  });
}

export function csrfToken(req) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(32).toString('hex');
  return req.session.csrf;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
export const csrfValid = (req, sent) => safeEqual(req.session.csrf, sent);

/** Loads req.user (active users only) for every request. */
export async function loadUser(req, _res, next) {
  req.user = null;
  try {
    if (req.session?.userId) {
      req.user = await qOne('SELECT id, name, username, email, role, designation, phone, avatar_color, email_notifications FROM users WHERE id = ? AND is_active = 1', [req.session.userId]);
      if (!req.user) delete req.session.userId;
      else await loadScope(req.user);
    }
    next();
  } catch (e) { next(e); }
}

/**
 * Attach the user's team scope:
 *  u.teamIds – teams they belong to
 *  u.ledIds  – for team leads: every member of the teams they lead (including themselves)
 */
export async function loadScope(u) {
  const rows = await qAll('SELECT team_id, is_lead FROM team_members WHERE user_id = ?', [u.id]).catch(() => []);
  u.teamIds = rows.map((r) => Number(r.team_id));
  const led = rows.filter((r) => Number(r.is_lead) === 1).map((r) => Number(r.team_id));
  u.ledTeamIds = led;
  u.ledIds = u.role === 'lead' && led.length
    ? [...new Set([Number(u.id), ...(await qAll('SELECT DISTINCT tm.user_id FROM team_members tm JOIN users x ON x.id = tm.user_id AND x.is_active = 1 WHERE tm.team_id IN (?)', [led])).map((r) => Number(r.user_id))])]
    : [];
  return u;
}

/** Page guard: redirect to /login (or dashboard for admin-only pages). */
export const requirePage = (adminOnly = false) => (req, res, next) => {
  if (!req.user) return res.redirect('/login');
  if (adminOnly && req.user.role !== 'admin') return res.redirect('/dashboard?denied=1');
  next();
};

export function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || '0.0.0.0').slice(0, 45);
}

export async function attemptLogin(req, username, password) {
  const login = String(username || '').trim();
  const user = await qOne('SELECT * FROM users WHERE (username = ? OR (email IS NOT NULL AND email = ?)) AND (is_active = 1 OR signup_pending = 1) LIMIT 1', [login, login]);
  if (!user || !(await bcrypt.compare(String(password || ''), user.password_hash))) {
    return [false, 'Invalid username or password.'];
  }
  if (Number(user.signup_pending) === 1) return [false, 'Your account is waiting for administrator approval. You will be able to sign in once it is approved.'];
  await new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));
  req.session.userId = user.id;
  req.session.csrf = crypto.randomBytes(32).toString('hex');
  await q('UPDATE users SET last_login_at = NOW() WHERE id = ?', [user.id]);
  return [true, null];
}

export const hashPassword = (p) => bcrypt.hash(p, 12);
export const verifyPassword = (p, h) => bcrypt.compare(String(p || ''), h);

/**
 * Account routes: self sign-up and password reset.
 */
import crypto from 'node:crypto';
import express from 'express';
import { config } from '../config.js';
import { q, qOne, qAll, qVal, setting } from '../db.js';
import { csrfToken, csrfValid, attemptLogin, hashPassword, clientIp } from '../auth.js';
import { registerPage, forgotPage, resetPage } from '../views/auth.js';
import { notifyUser } from '../services/notify.js';
import { sendMail, emailTemplate } from '../services/mailer.js';
import { esc, isEmail } from '../util.js';

export const accountRouter = express.Router();

export const signupAllowed = async () => (await setting('allow_signup', '1')) === '1';
const approvalRequired = async () => (await setting('signup_requires_approval', '1')) === '1';
const usersExist = async () => Number(await qVal('SELECT COUNT(*) FROM users')) > 0;
const AVATAR_COLORS = ['#1d4ed8', '#0891b2', '#7c3aed', '#059669', '#d97706', '#db2777', '#4f46e5', '#0f766e', '#b91c1c'];
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/** Count + record a rate-limited action (sign-up, reset) for this IP. */
async function overLimit(req, kind, max, minutes) {
  const ip = clientIp(req);
  const n = Number(await qVal(`SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND username LIKE ? AND created_at > (NOW() - INTERVAL ${Number(minutes)} MINUTE)`, [ip, `${kind}:%`]));
  if (n >= max) return true;
  await q('INSERT INTO login_attempts (ip, username) VALUES (?, ?)', [ip, `${kind}:`.slice(0, 60)]);
  return false;
}

/**
 * Create a member account from the sign-up form and notify the admins.
 * Returns { id, pending }.
 */
async function createAccount({ name, username, email, designation = null, passwordHash }) {
  const pending = await approvalRequired();
  const r = await q(`INSERT INTO users (name, username, email, password_hash, role, designation, avatar_color, is_active, signup_pending)
    VALUES (?, ?, ?, ?, 'member', ?, ?, ?, ?)`, [name, username, email, passwordHash, designation,
    AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)], pending ? 0 : 1, pending ? 1 : 0]);

  const admins = await qAll("SELECT id, email, email_notifications FROM users WHERE role = 'admin' AND is_active = 1");
  for (const a of admins) {
    await notifyUser(a.id, 'signup', pending ? `New account request: ${name}` : `New team member joined: ${name}`,
      `@${username} · ${email}${designation ? ' · ' + designation : ''}`);
    if (a.email && Number(a.email_notifications) === 1) {
      await sendMail({
        to: a.email, type: 'signup', userId: a.id, dedupeKey: `signup:${r.insertId}`,
        subject: pending ? `[Approval needed] New account: ${name}` : `New team member: ${name}`,
        html: emailTemplate(pending ? 'New account waiting for approval' : 'A new team member has joined',
          pending ? `${esc(name)} created an account. Approve or reject it in <strong>Team Members</strong>.` : `${esc(name)} created an account and can now be assigned tasks.`,
          { Name: name, Username: '@' + username, Email: email, Designation: designation || '—' },
          `${config.app.url}/team`, 'Open Team Members'),
      });
    }
  }
  return { id: r.insertId, pending };
}

const PENDING_MSG = 'Your account has been created and sent to an administrator for approval. You will be able to sign in as soon as it is approved.';

// ---------------------------------------------------------------- sign-up
accountRouter.get('/register', wrap(async (req, res) => {
  if (req.user) return res.redirect('/dashboard');
  if (!(await usersExist())) return res.redirect('/setup');
  if (!(await signupAllowed())) return res.redirect('/login');
  res.send(registerPage({ csrf: csrfToken(req) }));
}));

accountRouter.post('/register', wrap(async (req, res) => {
  if (!(await signupAllowed())) return res.redirect('/login');
  const b = req.body;
  const values = { name: b.name, username: b.username, email: b.email, designation: b.designation };
  const fail = (error, status = 422) => res.status(status).send(registerPage({ csrf: csrfToken(req), error, values }));
  if (!csrfValid(req, b._csrf)) return fail('Your session expired. Please try again.', 419);
  if (await overLimit(req, 'signup', 5, 60)) return fail('Too many sign-up attempts from this network. Please try again later.', 429);

  const name = String(b.name || '').trim().slice(0, 120);
  const username = String(b.username || '').trim().toLowerCase();
  const email = String(b.email || '').trim().toLowerCase();
  const designation = String(b.designation || '').trim().slice(0, 120) || null;
  const password = String(b.password || '');
  if (!name) return fail('Please enter your full name.');
  if (!/^[a-z0-9._-]{3,60}$/.test(username)) return fail('Username must be 3–60 characters: letters, numbers, dot, dash or underscore.');
  if (!isEmail(email)) return fail('Please enter a valid email address.');
  if (password.length < 8) return fail('Password must be at least 8 characters.');
  if (password !== String(b.confirm || '')) return fail('The two passwords do not match.');
  if (await qVal('SELECT 1 FROM users WHERE username = ?', [username])) return fail(`The username "${username}" is already taken.`);
  if (await qVal('SELECT 1 FROM users WHERE LOWER(email) = ?', [email])) return fail('An account with this email already exists. Try signing in instead.');

  const acc = await createAccount({ name, username, email, designation, passwordHash: await hashPassword(password) });
  if (acc.pending) return res.send(registerPage({ csrf: csrfToken(req), done: PENDING_MSG }));
  await attemptLogin(req, username, password);
  req.session.save(() => res.redirect('/dashboard'));
}));

// ---------------------------------------------------------------- password reset
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

accountRouter.get('/forgot-password', (req, res) => {
  if (req.user) return res.redirect('/profile');
  res.send(forgotPage({ csrf: csrfToken(req) }));
});

accountRouter.post('/forgot-password', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!csrfValid(req, req.body._csrf)) return res.status(419).send(forgotPage({ csrf: csrfToken(req), email, error: 'Your session expired. Please try again.' }));
  if (!isEmail(email)) return res.status(422).send(forgotPage({ csrf: csrfToken(req), email, error: 'Please enter a valid email address.' }));
  if (await overLimit(req, 'reset', 5, 60)) return res.status(429).send(forgotPage({ csrf: csrfToken(req), email, error: 'Too many reset requests. Please try again later.' }));

  // Same response whether or not the account exists, so emails can't be probed.
  const user = await qOne('SELECT id, name, email FROM users WHERE LOWER(email) = ? AND is_active = 1', [email]);
  if (user) {
    const token = crypto.randomBytes(32).toString('base64url');
    await q('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [user.id]); // only the newest link works
    await q('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, NOW() + INTERVAL 1 HOUR)', [user.id, sha256(token)]);
    const link = `${config.app.url}/reset-password?token=${token}`;
    const r = await sendMail({
      to: user.email, type: 'password_reset', userId: user.id, dedupeKey: `password_reset:${sha256(token).slice(0, 16)}`,
      subject: 'Reset your password',
      html: emailTemplate('Reset your password', `Hi ${esc(user.name)}, we received a request to reset your password. Click the button below to choose a new one. This link works once and expires in 1 hour. If you didn't request it, you can ignore this email.`,
        {}, link, 'Set a new password'),
    });
    if (config.env !== 'production' && r.status !== 'sent') console.log(`[dev] password reset link for ${user.email}: ${link}`);
  }
  res.send(forgotPage({ csrf: csrfToken(req), email, sent: true }));
}));

async function validReset(token) {
  if (!token || token.length < 20) return null;
  return qOne('SELECT pr.id, pr.user_id FROM password_resets pr JOIN users u ON u.id = pr.user_id WHERE pr.token_hash = ? AND pr.used_at IS NULL AND pr.expires_at > NOW() AND u.is_active = 1', [sha256(token)]);
}

accountRouter.get('/reset-password', wrap(async (req, res) => {
  const token = String(req.query.token || '');
  res.send(resetPage({ csrf: csrfToken(req), token, invalid: !(await validReset(token)) }));
}));

accountRouter.post('/reset-password', wrap(async (req, res) => {
  const token = String(req.body.token || '');
  const again = (error, status = 422) => res.status(status).send(resetPage({ csrf: csrfToken(req), token, error }));
  if (!csrfValid(req, req.body._csrf)) return again('Your session expired. Please try again.', 419);
  const reset = await validReset(token);
  if (!reset) return res.status(410).send(resetPage({ csrf: csrfToken(req), token, invalid: true }));
  const password = String(req.body.password || '');
  if (password.length < 8) return again('Password must be at least 8 characters.');
  if (password !== String(req.body.confirm || '')) return again('The two passwords do not match.');
  await q('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), reset.user_id]);
  await q('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [reset.user_id]);
  // Sign out every existing session for this user
  await q("DELETE FROM sessions WHERE data LIKE ?", [`%"userId":${Number(reset.user_id)},%`]).catch(() => {});
  res.send(resetPage({ csrf: csrfToken(req), token, done: true }));
}));

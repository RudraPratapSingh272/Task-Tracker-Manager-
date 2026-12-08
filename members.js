/**
 * Team members created on the fly (e.g. by Snoopy when a task is assigned to
 * someone who is not on the team yet).
 */
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { q, qOne, qAll, qVal } from '../db.js';
import { config } from '../config.js';
import { TaskError, isEmail, esc } from '../util.js';
import { sendMail, emailTemplate } from './mailer.js';

const AVATAR_COLORS = ['#1d4ed8', '#0891b2', '#7c3aed', '#059669', '#d97706', '#db2777', '#4f46e5', '#0f766e', '#b91c1c'];
const INVITE_HOURS = 72;

/** Levenshtein distance (small strings only). */
function distance(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

/** Existing members whose name is a likely typo of `name` ("Rahl" → Rahul Kumar). */
export async function similarMembers(name) {
  const n = String(name).trim().toLowerCase();
  const first = n.split(/\s+/)[0];
  const max = (s) => (s.length <= 4 ? 1 : 2);
  const roster = await qAll('SELECT id, name, designation FROM users WHERE is_active = 1');
  return roster.filter((m) => {
    const full = m.name.toLowerCase();
    const mFirst = full.split(/\s+/)[0];
    return distance(n, full) <= max(n) || distance(first, mFirst) <= max(first);
  });
}

/** "Neha Sharma" → "neha.sharma", made unique. */
export async function uniqueUsername(base) {
  let u = String(base || 'member').toLowerCase().replace(/[^a-z0-9._-]+/g, '.').replace(/^[._-]+|[._-]+$/g, '').slice(0, 50) || 'member';
  if (u.length < 3) u = (u + '.member').slice(0, 50);
  let candidate = u;
  for (let i = 2; await qVal('SELECT 1 FROM users WHERE username = ?', [candidate]); i++) candidate = `${u}${i}`;
  return candidate;
}

const tidyName = (s) => String(s).trim().replace(/\s+/g, ' ').split(' ')
  .map((w) => (w === w.toLowerCase() || w === w.toUpperCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w)).join(' ');

/** Does this look like a person's name (not a sentence or an id)? */
export const looksLikeName = (s) => /^[\p{L}][\p{L}.'-]*(\s+[\p{L}][\p{L}.'-]*){0,3}$/u.test(String(s || '').trim()) && String(s).trim().length <= 60;

/**
 * Add a team member (administrators only). Without an email the member can be
 * assigned tasks right away and an admin can set their password in Team Members;
 * with an email they get a link to set their own password.
 * Returns { id, name, username, email, designation, invite }.
 */
export async function createTeamMember({ name, email = null, designation = null }, u) {
  if (!u || u.role !== 'admin') throw new TaskError('Only administrators can add team members.', 403);
  if (!looksLikeName(name)) throw new TaskError(`"${name}" does not look like a person's name.`, 422, { code: 'invalid_name' });
  name = tidyName(name).slice(0, 120);
  email = email ? String(email).trim().toLowerCase() : null;
  if (email && !isEmail(email)) throw new TaskError(`"${email}" is not a valid email address.`, 422);
  if (email && (await qVal('SELECT 1 FROM users WHERE LOWER(email) = ?', [email]))) {
    throw new TaskError(`Another member already uses the email ${email}.`, 409, { code: 'email_taken' });
  }
  const username = await uniqueUsername(name);
  const hash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 12); // unusable until they set one
  const r = await q(`INSERT INTO users (name, username, email, password_hash, role, designation, avatar_color, is_active, signup_pending)
    VALUES (?, ?, ?, ?, 'member', ?, ?, 1, 0)`,
  [name, username, email, hash, designation ? String(designation).trim().slice(0, 120) : null, AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]]);

  let invite = 'no email – an administrator can set a password in Team Members';
  if (email) {
    const token = crypto.randomBytes(32).toString('base64url');
    await q(`INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, NOW() + INTERVAL ${INVITE_HOURS} HOUR)`,
      [r.insertId, crypto.createHash('sha256').update(token).digest('hex')]);
    const link = `${config.app.url}/reset-password?token=${token}`;
    const m = await sendMail({
      to: email, type: 'member_invite', userId: r.insertId, dedupeKey: `member_invite:${r.insertId}`,
      subject: `You've been added to the ${config.app.name} team`,
      html: emailTemplate('Welcome to the team!', `Hi ${esc(name)}, ${esc(u.name)} added you to the ${esc(config.app.name)} Smart Task Manager. Set your password to sign in and see your tasks. This link is valid for ${INVITE_HOURS} hours.`,
        { Username: '@' + username, Email: email }, link, 'Set your password'),
    });
    invite = m.status === 'sent' ? `welcome email sent to ${email}` : `welcome email ${m.status}`;
    if (config.env !== 'production' && m.status !== 'sent') console.log(`[dev] set-password link for ${email}: ${link}`);
  }
  return { id: r.insertId, name, username, email, designation, invite };
}

/**
 * Resolve an assignee by name for an administrator. If nobody matches:
 *  - a likely typo of an existing member → "Did you mean …?" (code member_not_found + suggestions)
 *  - otherwise → code "new_member": the assistant should ask for the person's
 *    email and role, add them with add_team_member, then retry.
 * Returns { member, created: null }.
 */
export async function resolveOrCreateMember(raw, u, { resolveMember } = {}) {
  try {
    return { member: await resolveMember(raw), created: null };
  } catch (e) {
    if (e?.extra?.code !== 'member_not_found' || !u || u.role !== 'admin' || /^\d+$/.test(String(raw)) || !looksLikeName(raw)) throw e;
    // Someone with this name already asked for an account – approve them instead of adding a duplicate.
    const pending = await qOne('SELECT id, name FROM users WHERE signup_pending = 1 AND (LOWER(name) = LOWER(?) OR LOWER(name) LIKE LOWER(?))', [String(raw).trim(), `${String(raw).trim()} %`]);
    if (pending) {
      throw new TaskError(`${pending.name} has requested an account that is waiting for approval. Approve it in Team Members first, then assign the task.`, 409, { code: 'pending_member', name: pending.name });
    }
    const similar = await similarMembers(raw);
    if (similar.length) {
      throw new TaskError(`There is no team member named "${raw}". Did you mean ${similar.map((m) => m.name).join(' or ')}?`, 404, {
        code: 'member_not_found', suggestions: similar.map((m) => ({ id: m.id, name: m.name, designation: m.designation })),
      });
    }
    throw new TaskError(`${tidyName(raw)} is not on the team yet.`, 404, { code: 'new_member', name: tidyName(raw) });
  }
}

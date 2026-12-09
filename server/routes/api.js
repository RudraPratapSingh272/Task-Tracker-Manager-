/**
 * REST API.  /api?r=<route>
 * GET routes read; POST routes write and require the X-CSRF-Token header.
 * Every route requires a signed-in session and enforces role permissions.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { ROOT, config } from '../config.js';
import { q, qOne, qAll, qVal, clearSettingsCache } from '../db.js';
import { csrfToken, csrfValid, hashPassword, verifyPassword } from '../auth.js';
import { TaskError, today, addDays, isEmail, statusLabel, esc } from '../util.js';
import {
  isAdmin, canSeeAll, canEditTasks, isLead, inScope, assignableIds, ROLE_TITLES, membersCanCreate, taskList, taskGetFor, taskCreate, taskUpdate, taskDelete, undoAction, commentAdd, canManage, canProgress,
  logActivity, taskBrief,
} from '../services/tasks.js';
import { dashboardStats, weeklyCompletion, teamWorkload, generateReport } from '../services/reports.js';
import { assigneeEmail, notifyUser } from '../services/notify.js';
import { sendMail, emailTemplate } from '../services/mailer.js';
import { aiConfigured, chatTurn, chatConversation, chatStore, liveToken, speak, AiError } from '../ai/gemini.js';
import { executeTool } from '../ai/tools.js';

export const UPLOAD_DIR = process.env.VERCEL === '1'
  ? path.join('/tmp', 'task-tracker-uploads')
  : path.join(ROOT, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_EXT = ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'txt', 'zip', 'ino', 'py', 'json', 'mp4'];
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: config.app.maxUploadBytes, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, ALLOWED_EXT.includes(path.extname(file.originalname).slice(1).toLowerCase())),
});

const POST_ROUTES = new Set([
  'tasks.create', 'tasks.update', 'tasks.delete', 'tasks.undo', 'tasks.move', 'comments.add', 'attachments.upload', 'attachments.delete',
  'team.save', 'team.delete', 'team.approve', 'team.reject', 'teams.save', 'teams.delete', 'teams.add_member', 'teams.remove_member', 'teams.set_lead', 'users.set_role', 'notifications.read', 'settings.save', 'profile.save', 'profile.password', 'categories.save', 'categories.delete',
  'ai.chat', 'ai.new', 'ai.tool', 'ai.log', 'ai.live_token', 'ai.tts',
]);

class HttpError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const fail = (msg, status = 400) => { throw new HttpError(msg, status); };
const requireAdmin = (u) => { if (!isAdmin(u)) fail('Only administrators can do this.', 403); };
const int = (v) => Number.parseInt(v, 10) || 0;

export const apiRouter = express.Router();

apiRouter.all('/', (req, res, next) => {
  const route = String(req.query.r || '');
  if (!req.user) return res.status(401).json({ ok: false, error: 'Not signed in.' });
  if (POST_ROUTES.has(route) && req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  if (req.method !== 'GET' && req.method !== 'HEAD' && !csrfValid(req, req.get('X-CSRF-Token'))) {
    return res.status(419).json({ ok: false, error: 'Your session expired. Please reload the page.' });
  }
  if (route === 'attachments.upload') {
    return upload.single('file')(req, res, (err) => {
      if (err) return res.status(422).json({ ok: false, error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large.' : err.message });
      next();
    });
  }
  next();
}, async (req, res) => {
  const route = String(req.query.r || '');
  const u = req.user;
  const b = req.body || {};
  const input = (k, d = null) => (b[k] !== undefined ? b[k] : req.query[k] !== undefined ? req.query[k] : d);
  try {
    const handler = ROUTES[route];
    if (!handler) fail('Unknown route: ' + route, 404);
    const out = await handler({ req, res, u, b, input });
    if (out !== undefined && !res.headersSent) res.json({ ok: true, ...out });
  } catch (e) {
    if (res.headersSent) return;
    if (e instanceof TaskError) return res.status(e.status).json({ ok: false, error: e.message, ...e.extra });
    if (e instanceof HttpError || e instanceof AiError) return res.status(e.status).json({ ok: false, error: e.message });
    console.error(`[api ${route}]`, e);
    res.status(500).json({ ok: false, error: config.env === 'production' ? 'Something went wrong. Please try again.' : e.message });
  }
});

const ROUTES = {
  // ---------------------------------------------------------------- bootstrap
  me: async ({ req, u }) => ({ user: u, csrf: csrfToken(req), is_admin: isAdmin(u), can_create: canEditTasks(u) || (await membersCanCreate()) }),
  // Dropdown data. "members" holds only the people this user may assign to / filter by.
  lookups: async ({ u }) => {
    const ids = assignableIds(u);
    return {
      categories: await qAll('SELECT id, name, color FROM categories ORDER BY name'),
      members: ids === null
        ? await qAll('SELECT id, name, username, email, designation, avatar_color FROM users WHERE is_active = 1 ORDER BY name')
        : await qAll('SELECT id, name, username, email, designation, avatar_color FROM users WHERE is_active = 1 AND id IN (?) ORDER BY name', [ids]),
      teams: await qAll('SELECT id, name, color FROM teams ORDER BY name'),
    };
  },

  // ---------------------------------------------------------------- tasks
  'tasks.list': async ({ req, u }) => taskList(req.query, u),

  'tasks.get': async ({ req, u }) => {
    const t = await taskGetFor(int(req.query.id), u);
    return {
      task: t,
      can_manage: canManage(t, u),
      can_progress: canProgress(t, u),
      comments: await qAll('SELECT c.*, u.name AS user_name, u.avatar_color FROM task_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.task_id = ? ORDER BY c.id', [t.id]),
      attachments: await qAll('SELECT a.id, a.original_name, a.mime_type, a.size_bytes, a.created_at, u.name AS user_name FROM task_attachments a LEFT JOIN users u ON u.id = a.user_id WHERE a.task_id = ? ORDER BY a.id DESC', [t.id]),
      activity: await qAll('SELECT l.*, u.name AS user_name FROM task_activity_logs l LEFT JOIN users u ON u.id = l.user_id WHERE l.task_id = ? ORDER BY l.id DESC LIMIT 100', [t.id]),
      assignments: await qAll('SELECT ta.*, u.name AS user_name, b.name AS by_name FROM task_assignments ta LEFT JOIN users u ON u.id = ta.user_id LEFT JOIN users b ON b.id = ta.assigned_by WHERE ta.task_id = ? ORDER BY ta.id DESC', [t.id]),
      emails: canSeeAll(u) ? await qAll('SELECT type, recipient, status, error, created_at FROM email_logs WHERE task_id = ? ORDER BY id DESC LIMIT 30', [t.id]) : [],
    };
  },

  'tasks.create': async ({ b, u }) => {
    const r = await taskCreate(b, u, 'web');
    return { task: r.task, email: r.email };
  },

  'tasks.update': async ({ b, u }) => {
    const { id, ...changes } = b;
    const r = await taskUpdate(int(id), changes, u, 'web');
    return { task: r.task, changed: Object.keys(r.changed), email: r.email, undo_id: r.undo_id };
  },

  'tasks.move': async ({ b, u }) => { // Kanban drag & drop
    const id = int(b.id);
    const t = await taskGetFor(id, u);
    const changes = { status: String(b.status || '') };
    if (canManage(t, u) && b.sort_order !== undefined) changes.sort_order = int(b.sort_order);
    const r = await taskUpdate(id, changes, u, 'web');
    return { task: r.task, email: r.email, undo_id: r.undo_id };
  },

  'tasks.delete': async ({ b, u }) => ({ undo_id: (await taskDelete(int(b.id), u, 'web')).undo_id }),
  'tasks.undo': async ({ b, u }) => ({ task: (await undoAction(int(b.undo_id), u)).task }),

  'tasks.export': async ({ req, res, u }) => {
    const { tasks } = await taskList({ ...req.query, limit: 1000 }, u);
    const cell = (v) => {
      let s = v === null || v === undefined ? '' : String(v);
      if (/^[=+\-@]/.test(s)) s = "'" + s;           // neutralise spreadsheet formula injection
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['Task ID', 'Title', 'Description', 'Assigned To', 'Email', 'Created By', 'Created On', 'Start Date', 'Deadline', 'Priority', 'Status', 'Category', 'Completed At', 'Overdue', 'Source'];
    const lines = [head.map(cell).join(',')];
    for (const t of tasks) {
      lines.push([t.id, t.title, t.description, t.assignee_name, assigneeEmail(t), t.creator_name, t.created_at, t.start_date, t.deadline,
        t.priority, statusLabel(t.status), t.category_name, t.completed_at, Number(t.is_overdue) ? 'Yes' : 'No', t.source].map(cell).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="fg-tasks-${today()}.csv"`);
    res.send('﻿' + lines.join('\r\n')); // BOM keeps Hindi names intact in Excel
  },

  // ---------------------------------------------------------------- comments & attachments
  'comments.add': async ({ b, u }) => ({ comment: await commentAdd(int(b.task_id), b.body, u, 'web') }),

  'attachments.upload': async ({ req, u }) => {
    const f = req.file;
    const taskId = int(req.body.task_id);
    try {
      const t = await taskGetFor(taskId, u);
      if (!canProgress(t, u) && Number(t.created_by) !== Number(u.id)) fail('You cannot add files to this task.', 403);
      if (!f) fail('Upload failed or this file type is not allowed.', 422);
    } catch (e) {
      if (f) fs.unlink(f.path, () => {});
      throw e;
    }
    const r = await q('INSERT INTO task_attachments (task_id, user_id, original_name, stored_name, mime_type, size_bytes) VALUES (?,?,?,?,?,?)',
      [taskId, u.id, path.basename(f.originalname).slice(0, 255), f.filename, f.mimetype || 'application/octet-stream', f.size]);
    await logActivity(taskId, u.id, 'attachment_added', `${u.name} attached ${path.basename(f.originalname)}`);
    return { attachment: await qOne('SELECT id, original_name, mime_type, size_bytes, created_at FROM task_attachments WHERE id = ?', [r.insertId]) };
  },

  'attachments.download': async ({ req, res, u }) => {
    const a = await qOne('SELECT * FROM task_attachments WHERE id = ?', [int(req.query.id)]);
    if (!a) fail('Not found', 404);
    await taskGetFor(a.task_id, u);
    const file = path.join(UPLOAD_DIR, path.basename(a.stored_name));
    if (!fs.existsSync(file)) fail('File missing on server', 404);
    const inline = a.mime_type.startsWith('image/') || a.mime_type === 'application/pdf';
    res.setHeader('Content-Type', a.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${a.original_name.replace(/["\r\n]/g, '')}"; filename*=UTF-8''${encodeURIComponent(a.original_name)}`);
    await new Promise((resolve, reject) => res.sendFile(file, (err) => (err ? reject(err) : resolve())));
  },

  'attachments.delete': async ({ b, u }) => {
    const a = await qOne('SELECT * FROM task_attachments WHERE id = ?', [int(b.id)]);
    if (!a) fail('Attachment not found', 404);
    const t = await taskGetFor(a.task_id, u);
    if (!canManage(t, u) && Number(a.user_id) !== Number(u.id)) fail('You can only remove your own attachments.', 403);
    fs.unlink(path.join(UPLOAD_DIR, path.basename(a.stored_name)), () => {});
    await q('DELETE FROM task_attachments WHERE id = ?', [a.id]);
    await logActivity(t.id, u.id, 'updated', `${u.name} removed attachment ${a.original_name}`);
    return {};
  },

  // ---------------------------------------------------------------- dashboard & reports
  dashboard: async ({ u }) => {
    const activitySql = 'SELECT l.*, u.name AS user_name, t.title AS task_title FROM task_activity_logs l LEFT JOIN users u ON u.id = l.user_id ';
    const activity = canSeeAll(u)
      ? await qAll(activitySql + 'LEFT JOIN tasks t ON t.id = l.task_id ORDER BY l.id DESC LIMIT 12')
      : await qAll(activitySql + 'JOIN tasks t ON t.id = l.task_id WHERE t.assigned_to IN (?) OR t.created_by = ? ORDER BY l.id DESC LIMIT 12', [assignableIds(u), u.id]);
    const d = today();
    return {
      stats: await dashboardStats(u),
      today: (await taskList({ due_from: d, due_to: d, open: 1, limit: 10 }, u)).tasks,
      upcoming: (await taskList({ due_from: addDays(d, 1), due_to: addDays(d, 7), open: 1, limit: 8 }, u)).tasks,
      overdue: (await taskList({ overdue: 1, limit: 8 }, u)).tasks,
      recent_assigned: (await taskList({ sort: 'newest', limit: 6 }, u)).tasks,
      activity,
      weekly: await weeklyCompletion(u, 7),
      team: canEditTasks(u) ? await teamWorkload(u) : [],
    };
  },

  reports: async ({ req, u }) => {
    const memberId = req.query.member ? int(req.query.member) : null;
    if (memberId && !canSeeAll(u) && !inScope(u, memberId)) fail('Not allowed', 403);
    return {
      report: await generateReport(u, req.query.period || 'this_month', req.query.from, req.query.to, memberId),
      trend: await weeklyCompletion(u, 30),
    };
  },

  // ---------------------------------------------------------------- team
  // Admins/coordinators see everyone; team leads see the people in the teams they lead.
  'team.list': async ({ u }) => {
    if (!canEditTasks(u)) fail('Only administrators, coordinators and team leads can open Team Members.', 403);
    const ids = assignableIds(u);
    const all = await qAll(`SELECT id, name, username, email, role, designation, phone, avatar_color, is_active, signup_pending, email_notifications, last_login_at, created_at
      FROM users ${ids === null ? '' : 'WHERE id IN (?)'} ORDER BY signup_pending DESC, is_active DESC, name`, ids === null ? [] : [ids]);
    const memberships = await qAll('SELECT tm.team_id, tm.user_id, tm.is_lead FROM team_members tm');
    for (const m of all) {
      m.role_title = ROLE_TITLES[m.role] || 'Team Member';
      m.teams = memberships.filter((x) => Number(x.user_id) === Number(m.id)).map((x) => ({ id: Number(x.team_id), lead: Number(x.is_lead) === 1 }));
    }
    const teams = await qAll('SELECT id, name, color FROM teams ORDER BY name');
    for (const t of teams) {
      const ms = memberships.filter((x) => Number(x.team_id) === Number(t.id));
      t.member_count = ms.length;
      t.lead_ids = ms.filter((x) => Number(x.is_lead) === 1).map((x) => Number(x.user_id));
    }
    return {
      members: await teamWorkload(u), all,
      teams: canSeeAll(u) ? teams : teams.filter((t) => (u.ledTeamIds || []).includes(Number(t.id))),
      can_manage: isAdmin(u),
    };
  },

  // ---------------------------------------------------------------- teams & roles (administrators)
  'teams.save': async ({ b, u }) => {
    requireAdmin(u);
    const name = String(b.name || '').trim().slice(0, 80);
    const color = /^#[0-9a-fA-F]{6}$/.test(b.color || '') ? b.color : '#2563eb';
    if (!name) fail('Team name is required.', 422);
    if (await qVal('SELECT id FROM teams WHERE LOWER(name) = LOWER(?) AND id <> ?', [name, int(b.id)])) fail(`A team called "${name}" already exists.`, 422);
    if (int(b.id)) await q('UPDATE teams SET name = ?, color = ? WHERE id = ?', [name, color, int(b.id)]);
    else await q('INSERT INTO teams (name, color) VALUES (?, ?)', [name, color]);
    return { message: int(b.id) ? 'Team updated.' : `Team "${name}" created.` };
  },

  'teams.delete': async ({ b, u }) => {
    requireAdmin(u);
    const t = await qOne('SELECT id, name FROM teams WHERE id = ?', [int(b.id)]);
    if (!t) fail('Team not found.', 404);
    const leads = (await qAll('SELECT user_id FROM team_members WHERE team_id = ? AND is_lead = 1', [t.id])).map((r) => r.user_id);
    await q('DELETE FROM teams WHERE id = ?', [t.id]);
    await demoteLeadsWithoutTeams(leads);
    return { message: `Team "${t.name}" deleted. Its members are kept.` };
  },

  'teams.add_member': async ({ b, u }) => {
    requireAdmin(u);
    const teamId = int(b.team_id), userId = int(b.user_id);
    if (!(await qVal('SELECT 1 FROM teams WHERE id = ?', [teamId]))) fail('Team not found.', 404);
    if (!(await qVal('SELECT 1 FROM users WHERE id = ? AND is_active = 1', [userId]))) fail('Member not found.', 404);
    await q('INSERT IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)', [teamId, userId]);
    return { message: 'Added to the team.' };
  },

  'teams.remove_member': async ({ b, u }) => {
    requireAdmin(u);
    await q('DELETE FROM team_members WHERE team_id = ? AND user_id = ?', [int(b.team_id), int(b.user_id)]);
    await demoteLeadsWithoutTeams([int(b.user_id)]);
    return { message: 'Removed from the team.' };
  },

  /**
   * Change someone's title: admin | coordinator | lead | member.
   * "lead" needs team_id (they become a lead of that team and join it if needed).
   */
  'users.set_role': async ({ b, u }) => {
    requireAdmin(u);
    const userId = int(b.user_id);
    const role = String(b.role || '');
    if (!['admin', 'coordinator', 'lead', 'member'].includes(role)) fail('Unknown role.', 422);
    if (userId === Number(u.id)) fail('You cannot change your own role. Ask another administrator.', 422);
    const target = await qOne('SELECT id, name, role FROM users WHERE id = ? AND is_active = 1', [userId]);
    if (!target) fail('Member not found.', 404);
    if (target.role === 'admin' && role !== 'admin' && Number(await qVal("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1")) <= 1) {
      fail('There must always be at least one administrator.', 422);
    }
    if (role === 'lead') {
      const teamId = int(b.team_id);
      if (!(await qVal('SELECT 1 FROM teams WHERE id = ?', [teamId]))) fail('Choose the team they will lead.', 422);
      await q('INSERT INTO team_members (team_id, user_id, is_lead) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE is_lead = 1', [teamId, userId]);
    } else {
      await q('UPDATE team_members SET is_lead = 0 WHERE user_id = ?', [userId]); // titles other than lead don't lead a team
    }
    await q('UPDATE users SET role = ? WHERE id = ?', [role, userId]);
    if (role !== target.role || role === 'lead') {
      const teamName = role === 'lead' ? await qVal('SELECT name FROM teams WHERE id = ?', [int(b.team_id)]) : null;
      await notifyUser(userId, 'role', `You are now ${role === 'lead' ? `Team Lead of ${teamName}` : `a ${ROLE_TITLES[role]}`}`, `Changed by ${u.name}`);
    }
    return { message: `${target.name} is now ${role === 'lead' ? 'a Team Lead' : `a ${ROLE_TITLES[role]}`}.` };
  },

  'teams.set_lead': async ({ b, u }) => {
    requireAdmin(u);
    const teamId = int(b.team_id), userId = int(b.user_id);
    if (b.lead) return ROUTES['users.set_role']({ b: { user_id: userId, role: 'lead', team_id: teamId }, u });
    await q('UPDATE team_members SET is_lead = 0 WHERE team_id = ? AND user_id = ?', [teamId, userId]);
    await demoteLeadsWithoutTeams([userId]);
    return { message: 'No longer leads this team.' };
  },

  'team.save': async ({ b, u }) => { requireAdmin(u); return { member: await teamSave(b, u) }; },

  'team.delete': async ({ b, u }) => {
    requireAdmin(u);
    const id = int(b.id);
    if (id === Number(u.id)) fail('You cannot remove your own account.');
    const used = Number(await qVal('SELECT COUNT(*) FROM tasks WHERE assigned_to = ? OR created_by = ?', [id, id]));
    if (used) {
      // Keep history intact: deactivate and unassign their open tasks.
      await q('UPDATE users SET is_active = 0 WHERE id = ?', [id]);
      await q("UPDATE tasks SET assigned_to = NULL WHERE assigned_to = ? AND status <> 'completed'", [id]);
      return { message: 'Member deactivated. Their open tasks are now unassigned.' };
    }
    await q('DELETE FROM users WHERE id = ?', [id]);
    return { message: 'Member removed.' };
  },

  'team.approve': async ({ b, u }) => {
    requireAdmin(u);
    const m = await qOne('SELECT * FROM users WHERE id = ? AND signup_pending = 1', [int(b.id)]);
    if (!m) fail('This account is not waiting for approval.', 404);
    await q('UPDATE users SET is_active = 1, signup_pending = 0 WHERE id = ?', [m.id]);
    await notifyUser(m.id, 'signup', 'Welcome to the team!', `Your account was approved by ${u.name}.`);
    let email = 'no email on file';
    if (m.email) {
      const r = await sendMail({
        to: m.email, type: 'account_approved', userId: m.id, dedupeKey: `account_approved:${m.id}`,
        subject: `Your ${config.app.name} account is approved`,
        html: emailTemplate('Your account is approved', `Hi ${esc(m.name)}, ${esc(u.name)} approved your account. You can now sign in to the Smart Task Manager.`,
          { Username: '@' + m.username }, `${config.app.url}/login`, 'Sign in'),
      });
      email = r.status === 'sent' ? `approval email sent to ${m.email}` : `email ${r.status}`;
    }
    return { message: `${m.name} can now sign in (${email}).` };
  },

  'team.reject': async ({ b, u }) => {
    requireAdmin(u);
    const m = await qOne('SELECT id, name FROM users WHERE id = ? AND signup_pending = 1', [int(b.id)]);
    if (!m) fail('This account is not waiting for approval.', 404);
    await q('DELETE FROM users WHERE id = ?', [m.id]);
    return { message: `The account request from ${m.name} was rejected and removed.` };
  },

  // ---------------------------------------------------------------- notifications, activity, search
  'notifications.list': async ({ req, u }) => ({
    unread: Number(await qVal('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND is_read = 0', [u.id])),
    items: await qAll(`SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ${Math.max(1, Math.min(200, int(req.query.limit) || 50))}`, [u.id]),
  }),

  'notifications.read': async ({ b, u }) => {
    if (b.all) await q('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [u.id]);
    else await q('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND id = ?', [u.id, int(b.id)]);
    return {};
  },

  'activity.list': async ({ req, u }) => {
    const limit = Math.max(1, Math.min(200, int(req.query.limit) || 100));
    const where = [];
    const p = [];
    if (!canSeeAll(u)) { where.push('(t.assigned_to IN (?) OR t.created_by = ?)'); p.push(assignableIds(u), u.id); }
    if (int(req.query.before)) { where.push('l.id < ?'); p.push(int(req.query.before)); }
    if (req.query.via) { where.push('l.via = ?'); p.push(String(req.query.via)); }
    const join = canSeeAll(u) ? 'LEFT JOIN' : 'JOIN';
    const items = await qAll(`SELECT l.*, u.name AS user_name, t.title AS task_title FROM task_activity_logs l LEFT JOIN users u ON u.id = l.user_id
      ${join} tasks t ON t.id = l.task_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.id DESC LIMIT ${limit}`, p);
    return { items };
  },

  search: async ({ req, u }) => {
    const term = String(req.query.q || '').trim();
    if (term.length < 2) return { tasks: [], members: [] };
    return {
      tasks: (await taskList({ q: term, limit: 8, sort: 'updated' }, u)).tasks.map(taskBrief),
      members: await qAll('SELECT id, name, designation, avatar_color FROM users WHERE is_active = 1 AND (name LIKE ? OR username LIKE ?) LIMIT 5', [`%${term}%`, `%${term}%`]),
    };
  },

  // ---------------------------------------------------------------- settings, categories, profile
  'settings.get': async ({ u }) => {
    requireAdmin(u);
    return {
      settings: Object.fromEntries((await qAll('SELECT name, value FROM settings')).map((r) => [r.name, r.value])),
      ai_configured: aiConfigured(), mail_enabled: config.mail.enabled, text_model: config.ai.textModel, live_model: config.ai.liveModel,
      email_logs: await qAll('SELECT e.*, t.title AS task_title FROM email_logs e LEFT JOIN tasks t ON t.id = e.task_id ORDER BY e.id DESC LIMIT 50'),
      categories: await qAll('SELECT c.*, (SELECT COUNT(*) FROM tasks t WHERE t.category_id = c.id AND t.is_deleted = 0) AS task_count FROM categories c ORDER BY name'),
    };
  },

  'settings.save': async ({ b, u }) => {
    requireAdmin(u);
    const allowed = ['reminder_days_before', 'reminder_hour', 'overdue_notify_repeat_days', 'notify_creator_on_complete', 'daily_summary_enabled',
      'weekly_summary_enabled', 'weekly_summary_day', 'voice_replies_default', 'members_can_create_tasks', 'allow_signup', 'signup_requires_approval'];
    for (const [k, v] of Object.entries(b)) {
      if (allowed.includes(k)) await q('INSERT INTO settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [k, String(int(v))]);
    }
    clearSettingsCache();
    return {};
  },

  'categories.save': async ({ b, u }) => {
    requireAdmin(u);
    const name = String(b.name || '').trim().slice(0, 80);
    const color = /^#[0-9a-fA-F]{6}$/.test(b.color || '') ? b.color : '#2563eb';
    if (!name) fail('Category name is required.', 422);
    if (int(b.id)) await q('UPDATE categories SET name = ?, color = ? WHERE id = ?', [name, color, int(b.id)]);
    else await q('INSERT INTO categories (name, color) VALUES (?, ?)', [name, color]);
    return {};
  },

  'categories.delete': async ({ b, u }) => { requireAdmin(u); await q('DELETE FROM categories WHERE id = ?', [int(b.id)]); return {}; },

  'profile.save': async ({ b, u }) => {
    const name = String(b.name || '').trim();
    const email = String(b.email || '').trim();
    if (!name) fail('Name is required.', 422);
    if (email && !isEmail(email)) fail('Invalid email address.', 422);
    if (email && await qVal('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id <> ?', [email, u.id])) fail('Another account already uses this email address.', 422);
    await q('UPDATE users SET name = ?, email = ?, phone = ?, designation = ?, email_notifications = ? WHERE id = ?', [
      name.slice(0, 120), email || null, String(b.phone || '').trim().slice(0, 30) || null,
      String(b.designation || '').trim().slice(0, 120) || null, b.email_notifications ? 1 : 0, u.id]);
    return {};
  },

  'profile.password': async ({ b, u }) => {
    const row = await qOne('SELECT password_hash FROM users WHERE id = ?', [u.id]);
    if (!(await verifyPassword(b.current, row.password_hash))) fail('Current password is incorrect.', 422);
    if (String(b.new || '').length < 8) fail('New password must be at least 8 characters.', 422);
    await q('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(String(b.new)), u.id]);
    return {};
  },

  // ---------------------------------------------------------------- AI assistant
  'ai.chat': async ({ b, u }) => {
    const msg = String(b.message || '').trim();
    if (!msg) fail('Message is empty.', 422);
    if (msg.length > 4000) fail('Message is too long.', 422);
    return chatTurn(u, msg, b.conversation_id ? int(b.conversation_id) : null, b.mode === 'voice' ? 'voice' : 'text');
  },

  'ai.history': async ({ u }) => {
    const conv = await qOne('SELECT id FROM chat_conversations WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1', [u.id]);
    const msgs = conv ? await qAll("SELECT id, role, content, input_mode, created_at FROM chat_messages WHERE conversation_id = ? AND role <> 'tool' ORDER BY id DESC LIMIT 60", [conv.id]) : [];
    return { conversation_id: conv?.id ?? null, messages: msgs.reverse(), configured: aiConfigured() };
  },

  'ai.new': async ({ u }) => ({ conversation_id: await chatConversation(u, null) }),

  'ai.live_token': async ({ b, u }) => {
    const live = await liveToken(u);
    return { ...live, conversation_id: await chatConversation(u, b.conversation_id ? int(b.conversation_id) : null) };
  },

  // Natural Hindi/English voice for spoken chat replies
  'ai.tts': async ({ b }) => {
    if (!aiConfigured()) fail('Voice is not available.', 503);
    return speak(String(b.text || ''));
  },

  // Gemini Live function call relayed by the browser; runs with this user's permissions.
  'ai.tool': async ({ b, u }) => {
    const convId = b.conversation_id ? await chatConversation(u, int(b.conversation_id)) : null;
    return { result: await executeTool(String(b.name || ''), b.args || {}, u, 'voice', convId) };
  },

  // Persist voice transcripts so text chat continues with the same context.
  'ai.log': async ({ b, u }) => {
    const convId = await chatConversation(u, b.conversation_id ? int(b.conversation_id) : null);
    const text = String(b.text || '').trim();
    if (text) await chatStore(convId, b.role === 'assistant' ? 'assistant' : 'user', text.slice(0, 4000), 'voice');
    return { conversation_id: convId };
  },
};

const COLORS = ['#1d4ed8', '#0891b2', '#7c3aed', '#059669', '#d97706', '#db2777', '#4f46e5', '#0f766e', '#b91c1c'];

async function teamSave(b, u) {
  const id = int(b.id);
  const name = String(b.name || '').trim();
  let username = String(b.username || '').trim().toLowerCase();
  const email = String(b.email || '').trim();
  const password = String(b.password || '');
  if (!name) fail('Name is required.', 422);
  if (!username) username = name.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
  if (!/^[a-z0-9._-]{3,60}$/.test(username)) fail('Username must be 3–60 characters: letters, numbers, dot, dash or underscore.', 422);
  if (email && !isEmail(email)) fail('Invalid email address.', 422);
  if (await qVal('SELECT id FROM users WHERE username = ? AND id <> ?', [username, id])) fail(`Username "${username}" is already taken.`, 422);
  if (email && await qVal('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id <> ?', [email, id])) fail(`Another member already uses the email "${email}".`, 422);

  const fields = {
    name: name.slice(0, 120), username, email: email || null,
    designation: String(b.designation || '').trim().slice(0, 120) || null,
    phone: String(b.phone || '').trim().slice(0, 30) || null,
    email_notifications: b.email_notifications === undefined || b.email_notifications ? 1 : 0,
    is_active: b.is_active === undefined || b.is_active ? 1 : 0,
  };
  if (id === Number(u.id)) fields.is_active = 1; // can't disable yourself
  if (!id) fields.role = ['admin', 'coordinator', 'member'].includes(b.role) ? b.role : 'member'; // titles of existing people change via users.set_role
  if (password) {
    if (password.length < 8) fail('Password must be at least 8 characters.', 422);
    fields.password_hash = await hashPassword(password);
  }
  let savedId = id;
  if (id) await q('UPDATE users SET ? WHERE id = ?', [fields, id]);
  else {
    if (!fields.password_hash) fail('A password is required for new members.', 422);
    fields.avatar_color = COLORS[Math.floor(Math.random() * COLORS.length)];
    savedId = (await q('INSERT INTO users SET ?', [fields])).insertId;
  }
  return qOne('SELECT id, name, username, email, role, designation FROM users WHERE id = ?', [savedId]);
}


/** A Team Lead who no longer leads any team goes back to Team Member. */
async function demoteLeadsWithoutTeams(userIds) {
  for (const id of userIds.map(Number).filter(Boolean)) {
    const leads = Number(await qVal('SELECT COUNT(*) FROM team_members WHERE user_id = ? AND is_lead = 1', [id]));
    if (!leads) await q("UPDATE users SET role = 'member' WHERE id = ? AND role = 'lead'", [id]);
  }
}

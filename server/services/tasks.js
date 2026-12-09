/**
 * Task domain service. Every task change – web UI, REST API, text chatbot
 * or Gemini Live voice – goes through these functions, so permissions,
 * activity history, notifications and emails are identical for every channel.
 */
import { q, qOne, qAll, qVal, tx, setting } from '../db.js';
import {
  TaskError, normalizeStatus, normalizePriority, parseDate, today, ymdhms, fmtDate, statusLabel, priorityLabel, ucfirst, isEmail, truncate,
} from '../util.js';
import { notifyUser, notifyTaskAssigned, notifyTaskCompleted } from './notify.js';
import { resolveOrCreateMember } from './members.js';

export const TASK_SELECT = `SELECT t.*, a.name AS assignee_name, a.email AS assignee_profile_email, a.avatar_color AS assignee_color,
    c.name AS creator_name, cat.name AS category_name, cat.color AS category_color,
    (t.deadline IS NOT NULL AND t.deadline < CURDATE() AND t.status <> 'completed') AS is_overdue
  FROM tasks t
  LEFT JOIN users a ON a.id = t.assigned_to
  LEFT JOIN users c ON c.id = t.created_by
  LEFT JOIN categories cat ON cat.id = t.category_id`;

// ---------------------------------------------------------------- permissions
// Roles: admin (everything) · coordinator (all tasks) · lead (own team's tasks) · member (own tasks)
export const ROLE_TITLES = { admin: 'Administrator', coordinator: 'Coordinator', lead: 'Team Lead', member: 'Team Member' };
export const isAdmin = (u) => !!u && u.role === 'admin';
/** Admins and coordinators see and edit every task. */
export const canSeeAll = (u) => !!u && (u.role === 'admin' || u.role === 'coordinator');
export const isLead = (u) => !!u && u.role === 'lead';
/** Can create tasks and assign them to other people (within their scope). */
export const canEditTasks = (u) => canSeeAll(u) || isLead(u);
/** Is this person inside u's scope? (self, or a member of a team u leads) */
export const inScope = (u, userId) => userId != null && (Number(userId) === Number(u.id) || (u.ledIds || []).includes(Number(userId)));
/** People u may assign work to; null means everyone. */
export const assignableIds = (u) => (canSeeAll(u) ? null : isLead(u) ? (u.ledIds?.length ? u.ledIds : [Number(u.id)]) : [Number(u.id)]);

export const canView = (t, u) => canSeeAll(u) || Number(t.created_by) === Number(u.id) || inScope(u, t.assigned_to);
/** Move the task through statuses and comment on it. */
export const canProgress = (t, u) => canSeeAll(u) || inScope(u, t.assigned_to);
/** Title/description/priority/deadline/assignee/delete. */
export const canManage = (t, u) => canSeeAll(u) || (isLead(u) && (inScope(u, t.assigned_to) || Number(t.created_by) === Number(u.id)));
export const membersCanCreate = async () => (await setting('members_can_create_tasks', '0')) === '1';

// ---------------------------------------------------------------- reads
export async function taskFind(id, includeDeleted = false, conn) {
  return qOne(TASK_SELECT + ' WHERE t.id = ?' + (includeDeleted ? '' : ' AND t.is_deleted = 0'), [id], conn);
}

export async function taskGetFor(id, u) {
  const t = await taskFind(id);
  if (!t) throw new TaskError(`Task #${id} was not found.`, 404);
  if (!canView(t, u)) throw new TaskError(`You don't have access to task #${id}.`, 403);
  return t;
}

const SORTS = {
  deadline: "t.deadline IS NULL, t.deadline ASC, FIELD(t.priority,'urgent','high','medium','low')",
  priority: "FIELD(t.priority,'urgent','high','medium','low'), t.deadline IS NULL, t.deadline",
  newest: 't.created_at DESC',
  updated: 't.updated_at DESC',
  completed: 't.completed_at DESC',
  board: 't.sort_order ASC, t.updated_at DESC',
};

/**
 * Filtered list. Members only ever see tasks assigned to or created by them.
 * Filters: status, priority, assigned_to, created_by, category_id, category, q, overdue, mine, open,
 * due_from, due_to, created_from, created_to, completed_from, completed_to, sort, limit, offset
 */
export async function taskList(f, u) {
  const where = ['t.is_deleted = 0'];
  const p = [];
  const truthy = (v) => v && v !== '0' && v !== 'false';

  // Scope: admins/coordinators see everything; leads see their teams' tasks; members their own
  if (!canSeeAll(u)) { where.push('(t.assigned_to IN (?) OR t.created_by = ?)'); p.push(assignableIds(u), u.id); }
  if (truthy(f.mine)) { where.push('t.assigned_to = ?'); p.push(u.id); }
  if (f.status) {
    const st = [].concat(f.status).map(normalizeStatus).filter(Boolean);
    if (st.length) { where.push('t.status IN (?)'); p.push(st); }
  }
  if (truthy(f.open)) where.push("t.status <> 'completed'");
  const pr = normalizePriority(f.priority);
  if (pr) { where.push('t.priority = ?'); p.push(pr); }
  if (f.assigned_to) {
    if (f.assigned_to === 'none') where.push('t.assigned_to IS NULL');
    else { where.push('t.assigned_to = ?'); p.push(Number(f.assigned_to)); }
  }
  if (f.created_by) { where.push('t.created_by = ?'); p.push(Number(f.created_by)); }
  if (f.category_id) { where.push('t.category_id = ?'); p.push(Number(f.category_id)); }
  else if (f.category) { where.push('cat.name LIKE ?'); p.push(`%${f.category}%`); }
  if (f.q) {
    const term = String(f.q).trim();
    where.push('(t.title LIKE ? OR t.description LIKE ? OR cat.name LIKE ? OR t.id = ?)');
    p.push(`%${term}%`, `%${term}%`, `%${term}%`, Number(term.replace(/^#/, '')) || 0);
  }
  if (truthy(f.overdue)) where.push("t.deadline < CURDATE() AND t.status <> 'completed'");
  const ranges = {
    due_from: 't.deadline >= ?', due_to: 't.deadline <= ?',
    created_from: 'DATE(t.created_at) >= ?', created_to: 'DATE(t.created_at) <= ?',
    completed_from: 'DATE(t.completed_at) >= ?', completed_to: 'DATE(t.completed_at) <= ?',
  };
  for (const [k, clause] of Object.entries(ranges)) {
    const d = f[k] ? parseDate(f[k]) : null;
    if (d) { where.push(clause); p.push(d); }
  }

  const order = SORTS[f.sort] || SORTS.deadline;
  const limit = Math.max(1, Math.min(1000, Number(f.limit) || 500));
  const offset = Math.max(0, Number(f.offset) || 0);
  const sqlWhere = ' WHERE ' + where.join(' AND ');
  const total = Number(await qVal('SELECT COUNT(*) FROM tasks t LEFT JOIN categories cat ON cat.id = t.category_id' + sqlWhere, p));
  const tasks = await qAll(`${TASK_SELECT}${sqlWhere} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, p);
  return { total, tasks };
}

// ---------------------------------------------------------------- members, categories, logging
const MEMBER_COLS = 'id, name, username, email, role, designation';

/** Exact name/username/email match wins; otherwise first-name / partial matches for disambiguation. */
export async function findMembers(query) {
  query = String(query ?? '').trim();
  if (!query) return [];
  if (/^\d+$/.test(query)) return qAll(`SELECT ${MEMBER_COLS} FROM users WHERE id = ? AND is_active = 1`, [Number(query)]);
  const exact = await qAll(`SELECT ${MEMBER_COLS} FROM users WHERE is_active = 1 AND (LOWER(name) = LOWER(?) OR LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?))`, [query, query, query]);
  if (exact.length) return exact;
  const word = await qAll(`SELECT ${MEMBER_COLS} FROM users WHERE is_active = 1 AND (name LIKE ? OR name LIKE ? OR username LIKE ?) ORDER BY name LIMIT 10`,
    [`${query} %`, `% ${query}%`, `${query}%`]);
  if (word.length) return word;
  return qAll(`SELECT ${MEMBER_COLS} FROM users WHERE is_active = 1 AND name LIKE ? ORDER BY name LIMIT 10`, [`%${query}%`]);
}

export async function resolveMember(who) {
  const matches = await findMembers(who);
  if (!matches.length) throw new TaskError(`No team member named "${who}" was found.`, 404, { code: 'member_not_found' });
  if (matches.length > 1) {
    throw new TaskError(`More than one team member matches "${who}".`, 409, {
      code: 'ambiguous_member',
      candidates: matches.map((m) => ({ id: m.id, name: m.name, username: m.username, designation: m.designation, email: m.email })),
    });
  }
  return matches[0];
}

/**
 * Map a category name or id to an existing category. Categories are curated by
 * admins in Settings, so unknown names (e.g. from the AI) go to "Others"
 * instead of creating new categories.
 */
export async function resolveCategory(name) {
  name = String(name ?? '').trim();
  if (!name) return null;
  if (/^\d+$/.test(name)) return (await qVal('SELECT id FROM categories WHERE id = ?', [Number(name)])) ? Number(name) : null;
  const exact = await qVal('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)', [name]);
  if (exact) return Number(exact);
  // "content" → Content Creation, "3d" → 3D Design
  const partial = await qVal('SELECT id FROM categories WHERE LOWER(name) LIKE LOWER(?) ORDER BY LENGTH(name) LIMIT 1', [`${name}%`]);
  if (partial) return Number(partial);
  const others = await qVal("SELECT id FROM categories WHERE name = 'Others'");
  return others ? Number(others) : null;
}

export async function logActivity(taskId, userId, action, message, via = 'web', field = null, oldV = null, newV = null, conn) {
  await q('INSERT INTO task_activity_logs (task_id, user_id, action, field, old_value, new_value, message, via) VALUES (?,?,?,?,?,?,?,?)',
    [taskId, userId, action, field, oldV === null || oldV === undefined ? null : String(oldV), newV === null || newV === undefined ? null : String(newV), String(message).slice(0, 500), via], conn);
}

export const viaFromChannel = (c) => ({ voice: 'ai_voice', text: 'ai_text', web: 'web', cron: 'cron' }[c] || 'web');

// ---------------------------------------------------------------- writes
/**
 * Create a task. data: title*, description, assigned_to|assignee (id or name), assignee_email,
 * priority, status, start_date, deadline, category|category_id, original_instruction
 * Returns { task, email }.
 */
export async function taskCreate(data, u, via = 'web') {
  if (!canEditTasks(u) && !(await membersCanCreate())) throw new TaskError('Only administrators, coordinators and team leads can create tasks.', 403);
  const title = String(data.title ?? '').trim();
  if (!title) throw new TaskError('A task title is required.', 422, { code: 'missing_title' });

  // Validate everything else first, so a failed create never leaves a half-added member behind.
  const priority = normalizePriority(data.priority) || 'medium';
  const status = normalizeStatus(data.status) || 'pending';
  let start = parseDate(data.start_date) || today();
  const deadline = parseDate(data.deadline);
  if (data.deadline && !deadline) throw new TaskError(`The deadline "${data.deadline}" is not a valid date. Use YYYY-MM-DD.`, 422, { code: 'invalid_deadline' });
  if (deadline && deadline < start) start = deadline < today() ? deadline : today();
  let email = String(data.assignee_email ?? data.email ?? '').trim();
  if (email && !isEmail(email)) throw new TaskError(`"${email}" is not a valid email address.`, 422);
  const categoryId = await resolveCategory(data.category ?? data.category_id ?? null);
  const source = via === 'ai_text' || via === 'ai_voice' ? via : 'manual';

  let assigneeId = null;
  let newMember = null;
  const raw = data.assigned_to ?? data.assignee ?? null;
  if (raw !== null && raw !== '') {
    // Admins: an unknown name is reported as a new person (code new_member) so the assistant can ask for their details.
    assigneeId = isAdmin(u) ? (await resolveOrCreateMember(raw, u, { resolveMember })).member.id : (await resolveMember(raw)).id;
  }
  if (!canEditTasks(u)) {
    if (assigneeId !== null && Number(assigneeId) !== Number(u.id)) throw new TaskError('Team members can only create tasks for themselves.', 403);
    assigneeId = u.id;
  } else if (assigneeId !== null && !canSeeAll(u) && !inScope(u, assigneeId)) {
    throw new TaskError('Team leads can only assign tasks to members of their own team.', 403, { code: 'outside_team' });
  }

  const task = await tx(async (conn) => {
    const r = await q(`INSERT INTO tasks (title, description, assigned_to, assignee_email, created_by, category_id, priority, status, start_date, deadline, completed_at, source, original_instruction)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
      title.slice(0, 200), String(data.description ?? '').trim() || null, assigneeId, email || null, u.id, categoryId, priority, status,
      start, deadline, status === 'completed' ? ymdhms() : null, source,
      data.original_instruction ? String(data.original_instruction).slice(0, 5000) : null,
    ], conn);
    const id = r.insertId;
    if (assigneeId) await q('INSERT INTO task_assignments (task_id, user_id, assigned_by) VALUES (?,?,?)', [id, assigneeId, u.id], conn);
    const t = await taskFind(id, false, conn);
    await logActivity(id, u.id, 'created',
      `${u.name} created "${title}"${t.assignee_name ? ' and assigned it to ' + t.assignee_name : ''}${via !== 'web' ? ' via AI ' + (via === 'ai_voice' ? 'voice' : 'chat') : ''}`,
      via, null, null, null, conn);
    return t;
  });

  const emailSummary = assigneeId ? await notifyTaskAssigned(task, false, u.id) : 'unassigned – no email';
  return { task, email: emailSummary, new_member: newMember };
}

const MANAGE_FIELDS = ['title', 'description', 'priority', 'deadline', 'start_date', 'assigned_to', 'assignee', 'category', 'category_id', 'assignee_email'];
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Update a task; only keys present in `changes` are touched.
 * Returns { task, changed: {field: [old, new]}, email, undo_id }
 */
export async function taskUpdate(id, changes, u, via = 'web', recordUndo = true) {
  const task = await taskGetFor(id, u);
  const manage = canManage(task, u);
  for (const f of MANAGE_FIELDS) {
    if (has(changes, f) && !manage) {
      throw new TaskError(isLead(u) ? 'Team leads can only edit tasks of their own team.' : `Only administrators, coordinators and team leads can change a task's ${f.replace(/_/g, ' ')}.`, 403);
    }
  }
  if (has(changes, 'status') && !canProgress(task, u)) throw new TaskError('You can only update the status of tasks assigned to you.', 403);

  const set = {};
  let newMember = null;
  if (has(changes, 'title')) {
    const t = String(changes.title ?? '').trim();
    if (!t) throw new TaskError('Title cannot be empty.', 422);
    set.title = t.slice(0, 200);
  }
  if (has(changes, 'description')) set.description = String(changes.description ?? '').trim() || null;
  if (has(changes, 'priority')) {
    const pr = normalizePriority(changes.priority);
    if (!pr) throw new TaskError('Priority must be low, medium, high or urgent.', 422);
    set.priority = pr;
  }
  for (const df of ['deadline', 'start_date']) {
    if (!has(changes, df)) continue;
    if (changes[df] === null || changes[df] === '') { set[df] = null; continue; }
    const d = parseDate(changes[df]);
    if (!d) throw new TaskError(`"${changes[df]}" is not a valid date.`, 422);
    set[df] = d;
  }
  if (has(changes, 'assignee_email')) {
    const em = String(changes.assignee_email ?? '').trim();
    if (em && !isEmail(em)) throw new TaskError(`"${em}" is not a valid email address.`, 422);
    set.assignee_email = em || null;
  }
  if (has(changes, 'category') || has(changes, 'category_id')) set.category_id = await resolveCategory(changes.category ?? changes.category_id ?? '');
  const aKey = has(changes, 'assigned_to') ? 'assigned_to' : has(changes, 'assignee') ? 'assignee' : null;
  if (aKey) {
    const raw = changes[aKey];
    if (raw === null || raw === '' || raw === 'none') set.assigned_to = null;
    else {
      const r = isAdmin(u) ? await resolveOrCreateMember(raw, u, { resolveMember }) : { member: await resolveMember(raw), created: null };
      if (!canSeeAll(u) && !inScope(u, r.member.id)) throw new TaskError('Team leads can only assign tasks to members of their own team.', 403, { code: 'outside_team' });
      set.assigned_to = r.member.id;
      newMember = r.created;
    }
    // New person → drop the previous person-specific email override
    if (set.assigned_to !== (task.assigned_to === null ? null : Number(task.assigned_to)) && !has(changes, 'assignee_email')) set.assignee_email = null;
  }
  if (has(changes, 'status')) {
    const st = normalizeStatus(changes.status);
    if (!st) throw new TaskError('Status must be pending, in progress, under review or completed.', 422);
    set.status = st;
    if (st === 'completed' && task.status !== 'completed') set.completed_at = ymdhms();
    else if (st !== 'completed') set.completed_at = null;
  }
  if (has(changes, 'sort_order')) set.sort_order = Number(changes.sort_order) || 0;

  // Keep only real changes
  const diff = {};
  for (const [k, v] of Object.entries(set)) {
    const old = task[k];
    const same = (old === null && v === null) || (old !== null && v !== null && String(old) === String(v));
    if (same) delete set[k];
    else if (k !== 'completed_at' && k !== 'sort_order') diff[k] = [old, v];
  }
  if (!Object.keys(set).length) return { task, changed: {}, email: null, undo_id: null };

  let undoId = null;
  const updated = await tx(async (conn) => {
    if (recordUndo && Object.keys(diff).length) {
      const snap = Object.fromEntries(Object.keys(set).map((k) => [k, task[k]]));
      const r = await q('INSERT INTO undo_actions (user_id, task_id, kind, snapshot) VALUES (?,?,?,?)', [u.id, id, 'update', JSON.stringify(snap)], conn);
      undoId = r.insertId;
    }
    await q('UPDATE tasks SET ? WHERE id = ?', [set, id], conn);
    if (has(diff, 'assigned_to')) {
      await q('UPDATE task_assignments SET unassigned_at = NOW() WHERE task_id = ? AND unassigned_at IS NULL', [id], conn);
      if (set.assigned_to) await q('INSERT INTO task_assignments (task_id, user_id, assigned_by) VALUES (?,?,?)', [id, set.assigned_to, u.id], conn);
    }
    const fresh = await taskFind(id, false, conn);
    for (const [field, [oldV, newV]] of Object.entries(diff)) {
      const [action, msg] = describeChange(field, oldV, newV, task, fresh, u);
      await logActivity(id, u.id, action, msg, via, field, oldV, newV, conn);
    }
    return fresh;
  });

  const emails = [];
  if (has(diff, 'assigned_to') && updated.assigned_to) emails.push(await notifyTaskAssigned(updated, task.assigned_to !== null, u.id));
  if (has(diff, 'status') && updated.status === 'completed') emails.push(await notifyTaskCompleted(updated, u.id));
  else if (has(diff, 'status') && Number(updated.created_by) !== Number(u.id)) {
    await notifyUser(updated.created_by, 'status_changed', `${updated.title} → ${statusLabel(updated.status)}`, 'Updated by ' + u.name, id);
  }
  if ((has(diff, 'deadline') || has(diff, 'priority')) && !has(diff, 'assigned_to') && updated.assigned_to && Number(updated.assigned_to) !== Number(u.id)) {
    await notifyUser(updated.assigned_to, 'task_updated', 'Task updated: ' + updated.title, [
      has(diff, 'deadline') ? 'New deadline ' + fmtDate(updated.deadline) : null,
      has(diff, 'priority') ? 'Priority ' + priorityLabel(updated.priority) : null,
    ].filter(Boolean).join(' · '), id);
  }
  return { task: updated, changed: diff, email: emails.length ? emails.join('; ') : null, undo_id: undoId, new_member: newMember };
}

function describeChange(field, oldV, newV, before, after, u) {
  const who = u.name;
  switch (field) {
    case 'status': return ['status_changed', `${who} changed status from ${statusLabel(oldV)} to ${statusLabel(newV)}`];
    case 'assigned_to':
      if (!newV) return ['assigned', `${who} unassigned ${before.assignee_name || 'the task'}`];
      return [oldV ? 'reassigned' : 'assigned', oldV
        ? `${who} reassigned the task from ${before.assignee_name || 'someone'} to ${after.assignee_name || 'someone'}`
        : `${who} assigned the task to ${after.assignee_name || 'someone'}`];
    case 'deadline': return ['updated', `${who} changed the deadline from ${fmtDate(oldV)} to ${fmtDate(newV)}`];
    case 'priority': return ['updated', `${who} changed priority from ${ucfirst(oldV)} to ${ucfirst(newV)}`];
    case 'category_id': return ['updated', `${who} changed category to ${after.category_name || 'none'}`];
    case 'title': return ['updated', `${who} renamed the task to "${newV}"`];
    default: return ['updated', `${who} updated the ${field.replace(/_/g, ' ')}`];
  }
}

/** Soft delete (undoable for 1 hour). */
export async function taskDelete(id, u, via = 'web') {
  const task = await taskGetFor(id, u);
  if (!canManage(task, u)) throw new TaskError('Only administrators can delete tasks.', 403);
  await q('UPDATE tasks SET is_deleted = 1, deleted_at = NOW() WHERE id = ?', [id]);
  const r = await q('INSERT INTO undo_actions (user_id, task_id, kind, snapshot) VALUES (?,?,?,?)', [u.id, id, 'delete', '{}']);
  await logActivity(id, u.id, 'deleted', `${u.name} deleted "${task.title}"`, via);
  return { task, undo_id: r.insertId };
}

const UNDO_FIELDS = ['title', 'description', 'priority', 'deadline', 'start_date', 'assigned_to', 'assignee_email', 'category_id', 'status', 'completed_at', 'sort_order'];

export async function undoAction(undoId, u) {
  const row = await qOne('SELECT * FROM undo_actions WHERE id = ? AND user_id = ? AND used = 0 AND created_at > (NOW() - INTERVAL 1 HOUR)', [undoId, u.id]);
  if (!row) throw new TaskError('This action can no longer be undone.', 410);
  await q('UPDATE undo_actions SET used = 1 WHERE id = ?', [undoId]);
  const taskId = row.task_id;
  if (row.kind === 'delete') {
    await q('UPDATE tasks SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [taskId]);
    await logActivity(taskId, u.id, 'restored', `${u.name} restored the task (undo)`);
    return { task: await taskFind(taskId) };
  }
  const snap = Object.fromEntries(Object.entries(JSON.parse(row.snapshot || '{}')).filter(([k]) => UNDO_FIELDS.includes(k)));
  if (Object.keys(snap).length) {
    await q('UPDATE tasks SET ? WHERE id = ?', [snap, taskId]);
    if (has(snap, 'assigned_to')) {
      await q('UPDATE task_assignments SET unassigned_at = NOW() WHERE task_id = ? AND unassigned_at IS NULL', [taskId]);
      if (snap.assigned_to) await q('INSERT INTO task_assignments (task_id, user_id, assigned_by) VALUES (?,?,?)', [taskId, snap.assigned_to, u.id]);
    }
  }
  await logActivity(taskId, u.id, 'updated', `${u.name} undid the last change`);
  return { task: await taskFind(taskId) };
}

export async function commentAdd(taskId, body, u, via = 'web') {
  const task = await taskGetFor(taskId, u);
  body = String(body ?? '').trim();
  if (!body) throw new TaskError('Comment cannot be empty.', 422);
  const r = await q('INSERT INTO task_comments (task_id, user_id, body) VALUES (?,?,?)', [taskId, u.id, body.slice(0, 5000)]);
  await logActivity(taskId, u.id, 'commented', `${u.name} commented: ${truncate(body, 120)}`, via);
  for (const uid of new Set([Number(task.assigned_to), Number(task.created_by)].filter(Boolean))) {
    if (uid !== Number(u.id)) await notifyUser(uid, 'comment', `${u.name} commented on ${task.title}`, truncate(body, 200), taskId);
  }
  return qOne('SELECT c.*, u.name AS user_name, u.avatar_color FROM task_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?', [r.insertId]);
}

/** Compact representation for AI tool results. */
export function taskBrief(t) {
  return {
    id: t.id, title: t.title, description: t.description, assigned_to: t.assignee_name, status: t.status, priority: t.priority,
    category: t.category_name, start_date: t.start_date, deadline: t.deadline, overdue: !!Number(t.is_overdue),
    completed_at: t.completed_at, created_by: t.creator_name,
  };
}

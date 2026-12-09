import { q, qOne, qVal, setting } from '../db.js';
import { sendMail, emailTemplate } from './mailer.js';
import { esc, fmtDate, fmtDateTime, priorityLabel, appUrl } from '../util.js';

export async function notifyUser(userId, type, title, body = null, taskId = null) {
  await q('INSERT INTO notifications (user_id, task_id, type, title, body) VALUES (?,?,?,?,?)',
    [userId, taskId, type, String(title).slice(0, 200), body === null ? null : String(body).slice(0, 500)]);
}

/** Task override email first, then the member's profile email. */
export const assigneeEmail = (t) => t.assignee_email || t.assignee_profile_email || null;
export const taskLink = (id) => appUrl(`task?id=${id}`);

export function taskDetailRows(t) {
  return {
    Task: `#${t.id} – ${t.title}`,
    Description: t.description || '—',
    'Assigned to': t.assignee_name || 'Unassigned',
    'Assigned by': t.creator_name || '—',
    'Assigned on': fmtDate(String(t.created_at).slice(0, 10)),
    'Start date': fmtDate(t.start_date),
    Deadline: fmtDate(t.deadline),
    Priority: priorityLabel(t.priority),
    Category: t.category_name || '—',
  };
}

async function assigneeWantsEmail(t) {
  if (!t.assigned_to) return !!t.assignee_email;
  return Number(await qVal('SELECT email_notifications FROM users WHERE id = ?', [t.assigned_to])) === 1;
}

/** Assignment / reassignment: in-app notification + email. Returns a short summary for the AI/UI. */
export async function notifyTaskAssigned(t, reassigned = false, actorId = null) {
  if (!t.assigned_to) return 'no assignee';
  const type = reassigned ? 'task_reassigned' : 'task_assigned';
  if (Number(t.assigned_to) !== Number(actorId)) {
    await notifyUser(t.assigned_to, type, (reassigned ? 'Task reassigned to you: ' : 'New task: ') + t.title,
      `Deadline: ${fmtDate(t.deadline)} · Priority: ${priorityLabel(t.priority)}`, t.id);
  }
  const to = assigneeEmail(t);
  if (!to) return 'no email on file – in-app notification only';
  if (!(await assigneeWantsEmail(t))) return 'member has email notifications turned off';

  const html = emailTemplate(
    reassigned ? 'A task has been reassigned to you' : 'You have a new task',
    `Hi ${esc(t.assignee_name || '')}, ${esc(t.creator_name || 'your administrator')} has ${reassigned ? 'reassigned' : 'assigned'} the following task to you.`,
    taskDetailRows(t), taskLink(t.id));
  // One email per assignment record: retries never resend, reassigning back still notifies.
  const assignmentId = await qVal('SELECT MAX(id) FROM task_assignments WHERE task_id = ? AND user_id = ?', [t.id, t.assigned_to]);
  const r = await sendMail({ to, subject: (reassigned ? '[Reassigned] ' : '[New Task] ') + t.title, html, type,
    dedupeKey: `${type}:${t.id}:a${assignmentId || 0}`, taskId: t.id, userId: t.assigned_to });
  return r.status === 'sent' ? `email sent to ${to}` : `email ${r.status}: ${r.error}`;
}

/** Completion: confirmation to the assignee and (configurable) notice to the creator. */
export async function notifyTaskCompleted(t, actorId = null) {
  const results = [];
  const late = t.deadline && String(t.completed_at).slice(0, 10) > t.deadline;
  const rows = {
    Task: `#${t.id} – ${t.title}`,
    'Assigned person': t.assignee_name || 'Unassigned',
    'Completed on': fmtDateTime(t.completed_at),
    Deadline: fmtDate(t.deadline),
    Status: late ? 'Completed (after deadline)' : 'Completed on time',
  };
  const to = assigneeEmail(t);
  if (to && (await assigneeWantsEmail(t))) {
    const r = await sendMail({ to, subject: '[Completed] ' + t.title, type: 'task_completed',
      html: emailTemplate('Task completed', 'The following task has been marked as <strong>completed</strong>.', rows, taskLink(t.id)),
      dedupeKey: `task_completed:${t.id}:${t.completed_at}`, taskId: t.id, userId: t.assigned_to });
    results.push(`assignee email ${r.status}`);
  }
  const creatorId = Number(t.created_by);
  if (creatorId && creatorId !== Number(t.assigned_to) && (await setting('notify_creator_on_complete', '1')) === '1') {
    if (creatorId !== Number(actorId)) {
      await notifyUser(creatorId, 'task_completed', 'Completed: ' + t.title, 'By ' + (t.assignee_name || 'team member'), t.id);
    }
    const c = await qOne('SELECT email, email_notifications FROM users WHERE id = ?', [creatorId]);
    if (c && c.email && Number(c.email_notifications) === 1) {
      const r = await sendMail({ to: c.email, subject: '[Done] ' + t.title, type: 'creator_completed',
        html: emailTemplate('A task you created is complete', `${esc(t.assignee_name || 'A team member')} has completed a task you assigned.`, rows, taskLink(t.id)),
        dedupeKey: `creator_completed:${t.id}:${t.completed_at}`, taskId: t.id, userId: creatorId });
      results.push(`creator email ${r.status}`);
    }
  }
  return results.length ? results.join(', ') : 'no emails (no addresses on file)';
}

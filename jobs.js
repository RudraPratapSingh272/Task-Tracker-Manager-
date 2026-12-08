/**
 * Background automation. Every job is idempotent: emails are de-duplicated
 * through email_logs.dedupe_key and in-app notifications through a lookup,
 * so jobs can safely run hourly, after restarts, or from both the internal
 * scheduler and an external cron.
 */
import { q, qAll, qOne, qVal, setting } from '../db.js';
import { today, addDays, weekday, fmtDate, priorityLabel, esc } from '../util.js';
import { notifyUser, assigneeEmail, taskLink, taskDetailRows } from '../services/notify.js';
import { sendMail, emailTemplate } from '../services/mailer.js';
import { TASK_SELECT, logActivity } from '../services/tasks.js';
import { generateReport } from '../services/reports.js';
import { appUrl } from '../util.js';

async function notifiedToday(userId, taskId, type) {
  return !!(await qVal('SELECT 1 FROM notifications WHERE user_id = ? AND task_id <=> ? AND type = ? AND DATE(created_at) = CURDATE() LIMIT 1', [userId, taskId, type]));
}
async function wantsEmail(userId) {
  return Number(await qVal('SELECT email_notifications FROM users WHERE id = ?', [userId])) === 1;
}

/** Upcoming-deadline reminders (configurable days before). */
export async function runDeadlineReminders() {
  const days = Number(await setting('reminder_days_before', '1'));
  const t = today();
  const tasks = await qAll(`${TASK_SELECT} WHERE t.is_deleted = 0 AND t.status <> 'completed' AND t.assigned_to IS NOT NULL AND t.deadline BETWEEN ? AND ?`, [t, addDays(t, days)]);
  let emails = 0;
  for (const task of tasks) {
    const when = task.deadline === t ? 'today' : task.deadline === addDays(t, 1) ? 'tomorrow' : `on ${fmtDate(task.deadline)}`;
    if (!(await notifiedToday(task.assigned_to, task.id, 'deadline_reminder'))) {
      await notifyUser(task.assigned_to, 'deadline_reminder', `Due ${when}: ${task.title}`, `Priority ${priorityLabel(task.priority)} · status ${task.status.replace('_', ' ')}`, task.id);
    }
    const to = assigneeEmail(task);
    if (to && (await wantsEmail(task.assigned_to))) {
      const r = await sendMail({
        to, type: 'deadline_reminder', taskId: task.id, userId: task.assigned_to,
        subject: `[Reminder] Due ${when}: ${task.title}`,
        html: emailTemplate(`Deadline ${when}`, `Hi ${esc(task.assignee_name)}, this is a reminder that the task below is due <strong>${esc(when)}</strong>.`, taskDetailRows(task), taskLink(task.id)),
        dedupeKey: `deadline_reminder:${task.id}:${task.deadline}:${t}`,
      });
      if (r.status === 'sent') emails++;
    }
  }
  return { checked: tasks.length, emails };
}

/** Overdue notifications to the assignee (email + in-app) and the creator (in-app). */
export async function runOverdueAlerts() {
  const every = Math.max(1, Number(await setting('overdue_notify_repeat_days', '1')));
  const t = today();
  const tasks = await qAll(`${TASK_SELECT} WHERE t.is_deleted = 0 AND t.status <> 'completed' AND t.deadline < ?`, [t]);
  let emails = 0;
  for (const task of tasks) {
    const daysOver = Math.round((Date.parse(t) - Date.parse(task.deadline)) / 86400000);
    if ((daysOver - 1) % every !== 0) continue;           // first day overdue, then every N days
    if (daysOver === 1 && !(await qVal("SELECT 1 FROM task_activity_logs WHERE task_id = ? AND action = 'overdue' LIMIT 1", [task.id]))) {
      await logActivity(task.id, null, 'overdue', `Task became overdue (deadline ${fmtDate(task.deadline)})`, 'cron');
    }
    const title = `Overdue by ${daysOver} day${daysOver === 1 ? '' : 's'}: ${task.title}`;
    if (task.assigned_to && !(await notifiedToday(task.assigned_to, task.id, 'overdue'))) {
      await notifyUser(task.assigned_to, 'overdue', title, `Deadline was ${fmtDate(task.deadline)}`, task.id);
    }
    if (task.created_by && Number(task.created_by) !== Number(task.assigned_to) && !(await notifiedToday(task.created_by, task.id, 'overdue'))) {
      await notifyUser(task.created_by, 'overdue', title, `Assigned to ${task.assignee_name || 'nobody'}`, task.id);
    }
    const to = assigneeEmail(task);
    if (to && task.assigned_to && (await wantsEmail(task.assigned_to))) {
      const r = await sendMail({
        to, type: 'overdue', taskId: task.id, userId: task.assigned_to, subject: `[Overdue] ${task.title}`,
        html: emailTemplate('Task overdue', `Hi ${esc(task.assignee_name)}, the task below passed its deadline <strong>${daysOver} day${daysOver === 1 ? '' : 's'} ago</strong>. Please update its status or contact your administrator.`, taskDetailRows(task), taskLink(task.id)),
        dedupeKey: `overdue:${task.id}:${task.deadline}:${t}`,
      });
      if (r.status === 'sent') emails++;
    }
  }
  return { overdue: tasks.length, emails };
}

const listHtml = (title, rows) => rows.length
  ? `<h3 style="font-size:15px;margin:18px 0 6px;color:#0f172a">${title} (${rows.length})</h3><ul style="padding-left:18px;margin:0;color:#334155;font-size:14px;line-height:1.7">${rows.map((r) =>
    `<li><a href="${taskLink(r.id)}" style="color:#1d4ed8">#${r.id} ${esc(r.title)}</a> – ${fmtDate(r.deadline)} · ${priorityLabel(r.priority)}</li>`).join('')}</ul>` : '';

/** Personal daily summary for every member with open tasks. */
export async function runDailySummaries() {
  if ((await setting('daily_summary_enabled', '1')) !== '1') return { skipped: 'disabled' };
  const t = today();
  const users = await qAll("SELECT id, name, email FROM users WHERE is_active = 1 AND email_notifications = 1 AND email IS NOT NULL AND email <> ''");
  let sent = 0;
  for (const u of users) {
    const base = `${TASK_SELECT} WHERE t.is_deleted = 0 AND t.status <> 'completed' AND t.assigned_to = ?`;
    const overdue = await qAll(base + ' AND t.deadline < ? ORDER BY t.deadline', [u.id, t]);
    const dueToday = await qAll(base + ' AND t.deadline = ?', [u.id, t]);
    const upcoming = await qAll(base + ' AND t.deadline BETWEEN ? AND ? ORDER BY t.deadline', [u.id, addDays(t, 1), addDays(t, 3)]);
    if (!overdue.length && !dueToday.length && !upcoming.length) continue;
    const intro = `Good morning ${esc(u.name.split(' ')[0])}! Here is your task summary for ${fmtDate(t)}.`
      + listHtml('⚠️ Overdue', overdue) + listHtml('📌 Due today', dueToday) + listHtml('🗓️ Next 3 days', upcoming);
    const r = await sendMail({
      to: u.email, type: 'daily_summary', userId: u.id, subject: `Your tasks for ${fmtDate(t)}`,
      html: emailTemplate('Daily task summary', intro, {}, appUrl('my-tasks'), 'Open My Tasks'),
      dedupeKey: `daily_summary:${u.id}:${t}`,
    });
    if (r.status === 'sent') sent++;
  }
  return { users: users.length, sent };
}

/** Weekly team performance summary for administrators. */
export async function runWeeklySummary() {
  if ((await setting('weekly_summary_enabled', '1')) !== '1') return { skipped: 'disabled' };
  const t = today();
  if (weekday(t) !== Number(await setting('weekly_summary_day', '1'))) return { skipped: 'not summary day' };
  const admins = await qAll("SELECT id, name, email, role FROM users WHERE is_active = 1 AND role = 'admin' AND email IS NOT NULL AND email <> '' AND email_notifications = 1");
  let sent = 0;
  for (const a of admins) {
    const rep = await generateReport(a, 'last_week');
    const teamRows = rep.team.filter((m) => m.completed_in_period || m.open)
      .map((m) => `<tr><td style="padding:6px 10px">${esc(m.name)}</td><td style="padding:6px 10px;text-align:center">${m.completed_in_period}</td><td style="padding:6px 10px;text-align:center">${m.open}</td><td style="padding:6px 10px;text-align:center;color:${m.overdue ? '#b91c1c' : '#334155'}">${m.overdue}</td></tr>`).join('');
    const intro = `Here is how the team performed <strong>${esc(rep.period.label)}</strong> (${fmtDate(rep.period.from)} – ${fmtDate(rep.period.to)}).`
      + (teamRows ? `<table style="width:100%;border-collapse:collapse;margin-top:14px;font-size:14px"><tr style="background:#f8fafc;color:#64748b;font-size:12px"><th style="padding:6px 10px;text-align:left">Member</th><th>Completed</th><th>Open</th><th>Overdue</th></tr>${teamRows}</table>` : '')
      + listHtml('Currently overdue', rep.overdue_tasks.slice(0, 15));
    const r = await sendMail({
      to: a.email, type: 'weekly_summary', userId: a.id, subject: `Weekly team report – ${rep.tasks_completed} tasks completed`,
      html: emailTemplate('Weekly team performance', intro, {
        'Tasks created': rep.tasks_created, 'Tasks completed': rep.tasks_completed, 'Completed on time': rep.completed_on_time,
        'Completed late': rep.completed_late, 'Currently overdue': rep.currently_overdue,
      }, appUrl('reports'), 'Open Reports'),
      dedupeKey: `weekly_summary:${a.id}:${rep.period.from}`,
    });
    if (r.status === 'sent') sent++;
    if (!(await qOne("SELECT id FROM notifications WHERE user_id = ? AND type = 'summary' AND DATE(created_at) = CURDATE()", [a.id]))) {
      await notifyUser(a.id, 'summary', 'Weekly team report is ready', `${rep.tasks_completed} completed · ${rep.currently_overdue} overdue`);
    }
  }
  return { admins: admins.length, sent };
}

/** Housekeeping: old undo rows, login attempts. */
export async function runCleanup() {
  await q('DELETE FROM undo_actions WHERE created_at < (NOW() - INTERVAL 2 DAY)');
  await q('DELETE FROM login_attempts WHERE created_at < (NOW() - INTERVAL 1 DAY)');
  return { ok: true };
}

export const JOBS = {
  reminders: async () => ({ deadline: await runDeadlineReminders(), overdue: await runOverdueAlerts() }),
  daily: runDailySummaries,
  weekly: runWeeklySummary,
  cleanup: runCleanup,
};

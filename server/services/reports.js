/**
 * Statistics and reports – computed from live MySQL data only.
 * Members' figures are scoped to their own tasks; admins see the whole team.
 */
import { qOne, qAll, qVal } from '../db.js';
import { canSeeAll, assignableIds } from './tasks.js';
import { parseDate, today, addDays, weekday, fmtDate } from '../util.js';

export function scopeSql(u) {
  // Admins/coordinators: everything · team leads: their teams · members: their own tasks
  return canSeeAll(u) ? ['t.is_deleted = 0', []] : ['t.is_deleted = 0 AND (t.assigned_to IN (?) OR t.created_by = ?)', [assignableIds(u), u.id]];
}

export async function dashboardStats(u) {
  const [scope, p] = scopeSql(u);
  const r = await qOne(`SELECT
      COUNT(*) AS total,
      COALESCE(SUM(t.status = 'pending'),0) AS pending,
      COALESCE(SUM(t.status = 'in_progress'),0) AS in_progress,
      COALESCE(SUM(t.status = 'under_review'),0) AS under_review,
      COALESCE(SUM(t.status = 'completed'),0) AS completed,
      COALESCE(SUM(t.deadline < CURDATE() AND t.status <> 'completed'),0) AS overdue,
      COALESCE(SUM(t.assigned_to = ?),0) AS mine,
      COALESCE(SUM(t.assigned_to = ? AND t.status <> 'completed'),0) AS mine_open,
      COALESCE(SUM(t.deadline = CURDATE() AND t.status <> 'completed'),0) AS due_today,
      COALESCE(SUM(t.status = 'completed' AND t.completed_at >= DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY)),0) AS completed_this_week
    FROM tasks t WHERE ${scope}`, [u.id, u.id, ...p]);
  const s = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]));
  s.completion_rate = s.total ? Math.round((s.completed * 1000) / s.total) / 10 : 0;
  return s;
}

/** Completed vs created per day for the last N days. */
export async function weeklyCompletion(u, days = 7) {
  const [scope, p] = scopeSql(u);
  const from = addDays(today(), -(days - 1));
  const done = await qAll(`SELECT DATE(t.completed_at) d, COUNT(*) n FROM tasks t WHERE ${scope} AND t.completed_at >= ? GROUP BY DATE(t.completed_at)`, [...p, from]);
  const made = await qAll(`SELECT DATE(t.created_at) d, COUNT(*) n FROM tasks t WHERE ${scope} AND t.created_at >= ? GROUP BY DATE(t.created_at)`, [...p, from]);
  const dm = Object.fromEntries(done.map((r) => [r.d, Number(r.n)]));
  const mm = Object.fromEntries(made.map((r) => [r.d, Number(r.n)]));
  const out = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i);
    const [y, m, dd] = d.split('-').map(Number);
    const label = new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
    out.push({ date: d, label, completed: dm[d] || 0, created: mm[d] || 0 });
  }
  return out;
}

/** Per-member workload & performance. Admin: everyone; member: just themselves. */
export async function teamWorkload(u, from = null, to = null) {
  const params = [];
  let range = '';
  if (from) { range += ' AND t.completed_at >= ?'; params.push(from + ' 00:00:00'); }
  if (to) { range += ' AND t.completed_at <= ?'; params.push(to + ' 23:59:59'); }
  const userFilter = canSeeAll(u) ? '' : ` AND u.id IN (${assignableIds(u).map(Number).join(',')})`;
  const rows = await qAll(`SELECT u.id, u.name, u.username, u.email, u.role, u.designation, u.avatar_color,
      COUNT(t.id) AS total,
      COALESCE(SUM(t.status = 'pending'),0) AS pending,
      COALESCE(SUM(t.status = 'in_progress'),0) AS in_progress,
      COALESCE(SUM(t.status = 'under_review'),0) AS under_review,
      COALESCE(SUM(t.status = 'completed'),0) AS completed,
      COALESCE(SUM(t.deadline < CURDATE() AND t.status <> 'completed'),0) AS overdue,
      COALESCE(SUM(t.status = 'completed'${range}),0) AS completed_in_range,
      COALESCE(SUM(t.status = 'completed' AND (t.deadline IS NULL OR DATE(t.completed_at) <= t.deadline)),0) AS completed_on_time
    FROM users u
    LEFT JOIN tasks t ON t.assigned_to = u.id AND t.is_deleted = 0
    WHERE u.is_active = 1${userFilter}
    GROUP BY u.id ORDER BY u.name`, params);
  return rows.map((r) => {
    for (const k of ['total', 'pending', 'in_progress', 'under_review', 'completed', 'overdue', 'completed_in_range', 'completed_on_time']) r[k] = Number(r[k]);
    r.open = r.pending + r.in_progress + r.under_review;
    r.completion_rate = r.total ? Math.round((r.completed * 1000) / r.total) / 10 : 0;
    r.on_time_rate = r.completed ? Math.round((r.completed_on_time * 1000) / r.completed) / 10 : null;
    return r;
  });
}

/** Named period → [from, to, label]. */
export function periodRange(period, from = null, to = null) {
  const f = parseDate(from), t = parseDate(to);
  if (f || t) return [f || '2000-01-01', t || today(), `${f ? fmtDate(f) : 'start'} – ${t ? fmtDate(t) : 'today'}`];
  const d = today();
  const monday = addDays(d, -((weekday(d) + 6) % 7));
  const monthStart = d.slice(0, 8) + '01';
  switch (String(period || '').toLowerCase().trim()) {
    case 'today': return [d, d, 'Today'];
    case 'yesterday': { const y = addDays(d, -1); return [y, y, 'Yesterday']; }
    case 'last_week': return [addDays(monday, -7), addDays(monday, -1), 'Last week'];
    case 'month': case 'this_month': return [monthStart, d, new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })];
    case 'last_month': {
      const lastEnd = addDays(monthStart, -1);
      const lastStart = lastEnd.slice(0, 8) + '01';
      const [y, m] = lastStart.split('-').map(Number);
      return [lastStart, lastEnd, new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })];
    }
    case 'year': case 'this_year': return [d.slice(0, 4) + '-01-01', d, d.slice(0, 4)];
    case 'last_30_days': return [addDays(d, -29), d, 'Last 30 days'];
    case 'all': case 'all_time': return ['2000-01-01', d, 'All time'];
    default: return [monday, d, 'This week'];
  }
}

export async function generateReport(u, period = 'this_week', from = null, to = null, memberId = null) {
  const [f, t, label] = periodRange(period, from, to);
  const [scope, base] = scopeSql(u);
  const p = [...base];
  let memberSql = '';
  if (memberId) { memberSql = ' AND t.assigned_to = ?'; p.push(memberId); }
  const range = [f + ' 00:00:00', t + ' 23:59:59'];

  const completed = await qAll(`SELECT t.id, t.title, t.priority, t.deadline, t.completed_at, a.name AS assignee_name,
      (t.deadline IS NOT NULL AND DATE(t.completed_at) > t.deadline) AS late
    FROM tasks t LEFT JOIN users a ON a.id = t.assigned_to
    WHERE ${scope}${memberSql} AND t.status = 'completed' AND t.completed_at BETWEEN ? AND ?
    ORDER BY t.completed_at DESC LIMIT 200`, [...p, ...range]);
  const created = Number(await qVal(`SELECT COUNT(*) FROM tasks t WHERE ${scope}${memberSql} AND t.created_at BETWEEN ? AND ?`, [...p, ...range]));
  const overdue = await qAll(`SELECT t.id, t.title, t.deadline, t.priority, a.name AS assignee_name, DATEDIFF(CURDATE(), t.deadline) AS days_overdue
    FROM tasks t LEFT JOIN users a ON a.id = t.assigned_to
    WHERE ${scope}${memberSql} AND t.deadline < CURDATE() AND t.status <> 'completed' ORDER BY t.deadline LIMIT 100`, p);
  const byCategory = await qAll(`SELECT COALESCE(c.name,'Uncategorised') AS category, COUNT(*) AS n
    FROM tasks t LEFT JOIN categories c ON c.id = t.category_id
    WHERE ${scope}${memberSql} AND t.status = 'completed' AND t.completed_at BETWEEN ? AND ? GROUP BY category ORDER BY n DESC`, [...p, ...range]);
  const byStatus = await qAll(`SELECT t.status, COUNT(*) n FROM tasks t WHERE ${scope}${memberSql} GROUP BY t.status`, p);

  let team = await teamWorkload(u, f, t);
  if (memberId) team = team.filter((m) => Number(m.id) === Number(memberId));
  const late = completed.filter((c) => Number(c.late) === 1).length;

  return {
    period: { label, from: f, to: t },
    tasks_created: created,
    tasks_completed: completed.length,
    completed_late: late,
    completed_on_time: completed.length - late,
    currently_overdue: overdue.length,
    status_breakdown: Object.fromEntries(byStatus.map((r) => [r.status, Number(r.n)])),
    completed_by_category: byCategory,
    team: team.map((m) => ({
      id: m.id, name: m.name, avatar_color: m.avatar_color, completed_in_period: m.completed_in_range, open: m.open, pending: m.pending,
      in_progress: m.in_progress, under_review: m.under_review, overdue: m.overdue, completion_rate: m.completion_rate, on_time_rate: m.on_time_rate,
    })),
    completed_tasks: completed,
    overdue_tasks: overdue,
  };
}

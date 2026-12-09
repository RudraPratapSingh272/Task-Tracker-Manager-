import { config } from './config.js';

export const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
export const STATUSES = ['pending', 'in_progress', 'under_review', 'completed'];

/** Error with an HTTP status and extra JSON fields, surfaced to API/AI callers. */
export class TaskError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const statusLabel = (s) => ({ pending: 'Pending', in_progress: 'In Progress', under_review: 'Under Review', completed: 'Completed' }[s] ?? s);
export const priorityLabel = (p) => (p ? p.charAt(0).toUpperCase() + p.slice(1) : '');
export const ucfirst = priorityLabel;

export function normalizeStatus(s) {
  if (s === null || s === undefined || s === '') return null;
  const k = String(s).trim().toLowerCase().replace(/[-\s]+/g, '_');
  const map = {
    pending: 'pending', todo: 'pending', to_do: 'pending', open: 'pending', not_started: 'pending',
    in_progress: 'in_progress', inprogress: 'in_progress', progress: 'in_progress', started: 'in_progress', doing: 'in_progress',
    under_review: 'under_review', review: 'under_review', in_review: 'under_review',
    completed: 'completed', complete: 'completed', done: 'completed', finished: 'completed', closed: 'completed',
  };
  return map[k] ?? null;
}

export function normalizePriority(p) {
  if (p === null || p === undefined || p === '') return null;
  const map = { low: 'low', medium: 'medium', normal: 'medium', med: 'medium', high: 'high', important: 'high', urgent: 'urgent', critical: 'urgent', asap: 'urgent' };
  return map[String(p).trim().toLowerCase()] ?? null;
}

// ---------------------------------------------------------------- dates (app timezone)

/** 'YYYY-MM-DD' for a Date in the app timezone. */
export function ymd(d = new Date()) {
  return d.toLocaleDateString('en-CA', { timeZone: config.app.tz });
}
/** 'YYYY-MM-DD HH:MM:SS' in the app timezone. */
export function ymdhms(d = new Date()) {
  const t = d.toLocaleTimeString('en-GB', { timeZone: config.app.tz, hour12: false });
  return `${ymd(d)} ${t}`;
}
export const today = () => ymd();
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}
/** 0=Sunday … 6=Saturday for a YYYY-MM-DD string. */
export function weekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export function validYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/**
 * Parse YYYY-MM-DD or a simple natural phrase ("tomorrow", "kal", "friday",
 * "next monday", "in 3 days", "5 November", "Nov 5 2026"). Returns YYYY-MM-DD or null.
 * The AI is instructed to send ISO dates; this is a safety net.
 */
export function parseDate(v) {
  if (v === null || v === undefined) return null;
  let s = String(v).trim().toLowerCase().replace(/\s+tak$/, '').replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) { const d = s.slice(0, 10); return validYmd(d) ? d : null; }
  const t = today();
  const words = { today: 0, aaj: 0, tomorrow: 1, kal: 1, parso: 2, 'day after tomorrow': 2, yesterday: -1 };
  if (s in words) return addDays(t, words[s]);
  let m = s.match(/^(?:in\s+)?\+?(\d+)\s+days?$/);
  if (m) return addDays(t, Number(m[1]));
  m = s.match(/^(?:in\s+)?(\d+)\s+weeks?$/);
  if (m) return addDays(t, Number(m[1]) * 7);
  if (s === 'next week' || s === 'agle hafte') return addDays(t, 7);
  m = s.match(/^(next\s+|this\s+|coming\s+)?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*$/);
  if (m) {
    const target = DAYS.findIndex((d) => d.startsWith(m[2].slice(0, 3)));
    let diff = (target - weekday(t) + 7) % 7;
    if (m[1] && m[1].trim() === 'next' && diff === 0) diff = 7;
    return addDays(t, diff);
  }
  // "5 november [2026]" | "november 5 [2026]" | "5th nov"
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/) || s.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?$/);
  if (m) {
    let day, mon;
    if (/^\d/.test(m[1])) { day = Number(m[1]); mon = m[2]; } else { day = Number(m[2]); mon = m[1]; }
    const mi = MONTHS.findIndex((x) => x.startsWith(mon.slice(0, 3)));
    if (mi < 0) return null;
    let year = m[3] ? Number(m[3]) : Number(t.slice(0, 4));
    let out = `${year}-${String(mi + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!m[3] && out < addDays(t, -30)) { year++; out = `${year}-${out.slice(5)}`; }
    return validYmd(out) ? out : null;
  }
  // dd/mm/yyyy (Indian format)
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) { const out = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; return validYmd(out) ? out : null; }
  return null;
}

export function fmtDate(d) {
  if (!d) return '—';
  const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
export function fmtDateTime(s) {
  if (!s) return '—';
  return new Date(String(s).replace(' ', 'T')).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
}

export const appUrl = (p = '') => `${config.app.url}/${String(p).replace(/^\/+/, '')}`;

export const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || ''));

export const truncate = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/**
 * Snoopy's built-in agent – a rule-based natural-language engine used when
 * Gemini is not configured or unavailable (overload, quota, outage).
 *
 * It understands common English and Hinglish task commands, extracts the
 * details (person, deadline, priority, category, title), asks only for what
 * is missing, and runs everything through the same executeTool() functions as
 * Gemini – so permissions, history, notifications and emails are identical.
 */
import { qAll } from '../db.js';
import { executeTool } from './tools.js';
import { isAdmin, canEditTasks } from '../services/tasks.js';
import { looksLikeName } from '../services/members.js';
import { parseDate, today, addDays, weekday, fmtDate } from '../util.js';

// ---------------------------------------------------------------- conversation state
// Pending multi-turn state per conversation (e.g. "what's the deadline?").
const pending = new Map();
const PENDING_TTL = 15 * 60 * 1000;
function getPending(convId) {
  const p = pending.get(convId);
  if (p && Date.now() - p.at > PENDING_TTL) { pending.delete(convId); return null; }
  return p || null;
}
const setPending = (convId, p) => pending.set(convId, { ...p, at: Date.now() });
const clearPending = (convId) => pending.delete(convId);

// ---------------------------------------------------------------- vocabulary
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY_RE = '(monday|tuesday|wednesday|thursday|friday|saturday|sunday)';
const HINGLISH = /\b(ko|karo|karna|karni|kare|hai|hain|kya|kaun|kaunse|kitne|batao|mujhe|mere|ka|ki|ke|aur|tak|wala|wali|dikhao|hatao|ho gaya|ho gya)\b/i;

const FILLER = new Set(('a an the to for of task tasks assign assigned assigning create created add new please pls kindly '
  + 'ko ek karo kar karna karni karne kare hai hain do de dena dedo dijiye ki ka ke se tak by before until till on that which '
  + 'he she they should must has have needs need ji bhai wala wali hona chahiye mein me is are be it this with so ye yeh woh '
  + 'bolo kehna batana').split(' '));
const VERBS = [
  [/\b(complete|completed|finish|pura|poora)\b/i, 'Complete'],
  [/\b(prepare|taiyar|ready)\b/i, 'Prepare'],
  [/\b(fix|repair|thik|theek)\b/i, 'Fix'],
  [/\b(design)\b/i, 'Design'],
  [/\b(write|likho|likhna)\b/i, 'Write'],
  [/\b(send|bhejo|bhejna)\b/i, 'Send'],
  [/\b(organize|organise|arrange|plan)\b/i, 'Organize'],
  [/\b(conduct)\b/i, 'Conduct'],
  [/\b(review)\b/i, 'Review'],
  [/\b(update)\b/i, 'Update'],
  [/\b(build|bana|banao|banana|make)\b/i, 'Build'],
  [/\b(test|check)\b/i, 'Test'],
];
const SMALL = new Set(['and', 'of', 'in', 'with', 'for', 'to', 'the', 'a', 'an', 'on', 'at', 'by', 'or']);
const TRANSLATE = { aur: 'and', saath: 'with', liye: 'for', mein: 'in' };
// Order matters: the first matching rule wins.
const CATEGORY_HINTS = [
  [/\b(3d|cad|fusion ?360|tinkercad|blender|stl|solidworks)\b/i, '3D Design'],
  [/\b(inventory|stock|purchase|procure|procurement|kharid|kharidna|order (the )?(parts|components))\b/i, 'Inventory'],
  [/\b(video|content|blog|post|reel|newsletter|presentation|ppt|slides?|deck|poster|brochure|script|social media|youtube|instagram)\b/i, 'Content Creation'],
  [/\b(software|code|coding|app|website|api|program|programming|firmware|dashboard)\b/i, 'Software'],
  [/\b(circuit|wiring|pcb|hardware|kit|sensor|arduino|esp32|nodemcu|soldering|iot|robot|robotics|motor|servo)\b/i, 'Hardware'],
  [/\b(test|testing|qa|debug|debugging|verify|validation)\b/i, 'Testing'],
];

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------- extractors
/** Find a deadline phrase. Returns { date, span } where span is the matched text (for removal). */
export function findDate(text) {
  const t = text.toLowerCase();
  const pre = '(?:\\b(?:by|before|on|till|until|due|deadline|for)\\s+)?';
  const post = '(?:\\s+(?:tak|se pehle|ke andar|tk))?';
  const tries = [
    [new RegExp(pre + '(\\d{4}-\\d{2}-\\d{2})' + post), (m) => m[1]],
    [new RegExp(pre + '(\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{4})' + post), (m) => m[1]],
    [new RegExp(pre + '(\\d{1,2})(?:st|nd|rd|th)?\\s+' + MON_RE + '(?:\\s+(\\d{4}))?\\b' + post), (m) => `${m[1]} ${m[2]}${m[3] ? ' ' + m[3] : ''}`],
    [new RegExp(pre + MON_RE + '\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?\\b' + post), (m) => `${m[1]} ${m[2]}${m[3] ? ' ' + m[3] : ''}`],
    [new RegExp(pre + '(day after tomorrow|parso|tomorrow|kal|today|aaj|tonight)\\b' + post), (m) => (m[1] === 'tonight' ? 'today' : m[1])],
    [new RegExp(pre + '(?:the\\s+)?end of (?:the |this )?week\\b' + post), () => 'friday'],
    [new RegExp(pre + '(?:the\\s+)?end of (?:the |this )?month\\b' + post), () => '__eom'],
    [new RegExp(pre + '(next week|agle hafte|agle week)\\b' + post), () => 'next week'],
    [new RegExp(pre + '(?:in\\s+)?(\\d+)\\s+(days?|din|weeks?|hafte)(?:\\s+(?:mein|me|main))?\\b' + post), (m) => (/week|hafte/.test(m[2]) ? `in ${m[1]} weeks` : `in ${m[1]} days`)],
    [new RegExp(pre + '((?:next|this|coming|agle)\\s+)?' + DAY_RE + post), (m) => `${m[1] && /next|agle/.test(m[1]) ? 'next ' : ''}${m[2]}`],
  ];
  for (const [re, toPhrase] of tries) {
    const m = t.match(re);
    if (!m) continue;
    const phrase = toPhrase(m);
    let date;
    if (phrase === '__eom') { const d = new Date(); date = new Date(d.getFullYear(), d.getMonth() + 1, 0).toLocaleDateString('en-CA'); }
    else date = parseDate(phrase);
    if (date) return { date, span: text.substr(m.index, m[0].length) };
  }
  return null;
}

export function findPriority(text) {
  const rules = [
    [/\b(urgent|asap|turant|immediately|critical)(?:[\s-]+priority)?\b/i, 'urgent'],
    [/\b(?:priority[\s:]+)?(high|important|zaroori|jaldi)(?:[\s-]+priority)?\b/i, 'high'],
    [/\b(?:priority[\s:]+)?(low)(?:[\s-]+priority)\b|\bpriority[\s:]+low\b/i, 'low'],
    [/\b(?:priority[\s:]+)?(medium|normal)(?:[\s-]+priority)\b|\bpriority[\s:]+medium\b/i, 'medium'],
  ];
  for (const [re, p] of rules) { const m = text.match(re); if (m) return { priority: p, span: m[0] }; }
  return null;
}

let rosterCache = { at: 0, list: [] };
async function roster() {
  if (Date.now() - rosterCache.at > 30000) {
    rosterCache = { at: Date.now(), list: await qAll('SELECT id, name, username, email, designation FROM users WHERE is_active = 1') };
  }
  return rosterCache.list;
}

/**
 * Find team members mentioned in the text.
 * Full-name matches win; otherwise first-name / username matches (may be several → ambiguous).
 */
export async function findMembersIn(text) {
  const list = await roster();
  const lower = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}#@.\s-]/gu, ' ')} `;
  const has = (needle) => needle && new RegExp(`(^|[^\\p{L}])${reEsc(needle.toLowerCase())}($|[^\\p{L}])`, 'u').test(lower);
  const full = list.filter((m) => m.name.trim().includes(' ') && has(m.name));
  if (full.length) return { matches: full, spans: full.map((m) => m.name) };
  const byFirst = new Map();
  for (const m of list) {
    const first = m.name.trim().split(/\s+/)[0];
    if (first.length >= 3 && has(first)) (byFirst.get(first.toLowerCase()) || byFirst.set(first.toLowerCase(), []).get(first.toLowerCase())).push(m);
    else if (has(m.username)) byFirst.set(m.username, [m]);
  }
  if (!byFirst.size) return { matches: [], spans: [] };
  // Several different first names mentioned → keep them all (used for e.g. "from Rahul to Amit")
  const groups = [...byFirst.entries()];
  return { matches: groups.flatMap(([, ms]) => ms), groups, spans: groups.map(([k]) => k) };
}

function guessCategory(text) {
  for (const [re, name] of CATEGORY_HINTS) if (re.test(text)) return name;
  return null;
}

function titleCase(words) {
  return words.map((w, i) => {
    if (/[A-Z].*[A-Z0-9]|[0-9]/.test(w)) return w;            // IoT, ESP32, PCB – keep as typed
    const lw = w.toLowerCase();
    if (i > 0 && SMALL.has(lw)) return lw;
    return lw.charAt(0).toUpperCase() + lw.slice(1);
  }).join(' ');
}

/** Build an English title + description from a (possibly Hinglish) instruction. */
export function buildTitle(text, removeSpans) {
  let s = ` ${text} `;
  for (const span of removeSpans.filter(Boolean)) s = s.replace(new RegExp(reEsc(span), 'i'), ' ');
  // remove "for/to <x>" leftovers and connector words that wrap names
  s = s.replace(/\b(high|low|medium|urgent)[\s-]*priority\b/gi, ' ').replace(/\bpriority\b/gi, ' ');
  s = s.replace(/[.,!?;:"“”'’()]/g, ' ');
  let verb = null;
  for (const [re, v] of VERBS) {
    if (re.test(s)) { verb = v; s = s.replace(new RegExp(re.source, 'gi'), ' '); break; }
  }
  // "…testing karna hai" (must do) without an explicit verb → "Complete …"
  if (!verb && /\b(karna|karni|karne)\s+(hai|hain|h)\b/i.test(s)) verb = 'Complete';
  const words = s.split(/\s+/).filter(Boolean)
    .map((w) => TRANSLATE[w.toLowerCase()] || w)
    .filter((w) => !FILLER.has(w.toLowerCase()) || ['and', 'with', 'in'].includes(w.toLowerCase()));
  // trim connector words from both ends
  while (words.length && SMALL.has(words[0].toLowerCase())) words.shift();
  while (words.length && SMALL.has(words[words.length - 1].toLowerCase())) words.pop();
  if (!words.length) return null;
  const core = words.slice(0, 10);
  const title = titleCase(verb ? [verb, ...core] : core);
  const body = core.map((w) => (/[A-Z].*[A-Z0-9]|[0-9]/.test(w) ? w : w.toLowerCase())).join(' ');
  const description = `${verb ? verb : 'Work on'} the ${body}.`;
  return { title: title.charAt(0).toUpperCase() + title.slice(1), description };
}

/** Keywords for finding an existing task from a sentence. */
function taskKeywords(text, extraRemove = []) {
  let s = ` ${text.toLowerCase()} `;
  for (const r of extraRemove.filter(Boolean)) s = s.replace(new RegExp(reEsc(r.toLowerCase()), 'g'), ' ');
  const stop = new Set(('mark set as status to the a an task tasks project is was has been ho gaya gya gayi kar diya diya hai please pls '
    + 'completed complete done finished finish pending in progress started start review under reopen delete remove hata hatao mita do '
    + 'change update extend postpone push move deadline due date priority make it of for my me ka ki ke ko wala wali karo kardo kar '
    + 'reassign assign transfer from give now abhi ye yeh woh this that').split(' '));
  return s.replace(/[^\p{L}\p{N}\s#-]/gu, ' ').split(/\s+/).filter((w) => w.length > 1 && !stop.has(w)).join(' ').trim();
}

function taskIdIn(text) {
  const m = text.match(/(?:#|\btask\s*(?:no\.?|number|id)?\s*)(\d{1,7})\b/i);
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------- new people
const NOT_NAMES = new Set(('mujhe usko isko sabko unko inko team task tasks kal aaj parso me him her them someone everyone all '
  + 'monday tuesday wednesday thursday friday saturday sunday today tomorrow january february march april may june july august '
  + 'september october november december the a an this that next it project work').split(' '));
const nameOk = (n) => n && !n.split(/\s+/).some((w) => NOT_NAMES.has(w.toLowerCase())) && /^[\p{L}]{2,}(\s+[\p{L}]{2,}){0,2}$/u.test(n);

/** Find a person's name in a sentence when they are not on the team yet. */
export function guessNewName(text) {
  const pats = [
    /\b([\p{L}]{2,}(?:\s+[A-Z][\p{L}]+)?)\s+(?:ko|ke liye)\b/u,                                 // "Neha ko …"
    /\b(?:to|for)\s+([A-Z][\p{L}]+(?:\s+[A-Z][\p{L}]+)?)\b/u,                                    // "… to Neha Sharma …"
    /\bassign(?:ed)?\b.*?\b(?:to|for)\s+([\p{L}]{2,}(?:\s+[\p{L}]{2,})?)\s+(?:to|for|by)\b/iu,  // "assign a task to neha to …"
  ];
  for (const re of pats) {
    const m = text.match(re);
    if (m && nameOk(m[1].trim())) return m[1].trim().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
  }
  return null;
}

/** "neha@x.com, designer" / "skip" → { email, designation, skip } */
function parseMemberDetails(text) {
  if (/^\s*(skip|no|nahi|nahin|none|later|baad mein|na)\b/i.test(text)) return { skip: true };
  const em = (text.match(/[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}/) || [])[0] || null;
  const rest = text.replace(em || '', ' ')
    .replace(/\b(email|e-mail|mail|id|role|designation|post|is|hai|hain|uska|unka|uski|unki|his|her|their|and|aur|as|the|a|an|skip|wo|woh|she|he|they)\b/gi, ' ')
    .replace(/[,:;()"'.]/g, ' ').replace(/\s+/g, ' ').trim();
  const designation = rest && rest.split(' ').length <= 5 && /\p{L}/u.test(rest) ? rest.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase()) : null;
  return { email: em, designation };
}

const askDetails = (name) => `**${name}** isn't on the team yet – I'll add them as a new member. What's their **email address** and **role**? (Reply *skip* to add them without these.)`;

function addedText(m, ok) {
  return `${ok}**${m.name}** has been added to the team${m.designation ? ` as ${m.designation}` : ''}.`
    + (m.email ? ` 📧 ${m.invite.charAt(0).toUpperCase() + m.invite.slice(1)}.` : ' No email yet – you can set their password in Team Members.');
}

// ---------------------------------------------------------------- formatting
const isHinglish = (s) => HINGLISH.test(s);
const pr = (p) => (p ? p.charAt(0).toUpperCase() + p.slice(1) : '');
const dayDate = (d) => {
  if (!d) return 'no deadline';
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
};
const statusText = { pending: 'Pending', in_progress: 'In Progress', under_review: 'Under Review', completed: 'Completed' };
function taskLine(t) {
  return `- #${t.id} **${t.title}** — ${t.assigned_to || 'Unassigned'} · ${t.deadline ? 'due ' + fmtDate(t.deadline) : 'no deadline'} · ${pr(t.priority)}${t.overdue ? ' · ⚠️ overdue' : ''}${t.status === 'completed' ? ' · ✅ done' : ''}`;
}
function listReply(title, tasks, total) {
  if (!tasks.length) return `${title}: none found. 🎉`;
  const more = total > tasks.length ? `\n\n…and ${total - tasks.length} more. Open **All Tasks** to see everything.` : '';
  return `${title} (${total}):\n${tasks.slice(0, 10).map(taskLine).join('\n')}${more}`;
}
function emailNote(e) {
  if (!e) return '';
  if (/^email sent/.test(e)) return ` 📧 ${e.charAt(0).toUpperCase() + e.slice(1)}.`;
  if (/no email on file/.test(e)) return ' (No email address on file – they were notified in the app.)';
  if (/notifications turned off/.test(e)) return ' (They have email notifications turned off – notified in the app.)';
  if (/sent/.test(e)) return ` 📧 ${e.charAt(0).toUpperCase() + e.slice(1)}.`;
  if (/skipped|failed/.test(e)) return ` (Email not sent – ${e.replace(/^.*?(skipped|failed):?\s*/i, '') || e}.)`;
  return ` (Email: ${e})`;
}

const HELP = `I can manage tasks for you. Try:
- *Assign a task to [team member] to [work] by [date]*
- *[team member] ko [date] tak [work] ka task do*
- *Show pending tasks* · *Which tasks are overdue?* · *What's due tomorrow?*
- *Mark [task name] as completed*
- *Change the deadline of #12 to next Monday* · *Make #12 urgent*
- *Reassign #12 to [team member]* · *Delete #12*
- *Which team member has the most pending tasks?* · *Weekly report*`;

// ---------------------------------------------------------------- period helpers for reports/queries
function findPeriod(t) {
  const s = t.toLowerCase();
  if (/\blast week|pichle hafte\b/.test(s)) return { period: 'last_week', label: 'last week' };
  if (/\bthis week|is hafte|weekly|week\b/.test(s)) return { period: 'this_week', label: 'this week' };
  if (/\blast month|pichle mahine\b/.test(s)) return { period: 'last_month', label: 'last month' };
  if (/\bthis month|is mahine|monthly|month\b/.test(s)) return { period: 'this_month', label: 'this month' };
  if (/\bthis year|is saal|year\b/.test(s)) return { period: 'this_year', label: 'this year' };
  if (/\byesterday\b/.test(s)) return { period: 'yesterday', label: 'yesterday' };
  if (/\btoday|aaj\b/.test(s)) return { period: 'today', label: 'today' };
  const m = s.match(new RegExp('\\b(?:in|during|of)?\\s*' + MON_RE + '(?:\\s+(\\d{4}))?\\b'));
  if (m && !/\d{1,2}\s*$/.test(s.slice(0, m.index))) {
    const mi = MONTHS.findIndex((x) => x.startsWith(m[1].slice(0, 3)));
    let year = m[2] ? Number(m[2]) : Number(today().slice(0, 4));
    if (!m[2] && mi + 1 > Number(today().slice(5, 7))) year -= 1;   // "October" in November → this year; "December" → last year
    const from = `${year}-${String(mi + 1).padStart(2, '0')}-01`;
    const to = new Date(Date.UTC(year, mi + 1, 0)).toISOString().slice(0, 10);
    return { from, to, label: `${MONTHS[mi].charAt(0).toUpperCase() + MONTHS[mi].slice(1)} ${year}` };
  }
  return null;
}

// ---------------------------------------------------------------- the agent
/**
 * Handle one message. Returns { reply, actions, data_changed }.
 * `run(name, args)` executes a tool and records the action.
 */
export async function localAgent(u, message, convId, mode = 'text') {
  const actions = [];
  let changed = false;
  const channel = mode === 'voice' ? 'voice' : 'text';
  const run = async (name, args) => {
    const result = await executeTool(name, args, u, channel, convId);
    actions.push({ name, args, result });
    if (result.data_changed) changed = true;
    return result;
  };
  const reply = await respond(u, message.trim(), convId, run);
  return { reply, actions, data_changed: changed };
}

const YES = /^(yes|y|yeah|yep|haan|ha|han|ji|ji haan|ok|okay|sure|confirm|do it|kar do|haan ji)\b/i;
const NO = /^(no|n|nope|nahi|nahin|na|cancel|stop|rehne do|mat karo)\b/i;
const COMMAND = /\b(show|list|dikhao|batao|delete|remove|mark|reassign|report|overdue|pending|how many|kitne|which|kaun|find|search|create|assign|add)\b/i;

async function respond(u, text, convId, run) {
  const hing = isHinglish(text);
  const ok = hing ? 'Ho gaya! ' : 'Done! ';

  // ---------- follow-ups to a pending question
  const p = getPending(convId);
  if (p) {
    if (p.kind === 'confirm_delete') {
      if (YES.test(text)) {
        clearPending(convId);
        const r = await run('delete_task', { task_id: p.taskId, confirmed: true });
        return r.ok ? `${ok}Task #${p.taskId} **${r.deleted.title}** has been deleted. You can undo it from the receipt above for one hour.` : `I couldn't delete it: ${r.error}`;
      }
      if (NO.test(text)) { clearPending(convId); return 'Okay, I have not deleted anything.'; }
    }
    if (p.kind === 'pick_task') {
      const n = text.match(/^\s*(?:#|no\.?\s*)?(\d{1,7})\s*$/i);
      if (n) {
        const idx = Number(n[1]);
        const chosen = p.options.find((o) => o.id === idx) || p.options[idx - 1];
        if (chosen) { clearPending(convId); return applyTaskAction(p.action, chosen.id, run, ok, convId); }
      }
      if (NO.test(text)) { clearPending(convId); return 'Okay, cancelled.'; }
    }
    if (p.kind === 'new_member' || p.kind === 'add_member') {
      if (/^\s*(cancel|stop|rehne do|mat karo)\b/i.test(text)) { clearPending(convId); return 'Okay, cancelled. I have not added anyone.'; }
      const d = parseMemberDetails(text);
      clearPending(convId);
      const r = await run('add_team_member', { name: p.name, skip_details: !!d.skip, ...(d.email ? { email: d.email } : {}), ...(d.designation ? { designation: d.designation } : {}) });
      if (!r.ok) return `I couldn't add ${p.name}: ${r.error}`;
      if (p.kind === 'add_member') return addedText(r.member, ok);
      const next = await finishCreate(u, { ...p.draft, assignee: String(r.member.id) }, convId, run, '');
      return `${addedText(r.member, ok)}\n\n${next}`;
    }
    if (p.kind === 'create' && !(COMMAND.test(text) && text.split(/\s+/).length > 3)) {
      const draft = { ...p.draft };
      if (!draft.deadline) { const d = findDate(text); if (d) draft.deadline = d.date; }
      if (!draft.assignee) {
        const n = text.match(/^\s*(\d)\s*$/);
        if (n && p.candidates?.[Number(n[1]) - 1]) draft.assignee = String(p.candidates[Number(n[1]) - 1].id);
        else {
          const found = await findMembersIn(text);
          if (found.matches.length === 1) draft.assignee = String(found.matches[0].id);
          else if (found.matches.length > 1) return askWhich(found.matches, convId, draft);
          else if (/\b(me|mujhe|myself|mera|mere)\b/i.test(text)) draft.assignee = String(u.id);
          else if (isAdmin(u) && looksLikeName(text.trim()) && text.trim().split(/\s+/).length <= 3) draft.assignee = text.trim(); // a new person
        }
      }
      if (!draft.title) { const t = buildTitle(text, []); if (t) Object.assign(draft, t); }
      const pr2 = findPriority(text); if (pr2) draft.priority = pr2.priority;
      return finishCreate(u, draft, convId, run, ok);
    }
    if (!COMMAND.test(text)) clearPending(convId);
  }

  const lower = text.toLowerCase();

  // ---------- greetings / help
  if (/^(hi|hello|hey|hii+|namaste|namaskar|good (morning|afternoon|evening)|yo)\b[\s!.]*$/i.test(text)) {
    return `Hello ${u.name.split(' ')[0]}! 👋 I'm **Snoopy**. ${HELP}`;
  }
  if (/^(help|what can you do|commands|madad)\b/i.test(text) || /\bhow (do|can) i use\b/i.test(text)) return HELP;
  if (/^(thanks|thank you|thx|shukriya|dhanyavaad)\b/i.test(text)) return "You're welcome! 😊";

  // ---------- add a team member: "add Neha Sharma to the team", "Neha ko team mein add karo"
  const addMember = text.match(/\badd\s+(.+?)\s+(?:to|in|into)\s+(?:the\s+|my\s+)?team\b/i)
    || text.match(/^\s*(.+?)\s+ko\s+team\s+(?:mein|me|main)\s+(?:add|shamil)\b/i)
    || text.match(/\b(?:add|new)\s+(?:a\s+)?team\s*member\s*[:\-]?\s+(.+)$/i);
  if (addMember) {
    if (!isAdmin(u)) return 'Only administrators can add team members.';
    const inName = parseMemberDetails(addMember[1]);
    const name = addMember[1].replace(inName.email || '', ' ').split(/[,(]|\b(?:email|as|role|with)\b/i)[0].trim();
    if (!looksLikeName(name)) return 'What is the new team member\'s full name?';
    const rest = parseMemberDetails(text.replace(addMember[0], ' '));
    const email = inName.email || rest.email;
    const designation = rest.designation || (addMember[1].match(/\bas\s+(?:a|an)?\s*([\p{L}\s]{2,40})$/iu) || [])[1]?.trim() || null;
    if (!email && !designation) { setPending(convId, { kind: 'add_member', name }); return askDetails(name); }
    const r = await run('add_team_member', { name, ...(email ? { email } : {}), ...(designation ? { designation } : {}) });
    return r.ok ? addedText(r.member, ok) : `I couldn't add ${name}: ${r.error}`;
  }

  // Hinglish task without the word "task": "Rahul ko … parso tak karna hai"
  const mentioned = await findMembersIn(text);
  const newPerson = !mentioned.matches.length && isAdmin(u) ? guessNewName(text) : null;
  const koPerson = mentioned.matches.length
    ? new RegExp(`\\b(${mentioned.spans.map(reEsc).join('|')})\\s+(ko|ke liye)\\b`, 'i').test(text)
    : !!newPerson && new RegExp(`\\b${reEsc(newPerson)}\\s+(ko|ke liye)\\b`, 'i').test(text);
  const hinglishCreate = koPerson
    && /\b(karna|karni|karne|karo|kare|kar do|kardo|complete|bana|banana|banao|taiyar|prepare|bhej|bhejna|bhejo|likh|test)\b/i.test(text)
    && !/\b(batao|dikhao|show|list|kaunse|kitne|how many)\b/i.test(text);
  const isCreate = (hinglishCreate || /\b(assign|create|add|new task|task (do|de|dedo|dena|banao)|ka task|ki task|remind me to|banao task)\b/i.test(text))
    && !/\b(re-?assign|transfer)\b/i.test(text) && !taskIdIn(text);

  // ---------- bulk assign: "assign all pending hardware tasks to Rahul"
  if (/\b(assign|give|de do|do)\b/i.test(text) && /\b(all|saare|sabhi|sab)\b/i.test(text)) {
    return bulkAssign(u, text, run, ok);
  }

  // ---------- delete
  if (/\b(delete|remove|hatao|hata do|mita do|mitao)\b/i.test(text)) {
    return withTask(text, { type: 'delete' }, run, ok, convId);
  }

  // ---------- reassign
  if (/\b(re-?assign|transfer|hand over)\b/i.test(text) || (/\bassign\b/i.test(text) && taskIdIn(text))) {
    const found = await findMembersIn(text);
    const target = found.matches.length ? found.matches[found.matches.length - 1] : null;
    if (!target) return 'Who should I reassign it to? Please mention the team member\'s name.';
    if (found.groups && found.groups.length === 1 && found.matches.length > 1) {
      return `More than one person matches: ${found.matches.map((m) => `**${m.name}**${m.designation ? ` (${m.designation})` : ''}`).join(', ')}. Please use the full name.`;
    }
    return withTask(text, { type: 'assign', assignee: String(target.id) }, run, ok, convId, found.spans);
  }

  // ---------- deadline change
  if (/\b(deadline|due date)\b/i.test(text) && /\b(change|update|set|extend|move|postpone|shift|badha|to)\b/i.test(text)
      || /\b(extend|postpone|push back)\b/i.test(text)) {
    const d = findDate(text);
    if (!d) return 'What should the new deadline be? (e.g. *next Monday* or *15 November*)';
    return withTask(text, { type: 'deadline', deadline: d.date }, run, ok, convId, [d.span]);
  }

  // ---------- priority change on an existing task
  if (!isCreate && (/\bpriority\b/i.test(text) || /\bmake\b.*\b(urgent|high|low|medium)\b/i.test(text))) {
    const pri = findPriority(text) || (/\blow\b/i.test(text) ? { priority: 'low', span: 'low' } : /\bmedium\b/i.test(text) ? { priority: 'medium', span: 'medium' } : null);
    if (pri) return withTask(text, { type: 'priority', priority: pri.priority }, run, ok, convId, [pri.span]);
  }

  // ---------- status change
  if (!isCreate) {
    let status = null;
    if (/\b(mark|set|move)\b.*\b(complete|completed|done|finished)\b|\b(is|are|has been|have been)\s+(completed|done|finished)\b|\b(ho gaya|ho gya|ho gayi|kar diya|kar liya|khatam|pura ho)\b|^\s*(complete|finish|close)\b/i.test(text)) status = 'completed';
    else if (/\b(start|started|begin|in progress|shuru)\b/i.test(text) && /\b(mark|set|move|start|started|shuru|begin)\b/i.test(text)) status = 'in_progress';
    else if (/\b(under review|for review|ready for review|review mein)\b/i.test(text) || /\b(mark|set|move)\b.*\breview\b/i.test(text)) status = 'under_review';
    else if (/\b(reopen|mark .*pending|move .*pending)\b/i.test(text)) status = 'pending';
    if (status) return withTask(text, { type: 'status', status }, run, ok, convId);
  }

  // ---------- create
  if (isCreate) return startCreate(u, text, convId, run, ok);

  // ---------- reports & statistics
  if (/\b(report|summary|summarise|summarize|insights?)\b/i.test(text)) {
    const per = findPeriod(text) || { period: 'this_week', label: 'this week' };
    const who = await findMembersIn(text);
    const args = per.period ? { period: per.period } : { from: per.from, to: per.to };
    if (who.matches.length === 1) args.assignee = String(who.matches[0].id);
    const r = await run('generate_task_report', args);
    if (!r.ok) return r.error;
    const rep = r.report;
    const top = [...rep.team].sort((a, b) => b.completed_in_period - a.completed_in_period).filter((m) => m.completed_in_period || m.open).slice(0, 5);
    return `**Task report – ${rep.period.label}** (${fmtDate(rep.period.from)} – ${fmtDate(rep.period.to)})${who.matches.length === 1 ? ` for **${who.matches[0].name}**` : ''}
- Created: **${rep.tasks_created}** · Completed: **${rep.tasks_completed}** (on time ${rep.completed_on_time}, late ${rep.completed_late})
- Currently overdue: **${rep.currently_overdue}**
${top.length ? '\n**Team**\n' + top.map((m) => `- ${m.name}: ${m.completed_in_period} completed · ${m.open} open${m.overdue ? ` · ${m.overdue} overdue` : ''}`).join('\n') : ''}
${rep.overdue_tasks.length ? '\n**Overdue**\n' + rep.overdue_tasks.slice(0, 5).map((t) => `- #${t.id} ${t.title} — ${t.assignee_name || 'Unassigned'} (${t.days_overdue}d)`).join('\n') : ''}`.trim();
  }

  if (/\b(who|which (team )?member|kis(ke)?|kaun)\b.*\b(most|sabse (zyada|jyada))\b|\bworkload\b/i.test(text)) {
    const r = await run('get_team_members', {});
    if (!r.ok) return r.error;
    const ms = [...r.members].sort((a, b) => b.open_tasks - a.open_tasks);
    if (!ms.length || !ms[0].open_tasks) return 'Nobody has any open tasks right now. 🎉';
    return `**${ms[0].name}** has the most pending work: **${ms[0].open_tasks}** open task${ms[0].open_tasks === 1 ? '' : 's'}${ms[0].overdue ? ` (${ms[0].overdue} overdue)` : ''}.\n\n**Team workload**\n${ms.filter((m) => m.open_tasks).slice(0, 8).map((m) => `- ${m.name}: ${m.open_tasks} open · ${m.completed} completed${m.overdue ? ` · ${m.overdue} overdue` : ''}`).join('\n')}`;
  }

  if (/\b(how many|kitne|count|number of)\b/i.test(text)) {
    if (/\b(complete|completed|done|finish|finished|pure)\b/i.test(text)) {
      const per = findPeriod(text) || { period: 'this_week', label: 'this week' };
      const who = await findMembersIn(text);
      const args = per.period ? { period: per.period } : { from: per.from, to: per.to };
      if (who.matches.length === 1) args.assignee = String(who.matches[0].id);
      const r = await run('generate_task_report', args);
      if (!r.ok) return r.error;
      return `${who.matches.length === 1 ? who.matches[0].name : 'The team'} completed **${r.report.tasks_completed}** task${r.report.tasks_completed === 1 ? '' : 's'} ${per.label} (${r.report.completed_on_time} on time, ${r.report.completed_late} late).`;
    }
    const r = await run('get_task_statistics', {});
    const s = r.statistics;
    return `**Task statistics (${r.scope})**\n- Total: **${s.total}** · Pending: ${s.pending} · In progress: ${s.in_progress} · Under review: ${s.under_review}\n- Completed: **${s.completed}** (${s.completion_rate}%) · Overdue: **${s.overdue}** · Due today: ${s.due_today}\n- Completed this week: ${s.completed_this_week}`;
  }

  // ---------- list queries
  const args = { limit: 25 };
  const labels = [];      // adjectives: overdue, pending, completed…
  const suffix = [];      // due tomorrow, this month, matching "x"
  let owner = '';
  const who = await findMembersIn(text);
  if (/\b(my|mere|mera|meri)\b/i.test(text)) { args.mine = true; owner = 'Your'; }
  else if (who.matches.length === 1) { args.assignee = String(who.matches[0].id); owner = `${who.matches[0].name}'s`; }
  else if (who.matches.length > 1) return `Which person do you mean: ${who.matches.map((m) => `**${m.name}**`).join(', ')}?`;

  if (/\b(overdue|late|delayed|der se)\b/i.test(text)) { args.overdue = true; labels.push('overdue'); }
  else if (/\b(due|deadline|remind|reminder)\b/i.test(text) || /\b(tomorrow|today|kal|aaj|this week)\b/i.test(lower)) {
    let from = today(), to = today(), lab = 'due today';
    if (/\b(tomorrow|kal)\b/i.test(text)) { from = to = addDays(today(), 1); lab = 'due tomorrow'; }
    else if (/\b(this week|is hafte|week)\b/i.test(text)) { to = addDays(today(), 6 - ((weekday(today()) + 6) % 7)); lab = 'due this week'; }
    else if (/\bnext week|agle hafte\b/i.test(text)) { from = addDays(today(), 7 - ((weekday(today()) + 6) % 7)); to = addDays(from, 6); lab = 'due next week'; }
    else if (!/\b(today|aaj)\b/i.test(text)) { to = addDays(today(), 7); lab = 'due in the next 7 days'; }
    Object.assign(args, { due_from: from, due_to: to, open_only: true });
    suffix.push(lab);
  }
  if (/\b(completed|done|finished|pure)\b/i.test(text)) {
    args.status = 'completed'; labels.push('completed');
    const per = findPeriod(text);
    if (per) {
      const { periodRange } = await import('../services/reports.js');
      const [f, t] = per.period ? periodRange(per.period) : [per.from, per.to];
      Object.assign(args, { completed_from: f, completed_to: t }); suffix.push(per.label);
    }
  } else if (/\bin progress|ongoing|chal rahe\b/i.test(text)) { args.status = 'in_progress'; labels.push('in progress'); }
  else if (/\b(under review|review)\b/i.test(text)) { args.status = 'under_review'; labels.push('under review'); }
  else if (/\b(pending|open|remaining|baaki|incomplete|not done)\b/i.test(text)) { args.open_only = true; labels.push('pending'); }
  const pri = /\b(urgent|high|low|medium)\b/i.exec(text);
  if (pri && /\b(priority|urgent)\b/i.test(text)) { args.priority = pri[1].toLowerCase(); labels.push(`${pri[1].toLowerCase()}-priority`); }

  const narrowed = labels.length || suffix.length || owner;
  const wantsList = narrowed || /\b(show|list|dikhao|batao|which|what|kaunse|find|search|tasks?)\b/i.test(text);
  if (wantsList) {
    // Keyword search only when explicitly asked, so "remind me about tomorrow's deadlines" isn't over-filtered
    const explicit = /\b(find|search|related|regarding|wala|wale|named|called)\b/i.test(text) || (!narrowed && /\babout\b/i.test(text));
    const kw = explicit ? taskKeywords(text, [...(who.spans || []), 'find', 'search', 'about', 'related', 'regarding', 'show', 'list', 'named', 'called', 'all']) : '';
    if (kw) { args.query = kw; suffix.push(`matching “${kw}”`); }
    const r = await run('search_tasks', args);
    if (!r.ok) return r.error;
    let title = [owner, labels.join(', '), 'tasks', suffix.join(', ')].filter(Boolean).join(' ');
    title = title.charAt(0).toUpperCase() + title.slice(1);
    return listReply(title, r.tasks, r.total_matching);
  }

  return `I'm not sure what you'd like me to do. ${HELP}`;
}

// ---------------------------------------------------------------- create flow
async function startCreate(u, text, convId, run, ok) {
  const date = findDate(text);
  const pri = findPriority(text);
  const found = await findMembersIn(text);
  const draft = { original_instruction: text, priority: pri?.priority || 'medium', category: guessCategory(text) || undefined };
  if (date) draft.deadline = date.date;

  let nameSpans = [];
  if (/\b(me|mujhe|myself|mere liye|for me)\b/i.test(text) && !found.matches.length) draft.assignee = String(u.id);
  if (found.matches.length) {
    nameSpans = found.spans.flatMap((n) => [`${n} ko`, `to ${n}`, `for ${n}`, n]);
    if (found.matches.length === 1) draft.assignee = String(found.matches[0].id);
  }
  if (!canEditTasks(u)) draft.assignee = String(u.id);
  if (!draft.assignee && !found.matches.length && isAdmin(u)) {
    const newName = guessNewName(text);   // someone not on the team yet
    if (newName) { draft.assignee = newName; nameSpans = [`${newName} ko`, `to ${newName}`, `for ${newName}`, newName]; }
  }

  const t = buildTitle(text, [date?.span, pri?.span, ...nameSpans]);
  if (t) Object.assign(draft, t);
  if (found.matches.length > 1 && !draft.assignee) return askWhich(found.matches, convId, draft);
  return finishCreate(u, draft, convId, run, ok);
}

function askWhich(matches, convId, draft) {
  setPending(convId, { kind: 'create', draft, candidates: matches });
  return `More than one team member matches. Who do you mean?\n${matches.map((m, i) => `${i + 1}. **${m.name}**${m.designation ? ` – ${m.designation}` : ''}`).join('\n')}\n\nReply with the number or full name.`;
}

async function finishCreate(u, draft, convId, run, ok) {
  if (!draft.title) { setPending(convId, { kind: 'create', draft }); return 'What is the task? Please describe the work to be done.'; }
  if (!draft.assignee) { setPending(convId, { kind: 'create', draft }); return `Who should I assign **${draft.title}** to?`; }
  if (!draft.deadline) { setPending(convId, { kind: 'create', draft }); return `What is the deadline for **${draft.title}**?`; }
  clearPending(convId);
  const r = await run('create_task', draft);
  if (!r.ok) {
    if (r.code === 'ambiguous_member') return askWhich(r.candidates, convId, { ...draft, assignee: undefined });
    if (r.code === 'new_member') { setPending(convId, { kind: 'new_member', name: r.name, draft }); return askDetails(r.name); }
    if (r.code === 'member_not_found' && r.suggestions?.length) {
      setPending(convId, { kind: 'create', draft: { ...draft, assignee: undefined }, candidates: r.suggestions });
      return `${r.error}\n${r.suggestions.map((m, i) => `${i + 1}. **${m.name}**${m.designation ? ` – ${m.designation}` : ''}`).join('\n')}\n\nReply with the number, or type the full name of a new person.`;
    }
    return `I couldn't create the task: ${r.error}`;
  }
  const t = r.task;
  return `${ok}**${t.title}** has been assigned to **${t.assigned_to}**. Deadline: **${dayDate(t.deadline)}** · Priority: **${pr(t.priority)}**.${emailNote(r.email)}`;
}

// ---------------------------------------------------------------- acting on existing tasks
async function findTask(text, extra = []) {
  const id = taskIdIn(text);
  if (id) return { ids: [{ id }] };
  const kw = taskKeywords(text, extra);
  if (!kw) return { ids: [], kw };
  return { kw };
}

async function withTask(text, action, run, ok, convId, extra = []) {
  const ref = await findTask(text, extra);
  if (ref.ids?.length) return applyTaskAction(action, ref.ids[0].id, run, ok, convId);
  if (!ref.kw) return 'Which task do you mean? Mention its name or number (e.g. **#12**).';
  const r = await run('search_tasks', { query: ref.kw, limit: 10, open_only: action.type === 'status' && action.status === 'completed' ? undefined : undefined });
  if (!r.ok) return r.error;
  let tasks = r.tasks;
  if (action.type === 'status' && action.status === 'completed' && tasks.length > 1) {
    const open = tasks.filter((t) => t.status !== 'completed');
    if (open.length) tasks = open;
  }
  if (!tasks.length) return `I couldn't find a task matching “${ref.kw}”. Try the task number, e.g. **#12**.`;
  if (tasks.length === 1) return applyTaskAction(action, tasks[0].id, run, ok, convId);
  setPending(convId, { kind: 'pick_task', action, options: tasks.map((t) => ({ id: t.id, title: t.title })) });
  return `I found ${tasks.length} matching tasks. Which one?\n${tasks.slice(0, 8).map((t, i) => `${i + 1}. #${t.id} **${t.title}** — ${t.assigned_to || 'Unassigned'} · ${statusText[t.status]}`).join('\n')}\n\nReply with the number.`;
}

async function applyTaskAction(action, id, run, ok, convId) {
  let r;
  switch (action.type) {
    case 'delete': {
      const d = await run('get_task_details', { task_id: id });
      if (!d.ok) return d.error;
      setPending(convId, { kind: 'confirm_delete', taskId: id });
      return `Are you sure you want to delete #${id} **${d.task.title}**? Reply **yes** to confirm or **no** to cancel.`;
    }
    case 'status':
      r = await run('change_task_status', { task_id: id, status: action.status });
      if (!r.ok) return `I couldn't update it: ${r.error}`;
      if (!r.changed) return `#${id} **${r.task.title}** is already ${statusText[r.task.status]}.`;
      return `${ok}#${id} **${r.task.title}** is now **${statusText[r.task.status]}**.${action.status === 'completed' ? ' 🎉' : ''}${emailNote(r.email)}`;
    case 'assign':
      r = await run('assign_task', { task_id: id, assignee: action.assignee });
      if (!r.ok) return `I couldn't reassign it: ${r.error}`;
      return `${ok}#${id} **${r.task.title}** is now assigned to **${r.task.assigned_to}**.${emailNote(r.email)}`;
    case 'deadline':
      r = await run('update_deadline', { task_id: id, deadline: action.deadline });
      if (!r.ok) return `I couldn't change the deadline: ${r.error}`;
      return `${ok}The deadline for #${id} **${r.task.title}** is now **${dayDate(r.task.deadline)}**.`;
    case 'priority':
      r = await run('update_task', { task_id: id, priority: action.priority });
      if (!r.ok) return `I couldn't change the priority: ${r.error}`;
      return `${ok}#${id} **${r.task.title}** is now **${pr(r.task.priority)}** priority.`;
    default:
      return 'Sorry, I could not do that.';
  }
}

async function bulkAssign(u, text, run, ok) {
  const found = await findMembersIn(text);
  if (!found.matches.length) return 'Who should I assign them to?';
  if (found.matches.length > 1) return `Which person do you mean: ${found.matches.map((m) => `**${m.name}**`).join(', ')}?`;
  const target = found.matches[0];
  const args = { limit: 100 };
  if (/\bpending|open|baaki\b/i.test(text)) args.open_only = true;
  if (/\bunassigned\b/i.test(text)) args.query = undefined;
  const cat = guessCategory(text);
  const kw = taskKeywords(text, [...found.spans, 'all', 'saare', 'sabhi', 'sab', 'related', 'to', 'pending', 'open', 'tasks', 'hardware-related']);
  if (cat) args.category = cat; else if (kw) args.query = kw;
  const s = await run('search_tasks', args);
  if (!s.ok) return s.error;
  const ids = s.tasks.filter((t) => t.assigned_to !== target.name && t.status !== 'completed').map((t) => t.id);
  if (!ids.length) return `I didn't find any matching tasks to reassign to ${target.name}.`;
  const r = await run('bulk_update_tasks', { task_ids: ids, assignee: String(target.id) });
  if (!r.ok) return r.failed?.[0]?.error || r.error || 'I could not reassign those tasks.';
  return `${ok}Assigned **${r.updated_count}** task${r.updated_count === 1 ? '' : 's'} to **${target.name}**:\n${r.updated.map((x) => `- #${x.id} ${x.title}`).join('\n')}${r.failed.length ? `\n\nSkipped ${r.failed.length}: ${r.failed.map((f) => '#' + f.id).join(', ')}` : ''}`;
}


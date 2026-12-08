/**
 * AI function-calling layer shared by the text chatbot (Gemini generateContent)
 * and the real-time voice assistant (Gemini Live).
 *
 * Gemini only *requests* one of the functions declared here; the server
 * validates the arguments and runs them through the task service with the
 * signed-in user's permissions. No SQL or code is ever taken from the model.
 */
import { q, qAll } from '../db.js';
import { config } from '../config.js';
import { PRIORITIES, STATUSES, TaskError, today, addDays, weekday } from '../util.js';
import {
  isAdmin, canSeeAll, canEditTasks, isLead, ROLE_TITLES, membersCanCreate, taskCreate, taskUpdate, taskDelete, taskGetFor, taskList, taskBrief, resolveMember, findMembers, commentAdd, viaFromChannel,
} from '../services/tasks.js';
import { dashboardStats, teamWorkload, generateReport } from '../services/reports.js';
import { createTeamMember } from '../services/members.js';

export const MUTATING_TOOLS = ['create_task', 'update_task', 'assign_task', 'change_task_status', 'update_deadline', 'delete_task', 'bulk_update_tasks', 'add_comment', 'add_team_member'];

const str = (description, en) => (en ? { type: 'STRING', format: 'enum', enum: en, description } : { type: 'STRING', description });
const int = (description) => ({ type: 'INTEGER', description });
const bool = (description) => ({ type: 'BOOLEAN', description });
const fn = (name, description, properties = null, required = []) => {
  const d = { name, description };
  if (properties) d.parameters = { type: 'OBJECT', properties, ...(required.length ? { required } : {}) };
  return d;
};

/** Gemini function declarations (identical for text and Live). */
export function functionDeclarations() {
  const date = 'Date in YYYY-MM-DD format (resolve words like "Friday", "kal", "tomorrow" yourself using the calendar in your instructions).';
  const priority = str('Priority', PRIORITIES);
  const status = str('Status', STATUSES);
  return [
    fn('create_task', 'Create a new task and assign it. Emails the assignee automatically. Title and description MUST be professional English even if the user spoke Hindi/Hinglish.', {
      title: str('Concise English title in Title Case, imperative, max ~10 words, e.g. "Complete IoT House Project Wiring and Testing".'),
      description: str('1-3 sentence professional English description preserving every technical detail from the instruction.'),
      assignee: str('Team member name exactly as listed in the team roster (or their numeric id).'),
      assignee_email: str('Only if the user explicitly dictated an email address for this task.'),
      priority,
      start_date: str('Optional start date. ' + date),
      deadline: str(date),
      category: str('Best matching existing category name, if any.'),
      status,
      original_instruction: str("The user's original words, verbatim, in whatever language they used."),
    }, ['title', 'description', 'deadline']),
    fn('update_task', 'Edit fields of an existing task (title, description, priority, deadline, start date, category, email). Only include fields that change.', {
      task_id: int('Task ID'), title: str('New English title'), description: str('New English description'), priority,
      deadline: str(date), start_date: str(date), category: str('Category name'), assignee_email: str('Override email for the assignee'),
    }, ['task_id']),
    fn('assign_task', 'Assign or reassign an existing task to a team member. Sends a notification email.',
      { task_id: int('Task ID'), assignee: str('Team member name or id') }, ['task_id', 'assignee']),
    fn('change_task_status', 'Change the status of a task, e.g. mark as completed. Completion notifies the task creator.',
      { task_id: int('Task ID'), status }, ['task_id', 'status']),
    fn('update_deadline', 'Change the deadline of a task.', { task_id: int('Task ID'), deadline: str(date) }, ['task_id', 'deadline']),
    fn('delete_task', 'Delete a task. You MUST first ask the user to confirm and only call with confirmed=true after they explicitly agree.',
      { task_id: int('Task ID'), confirmed: bool('true only after explicit user confirmation') }, ['task_id', 'confirmed']),
    fn('bulk_update_tasks', 'Apply the same change to several tasks at once (e.g. "assign all pending hardware tasks to Rahul"). Find ids with search_tasks first.', {
      task_ids: { type: 'ARRAY', items: { type: 'INTEGER' }, description: 'Task IDs' },
      assignee: str('New assignee name or id'), status, priority, deadline: str(date),
    }, ['task_ids']),
    fn('add_comment', 'Add a comment / progress note to a task.', { task_id: int('Task ID'), comment: str('Comment text in English') }, ['task_id', 'comment']),
    fn('search_tasks', 'Search and list tasks. Use to find a task id from its name, list pending/overdue tasks, deadlines in a date range, or tasks completed by someone.', {
      query: str('Keywords from title/description/category, or a task id'),
      status, open_only: bool('Exclude completed tasks'), priority,
      assignee: str('Team member name or id'), category: str('Category name'),
      overdue: bool('Only overdue tasks'), mine: bool('Only tasks assigned to the current user'),
      due_from: str('Deadline on/after. ' + date), due_to: str('Deadline on/before. ' + date),
      completed_from: str('Completed on/after. ' + date), completed_to: str('Completed on/before. ' + date),
      limit: int('Max results (default 25)'),
    }),
    fn('get_task_details', 'Get full details of one task including comments and history.', { task_id: int('Task ID') }, ['task_id']),
    fn('add_team_member', 'Add a new person to the team (administrators only). Use when the user asks to add someone, or after a create_task/assign_task result with code "new_member" once the user has given (or skipped) the email and role.', {
      name: str('Full name of the person, exactly as the user said it'),
      email: str('Email address, only if the user gave one'),
      designation: str('Role / job title, only if the user gave one'),
      skip_details: { type: 'BOOLEAN', description: 'true ONLY if the user explicitly said to skip giving an email and role' },
    }, ['name']),
    fn('get_team_members', 'List team members (optionally filtered by name) with their roles, emails and workload.', { name: str('Optional name filter') }),
    fn('get_task_statistics', 'Current task counts: total, pending, in progress, under review, completed, overdue, due today, completed this week, completion rate.'),
    fn('generate_task_report', 'Build a report from real data for a period: tasks created/completed, on-time vs late, overdue list, per-member performance, categories.', {
      period: str('Named period', ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'last_30_days', 'this_year', 'all_time']),
      from: str('Custom start date. ' + date), to: str('Custom end date. ' + date), assignee: str('Limit to one team member (name or id)'),
    }),
  ];
}

const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** System instruction with live context: calendar, user role, roster, categories. */
export async function systemInstruction(u, channel = 'text') {
  const t = today();
  const cal = [];
  for (let k = 0; k <= 13; k++) {
    const d = addDays(t, k);
    cal.push(`${DAY_ABBR[weekday(d)]} ${d}${k === 0 ? ' (today / aaj)' : k === 1 ? ' (tomorrow / kal)' : k === 2 ? ' (parso)' : ''}`);
  }
  // Team leads only see (and may assign to) the people in the teams they lead.
  const scope = canSeeAll(u) ? null : (u.ledIds?.length ? u.ledIds : [Number(u.id)]);
  const roster = scope
    ? await qAll('SELECT id, name, designation, role FROM users WHERE is_active = 1 AND id IN (?) ORDER BY name LIMIT 150', [scope])
    : await qAll('SELECT id, name, designation, role FROM users WHERE is_active = 1 ORDER BY name LIMIT 150');
  const rosterTxt = roster.map((m) => `- #${m.id} ${m.name}${m.designation ? ` (${m.designation})` : ''}${m.role !== 'member' ? ` [${ROLE_TITLES[m.role]}]` : ''}`).join('\n');
  const cats = (await qAll('SELECT name FROM categories ORDER BY name')).map((c) => c.name).join(', ');
  const role = isAdmin(u)
    ? 'ADMINISTRATOR – full access: create, assign, edit, delete any task, view all tasks and reports, add team members.'
    : u.role === 'coordinator'
      ? 'COORDINATOR – can create, assign, reassign, edit and delete tasks for anyone, and view all tasks and reports. Cannot add people to the team; if a person is missing, say an administrator must add them.'
      : isLead(u)
        ? 'TEAM LEAD – can create, assign, reassign, edit and delete tasks only for the members of their own team(s) listed in the roster below, and view their team\'s tasks and reports. If asked to assign work to someone outside their team, say an administrator or coordinator must do it. Cannot add people to the team.'
        : 'TEAM MEMBER – can view own tasks, change status of tasks assigned to them, comment, mark complete'
          + ((await membersCanCreate()) ? ', and create tasks for themselves only' : '')
          + '. Cannot assign tasks to others, edit, reassign or delete. If they ask for something not allowed, politely say their team lead or an administrator must do it.';
  const mode = channel === 'voice'
    ? 'VOICE MODE: you are speaking aloud. Speak calmly and a little slower than normal conversation, with clear pronunciation and short pauses between sentences. When the user speaks Hindi or Hinglish, answer in natural spoken Hindi/Hinglish with proper Hindi pronunciation and an Indian accent (never an American accent); keep English technical words (Arduino, ESP32, deadline, task) as they are. Keep replies to one or two short natural sentences. Say dates as weekday plus date (e.g. "Friday, 6 November"). Never read out IDs unless asked. Do not read out long lists – summarise counts and the top 3 items.'
    : 'TEXT MODE: reply in concise, well-formatted markdown. Use short bullet lists for multiple tasks; include task IDs as #id.';

  return `You are "Snoopy", the AI task assistant inside ${config.app.name}. Use the app name naturally and do not introduce any external organization or brand.
You manage tasks by calling the provided functions. Functions read and write the real MySQL database.

CURRENT USER: ${u.name} (user id ${u.id}) – ${role}

CALENDAR (timezone ${config.app.tz}):
${cal.join('\n')}

TEAM ROSTER (id, name, designation):
${rosterTxt}

CATEGORIES: ${cats}

LANGUAGE RULES
- Users speak or type English, Hindi, Hinglish or mixed Hindi-English. Understand all of them fully.
- Reply in the same style the user used (Hinglish reply for Hinglish input, English for English). Be warm, brief and professional.
- ALL data you send to functions (title, description, comments) MUST be clear, professional English, even when the instruction was Hindi/Hinglish. Translate meaning faithfully.
- Never translate or alter person names, product names, component names or project identifiers (Arduino, ESP32, NodeMCU, Smart Dustbin, IoT House, ultrasonic sensor, servo motor, etc.). Fix obvious speech-to-text misspellings of names using the roster.
- Title: Title Case, imperative, concise (max ~10 words), e.g. "Complete IoT House Project Wiring and Testing".
- Description: 1-3 sentences that restate the work in English, keep every technical detail mentioned, and may add the natural verification steps implied by the work (e.g. "verify all connections"). Never invent people, dates, quantities or facts.

TASK CREATION
- Needed: what (title), who (assignee from roster; for team members it is always themselves), and deadline. Priority defaults to medium, status to pending, start date to today. Pick the closest existing category if one clearly fits, otherwise omit it.
- If something needed is missing, ask ONE short question for only the missing item, keep everything else you already know, and when the user answers (e.g. "Friday tak") create the task immediately – never ask them to repeat the instruction.
- Do not ask for confirmation before creating a task when all details are present; just do it.
- Pass the user's verbatim words as original_instruction.
- Hindi date words: "kal" (future tense) = tomorrow, "parso" = day after tomorrow, "aaj" = today, "agle hafte" = next week, "<weekday> tak" = by that weekday. A bare weekday means its next occurrence in the calendar above. Always send dates as YYYY-MM-DD.
- Hindi priority words: "urgent/jaldi/turant" = urgent or high as context suggests, "zaroori/important" = high.

ACTING ON EXISTING TASKS
- If the user refers to a task by name, call search_tasks first to get its id. If several tasks match, list them briefly and ask which one. If exactly one matches, proceed.
- For bulk requests ("assign all pending hardware tasks to Rahul"), search first, then call bulk_update_tasks with the ids.
- Deleting: ALWAYS ask "Are you sure you want to delete #id <title>?" first; call delete_task with confirmed=true only after a clear yes.

TRUTHFULNESS
- Never say a task was created, assigned, updated or deleted unless the function result has "ok": true. If ok is false, explain the error simply and what is needed.
- If a function returns code "ambiguous_member", list the candidates (name + designation) and ask which person is meant.
- NEW PEOPLE: if a result has code "new_member", that person is not on the team yet. Tell the user and ask, in one short question, for their email address and role/designation so you can add them (they may say "skip"). When they answer, call add_team_member with the name and whatever details they gave (if they said "skip", call it with skip_details=true), then immediately call create_task / assign_task again with the original task details – never ask them to repeat the task. Then confirm both: the new member (and whether a welcome email was sent, from member.invite) and the task.
- If a result has code "member_not_found" with "suggestions", the name looks like a typo of an existing member: ask "Did you mean …?" and wait for the answer.
- Team members (non-admins) cannot add people; if a member is not found for them, say an administrator must add that person.
- All numbers and statistics must come from function results. Never estimate or fabricate.
- After a successful create/assign, confirm with: title, assignee, deadline (weekday + date), priority, and whether an email was sent (from the "email" field).

${mode}`;
}

async function logAction(convId, u, channel, name, args, result) {
  await q('INSERT INTO ai_action_logs (conversation_id, user_id, channel, function_name, arguments, result, success) VALUES (?,?,?,?,?,?,?)', [
    convId, u.id, channel === 'voice' ? 'voice' : 'text', String(name).slice(0, 60),
    JSON.stringify(args), JSON.stringify(result).slice(0, 60000), result.ok ? 1 : 0,
  ]).catch((e) => console.error('[ai log]', e.message));
}

/** Execute one function call requested by Gemini. Always resolves to an object with `ok`. */
export async function executeTool(name, args, u, channel = 'text', convId = null) {
  args = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  let result;
  try {
    result = await dispatch(name, args, u, viaFromChannel(channel));
  } catch (e) {
    if (e instanceof TaskError) result = { ok: false, error: e.message, ...e.extra };
    else {
      console.error(`[ai tool ${name}]`, e);
      result = { ok: false, error: `Internal error while running ${name}. Nothing was changed.` };
    }
  }
  if (MUTATING_TOOLS.includes(name) && result.ok) result.data_changed = true;
  await logAction(convId, u, channel, name, args, result);
  return result;
}

function taskId(args) {
  const id = Number(String(args.task_id ?? '').replace(/^#/, ''));
  if (!id || id <= 0) throw new TaskError('A task_id is required. Use search_tasks to find it.', 422);
  return id;
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '').map((k) => [k, o[k]]));

async function dispatch(name, args, u, via) {
  switch (name) {
    case 'create_task': {
      if (!args.deadline) return { ok: false, code: 'missing_deadline', error: 'Deadline is missing. Ask the user for the deadline.' };
      if (canEditTasks(u) && !args.assignee) return { ok: false, code: 'missing_assignee', error: 'Assignee is missing. Ask the user who should do this task.' };
      const r = await taskCreate(args, u, via);
      return { ok: true, message: r.new_member ? `Task created. ${r.new_member.name} was not on the team, so they were added as a new team member.` : 'Task created and assigned.', task: taskBrief(r.task), email: r.email, link: `task?id=${r.task.id}`, ...(r.new_member ? { new_team_member: r.new_member } : {}) };
    }
    case 'update_task': {
      const changes = pick(args, ['title', 'description', 'priority', 'deadline', 'start_date', 'category', 'assignee_email']);
      if (!Object.keys(changes).length) return { ok: false, error: 'No fields to update were provided.' };
      const r = await taskUpdate(taskId(args), changes, u, via);
      return { ok: true, task: taskBrief(r.task), changed_fields: Object.keys(r.changed), email: r.email, undo_id: r.undo_id };
    }
    case 'assign_task': {
      const r = await taskUpdate(taskId(args), { assigned_to: String(args.assignee ?? '') }, u, via);
      return { ok: true, task: taskBrief(r.task), email: r.email ?? 'no change – already assigned to this person', undo_id: r.undo_id, ...(r.new_member ? { new_team_member: r.new_member } : {}) };
    }
    case 'change_task_status': {
      const r = await taskUpdate(taskId(args), { status: String(args.status ?? '') }, u, via);
      return { ok: true, task: taskBrief(r.task), changed: Object.keys(r.changed).length > 0, email: r.email, undo_id: r.undo_id };
    }
    case 'update_deadline': {
      const r = await taskUpdate(taskId(args), { deadline: String(args.deadline ?? '') }, u, via);
      return { ok: true, task: taskBrief(r.task), undo_id: r.undo_id };
    }
    case 'delete_task': {
      const id = taskId(args);
      if (args.confirmed !== true && args.confirmed !== 'true') {
        const t = await taskGetFor(id, u);
        return { ok: false, code: 'confirmation_required', error: `Ask the user to confirm deleting #${id} "${t.title}" before calling again with confirmed=true.` };
      }
      const r = await taskDelete(id, u, via);
      return { ok: true, deleted: taskBrief(r.task), undo_id: r.undo_id, message: 'Task deleted. It can be restored with Undo for 1 hour.' };
    }
    case 'bulk_update_tasks': {
      const ids = [...new Set([].concat(args.task_ids || []).map(Number).filter((n) => n > 0))];
      if (!ids.length) return { ok: false, error: 'No task ids given.' };
      if (ids.length > 100) return { ok: false, error: 'Too many tasks at once (max 100).' };
      const changes = pick(args, ['status', 'priority', 'deadline']);
      if (args.assignee) changes.assigned_to = String((await resolveMember(args.assignee)).id);
      if (!Object.keys(changes).length) return { ok: false, error: 'No change specified.' };
      const updated = [], failed = [];
      for (const id of ids) {
        try {
          const r = await taskUpdate(id, changes, u, via);
          updated.push({ id, title: r.task.title, email: r.email });
        } catch (e) {
          if (!(e instanceof TaskError)) throw e;
          failed.push({ id, error: e.message });
        }
      }
      return { ok: updated.length > 0, updated_count: updated.length, updated, failed };
    }
    case 'add_comment': {
      const c = await commentAdd(taskId(args), String(args.comment ?? ''), u, via);
      return { ok: true, comment_id: c.id };
    }
    case 'search_tasks': {
      const f = {
        q: args.query, status: args.status, priority: args.priority, category: args.category,
        overdue: args.overdue ? 1 : 0, mine: args.mine ? 1 : 0, open: args.open_only ? 1 : 0,
        due_from: args.due_from, due_to: args.due_to, completed_from: args.completed_from, completed_to: args.completed_to,
        limit: Math.min(100, Math.max(1, Number(args.limit) || 25)),
        sort: args.completed_from ? 'completed' : 'deadline',
      };
      if (args.assignee) f.assigned_to = (await resolveMember(args.assignee)).id;
      let res = await taskList(f, u);
      // Natural phrases ("smart dustbin project"): fall back to matching every keyword.
      if (res.total === 0 && f.q && String(f.q).trim().includes(' ')) res = await keywordSearch(f, u);
      return { ok: true, total_matching: res.total, returned: res.tasks.length, tasks: res.tasks.map(taskBrief) };
    }
    case 'get_task_details': {
      const t = await taskGetFor(taskId(args), u);
      const comments = await qAll('SELECT u.name AS author, c.body, c.created_at FROM task_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.task_id = ? ORDER BY c.id DESC LIMIT 10', [t.id]);
      const history = await qAll('SELECT message, created_at FROM task_activity_logs WHERE task_id = ? ORDER BY id DESC LIMIT 10', [t.id]);
      return { ok: true, task: taskBrief(t), comments, history };
    }
    case 'add_team_member': {
      const existing = await findMembers(String(args.name || ''));
      if (existing.some((m) => m.name.toLowerCase() === String(args.name || '').trim().toLowerCase())) {
        return { ok: false, code: 'already_member', error: `${args.name} is already on the team.` };
      }
      // Never add someone silently: the user must give an email or role, or explicitly say skip.
      if (!args.email && !args.designation && args.skip_details !== true && args.skip_details !== 'true') {
        return { ok: false, code: 'details_needed', error: `Before adding ${args.name}, ask the user for their email address and role (they can say "skip"). Then call add_team_member again with the details, or with skip_details=true if they said skip.` };
      }
      const m = await createTeamMember({ name: args.name, email: args.email || null, designation: args.designation || null }, u);
      return { ok: true, member: m, message: `${m.name} has been added to the team.` };
    }

    case 'get_team_members': {
      let team = await teamWorkload(u);
      if (args.name) {
        const needle = String(args.name).toLowerCase();
        team = team.filter((m) => `${m.name} ${m.username}`.toLowerCase().includes(needle));
      }
      return {
        ok: true,
        members: team.map((m) => ({
          id: m.id, name: m.name, designation: m.designation, role: m.role, email: canEditTasks(u) ? m.email : null,
          open_tasks: m.open, pending: m.pending, in_progress: m.in_progress, under_review: m.under_review,
          completed: m.completed, overdue: m.overdue, completion_rate_percent: m.completion_rate,
        })),
      };
    }
    case 'get_task_statistics':
      return { ok: true, scope: canSeeAll(u) ? 'whole organisation' : isLead(u) ? 'your teams' : 'your tasks', statistics: await dashboardStats(u) };
    case 'generate_task_report': {
      const memberId = args.assignee ? (await resolveMember(args.assignee)).id : null;
      const rep = await generateReport(u, args.period || 'this_week', args.from, args.to, memberId);
      rep.completed_tasks = rep.completed_tasks.slice(0, 40);
      return { ok: true, scope: canSeeAll(u) ? 'whole organisation' : isLead(u) ? 'your teams' : 'your tasks', report: rep };
    }
    default:
      return { ok: false, error: `Unknown function ${name}.` };
  }
}

async function keywordSearch(f, u) {
  const stop = new Set(['the', 'a', 'an', 'project', 'task', 'ka', 'ki', 'ke', 'wala', 'wali', 'of', 'for', 'and', 'to']);
  const words = String(f.q).toLowerCase().split(/\s+/).filter((w) => w.length > 1 && !stop.has(w));
  if (!words.length) return { total: 0, tasks: [] };
  const [first, ...rest] = words;
  const all = (await taskList({ ...f, q: first, limit: 1000 }, u)).tasks;
  const hits = all.filter((t) => {
    const hay = `${t.title} ${t.description || ''} ${t.category_name || ''}`.toLowerCase();
    return rest.every((w) => hay.includes(w));
  });
  return { total: hits.length, tasks: hits.slice(0, 25) };
}

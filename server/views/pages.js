/**
 * Page bodies. Each returns { title, active, body, scripts, adminOnly?, needsCreate? }.
 * Data is loaded client-side from /api, so pages only render structure.
 */
import { esc, today } from '../util.js';
import { isAdmin, canEditTasks, canSeeAll, ROLE_TITLES } from '../services/tasks.js';

const CHART = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js';

function filterBar(u, { status = true, person = true } = {}) {
  return `<div class="card mb-3"><div class="card-body py-3">
  <form class="filter-bar" id="filters" onsubmit="return false">
    <input class="form-control" type="search" name="q" placeholder="Search…" style="min-width:180px">
    ${person && canEditTasks(u) ? '<select class="form-select" name="assigned_to" data-fill="members"><option value="">All people</option></select>' : ''}
    ${status ? `<select class="form-select" name="status">
      <option value="">All statuses</option><option value="pending">Pending</option><option value="in_progress">In Progress</option>
      <option value="under_review">Under Review</option><option value="completed">Completed</option></select>` : ''}
    <select class="form-select" name="priority">
      <option value="">All priorities</option><option value="urgent">Urgent</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
    </select>
    <select class="form-select" name="category_id" data-fill="categories"><option value="">All categories</option></select>
    <input class="form-control" type="date" name="due_from" title="Deadline from" aria-label="Deadline from">
    <input class="form-control" type="date" name="due_to" title="Deadline to" aria-label="Deadline to">
    <div class="form-check ms-1"><input class="form-check-input" type="checkbox" name="overdue" value="1" id="fOverdue"><label class="form-check-label small" for="fOverdue">Overdue only</label></div>
    <button class="btn btn-link btn-sm text-secondary" type="reset">Clear</button>
  </form>
</div></div>`;
}

function viewSwitch(active, mine) {
  const m = mine ? '?mine=1' : '';
  const btn = (key, href, icon, label) => `<a class="btn ${active === key ? 'btn-primary' : 'btn-light'}" href="${href}"><i class="bi bi-${icon} me-1"></i>${label}</a>`;
  return `<div class="btn-group view-switch" role="group" aria-label="View">
    ${btn('list', mine ? '/my-tasks' : '/tasks', 'list-ul', 'List')}${btn('kanban', '/board' + m, 'kanban', 'Board')}${btn('calendar', '/calendar' + m, 'calendar3', 'Calendar')}</div>`;
}

const skeletonList = '<div class="p-3"><div class="skeleton mb-2"></div><div class="skeleton w-75"></div></div>';

export const pages = {
  // ------------------------------------------------------------------ dashboard
  dashboard: (u, { canCreate }) => {
    const cards = [
      ['total', 'Total Tasks', 'collection', 'navy', '/tasks'],
      ['pending', 'Pending', 'hourglass-split', 'amber', '/tasks?status=pending'],
      ['in_progress', 'In Progress', 'arrow-repeat', 'blue', '/tasks?status=in_progress'],
      ['under_review', 'Under Review', 'eye', 'violet', '/tasks?status=under_review'],
      ['completed', 'Completed', 'check2-circle', 'green', '/tasks?status=completed'],
      ['overdue', 'Overdue', 'exclamation-octagon', 'red', '/tasks?overdue=1'],
      ['mine_open', 'Assigned to Me', 'person-check', 'cyan', '/my-tasks'],
    ].map(([key, label, icon, tone, href]) => `<div class="col-6 col-md-4 col-xl"><a class="card stat-card" href="${href}">
        <span class="stat-icon tone-${tone}"><i class="bi bi-${icon}"></i></span>
        <div><div class="stat-value" data-stat="${key}"><span class="skeleton d-inline-block" style="width:36px;height:24px"></span></div><div class="stat-label">${label}</div></div></a></div>`).join('');
    const dateLabel = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return {
      title: 'Dashboard', active: 'dashboard', scripts: [CHART, '/assets/js/pages/dashboard.js'],
      body: `
<div class="d-flex flex-wrap justify-content-between align-items-end gap-3 mb-4">
  <div>
    <h2 class="fw-bold mb-1" style="letter-spacing:-.02em">Hello, ${esc(u.name.split(' ')[0])} 👋</h2>
    <p class="text-secondary mb-0">${dateLabel} · Here's what's happening with ${canSeeAll(u) ? 'your organisation' : canEditTasks(u) ? 'your team' : 'your tasks'}.</p>
  </div>
  <div class="d-flex gap-2">
    <button class="btn btn-light" onclick="FGChat.open()"><i class="bi bi-stars text-primary me-1"></i>Ask Snoopy</button>
    ${canCreate ? '<a class="btn btn-primary" href="/task-create"><i class="bi bi-plus-lg me-1"></i>New Task</a>' : ''}
  </div>
</div>
<div class="row g-3 mb-4">${cards}</div>
<div class="row g-3">
  <div class="col-xl-8"><div class="row g-3">
    <div class="col-md-6"><div class="card h-100"><div class="card-header"><span><i class="bi bi-sun text-warning me-2"></i>Today's Tasks</span><span class="badge-soft st-pending" id="todayCount">0</span></div><div id="todayList">${skeletonList}</div></div></div>
    <div class="col-md-6"><div class="card h-100"><div class="card-header"><span><i class="bi bi-calendar-event text-primary me-2"></i>Upcoming Deadlines</span><a class="small" href="/calendar">Calendar</a></div><div id="upcomingList">${skeletonList}</div></div></div>
    <div class="col-12"><div class="card"><div class="card-header"><span><i class="bi bi-graph-up-arrow text-primary me-2"></i>Weekly Completion</span><small class="text-secondary" id="weekSummary"></small></div>
      <div class="card-body"><div style="height:240px"><canvas id="weeklyChart" aria-label="Tasks completed and created per day"></canvas></div></div></div></div>
    <div class="col-md-6"><div class="card h-100"><div class="card-header"><span><i class="bi bi-exclamation-octagon text-danger me-2"></i>Overdue</span><a class="small" href="/tasks?overdue=1">View all</a></div><div id="overdueList">${skeletonList}</div></div></div>
    <div class="col-md-6"><div class="card h-100"><div class="card-header"><span><i class="bi bi-clipboard-plus text-primary me-2"></i>Recently Assigned</span><a class="small" href="/tasks?sort=newest">View all</a></div><div id="recentList">${skeletonList}</div></div></div>
  </div></div>
  <div class="col-xl-4">
    <div class="card mb-3"><div class="card-header"><span><i class="bi bi-pie-chart text-primary me-2"></i>Completion</span></div>
      <div class="card-body d-flex align-items-center gap-3">
        <div style="width:140px;height:140px;position:relative"><canvas id="donut" aria-label="Tasks by status"></canvas>
          <div class="position-absolute top-50 start-50 translate-middle text-center"><div class="fw-bold fs-4" id="rate">–</div><small class="text-secondary">done</small></div></div>
        <div class="small flex-grow-1" id="donutLegend"></div></div></div>
    ${canEditTasks(u) ? `<div class="card mb-3"><div class="card-header"><span><i class="bi bi-people text-primary me-2"></i>Team Performance</span><a class="small" href="/team">Team</a></div><div id="teamList">${skeletonList}</div></div>` : ''}
    <div class="card"><div class="card-header"><span><i class="bi bi-activity text-primary me-2"></i>Recent Activity</span><a class="small" href="/activity">All</a></div><div id="activityList">${skeletonList}</div></div>
  </div>
</div>`,
    };
  },

  // ------------------------------------------------------------------ list views
  tasks: (u, { canCreate, mine = false }) => ({
    title: mine ? 'My Tasks' : 'All Tasks', active: mine ? 'my-tasks' : 'tasks', scripts: ['/assets/js/filters.js', '/assets/js/pages/tasks.js'],
    body: `
<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
  ${viewSwitch('list', mine)}
  <div class="d-flex gap-2 flex-wrap">
    <select class="form-select form-select-sm w-auto" id="sortSel" aria-label="Sort">
      <option value="deadline">Sort: Deadline</option><option value="priority">Sort: Priority</option>
      <option value="newest">Sort: Newest</option><option value="updated">Sort: Recently updated</option>
    </select>
    <a class="btn btn-light btn-sm" id="exportBtn" href="#"><i class="bi bi-file-earmark-spreadsheet me-1"></i>Export CSV</a>
    ${canCreate ? '<a class="btn btn-primary btn-sm" href="/task-create"><i class="bi bi-plus-lg me-1"></i>New Task</a>' : ''}
  </div>
</div>
${filterBar(u, { person: !mine })}
<div class="card">
  <div class="card-header"><span id="resultCount">Tasks</span></div>
  <div class="table-wrap"><table class="table table-hover align-middle">
    <thead><tr><th style="width:36px"></th><th>Task</th><th>Assigned To</th><th>Deadline</th><th>Priority</th><th>Status</th><th>Category</th>${canEditTasks(u) ? '<th style="width:48px"></th>' : ''}</tr></thead>
    <tbody id="taskRows">${'<tr class="loading-row"><td colspan="8"><div class="skeleton"></div></td></tr>'.repeat(5)}</tbody>
  </table></div>
</div>
<script>window.FG_LIST = { mine: ${mine} };</script>`,
  }),

  // ------------------------------------------------------------------ create / edit
  'task-create': (u, { editId }) => ({
    title: editId ? 'Edit Task' : 'New Task', active: 'create', scripts: ['/assets/js/pages/task-form.js'],
    body: `
<div class="row g-3">
  <div class="col-lg-8"><div class="card">
    <div class="card-header"><span>${editId ? `Edit task #${editId}` : 'New task'}</span>
      ${editId ? '' : '<button class="btn btn-sm btn-light" onclick="FGChat.open()"><i class="bi bi-stars text-primary me-1"></i>Create with AI instead</button>'}</div>
    <div class="card-body">
      <form id="taskForm" novalidate>
        <div class="mb-3"><label class="form-label" for="title">Title *</label>
          <input class="form-control form-control-lg" id="title" name="title" required maxlength="200" placeholder="Task title">
          <div class="invalid-feedback">Please enter a title.</div></div>
        <div class="mb-3"><label class="form-label" for="description">Description</label>
          <textarea class="form-control" id="description" name="description" rows="4" placeholder="What needs to be done, acceptance criteria, links…"></textarea></div>
        <div class="row g-3">
          <div class="col-md-6"><label class="form-label" for="assigned_to">Assign to</label>
            <select class="form-select" id="assigned_to" name="assigned_to" ${canEditTasks(u) ? '' : 'disabled'}></select></div>
          <div class="col-md-6"><label class="form-label" for="assignee_email">Email <span class="text-muted fw-normal">(optional override)</span></label>
            <input class="form-control" type="email" id="assignee_email" name="assignee_email" placeholder="Uses the member's profile email if empty" ${isAdmin(u) ? '' : 'disabled'}></div>
          <div class="col-md-4"><label class="form-label" for="priority">Priority</label>
            <select class="form-select" id="priority" name="priority"><option value="low">Low</option><option value="medium" selected>Medium</option><option value="high">High</option><option value="urgent">Urgent</option></select></div>
          <div class="col-md-4"><label class="form-label" for="status">Status</label>
            <select class="form-select" id="status" name="status"><option value="pending">Pending</option><option value="in_progress">In Progress</option><option value="under_review">Under Review</option><option value="completed">Completed</option></select></div>
          <div class="col-md-4"><label class="form-label" for="category">Category</label><select class="form-select" id="category" name="category_id"></select></div>
          <div class="col-md-6"><label class="form-label" for="start_date">Start date</label><input class="form-control" type="date" id="start_date" name="start_date" value="${today()}"></div>
          <div class="col-md-6"><label class="form-label" for="deadline">Deadline</label><input class="form-control" type="date" id="deadline" name="deadline"></div>
        </div>
        <div class="d-flex gap-2 justify-content-end mt-4">
          <a class="btn btn-light" href="${editId ? `/task?id=${editId}` : '/tasks'}">Cancel</a>
          <button class="btn btn-primary" type="submit" id="saveBtn"><i class="bi bi-check-lg me-1"></i>${editId ? 'Save changes' : 'Create &amp; assign'}</button>
        </div>
      </form>
    </div></div></div>
  <div class="col-lg-4"><div class="card"><div class="card-body">
    <h6 class="fw-bold"><i class="bi bi-lightning-charge text-primary me-1"></i>Faster with Snoopy</h6>
    <p class="small text-secondary">Open the assistant (bottom-right) and say or type what needs to be done, who should do it and by when – in English, Hindi or Hinglish.</p>
    <p class="small text-secondary mb-0">Snoopy writes a clean English title and description, finds the team member, sets the deadline, saves the task and emails them.</p>
  </div></div></div>
</div>
<script>window.FG_EDIT_ID = ${Number(editId) || 0};</script>`,
  }),

  // ------------------------------------------------------------------ detail
  task: (_u, { taskId }) => ({
    title: `Task #${taskId}`, active: 'tasks', scripts: ['/assets/js/pages/task.js'],
    body: `<div id="taskView" data-id="${Number(taskId) || 0}"><div class="card"><div class="card-body"><div class="skeleton mb-3" style="height:28px;width:60%"></div><div class="skeleton mb-2"></div><div class="skeleton w-75"></div></div></div></div>`,
  }),

  // ------------------------------------------------------------------ kanban
  kanban: (u, { mine }) => ({
    title: 'Task Board', active: 'kanban', scripts: ['/assets/js/filters.js', '/assets/js/pages/kanban.js'],
    body: `
<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
  ${viewSwitch('kanban', mine)}
  <small class="text-secondary"><i class="bi bi-arrows-move me-1"></i>Drag cards between columns to update their status</small>
</div>
${filterBar(u, { status: false, person: !mine })}
<div class="kanban" id="board">
  ${[['pending', 'Pending', '#94a3b8'], ['in_progress', 'In Progress', '#1d4ed8'], ['under_review', 'Under Review', '#7c3aed'], ['completed', 'Completed', '#059669']].map(([s, l, c]) => `
  <section class="kanban-col" data-status="${s}">
    <header><span><span class="dot me-2" style="background:${c}"></span>${l}</span><span class="count" data-count="${s}">0</span></header>
    <div class="kanban-list" data-list="${s}"><div class="skeleton" style="height:80px"></div></div>
  </section>`).join('')}
</div>
<script>window.FG_LIST = { mine: ${!!mine} };</script>`,
  }),

  // ------------------------------------------------------------------ calendar
  calendar: (u, { mine }) => ({
    title: 'Schedule', active: 'calendar', scripts: ['/assets/js/filters.js', '/assets/js/pages/calendar.js'],
    body: `
<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
  ${viewSwitch('calendar', mine)}
  <div class="d-flex align-items-center gap-2">
    <button class="btn btn-light btn-sm" id="calPrev" aria-label="Previous month"><i class="bi bi-chevron-left"></i></button>
    <strong id="calTitle" style="min-width:150px" class="text-center"></strong>
    <button class="btn btn-light btn-sm" id="calNext" aria-label="Next month"><i class="bi bi-chevron-right"></i></button>
    <button class="btn btn-light btn-sm" id="calToday">Today</button>
  </div>
</div>
${filterBar(u, { person: !mine })}
<div class="card overflow-hidden"><div class="cal-grid" id="calGrid"></div></div>
<div class="modal fade" id="dayModal" tabindex="-1"><div class="modal-dialog modal-dialog-centered modal-dialog-scrollable"><div class="modal-content">
  <div class="modal-header"><h5 class="modal-title" id="dayTitle"></h5><button class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button></div>
  <div class="modal-body p-0" id="dayBody"></div></div></div></div>
<script>window.FG_LIST = { mine: ${!!mine} };</script>`,
  }),

  // ------------------------------------------------------------------ team
  team: (u) => ({
    title: 'Team Members', active: 'team', editorsOnly: true, scripts: ['/assets/js/pages/team.js'],
    body: `
<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
  <p class="text-secondary mb-0">${isAdmin(u) ? 'Organise people into teams and give them titles from the ⋮ menu on each person.' : canSeeAll(u) ? 'Everyone in the organisation.' : 'The members of the team(s) you lead.'}</p>
  ${isAdmin(u) ? `<div class="d-flex gap-2"><button class="btn btn-light" id="addTeam"><i class="bi bi-diagram-3 me-1"></i>New team</button>
    <button class="btn btn-primary" id="addMember"><i class="bi bi-person-plus me-1"></i>Add member</button></div>` : ''}
</div>
<div id="pendingBox"></div>
<div class="d-flex align-items-center justify-content-between mb-2"><h6 class="fw-bold mb-0">Teams</h6><small class="text-secondary" id="teamHint"></small></div>
<div class="row g-3 mb-4" id="teamCards"></div>
<div class="d-flex flex-wrap align-items-center gap-2 mb-3">
  <h6 class="fw-bold mb-0 me-auto">People</h6>
  <input class="form-control form-control-sm w-auto" type="search" id="peopleSearch" placeholder="Search people" aria-label="Search people">
  <select class="form-select form-select-sm w-auto" id="teamFilter" aria-label="Filter by team"><option value="">All teams</option></select>
  <select class="form-select form-select-sm w-auto" id="roleFilter" aria-label="Filter by title">
    <option value="">All titles</option><option value="admin">Administrators</option><option value="coordinator">Coordinators</option><option value="lead">Team Leads</option><option value="member">Team Members</option>
  </select>
</div>
<div class="row g-3" id="teamGrid"><div class="col-12"><div class="skeleton" style="height:120px"></div></div></div>
<div class="modal fade" id="teamModal" tabindex="-1"><div class="modal-dialog modal-dialog-centered modal-sm"><form class="modal-content" id="teamForm" novalidate>
  <div class="modal-header"><h5 class="modal-title" id="teamTitle">New team</h5><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button></div>
  <div class="modal-body"><input type="hidden" name="id">
    <label class="form-label" for="teamName">Team name</label>
    <div class="d-flex gap-2"><input class="form-control form-control-color" type="color" name="color" value="#2563eb" title="Colour"><input class="form-control" id="teamName" name="name" required maxlength="80"></div>
  </div>
  <div class="modal-footer"><button type="button" class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary">Save</button></div>
</form></div></div>
<div class="modal fade" id="memberModal" tabindex="-1"><div class="modal-dialog modal-dialog-centered"><form class="modal-content" id="memberForm" novalidate>
  <div class="modal-header"><h5 class="modal-title" id="memberTitle">Add member</h5><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button></div>
  <div class="modal-body"><input type="hidden" name="id">
    <div class="row g-3">
      <div class="col-md-6"><label class="form-label">Full name *</label><input class="form-control" name="name" required></div>
      <div class="col-md-6"><label class="form-label">Username</label><input class="form-control" name="username" placeholder="auto from name"></div>
      <div class="col-md-6"><label class="form-label">Email <span class="text-muted fw-normal">(optional)</span></label><input class="form-control" type="email" name="email" placeholder="for task notifications"></div>
      <div class="col-md-6"><label class="form-label">Phone</label><input class="form-control" name="phone"></div>
      <div class="col-md-6"><label class="form-label">Designation / Role</label><input class="form-control" name="designation"></div>
      <div class="col-md-6" id="roleField"><label class="form-label">Title</label><select class="form-select" name="role"><option value="member">Team Member</option><option value="coordinator">Coordinator</option><option value="admin">Administrator</option></select>
        <small class="text-secondary">Make someone a Team Lead from the ⋮ menu after adding them.</small></div>
      <div class="col-12"><label class="form-label" id="pwLabel">Password *</label><div class="input-group"><input class="form-control" type="password" id="mPassword" name="password" minlength="8" autocomplete="new-password" placeholder="min 8 characters">
        <button class="btn btn-light border" type="button" id="mPwToggle" aria-label="Show password"><i class="bi bi-eye"></i></button></div></div>
      <div class="col-12 d-flex gap-4">
        <div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="email_notifications" id="mEmail" checked><label class="form-check-label" for="mEmail">Email notifications</label></div>
        <div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="is_active" id="mActive" checked><label class="form-check-label" for="mActive">Active</label></div>
      </div>
    </div></div>
  <div class="modal-footer"><button type="button" class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary">Save</button></div>
</form></div></div>`,
  }),

  // ------------------------------------------------------------------ reports
  reports: (u) => ({
    title: 'Reports & Analytics', active: 'reports', scripts: [CHART, '/assets/js/pages/reports.js'],
    body: `
<div class="card mb-3"><div class="card-body py-3"><form class="filter-bar" id="repFilters" onsubmit="return false">
  <select class="form-select" name="period">
    <option value="this_week">This week</option><option value="last_week">Last week</option><option value="this_month" selected>This month</option>
    <option value="last_month">Last month</option><option value="last_30_days">Last 30 days</option><option value="this_year">This year</option><option value="all_time">All time</option><option value="custom">Custom range…</option>
  </select>
  <input class="form-control" type="date" name="from" hidden aria-label="From"><input class="form-control" type="date" name="to" hidden aria-label="To">
  ${canEditTasks(u) ? '<select class="form-select" name="member"><option value="">Whole team</option></select>' : ''}
  <button class="btn btn-light ms-auto" type="button" id="askReport"><i class="bi bi-stars text-primary me-1"></i>Ask Snoopy for a summary</button>
  <a class="btn btn-light" id="repExport" href="/api?r=tasks.export"><i class="bi bi-download me-1"></i>CSV</a>
</form></div></div>
<div class="row g-3 mb-3" id="repStats"></div>
<div class="row g-3">
  <div class="col-lg-8"><div class="card h-100"><div class="card-header"><span>Completion trend (30 days)</span></div><div class="card-body"><div style="height:280px"><canvas id="trendChart" aria-label="Completed and created per day"></canvas></div></div></div></div>
  <div class="col-lg-4"><div class="card h-100"><div class="card-header"><span>Completed by category</span></div><div class="card-body"><div style="height:280px"><canvas id="catChart" aria-label="Completed by category"></canvas></div></div></div></div>
  <div class="col-12"><div class="card"><div class="card-header"><span>Team performance</span><small class="text-secondary" id="repPeriod"></small></div>
    <div class="table-wrap"><table class="table align-middle"><thead><tr><th>Member</th><th>Completed (period)</th><th>Open</th><th>In progress</th><th>Under review</th><th>Overdue</th><th style="min-width:160px">Completion rate</th><th>On time</th></tr></thead><tbody id="repTeam"></tbody></table></div></div></div>
  <div class="col-lg-6"><div class="card h-100"><div class="card-header"><span>Completed in period</span></div><div id="repDone"></div></div></div>
  <div class="col-lg-6"><div class="card h-100"><div class="card-header"><span>Currently overdue</span></div><div id="repOverdue"></div></div></div>
</div>`,
  }),

  // ------------------------------------------------------------------ notifications
  notifications: () => ({
    title: 'Notifications', active: 'notifications', scripts: ['/assets/js/pages/notifications.js'],
    body: `
<div class="d-flex justify-content-between align-items-center mb-3">
  <div class="btn-group" role="group"><button class="btn btn-primary" data-filter="all">All</button><button class="btn btn-light" data-filter="unread">Unread</button></div>
  <button class="btn btn-light" id="readAll"><i class="bi bi-check2-all me-1"></i>Mark all as read</button>
</div>
<div class="card" id="notifPage">${skeletonList}</div>`,
  }),

  // ------------------------------------------------------------------ activity
  activity: () => ({
    title: 'Activity Log', active: 'activity', scripts: ['/assets/js/pages/activity.js'],
    body: `
<div class="d-flex flex-wrap gap-2 align-items-center mb-3">
  <select class="form-select w-auto" id="viaFilter" aria-label="Source">
    <option value="">All sources</option><option value="web">Web app</option><option value="ai_text">AI chat</option><option value="ai_voice">AI voice</option><option value="cron">Automation</option>
  </select>
</div>
<div class="card"><div id="actList">${skeletonList}</div>
  <div class="text-center p-3 border-top"><button class="btn btn-light btn-sm" id="actMore" hidden>Load more</button></div></div>`,
  }),

  // ------------------------------------------------------------------ settings
  settings: () => ({
    title: 'Settings', active: 'settings', adminOnly: true, scripts: ['/assets/js/pages/settings.js'],
    body: `
<div class="row g-3">
  <div class="col-lg-7">
    <form class="card mb-3" id="settingsForm"><div class="card-header"><span><i class="bi bi-alarm me-1"></i>Reminders &amp; automation</span></div><div class="card-body">
      <div class="row g-3">
        <div class="col-md-6"><label class="form-label">Deadline reminder – days before</label><select class="form-select" name="reminder_days_before"><option value="0">On the deadline day</option><option value="1">1 day before</option><option value="2">2 days before</option><option value="3">3 days before</option><option value="7">1 week before</option></select></div>
        <div class="col-md-6"><label class="form-label">Send reminders at (hour)</label><select class="form-select" name="reminder_hour">${Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, '0')}:00</option>`).join('')}</select></div>
        <div class="col-md-6"><label class="form-label">Repeat overdue alerts every</label><select class="form-select" name="overdue_notify_repeat_days"><option value="1">day</option><option value="2">2 days</option><option value="3">3 days</option><option value="7">week</option></select></div>
        <div class="col-md-6"><label class="form-label">Weekly summary day</label><select class="form-select" name="weekly_summary_day">${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></div>
        ${[['notify_creator_on_complete', 'Notify the task creator when a task is completed'], ['daily_summary_enabled', 'Send daily task summary emails'],
          ['weekly_summary_enabled', 'Send weekly team performance summary to admins'], ['members_can_create_tasks', 'Allow team members to create tasks for themselves'],
          ['allow_signup', 'Show “Create account” on the sign-in page'], ['signup_requires_approval', 'New accounts need administrator approval before they can sign in'],
          ['voice_replies_default', 'Spoken AI replies on by default']].map(([n, l]) => `<div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="${n}" id="s_${n}"><label class="form-check-label" for="s_${n}">${l}</label></div></div>`).join('')}
      </div></div>
      <div class="card-footer bg-white text-end"><button class="btn btn-primary">Save settings</button></div></form>
    <div class="card"><div class="card-header"><span><i class="bi bi-envelope me-1"></i>Recent emails</span></div><div class="table-wrap"><table class="table table-sm align-middle mb-0">
      <thead><tr><th>When</th><th>Type</th><th>To</th><th>Status</th></tr></thead><tbody id="emailLog"></tbody></table></div></div>
  </div>
  <div class="col-lg-5">
    <div class="card mb-3"><div class="card-header"><span><i class="bi bi-cpu me-1"></i>Integrations</span></div><div class="card-body small" id="integrations"></div></div>
    <div class="card"><div class="card-header"><span><i class="bi bi-tags me-1"></i>Categories</span></div><div class="card-body">
      <div id="catList" class="mb-3"></div>
      <form class="d-flex gap-2" id="catForm"><input class="form-control form-control-color" type="color" name="color" value="#2563eb" title="Colour"><input class="form-control" name="name" placeholder="New category" required><button class="btn btn-primary">Add</button></form>
    </div></div>
  </div>
</div>`,
  }),

  // ------------------------------------------------------------------ profile
  profile: (u) => ({
    title: 'My Profile', active: 'profile', scripts: ['/assets/js/pages/profile.js'],
    body: `
<div class="row g-3">
  <div class="col-lg-7"><form class="card" id="profileForm"><div class="card-header"><span>Profile</span></div><div class="card-body">
    <div class="d-flex align-items-center gap-3 mb-4"><span class="avatar lg" style="background:${esc(u.avatar_color)}">${esc(u.name.split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase())}</span>
      <div><h5 class="mb-0">${esc(u.name)}</h5><small class="text-secondary">@${esc(u.username)} · ${ROLE_TITLES[u.role] || 'Team Member'}</small></div></div>
    <div class="row g-3">
      <div class="col-md-6"><label class="form-label">Full name</label><input class="form-control" name="name" value="${esc(u.name)}" required></div>
      <div class="col-md-6"><label class="form-label">Email</label><input class="form-control" type="email" name="email" value="${esc(u.email || '')}"></div>
      <div class="col-md-6"><label class="form-label">Phone</label><input class="form-control" name="phone" value="${esc(u.phone || '')}"></div>
      <div class="col-md-6"><label class="form-label">Designation</label><input class="form-control" name="designation" value="${esc(u.designation || '')}"></div>
      <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="email_notifications" id="pEmail" ${Number(u.email_notifications) ? 'checked' : ''}><label class="form-check-label" for="pEmail">Email me about new tasks, reminders and completions</label></div></div>
    </div></div>
    <div class="card-footer bg-white text-end"><button class="btn btn-primary">Save profile</button></div></form></div>
  <div class="col-lg-5"><form class="card" id="pwForm"><div class="card-header"><span>Change password</span></div><div class="card-body">
    <div class="mb-3"><label class="form-label">Current password</label><input class="form-control" type="password" name="current" required autocomplete="current-password"></div>
    <div class="mb-3"><label class="form-label">New password</label><input class="form-control" type="password" name="new" minlength="8" required autocomplete="new-password"></div>
    <div><label class="form-label">Confirm new password</label><input class="form-control" type="password" name="confirm" minlength="8" required autocomplete="new-password"></div>
  </div><div class="card-footer bg-white text-end"><button class="btn btn-primary">Update password</button></div></form></div>
</div>`,
  }),
};

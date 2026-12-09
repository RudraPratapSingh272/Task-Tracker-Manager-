import fs from 'node:fs';
import path from 'node:path';
import { ROOT, config } from '../config.js';
import { esc, initials, today } from '../util.js';
import { isAdmin, canSeeAll, canEditTasks, assignableIds, ROLE_TITLES } from '../services/tasks.js';

export const ASSET_VERSION = '1.8.3';

/** Uses public/assets/img/logo.png when present, otherwise the Task Tracker SVG mark. */
export function logoUrl() {
  return fs.existsSync(path.join(ROOT, 'public/assets/img/logo.png')) ? `/assets/img/logo.png?v=${ASSET_VERSION}` : `/assets/img/logo.svg?v=${ASSET_VERSION}`;
}

function navItems(u, canCreate) {
  const items = [
    ['/dashboard', 'grid-1x2', 'Dashboard', 'dashboard'],
    ['/tasks', 'list-check', 'All Tasks', 'tasks'],
    ['/my-tasks', 'person-check', 'My Tasks', 'my-tasks'],
  ];
  if (canCreate) items.push(['/task-create', 'plus-square', 'New Task', 'create']);
  items.push(['/board', 'kanban', 'Task Board', 'kanban'], ['/calendar', 'calendar3', 'Schedule', 'calendar']);
  if (canEditTasks(u)) items.push(['/team', 'people', 'Team Members', 'team']);
  items.push(['/reports', 'bar-chart-line', 'Reports & Analytics', 'reports'], ['/notifications', 'bell', 'Notifications', 'notifications'],
    ['/activity', 'clock-history', 'Activity Log', 'activity']);
  if (isAdmin(u)) items.push(['/settings', 'gear', 'Settings', 'settings']);
  return items;
}

export function head(title, extra = '') {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(config.app.name)}</title>
<link rel="icon" href="/assets/img/favicon.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap" rel="stylesheet">
<link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet">
<link href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css" rel="stylesheet">
<link href="/assets/css/app.css?v=${ASSET_VERSION}" rel="stylesheet">
${extra}
</head>`;
}

/**
 * Full app page: sidebar, top bar, page body, floating AI assistant.
 * ctx: { title, active, user, csrf, canCreate, voiceRepliesDefault, denied, body, scripts[] }
 */
export function renderPage(ctx) {
  const u = ctx.user;
  const brand = esc(config.app.name);
  const nav = navItems(u, ctx.canCreate).map(([href, icon, label, key]) =>
    `<a class="nav-link${key === ctx.active ? ' active' : ''}" href="${href}"><i class="bi bi-${icon}"></i><span>${label}</span></a>`).join('');
  const boot = JSON.stringify({
    csrf: ctx.csrf,
    user: { id: u.id, name: u.name, role: u.role },
    isAdmin: isAdmin(u),
    role: u.role,
    canEdit: canEditTasks(u),
    seeAll: canSeeAll(u),
    scopeIds: assignableIds(u),
    canCreate: ctx.canCreate,
    voiceRepliesDefault: ctx.voiceRepliesDefault,
    today: today(),
  }).replace(/</g, '\\u003c');
  const scripts = (ctx.scripts || []).map((s) => `<script src="${esc(s)}${s.includes('//') ? '' : `?v=${ASSET_VERSION}`}"></script>`).join('\n');

  return `${head(ctx.title, `<script>window.FG = ${boot};</script>`)}
<body>
<div class="app-shell">
  <aside class="sidebar" id="sidebar">
    <a class="brand" href="/dashboard"><img src="${logoUrl()}" alt="${brand}"><span>${brand}</span></a>
    <nav class="side-nav">${nav}</nav>
    <div class="sidebar-foot">
      <a class="nav-link${ctx.active === 'profile' ? ' active' : ''}" href="/profile"><i class="bi bi-person-circle"></i><span>My Profile</span></a>
      <a class="nav-link" href="/logout"><i class="bi bi-box-arrow-right"></i><span>Sign out</span></a>
    </div>
  </aside>
  <div class="sidebar-backdrop" id="sidebarBackdrop"></div>

  <div class="main">
    <header class="topbar">
      <button class="btn btn-icon d-lg-none" id="sidebarToggle" aria-label="Open menu"><i class="bi bi-list"></i></button>
      <h1 class="page-title">${esc(ctx.title)}</h1>
      <div class="global-search">
        <i class="bi bi-search"></i>
        <input type="search" id="globalSearch" placeholder="Search tasks, people…  ( / )" autocomplete="off" aria-label="Search">
        <div class="search-results card shadow" id="searchResults" hidden></div>
      </div>
      <div class="dropdown">
        <button class="btn btn-icon position-relative" data-bs-toggle="dropdown" id="bellBtn" aria-label="Notifications">
          <i class="bi bi-bell"></i><span class="bell-badge" id="bellBadge" hidden>0</span>
        </button>
        <div class="dropdown-menu dropdown-menu-end notif-menu p-0">
          <div class="d-flex justify-content-between align-items-center px-3 py-2 border-bottom">
            <strong>Notifications</strong><button class="btn btn-link btn-sm p-0" id="markAllRead">Mark all read</button>
          </div>
          <div id="notifList" class="notif-list"><div class="empty-mini">Loading…</div></div>
          <a class="d-block text-center py-2 border-top small" href="/notifications">View all</a>
        </div>
      </div>
      <div class="dropdown">
        <button class="btn user-chip" data-bs-toggle="dropdown">
          <span class="avatar" style="background:${esc(u.avatar_color)}">${esc(initials(u.name))}</span>
          <span class="d-none d-md-inline text-start lh-sm"><strong>${esc(u.name)}</strong><small>${ROLE_TITLES[u.role] || 'Team Member'}</small></span>
        </button>
        <ul class="dropdown-menu dropdown-menu-end">
          <li><a class="dropdown-item" href="/profile"><i class="bi bi-person me-2"></i>Profile</a></li>
          <li><a class="dropdown-item" href="/my-tasks"><i class="bi bi-person-check me-2"></i>My Tasks</a></li>
          <li><hr class="dropdown-divider"></li>
          <li><a class="dropdown-item" href="/logout"><i class="bi bi-box-arrow-right me-2"></i>Sign out</a></li>
        </ul>
      </div>
    </header>
    ${ctx.denied ? '<div class="alert alert-warning m-3 mb-0">That page is for administrators only.</div>' : ''}
    <main class="content">
${ctx.body}
    </main>
  </div>
</div>

<!-- ============ AI assistant ============ -->
<button class="ai-fab" id="aiFab" aria-label="Open AI assistant" title="Ask Snoopy – AI assistant">
  <i class="bi bi-stars"></i><span class="ai-fab-pulse"></span>
</button>
<section class="ai-panel" id="aiPanel" hidden aria-label="AI assistant">
  <header class="ai-head">
    <div class="ai-id"><span class="ai-orb"><i class="bi bi-stars"></i></span>
      <div><strong>Snoopy · AI Assistant</strong><small id="aiStatus">English · हिंदी · Hinglish</small></div></div>
    <div class="ai-actions">
      <button class="btn btn-icon btn-sm" id="aiSpeakToggle" title="Spoken replies"><i class="bi bi-volume-mute"></i></button>
      <button class="btn btn-icon btn-sm" id="aiNew" title="New conversation"><i class="bi bi-plus-lg"></i></button>
      <button class="btn btn-icon btn-sm" id="aiMin" title="Minimise"><i class="bi bi-dash-lg"></i></button>
      <button class="btn btn-icon btn-sm" id="aiClose" title="Close"><i class="bi bi-x-lg"></i></button>
    </div>
  </header>
  <div class="ai-body" id="aiMessages" aria-live="polite"></div>
  <div class="ai-suggest" id="aiSuggest"></div>
  <div class="ai-live" id="aiLive" hidden>
    <div class="ai-wave"><span></span><span></span><span></span><span></span><span></span></div>
    <div class="ai-live-text"><strong id="aiLiveLabel">Connecting…</strong><small id="aiLiveTranscript">Speak in English, Hindi or Hinglish</small></div>
    <button class="btn btn-sm btn-danger rounded-pill" id="aiLiveStop"><i class="bi bi-stop-fill"></i> Stop</button>
  </div>
  <form class="ai-input" id="aiForm" autocomplete="off">
    <button type="button" class="btn ai-mic" id="aiMic" title="Speak to Snoopy"><i class="bi bi-mic-fill"></i></button>
    <textarea id="aiText" rows="1" placeholder="Type a message or tap the mic" aria-label="Message"></textarea>
    <button type="submit" class="btn ai-send" id="aiSend" title="Send"><i class="bi bi-send-fill"></i></button>
  </form>
</section>

<div class="toast-container fg-toasts" id="toasts" aria-live="polite"></div>
<div class="modal fade" id="confirmModal" tabindex="-1"><div class="modal-dialog modal-dialog-centered modal-sm"><div class="modal-content">
  <div class="modal-body p-4"><h5 class="mb-2" id="confirmTitle">Are you sure?</h5><p class="text-secondary mb-0" id="confirmText"></p></div>
  <div class="modal-footer border-0 pt-0"><button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-danger" id="confirmOk">Confirm</button></div>
</div></div></div>

<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>
<script src="/assets/js/app.js?v=${ASSET_VERSION}"></script>
<script src="/assets/js/live-voice.js?v=${ASSET_VERSION}"></script>
<script src="/assets/js/chatbot.js?v=${ASSET_VERSION}"></script>
${scripts}
</body>
</html>`;
}

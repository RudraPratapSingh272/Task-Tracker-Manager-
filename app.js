/* Task Tracker – shared front-end utilities */
(function () {
  'use strict';

  const FG = window.FG || {};
  window.FG = FG;

  // ---------------------------------------------------------------- API
  FG.api = async function (route, { method = 'GET', body = null, params = null, form = null } = {}) {
    let url = '/api?r=' + encodeURIComponent(route);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') url += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(v);
      }
    }
    const opts = { method, headers: { 'X-CSRF-Token': FG.csrf || '', 'Accept': 'application/json' }, credentials: 'same-origin' };
    if (form) { opts.body = form; opts.method = 'POST'; }
    else if (body !== null) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); opts.method = method === 'GET' ? 'POST' : method; }
    let res;
    try { res = await fetch(url, opts); }
    catch (e) { const err = new Error('Network error – check your connection.'); err.network = true; throw err; }
    let data = null;
    try { data = await res.json(); } catch (_) { /* non-JSON */ }
    if (res.status === 401) { location.href = 'login'; throw new Error('Signed out'); }
    if (!res.ok || !data || data.ok === false) {
      const err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  };

  // ---------------------------------------------------------------- helpers
  FG.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  FG.statusLabel = { pending: 'Pending', in_progress: 'In Progress', under_review: 'Under Review', completed: 'Completed' };
  FG.statusIcon = { pending: 'circle', in_progress: 'arrow-repeat', under_review: 'eye', completed: 'check-circle-fill' };
  FG.statusBadge = (s) => `<span class="badge-soft st-${s}"><i class="bi bi-${FG.statusIcon[s] || 'circle'}"></i>${FG.statusLabel[s] || s}</span>`;
  FG.priorityBadge = (p) => `<span class="badge-soft pr-${p}">${p === 'urgent' ? '<i class="bi bi-lightning-fill"></i>' : ''}${p.charAt(0).toUpperCase() + p.slice(1)}</span>`;
  FG.initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
  FG.avatar = (name, color, cls = 'sm') => name ? `<span class="avatar ${cls}" style="background:${FG.esc(color || '#64748b')}" title="${FG.esc(name)}">${FG.esc(FG.initials(name))}</span>` : `<span class="avatar ${cls}" style="background:#cbd5e1" title="Unassigned"><i class="bi bi-person"></i></span>`;
  FG.parseDate = (d) => { if (!d) return null; const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, dd); };
  FG.fmtDate = (d, opts) => { const x = FG.parseDate(d); return x ? x.toLocaleDateString('en-IN', opts || { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; };
  FG.fmtDateTime = (s) => { if (!s) return '—'; const d = new Date(String(s).replace(' ', 'T')); return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); };
  FG.relTime = (s) => {
    if (!s) return '';
    const d = new Date(String(s).replace(' ', 'T')); const diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
    return FG.fmtDate(s);
  };
  FG.dueText = (t) => {
    if (!t.deadline) return '<span class="text-muted">No deadline</span>';
    const today = FG.parseDate(FG.today); const d = FG.parseDate(t.deadline);
    const days = Math.round((d - today) / 86400000);
    const label = FG.fmtDate(t.deadline, { day: 'numeric', month: 'short' });
    if (t.status === 'completed') return `<span class="text-muted">${label}</span>`;
    if (days < 0) return `<span class="overdue-text"><i class="bi bi-exclamation-circle"></i> ${label} · ${-days}d overdue</span>`;
    if (days === 0) return `<span class="text-warning fw-semibold">Today</span>`;
    if (days === 1) return `<span class="fw-semibold">Tomorrow</span>`;
    return `<span>${label}</span>`;
  };
  FG.qs = (sel, root = document) => root.querySelector(sel);
  FG.qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  FG.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // Minimal, safe markdown (bold, italics, code, lists, links to task)
  FG.md = (text) => {
    const lines = FG.esc(text).split(/\n/);
    let html = ''; let list = null;
    const inline = (s) => s
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/(^|[\s(])#(\d{1,7})\b/g, '$1<a href="task?id=$2">#$2</a>');
    for (const raw of lines) {
      const line = raw.trimEnd();
      const ul = line.match(/^\s*[-*•]\s+(.*)/); const ol = line.match(/^\s*\d+[.)]\s+(.*)/);
      if (ul || ol) {
        const type = ul ? 'ul' : 'ol';
        if (list !== type) { if (list) html += `</${list}>`; html += `<${type}>`; list = type; }
        html += `<li>${inline((ul || ol)[1])}</li>`;
        continue;
      }
      if (list) { html += `</${list}>`; list = null; }
      if (line.trim() === '') continue;
      const h = line.match(/^#{1,4}\s+(.*)/);
      html += h ? `<p><strong>${inline(h[1])}</strong></p>` : `<p>${inline(line)}</p>`;
    }
    if (list) html += `</${list}>`;
    return html;
  };

  // ---------------------------------------------------------------- toasts & confirm
  FG.toast = function (message, type = 'success', { undo = null, timeout = 5000 } = {}) {
    const icons = { success: 'check-circle-fill text-success', error: 'x-circle-fill text-danger', info: 'info-circle-fill text-primary', warning: 'exclamation-triangle-fill text-warning' };
    const el = document.createElement('div');
    el.className = 'toast align-items-center bg-white';
    el.setAttribute('role', 'status');
    el.innerHTML = `<div class="toast-body"><i class="bi bi-${icons[type] || icons.info} t-ico"></i><div class="flex-grow-1">${FG.esc(message)}</div>
      ${undo ? '<button class="btn btn-sm btn-link p-0 fw-semibold t-undo">Undo</button>' : ''}
      <button type="button" class="btn-close ms-2" data-bs-dismiss="toast" aria-label="Close"></button></div>`;
    FG.qs('#toasts').appendChild(el);
    const t = new bootstrap.Toast(el, { delay: undo ? Math.max(timeout, 8000) : timeout });
    if (undo) {
      el.querySelector('.t-undo').addEventListener('click', async () => {
        try { await FG.api('tasks.undo', { body: { undo_id: undo } }); FG.toast('Change undone', 'info'); FG.changed(); }
        catch (e) { FG.toast(e.message, 'error'); }
        t.hide();
      });
    }
    el.addEventListener('hidden.bs.toast', () => el.remove());
    t.show();
  };

  FG.confirm = function (text, { title = 'Are you sure?', ok = 'Confirm', danger = true } = {}) {
    return new Promise((resolve) => {
      const m = FG.qs('#confirmModal');
      FG.qs('#confirmTitle', m).textContent = title;
      FG.qs('#confirmText', m).textContent = text;
      const btn = FG.qs('#confirmOk', m);
      btn.textContent = ok; btn.className = 'btn ' + (danger ? 'btn-danger' : 'btn-primary');
      const modal = bootstrap.Modal.getOrCreateInstance(m);
      let result = false;
      const onOk = () => { result = true; modal.hide(); };
      btn.addEventListener('click', onOk, { once: true });
      m.addEventListener('hidden.bs.modal', () => { btn.removeEventListener('click', onOk); resolve(result); }, { once: true });
      modal.show();
    });
  };

  // ---------------------------------------------------------------- live updates
  // Any page can listen: document.addEventListener('fg:changed', reload)
  FG.changed = () => { document.dispatchEvent(new CustomEvent('fg:changed')); FG.loadNotifications(); };
  // Refresh when the tab regains focus (another user/cron may have changed data)
  let lastHidden = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) lastHidden = Date.now();
    else if (Date.now() - lastHidden > 30000) FG.changed();
  });

  // ---------------------------------------------------------------- shell UI
  document.addEventListener('DOMContentLoaded', () => {
    const sb = FG.qs('#sidebar'); const bd = FG.qs('#sidebarBackdrop');
    FG.qs('#sidebarToggle')?.addEventListener('click', () => { sb.classList.add('open'); bd.classList.add('show'); });
    bd?.addEventListener('click', () => { sb.classList.remove('open'); bd.classList.remove('show'); });

    initSearch();
    FG.loadNotifications();
    setInterval(FG.loadNotifications, 60000);
    FG.qs('#markAllRead')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      await FG.api('notifications.read', { body: { all: 1 } }); FG.loadNotifications();
    });
  });

  const notifIcon = { task_assigned: 'clipboard-plus', task_reassigned: 'arrow-left-right', task_completed: 'check2-circle', comment: 'chat-left-text', deadline_reminder: 'alarm', overdue: 'exclamation-octagon', status_changed: 'arrow-repeat', task_updated: 'pencil', summary: 'journal-text', signup: 'person-plus', role: 'award' };
  FG.notifIcon = notifIcon;
  FG.loadNotifications = async function () {
    const list = FG.qs('#notifList'); if (!list) return;
    try {
      const d = await FG.api('notifications.list', { params: { limit: 12 } });
      const badge = FG.qs('#bellBadge');
      badge.hidden = d.unread === 0; badge.textContent = d.unread > 99 ? '99+' : d.unread;
      list.innerHTML = d.items.length ? d.items.map((n) => `
        <div class="notif-item ${n.is_read == 0 ? 'unread' : ''}" data-id="${n.id}" data-task="${n.task_id || ''}" data-type="${n.type}">
          <span class="ni-icon"><i class="bi bi-${notifIcon[n.type] || 'bell'}"></i></span>
          <div class="min-w-0"><div class="fw-semibold small">${FG.esc(n.title)}</div><small>${FG.esc(n.body || '')}</small><small>${FG.relTime(n.created_at)}</small></div>
        </div>`).join('') : '<div class="empty-mini"><i class="bi bi-bell-slash d-block fs-4 mb-1"></i>You\'re all caught up</div>';
      FG.qsa('.notif-item', list).forEach((el) => el.addEventListener('click', async () => {
        await FG.api('notifications.read', { body: { id: el.dataset.id } }).catch(() => {});
        if (el.dataset.task) location.href = 'task?id=' + el.dataset.task; else if (el.dataset.type === 'signup' && FG.isAdmin) location.href = '/team'; else FG.loadNotifications();
      }));
    } catch (_) { /* silent */ }
  };

  function initSearch() {
    const input = FG.qs('#globalSearch'); const box = FG.qs('#searchResults');
    if (!input) return;
    let active = -1;
    const run = FG.debounce(async () => {
      const q = input.value.trim();
      if (q.length < 2) { box.hidden = true; return; }
      try {
        const d = await FG.api('search', { params: { q } });
        let html = '';
        if (d.tasks.length) html += '<div class="sr-head">Tasks</div>' + d.tasks.map((t) => `<a href="task?id=${t.id}"><div class="d-flex justify-content-between gap-2"><span class="fw-semibold text-truncate">#${t.id} ${FG.esc(t.title)}</span>${FG.statusBadge(t.status)}</div><small class="text-muted">${FG.esc(t.assigned_to || 'Unassigned')} · due ${FG.fmtDate(t.deadline)}</small></a>`).join('');
        if (d.members.length) html += '<div class="sr-head">People</div>' + d.members.map((m) => `<a href="tasks?assigned_to=${m.id}" class="d-flex align-items-center gap-2">${FG.avatar(m.name, m.avatar_color)}<span>${FG.esc(m.name)}<small class="text-muted d-block">${FG.esc(m.designation || '')}</small></span></a>`).join('');
        html += `<a href="tasks?q=${encodeURIComponent(q)}" class="text-primary small fw-semibold"><i class="bi bi-search me-1"></i>See all results for “${FG.esc(q)}”</a>`;
        box.innerHTML = html; box.hidden = false; active = -1;
      } catch (_) { box.hidden = true; }
    }, 220);
    input.addEventListener('input', run);
    input.addEventListener('keydown', (e) => {
      const links = FG.qsa('a', box);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length;
        links.forEach((l, i) => l.classList.toggle('active', i === active));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        location.href = active >= 0 && links[active] ? links[active].href : 'tasks?q=' + encodeURIComponent(input.value.trim());
      } else if (e.key === 'Escape') { box.hidden = true; input.blur(); }
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('.global-search')) box.hidden = true; });
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !e.target.closest('input, textarea, select, [contenteditable]')) { e.preventDefault(); input.focus(); }
    });
  }

  // ---------------------------------------------------------------- shared renderers
  FG.miniTask = (t) => `<a class="mini-task" href="task?id=${t.id}">
      ${FG.avatar(t.assignee_name, t.assignee_color)}
      <div class="mt-main"><div class="mt-title">${FG.esc(t.title)}</div>
        <div class="task-sub">${FG.esc(t.assignee_name || 'Unassigned')} · ${FG.dueText(t)}</div></div>
      ${FG.priorityBadge(t.priority)}</a>`;
  FG.emptyMini = (icon, msg) => `<div class="empty-mini"><i class="bi bi-${icon} d-block fs-3 mb-1 text-body-tertiary"></i>${FG.esc(msg)}</div>`;

  const actIcon = {
    created: ['plus-lg', 'tone-blue'], status_changed: ['arrow-repeat', 'tone-violet'], assigned: ['person-plus', 'tone-cyan'],
    reassigned: ['arrow-left-right', 'tone-cyan'], commented: ['chat-left-text', 'tone-navy'], deleted: ['trash', 'tone-red'],
    restored: ['arrow-counterclockwise', 'tone-green'], updated: ['pencil', 'tone-amber'], attachment_added: ['paperclip', 'tone-navy'],
  };
  FG.activityItem = (a, withTask = true) => {
    const [ic, tone] = a.action === 'status_changed' && a.new_value === 'completed' ? ['check2-circle', 'tone-green'] : (actIcon[a.action] || ['dot', 'tone-navy']);
    const via = a.via === 'ai_voice' ? '<span class="via-tag"><i class="bi bi-mic-fill"></i> AI voice</span>' : a.via === 'ai_text' ? '<span class="via-tag"><i class="bi bi-stars"></i> AI chat</span>' : a.via === 'cron' ? '<span class="via-tag">auto</span>' : '';
    const task = withTask && a.task_id && a.task_title ? `<a href="task?id=${a.task_id}" class="d-block small text-truncate">#${a.task_id} ${FG.esc(a.task_title)}</a>` : '';
    return `<div class="activity-item"><span class="ai-ico ${tone}"><i class="bi bi-${ic}"></i></span>
      <div class="min-w-0 flex-grow-1"><div class="small">${FG.esc(a.message)}${via}</div>${task}<div class="when">${FG.relTime(a.created_at)}</div></div></div>`;
  };

  // ---------------------------------------------------------------- shared lookups
  let lookups = null;
  FG.lookups = async () => (lookups ||= FG.api('lookups'));

  /** Populate <select> elements with members/categories. */
  FG.fillSelect = (sel, items, { value = 'id', label = 'name', placeholder = null, selected = null } = {}) => {
    if (!sel) return;
    sel.innerHTML = (placeholder !== null ? `<option value="">${FG.esc(placeholder)}</option>` : '') +
      items.map((i) => `<option value="${FG.esc(i[value])}" ${String(selected) === String(i[value]) ? 'selected' : ''}>${FG.esc(i[label])}</option>`).join('');
  };
})();

(function () {
  'use strict';
  let filter = 'all';

  async function load() {
    try {
      const d = await FG.api('notifications.list', { params: { limit: 200 } });
      const items = filter === 'unread' ? d.items.filter((n) => Number(n.is_read) === 0) : d.items;
      FG.qs('#notifPage').innerHTML = items.length ? items.map((n) => `
        <div class="notif-item ${Number(n.is_read) === 0 ? 'unread' : ''}" data-id="${n.id}" data-task="${n.task_id || ''}" data-type="${n.type}" role="button" tabindex="0">
          <span class="ni-icon"><i class="bi bi-${FG.notifIcon[n.type] || 'bell'}"></i></span>
          <div class="flex-grow-1 min-w-0"><div class="fw-semibold">${FG.esc(n.title)}</div><small>${FG.esc(n.body || '')}</small></div>
          <small class="text-nowrap">${FG.relTime(n.created_at)}</small>
        </div>`).join('')
        : `<div class="empty-state"><i class="bi bi-bell-slash"></i><strong>${filter === 'unread' ? 'No unread notifications' : 'No notifications yet'}</strong></div>`;
    } catch (e) { FG.toast(e.message, 'error'); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    load();
    FG.qsa('[data-filter]').forEach((b) => b.addEventListener('click', () => {
      filter = b.dataset.filter;
      FG.qsa('[data-filter]').forEach((x) => { x.className = 'btn ' + (x === b ? 'btn-primary' : 'btn-light'); });
      load();
    }));
    FG.qs('#readAll').addEventListener('click', async () => { await FG.api('notifications.read', { body: { all: 1 } }); FG.loadNotifications(); load(); });
    const open = async (el) => {
      await FG.api('notifications.read', { body: { id: el.dataset.id } }).catch(() => {});
      if (el.dataset.task) location.href = 'task?id=' + el.dataset.task; else if (el.dataset.type === 'signup' && FG.isAdmin) location.href = '/team'; else { FG.loadNotifications(); load(); }
    };
    FG.qs('#notifPage').addEventListener('click', (e) => { const el = e.target.closest('.notif-item'); if (el) open(el); });
    FG.qs('#notifPage').addEventListener('keydown', (e) => { const el = e.target.closest('.notif-item'); if (el && e.key === 'Enter') open(el); });
  });
  document.addEventListener('fg:changed', load);
})();

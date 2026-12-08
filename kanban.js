(function () {
  'use strict';
  const mine = !!(window.FG_LIST && FG_LIST.mine);
  const STATUSES = ['pending', 'in_progress', 'under_review', 'completed'];
  let current = {};
  let dragId = null;

  const canMove = (t) => FG.seeAll || (FG.scopeIds || [FG.user.id]).includes(Number(t.assigned_to));

  function card(t) {
    const movable = canMove(t);
    return `<article class="k-card" draggable="${movable}" data-id="${t.id}" data-status="${t.status}" tabindex="0">
      <div class="d-flex justify-content-between align-items-start gap-2">
        ${FG.priorityBadge(t.priority)}
        ${movable ? `<div class="dropdown"><button class="btn btn-icon btn-sm" style="width:26px;height:26px" data-bs-toggle="dropdown" aria-label="Move task"><i class="bi bi-three-dots"></i></button>
          <ul class="dropdown-menu dropdown-menu-end">${STATUSES.filter((s) => s !== t.status).map((s) => `<li><button class="dropdown-item small" data-move="${s}"><i class="bi bi-${FG.statusIcon[s]} me-2"></i>Move to ${FG.statusLabel[s]}</button></li>`).join('')}</ul></div>` : ''}
      </div>
      <div class="k-title">${FG.esc(t.title)}</div>
      ${t.category_name ? `<span class="cat-pill"><span class="dot" style="background:${FG.esc(t.category_color)}"></span>${FG.esc(t.category_name)}</span>` : ''}
      <div class="k-meta"><span>${FG.dueText(t)}</span>${FG.avatar(t.assignee_name, t.assignee_color)}</div>
    </article>`;
  }

  async function load(f = current) {
    current = f;
    try {
      const d = await FG.api('tasks.list', { params: Object.assign({}, f, { mine: mine ? 1 : '', sort: 'board', limit: 1000 }) });
      for (const s of STATUSES) {
        const items = d.tasks.filter((t) => t.status === s);
        FG.qs(`[data-count="${s}"]`).textContent = items.length;
        FG.qs(`[data-list="${s}"]`).innerHTML = items.length ? items.map(card).join('') : '<div class="empty-mini small">Drop tasks here</div>';
      }
    } catch (e) { FG.toast(e.message, 'error'); }
  }

  async function move(id, status, sortOrder) {
    try {
      const r = await FG.api('tasks.move', { body: { id, status, sort_order: sortOrder } });
      FG.toast(status === 'completed' ? 'Task completed 🎉' : 'Moved to ' + FG.statusLabel[status], 'success', { undo: r.undo_id });
      FG.changed();
    } catch (e) { FG.toast(e.message, 'error'); load(); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    FG.initFilters(load);
    const board = FG.qs('#board');

    board.addEventListener('dragstart', (e) => {
      const c = e.target.closest('.k-card'); if (!c) return;
      dragId = c.dataset.id; c.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId);
    });
    board.addEventListener('dragend', (e) => { e.target.closest('.k-card')?.classList.remove('dragging'); FG.qsa('.kanban-list').forEach((l) => l.classList.remove('drag-over')); });
    FG.qsa('.kanban-list').forEach((list) => {
      list.addEventListener('dragover', (e) => {
        if (!dragId) return;
        e.preventDefault(); list.classList.add('drag-over');
        const after = [...list.querySelectorAll('.k-card:not(.dragging)')].find((c) => e.clientY < c.getBoundingClientRect().top + c.offsetHeight / 2);
        const dragged = board.querySelector(`.k-card[data-id="${dragId}"]`);
        if (dragged) { list.querySelector('.empty-mini')?.remove(); after ? list.insertBefore(dragged, after) : list.appendChild(dragged); }
      });
      list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) list.classList.remove('drag-over'); });
      list.addEventListener('drop', (e) => {
        e.preventDefault(); list.classList.remove('drag-over');
        const c = board.querySelector(`.k-card[data-id="${dragId}"]`);
        const status = list.dataset.list;
        const order = [...list.querySelectorAll('.k-card')].indexOf(c);
        if (c && (c.dataset.status !== status || FG.canEdit)) move(dragId, status, order);
        dragId = null;
      });
    });

    board.addEventListener('click', (e) => {
      const mv = e.target.closest('[data-move]');
      if (mv) { move(mv.closest('.k-card').dataset.id, mv.dataset.move); return; }
      if (e.target.closest('.dropdown')) return;
      const c = e.target.closest('.k-card'); if (c) location.href = 'task?id=' + c.dataset.id;
    });
    board.addEventListener('keydown', (e) => { const c = e.target.closest('.k-card'); if (c && e.key === 'Enter' && e.target === c) location.href = 'task?id=' + c.dataset.id; });
  });
  document.addEventListener('fg:changed', () => load());
})();

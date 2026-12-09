(function () {
  'use strict';
  const mine = !!(window.FG_LIST && FG_LIST.mine);
  let current = {};

  function row(t) {
    const done = t.status === 'completed';
    const canTick = FG.seeAll || (FG.scopeIds || [FG.user.id]).includes(Number(t.assigned_to));
    return `<tr data-id="${t.id}">
      <td>${canTick ? `<input class="form-check-input tick" type="checkbox" ${done ? 'checked' : ''} title="${done ? 'Reopen' : 'Mark completed'}">` : ''}</td>
      <td style="min-width:240px"><div class="task-title ${done ? 'text-decoration-line-through text-secondary' : ''}">${FG.esc(t.title)}</div>
        <div class="task-sub">#${t.id}${t.source !== 'manual' ? ` · <i class="bi bi-${t.source === 'ai_voice' ? 'mic' : 'stars'}"></i> AI` : ''} · by ${FG.esc(t.creator_name || '—')}</div></td>
      <td><div class="d-flex align-items-center gap-2">${FG.avatar(t.assignee_name, t.assignee_color)}<span class="small text-nowrap">${FG.esc(t.assignee_name || 'Unassigned')}</span></div></td>
      <td class="small text-nowrap">${FG.dueText(t)}</td>
      <td>${FG.priorityBadge(t.priority)}</td>
      <td>${FG.statusBadge(t.status)}</td>
      <td>${t.category_name ? `<span class="cat-pill"><span class="dot" style="background:${FG.esc(t.category_color)}"></span>${FG.esc(t.category_name)}</span>` : '<span class="text-secondary">—</span>'}</td>
      ${FG.canEdit ? `<td><div class="dropdown"><button class="btn btn-icon btn-sm" data-bs-toggle="dropdown" aria-label="Actions"><i class="bi bi-three-dots-vertical"></i></button>
        <ul class="dropdown-menu dropdown-menu-end"><li><a class="dropdown-item" href="task-create?id=${t.id}"><i class="bi bi-pencil me-2"></i>Edit</a></li>
        <li><button class="dropdown-item text-danger del"><i class="bi bi-trash me-2"></i>Delete</button></li></ul></div></td>` : ''}
    </tr>`;
  }

  async function load(f = current) {
    current = f;
    const params = Object.assign({}, f, { sort: FG.qs('#sortSel').value, mine: mine ? 1 : '' });
    FG.qs('#exportBtn').href = '/api?r=tasks.export&' + new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, v]) => v))).toString();
    try {
      const d = await FG.api('tasks.list', { params });
      FG.qs('#resultCount').textContent = `${d.total} task${d.total === 1 ? '' : 's'}`;
      FG.qs('#taskRows').innerHTML = d.tasks.length ? d.tasks.map(row).join('')
        : `<tr><td colspan="8"><div class="empty-state"><i class="bi bi-clipboard-x"></i><strong>No tasks found</strong><p class="small mb-2">Try changing the filters${FG.canCreate ? ' or create a new task' : ''}.</p>
           ${FG.canCreate ? '<button class="btn btn-sm btn-primary" onclick="FGChat.open()"><i class="bi bi-stars me-1"></i>Ask Snoopy to create one</button>' : ''}</div></td></tr>`;
    } catch (e) { FG.toast(e.message, 'error'); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const sortParam = new URLSearchParams(location.search).get('sort');
    if (sortParam) FG.qs('#sortSel').value = sortParam;
    FG.qs('#sortSel').addEventListener('change', () => load());
    FG.initFilters(load);

    FG.qs('#taskRows').addEventListener('click', async (e) => {
      const tr = e.target.closest('tr[data-id]'); if (!tr) return;
      const id = tr.dataset.id;
      if (e.target.classList.contains('tick')) {
        e.stopPropagation();
        const status = e.target.checked ? 'completed' : 'in_progress';
        try {
          const r = await FG.api('tasks.update', { body: { id, status } });
          FG.toast(status === 'completed' ? 'Task completed 🎉' : 'Task reopened', 'success', { undo: r.undo_id });
          FG.changed();
        } catch (err) { e.target.checked = !e.target.checked; FG.toast(err.message, 'error'); }
        return;
      }
      if (e.target.closest('.del')) {
        if (!(await FG.confirm('This task will be deleted. You can undo for one hour.', { title: 'Delete task #' + id + '?', ok: 'Delete' }))) return;
        try { const r = await FG.api('tasks.delete', { body: { id } }); FG.toast('Task deleted', 'success', { undo: r.undo_id }); FG.changed(); }
        catch (err) { FG.toast(err.message, 'error'); }
        return;
      }
      if (e.target.closest('.dropdown, a, button, input')) return;
      location.href = 'task?id=' + id;
    });
  });
  document.addEventListener('fg:changed', () => load());
})();

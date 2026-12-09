(function () {
  'use strict';
  const root = document.getElementById('taskView');
  const id = Number(root.dataset.id);

  const fmtSize = (b) => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  const fileIcon = (m) => m.startsWith('image/') ? 'file-earmark-image' : m === 'application/pdf' ? 'file-earmark-pdf' : /sheet|excel|csv/.test(m) ? 'file-earmark-spreadsheet' : /word|document/.test(m) ? 'file-earmark-word' : /presentation|powerpoint/.test(m) ? 'file-earmark-slides' : 'file-earmark';

  async function load() {
    let d;
    try { d = await FG.api('tasks.get', { params: { id } }); }
    catch (e) {
      root.innerHTML = `<div class="card"><div class="empty-state"><i class="bi bi-${e.status === 403 ? 'shield-lock' : 'search'}"></i><strong>${FG.esc(e.message)}</strong><p><a href="tasks">Back to tasks</a></p></div></div>`;
      return;
    }
    const t = d.task;
    document.title = `#${t.id} ${t.title}`;
    const steps = ['pending', 'in_progress', 'under_review', 'completed'];

    root.innerHTML = `
    <div class="d-flex flex-wrap justify-content-between align-items-start gap-3 mb-3">
      <div class="min-w-0">
        <a href="javascript:history.back()" class="small text-secondary"><i class="bi bi-arrow-left"></i> Back</a>
        <h2 class="fw-bold mt-1 mb-2" style="letter-spacing:-.02em">${FG.esc(t.title)}</h2>
        <div class="d-flex flex-wrap gap-2 align-items-center">${FG.statusBadge(t.status)} ${FG.priorityBadge(t.priority)}
          ${Number(t.is_overdue) ? '<span class="badge-soft badge-overdue"><i class="bi bi-exclamation-circle"></i>Overdue</span>' : ''}
          ${t.category_name ? `<span class="cat-pill"><span class="dot" style="background:${FG.esc(t.category_color)}"></span>${FG.esc(t.category_name)}</span>` : ''}
          ${t.source !== 'manual' ? `<span class="via-tag"><i class="bi bi-${t.source === 'ai_voice' ? 'mic-fill' : 'stars'}"></i> Created by AI ${t.source === 'ai_voice' ? 'voice' : 'chat'}</span>` : ''}
          <span class="text-secondary small">#${t.id}</span></div>
      </div>
      ${d.can_manage ? `<div class="d-flex gap-2"><a class="btn btn-light" href="task-create?id=${t.id}"><i class="bi bi-pencil me-1"></i>Edit</a>
        <button class="btn btn-light text-danger" id="delBtn"><i class="bi bi-trash"></i></button></div>` : ''}
    </div>

    <div class="row g-3">
      <div class="col-lg-8">
        ${d.can_progress ? `<div class="card mb-3"><div class="card-body d-flex flex-wrap align-items-center gap-3">
          <strong class="small text-secondary">Update status</strong>
          <div class="status-steps">${steps.map((s) => `<button class="btn btn-sm ${t.status === s ? (s === 'completed' ? 'btn-success' : 'btn-primary') : 'btn-light'}" data-status="${s}">
            <i class="bi bi-${FG.statusIcon[s]} me-1"></i>${FG.statusLabel[s]}</button>`).join('')}</div></div></div>` : ''}

        <div class="card mb-3"><div class="card-header">Description</div><div class="card-body">
          ${t.description ? `<div style="white-space:pre-wrap">${FG.esc(t.description)}</div>` : '<span class="text-secondary">No description.</span>'}
          ${t.original_instruction ? `<div class="mt-3 p-2 rounded small" style="background:#f8fafc;border:1px dashed #cbd5e1"><i class="bi bi-quote text-primary"></i> <span class="text-secondary">Original instruction:</span> ${FG.esc(t.original_instruction)}</div>` : ''}
        </div></div>

        <div class="card mb-3"><div class="card-header"><span><i class="bi bi-paperclip me-1"></i>Attachments (${d.attachments.length})</span></div><div class="card-body">
          ${d.attachments.map((a) => `<div class="d-flex align-items-center gap-2 py-2 border-bottom">
              <i class="bi bi-${fileIcon(a.mime_type)} fs-4 text-primary"></i>
              <div class="flex-grow-1 min-w-0"><a href="/api?r=attachments.download&id=${a.id}" target="_blank" rel="noopener" class="fw-semibold text-truncate d-block">${FG.esc(a.original_name)}</a>
              <small class="text-secondary">${fmtSize(a.size_bytes)} · ${FG.esc(a.user_name || '')} · ${FG.relTime(a.created_at)}</small></div>
              <button class="btn btn-icon btn-sm att-del" data-id="${a.id}" aria-label="Remove"><i class="bi bi-x-lg"></i></button></div>`).join('')}
          <label class="drop-zone d-block mt-2" id="dropZone"><input type="file" id="fileInput" hidden multiple>
            <i class="bi bi-cloud-arrow-up fs-4 d-block"></i><span class="small">Drop files here or click to upload (max 10 MB)</span></label>
        </div></div>

        <div class="card mb-3"><div class="card-header"><span><i class="bi bi-chat-left-text me-1"></i>Comments (${d.comments.length})</span></div><div class="card-body">
          <div id="comments">${d.comments.length ? d.comments.map((c) => `<div class="comment">${FG.avatar(c.user_name, c.avatar_color)}
              <div class="flex-grow-1 min-w-0"><div class="small mb-1"><strong>${FG.esc(c.user_name || 'Former member')}</strong> <span class="text-secondary">${FG.relTime(c.created_at)}</span></div>
              <div class="c-body">${FG.esc(c.body)}</div></div></div>`).join('') : '<p class="text-secondary small">No comments yet.</p>'}</div>
          <form id="commentForm" class="d-flex gap-2 mt-3"><textarea class="form-control" name="body" rows="2" placeholder="Add a comment or progress update…" required></textarea>
            <button class="btn btn-primary align-self-end"><i class="bi bi-send"></i></button></form>
        </div></div>
      </div>

      <div class="col-lg-4">
        <div class="card mb-3"><div class="card-header">Details</div><div class="card-body">
          <dl class="detail-grid mb-0">
            <dt>Assigned to</dt><dd class="d-flex align-items-center gap-2">${FG.avatar(t.assignee_name, t.assignee_color)}${FG.esc(t.assignee_name || 'Unassigned')}</dd>
            <dt>Email</dt><dd class="text-break">${FG.esc(t.assignee_email || t.assignee_profile_email || '—')}</dd>
            <dt>Created by</dt><dd>${FG.esc(t.creator_name || '—')}</dd>
            <dt>Created</dt><dd>${FG.fmtDateTime(t.created_at)}</dd>
            <dt>Start date</dt><dd>${FG.fmtDate(t.start_date)}</dd>
            <dt>Deadline</dt><dd>${FG.dueText(t)}</dd>
            ${t.completed_at ? `<dt>Completed</dt><dd>${FG.fmtDateTime(t.completed_at)}</dd>` : ''}
            <dt>Last update</dt><dd>${FG.relTime(t.updated_at)}</dd>
          </dl></div></div>

        <div class="card mb-3"><div class="card-header"><span><i class="bi bi-clock-history me-1"></i>History</span></div><div class="card-body">
          <div class="timeline">${d.activity.map((a) => `<div class="tl">${FG.esc(a.message)}
            ${a.via === 'ai_voice' ? '<span class="via-tag">AI voice</span>' : a.via === 'ai_text' ? '<span class="via-tag">AI chat</span>' : a.via === 'cron' ? '<span class="via-tag">auto</span>' : ''}
            <div class="text-secondary" style="font-size:.74rem">${FG.fmtDateTime(a.created_at)}</div></div>`).join('') || '<span class="text-secondary small">No history.</span>'}</div>
        </div></div>

        ${d.emails.length ? `<div class="card"><div class="card-header"><span><i class="bi bi-envelope me-1"></i>Email log</span></div>
          <div class="card-body small">${d.emails.map((m) => `<div class="d-flex justify-content-between gap-2 py-1 border-bottom">
            <span class="text-truncate">${FG.esc(m.type.replace(/_/g, ' '))} → ${FG.esc(m.recipient)}</span>
            <span class="badge-soft ${m.status === 'sent' ? 'st-completed' : m.status === 'failed' ? 'pr-urgent' : 'st-pending'}" title="${FG.esc(m.error || '')}">${m.status}</span></div>`).join('')}</div></div>` : ''}
      </div>
    </div>`;

    bind(t);
  }

  function bind(t) {
    FG.qsa('[data-status]', root).forEach((b) => b.addEventListener('click', async () => {
      if (b.dataset.status === t.status) return;
      try {
        const r = await FG.api('tasks.update', { body: { id, status: b.dataset.status } });
        FG.toast(b.dataset.status === 'completed' ? 'Task completed 🎉' + (r.email ? ' · ' + r.email : '') : 'Status: ' + FG.statusLabel[b.dataset.status], 'success', { undo: r.undo_id });
        FG.changed();
      } catch (e) { FG.toast(e.message, 'error'); }
    }));

    FG.qs('#delBtn', root)?.addEventListener('click', async () => {
      if (!(await FG.confirm('This task will be deleted. You can undo for one hour.', { title: 'Delete this task?', ok: 'Delete' }))) return;
      try { const r = await FG.api('tasks.delete', { body: { id } }); FG.toast('Task deleted', 'success', { undo: r.undo_id }); setTimeout(() => (location.href = 'tasks'), 1500); }
      catch (e) { FG.toast(e.message, 'error'); }
    });

    FG.qs('#commentForm', root).addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = e.target.body.value.trim(); if (!body) return;
      try { await FG.api('comments.add', { body: { task_id: id, body } }); FG.toast('Comment added'); load(); }
      catch (err) { FG.toast(err.message, 'error'); }
    });

    const zone = FG.qs('#dropZone', root), input = FG.qs('#fileInput', root);
    const upload = async (files) => {
      for (const f of files) {
        const fd = new FormData(); fd.append('task_id', id); fd.append('file', f);
        try { await FG.api('attachments.upload', { form: fd }); FG.toast('Uploaded ' + f.name); }
        catch (e) { FG.toast(f.name + ': ' + e.message, 'error'); }
      }
      load();
    };
    input.addEventListener('change', () => upload(input.files));
    ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('drag'); }));
    zone.addEventListener('drop', (e) => upload(e.dataTransfer.files));
    FG.qsa('.att-del', root).forEach((b) => b.addEventListener('click', async () => {
      if (!(await FG.confirm('Remove this attachment?', { ok: 'Remove' }))) return;
      try { await FG.api('attachments.delete', { body: { id: b.dataset.id } }); load(); } catch (e) { FG.toast(e.message, 'error'); }
    }));
  }

  document.addEventListener('DOMContentLoaded', load);
  document.addEventListener('fg:changed', load);
})();

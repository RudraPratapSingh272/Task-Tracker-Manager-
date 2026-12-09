(function () {
  'use strict';
  const editId = window.FG_EDIT_ID || 0;
  let original = null;

  document.addEventListener('DOMContentLoaded', async () => {
    const form = FG.qs('#taskForm');
    const lk = await FG.lookups();
    FG.fillSelect(form.assigned_to, lk.members, { placeholder: FG.canEdit ? '— Unassigned —' : null, selected: FG.canEdit ? '' : FG.user.id });
    FG.fillSelect(form.category_id, lk.categories, { placeholder: '— None —' });
    form.assigned_to.addEventListener('change', () => {
      const m = lk.members.find((x) => String(x.id) === form.assigned_to.value);
      form.assignee_email.placeholder = m && m.email ? m.email + ' (from profile)' : 'No email on profile – add one here (optional)';
    });

    if (editId) {
      try {
        const d = await FG.api('tasks.get', { params: { id: editId } });
        original = d.task;
        for (const k of ['title', 'description', 'priority', 'status', 'start_date', 'deadline', 'assignee_email']) form[k].value = original[k] ?? '';
        form.assigned_to.value = original.assigned_to ?? '';
        form.category_id.value = original.category_id ?? '';
        form.assigned_to.dispatchEvent(new Event('change'));
      } catch (e) { FG.toast(e.message, 'error'); }
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!form.title.value.trim()) { form.title.classList.add('is-invalid'); form.title.focus(); return; }
      form.title.classList.remove('is-invalid');
      const data = {
        title: form.title.value.trim(), description: form.description.value.trim(), priority: form.priority.value, status: form.status.value,
        start_date: form.start_date.value, deadline: form.deadline.value, category_id: form.category_id.value, assignee_email: form.assignee_email.value.trim(),
      };
      if (FG.canEdit) data.assigned_to = form.assigned_to.value;
      const btn = FG.qs('#saveBtn'); btn.disabled = true;
      try {
        if (editId) {
          // Send only changed fields so history records real changes.
          const changes = { id: editId };
          for (const [k, v] of Object.entries(data)) {
            const was = k === 'assigned_to' ? (original.assigned_to ?? '') : (original[k] ?? '');
            if (String(was) !== String(v)) changes[k] = v;
          }
          const r = await FG.api('tasks.update', { body: changes });
          FG.toast('Task saved' + (r.email ? ' · ' + r.email : ''), 'success');
          setTimeout(() => (location.href = 'task?id=' + editId), 600);
        } else {
          const r = await FG.api('tasks.create', { body: data });
          FG.toast('Task created · ' + r.email, 'success');
          setTimeout(() => (location.href = 'task?id=' + r.task.id), 700);
        }
      } catch (err) { FG.toast(err.message, 'error'); btn.disabled = false; }
    });
  });
})();

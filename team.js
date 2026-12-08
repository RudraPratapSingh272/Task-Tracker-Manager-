(function () {
  'use strict';
  let all = [];
  let teams = [];
  let stats = {};
  let canManage = false;

  const ROLE_BADGE = {
    admin: ['Administrator', 'st-in_progress'],
    coordinator: ['Coordinator', 'st-under_review'],
    lead: ['Team Lead', 'pr-high'],
    member: ['Team Member', 'st-pending'],
  };
  const teamById = (id) => teams.find((t) => t.id === Number(id));
  const person = (id) => all.find((m) => m.id === Number(id));

  // ---------------------------------------------------------------- teams strip
  function teamCard(t) {
    const leads = t.lead_ids.map(person).filter(Boolean);
    return `<div class="col-sm-6 col-xl-3"><div class="card h-100 team-card ${String(t.id) === FG.qs('#teamFilter').value ? 'active' : ''}" data-team-card="${t.id}" role="button" tabindex="0">
      <div class="card-body">
        <div class="d-flex align-items-center gap-2 mb-2">
          <span class="dot" style="background:${FG.esc(t.color)};width:12px;height:12px"></span>
          <strong class="flex-grow-1 text-truncate">${FG.esc(t.name)}</strong>
          ${canManage ? `<div class="dropdown" data-stop><button class="btn btn-icon btn-sm" data-bs-toggle="dropdown" aria-label="Team actions"><i class="bi bi-three-dots-vertical"></i></button>
            <ul class="dropdown-menu dropdown-menu-end">
              <li><button class="dropdown-item" data-team-edit="${t.id}"><i class="bi bi-pencil me-2"></i>Rename</button></li>
              <li><button class="dropdown-item text-danger" data-team-delete="${t.id}"><i class="bi bi-trash me-2"></i>Delete team</button></li>
            </ul></div>` : ''}
        </div>
        <div class="small text-secondary mb-1">${t.member_count} member${t.member_count === 1 ? '' : 's'}</div>
        <div class="small">${leads.length ? `<i class="bi bi-star-fill text-warning me-1"></i>Lead: ${leads.map((l) => FG.esc(l.name)).join(', ')}` : '<span class="text-secondary">No team lead yet</span>'}</div>
      </div></div></div>`;
  }

  // ---------------------------------------------------------------- people
  function menuFor(m) {
    if (!canManage) return `<a class="btn btn-icon btn-sm" href="tasks?assigned_to=${m.id}" title="View tasks"><i class="bi bi-list-check"></i></a>`;
    const self = m.id === FG.user.id;
    const inTeam = new Set(m.teams.map((x) => x.id));
    const leads = new Set(m.teams.filter((x) => x.lead).map((x) => x.id));
    const titles = self ? '' : `
      <li><h6 class="dropdown-header">Title</h6></li>
      ${m.role !== 'admin' ? `<li><button class="dropdown-item" data-role="admin" data-user="${m.id}"><i class="bi bi-shield-lock me-2"></i>Make Administrator</button></li>` : ''}
      ${m.role !== 'coordinator' ? `<li><button class="dropdown-item" data-role="coordinator" data-user="${m.id}"><i class="bi bi-diagram-3 me-2"></i>Make Coordinator <small class="text-secondary">(edits all tasks)</small></button></li>` : ''}
      ${teams.filter((t) => !leads.has(t.id)).map((t) => `<li><button class="dropdown-item" data-role="lead" data-team="${t.id}" data-user="${m.id}"><i class="bi bi-star me-2"></i>Make Team Lead of ${FG.esc(t.name)}</button></li>`).join('')}
      ${[...leads].map((id) => `<li><button class="dropdown-item" data-unlead="${id}" data-user="${m.id}"><i class="bi bi-star-half me-2"></i>Stop leading ${FG.esc(teamById(id)?.name || '')}</button></li>`).join('')}
      ${m.role !== 'member' ? `<li><button class="dropdown-item" data-role="member" data-user="${m.id}"><i class="bi bi-person me-2"></i>Make Team Member</button></li>` : ''}
      ${!teams.length ? '<li><span class="dropdown-item-text small text-secondary">Create a team to appoint team leads</span></li>' : ''}`;
    const teamItems = teams.length ? `
      <li><hr class="dropdown-divider"></li><li><h6 class="dropdown-header">Teams</h6></li>
      ${teams.filter((t) => !inTeam.has(t.id)).map((t) => `<li><button class="dropdown-item" data-join="${t.id}" data-user="${m.id}"><i class="bi bi-plus-circle me-2"></i>Add to ${FG.esc(t.name)}</button></li>`).join('')}
      ${teams.filter((t) => inTeam.has(t.id)).map((t) => `<li><button class="dropdown-item" data-leave="${t.id}" data-user="${m.id}"><i class="bi bi-dash-circle me-2"></i>Remove from ${FG.esc(t.name)}</button></li>`).join('')}` : '';
    return `<div class="dropdown"><button class="btn btn-icon btn-sm" data-bs-toggle="dropdown" data-bs-boundary="viewport" aria-label="Actions for ${FG.esc(m.name)}"><i class="bi bi-three-dots-vertical"></i></button>
      <ul class="dropdown-menu dropdown-menu-end member-menu">
        <li><button class="dropdown-item" data-edit="${m.id}"><i class="bi bi-pencil me-2"></i>Edit profile</button></li>
        <li><a class="dropdown-item" href="tasks?assigned_to=${m.id}"><i class="bi bi-list-check me-2"></i>View tasks</a></li>
        ${titles}${teamItems}
        ${self ? '' : `<li><hr class="dropdown-divider"></li><li><button class="dropdown-item text-danger" data-remove="${m.id}"><i class="bi bi-person-x me-2"></i>Remove from organisation</button></li>`}
      </ul></div>`;
  }

  function memberCard(m) {
    const s = stats[m.id] || { total: 0, open: 0, completed: 0, overdue: 0, completion_rate: 0 };
    const [title, cls] = ROLE_BADGE[m.role] || ROLE_BADGE.member;
    const chips = m.teams.map((x) => { const t = teamById(x.id); return t ? `<span class="team-chip" style="--c:${FG.esc(t.color)}">${x.lead ? '<i class="bi bi-star-fill"></i>' : ''}${FG.esc(t.name)}</span>` : ''; }).join('');
    return `<div class="col-md-6 col-xl-4"><div class="card h-100 ${m.is_active ? '' : 'opacity-50'}"><div class="card-body">
      <div class="d-flex align-items-start gap-3 mb-2">${FG.avatar(m.name, m.avatar_color, 'lg')}
        <div class="min-w-0 flex-grow-1">
          <h6 class="mb-1 text-truncate">${FG.esc(m.name)}${m.is_active ? '' : ' <span class="badge-soft st-pending ms-1">Inactive</span>'}</h6>
          <span class="badge-soft ${cls}">${title}</span>
          <small class="text-secondary d-block text-truncate mt-1">${FG.esc(m.designation || '—')} · @${FG.esc(m.username)}</small>
          <small class="d-block text-truncate ${m.email ? '' : 'text-warning'}"><i class="bi bi-envelope me-1"></i>${FG.esc(m.email || 'No email – in-app notifications only')}</small>
        </div>
        ${menuFor(m)}
      </div>
      <div class="mb-3" style="min-height:24px">${chips || '<small class="text-secondary">Not in a team</small>'}</div>
      <div class="row text-center g-0 mb-3">
        <div class="col"><div class="fw-bold">${s.total}</div><small class="text-secondary">Assigned</small></div>
        <div class="col"><div class="fw-bold text-primary">${s.open}</div><small class="text-secondary">Pending</small></div>
        <div class="col"><div class="fw-bold text-success">${s.completed}</div><small class="text-secondary">Completed</small></div>
        <div class="col"><div class="fw-bold ${s.overdue ? 'text-danger' : ''}">${s.overdue}</div><small class="text-secondary">Overdue</small></div>
      </div>
      <div class="d-flex justify-content-between small mb-1"><span class="text-secondary">Performance</span><strong>${s.completion_rate}%${s.on_time_rate !== null && s.on_time_rate !== undefined ? ` · ${s.on_time_rate}% on time` : ''}</strong></div>
      <div class="progress" style="height:6px"><div class="progress-bar" style="width:${s.completion_rate}%"></div></div>
    </div></div></div>`;
  }

  function render() {
    const tf = FG.qs('#teamFilter').value;
    const rf = FG.qs('#roleFilter').value;
    const q = FG.qs('#peopleSearch').value.trim().toLowerCase();
    FG.qs('#teamCards').innerHTML = teams.length ? teams.map(teamCard).join('')
      : `<div class="col-12"><div class="card"><div class="empty-mini">${canManage ? 'No teams yet. Click <strong>New team</strong> to create one (for example "Robotics", "Content" or "Hardware").' : 'No teams yet.'}</div></div></div>`;
    FG.qs('#teamHint').textContent = teams.length ? 'Click a team to show only its members' : '';
    const people = all.filter((m) => Number(m.signup_pending) !== 1)
      .filter((m) => !tf || (tf === 'none' ? !m.teams.length : m.teams.some((x) => x.id === Number(tf))))
      .filter((m) => !rf || m.role === rf)
      .filter((m) => !q || `${m.name} ${m.username} ${m.email || ''} ${m.designation || ''}`.toLowerCase().includes(q));
    FG.qs('#teamGrid').innerHTML = people.length ? people.map(memberCard).join('')
      : '<div class="col-12"><div class="card empty-state"><i class="bi bi-people"></i><strong>No people match</strong></div></div>';
  }

  async function load() {
    try {
      const d = await FG.api('team.list');
      all = d.all; teams = d.teams; canManage = d.can_manage;
      stats = Object.fromEntries(d.members.map((m) => [m.id, m]));
      const tf = FG.qs('#teamFilter');
      const keep = tf.value;
      tf.innerHTML = '<option value="">All teams</option>' + teams.map((t) => `<option value="${t.id}">${FG.esc(t.name)}</option>`).join('') + (canManage ? '<option value="none">Not in a team</option>' : '');
      tf.value = [...tf.options].some((o) => o.value === keep) ? keep : '';
      const requests = all.filter((m) => Number(m.signup_pending) === 1);
      FG.qs('#pendingBox').innerHTML = canManage && requests.length ? `<div class="card mb-3 border-warning-subtle">
        <div class="card-header"><span><i class="bi bi-person-plus text-warning me-2"></i>Account requests waiting for approval</span><span class="badge-soft pr-high">${requests.length}</span></div>
        ${requests.map((m) => `<div class="d-flex flex-wrap align-items-center gap-3 px-3 py-3 border-bottom">
          ${FG.avatar(m.name, m.avatar_color)}
          <div class="flex-grow-1 min-w-0"><strong>${FG.esc(m.name)}</strong> <span class="text-secondary small">@${FG.esc(m.username)}</span>
            <div class="small text-secondary text-truncate">${FG.esc(m.email || '')}${m.designation ? ' · ' + FG.esc(m.designation) : ''} · requested ${FG.relTime(m.created_at)}</div></div>
          <div class="d-flex gap-2"><button class="btn btn-sm btn-success" data-approve="${m.id}"><i class="bi bi-check-lg me-1"></i>Approve</button>
            <button class="btn btn-sm btn-light text-danger" data-reject="${m.id}"><i class="bi bi-x-lg me-1"></i>Reject</button></div>
        </div>`).join('')}</div>` : '';
      render();
    } catch (e) { FG.toast(e.message, 'error'); }
  }

  // ---------------------------------------------------------------- forms
  function openForm(m = null) {
    const f = FG.qs('#memberForm');
    f.reset();
    setPwVisible(false);
    FG.qs('#memberTitle').textContent = m ? 'Edit ' + m.name : 'Add member';
    FG.qs('#pwLabel').textContent = m ? 'New password (leave blank to keep)' : 'Password *';
    FG.qs('#roleField').hidden = !!m;   // titles of existing people are changed from the ⋮ menu
    f.id.value = m ? m.id : '';
    for (const k of ['name', 'username', 'email', 'phone', 'designation']) f[k].value = m ? (m[k] || '') : '';
    f.role.value = 'member';
    f.email_notifications.checked = m ? !!Number(m.email_notifications) : true;
    f.is_active.checked = m ? !!Number(m.is_active) : true;
    f.is_active.disabled = !!(m && m.id === FG.user.id);
    bootstrap.Modal.getOrCreateInstance(FG.qs('#memberModal')).show();
    setTimeout(() => f.name.focus(), 300);
  }
  function setPwVisible(show) {
    FG.qs('#mPassword').type = show ? 'text' : 'password';
    const b = FG.qs('#mPwToggle');
    b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    b.firstElementChild.className = 'bi bi-' + (show ? 'eye-slash' : 'eye');
  }
  function openTeamForm(t = null) {
    const f = FG.qs('#teamForm');
    f.reset();
    FG.qs('#teamTitle').textContent = t ? 'Rename team' : 'New team';
    f.id.value = t ? t.id : '';
    f.name.value = t ? t.name : '';
    f.color.value = t ? t.color : '#2563eb';
    bootstrap.Modal.getOrCreateInstance(FG.qs('#teamModal')).show();
    setTimeout(() => f.name.focus(), 300);
  }

  async function act(route, body, okType = 'success') {
    try { const r = await FG.api(route, { body }); FG.toast(r.message || 'Saved', okType); await load(); FG.loadNotifications(); }
    catch (err) { FG.toast(err.message, 'error'); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    load();
    FG.qs('#addMember')?.addEventListener('click', () => openForm());
    FG.qs('#addTeam')?.addEventListener('click', () => openTeamForm());
    for (const id of ['#teamFilter', '#roleFilter']) FG.qs(id).addEventListener('change', render);
    FG.qs('#peopleSearch').addEventListener('input', FG.debounce(render, 200));

    FG.qs('#teamCards').addEventListener('click', async (e) => {
      const ed = e.target.closest('[data-team-edit]');
      if (ed) { openTeamForm(teamById(ed.dataset.teamEdit)); return; }
      const del = e.target.closest('[data-team-delete]');
      if (del) {
        const t = teamById(del.dataset.teamDelete);
        if (await FG.confirm(`"${t.name}" will be deleted. Its members stay in the organisation; its team leads become Team Members unless they lead another team.`, { title: 'Delete team?', ok: 'Delete' })) act('teams.delete', { id: t.id }, 'info');
        return;
      }
      if (e.target.closest('[data-stop]')) return;
      const card = e.target.closest('[data-team-card]');
      if (card) { const tf = FG.qs('#teamFilter'); tf.value = tf.value === card.dataset.teamCard ? '' : card.dataset.teamCard; render(); }
    });

    FG.qs('#pendingBox').addEventListener('click', async (e) => {
      const ap = e.target.closest('[data-approve]');
      const rj = e.target.closest('[data-reject]');
      if (!ap && !rj) return;
      const m = person((ap || rj).dataset.approve || (ap || rj).dataset.reject);
      if (rj && !(await FG.confirm(`The account request from ${m.name} will be rejected and removed.`, { title: 'Reject request?', ok: 'Reject' }))) return;
      act(ap ? 'team.approve' : 'team.reject', { id: m.id }, ap ? 'success' : 'info');
    });

    FG.qs('#teamGrid').addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-edit], button[data-remove], button[data-role], button[data-unlead], button[data-join], button[data-leave]');
      if (!b) return;
      const m = person(b.dataset.user || b.dataset.edit || b.dataset.remove);
      if (b.dataset.edit) { openForm(m); return; }
      if (b.dataset.remove) {
        if (await FG.confirm(`${m.name} will be removed. If they have tasks, the account is deactivated and their open tasks become unassigned.`, { title: 'Remove member?', ok: 'Remove' })) act('team.delete', { id: m.id }, 'info');
        return;
      }
      if (b.dataset.role) {
        const role = b.dataset.role;
        if (role === 'admin' && !(await FG.confirm(`${m.name} will get full control: people, teams, titles and settings.`, { title: 'Make Administrator?', ok: 'Make Administrator', danger: false }))) return;
        act('users.set_role', { user_id: m.id, role, team_id: b.dataset.team });
        return;
      }
      if (b.dataset.unlead) { act('teams.set_lead', { team_id: b.dataset.unlead, user_id: m.id, lead: 0 }, 'info'); return; }
      if (b.dataset.join) { act('teams.add_member', { team_id: b.dataset.join, user_id: m.id }); return; }
      if (b.dataset.leave) act('teams.remove_member', { team_id: b.dataset.leave, user_id: m.id }, 'info');
    });

    FG.qs('#teamForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      if (!f.name.value.trim()) { f.name.classList.add('is-invalid'); return; }
      try {
        const r = await FG.api('teams.save', { body: { id: f.id.value || undefined, name: f.name.value, color: f.color.value } });
        bootstrap.Modal.getInstance(FG.qs('#teamModal')).hide();
        FG.toast(r.message); load();
      } catch (err) { FG.toast(err.message, 'error'); }
    });

    FG.qs('#mPwToggle').addEventListener('click', () => setPwVisible(FG.qs('#mPassword').type === 'password'));

    FG.qs('#memberForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      if (!f.name.value.trim()) { f.name.classList.add('is-invalid'); return; }
      f.name.classList.remove('is-invalid');
      const body = {
        id: f.id.value || undefined, name: f.name.value, username: f.username.value, email: f.email.value, phone: f.phone.value,
        designation: f.designation.value, role: f.role.value, password: f.password.value,
        email_notifications: f.email_notifications.checked ? 1 : 0, is_active: f.is_active.checked ? 1 : 0,
      };
      try {
        await FG.api('team.save', { body });
        bootstrap.Modal.getInstance(FG.qs('#memberModal')).hide();
        FG.toast(f.id.value ? 'Member updated' : 'Member added – they can now be assigned tasks');
        load();
      } catch (err) { FG.toast(err.message, 'error'); }
    });
  });
  document.addEventListener('fg:changed', load);
})();

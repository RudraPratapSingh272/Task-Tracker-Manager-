(function () {
  'use strict';
  let trend = null, cat = null;
  const PALETTE = ['#1d4ed8', '#0891b2', '#7c3aed', '#059669', '#d97706', '#db2777', '#4f46e5', '#475569', '#0f766e'];

  function params() {
    const f = FG.qs('#repFilters');
    const p = { period: f.period.value === 'custom' ? '' : f.period.value };
    if (f.period.value === 'custom') { p.from = f.from.value; p.to = f.to.value; }
    if (f.member) p.member = f.member.value;
    return p;
  }

  async function load() {
    let d;
    try { d = await FG.api('reports', { params: params() }); } catch (e) { FG.toast(e.message, 'error'); return; }
    const r = d.report;
    FG.qs('#repPeriod').textContent = `${r.period.label} · ${FG.fmtDate(r.period.from)} – ${FG.fmtDate(r.period.to)}`;
    const stat = (v, l, icon, tone) => `<div class="col-6 col-lg"><div class="card stat-card"><span class="stat-icon tone-${tone}"><i class="bi bi-${icon}"></i></span><div><div class="stat-value">${v}</div><div class="stat-label">${l}</div></div></div></div>`;
    const rate = r.tasks_completed ? Math.round((r.completed_on_time * 100) / r.tasks_completed) : 0;
    FG.qs('#repStats').innerHTML = stat(r.tasks_created, 'Created', 'plus-square', 'blue') + stat(r.tasks_completed, 'Completed', 'check2-circle', 'green')
      + stat(r.completed_on_time, 'On time', 'alarm', 'cyan') + stat(r.completed_late, 'Late', 'hourglass-bottom', 'amber')
      + stat(r.currently_overdue, 'Overdue now', 'exclamation-octagon', 'red') + stat(rate + '%', 'On-time rate', 'speedometer2', 'violet');

    FG.qs('#repTeam').innerHTML = r.team.length ? r.team.map((m) => `<tr>
      <td><div class="d-flex align-items-center gap-2">${FG.avatar(m.name, m.avatar_color)}<strong class="small">${FG.esc(m.name)}</strong></div></td>
      <td class="fw-semibold">${m.completed_in_period}</td><td>${m.open}</td><td>${m.in_progress}</td><td>${m.under_review}</td>
      <td class="${m.overdue ? 'text-danger fw-semibold' : ''}">${m.overdue}</td>
      <td><div class="d-flex align-items-center gap-2"><div class="progress flex-grow-1" style="height:6px"><div class="progress-bar" style="width:${m.completion_rate}%"></div></div><small>${m.completion_rate}%</small></div></td>
      <td>${m.on_time_rate === null ? '—' : m.on_time_rate + '%'}</td></tr>`).join('') : '<tr><td colspan="8">' + FG.emptyMini('people', 'No data') + '</td></tr>';

    FG.qs('#repDone').innerHTML = r.completed_tasks.length ? r.completed_tasks.slice(0, 30).map((t) => `<a class="mini-task" href="task?id=${t.id}">
      <i class="bi bi-check2-circle text-success fs-5"></i><div class="mt-main"><div class="mt-title">${FG.esc(t.title)}</div>
      <div class="task-sub">${FG.esc(t.assignee_name || 'Unassigned')} · ${FG.fmtDateTime(t.completed_at)}${Number(t.late) ? ' · <span class="text-danger">late</span>' : ''}</div></div></a>`).join('')
      : FG.emptyMini('inbox', 'Nothing completed in this period');
    FG.qs('#repOverdue').innerHTML = r.overdue_tasks.length ? r.overdue_tasks.slice(0, 30).map((t) => `<a class="mini-task" href="task?id=${t.id}">
      <i class="bi bi-exclamation-octagon text-danger fs-5"></i><div class="mt-main"><div class="mt-title">${FG.esc(t.title)}</div>
      <div class="task-sub">${FG.esc(t.assignee_name || 'Unassigned')} · ${t.days_overdue} day${t.days_overdue == 1 ? '' : 's'} overdue</div></div>${FG.priorityBadge(t.priority)}</a>`).join('')
      : FG.emptyMini('emoji-smile', 'No overdue tasks');

    const tcfg = { type: 'line', data: { labels: d.trend.map((x) => x.label), datasets: [
      { label: 'Completed', data: d.trend.map((x) => x.completed), borderColor: '#1d4ed8', backgroundColor: 'rgba(29,78,216,.08)', fill: true, tension: .35, pointRadius: 2 },
      { label: 'Created', data: d.trend.map((x) => x.created), borderColor: '#94a3b8', borderDash: [4, 4], tension: .35, pointRadius: 0 },
    ] }, options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8 } } },
      scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#f1f5f9' } }, x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } } } } };
    if (trend) { trend.data = tcfg.data; trend.update(); } else trend = new Chart(FG.qs('#trendChart'), tcfg);

    const cats = r.completed_by_category;
    const ccfg = { type: 'doughnut', data: { labels: cats.length ? cats.map((c) => c.category) : ['No data'], datasets: [{ data: cats.length ? cats.map((c) => c.n) : [1], backgroundColor: cats.length ? cats.map((_, i) => PALETTE[i % PALETTE.length]) : ['#e2e8f0'], borderWidth: 0 }] },
      options: { maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { enabled: cats.length > 0 } } } };
    if (cat) { cat.data = ccfg.data; cat.update(); } else cat = new Chart(FG.qs('#catChart'), ccfg);

    const exp = new URLSearchParams({ r: 'tasks.export', completed_from: r.period.from, completed_to: r.period.to });
    if (params().member) exp.set('assigned_to', params().member);
    FG.qs('#repExport').href = '/api?' + exp.toString();
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const f = FG.qs('#repFilters');
    if (f.member) {
      const lk = await FG.lookups().catch(() => ({ members: [] }));
      f.member.innerHTML = '<option value="">Whole team</option>' + lk.members.map((m) => `<option value="${m.id}">${FG.esc(m.name)}</option>`).join('');
    }
    f.addEventListener('change', (e) => {
      if (e.target.name === 'period') { const c = f.period.value === 'custom'; f.from.hidden = f.to.hidden = !c; if (c) return; }
      load();
    });
    FG.qs('#askReport').addEventListener('click', () => {
      const label = f.period.options[f.period.selectedIndex].text.toLowerCase();
      const who = f.member && f.member.value ? ' for ' + f.member.options[f.member.selectedIndex].text : '';
      FGChat.open(); FGChat.send(`Give me a task report for ${label}${who} with key insights.`);
    });
    load();
  });
  document.addEventListener('fg:changed', load);
})();

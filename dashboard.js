(function () {
  'use strict';
  let weekly = null, donut = null;

  async function load() {
    let d;
    try { d = await FG.api('dashboard'); } catch (e) { FG.toast(e.message, 'error'); return; }
    const s = d.stats;
    FG.qsa('[data-stat]').forEach((el) => { el.textContent = s[el.dataset.stat] ?? 0; });

    FG.qs('#todayCount').textContent = d.today.length;
    FG.qs('#todayList').innerHTML = d.today.length ? d.today.map(FG.miniTask).join('') : FG.emptyMini('sun', 'Nothing due today 🎉');
    FG.qs('#upcomingList').innerHTML = d.upcoming.length ? d.upcoming.map(FG.miniTask).join('') : FG.emptyMini('calendar-check', 'No deadlines in the next 7 days');
    FG.qs('#overdueList').innerHTML = d.overdue.length ? d.overdue.map(FG.miniTask).join('') : FG.emptyMini('emoji-smile', 'No overdue tasks');
    FG.qs('#recentList').innerHTML = d.recent_assigned.length ? d.recent_assigned.map(FG.miniTask).join('') : FG.emptyMini('inbox', 'No tasks yet – ask Snoopy to create one!');
    FG.qs('#activityList').innerHTML = d.activity.length ? d.activity.map((a) => FG.activityItem(a)).join('') : FG.emptyMini('clock-history', 'No activity yet');

    const team = FG.qs('#teamList');
    if (team) {
      const members = d.team.filter((m) => m.total > 0 || m.role !== 'admin').sort((a, b) => b.open - a.open).slice(0, 6);
      team.innerHTML = members.length ? members.map((m) => `
        <div class="px-3 py-2 border-bottom">
          <div class="d-flex align-items-center gap-2 mb-1">${FG.avatar(m.name, m.avatar_color)}
            <strong class="small flex-grow-1 text-truncate">${FG.esc(m.name)}</strong>
            <small class="text-secondary">${m.completed}/${m.total} · ${m.open} open${m.overdue ? ` · <span class="text-danger">${m.overdue} overdue</span>` : ''}</small></div>
          <div class="progress" style="height:6px"><div class="progress-bar" style="width:${m.completion_rate}%"></div></div>
        </div>`).join('') : FG.emptyMini('people', 'Add team members to see performance');
    }

    const totalWeek = d.weekly.reduce((a, x) => a + x.completed, 0);
    FG.qs('#weekSummary').textContent = `${totalWeek} completed · ${d.weekly.reduce((a, x) => a + x.created, 0)} created (7 days)`;
    const labels = d.weekly.map((x) => x.label);
    const cfg = {
      type: 'bar',
      data: { labels, datasets: [
        { label: 'Completed', data: d.weekly.map((x) => x.completed), backgroundColor: '#1d4ed8', borderRadius: 6, maxBarThickness: 28 },
        { label: 'Created', data: d.weekly.map((x) => x.created), backgroundColor: '#bfdbfe', borderRadius: 6, maxBarThickness: 28 },
      ] },
      options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8 } } },
        scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#f1f5f9' } }, x: { grid: { display: false } } } },
    };
    if (weekly) { weekly.data = cfg.data; weekly.update(); } else weekly = new Chart(FG.qs('#weeklyChart'), cfg);

    FG.qs('#rate').textContent = Math.round(s.completion_rate) + '%';
    const parts = [['Pending', s.pending, '#94a3b8'], ['In Progress', s.in_progress, '#1d4ed8'], ['Under Review', s.under_review, '#7c3aed'], ['Completed', s.completed, '#059669']];
    FG.qs('#donutLegend').innerHTML = parts.map(([l, v, c]) => `<div class="d-flex justify-content-between mb-1"><span><span class="dot me-2" style="background:${c}"></span>${l}</span><strong>${v}</strong></div>`).join('');
    const dcfg = { type: 'doughnut', data: { labels: parts.map((p) => p[0]), datasets: [{ data: parts.map((p) => p[1]), backgroundColor: parts.map((p) => p[2]), borderWidth: 0 }] },
      options: { cutout: '74%', plugins: { legend: { display: false } }, maintainAspectRatio: false } };
    if (donut) { donut.data = dcfg.data; donut.update(); } else donut = new Chart(FG.qs('#donut'), dcfg);
  }

  document.addEventListener('DOMContentLoaded', load);
  document.addEventListener('fg:changed', load);
  setInterval(() => { if (!document.hidden) load(); }, 60000);
})();

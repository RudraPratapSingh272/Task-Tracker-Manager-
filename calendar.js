(function () {
  'use strict';
  const mine = !!(window.FG_LIST && FG_LIST.mine);
  const MAX_PER_DAY = 3;
  let cursor = FG.parseDate(FG.today); cursor.setDate(1);
  let current = {};
  let byDay = {};

  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  function ev(t) {
    const cls = [t.status === 'completed' ? 'completed' : '', Number(t.is_overdue) ? 'overdue' : '', t.priority === 'urgent' ? 'urgent' : ''].join(' ');
    const color = t.category_color && t.status !== 'completed' && !Number(t.is_overdue) ? ` style="border-left-color:${FG.esc(t.category_color)}"` : '';
    return `<a class="cal-ev ${cls}" href="task?id=${t.id}" title="${FG.esc(t.title)} – ${FG.esc(t.assignee_name || 'Unassigned')}"${color}>${FG.esc(t.title)}</a>`;
  }

  async function load(f = current) {
    current = f;
    const first = new Date(cursor); const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7)); // Monday start
    const end = new Date(start); end.setDate(start.getDate() + 41);
    FG.qs('#calTitle').textContent = cursor.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    let tasks = [];
    try {
      const params = Object.assign({}, f, { mine: mine ? 1 : '', due_from: iso(start), due_to: iso(end), limit: 1000 });
      // Respect a user-chosen deadline range inside the visible month
      if (f.due_from && f.due_from > params.due_from) params.due_from = f.due_from;
      if (f.due_to && f.due_to < params.due_to) params.due_to = f.due_to;
      tasks = (await FG.api('tasks.list', { params })).tasks;
    } catch (e) { FG.toast(e.message, 'error'); }
    byDay = {};
    tasks.forEach((t) => { (byDay[t.deadline] ||= []).push(t); });

    let html = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="cal-dow">${d}</div>`).join('');
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const key = iso(d); const list = byDay[key] || [];
      const cls = [d.getMonth() !== cursor.getMonth() ? 'other' : '', key === FG.today ? 'today' : ''].join(' ');
      html += `<div class="cal-day ${cls}" data-day="${key}"><div class="cal-num">${d.getDate()}</div>
        ${list.slice(0, MAX_PER_DAY).map(ev).join('')}
        ${list.length > MAX_PER_DAY ? `<span class="cal-more" data-more="${key}">+${list.length - MAX_PER_DAY} more</span>` : ''}</div>`;
    }
    FG.qs('#calGrid').innerHTML = html;
  }

  function showDay(key) {
    const list = byDay[key] || [];
    FG.qs('#dayTitle').textContent = FG.fmtDate(key, { weekday: 'long', day: 'numeric', month: 'long' });
    FG.qs('#dayBody').innerHTML = list.length ? list.map(FG.miniTask).join('') : FG.emptyMini('calendar', 'No tasks due');
    bootstrap.Modal.getOrCreateInstance(FG.qs('#dayModal')).show();
  }

  document.addEventListener('DOMContentLoaded', () => {
    FG.initFilters(load);
    FG.qs('#calPrev').addEventListener('click', () => { cursor.setMonth(cursor.getMonth() - 1); load(); });
    FG.qs('#calNext').addEventListener('click', () => { cursor.setMonth(cursor.getMonth() + 1); load(); });
    FG.qs('#calToday').addEventListener('click', () => { cursor = FG.parseDate(FG.today); cursor.setDate(1); load(); });
    FG.qs('#calGrid').addEventListener('click', (e) => {
      const more = e.target.closest('[data-more]'); if (more) { showDay(more.dataset.more); return; }
      if (e.target.closest('a')) return;
      const day = e.target.closest('.cal-day'); if (day && (byDay[day.dataset.day] || []).length) showDay(day.dataset.day);
    });
  });
  document.addEventListener('fg:changed', () => load());
})();

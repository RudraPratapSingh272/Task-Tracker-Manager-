(function () {
  'use strict';
  const PAGE = 50;
  let lastId = 0;

  async function load(append = false) {
    const params = { limit: PAGE, via: FG.qs('#viaFilter').value };
    if (append && lastId) params.before = lastId;
    try {
      const d = await FG.api('activity.list', { params });
      const html = d.items.map((a) => FG.activityItem(a)).join('');
      const list = FG.qs('#actList');
      if (append) list.insertAdjacentHTML('beforeend', html);
      else list.innerHTML = html || '<div class="empty-state"><i class="bi bi-clock-history"></i><strong>No activity yet</strong></div>';
      if (d.items.length) lastId = d.items[d.items.length - 1].id;
      FG.qs('#actMore').hidden = d.items.length < PAGE;
    } catch (e) { FG.toast(e.message, 'error'); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    load();
    FG.qs('#viaFilter').addEventListener('change', () => { lastId = 0; load(); });
    FG.qs('#actMore').addEventListener('click', () => load(true));
  });
  document.addEventListener('fg:changed', () => { lastId = 0; load(); });
})();

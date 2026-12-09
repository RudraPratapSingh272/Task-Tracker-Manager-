(function () {
  'use strict';

  async function load() {
    let d;
    try { d = await FG.api('settings.get'); } catch (e) { FG.toast(e.message, 'error'); return; }
    const f = FG.qs('#settingsForm');
    for (const el of f.elements) {
      if (!el.name || !(el.name in d.settings)) continue;
      if (el.type === 'checkbox') el.checked = d.settings[el.name] === '1'; else el.value = d.settings[el.name];
    }
    const ok = (b, yes, no) => `<span class="badge-soft ${b ? 'st-completed' : 'pr-urgent'}"><i class="bi bi-${b ? 'check-circle' : 'x-circle'}"></i>${b ? yes : no}</span>`;
    FG.qs('#integrations').innerHTML = `
      <div class="d-flex justify-content-between py-2 border-bottom"><span>AI assistant (text)</span>${ok(d.ai_configured, 'Connected', 'API key missing')}</div>
      <div class="d-flex justify-content-between py-2 border-bottom"><span>Voice assistant</span>${ok(d.ai_configured, 'Connected', 'API key missing')}</div>
      <div class="d-flex justify-content-between py-2 border-bottom"><span>SMTP email</span>${ok(d.mail_enabled, 'Enabled', 'Disabled')}</div>
      <p class="text-secondary mt-2 mb-0">API keys and SMTP credentials live in the server's <code>.env</code> file, never in the browser. See INSTALL.md.</p>`;
    FG.qs('#emailLog').innerHTML = d.email_logs.length ? d.email_logs.map((m) => `<tr>
      <td class="small text-nowrap">${FG.fmtDateTime(m.created_at)}</td><td class="small">${FG.esc(m.type.replace(/_/g, ' '))}</td>
      <td class="small text-truncate" style="max-width:180px" title="${FG.esc(m.subject)}">${FG.esc(m.recipient)}</td>
      <td><span class="badge-soft ${m.status === 'sent' ? 'st-completed' : m.status === 'failed' ? 'pr-urgent' : 'st-pending'}" title="${FG.esc(m.error || '')}">${m.status}</span></td></tr>`).join('')
      : '<tr><td colspan="4">' + FG.emptyMini('envelope', 'No emails sent yet') + '</td></tr>';
    FG.qs('#catList').innerHTML = d.categories.map((c) => `<div class="d-flex align-items-center gap-2 py-1">
      <span class="dot" style="background:${FG.esc(c.color)}"></span><span class="flex-grow-1">${FG.esc(c.name)}</span>
      <small class="text-secondary">${c.task_count} task${Number(c.task_count) === 1 ? '' : 's'}</small>
      <button class="btn btn-icon btn-sm" data-delcat="${c.id}" data-name="${FG.esc(c.name)}" aria-label="Delete category"><i class="bi bi-trash"></i></button></div>`).join('');
  }

  document.addEventListener('DOMContentLoaded', () => {
    load();
    FG.qs('#settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {};
      for (const el of e.target.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? (el.checked ? 1 : 0) : el.value;
      try { await FG.api('settings.save', { body }); FG.toast('Settings saved'); } catch (err) { FG.toast(err.message, 'error'); }
    });
    FG.qs('#catForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await FG.api('categories.save', { body: { name: e.target.name.value, color: e.target.color.value } }); e.target.reset(); load(); }
      catch (err) { FG.toast(err.message, 'error'); }
    });
    FG.qs('#catList').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-delcat]'); if (!b) return;
      if (!(await FG.confirm(`Delete category "${b.dataset.name}"? Its tasks stay, without a category.`, { ok: 'Delete' }))) return;
      try { await FG.api('categories.delete', { body: { id: b.dataset.delcat } }); load(); } catch (err) { FG.toast(err.message, 'error'); }
    });
  });
})();

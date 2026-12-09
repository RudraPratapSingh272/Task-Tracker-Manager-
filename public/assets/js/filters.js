/* Shared filter-bar logic: syncs with the URL query string and emits changes. */
(function () {
  'use strict';
  FG.initFilters = async function (onChange) {
    const form = FG.qs('#filters');
    if (!form) { onChange({}); return () => ({}); }
    const lk = await FG.lookups().catch(() => ({ members: [], categories: [] }));
    FG.qsa('[data-fill]', form).forEach((sel) => {
      const first = sel.options[0].outerHTML;
      sel.innerHTML = first + (lk[sel.dataset.fill] || []).map((i) => `<option value="${i.id}">${FG.esc(i.name)}</option>`).join('');
    });
    const url = new URLSearchParams(location.search);
    for (const el of form.elements) {
      if (!el.name || !url.has(el.name)) continue;
      if (el.type === 'checkbox') el.checked = url.get(el.name) === '1'; else el.value = url.get(el.name);
    }
    const read = () => {
      const f = {};
      for (const el of form.elements) {
        if (!el.name) continue;
        if (el.type === 'checkbox') { if (el.checked) f[el.name] = '1'; } else if (el.value) f[el.name] = el.value;
      }
      // keep params not represented in the form (e.g. sort)
      for (const k of ['sort']) if (url.get(k)) f[k] = url.get(k);
      return f;
    };
    const emit = () => {
      const f = read();
      const qs = new URLSearchParams(f).toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
      onChange(f);
    };
    form.addEventListener('change', emit);
    form.querySelector('[name=q]')?.addEventListener('input', FG.debounce(emit, 300));
    form.addEventListener('reset', () => setTimeout(() => { url.delete('sort'); emit(); }, 0));
    emit();
    return read;
  };
})();

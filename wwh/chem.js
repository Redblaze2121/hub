/* chem.js — pass 10: chemical application log (Chem.gs). Shared pieces for the crew Job and the owner screens:
 *   U.chemForm(panel, {visit_id?, property_id?}, done)  the "Log application" form (chemOptions prefill, logApplication on Save).
 *                                                       Needs a connection (not queued): a record that must be right is saved live.
 *   U.chemList(apps)                                     a list of logged applications (date, product, EPA no, amount, applicator).
 *   U.chemExportBlock()                                  Owner Settings: export a date range as CSV to Drive (exportApplications).
 * No money anywhere. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, toast, errMsg, ext } = U;
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const inp = (id, value, type, extra) => el('input', Object.assign({ id, type: type || 'text', value: value === undefined || value === null ? '' : String(value) }, extra || {}));

  async function chemForm(panel, ref, done) {
    panel.hidden = false;
    panel.replaceChildren(el('p', { class: 'muted' }, 'Loading the form…'));
    const r = await A.call('chemOptions', ref.visit_id ? { visit_id: ref.visit_id } : {});
    if (!r.ok) { panel.replaceChildren(el('p', { class: 'error', role: 'alert' }, /network|connection/i.test(errMsg(r.error)) ? 'Logging an application needs a connection. Try again when you have signal.' : errMsg(r.error)), btn('Close', () => { panel.hidden = true; }, 'btn-ghost')); return; }
    const d = r.data, p = d.prefill || {};
    const list = el('datalist', { id: 'ch-products' }, d.products.map(x => el('option', { value: x.name })));
    const product = inp('ch-product', p.product, 'text', { list: 'ch-products', autocomplete: 'off', maxlength: '120' });
    const epa = inp('ch-epa', p.epa_reg_no, 'text', { maxlength: '40', placeholder: 'e.g. 100-834' });
    product.addEventListener('change', () => { const hit = d.products.find(x => x.name.toLowerCase() === product.value.trim().toLowerCase()); if (hit && hit.epa_reg_no && !epa.value) epa.value = hit.epa_reg_no; });
    const unitList = el('datalist', { id: 'ch-units' }, d.units.map(u => el('option', { value: u }))), methodList = el('datalist', { id: 'ch-methods' }, d.methods.map(m => el('option', { value: m })));
    const f = {
      date: inp('ch-date', p.date, 'date'), rate: inp('ch-rate', p.rate, 'text', { placeholder: 'e.g. 1.5 lb / 1,000 sq ft', maxlength: '80' }),
      amount: inp('ch-amount', '', 'number', { min: '0', step: 'any', inputmode: 'decimal' }), unit: inp('ch-unit', p.unit, 'text', { list: 'ch-units', maxlength: '20' }),
      area: inp('ch-area', p.area_sqft, 'number', { min: '0', step: 'any', inputmode: 'numeric' }), target: inp('ch-target', p.target, 'text', { maxlength: '120', placeholder: 'weeds, pest, purpose' }),
      method: inp('ch-method', p.method, 'text', { list: 'ch-methods', maxlength: '60' }), wind: inp('ch-wind', '', 'number', { min: '0', step: 'any', inputmode: 'decimal' }),
      temp: inp('ch-temp', '', 'number', { step: 'any', inputmode: 'decimal' }), notes: el('textarea', { id: 'ch-notes', rows: '2', maxlength: '1000' })
    };
    const msg = el('div', { 'aria-live': 'polite' });
    const save = btn('Save application', async () => {
      if (!product.value.trim()) { msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, 'Product is required.')); return product.focus(); }
      save.disabled = true;
      const args = Object.assign({}, ref.visit_id ? { visit_id: ref.visit_id } : { property_id: ref.property_id }, {
        date: f.date.value, product: product.value.trim(), epa_reg_no: epa.value.trim(), rate: f.rate.value.trim(), amount: f.amount.value, unit: f.unit.value.trim(),
        area_sqft: f.area.value, target: f.target.value.trim(), method: f.method.value.trim(), wind_mph: f.wind.value, temp_f: f.temp.value, notes: f.notes.value.trim() });
      const res = await A.call('logApplication', args);
      save.disabled = false;
      if (!res.ok) { msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, errMsg(res.error))); return; }
      toast('Application logged: ' + res.data.application.application_id); panel.hidden = true; if (done) done(res.data.application);
    }, 'btn-primary', { id: 'ch-save' });
    panel.replaceChildren(...[el('h2', {}, 'Log application'), d.logged ? el('p', { class: 'muted small' }, d.logged + ' already logged on this visit (log one row per product).') : null,
      list, unitList, methodList, field('Date', f.date), field('Product (label name)', product), field('EPA reg. no.', epa), field('Rate', f.rate),
      el('div', { class: 'grid2 tight' }, field('Amount', f.amount), field('Unit', f.unit)), field('Area (sq ft)', f.area), field('Target', f.target), field('Method', f.method),
      el('div', { class: 'grid2 tight' }, field('Wind (mph)', f.wind), field('Temp (°F)', f.temp)), field('Notes', f.notes), msg,
      el('div', { class: 'grid2' }, save, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost'))].filter(Boolean));
    product.focus();
  }

  function chemList(apps) {
    if (!apps || !apps.length) return el('p', { class: 'muted' }, 'No applications logged.');
    return el('ul', { class: 'plain chem-list' }, apps.map(a => el('li', {}, el('div', { class: 'row between' }, el('strong', {}, a.product), el('span', { class: 'muted' }, a.date)),
      el('div', { class: 'muted small' }, [a.epa_reg_no ? 'EPA ' + a.epa_reg_no : '', a.amount !== '' ? a.amount + ' ' + (a.unit || '') : '', a.rate, a.area_sqft !== '' ? a.area_sqft + ' sq ft' : '',
        a.target, a.method, a.wind_mph !== '' ? 'wind ' + a.wind_mph + ' mph' : '', a.temp_f !== '' ? a.temp_f + '°F' : '', a.applicator_name, a.address].filter(x => String(x || '').trim()).join(' · ')),
      a.notes ? el('div', { class: 'small' }, a.notes) : null)));
  }

  function chemExportBlock() {
    const t = new Date(), y = t.getFullYear(), from = inp('ch-x-from', y + '-01-01', 'date'), to = inp('ch-x-to', t.toISOString().slice(0, 10), 'date');
    const out = el('div', { 'aria-live': 'polite' });
    const go = btn('Export CSV to Drive', async () => {
      go.disabled = true; out.replaceChildren(el('p', { class: 'muted' }, 'Exporting…'));
      const r = await A.call('exportApplications', { from: from.value, to: to.value });
      go.disabled = false;
      if (!r.ok) return out.replaceChildren(el('p', { class: 'error', role: 'alert' }, errMsg(r.error)));
      out.replaceChildren(el('p', {}, r.data.rows + ' application(s) → ', ext(r.data.name, r.data.url)));
    }, 'btn-ghost', { id: 'ch-export' });
    return [el('h2', {}, 'Chemical applications'), el('div', { class: 'card', id: 'chem-export' }, el('p', { class: 'muted small' }, 'The application log for a date range as a CSV file in Drive (WWH Backups / Chemical application exports).'),
      el('div', { class: 'grid2 tight' }, field('From', from), field('To', to)), go, out)];
  }

  Object.assign(U, { chemForm, chemList, chemExportBlock });
})();

/* season.js — pass 22 (BUILD_BRIEF_PASS22 Part 2, Builder A): recurring jobs with entered dates and season changes. Owner + Office only
 * (the crew app never loads these screens; the server refuses Crew too).
 *   U.ruleBlock(o)        client page / property page: the recurring rules, a "Dates" edit on each Active rule (setRuleDates) and
 *                         "Add recurring job" (createRule: title, catalog pick, price, frequency, start, optional end, weekday, crew).
 *                         The catalog loads only when the form opens (quoteOptions), so the page still opens with its own calls.
 *   #/season              Season screen (from Schedule > More and the avatar menu; #/season/client/<id> = one client): pick service /
 *   #/season/client/<id>  crew / name filter -> "+/- weeks" or "end on date" -> Preview (seasonAdjust dry_run:true, nothing written) ->
 *                         Apply (one confirmed seasonAdjust dry_run:false) -> result card + an Undo toast. Opens with 2 calls
 *                         (listRules {active_on, ended_within_days: 60}: a season that ended lately is listed with an "ended <date>" chip and
 *                         can be extended; quoteOptions); the preview and Apply are taps.
 *   U.seasonPreview(...)  the dry-run table + Apply, shared with voice.js (a voice season change always shows this preview first).
 * Undo: the Activity undo of the apply's audit row when the reply names one (audit_id); otherwise each changed rule's end date is put back
 * with setRuleDates (visits follow the rule again). Nothing here sends anything to a client. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, toast, errMsg, chip, money, screen, CREWS, ymdAdd, dow } = U;
  const isOwner = () => U.me().role === 'Owner';
  const today = () => U.me().today;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const inp = (id, value, type, extra) => el('input', Object.assign({ id, type: type || 'text', value: value === undefined || value === null ? '' : String(value) }, extra || {}));
  const sel = (id, opts, value, extra) => el('select', Object.assign({ id }, extra || {}), opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const cents = s => { const t = String(s || '').replace(/[$,\s]/g, ''); if (t === '') return ''; const n = Number(t); return isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN; };
  const dollars = c => (c === '' || c === undefined || c === null ? '' : (Number(c) / 100).toFixed(2));
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const nice = d => (isYmd(d) ? dow(d) + ' ' + new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
  const endText = d => (d ? nice(d) : 'open-ended');
  const FREQS = [['Weekly', 'Weekly'], ['Biweekly', 'Every 2 weeks'], ['Every4Weeks', 'Every 4 weeks'], ['Monthly', 'Monthly'], ['EveryNDays', 'Every N days']];
  const CAD_FREQ = { weekly: 'Weekly', biweekly: 'Biweekly', monthly: 'Monthly' };
  const WEEKDAYS = [['', 'Any (from the start date)'], ['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday']];
  const live = r => r && r.status === 'Active' && !r.superseded_by;
  const ruleLine = r => [r.frequency + (r.interval_days ? ' (' + r.interval_days + ' d)' : ''), r.weekday, r.crew].filter(Boolean).join(' · ');   // as owner.js
  const visitsText = (a, r) => '+' + (Number(a) || 0) + ' / −' + (Number(r) || 0) + ' visits';

  /** A toast with one action button (Undo). It stays 10 s; the button works once. */
  function actionToast(text, label, onAct, id) {
    document.querySelectorAll('.toast-act').forEach(t => t.remove());
    const t = el('div', { class: 'toast toast-act', role: 'status' }, el('span', {}, text));
    const b = btn(label, async () => { b.disabled = true; clearTimeout(timer); t.remove(); await onAct(); }, 'btn-sm toast-btn', { id: id || 'toast-act' });
    t.append(b); document.body.append(t);
    const timer = setTimeout(() => t.remove(), 10000);
    return t;
  }

  /* ======================= client / property page: rules + Dates + Add recurring job ======================= */

  /**
   * o = {rules, error?, heading?, properties: [{property_id, label, address1, city, crew}], property_id? (fixed on the property page),
   *      client_id?, reload()} -> nodes. Only Active rules (not superseded) get "Dates".
   */
  function ruleBlock(o) {
    const props = o.properties || [], rules = o.rules || [];
    const propName = pid => { const p = props.find(x => x.property_id === pid); return p ? [p.label, p.address1].filter(Boolean).join(' · ') : pid; };
    const addPanel = el('div', { class: 'panel', hidden: true, id: 'rj-panel' });
    const list = o.error ? errBox(o.error) : rules.length ? el('ul', { class: 'plain', id: 'rule-list' }, rules.map(x => ruleRow(x, o, props.length > 1 || !o.property_id ? propName(x.property_id) : ''))) : el('p', { class: 'muted', id: 'rule-list' }, 'No rules.');
    const addBtn = btn('Add recurring job', () => {
      if (!addPanel.hidden) { addPanel.hidden = true; return; }
      addPanel.hidden = false; addForm(addPanel, o);
    }, 'btn-sage', { id: 'rj-add', 'aria-controls': 'rj-panel' });
    return [el('h2', {}, o.heading || 'Recurring rules'), list,
      el('div', { class: 'grid2 rule-acts' }, addBtn, link('Season…', o.client_id ? '#/season/client/' + encodeURIComponent(o.client_id) : '#/season', 'btn btn-ghost')),
      addPanel];
  }

  function ruleRow(x, o, where) {
    const box = el('div', { class: 'panel', hidden: true, id: 'rd-panel-' + x.rule_id });
    const datesBtn = live(x) ? btn('Dates', () => { if (!box.hidden) { box.hidden = true; return; } box.hidden = false; datesForm(box, x, o); },
      'btn-ghost btn-sm', { id: 'rd-btn-' + x.rule_id, 'aria-controls': box.id, 'aria-label': 'Change the start or end date of ' + x.title }) : null;
    return el('li', { 'data-rule': x.rule_id, id: 'rule-' + x.rule_id },
      el('div', { class: 'row between' }, el('strong', {}, x.title), el('span', { class: 'row rule-tail' }, chip(live(x) ? 'Active' : 'Ended'), datesBtn)),
      el('div', { class: 'muted' }, ruleLine(x)),
      el('div', { class: 'muted small rule-dates' }, (where ? where + ' · ' : '') + 'from ' + nice(x.effective_from) + (x.effective_to ? ' to ' + nice(x.effective_to) : ' · open-ended') +
        (x.superseded_by ? ' · then ' + x.superseded_by : '')),
      box);
  }

  function datesForm(box, x, o) {
    const from = inp('rd-from-' + x.rule_id, x.effective_from, 'date'), to = inp('rd-to-' + x.rule_id, x.effective_to || '', 'date'), msg = el('div', { 'aria-live': 'polite' });
    const save = btn('Save dates', async () => {
      const args = { rule_id: x.rule_id };
      if (from.value && from.value !== x.effective_from) args.effective_from = from.value;
      if (to.value !== (x.effective_to || '')) args.effective_to = to.value;   // '' = open-ended
      if (args.effective_from === undefined && args.effective_to === undefined) { box.hidden = true; return; }
      if (to.value && to.value < (from.value || x.effective_from)) return fill(msg, el('p', { class: 'error', role: 'alert' }, 'The end is before the start.'));
      save.disabled = true;
      const r = await A.call('setRuleDates', args);
      save.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Dates saved · ' + visitsText(r.data.visits_added, r.data.visits_removed));
      box.hidden = true; A.forceFresh(); o.reload();
    }, 'btn-primary', { id: 'rd-save-' + x.rule_id });
    fill(box, el('p', { class: 'muted small' }, 'Only planned future visits change; done or invoiced visits are never touched. Blank end = open-ended.'),
      el('div', { class: 'grid2 sea-pair' }, field('Start', from), field('End (optional)', to)), msg,
      el('div', { class: 'grid2' }, save, btn('Cancel', () => { box.hidden = true; }, 'btn-ghost')));
    from.focus();
  }

  async function addForm(panel, o) {
    fill(panel, el('h2', {}, 'Add recurring job'), el('p', { class: 'muted' }, 'Loading the catalog…'));
    const q = await A.fetchFor('quoteOptions', {});
    if (panel.hidden) return;
    const cat = q.ok ? (q.data.catalog || []).filter(c => c.cadence !== 'once') : [];
    const props = o.properties || [], p0 = props.find(p => p.property_id === o.property_id) || props[0] || {};
    const prop = o.property_id ? null : sel('rj-prop', props.map(p => [p.property_id, [p.label, p.address1].filter(Boolean).join(' · ') || p.property_id]), p0.property_id || '');
    const item = sel('rj-item', [['', '— none (my own title and price) —']].concat(cat.map(c => [c.item_id, c.name + (c.default_price_cents !== '' && c.default_price_cents !== undefined ? ' · ' + money(c.default_price_cents) : '')])), '');
    const title = inp('rj-title', '', 'text', { maxlength: '120', placeholder: 'e.g. Leaf cleanup' });
    const price = inp('rj-price', '', 'text', { inputmode: 'decimal', placeholder: '0.00' });
    const freq = sel('rj-freq', FREQS, 'Weekly'), every = inp('rj-interval', '10', 'number', { min: '1', max: '365', step: '1' });
    const everyBox = el('div', { hidden: true }, field('Every how many days', every));
    const from = inp('rj-from', ymdAdd(today(), 1), 'date'), to = inp('rj-to', '', 'date');
    const wd = sel('rj-weekday', WEEKDAYS, ''), crew = sel('rj-crew', CREWS, (props.find(p => p.property_id === (prop ? prop.value : o.property_id)) || p0).crew || 'Maintenance');
    const msg = el('div', { 'aria-live': 'polite', id: 'rj-msg' });
    freq.addEventListener('change', () => { everyBox.hidden = freq.value !== 'EveryNDays'; });
    item.addEventListener('change', () => {
      const c = cat.find(x => x.item_id === item.value); if (!c) return;
      if (!title.value.trim()) title.value = c.crew_name || c.name;
      if (c.default_price_cents !== '' && c.default_price_cents !== undefined) price.value = dollars(c.default_price_cents);
      if (CAD_FREQ[c.cadence]) { freq.value = CAD_FREQ[c.cadence]; everyBox.hidden = true; }
    });
    if (prop) prop.addEventListener('change', () => { const p = props.find(x => x.property_id === prop.value); if (p && p.crew) crew.value = p.crew; });
    const save = btn('Save recurring job', async () => {
      const pc = cents(price.value), bad = m => fill(msg, el('p', { class: 'error', role: 'alert' }, m));
      if (!title.value.trim()) { title.focus(); return bad('Give the job a title.'); }
      if (pc === '' || Number.isNaN(pc)) { price.focus(); return bad('Enter the price per visit (billing uses it).'); }
      if (!isYmd(from.value)) { from.focus(); return bad('Pick the start date.'); }
      if (to.value && to.value < from.value) { to.focus(); return bad('The end is before the start.'); }
      if (freq.value === 'EveryNDays' && !(Number(every.value) >= 1)) { every.focus(); return bad('Every how many days?'); }
      const args = { property_id: prop ? prop.value : o.property_id, title: title.value.trim(), price_cents: pc, frequency: freq.value, effective_from: from.value, crew: crew.value };
      if (item.value) args.item_id = item.value;
      if (freq.value === 'EveryNDays') args.interval_days = Math.round(Number(every.value));
      if (to.value) args.effective_to = to.value;
      if (wd.value) args.weekday = wd.value;
      save.disabled = true;
      const r = await A.call('createRule', args);
      save.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Recurring job added · ' + (Number(r.data.visits_created) || 0) + ' visit(s) on the schedule');
      panel.hidden = true; A.forceFresh(); o.reload();
    }, 'btn-primary', { id: 'rj-save' });
    fill(panel, el('h2', {}, 'Add recurring job'),
      el('p', { class: 'muted small' }, 'For work that did not come from an accepted estimate. It is billed like any agreement: an active agreement with this line is made with it.'),
      q.ok ? null : el('p', { class: 'note small' }, 'Catalog not loaded (' + errMsg(q.error) + '): enter the title and price yourself.'),
      prop ? field('Property', prop) : null, field('Catalog item (optional)', item), field('Title', title),
      el('div', { class: 'grid2 sea-pair' }, field('Price per visit ($)', price), field('Frequency', freq)), everyBox,
      el('div', { class: 'grid2 sea-pair' }, field('Start', from), field('End (optional)', to)),
      el('div', { class: 'grid2 sea-pair' }, field('Weekday', wd), field('Crew', crew)),
      msg, el('div', { class: 'grid2' }, save, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost', { id: 'rj-cancel' })));
    (prop || item).focus();
  }

  /* ======================= dry-run preview + Apply (Season screen and voice) ======================= */

  function previewTable(d, idp) {
    const rows = (d.rules || []).filter(x => !x.skipped_reason).concat((d.rules || []).filter(x => x.skipped_reason));   // changes first, skipped under them
    if (!rows.length) return el('p', { class: 'muted', id: idp + '-empty' }, 'No rules match.');
    return el('div', { class: 'tablewrap' }, el('table', { class: 'tbl sea-tbl', id: idp + '-table' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Client · job'), el('th', { scope: 'col' }, 'Ends'), el('th', { scope: 'col', class: 'num' }, 'Visits'))),
      el('tbody', {}, rows.map(x => el('tr', { class: x.skipped_reason ? 'sea-skip' : false, 'data-rule': x.rule_id },
        el('td', {}, el('strong', {}, x.title || x.rule_id), el('div', { class: 'muted small' }, [x.client_name, x.property_label].filter(Boolean).join(' · '))),
        x.skipped_reason ? el('td', { colspan: '2', class: 'muted small sea-why' }, 'Skipped: ' + x.skipped_reason)
          : [el('td', { class: 'sea-end' }, el('span', { class: 'muted' }, endText(x.from_to)), el('span', { 'aria-hidden': 'true' }, ' → '), el('span', { class: 'sea-to' }, endText(x.to_to))),
            el('td', { class: 'num' }, '+' + (Number(x.visits_added) || 0), el('br', {}), '−' + (Number(x.visits_removed) || 0))])))));
  }
  const totalsText = d => { const t = d.totals || {}, skipped = (d.rules || []).filter(x => x.skipped_reason).length;
    return (Number(t.rules) || 0) + ' rule' + (Number(t.rules) === 1 ? '' : 's') + ' change · ' + visitsText(t.visits_added, t.visits_removed) + (skipped ? ' · ' + skipped + ' skipped' : ''); };

  /**
   * Dry run (seasonAdjust dry_run:true) into host, then an Apply button. args = {filter, weeks? | effective_to?}. opts = {idp, onApplied(data,
   * args), applyLabel}. Apply asks once (confirm) and sends the SAME args with dry_run:false.
   */
  async function seasonPreview(host, args, opts) {
    const idp = (opts && opts.idp) || 'sea';
    fill(host, el('p', { class: 'muted' }, 'Working out the change…'));
    const r = await A.call('seasonAdjust', Object.assign({}, args, { dry_run: true }));
    if (!r.ok) { fill(host, errBox(r.error)); return null; }
    const d = r.data, n = Number((d.totals || {}).rules) || 0, msg = el('div', { 'aria-live': 'polite' });
    const apply = n ? btn((opts && opts.applyLabel) || 'Apply to ' + n + ' rule' + (n === 1 ? '' : 's'), async () => {
      if (!confirm('Change ' + n + ' rule' + (n === 1 ? '' : 's') + '? ' + visitsText((d.totals || {}).visits_added, (d.totals || {}).visits_removed) + '. Done and invoiced visits are not touched.')) return;
      apply.disabled = true;
      const res = await A.call('seasonAdjust', Object.assign({}, args, { dry_run: false }));
      apply.disabled = false;
      if (!res.ok) return fill(msg, errBox(res.error));
      A.forceFresh();
      if (opts && opts.onApplied) opts.onApplied(res.data, args);
    }, 'btn-primary', { id: idp + '-apply' }) : null;
    fill(host, el('p', { class: 'note', id: idp + '-totals', role: 'status' }, 'Preview (nothing changed yet): ' + totalsText(d)), previewTable(d, idp), msg,
      apply || el('p', { class: 'muted small', id: idp + '-noapply' }, 'Nothing to apply: change the filter or the dates.'));
    return d;
  }

  /** Undo an applied season change: the Activity undo of its audit row when there is one, else each changed rule's end date back. */
  async function undoSeason(data) {
    if (data.audit_id) {
      const r = await A.call('undo', { audit_id: data.audit_id });
      if (r.ok || !r.error || r.error.code !== 'not_found') return r;
    }
    const changed = (data.rules || []).filter(x => !x.skipped_reason);
    for (const x of changed) {
      const r = await A.call('setRuleDates', { rule_id: x.rule_id, effective_to: x.from_to || '' });
      if (!r.ok) return r;
    }
    return { ok: true, data: { restored: changed.length } };
  }
  function appliedToast(data, after) {
    actionToast('Season changed: ' + totalsText(data), 'Undo', async () => {
      const r = await undoSeason(data);
      if (!r.ok) return toast('Undo failed: ' + errMsg(r.error));
      toast('Undone: the old end dates are back'); A.forceFresh(); if (after) after();
    }, 'sea-undo');
  }

  /* ======================= Season screen ======================= */

  async function season(args) {
    if (U.isCrew() || U.crewUi()) return screen('Season', el('p', { class: 'muted' }, 'Season changes are for the office.'));
    const clientId = args[0] === 'client' ? args[1] || '' : '';
    screen('Season', el('p', { class: 'muted' }, 'Loading…'));
    // ended_within_days: a season that ended in the last 60 days is still listed (warm fall: mowing ended last week, extend it 2 weeks)
    const seq = U.navSeq(), rq = Object.assign({ active_on: today(), ended_within_days: 60 }, clientId ? { client_id: clientId } : {});
    const [rr, qo] = await Promise.all([A.fetchFor('listRules', rq), A.fetchFor('quoteOptions', {})]);   // the screen's two calls
    if (seq !== U.navSeq()) return;
    if (!rr.ok) return screen('Season', errBox(rr.error), link('‹ Schedule', '#/schedule', 'btn btn-ghost'));
    const rules = (rr.data.rules || []).filter(live), cat = qo.ok ? qo.data.catalog || [] : [];
    const used = {}; rules.forEach(r => { if (r.item_id) used[r.item_id] = 1; });
    const items = cat.filter(c => used[c.item_id] || c.cadence && c.cadence !== 'once');
    const st = Object.assign({ item_id: '', crew: '', title: '', mode: 'weeks', weeks: 2, date: '' }, U.store.get('season') ? safeJson(U.store.get('season')) : {});
    const item = sel('sea-item', [['', 'All services']].concat(items.map(c => [c.item_id, c.name])), st.item_id);
    const crew = sel('sea-crew', [['', 'All crews']].concat(CREWS), st.crew);
    const title = inp('sea-title', st.title, 'search', { placeholder: 'e.g. mow, leaf', autocomplete: 'off' });
    const weeks = inp('sea-weeks', String(st.weeks || 2), 'number', { min: '-12', max: '12', step: '1', inputmode: 'numeric', 'aria-label': 'Weeks (+ longer, − shorter)' });
    const date = inp('sea-date', st.date || '', 'date', { 'aria-label': 'End on date' });
    const matchOut = el('div', { id: 'sea-match', 'aria-live': 'polite' }), out = el('div', { id: 'sea-preview' }), result = el('div', { id: 'sea-result', 'aria-live': 'polite' });
    const mW = btn('+/− weeks', () => setMode('weeks'), 'btn-toggle', { id: 'sea-mode-weeks' }), mD = btn('End on date', () => setMode('date'), 'btn-toggle', { id: 'sea-mode-date' });
    const say = el('span', { class: 'muted small', id: 'sea-weeks-say' });
    const wBox = el('div', { class: 'row sea-weeks' }, btn('−', () => bump(-1), 'btn-ghost btn-sm', { id: 'sea-weeks-minus', 'aria-label': 'One week less' }), weeks,
      btn('+', () => bump(1), 'btn-ghost btn-sm', { id: 'sea-weeks-plus', 'aria-label': 'One week more' }), say);
    const dBox = el('div', {}, field('Every matching rule ends on', date));
    function bump(n) { let v = Math.round(Number(weeks.value) || 0) + n; if (v === 0) v += n; weeks.value = String(Math.max(-12, Math.min(12, v))); changed(); }
    function setMode(m) { st.mode = m; mW.setAttribute('aria-pressed', String(m === 'weeks')); mD.setAttribute('aria-pressed', String(m === 'date')); wBox.hidden = m !== 'weeks'; dBox.hidden = m !== 'date'; changed(); }
    const filter = () => { const f = {}; if (item.value) f.item_id = item.value; if (crew.value) f.crew = crew.value; if (title.value.trim()) f.title_contains = title.value.trim(); if (clientId) f.client_id = clientId; return f; };
    const matches = () => { const f = filter(), t = (f.title_contains || '').toLowerCase();
      return rules.filter(r => (!f.item_id || r.item_id === f.item_id) && (!f.crew || r.crew === f.crew) && (!t || String(r.title || '').toLowerCase().indexOf(t) >= 0)); };
    function changed() {
      const w = Math.round(Number(weeks.value) || 0);
      Object.assign(st, { item_id: item.value, crew: crew.value, title: title.value.trim(), weeks: w || 2, date: date.value });
      U.store.set('season', JSON.stringify(st));
      say.textContent = (w > 0 ? w + ' week' + (w === 1 ? '' : 's') + ' longer' : w < 0 ? (-w) + ' week' + (w === -1 ? '' : 's') + ' shorter' : '');
      const m = matches(), open = m.filter(r => !r.effective_to).length;
      fill(matchOut, el('p', { class: 'small' }, el('strong', {}, String(m.length)), ' rule' + (m.length === 1 ? '' : 's') + ' match' + (m.length === 1 ? 'es' : '') +
          (open && st.mode === 'weeks' ? ' · ' + open + ' open-ended (skipped for ± weeks: give an end date)' : '')),
        m.length ? el('ul', { class: 'plain small sea-list' }, m.slice(0, 8).map(r => el('li', { 'data-rule': r.rule_id }, el('strong', {}, r.title), ' · ', ruleLine(r),
          r.effective_to && r.effective_to < today() ? [' ', el('span', { class: 'chip chip-skipped sea-ended' }, 'ended ' + nice(r.effective_to))] : [' · ends ', endText(r.effective_to)])),
          m.length > 8 ? el('li', { class: 'muted' }, 'and ' + (m.length - 8) + ' more') : null) : null);
      fill(out);   // an old preview no longer matches the form
    }
    [item, crew].forEach(x => x.addEventListener('change', changed));
    [title, weeks, date].forEach(x => x.addEventListener('input', changed));
    const preview = btn('Preview', async () => {
      const a = { filter: filter() };
      if (st.mode === 'date') { if (!isYmd(date.value)) { date.focus(); return fill(out, el('p', { class: 'error', role: 'alert' }, 'Pick the end date.')); } a.effective_to = date.value; }
      else { const w = Math.round(Number(weeks.value) || 0); if (!w) { weeks.focus(); return fill(out, el('p', { class: 'error', role: 'alert' }, 'How many weeks? (+ longer, − shorter)')); } a.weeks = w; }
      if (!Object.keys(a.filter).length && !confirm('No filter: preview EVERY active recurring rule?')) return;
      fill(result);
      preview.disabled = true;
      await seasonPreview(out, a, { idp: 'sea', onApplied: data => {
        fill(out);
        fill(result, el('div', { class: 'card', id: 'sea-done' }, el('strong', {}, 'Done: ' + totalsText(data)), previewTable(data, 'sea-done')));
        appliedToast(data, () => { fill(result); });
      } });
      preview.disabled = false;
    }, 'btn-primary', { id: 'sea-preview-btn' });
    screen('Season',
      el('p', { class: 'muted small' }, 'Lengthen or shorten a season for one client or everyone on a service (warm fall: mow 2 more weeks). Preview first; nothing changes until Apply. Done and invoiced visits are never touched.'),
      clientId ? el('p', { class: 'note small', id: 'sea-client' }, 'One client only (' + clientId + '). ', link('All clients', '#/season')) : null,
      el('div', { class: 'card', id: 'season-form' },
        el('h2', {}, 'Which jobs'), el('div', { class: 'grid2 sea-pair' }, field('Service', item), field('Crew', crew)), field('Name contains', title), matchOut,
        el('h2', {}, 'Change'), el('div', { class: 'seg', role: 'group', 'aria-label': 'How to change the end' }, mW, mD), wBox, dBox, preview),
      out, result,
      el('div', { class: 'grid2' }, link('‹ Schedule', '#/schedule', 'btn btn-ghost'), clientId ? link('‹ Client', '#/client/' + encodeURIComponent(clientId), 'btn btn-ghost') : null));
    setMode(st.mode === 'date' ? 'date' : 'weeks');
  }
  const safeJson = t => { try { return JSON.parse(t) || {}; } catch (e) { return {}; } };

  U.officeScreens = U.officeScreens || {};
  U.officeScreens.season = season;
  Object.assign(U, { ruleBlock, seasonPreview, seasonApplied: appliedToast, actionToast });
})();

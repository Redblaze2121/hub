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
 * with setRuleDates (visits follow the rule again). Nothing here sends anything to a client.
 * Pass 22b (CODEX-REVIEW-2026-12-08b): Apply sends expect:[{rule_id, from_to}] from the preview (S7; a stale:true reply shows what was applied /
 * skipped + Preview again); the undo reply's skipped:[{rule_id, reason}] is reported (S4); createRule 'duplicate' -> "Add anyway" with
 * allow_duplicate:true (S3); prepay_note on Dates / preview rows (S2); the service filter matches any of a rule's item_ids (S10).
 * Pass 23b (CODEX-REVIEW-2026-12-08c S10): "Name contains" matches listRules match_names (title + every line's name); rules that start after
 * today (listRules starts_later:true) are in the list with a "starts <date>" chip, so the count is the preview's. */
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
    const datesBtn = live(x) && U.can('season_tools') ? btn('Dates', () => { if (!box.hidden) { box.hidden = true; return; } box.hidden = false; datesForm(box, x, o); },
      'btn-ghost btn-sm', { id: 'rd-btn-' + x.rule_id, 'aria-controls': box.id, 'aria-label': 'Change the start or end date of ' + x.title }) : null;
    return el('li', { 'data-rule': x.rule_id, id: 'rule-' + x.rule_id },
      el('div', { class: 'row between' }, el('strong', {}, x.title), el('span', { class: 'row rule-tail' }, chip(live(x) ? 'Active' : 'Ended'), datesBtn)),
      el('div', { class: 'muted' }, ruleLine(x)),
      U.rulePlanCtl ? U.rulePlanCtl(x, o) : null,   // pass 29 (§4, fieldops.js): the rule's plan (Weekly / Hybrid / Biweekly / Other), shown and edited here
      el('div', { class: 'muted small rule-dates' }, (where ? where + ' · ' : '') + 'from ' + nice(x.effective_from) + (x.effective_to ? ' to ' + nice(x.effective_to) : ' · open-ended') +
        (x.superseded_by ? ' · then ' + x.superseded_by : '')),
      box);
  }

  function recalcBtn(x, box, o) {
    const b = btn('Recalculate season value', async () => {
      if (!confirm('Recalculate the season value of ' + x.title + ' from its dates and lines?\n\nThe value typed in by hand is replaced.')) return;
      b.disabled = true;
      const r = await A.call('setRuleDates', { rule_id: x.rule_id, reset_season_value: true });
      b.disabled = false;
      if (!r.ok) return toast(errMsg(r.error));
      toast(r.data.season_value_reset ? 'Season value recalculated' + (r.data.season_value_cents !== undefined && r.data.season_value_cents !== '' ? ': ' + money(r.data.season_value_cents) : '') : 'Season value unchanged');
      A.forceFresh(); box.hidden = true; o.reload();
    }, 'btn-ghost', { id: 'rd-recalc-' + x.rule_id });
    return b;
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
      A.forceFresh();
      // pass 22b (S2): a prepaid season's invoice is not re-priced by a date change; the server says what to fix by hand. Keep it on screen.
      // pass 24 (Codex 12-08e R10): a season value set by hand is left alone (season_value_note): offer "Recalculate season value" (one confirm)
      // -> setRuleDates {rule_id, reset_season_value: true} -> season_value_reset (+ season_value_cents).
      if (r.data.prepay_note || r.data.season_value_note) return fill(box,
        r.data.prepay_note ? el('p', { class: 'note', id: 'rd-prepay-' + x.rule_id, role: 'status' }, 'Dates saved. ' + r.data.prepay_note) : null,
        r.data.season_value_note ? [el('p', { class: 'note', id: 'rd-season-' + x.rule_id, role: 'status' }, (r.data.prepay_note ? '' : 'Dates saved. ') + r.data.season_value_note),
          recalcBtn(x, box, o)] : null,
        btn('OK', () => { box.hidden = true; o.reload(); }, 'btn-primary', { id: 'rd-ok-' + x.rule_id }));
      box.hidden = true; o.reload();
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
      const send = async extra => {
        const r = await A.call('createRule', Object.assign({}, args, extra || {}));
        save.disabled = false;
        // pass 22b (S3): the same job already exists -> say which, and only an explicit "Add anyway" sends allow_duplicate
        if (!r.ok && r.error && r.error.code === 'duplicate') {
          const again = btn('Add anyway', async () => { again.disabled = true; save.disabled = true; await send({ allow_duplicate: true }); }, 'btn-amber', { id: 'rj-anyway' });
          return fill(msg, el('p', { class: 'error', role: 'alert', id: 'rj-dup' }, errMsg(r.error)), el('p', { class: 'muted small' }, 'Adding it again makes a second job, second visits and second billing.'), again);
        }
        if (!r.ok) return fill(msg, errBox(r.error));
        toast('Recurring job added · ' + (Number(r.data.visits_created) || 0) + ' visit(s) on the schedule');
        panel.hidden = true; A.forceFresh(); o.reload();
      };
      await send();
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
        el('td', {}, el('strong', {}, x.title || x.rule_id), el('div', { class: 'muted small' }, [x.client_name, x.property_label].filter(Boolean).join(' · ')),
          x.prepay_note && !x.skipped_reason ? el('div', { class: 'note small sea-prepay', 'data-rule': x.rule_id }, x.prepay_note) : null),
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
      // pass 22b (S7): Apply changes only the rules the preview showed, each only if its end is still what the preview saw
      const expect = (d.rules || []).filter(x => !x.skipped_reason).map(x => ({ rule_id: x.rule_id, from_to: x.from_to || '' }));
      const res = await A.call('seasonAdjust', Object.assign({}, args, { dry_run: false, expect }));
      apply.disabled = false;
      if (!res.ok) return fill(msg, errBox(res.error));
      A.forceFresh();
      if (res.data.stale) return staleResult(host, res.data, args, opts, idp);
      if (opts && opts.onApplied) opts.onApplied(res.data, args);
    }, 'btn-primary', { id: idp + '-apply' }) : null;
    fill(host, el('p', { class: 'note', id: idp + '-totals', role: 'status' }, 'Preview (nothing changed yet): ' + totalsText(d)), previewTable(d, idp), msg,
      apply || el('p', { class: 'muted small', id: idp + '-noapply' }, 'Nothing to apply: change the filter or the dates.'));
    return d;
  }

  /** pass 22b (S7): some rules changed between Preview and Apply: what was applied, what was skipped, and Preview again. */
  function staleResult(host, data, args, opts, idp) {
    const done = (data.rules || []).filter(x => !x.skipped_reason), skipped = (data.rules || []).filter(x => x.skipped_reason);
    const name = x => (x.title || x.rule_id) + (x.client_name ? ' · ' + x.client_name : '');
    fill(host, el('div', { class: 'card', id: idp + '-stale', role: 'alert' },
      el('strong', {}, 'Some jobs changed since the preview'),
      el('p', { class: 'small' }, done.length ? 'Applied to ' + done.length + ' rule' + (done.length === 1 ? '' : 's') + ':' : 'Nothing was applied.'),
      done.length ? el('ul', { class: 'plain small', id: idp + '-stale-done' }, done.map(x => el('li', { 'data-rule': x.rule_id }, name(x) + ': ends ' + endText(x.from_to) + ' → ' + endText(x.to_to),
        x.prepay_note ? el('div', { class: 'note small sea-prepay' }, x.prepay_note) : null))) : null,
      skipped.length ? [el('p', { class: 'small' }, 'Skipped:'), el('ul', { class: 'plain small', id: idp + '-stale-skipped' }, skipped.map(x => el('li', { 'data-rule': x.rule_id }, name(x) + ': ' + x.skipped_reason)))] : null,
      btn('Preview again', () => seasonPreview(host, args, opts), 'btn-primary', { id: idp + '-again' })));
    const card = document.getElementById(idp + '-stale'); if (card && card.scrollIntoView) card.scrollIntoView({ block: 'center' });
    if (done.length) appliedToast(data, opts && opts.afterUndo);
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
  // pass 22b (S4): the undo reply may carry skipped:[{rule_id, reason}] (e.g. the old end is now before the start, or the rule changed again)
  function undoSummary(data, r) {
    const changed = (data.rules || []).filter(x => !x.skipped_reason), sk = Array.isArray(r.data && r.data.skipped) ? r.data.skipped : [];
    const title = id => { const x = (data.rules || []).find(y => y.rule_id === id); return x ? x.title || id : id; };
    const n = Math.max(0, changed.length - sk.length);
    if (!sk.length) return 'Undone: the old end dates are back (' + n + ' rule' + (n === 1 ? '' : 's') + ')';
    return 'Undone: ' + n + ' restored · ' + sk.length + ' skipped: ' + sk.map(x => title(x.rule_id) + ' (' + (x.reason || 'not restored') + ')').join('; ');
  }
  function appliedToast(data, after) {
    actionToast('Season changed: ' + totalsText(data), 'Undo', async () => {
      const r = await undoSeason(data);
      if (!r.ok) return toast('Undo failed: ' + errMsg(r.error));
      const said = undoSummary(data, r);
      toast(said); A.forceFresh(); if (after) after(said);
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
    const idsOf = r => (Array.isArray(r.item_ids) && r.item_ids.length ? r.item_ids : r.item_id ? [r.item_id] : []);   // pass 22b (S10): every line's item
    const used = {}; rules.forEach(r => idsOf(r).forEach(i => { used[i] = 1; }));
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
    // pass 23b (S10): "Name contains" matches the rule's title OR any line's name (listRules match_names), as seasonAdjust does on the server
    const namesOf = r => (Array.isArray(r.match_names) && r.match_names.length ? r.match_names : [r.title]).map(x => String(x || '').toLowerCase());
    const matches = () => { const f = filter(), t = (f.title_contains || '').toLowerCase();
      return rules.filter(r => (!f.item_id || idsOf(r).indexOf(f.item_id) >= 0) && (!f.crew || r.crew === f.crew) && (!t || namesOf(r).some(n => n.indexOf(t) >= 0))); };
    function changed() {
      const w = Math.round(Number(weeks.value) || 0);
      Object.assign(st, { item_id: item.value, crew: crew.value, title: title.value.trim(), weeks: w || 2, date: date.value });
      U.store.set('season', JSON.stringify(st));
      say.textContent = (w > 0 ? w + ' week' + (w === 1 ? '' : 's') + ' longer' : w < 0 ? (-w) + ' week' + (w === -1 ? '' : 's') + ' shorter' : '');
      const m = matches(), open = m.filter(r => !r.effective_to).length;
      fill(matchOut, el('p', { class: 'small' }, el('strong', {}, String(m.length)), ' rule' + (m.length === 1 ? '' : 's') + ' match' + (m.length === 1 ? 'es' : '') +
          (open && st.mode === 'weeks' ? ' · ' + open + ' open-ended (skipped for ± weeks: give an end date)' : '')),
        m.length ? el('ul', { class: 'plain small sea-list' }, m.slice(0, 8).map(r => el('li', { 'data-rule': r.rule_id }, el('strong', {}, r.title), ' · ', ruleLine(r),
          r.starts_later || (r.effective_from && r.effective_from > today()) ? [' ', el('span', { class: 'chip sea-later' }, 'starts ' + nice(r.effective_from))] : null,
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
      const afterUndo = said => fill(result, el('p', { class: 'note', id: 'sea-undo-result', role: 'status' }, said));
      await seasonPreview(out, a, { idp: 'sea', afterUndo, onApplied: data => {
        fill(out);
        fill(result, el('div', { class: 'card', id: 'sea-done' }, el('strong', {}, 'Done: ' + totalsText(data)), previewTable(data, 'sea-done')));
        appliedToast(data, afterUndo);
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

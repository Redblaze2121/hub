/* owner.js — Owner/Office screens (spec 7 as decided by Justin on 2026-11-28):
 *   Schedule (Day / Week / Month, crew filter, Rain day, Add visit, Add task) -> Visit detail (client and property links,
 *   lines, photos/notes, timeline; Move, Skip, Link to agreement, Open in Maps)
 *   Clients -> client page -> Property page (drill-in, not a top-level section)
 *   Estimates (status filter) -> Estimate editor (tier, lines, terms, Save / Send / Activate / Cancel, timeline)
 *   Invoices and Approvals (placeholders until billing, session 4), Settings (Owner only).
 * Estimates, visits and invoices are separate objects with optional links that can be set at any time.
 * Office sees no prices on visits (the server strips them too). */
(function () {
  'use strict';
  const U = window.WWHApp, { A, CREWS, SKIP_REASONS, el, btn, link, ext, chip, toast, screen, fmtWhen, addr, fullAddr, mapsUrl, stopMaps, errMsg, money, ymdAdd, dow, kv, store } = U;
  const isOwner = () => U.me().role === 'Owner';
  const KINDS = ['Recurring', 'OneOff', 'Robot', 'Commercial'];
  const KIND_LABEL = { Recurring: 'Recurring service', OneOff: 'One-off job', Robot: 'Robot rental', Commercial: 'Commercial' };
  const AG_STATUSES = ['Draft', 'Sent', 'Viewed', 'Accepted', 'Signed', 'Active', 'Declined', 'Expired'];
  const CADENCES = ['', 'weekly', 'biweekly', 'monthly', 'once'];
  const today = () => U.me().today;
  const cents = s => { const t = String(s || '').replace(/[$,\s]/g, ''); if (t === '') return ''; const n = Number(t); return isFinite(n) ? Math.round(n * 100) : NaN; };
  const dollars = c => (c === '' || c === undefined || c === null ? '' : (Number(c) / 100).toFixed(2));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const sel = (id, opts, value, extra) => el('select', Object.assign({ id }, extra || {}), opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const field = (label, input) => [el('label', { for: input.id }, label), input];
  // replaceChildren() does not flatten arrays (field() returns two nodes), so every fill goes through here.
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  let quoteOpts = null;
  async function options() { if (quoteOpts) return quoteOpts; const r = await A.call('quoteOptions'); if (r.ok) quoteOpts = r.data; return quoteOpts; }

  /* ======================= Schedule ======================= */

  const mondayOf = d => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return ymdAdd(d, -((w + 6) % 7)); };
  const monthName = d => new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const nice = d => dow(d) + ' ' + new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const isTask = v => v.kind === 'Task';

  function visitRow(s, n) {
    const v = s.visit, task = isTask(v);
    return el('li', { class: 'stop-row' + (task ? ' stop-task' : '') },
      el('a', { class: 'stop', href: '#/visit/' + encodeURIComponent(v.visit_id) },
        el('span', { class: 'num' }, String(n)),
        el('span', { class: 'stop-main' }, el('strong', {}, task ? (v.title || 'Task') : (s.client_name || '')),
          el('span', { class: 'muted' }, task ? 'Task · ' + (v.crew || '') + (v.est_minutes ? ' · ' + v.est_minutes + ' min' : '') : addr(s.property) + (v.title ? ' · ' + v.title : '')),
          v.kind === 'Makeup' ? el('span', { class: 'muted' }, 'Rain makeup') : null,
          v.skip_reason ? el('span', { class: 'muted' }, 'Reason: ' + v.skip_reason) : null),
        chip(v.status)),
      stopMaps(s) ? ext('Maps', stopMaps(s), 'btn btn-ghost btn-maps') : null);
  }

  function rainPanel(panel, date, reload) {
    const d = el('input', { id: 'rain-date', type: 'date', value: date, required: true });
    const c = sel('rain-crew', [['', 'All crews']].concat(CREWS), '');
    const go = btn('Mark rain day', async () => {
      if (!d.value) return;
      const who = c.value || 'all crews';
      if (!confirm('Rain day ' + d.value + ' for ' + who + '?\n\nEvery planned or started stop that day becomes Skipped (Rain) and gets a makeup visit on the next work day.')) return;
      go.disabled = true;
      const r = await A.call('rainDay', c.value ? { date: d.value, crew: c.value } : { date: d.value });
      go.disabled = false;
      if (!r.ok) { toast(errMsg(r.error)); return; }
      panel.hidden = true;
      toast(r.data.skipped + ' stop(s) skipped · ' + r.data.makeups.length + ' makeup(s)' + (r.data.held.length ? ' · ' + r.data.held.length + ' held' : ''));
      reload();
    }, 'btn-amber');
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Rain day'), field('Date', d), field('Crew', c), el('div', { class: 'grid2' }, go, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    d.focus();
  }

  function taskPanel(panel, date, crew, reload) {
    const t = el('input', { id: 'task-title', type: 'text', maxlength: '200', placeholder: 'e.g. Sharpen blades' });
    const d = el('input', { id: 'task-date', type: 'date', value: date });
    const c = sel('task-crew', CREWS, crew || 'Maintenance');
    const m = el('input', { id: 'task-min', type: 'number', min: '0', step: '5', inputmode: 'numeric' });
    const n = el('textarea', { id: 'task-notes', rows: '2', maxlength: '1000' });
    const out = el('div', {});
    const go = btn('Add task', async () => {
      if (!t.value.trim()) { fill(out, el('p', { class: 'error' }, 'Give the task a title.')); t.focus(); return; }
      go.disabled = true;
      const r = await A.call('addTask', { title: t.value.trim(), date: d.value, crew: c.value, est_minutes: m.value ? Number(m.value) : '', notes: n.value.trim() });
      go.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      panel.hidden = true; toast('Task added for ' + c.value); reload();
    }, 'btn-primary');
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Add task (no client, no charge)'), field('Title', t), field('Date', d), field('Crew', c), field('Minutes (optional)', m), field('Notes for the crew', n),
      out, el('div', { class: 'grid2' }, go, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    t.focus();
  }

  // Client search -> property -> title/date/crew (+ price for Owner, + agreement link). preset: {client_id, property_id, agreement_id, title}
  function clientPicker(onPick, label) {
    const q = el('input', { id: 'pick-q', type: 'search', placeholder: 'Client name, phone or email', autocomplete: 'off' }), list = el('div', {});
    let t = null, seq = 0;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
      const my = ++seq, v = q.value.trim();
      if (!v) return fill(list);
      const r = await A.call('listClients', { q: v, limit: 8 });
      if (my !== seq) return;
      if (!r.ok) return fill(list, errBox(r.error));
      fill(list, el('ul', { class: 'plain picks' }, r.data.clients.map(c => el('li', {}, btn(c.display_name + (c.billing_city ? ' · ' + c.billing_city : ''), () => onPick(c), 'btn-ghost btn-pick')))));
    }, 250); });
    return [el('label', { for: 'pick-q' }, label || 'Client'), q, list];
  }

  function visitPanel(panel, date, reload, preset) {
    preset = preset || {};
    const out = el('div', {}), body = el('div', {});
    const close = btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost');
    async function withClient(clientId, name) {
      fill(body, el('p', { class: 'muted' }, 'Loading ' + (name || clientId) + '…'));
      const r = await A.call('getClient', { client_id: clientId });
      if (!r.ok) return fill(body, errBox(r.error));
      const props = r.data.properties || [], ags = (r.data.agreements || []).filter(g => ['Accepted', 'Signed', 'Active', 'Draft', 'Sent', 'Viewed'].indexOf(g.status) >= 0);
      if (!props.length) return fill(body, el('p', { class: 'error' }, 'This client has no property yet.'));
      const p = sel('v-prop', props.map(x => [x.property_id, (x.label ? x.label + ' · ' : '') + addr(x)]), preset.property_id || props[0].property_id);
      const ti = el('input', { id: 'v-title', type: 'text', maxlength: '200', value: preset.title || '' });
      const d = el('input', { id: 'v-date', type: 'date', value: date });
      const c = sel('v-crew', [['', 'Property crew']].concat(CREWS), '');
      const pr = el('input', { id: 'v-price', type: 'text', inputmode: 'decimal', placeholder: '0.00' });
      const ag = sel('v-ag', [['', 'No agreement']].concat(ags.map(g => [g.agreement_id, g.agreement_id + ' · ' + (KIND_LABEL[g.kind] || g.kind) + ' · ' + g.status])), preset.agreement_id || '');
      const go = btn('Add visit', async () => {
        if (!ti.value.trim()) { fill(out, el('p', { class: 'error' }, 'Give the visit a title.')); ti.focus(); return; }
        const args = { property_id: p.value, date: d.value, title: ti.value.trim() };
        if (c.value) args.crew = c.value;
        if (ag.value) args.agreement_id = ag.value;
        if (isOwner() && pr.value.trim()) { const v = cents(pr.value); if (isNaN(v)) { fill(out, el('p', { class: 'error' }, 'Price is not a number.')); return; } args.price_cents = v; }
        go.disabled = true;
        const res = await A.call('addVisit', args);
        go.disabled = false;
        if (!res.ok) return fill(out, errBox(res.error));
        panel.hidden = true; toast('Visit added'); location.hash = '#/visit/' + encodeURIComponent(res.data.visit.visit_id);
        if (reload) reload();
      }, 'btn-primary');
      fill(body, el('p', {}, el('strong', {}, r.data.client.display_name)), field('Property', p), field('Title', ti), field('Date', d), field('Crew', c),
        isOwner() ? field('Price (optional, $)', pr) : null, field('Agreement (optional)', ag), out, el('div', { class: 'grid2' }, go, close));
      ti.focus();
    }
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Add visit'), body);
    if (preset.client_id) withClient(preset.client_id);
    else fill(body, ...clientPicker(c => withClient(c.client_id, c.display_name)), close);
  }

  function scheduleArgs(args) {
    let [mode, date] = args;
    if (/^\d{4}-\d{2}-\d{2}$/.test(mode || '')) { date = mode; mode = 'day'; }
    if (['day', 'week', 'month'].indexOf(mode) < 0) mode = store.get('schedMode') || 'day';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) date = today();
    return { mode, date };
  }

  async function schedule(args) {
    const { mode, date } = scheduleArgs(args);
    store.set('schedMode', mode);
    const crew = store.get('crewFilter'), reload = () => schedule([mode, date]);
    const go = (m, d) => '#/schedule/' + m + '/' + d;
    const step = mode === 'day' ? 1 : mode === 'week' ? 7 : 0;
    const prevD = step ? ymdAdd(date, -step) : ymdAdd(date.slice(0, 8) + '01', -1).slice(0, 8) + '01', nextD = step ? ymdAdd(date, step) : ymdAdd(date.slice(0, 8) + '28', 7).slice(0, 8) + '01';
    const panel = el('div', { class: 'panel', hidden: true });
    const crewSel = sel('crew-filter', [['', 'All crews']].concat(CREWS), crew, { onchange: e => { store.set('crewFilter', e.target.value); reload(); } });
    const top = [
      el('div', { class: 'seg seg3', role: 'group', 'aria-label': 'View' }, ['day', 'week', 'month'].map(m =>
        el('a', { href: go(m, date), class: 'btn btn-toggle' + (m === mode ? ' on' : ''), 'aria-current': m === mode ? 'true' : false }, m[0].toUpperCase() + m.slice(1)))),
      el('div', { class: 'row between' }, el('a', { href: go(mode, prevD), class: 'btn btn-ghost btn-sm', 'aria-label': 'Previous ' + mode }, '‹'),
        el('strong', { class: 'sched-title' }, mode === 'day' ? nice(date) : mode === 'week' ? 'Week of ' + nice(mondayOf(date)) : monthName(date)),
        el('a', { href: go(mode, nextD), class: 'btn btn-ghost btn-sm', 'aria-label': 'Next ' + mode }, '›')),
      el('div', { class: 'grid2 tight' }, el('div', {}, el('label', { for: 'crew-filter', class: 'visually-hidden' }, 'Crew'), crewSel),
        link('Today', go(mode, today()), 'btn btn-ghost')),
      el('div', { class: 'grid3' }, btn('Rain day…', () => rainPanel(panel, date, reload), 'btn-amber'), btn('Add visit…', () => visitPanel(panel, date, reload), 'btn-primary'),
        btn('Add task…', () => taskPanel(panel, date, crew, reload), 'btn-sage')),
      panel];
    screen('Schedule', top, el('p', { class: 'muted' }, 'Loading…'));
    let from = date, to = date;
    if (mode === 'week') { from = mondayOf(date); to = ymdAdd(from, 6); }
    if (mode === 'month') { from = mondayOf(date.slice(0, 8) + '01'); to = ymdAdd(from, 41); }
    const r = await A.call('getSchedule', { from, to });
    if (!r.ok) return screen('Schedule', top, errBox(r.error), btn('Try again', reload, 'btn-primary'));
    const stops = r.data.stops.filter(s => !crew || s.visit.crew === crew);
    const byDay = {};
    stops.forEach(s => { (byDay[s.visit.date] = byDay[s.visit.date] || []).push(s); });
    const count = st => stops.filter(s => s.visit.status === st).length;
    let body;
    if (mode === 'day') {
      const groups = {};
      stops.forEach(s => { const k = s.visit.crew || 'Unassigned'; (groups[k] = groups[k] || []).push(s); });
      body = [el('p', { class: 'muted' }, stops.length + ' stops · ' + count('Done') + ' done · ' + count('Skipped') + ' skipped'),
        Object.keys(groups).sort().map(k => el('section', {}, el('h2', {}, k + ' (' + groups[k].length + ')'),
          el('ul', { class: 'stops' }, groups[k].map((s, i) => visitRow(s, s.visit.route_order || i + 1))))),
        stops.length ? null : el('p', { class: 'muted' }, 'Nothing on this day.')];
    } else if (mode === 'week') {
      const days = []; for (let d = from; d <= to; d = ymdAdd(d, 1)) days.push(d);
      body = days.map(d => el('section', { class: 'week-day' }, el('h2', {}, link(nice(d) + ' (' + (byDay[d] || []).length + ')', go('day', d))),
        (byDay[d] || []).length ? el('ul', { class: 'stops' }, byDay[d].map((s, i) => visitRow(s, i + 1))) : el('p', { class: 'muted small' }, 'Nothing planned.')));
    } else {
      const month = date.slice(0, 7), cells = [];
      for (let d = from; d <= to; d = ymdAdd(d, 1)) {
        const list = byDay[d] || [], sk = list.filter(s => s.visit.status === 'Skipped').length, dn = list.filter(s => s.visit.status === 'Done').length;
        cells.push(el('a', { class: 'mday' + (d.slice(0, 7) !== month ? ' mday-out' : '') + (d === today() ? ' mday-today' : ''), href: go('day', d),
          'aria-label': nice(d) + ': ' + list.length + ' stops' + (dn ? ', ' + dn + ' done' : '') + (sk ? ', ' + sk + ' skipped' : '') },
          el('span', { class: 'mday-n' }, String(Number(d.slice(8)))), el('span', { class: 'mday-c' }, list.length ? String(list.length) : '·'),
          sk ? el('span', { class: 'mday-s' }, sk + ' skip') : null));
      }
      body = [el('div', { class: 'month-head' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => el('span', {}, x))), el('div', { class: 'month', role: 'list' }, cells)];
    }
    screen('Schedule', top, body);
  }

  /* ======================= Visit detail ======================= */

  const EVENT_LABEL = { visit_start: 'Started', visit_done: 'Done', visit_skip: 'Skipped', note: 'Note', admin_correction: 'Office change', moved: 'Moved', im_here: 'Arrived' };

  async function visitDetail(args) {
    const id = args[0] || '';
    screen('Visit', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getVisit', { visit_id: id });
    if (!r.ok) return screen('Visit', errBox(r.error), link('‹ Schedule', '#/schedule', 'btn btn-ghost'));
    const d = r.data, v = d.visit, p = d.property, task = isTask(v), panel = el('div', { class: 'panel', hidden: true }), reload = () => visitDetail([id]);
    const out = el('div', {});
    const closeBtn = () => btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost');
    const canMove = v.status === 'Planned' || v.status === 'Moved', canSkip = ['Planned', 'Moved', 'InProgress'].indexOf(v.status) >= 0;
    const move = () => {
      const di = el('input', { id: 'move-date', type: 'date', value: v.date });
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Move to'), field('New date', di), out, el('div', { class: 'grid2' }, btn('Move', async () => {
        const res = await A.call('moveVisit', { visit_id: v.visit_id, date: di.value });
        if (!res.ok) return fill(out, errBox(res.error));
        toast('Moved to ' + di.value); reload();
      }, 'btn-primary'), closeBtn()));
      di.focus();
    };
    const skip = () => {
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Skip — why?'), el('div', { class: 'grid2' }, SKIP_REASONS.map(([k, label]) => btn(label, async () => {
        const res = await A.call('skipVisit', { visit_id: v.visit_id, reason: k });
        if (!res.ok) return fill(out, errBox(res.error));
        toast('Skipped: ' + label); reload();
      }, 'btn-amber'))), out, closeBtn());
    };
    const linkAg = () => {
      const s = sel('link-ag', [['', 'No agreement']].concat(d.client_agreements.map(g => [g.agreement_id, g.agreement_id + ' · ' + (KIND_LABEL[g.kind] || g.kind) + ' · ' + g.status])), v.agreement_id || '');
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Link to agreement'), field('Agreement', s), out, el('div', { class: 'grid2' }, btn('Save link', async () => {
        const res = await A.call('setVisitAgreement', { visit_id: v.visit_id, agreement_id: s.value });
        if (!res.ok) return fill(out, errBox(res.error));
        toast(s.value ? 'Linked to ' + s.value : 'Link removed'); reload();
      }, 'btn-primary'), closeBtn()));
    };
    const tl = d.timeline || [];
    screen(v.title || (task ? 'Task' : 'Visit'),
      el('div', { class: 'row between' }, chip(v.status), el('span', { class: 'muted' }, (task ? 'Task' : v.kind) + ' · ' + v.visit_id)),
      el('div', { class: 'card' },
        task ? kv('Client', 'None (task)') : kv('Client', v.client_id ? link(d.client_name || v.client_id, '#/client/' + encodeURIComponent(v.client_id)) : '—'),
        p ? kv('Property', link(addr(p) || p.property_id, '#/property/' + encodeURIComponent(p.property_id))) : null,
        kv('Date', nice(v.date) + (v.original_date && v.original_date !== v.date ? ' (was ' + v.original_date + ')' : '')),
        kv('Crew', [v.crew, v.assigned_ids].filter(Boolean).join(' · ')),
        v.est_minutes ? kv('Planned', v.est_minutes + ' min') : null,
        v.skip_reason ? kv('Skip reason', v.skip_reason) : null,
        v.started_at ? kv('Started', fmtWhen(v.started_at)) : null, v.done_at ? kv('Done', fmtWhen(v.done_at)) : null,
        isOwner() && !task && v.price_cents !== '' && v.price_cents !== undefined ? kv('Price', money(v.price_cents)) : null,
        d.rule ? kv('Rule', d.rule.title + ' · ' + d.rule.frequency) : null,
        kv('Agreement', d.agreement ? link(d.agreement.agreement_id + ' · ' + (KIND_LABEL[d.agreement.kind] || d.agreement.kind) + ' · ' + d.agreement.status, '#/estimate/' + encodeURIComponent(d.agreement.agreement_id)) : (task ? '—' : 'None')),
        v.invoice_id ? kv('Invoice', v.invoice_id) : null),
      v.notes ? el('div', { class: 'note' }, v.notes) : null,
      el('div', { class: 'grid2' },
        btn('Move…', move, 'btn-ghost', { disabled: !canMove }), btn('Skip…', skip, 'btn-amber', { disabled: !canSkip }),
        task ? null : btn('Link to agreement…', linkAg, 'btn-ghost'),
        d.maps_url ? ext('Open in Maps', d.maps_url, 'btn btn-ghost') : null),
      panel,
      task ? null : [el('h2', {}, d.lines_are === 'done' ? 'Lines (as done)' : 'Lines (planned)'),
        d.lines.length ? el('ul', { class: 'plain' }, d.lines.map(l => el('li', { class: 'row between' }, el('span', {}, l.name + (Number(l.qty) !== 1 ? ' × ' + l.qty : '')),
          isOwner() && l.unit_cents !== undefined ? el('span', {}, money(l.amount_cents !== undefined ? l.amount_cents : Math.round(l.unit_cents * (l.qty || 1)))) : null)))
          : el('p', { class: 'muted' }, 'No lines yet.')],
      el('h2', {}, 'Photos and notes'),
      d.media.length ? el('ul', { class: 'plain' }, d.media.map(m => el('li', {}, el('strong', {}, m.kind), ' · ', fmtWhen(m.taken_at), m.text ? ' · ' + m.text : '',
        m.drive_url ? [' · ', ext('Open photo', m.drive_url)] : null))) : el('p', { class: 'muted' }, 'None yet.'),
      el('h2', {}, 'Timeline'),
      tl.length ? el('ul', { class: 'plain' }, tl.map(e => el('li', {}, el('strong', {}, EVENT_LABEL[e.type] || e.type), ' · ', fmtWhen(e.at), e.by ? ' · ' + e.by : '',
        e.reason ? ' · ' + e.reason : '', e.text ? ' · ' + e.text : ''))) : el('p', { class: 'muted' }, 'No crew activity yet.'),
      link('‹ Schedule', '#/schedule/day/' + v.date, 'btn btn-ghost'));
  }

  /* ======================= Clients ======================= */

  async function clients() {
    const q = el('input', { id: 'q', type: 'search', placeholder: 'Name, phone or email', autocomplete: 'off' }), out = el('div', {});
    let t = null, seq = 0;
    const run = async () => {
      const my = ++seq; fill(out, el('p', { class: 'muted' }, 'Searching…'));
      const r = await A.call('listClients', { q: q.value.trim(), limit: 50 });
      if (my !== seq) return;
      if (!r.ok) return fill(out, errBox(r.error));
      fill(out, el('p', { class: 'muted' }, r.data.total + ' found'), el('ul', { class: 'stops' }, r.data.clients.map(c => el('li', {},
        el('a', { class: 'stop', href: '#/client/' + encodeURIComponent(c.client_id) }, el('span', { class: 'stop-main' }, el('strong', {}, c.display_name),
          el('span', { class: 'muted' }, [c.billing_city, c.phone].filter(Boolean).join(' · '))), chip(c.status))))));
    };
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 300); });
    screen('Clients', el('label', { for: 'q' }, 'Search'), q, out);
    run();
  }

  const ruleLine = r => [r.frequency + (r.interval_days ? ' (' + r.interval_days + ' d)' : ''), r.weekday, r.crew].filter(Boolean).join(' · ');
  const visitList = vs => (vs && vs.length ? el('ul', { class: 'plain' }, vs.map(v => el('li', {}, el('a', { href: '#/visit/' + encodeURIComponent(v.visit_id), class: 'row between' },
    el('span', {}, nice(v.date) + ' · ' + (v.title || v.kind)), chip(v.status))))) : el('p', { class: 'muted' }, 'None.'));
  const agList = ags => (ags && ags.length ? el('ul', { class: 'plain' }, ags.map(g => el('li', {}, el('a', { href: '#/estimate/' + encodeURIComponent(g.agreement_id), class: 'row between' },
    el('span', {}, g.agreement_id + ' · ' + (KIND_LABEL[g.kind] || g.kind) + (g.address ? ' · ' + g.address : '') + ' · ' + money(g.subtotal_cents)), chip(g.status))))) : el('p', { class: 'muted' }, 'None yet.'));

  async function clientPage(args) {
    const id = args[0] || '';
    screen('Client', el('p', { class: 'muted' }, 'Loading…'));
    const [r, rr] = await Promise.all([A.call('getClient', { client_id: id }), A.call('listRules', { client_id: id })]);
    if (!r.ok) return screen('Client', errBox(r.error), link('‹ Clients', '#/clients', 'btn btn-ghost'));
    const c = r.data.client || {}, owner = isOwner(), rules = rr.ok ? rr.data.rules : [], inv = r.data.open_invoices || [], props = r.data.properties || [];
    const propName = pid => { const p = props.find(x => x.property_id === pid); return p ? addr(p) : pid; };
    screen(c.display_name || id, chip(c.status),
      el('div', { class: 'card' }, c.phone ? el('a', { href: 'tel:' + String(c.phone).replace(/[^\d+]/g, ''), class: 'btn btn-ghost' }, 'Call ' + c.phone) : null,
        kv('Email', c.billing_email), kv('Billing address', [c.billing_address1, c.billing_city].filter(Boolean).join(', ')), kv('Payment terms', c.payment_terms),
        kv('Invoices by', c.delivery), c.tax_exempt ? kv('Tax', 'Exempt') : null,
        owner ? kv('Usual invoice', money(c.usual_invoice_cents)) : null, owner ? kv('Private note', c.private_note) : null),
      link('New estimate', '#/estimate/new/' + encodeURIComponent(id), 'btn btn-primary'),
      el('h2', {}, 'Contacts'), el('ul', { class: 'plain' }, (r.data.contacts || []).map(k => el('li', {}, (k.name || '') + (k.role ? ' (' + k.role + ')' : '') + (k.phone ? ' · ' + k.phone : '') + (k.email ? ' · ' + k.email : '')))),
      el('h2', {}, 'Properties'), props.length ? el('ul', { class: 'stops' }, props.map(p => el('li', {}, el('a', { class: 'stop', href: '#/property/' + encodeURIComponent(p.property_id) },
        el('span', { class: 'stop-main' }, el('strong', {}, (p.label ? p.label + ' · ' : '') + addr(p)), el('span', { class: 'muted' }, [p.crew, p.route_day].filter(Boolean).join(' · '))), el('span', { 'aria-hidden': 'true' }, '›')))))
        : el('p', { class: 'muted' }, 'No properties.'),
      el('h2', {}, 'Estimates and agreements'), agList(r.data.agreements),
      el('h2', {}, 'Open invoices'), inv.length ? el('ul', { class: 'plain' }, inv.map(i => el('li', {}, el('div', { class: 'row between' },
        el('strong', {}, i.invoice_num ? '#' + i.invoice_num : (i.yb_invoice_num ? 'Yardbook #' + i.yb_invoice_num : i.invoice_id)), el('span', {}, money(i.amount_due_cents !== '' ? i.amount_due_cents : i.total_cents))),
        el('div', { class: 'muted small' }, i.status + (i.due_date ? ' · due ' + i.due_date : '') + (i.hold_reason ? ' · ' + i.hold_reason : '')))))
        : el('p', { class: 'muted' }, 'None open.'),
      el('h2', {}, 'Upcoming visits'), visitList(r.data.visits_upcoming),
      el('h2', {}, 'Recent visits'), visitList(r.data.visits_recent),
      el('h2', {}, 'Recurring rules'), !rr.ok ? errBox(rr.error) : rules.length ? el('ul', { class: 'plain' }, rules.map(x => el('li', {},
        el('div', { class: 'row between' }, el('strong', {}, x.title), chip(x.status === 'Active' ? 'Active' : 'Ended')),
        el('div', { class: 'muted' }, ruleLine(x)), el('div', { class: 'muted small' }, propName(x.property_id) + ' · from ' + x.effective_from + (x.effective_to ? ' to ' + x.effective_to : '') +
          (x.superseded_by ? ' · then ' + x.superseded_by : '')))))
        : el('p', { class: 'muted' }, 'No rules.'),
      link('‹ Clients', '#/clients', 'btn btn-ghost'));
  }

  async function propertyPage(args) {
    const id = args[0] || '';
    screen('Property', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getProperty', { property_id: id });
    if (!r.ok) return screen('Property', errBox(r.error), link('‹ Clients', '#/clients', 'btn btn-ghost'));
    const p = r.data.property, c = r.data.client;
    screen(addr(p) || id, c ? el('p', {}, 'Client: ', link(c.display_name, '#/client/' + encodeURIComponent(c.client_id))) : null,
      el('p', { class: 'muted' }, fullAddr(p)),
      r.data.maps_url ? ext('Open in Maps', r.data.maps_url, 'btn btn-ghost') : null,
      el('div', { class: 'card' }, kv('Access notes', p.access_notes), kv('Turf', p.turf_sqft ? p.turf_sqft + ' sq ft' : 'not measured'), kv('Beds', p.bed_notes || '—'),
        kv('Crew', p.crew), kv('Route day', p.route_day), kv('Status', p.status)),
      el('div', { class: 'grid2' }, el('button', { type: 'button', class: 'btn btn-ghost', disabled: true, title: 'Measuring on the satellite map is coming soon', 'aria-describedby': 'measure-note' }, 'Measure'),
        link('New estimate', '#/estimate/new/' + encodeURIComponent(p.client_id) + '/' + encodeURIComponent(p.property_id), 'btn btn-primary')),
      el('p', { class: 'muted small', id: 'measure-note' }, 'Measure: coming soon.'),
      el('h2', {}, 'Rules'), r.data.rules.length ? el('ul', { class: 'plain' }, r.data.rules.map(x => el('li', {}, el('div', { class: 'row between' }, el('strong', {}, x.title), chip(x.status === 'Active' ? 'Active' : 'Ended')),
        el('div', { class: 'muted' }, ruleLine(x) + ' · from ' + x.effective_from + (x.effective_to ? ' to ' + x.effective_to : ''))))) : el('p', { class: 'muted' }, 'No rules.'),
      el('h2', {}, 'Upcoming visits'), visitList(r.data.visits_upcoming),
      el('h2', {}, 'Estimates and agreements'), agList(r.data.agreements),
      el('h2', {}, 'Recent photos'), r.data.photos.length ? el('ul', { class: 'plain' }, r.data.photos.map(m => el('li', {}, fmtWhen(m.taken_at) + (m.text ? ' · ' + m.text : '') + ' · ',
        m.drive_url ? ext('Open photo', m.drive_url) : 'no file'))) : el('p', { class: 'muted' }, 'No photos yet.'),
      c ? link('‹ ' + c.display_name, '#/client/' + encodeURIComponent(c.client_id), 'btn btn-ghost') : null);
  }

  /* ======================= Estimates ======================= */

  async function estimates(args) {
    const status = AG_STATUSES.indexOf(args[0]) >= 0 ? args[0] : '';
    screen('Estimates', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('listAgreements', status ? { status } : {});
    const filters = el('div', { class: 'filters', role: 'group', 'aria-label': 'Status' }, [['', 'All']].concat(AG_STATUSES.map(s => [s, s])).map(([s, t]) =>
      el('a', { href: '#/estimates' + (s ? '/' + s : ''), class: 'btn btn-sm btn-toggle' + (s === status ? ' on' : ''), 'aria-current': s === status ? 'true' : false },
        t + (r.ok && s && r.data.counts[s] ? ' ' + r.data.counts[s] : ''))));
    if (!r.ok) return screen('Estimates', link('New estimate', '#/estimate/new', 'btn btn-primary'), filters, errBox(r.error));
    screen('Estimates', link('New estimate', '#/estimate/new', 'btn btn-primary'), filters,
      el('p', { class: 'muted' }, r.data.total + (status ? ' ' + status.toLowerCase() : '') + ' estimate(s)'),
      el('ul', { class: 'stops' }, r.data.agreements.map(g => el('li', {}, el('a', { class: 'stop', href: '#/estimate/' + encodeURIComponent(g.agreement_id) },
        el('span', { class: 'stop-main' }, el('strong', {}, g.client_name), el('span', { class: 'muted' }, (KIND_LABEL[g.kind] || g.kind) + ' · ' + g.address),
          el('span', { class: 'muted small' }, g.agreement_id + ' · ' + money(g.subtotal_cents) + ' · updated ' + fmtWhen(g.updated_at))), chip(g.status))))));
  }

  // New estimate: client (search or preset) -> property -> kind -> tier -> Create draft.
  async function newEstimate(args) {
    const [clientId, propertyId] = args;
    const o = await options();
    const box = el('div', {}), out = el('div', {});
    screen('New estimate', box);
    async function step2(cid) {
      fill(box, el('p', { class: 'muted' }, 'Loading…'));
      const r = await A.call('getClient', { client_id: cid });
      if (!r.ok) return fill(box, errBox(r.error));
      const props = r.data.properties || [];
      if (!props.length) return fill(box, el('p', { class: 'error' }, 'This client has no property yet. Add one in the sheet first.'));
      const p = sel('ne-prop', props.map(x => [x.property_id, (x.label ? x.label + ' · ' : '') + addr(x)]), propertyId || props[0].property_id);
      const k = sel('ne-kind', KINDS.map(x => [x, KIND_LABEL[x]]), 'Recurring');
      const t = el('select', { id: 'ne-tier' });
      const fillTiers = () => { const want = k.value === 'Robot' ? 'Robot' : 'Standard', ts = (o ? o.tiers : []).filter(x => x.variant === want);
        fill(t, el('option', { value: '' }, 'Custom (no tier)'), ...ts.map(x => el('option', { value: x.tier_id }, x.tier_name))); };
      k.addEventListener('change', fillTiers); fillTiers();
      const go = btn('Create draft', async () => {
        go.disabled = true;
        const res = await A.call('createAgreement', { client_id: cid, property_id: p.value, kind: k.value, tier_id: t.value });
        go.disabled = false;
        if (!res.ok) return fill(out, errBox(res.error));
        if (res.data.warnings && res.data.warnings.length) toast(res.data.warnings.join('; '));
        location.hash = '#/estimate/' + encodeURIComponent(res.data.agreement.agreement_id);
      }, 'btn-primary');
      fill(box, el('p', {}, el('strong', {}, r.data.client.display_name)), field('Property', p), field('Kind', k), field('Tier (loads its lines)', t), out, go,
        link('‹ Estimates', '#/estimates', 'btn btn-ghost'));
    }
    if (clientId) step2(clientId);
    else fill(box, ...clientPicker(c => step2(c.client_id), 'Client'), link('‹ Estimates', '#/estimates', 'btn btn-ghost'));
  }

  function totalsOf(lines, rateBp, exempt) {
    const amt = l => Math.round((Number(l.price_cents) || 0) * (Number(l.qty) || 0));
    const sub = lines.reduce((t, l) => t + amt(l), 0), tb = lines.filter(l => l.taxable).reduce((t, l) => t + amt(l), 0);
    const tax = exempt ? 0 : Math.round(tb * rateBp / 10000);
    return { sub, tax, total: sub + tax };
  }

  async function estimateEditor(args) {
    const id = args[0] || '';
    if (id === 'new') return newEstimate(args.slice(1));
    screen('Estimate', el('p', { class: 'muted' }, 'Loading…'));
    const [r, o] = await Promise.all([A.call('getAgreement', { agreement_id: id }), options()]);
    if (!r.ok) return screen('Estimate', errBox(r.error), link('‹ Estimates', '#/estimates', 'btn btn-ghost'));
    const d = r.data, g = d.agreement, can = d.can || {}, rate = (d.totals && d.totals.tax_rate_bp) || (o && o.tax_rate_bp) || 825, exempt = !!(d.totals && d.totals.tax_exempt);
    const reload = () => estimateEditor([id]);
    const msg = el('div', { 'aria-live': 'polite' }), panel = el('div', { class: 'panel', hidden: true });
    let dirty = false;
    const lines = d.lines.map(l => ({ item_id: l.item_id, name: l.name, qty: l.qty === '' ? 1 : l.qty, price_cents: l.price_cents, taxable: l.taxable === true, cadence: l.cadence || '', inclusion: l.inclusion || 'Included' }));
    const totBox = el('div', { class: 'card totals' });
    const drawTotals = () => { const t = totalsOf(lines, rate, exempt);
      fill(totBox, kv('Subtotal', money(t.sub)), kv(exempt ? 'Tax (exempt)' : 'Estimated tax (' + (rate / 100) + '%)', money(t.tax)), kv(g.kind === 'OneOff' || g.kind === 'Robot' ? 'Total' : 'Total per visit', money(t.total))); };
    const mark = () => { dirty = true; drawTotals(); };
    const head = [el('div', { class: 'row between' }, chip(g.status), el('span', { class: 'muted' }, g.agreement_id + ' · ' + (KIND_LABEL[g.kind] || g.kind))),
      el('div', { class: 'card' }, kv('Client', d.client ? link(d.client.display_name, '#/client/' + encodeURIComponent(d.client.client_id)) : g.client_id),
        kv('Property', d.property ? link(addr(d.property), '#/property/' + encodeURIComponent(d.property.property_id)) : g.property_id),
        d.client && d.client.billing_email ? kv('Email', d.client.billing_email) : null,
        g.sent_at ? kv('Sent', fmtWhen(g.sent_at)) : null, g.last_viewed_at ? kv('Last viewed', fmtWhen(g.last_viewed_at)) : null,
        g.accepted_at ? kv('Accepted', fmtWhen(g.accepted_at) + (g.accepter_name ? ' by ' + g.accepter_name : '')) : null,
        g.signed_at ? kv('Signed', fmtWhen(g.signed_at) + ' by ' + g.signer_name) : null,
        g.decline_reason ? kv('Declined because', g.decline_reason) : null,
        d.link_active ? kv('Link', 'active until ' + fmtWhen(g.expires_at)) : null)];

    let body;
    const fields = {};
    if (can.edit) {
      const kinds = KINDS.map(x => [x, KIND_LABEL[x]]);
      fields.kind = sel('ag-kind', kinds, g.kind, { onchange: () => { dirty = true; } });
      const want = g.kind === 'Robot' ? 'Robot' : 'Standard';
      fields.tier = sel('ag-tier', [['', 'Custom (no tier)']].concat((o ? o.tiers : []).filter(x => x.variant === want || x.tier_id === g.tier_id).map(x => [x.tier_id, x.tier_name])), g.tier_id);
      fields.billing = sel('ag-billing', (o ? o.billing_modes : [g.billing_mode]), g.billing_mode, { onchange: () => { dirty = true; } });
      fields.template = sel('ag-template', (o ? o.templates : []).map(t => [t.template_id, t.title + ' (v' + t.version + ')']).concat(o && o.templates.some(t => t.template_id === g.template_id) ? [] : [[g.template_id, g.template_id]]), g.template_id, { onchange: () => { dirty = true; } });
      fields.start = el('input', { id: 'ag-start', type: 'date', value: g.start_date || '', onchange: () => { dirty = true; } });
      fields.valid = el('input', { id: 'ag-valid', type: 'date', value: g.valid_until || '', onchange: () => { dirty = true; } });
      fields.note = el('textarea', { id: 'ag-note', rows: '3', maxlength: '2000', oninput: () => { dirty = true; } }, g.quote_note || '');
      const loadTier = btn('Load tier lines', async () => {
        if (!fields.tier.value) return toast('Pick a tier first');
        if (lines.length && !confirm('Replace all lines with the ' + fields.tier.options[fields.tier.selectedIndex].text + ' tier?')) return;
        const res = await A.call('updateAgreement', { agreement_id: id, patch: { tier_id: fields.tier.value }, load_tier: true });
        if (!res.ok) return fill(msg, errBox(res.error));
        if (res.data.warnings && res.data.warnings.length) toast(res.data.warnings.join('; '));
        reload();
      }, 'btn-ghost btn-sm');
      const linesBox = el('div', {});
      const drawLines = () => {
        fill(linesBox, ...lines.map((l, i) => {
          const name = el('input', { type: 'text', value: l.name, 'aria-label': 'Line ' + (i + 1) + ' name', maxlength: '200', oninput: e => { l.name = e.target.value; mark(); } });
          const qty = el('input', { type: 'number', value: String(l.qty), min: '0', step: 'any', inputmode: 'decimal', 'aria-label': 'Line ' + (i + 1) + ' quantity', oninput: e => { l.qty = Number(e.target.value); mark(); } });
          const price = el('input', { type: 'text', value: dollars(l.price_cents), inputmode: 'decimal', 'aria-label': 'Line ' + (i + 1) + ' unit price in dollars', oninput: e => { const c = cents(e.target.value); l.price_cents = isNaN(c) || c === '' ? 0 : c; mark(); } });
          const tax = el('input', { type: 'checkbox', checked: l.taxable || false, 'aria-label': 'Line ' + (i + 1) + ' taxable', onchange: e => { l.taxable = e.target.checked; mark(); } });
          const cad = sel('', CADENCES.map(c => [c, c || 'no repeat']).concat(CADENCES.indexOf(l.cadence) < 0 ? [[l.cadence, l.cadence]] : []), l.cadence, { 'aria-label': 'Line ' + (i + 1) + ' repeats', onchange: e => { l.cadence = e.target.value; mark(); } });
          cad.removeAttribute('id');
          return el('div', { class: 'qline' }, name,
            el('div', { class: 'qline-grid' }, el('label', { class: 'mini' }, 'Qty', qty), el('label', { class: 'mini' }, 'Each $', price),
              el('label', { class: 'mini' }, 'Repeats', cad), el('label', { class: 'mini check-mini' }, tax, 'Tax'),
              btn('Delete', () => { lines.splice(i, 1); mark(); drawLines(); }, 'btn-ghost btn-sm btn-del', { 'aria-label': 'Delete line ' + (i + 1) })));
        }), lines.length ? '' : el('p', { class: 'muted' }, 'No lines yet. Load a tier or add lines.'));
        drawTotals();
      };
      const catQ = el('input', { id: 'cat-q', type: 'search', placeholder: 'Search the catalog', autocomplete: 'off' }), catOut = el('div', {});
      catQ.addEventListener('input', () => {
        const v = catQ.value.trim().toLowerCase();
        if (!v) return fill(catOut);
        const hits = (o ? o.catalog : []).filter(c => (c.name + ' ' + c.item_id + ' ' + (c.category || '')).toLowerCase().indexOf(v) >= 0).slice(0, 8);
        fill(catOut, el('ul', { class: 'plain picks' }, hits.map(c => el('li', {}, btn(c.name + ' · ' + (c.default_price_cents !== '' ? money(c.default_price_cents) : (c.price_rule || 'no price')), () => {
          lines.push({ item_id: c.item_id, name: c.name, qty: 1, price_cents: c.default_price_cents === '' ? 0 : c.default_price_cents, taxable: c.taxable === true, cadence: c.cadence || '', inclusion: 'Included' });
          catQ.value = ''; fill(catOut); mark(); drawLines();
        }, 'btn-ghost btn-pick')))), hits.length ? '' : el('p', { class: 'muted small' }, 'No match.'));
      });
      drawLines();
      body = [el('h2', {}, 'Quote'), field('Kind', fields.kind), el('label', { for: 'ag-tier' }, 'Tier'), el('div', { class: 'row' }, fields.tier, loadTier),
        el('h2', {}, 'Lines'), linesBox, field('Add from catalog', catQ), catOut,
        btn('Add custom line', () => { lines.push({ item_id: '', name: '', qty: 1, price_cents: 0, taxable: false, cadence: '', inclusion: 'Included' }); mark(); drawLines();
          const ins = linesBox.querySelectorAll('.qline input[type=text]'); if (ins.length) ins[ins.length - 2].focus(); }, 'btn-ghost'),
        totBox,
        el('h2', {}, 'Terms'), field('Billing', fields.billing), field('Terms template', fields.template), field('Start date', fields.start), field('Valid until', fields.valid),
        field('Note to the client (shown on the quote)', fields.note)];
    } else {
      drawTotals();
      body = [el('h2', {}, 'Lines'), el('ul', { class: 'plain' }, lines.map(l => el('li', { class: 'row between' }, el('span', {}, l.name + (Number(l.qty) !== 1 ? ' × ' + l.qty : '') + (l.cadence ? ' · ' + l.cadence : '') + (l.taxable ? ' · tax' : '')),
        el('span', {}, money(Math.round(l.price_cents * l.qty)))))), totBox,
        g.quote_note ? el('div', { class: 'note' }, g.quote_note) : null,
        el('div', { class: 'card' }, kv('Billing', g.billing_mode), kv('Terms', d.terms ? d.terms.title + ' (v' + d.terms.version + ')' : g.template_id), kv('Start', g.start_date), kv('Valid until', g.valid_until))];
    }

    async function save(quiet) {
      if (!can.edit) return true;
      const bad = lines.findIndex(l => !String(l.name || '').trim());
      if (bad >= 0) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Line ' + (bad + 1) + ' needs a name.')); return false; }
      const patch = { kind: fields.kind.value, tier_id: fields.tier.value, billing_mode: fields.billing.value, template_id: fields.template.value,
        start_date: fields.start.value, valid_until: fields.valid.value, quote_note: fields.note.value };
      const res = await A.call('updateAgreement', { agreement_id: id, patch, lines: lines.map(l => ({ item_id: l.item_id, name: String(l.name).trim(), qty: l.qty, price_cents: l.price_cents,
        taxable: l.taxable, cadence: l.cadence, inclusion: l.inclusion })) });
      if (!res.ok) { fill(msg, errBox(res.error)); return false; }
      dirty = false;
      if (!quiet) { toast('Saved'); reload(); }
      return true;
    }
    const sendPanel = () => {
      const email = d.client && d.client.billing_email;
      const go = async via => {
        if (dirty && !(await save(true))) return;
        const res = await A.call('sendAgreement', { agreement_id: id, via });
        if (!res.ok) return fill(panel, el('h2', {}, 'Send'), errBox(res.error), btn('Close', () => { panel.hidden = true; }, 'btn-ghost'));
        const urlIn = el('input', { id: 'send-url', type: 'text', readonly: true, value: res.data.url });
        fill(panel, el('h2', {}, res.data.emailed ? 'Emailed to ' + res.data.to : res.data.email_error ? 'Email failed: ' + res.data.email_error : 'Link ready'),
          el('p', { class: 'muted small' }, 'Anyone with this link can see and accept this quote until ' + fmtWhen(res.data.expires_at) + '. Sending again makes a new link and turns this one off.'),
          field('Quote link', urlIn),
          el('div', { class: 'grid2' }, btn('Copy link', async () => { try { await navigator.clipboard.writeText(res.data.url); toast('Link copied'); } catch (e) { urlIn.select(); toast('Select and copy the link'); } }, 'btn-primary'),
            ext('Open', res.data.url, 'btn btn-ghost')),
          btn('Done', reload, 'btn-ghost'));
        urlIn.focus(); urlIn.select();
      };
      panel.hidden = false;
      fill(panel, el('h2', {}, g.status === 'Draft' ? 'Send this quote' : 'Send again (new link)'),
        email ? btn('Email to ' + email, () => go('email'), 'btn-primary') : el('p', { class: 'muted' }, 'No billing email on this client; use a link.'),
        btn('Get a link to copy', () => go('link'), email ? 'btn-ghost' : 'btn-primary'), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost'));
    };
    const oneOffVisit = () => {
      visitPanel(panel, today(), null, { client_id: g.client_id, property_id: g.property_id, agreement_id: id, title: lines.map(l => l.name).join(' + ').slice(0, 120) });
    };
    const actions = el('div', { class: 'grid2 actions' },
      can.edit ? btn('Save', () => save(false), 'btn-primary', { id: 'ag-save' }) : null,
      can.send ? btn(g.status === 'Draft' ? 'Send…' : 'Send again…', sendPanel, 'btn-sage', { id: 'ag-send' }) : null,
      can.activate ? btn('Activate', async () => {
        if (!confirm(g.kind === 'OneOff' ? 'Activate this one-off job? You then add its visit(s).' : 'Activate? This creates the recurring rule(s) and puts visits on the schedule.')) return;
        const res = await A.call('activateAgreement', { agreement_id: id });
        if (!res.ok) return fill(msg, errBox(res.error));
        toast(res.data.rule_ids.length ? res.data.rule_ids.length + ' rule(s) · ' + res.data.visits_created + ' visit(s) scheduled' : 'Active' + (res.data.robot_id ? ' · robot ' + res.data.robot_id + ' added' : ''));
        reload();
      }, 'btn-primary', { id: 'ag-activate' }) : null,
      (g.status === 'Active' || g.status === 'Accepted') && g.kind === 'OneOff' ? btn('Schedule visit…', oneOffVisit, 'btn-sage', { id: 'ag-visit' }) : null,
      can.cancel ? btn('Cancel estimate', async () => {
        if (!confirm('Cancel this draft? It stays in the list as Cancelled.')) return;
        const res = await A.call('deleteAgreement', { agreement_id: id });
        if (!res.ok) return fill(msg, errBox(res.error));
        toast('Cancelled'); location.hash = '#/estimates';
      }, 'btn-ghost', { id: 'ag-cancel' }) : null);
    screen((d.client ? d.client.display_name : 'Estimate') + ' · ' + (g.kind === 'Robot' ? 'agreement' : 'estimate'), head, body, msg, actions, panel,
      d.rules.length ? [el('h2', {}, 'Rules'), el('ul', { class: 'plain' }, d.rules.map(x => el('li', {}, el('strong', {}, x.title), el('div', { class: 'muted' }, ruleLine(x) + ' · from ' + x.anchor_date))))] : null,
      d.visits.length ? [el('h2', {}, 'Linked visits'), visitList(d.visits.slice(0, 12))] : null,
      el('h2', {}, 'Timeline'), el('ul', { class: 'plain' }, (d.timeline || []).map(t => el('li', {}, el('strong', {}, t.what), ' · ', fmtWhen(t.at), t.by ? ' · ' + t.by : '', t.detail ? el('div', { class: 'muted small' }, t.detail) : null))),
      link('‹ Estimates', '#/estimates', 'btn btn-ghost'));
  }

  /* ======================= Invoices, Approvals, Settings ======================= */

  function invoices() {
    screen('Invoices', el('div', { class: 'card' }, el('p', {}, el('strong', {}, 'Billing arrives in the next build.')),
      el('p', { class: 'muted' }, 'Open invoices from Yardbook show on each client page. Invoice lists, aging and payments come with Stripe in session 4.')));
  }

  async function approvals() {
    screen('Approvals', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('listApprovals', {});
    const live = r.ok && r.data && Array.isArray(r.data.items);
    screen('Approvals', el('div', { class: 'card' }, el('p', {}, el('strong', {}, 'Billing arrives in the next build.')),
      el('p', { class: 'muted' }, live ? r.data.items.length + ' item(s) waiting.' : 'Invoice drafts to approve will appear here once billing is switched on. Nothing is waiting.')),
      el('p', { class: 'muted small' }, 'Accepted and signed estimates wait under Estimates → Accepted / Signed for you to activate.'),
      link('Estimates to activate', '#/estimates/Accepted', 'btn btn-ghost'));
  }

  async function settings() {
    if (!isOwner()) return screen('Settings', el('p', { class: 'muted' }, 'Owner only.'));
    screen('Settings', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getSettings');
    if (!r.ok) return screen('Settings', errBox(r.error));
    const props = r.data.script_properties || {};
    screen('Settings', el('p', { class: 'muted' }, 'Read-only. Schema ' + r.data.schema_version + '.'),
      el('h2', {}, 'Script properties'), el('div', { class: 'card' }, Object.keys(props).map(k => el('div', { class: 'kv' }, el('span', { class: 'muted' }, k), el('span', {}, props[k])))),
      el('h2', {}, 'Settings tab'), el('div', { class: 'card' }, (r.data.settings || []).map(s => el('div', { class: 'kv' }, el('span', { class: 'muted' }, s.key), el('span', {}, String(s.value)),
        s.note ? el('small', { class: 'muted' }, s.note) : null))));
  }

  Object.assign(U.officeScreens, {
    schedule, today: args => schedule(['day'].concat(args)), visit: visitDetail, clients, client: clientPage, property: propertyPage,
    estimates, estimate: estimateEditor, invoices, approvals, settings
  });
})();

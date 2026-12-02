/* quality.js — pass 14: sales KPIs (Kpis.gs), callbacks ("yellow slips") and the first-visit review (Quality.gs).
 *   U.kpiBlock(dashboard)     Dashboard "Sales": close rate 30 d with its band, speed to estimate, quotes to nudge, recurring-client completeness
 *   U.kpiAnalysis(analysis)   Analysis: the same now + a 12-month trend table
 *   U.extraFlags(d, fcard)    Dashboard flag cards: Raise prices, Quotes to nudge, Callbacks (a tech with 2+ slips in 30 days), First visits to review
 *   U.visitQualityBlock       visit page: first-visit review (Confirm), Add callback…, callback links
 *   U.clientQualityBlock      client page: callbacks */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, toast, errMsg, kv, chip, money } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const isOwner = () => U.me().role === 'Owner';
  const TONE = { red: 'kpi-red', amber: 'kpi-amber', ok: 'kpi-ok' };
  const pctText = p => (p === null || p === undefined ? '—' : p + '%');
  const hText = h => (h === null || h === undefined ? '—' : (h >= 48 ? Math.round(h / 24 * 10) / 10 + ' days' : h + ' h'));

  function closeLine(c) {
    return el('div', { class: 'kv', id: 'kpi-close' }, el('span', { class: 'muted' }, 'Close rate (' + 30 + ' days)'),
      el('span', {}, el('strong', {}, pctText(c.pct)), c.sent ? ' (' + c.won + ' of ' + c.sent + ') · ' : ' · ', el('span', { class: 'kpi-band ' + (TONE[c.tone] || '') }, c.text)));
  }

  function kpiBlock(d) {
    const k = d && d.kpis;
    if (!k) return null;
    const cp = k.completeness || {};
    return [el('h2', {}, 'Sales'), el('div', { class: 'card', id: 'dash-kpis' },
      closeLine(k.close),
      k.close.raise_prices ? el('p', { class: 'note', id: 'kpi-raise' }, 'Closing over 70% with the week ' + k.close.capacity_full_pct + '% full: raise prices (a price-change wave under Settings → Pricing).') : null,
      kv('Speed to estimate', hText(k.speed.median_hours) + (k.speed.count ? ' median (' + k.speed.count + ' lead' + (k.speed.count === 1 ? '' : 's') + ')' : '')),
      kv('Open estimates', String(k.open_count)),
      kv('Recurring clients complete', pctText(cp.pct) + (cp.recurring ? ' (' + cp.complete + ' of ' + cp.recurring + ' with email, phone and card/bank on file)' : '')),
      k.nudge.count ? el('details', { id: 'kpi-nudge' }, el('summary', {}, k.nudge.count + ' quote' + (k.nudge.count === 1 ? '' : 's') + ' not accepted after ' + k.nudge.days + ' days'),
        el('ul', { class: 'plain' }, k.nudge.list.map(o => el('li', {}, link(o.client_name, '#/estimate/' + encodeURIComponent(o.agreement_id)), el('span', { class: 'muted small' }, ' · ' + o.status + ' ' + o.age_days + ' days ago'))))) : null,
      (cp.incomplete || []).length ? el('details', { id: 'kpi-incomplete' }, el('summary', {}, cp.incomplete_count + ' recurring client' + (cp.incomplete_count === 1 ? '' : 's') + ' missing something'),
        el('ul', { class: 'plain' }, cp.incomplete.map(x => el('li', {}, link(x.display_name, '#/client/' + encodeURIComponent(x.client_id)), el('span', { class: 'muted small' }, ' · no ' + x.missing.join(', ')))))) : null)];
  }

  function kpiAnalysis(a) {
    const t = a && a.kpi_trend;
    if (!t) return null;
    return [el('h2', {}, 'Sales KPIs'), t.now ? el('div', { class: 'card' }, closeLine(t.now.close), kv('Speed to estimate', hText(t.now.speed.median_hours)),
      kv('Recurring clients complete', pctText(t.now.completeness.pct)), kv('Recurring clients on autopay', pctText(t.now.completeness.autopay_pct))) : null,
      el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id: 'kpi-trend' },
        el('thead', {}, el('tr', {}, ['Month', 'Sent', 'Won', 'Close', 'Speed'].map((h, i) => el('th', { scope: 'col', class: i ? 'num' : false }, h)))),
        el('tbody', {}, t.months.slice().reverse().map(m => el('tr', {}, el('td', {}, m.month), el('td', { class: 'num' }, String(m.sent)), el('td', { class: 'num' }, String(m.won)),
          el('td', { class: 'num' }, pctText(m.close_pct)), el('td', { class: 'num' }, hText(m.speed_median_hours))))))),
      el('p', { class: 'muted small' }, 'Close rate by the month an estimate was sent. Under 30%: fix follow-up and speed to lead. 30–50%: profit mode. 50–70%: growth mode. Over 70%: consider +15–20% prices.')];
  }

  function extraFlags(d, fcard, owner) {
    const f = (d && d.flags) || {}, out = [];
    if (f.raise_prices) out.push(fcard('↑', 'Raise prices', 'close rate ' + d.kpis.close.pct + '%, week ' + d.kpis.close.capacity_full_pct + '% full', owner ? '#/pricing' : '#/dashboard', 'warn', 'flag-raise'));
    if (f.quotes_to_nudge) out.push(fcard(f.quotes_to_nudge, 'Quotes to nudge: ' + f.quotes_to_nudge, 'not accepted after ' + ((d.kpis && d.kpis.nudge.days) || 5) + ' days', '#/estimates/Sent', 'warn', 'flag-nudge'));
    if (f.callback_techs && f.callback_techs.length) out.push(fcard(f.callback_techs.length, 'Callbacks', f.callback_techs.map(x => x.name + ' ' + x.slips).join(', ') + ' in 30 days', '#/team/people', 'warn', 'flag-callbacks'));
    if (f.first_visits) out.push(fcard(f.first_visits, 'First visits to review: ' + f.first_visits, 'held from billing until confirmed', '#/approvals', 'warn', 'flag-firstvisit'));
    return out;
  }

  /* ---------- pass 14 E: callbacks ("yellow slips", Quality.gs) ---------- */
  const field = (lab, input) => el('div', {}, el('label', { for: input.id }, lab), input);
  const niceD = d => (d ? U.dow(d) + ' ' + new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
  const cbList = (list, id) => el('ul', { class: 'plain', id }, list.map(c => el('li', { class: 'cb-row' },
    el('a', { href: '#/visit/' + encodeURIComponent(c.visit_id), class: 'row between' }, el('span', {}, niceD(c.date) + ' · ' + (c.reason || 'Callback')), chip(c.status)),
    el('div', { class: 'muted small' }, 'Fixes ' + (c.original_title ? U.cleanTitle(c.original_title) + ' ' : '') + niceD(c.original_date) + (c.tech_name ? ' · slip: ' + c.tech_name : '')))));

  /** "Add callback…": reason + date (+ who, default the original tech). Unpaid; nothing is sent to the client. */
  function callbackForm(d, panel, done) {
    const v = d.visit, root = d.callback_of ? d.callback_of.visit_id : v.visit_id, msg = el('div', { 'aria-live': 'polite' });
    const reason = el('textarea', { id: 'cb-reason', rows: '2', maxlength: '300', placeholder: 'What needs fixing (the crew sees this)' });
    const date = el('input', { id: 'cb-date', type: 'date', value: U.ymdAdd(new Date().toISOString().slice(0, 10), 1) });
    const team = (d.team || []).filter(e => e.role === 'Crew' || e.employee_id === (d.callback_tech || {}).employee_id);
    const who = el('select', { id: 'cb-who' }, el('option', { value: '' }, 'Original tech' + (d.callback_tech && d.callback_tech.name ? ' (' + d.callback_tech.name + ')' : '')),
      team.map(e => el('option', { value: e.employee_id }, e.name)));
    const save = btn('Book callback', async () => {
      if (!reason.value.trim()) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Say what needs fixing.')); return reason.focus(); }
      save.disabled = true;
      const args = { original_visit_id: root, reason: reason.value.trim(), date: date.value };
      if (who.value) args.assigned_ids = who.value;
      const r = await A.call('addCallback', args);
      save.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Callback booked for ' + niceD(r.data.visit.date)); panel.hidden = true; done();
    }, 'btn-primary', { id: 'cb-save' });
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Add callback'), el('p', { class: 'muted small' }, 'A callback is an unpaid return trip: no charge to the client, no P4P revenue, and its minutes count on the original visit. Nothing is sent to the client.'),
      field('What needs fixing', reason), field('Date', date), field('Who', who), msg, el('div', { class: 'grid2' }, save, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    reason.focus();
  }

  /** Visit page: first-visit review (F) and callbacks (E). */
  function visitQualityBlock(d, panel, done) {
    if (!d || !d.visit) return null;
    const out = [];
    if (d.callback_of) out.push(el('div', { class: 'card cb-of', id: 'visit-callback-of' }, kv('Callback for', link(niceD(d.callback_of.date) + ' · ' + U.cleanTitle(d.callback_of.title || 'visit'), '#/visit/' + encodeURIComponent(d.callback_of.visit_id))),
      d.callback_of.reason ? kv('Reason', d.callback_of.reason) : null, el('p', { class: 'muted small' }, 'Unpaid: no charge, no P4P revenue; its minutes count on the original visit.')));
    if ((d.callbacks || []).length || d.can_callback) {
      out.push(el('h2', {}, 'Callbacks'), (d.callbacks || []).length ? cbList(d.callbacks, 'visit-callbacks') : el('p', { class: 'muted', id: 'visit-callbacks' }, 'None.'),
        d.can_callback ? btn('Add callback…', () => callbackForm(d, panel, done), 'btn-ghost', { id: 'visit-add-callback' }) : null);
    }
    return out.length ? out : null;
  }

  /** Client page: the client's callbacks. */
  function clientQualityBlock(data) {
    const list = (data && data.callbacks) || [];
    return [el('h2', {}, 'Callbacks'), list.length ? cbList(list, 'client-callbacks') : el('p', { class: 'muted', id: 'client-callbacks' }, 'None.')];
  }

  /** Scorecard / Team list line: "1 in 30 days · 2 this season". */
  const slipText = x => (x && x.callbacks_30d !== undefined ? x.callbacks_30d + ' in 30 days · ' + (x.callbacks_season || 0) + ' this season' : '');

  Object.assign(U, { kpiBlock, kpiAnalysis, extraFlags, visitQualityBlock, clientQualityBlock, slipText });
})();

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

  Object.assign(U, { kpiBlock, kpiAnalysis, extraFlags });
})();

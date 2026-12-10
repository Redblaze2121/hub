/* clientlist.js — pass 29 (BUILD_BRIEF_PASS29 §1 and §6, Builder A). Owner + Office.
 *   #/clients[/<tab>]   Clients list: tabs Active · Leads · Paused · Archived · All (default All = every client except Archived (status Inactive)
 *                       and Merged). Archived shows only on its own tab. The search follows the tab. One "Filter" menu (unpaid balance,
 *                       recurring / one-off, service, city, route day, no visit in 90 days, missing email or phone, test accounts) with a chip
 *                       for each filter in use (× removes it). ONE call per screen open: listClients {q, limit, tab?, filters?} ->
 *                       {tab, total, clients, counts: {all, active, leads, paused, archived}, filter_options: {services, cities, route_days}}. With the All tab
 *                       and no filter the arguments stay {q: '', limit: 50} (the bootstrap / prefetch key). Filters stay on this device.
 *   "Add client"        name, phone, email, address, city, zip, type -> addClient {name, phone?, email?, address1?, city?, zip?, type,
 *                       force_new?} -> {client, property?, duplicate_of?, created}. A match (same phone, email or address, like addLead) is not
 *                       a new client: "Looks like <name> is already a client" with Open existing (and Add as new anyway).
 *   #/statement/<client_id>[/<from>/<to>]   Client statement: date range (This year default) -> getClientStatement {client_id, from, to} -> a
 *                       branded page (company name, the app's logo, client name + service address, "Prepared <date>", a summary box, tables
 *                       for prepay credit, services, invoices, payments) with Print / Save as PDF (print stylesheet) and Email draft (the
 *                       message sheet: a person sends; sendClientStatement). Prepay clients lead with the credit summary. No internal notes,
 *                       costs or crew names (the server sends none; nothing here asks for them).
 * textContent only, never innerHTML with data. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, chip, toast, screen, errMsg, money, store, openSheet, closeSheet } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const sel = (id, opts, value, extra) => el('select', Object.assign({ id }, extra || {}), opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const office = () => !!U.me() && (U.me().role === 'Owner' || U.me().role === 'Office');
  const enc = encodeURIComponent;

  /* ======================= Clients list ======================= */
  const TABS = [['active', 'Active'], ['leads', 'Leads'], ['paused', 'Paused'], ['archived', 'Archived'], ['all', 'All']];
  const TAB_TIPS = { leads: 'Leads and prospects: people who asked but are not clients yet', archived: 'Former clients (Inactive). They show only on this tab.',
    all: 'Every client except archived ones' };
  // filter key -> [chip text(value), kind]; kind: 'bool' | 'select'
  const F = {
    unpaid: ['Has unpaid balance', 'bool'], plan: ['Recurring or one-off', 'select'], service: ['Service', 'select'], city: ['City', 'select'],
    route_day: ['Route day', 'select'], no_visit_90: ['No visit in 90 days', 'bool'], missing_contact: ['Missing email or phone', 'bool'], test: ['Test accounts only', 'bool'] };
  const PLAN_WORD = { recurring: 'Recurring only', oneoff: 'One-off only' };
  const F_TIPS = { unpaid: 'Clients with an invoice not paid yet', no_visit_90: 'No visit done in the last 90 days',
    missing_contact: 'No email or no phone on file', test: 'Only the accounts marked Test account' };
  function loadFilters() { try { const o = JSON.parse(store.get('clientFilters') || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { return {}; } }
  function saveFilters(f) { store.set('clientFilters', JSON.stringify(f)); }
  const clean = f => { const o = {}; Object.keys(F).forEach(k => { const v = f[k]; if (F[k][1] === 'bool' ? v === true : v !== undefined && v !== null && String(v) !== '') o[k] = F[k][1] === 'bool' ? true : String(v); }); return o; };
  const chipText = (k, v) => (k === 'plan' ? PLAN_WORD[v] || v : F[k][1] === 'bool' ? F[k][0] : F[k][0] + ': ' + v);
  // the list's arguments: the All tab with no filter keeps {q, limit} (the bootstrap / idle prefetch key). The chips' keys -> the server's
  // filters (Builder S): no_visit_90 -> no_visit_days: 90, missing_contact -> missing: 'any'; the rest as they are.
  function listArgs(tab, q, f) {
    const a = { q, limit: 50 };
    if (tab !== 'all') a.tab = tab;
    const s = {};
    Object.keys(f).forEach(k => { if (k === 'no_visit_90') s.no_visit_days = 90; else if (k === 'missing_contact') s.missing = 'any'; else s[k] = f[k]; });
    if (Object.keys(s).length) a.filters = s;
    return a;
  }
  /** One-shot filter from another screen (Dashboard "Hybrid clients still on weekly"): set it, then open the list. */
  U.openClientsWith = (filters, tab) => { saveFilters(clean(filters || {})); location.hash = '#/clients/' + (tab || 'all'); };

  let lastQ = '';   // the search follows the tab (kept in memory while the app is open, like the tab)
  window.addEventListener('wwh:principal', () => { lastQ = ''; });
  async function clients(args) {
    const tab = TABS.some(t => t[0] === args[0]) ? args[0] : 'all';
    let f = clean(loadFilters());
    const q = el('input', { id: 'q', type: 'search', placeholder: tab === 'archived' ? 'Search archived clients' : 'Name, phone, email or address', autocomplete: 'off', value: lastQ });
    const out = el('div', { id: 'cl-out' }), tabsBox = el('div', {}), chipsBox = el('div', { class: 'chips cl-chips', id: 'cl-chips' }), panel = el('div', { class: 'panel cl-filter', id: 'cl-filter', hidden: true });
    let facets = {}, counts = null, t = null, seq = 0;
    const drawTabs = () => fill(tabsBox, el('div', { class: 'filters cl-tabs', role: 'group', 'aria-label': 'Which clients', id: 'cl-tabs' }, TABS.map(([k, label]) => {
      const n = counts && counts[k] !== undefined ? Number(counts[k]) : null;
      const a = el('a', { href: '#/clients/' + k, id: 'cl-tab-' + k, class: 'btn btn-sm btn-toggle' + (k === tab ? ' on' : ''), 'aria-current': k === tab ? 'true' : false, 'data-tab': k },
        label + (n !== null ? ' ' + n : ''));
      return TAB_TIPS[k] ? U.tip(a, TAB_TIPS[k]) : a;
    })));
    const drawChips = () => {
      const keys = Object.keys(f);
      fill(chipsBox, keys.map(k => el('span', { class: 'fchip', 'data-filter': k }, el('span', {}, chipText(k, f[k])),
        btn('×', () => { delete f[k]; saveFilters(f); drawChips(); run(); }, 'fchip-x', { 'aria-label': 'Remove filter: ' + chipText(k, f[k]), 'data-remove': k }))),
        keys.length > 1 ? btn('Clear all', () => { f = {}; saveFilters(f); drawChips(); run(); }, 'linkbtn', { id: 'cl-clear' }) : null);
      fbtn.textContent = 'Filter' + (keys.length ? ' (' + keys.length + ')' : '') + ' ▾';
    };
    const fbtn = btn('Filter ▾', e => { e.stopPropagation(); toggleFilter(); }, 'btn-ghost btn-sm', { id: 'cl-filter-btn', 'aria-expanded': 'false', 'aria-controls': 'cl-filter' });
    U.tip(fbtn, 'Narrow the list: unpaid balance, recurring or one-off, service, city, route day, no recent visit, missing contact, test accounts');
    function toggleFilter() {
      if (!panel.hidden) { panel.hidden = true; fbtn.setAttribute('aria-expanded', 'false'); return; }
      const box = (k, id) => { const c = el('input', { type: 'checkbox', id, checked: f[k] === true || false });
        return U.tip(el('label', { class: 'check', for: id }, c, el('span', {}, F[k][0])), F_TIPS[k] || ''); };
      const opts = (list, any) => [['', any]].concat((list || []).map(x => (Array.isArray(x) ? x : [String(x), String(x)])));
      const svc = sel('clf-service', opts(facets.services, 'Any service'), f.service || ''), city = sel('clf-city', opts(facets.cities, 'Any city'), f.city || '');
      const day = sel('clf-day', opts(facets.route_days && facets.route_days.length ? facets.route_days : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], 'Any day'), f.route_day || '');
      const plan = sel('clf-plan', [['', 'Recurring and one-off'], ['recurring', 'Recurring only'], ['oneoff', 'One-off only']], f.plan || '');
      const apply = btn('Show', () => {
        const n = {};
        if (panel.querySelector('#clf-unpaid').checked) n.unpaid = true;
        if (panel.querySelector('#clf-novisit').checked) n.no_visit_90 = true;
        if (panel.querySelector('#clf-missing').checked) n.missing_contact = true;
        if (panel.querySelector('#clf-test').checked) n.test = true;
        if (plan.value) n.plan = plan.value;
        if (svc.value) n.service = svc.value;
        if (city.value) n.city = city.value;
        if (day.value) n.route_day = day.value;
        f = clean(n); saveFilters(f); panel.hidden = true; fbtn.setAttribute('aria-expanded', 'false'); drawChips(); run();
      }, 'btn-primary btn-sm', { id: 'clf-apply' });
      fill(panel, el('div', { class: 'grid2 tight cl-fgrid' }, box('unpaid', 'clf-unpaid'), box('no_visit_90', 'clf-novisit'), box('missing_contact', 'clf-missing'), box('test', 'clf-test')),
        el('div', { class: 'grid2 tight cl-fgrid' }, field('Recurring or one-off', plan), field('Service', svc), field('City', city), field('Route day', day)),
        el('div', { class: 'row' }, apply, btn('Cancel', () => { panel.hidden = true; fbtn.setAttribute('aria-expanded', 'false'); }, 'btn-ghost btn-sm', { id: 'clf-cancel' })));
      panel.hidden = false; fbtn.setAttribute('aria-expanded', 'true');
      const first = panel.querySelector('input'); if (first) first.focus();
    }
    const run = () => {
      const my = ++seq;
      // live fix 12-09: a filtered list can take several seconds on a cold server: a "Loading…" line after 400 ms unless the answer came first
      const slowT = setTimeout(() => { if (my === seq && out.isConnected && !out.querySelector('#cl-loading')) out.prepend(el('p', { class: 'muted small', id: 'cl-loading', role: 'status' }, 'Loading…')); }, 400);
      return U.swr([['listClients', listArgs(tab, q.value.trim(), f)]], ([r]) => {
        if (my !== seq) return;
        clearTimeout(slowT);
        if (!r.ok) return fill(out, errBox(r.error));
        const d = r.data || {};
        if (d.counts) { counts = d.counts; drawTabs(); }
        if (d.filter_options || d.facets) facets = d.filter_options || d.facets;
        // never an archived (Inactive) or merged client outside the Archived tab, whatever the server sent
        const rows = (d.clients || []).filter(c => c.status !== 'Merged' && (tab === 'archived' ? c.status === 'Inactive' : c.status !== 'Inactive'));
        const typing = document.activeElement === q;
        fill(out, el('p', { class: 'muted', id: 'cl-total' }, (d.total !== undefined ? d.total : rows.length) + ' found' + (tab !== 'all' ? ' · ' + TABS.find(x => x[0] === tab)[1] : '')),
          rows.length ? el('ul', { class: 'stops', id: 'cl-list' }, rows.map(c => el('li', { 'data-client': c.client_id, 'data-status': c.status || '' },
            el('a', { class: 'stop', href: '#/client/' + enc(c.client_id) }, el('span', { class: 'stop-main' }, el('strong', {}, c.display_name),
              el('span', { class: 'muted client-addr' }, c.address || c.billing_city || 'No property yet'), c.phone ? el('span', { class: 'muted small' }, c.phone) : null,
              c.match_hint ? el('span', { class: 'reasons match-hint' }, 'Matched ' + c.match_hint) : null,
              c.ai_review === true ? el('span', { class: 'chip chip-ai', 'data-ai': c.client_id }, 'Added by AI — review') : null),
            el('span', { class: 'row' }, U.testChip(c), chip(c.status))))))
            : el('p', { class: 'muted', id: 'cl-none' }, tab === 'archived' ? 'No archived clients' + (Object.keys(f).length || q.value.trim() ? ' match.' : '.') : 'No clients match.'));
        if (typing) q.focus({ preventScroll: true });
      });
    };
    q.addEventListener('input', () => { lastQ = q.value; clearTimeout(t); t = setTimeout(run, 300); });
    drawTabs(); drawChips();
    const add = office() ? btn('Add client', () => addClientSheet(), 'btn-primary', { id: 'cl-add' }) : null;
    screen('Clients', el('div', { class: 'row cl-head' }, add, fbtn), tabsBox, chipsBox, panel, el('label', { for: 'q' }, 'Search' + (tab !== 'all' ? ' (' + TABS.find(x => x[0] === tab)[1] + ')' : '')), q, out);
    return run();
  }

  /* ---------- Add client ---------- */
  async function addClientSheet() {
    await new Promise(r => setTimeout(r, 0));   // after the tap that opened it has passed the page's click-outside handler
    const inp = (id, extra) => el('input', Object.assign({ id, type: 'text', autocomplete: 'off' }, extra || {}));
    const f = { name: inp('ac-name', { maxlength: '80', autocapitalize: 'words' }), phone: inp('ac-phone', { type: 'tel', inputmode: 'tel', maxlength: '20' }),
      email: inp('ac-email', { type: 'email', maxlength: '120' }), addr: inp('ac-addr', { maxlength: '120', placeholder: 'Street' }), city: inp('ac-city', { maxlength: '60', value: 'Denton' }),
      zip: inp('ac-zip', { inputmode: 'numeric', maxlength: '5' }), type: sel('ac-type', [['Residential', 'Residential'], ['Commercial', 'Commercial']], 'Residential') };
    const out = el('div', { id: 'ac-out', 'aria-live': 'polite' });
    const bad = (t, focus) => { fill(out, el('p', { class: 'error', role: 'alert' }, t)); if (focus) focus.focus(); };
    let force = false;
    const save = btn('Add client', async () => {
      const v = { name: f.name.value.trim(), phone: f.phone.value.trim(), email: f.email.value.trim(), address1: f.addr.value.trim(), city: f.city.value.trim(), zip: f.zip.value.trim() };
      if (!v.name) return bad('A name is needed.', f.name);
      if (!v.phone && !v.email && !v.address1) return bad('Add a phone, an email or an address.', f.phone);
      if (v.phone && v.phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '').length !== 10) return bad('The phone number needs 10 digits.', f.phone);
      if (v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) return bad('That email does not look right.', f.email);
      if (v.zip && !/^\d{5}$/.test(v.zip)) return bad('The zip is 5 digits.', f.zip);
      const args = { name: v.name, type: f.type.value };
      ['phone', 'email', 'address1'].forEach(k => { if (v[k]) args[k] = v[k]; });
      if (v.address1) { if (v.city) args.city = v.city; if (v.zip) args.zip = v.zip; }
      if (force) args.force_new = true;
      save.disabled = true; fill(out, el('p', { class: 'muted small' }, 'Saving…'));
      const r = await A.call('addClient', args);
      save.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      const d = r.data || {};
      if (d.duplicate_of && d.duplicate_of.client_id) {
        const nm = d.duplicate_of.display_name || d.duplicate_of.client_id;
        fill(out, el('div', { class: 'note', id: 'ac-dup', role: 'status' }, el('p', {}, 'Looks like ' + nm + ' is already a client. Nothing was added.'),
          d.duplicate_of.why ? el('p', { class: 'muted small' }, '(' + d.duplicate_of.why + ')') : null,
          el('div', { class: 'grid2' }, el('a', { href: '#/client/' + enc(d.duplicate_of.client_id), class: 'btn btn-primary btn-sm', id: 'ac-open', onclick: () => closeSheet() }, 'Open existing'),
            U.tip(btn('Add as new anyway', () => { force = true; save.click(); }, 'btn-ghost btn-sm', { id: 'ac-force' }), 'A different person or business with the same phone, email or address'))));
        save.hidden = true;
        return;
      }
      closeSheet();
      A.forceFresh();
      toast('Client added: ' + ((d.client && d.client.display_name) || v.name));
      if (d.client && d.client.client_id) location.hash = '#/client/' + enc(d.client.client_id);
    }, 'btn-primary', { id: 'ac-save' });
    openSheet('addclient', 'form-sheet addclient-sheet', el('h2', {}, 'Add client'),
      field('Name', f.name), el('div', { class: 'grid2 tight' }, field('Phone', f.phone), field('Email', f.email)),
      field('Address', f.addr), el('div', { class: 'grid2 tight' }, field('City', f.city), field('Zip', f.zip)), field('Type', f.type),
      el('p', { class: 'muted small' }, 'An active client. Same phone, email or address as a client already in the Hub: you can open that one instead. Nothing is sent to them.'),
      out, el('div', { class: 'grid2' }, save, btn('Close', closeSheet, 'btn-ghost', { id: 'ac-close' })));
    f.name.focus();
  }

  /* ======================= Client statement ======================= */
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const longDate = ymd => (isYmd(ymd) ? new Date(ymd + 'T12:00:00Z').toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : String(ymd || ''));
  const shortDate = ymd => (isYmd(String(ymd).slice(0, 10)) ? new Date(String(ymd).slice(0, 10) + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : String(ymd || ''));
  const num = (v, cls) => el('td', { class: 'num' + (cls ? ' ' + cls : '') }, v);
  const thn = t => el('th', { class: 'num', scope: 'col' }, t);
  const th = t => el('th', { scope: 'col' }, t);
  function ranges(today) {
    const y = today.slice(0, 4), ly = String(Number(y) - 1);
    return [['year', 'This year', y + '-01-01', today], ['last', 'Last year', ly + '-01-01', ly + '-12-31'], ['season', 'This season (Mar–Nov)', y + '-03-01', y + '-11-30'], ['custom', 'Pick dates', '', '']];
  }
  async function statement(args) {
    const id = args[0] || '', today = U.me().today, rs = ranges(today);
    const from = isYmd(args[1]) ? args[1] : rs[0][2], to = isYmd(args[2]) ? args[2] : rs[0][3];
    const svc = ['maintenance', 'other'].indexOf(args[3]) >= 0 ? args[3] : 'all';   // pass 29 (owner ask): All · Maintenance · Other services
    if (U.setBack) U.setBack('#/client/' + enc(id));
    if (!office()) return screen('Statement', el('p', { class: 'muted' }, 'Owner and office only.'));
    const pick = rs.find(r => r[2] === from && r[3] === to), which = pick ? pick[0] : 'custom';
    const fIn = el('input', { id: 'st-from', type: 'date', value: from }), tIn = el('input', { id: 'st-to', type: 'date', value: to });
    const go = (a, b, sv) => { sv = sv || svc; location.hash = '#/statement/' + enc(id) + '/' + a + '/' + b + (sv !== 'all' ? '/' + sv : ''); };
    const rangeSel = sel('st-range', rs.map(r => [r[0], r[1]]), which, { 'aria-label': 'Period' });
    const custom = el('div', { class: 'grid2 tight st-custom', id: 'st-custom', hidden: which !== 'custom' || undefined }, field('From', fIn), field('To', tIn),
      btn('Show', () => { if (isYmd(fIn.value) && isYmd(tIn.value) && fIn.value <= tIn.value) go(fIn.value, tIn.value); else toast('Pick a start and an end date (start first).'); }, 'btn-primary btn-sm', { id: 'st-show' }));
    rangeSel.addEventListener('change', () => { const r = rs.find(x => x[0] === rangeSel.value); if (r && r[0] !== 'custom') go(r[2], r[3]); else custom.hidden = false; });
    const tools = el('div', { class: 'st-tools no-print', id: 'st-tools' }, el('div', { class: 'row st-toolrow' }, el('label', { for: 'st-range', class: 'st-rl' }, 'Period'), rangeSel), custom,
      serviceSwitch(svc, k => go(from, to, k), 'st'));
    screen('Statement', tools, el('p', { class: 'muted no-print' }, 'Loading…'));
    return U.swr([['getClientStatement', Object.assign({ client_id: id, from, to }, svc !== 'all' ? { service: svc } : {})]], ([r]) => drawStatement(r, id, from, to, tools, svc), { revalidate: true });
  }
  // no correction / adjustment wording on a statement: a row that moved credit reads as credit added or credit applied
  const ppWhat = e => { const w = String(e.what || e.type || ''); if (/adjust|revers|correct/i.test(w) || /adjust|revers|correct/i.test(String(e.type || ''))) return Number(e.value_cents) >= 0 ? 'Credit added' : 'Credit applied';
    return /^draw/i.test(w) ? 'Service' : w; };
  function drawStatement(r, id, from, to, tools, svc) {
    if (!r.ok) return screen('Statement', tools, errBox(r.error), link('‹ Client', '#/client/' + enc(id), 'btn btn-ghost no-print'));
    // Builder S shape: {business, prepared, from, to, service, client {display_name, billing_address [lines], service_address, prepay_client}, summary,
    // services, invoices, payments, prepay | null, totals, by_service, email_draft}; rows carry service_class (a mixed invoice: service_cents {maintenance, other})
    const d = r.data || {}, c = d.client || {}, co = d.business || {}, sm = d.summary || {}, t = d.totals || {}, pp = d.prepay || null, view = d.service || svc || 'all';
    const prepay = !!(c.prepay_client || (pp && (Number(pp.closing_cents) || Number(pp.opening_cents) || (pp.entries || pp.drawdowns || []).length)));
    const svcRows = d.services || [], inv = d.invoices || [], pay = d.payments || [];
    const prepared = isYmd(d.prepared) ? d.prepared : U.me().today, bal = Number(sm.balance_due_cents) || 0;
    const box = (label, val, idk, strong) => el('div', { class: 'st-sum-cell' + (strong ? ' st-sum-key' : ''), id: idk }, el('span', { class: 'st-sum-l' }, label), el('strong', { class: 'st-sum-v' }, val));
    const table = (id2, caption, head, rows, foot) => el('div', { class: 'tablewrap st-tw' }, el('table', { class: 'tbl st-tbl', id: id2 }, el('caption', {}, caption),
      el('thead', {}, el('tr', {}, head)), el('tbody', {}, rows), foot ? el('tfoot', {}, foot) : null));
    const none = (n, t2) => [el('tr', {}, el('td', { colspan: String(n), class: 'muted' }, t2))];
    const split = x => (U.svcSplit ? U.svcSplit(x) : '');
    const toDate = d.to || to;
    let body;
    if (prepay && pp && view === 'maintenance' && Array.isArray(pp.drawdowns)) {
      // the prepaid-credit view (owner): one summary line, ONE table by date with the credit left after each row, one sentence
      const rows = [], opening = Number(pp.opening_cents) || 0;
      let balc = opening;
      if (opening) rows.push(el('tr', { class: 'st-open' }, el('td', {}, shortDate(d.from || from)), el('td', {}, 'Credit carried over'), num(money(opening)), num(money(balc))));
      const ev = (pp.prepayments || []).map(x => ({ date: x.date, k: 0, what: x.what || 'Prepayment', amt: Number(x.amount_cents) || 0 }))
        .concat(pp.drawdowns.map(x => ({ date: x.date, k: 1, what: x.service || 'Service', amt: -(Number(x.amount_cents) || 0) })))
        .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.k - b.k);
      ev.forEach(x => { balc += x.amt; rows.push(el('tr', { class: x.k ? 'st-draw' : 'st-add' }, el('td', {}, shortDate(x.date)), el('td', {}, x.what), num(money(x.amt)), num(money(balc)))); });
      const close = Number(pp.closing_cents) || 0;
      body = [el('section', { class: 'st-summary st-sum-line', id: 'st-summary', 'aria-label': 'Prepaid credit summary' },
        box('Credit carried over', money(opening), 'st-s-open'), box('Prepayment', money(pp.added_cents || 0), 'st-s-added'),
        box('Used', money(Math.abs(Number(pp.drawn_cents) || 0)), 'st-s-draws'), box('Remaining credit', money(close), 'st-s-close', true)),
        table('st-credit', 'Prepaid credit', [th('Date'), th('Description'), thn('Amount'), thn('Credit balance')],
          rows.length ? rows : none(4, 'No prepaid credit in this period.'),
          el('tr', { class: 'st-remaining' }, el('td', { colspan: '3' }, 'Remaining credit as of ' + longDate(toDate)), num(money(close)))),
        el('p', { class: 'st-sep', id: 'st-other-note' }, 'Other work this year was billed and paid separately and does not affect this credit.')];
    } else {
      const summary = el('section', { class: 'st-summary', id: 'st-summary', 'aria-label': 'Summary' },
        prepay && pp && view !== 'other' ? [box('Prepaid credit at start', money(pp.opening_cents || 0), 'st-s-open'), box('Credit added', money(pp.added_cents || 0), 'st-s-added'),
          box('Used for visits', money(-Math.abs(Number(pp.drawn_cents) || 0)), 'st-s-draws'), box('Credit left', money(pp.closing_cents || 0), 'st-s-close', true)] : null,
        box('Services (' + (Number(sm.services) || svcRows.length) + ')', money(sm.services_cents || 0), 'st-s-services'), box('Invoiced', money(sm.invoiced_cents || 0), 'st-s-invoiced'),
        box('Paid', money(sm.paid_cents || 0), 'st-s-paid'), Number(sm.refunded_cents) ? box('Refunded', money(sm.refunded_cents), 'st-s-refunded') : null,
        Number(sm.returned_cents) ? box('Payments returned', money(sm.returned_cents), 'st-s-returned') : null,
        // pass 29b: a period that ended before today shows the balance at its end AND the current balance, each labelled
        sm.past_period === true && sm.balance_at_cents !== undefined ? box(sm.balance_at_label || 'Balance at ' + shortDate(toDate), money(sm.balance_at_cents), 'st-s-balance-at', !prepay) : null,
        box(sm.current_balance_label || 'Current balance', money(sm.current_balance_cents !== undefined ? sm.current_balance_cents : bal), 'st-s-balance', !prepay && sm.past_period !== true));
      const ents = pp && Array.isArray(pp.entries) ? pp.entries : [];
      const ppTable = prepay && pp && view !== 'other' && !Array.isArray(pp.drawdowns) ? table('st-prepay', 'Prepaid credit', [th('Date'), th('What'), thn('Amount')],
        ents.length ? ents.map(e => el('tr', {}, el('td', {}, shortDate(e.date)), el('td', {}, ppWhat(e)), num(money(e.value_cents)))) : none(3, 'No prepaid credit changes in this period.'),
        el('tr', {}, el('td', { colspan: '2' }, 'Credit left on ' + shortDate(toDate)), num(money(pp.closing_cents || 0)))) : null;
      const svcTable = table('st-services', 'Services', [th('Date'), th('Service'), th('Billed'), thn('Amount')],
        svcRows.length ? svcRows.map(x => el('tr', { 'data-svc': x.service_class || '' }, el('td', {}, shortDate(x.date)), el('td', {}, x.service || ''), el('td', {}, x.billed || ''), num(money(x.amount_cents)))) : none(4, 'No services in this period.'),
        svcRows.length ? el('tr', {}, el('td', { colspan: '3' }, 'Total services'), num(money(sm.services_cents || 0))) : null);
      const live = inv.filter(i => i.status !== 'Cancelled'), part = i => (view === 'all' || i.view_cents === undefined ? Number(i.total_cents) || 0 : Number(i.view_cents) || 0);
      const invTable = table('st-invoices', 'Invoices', [th('Invoice'), th('Date'), th('Status'), thn(view === 'all' ? 'Total' : U.SVC_LABEL[view]), thn('Paid'), thn('Due')],
        inv.length ? inv.map(i => el('tr', { 'data-svc': i.service_class || '', 'data-invoice': i.invoice_id || '' },
          el('td', {}, i.number ? (/^#|Yardbook/.test(String(i.number)) ? String(i.number) : '#' + i.number) : '', split(i) ? el('span', { class: 'st-split' }, split(i)) : null),
          el('td', {}, shortDate(i.date)), el('td', {}, i.status || ''), num(money(part(i))), num(money(i.paid_cents || 0)), num(money(i.due_cents || 0)))) : none(6, 'No invoices in this period.'),
        inv.length ? el('tr', {}, el('td', { colspan: '3' }, 'Total'), num(money(t.invoiced_cents !== undefined ? t.invoiced_cents : live.reduce((a, i) => a + part(i), 0))),
          num(money(live.reduce((a, i) => a + (Number(i.paid_cents) || 0), 0))), num(money(live.reduce((a, i) => a + (Number(i.due_cents) || 0), 0)))) : null);
      const payTable = table('st-payments', 'Payments', [th('Date'), th('Description'), th('Paid for'), thn('Amount')],
        pay.length ? pay.map(p => el('tr', { class: p.refund || p.returned ? 'st-refund' : false, 'data-svc': p.service_class || '', 'data-label': p.label || '' }, el('td', {}, shortDate(p.date)),
          el('td', {}, ((p.label && p.label !== 'Payment') ? p.label + ' · ' : p.refund ? 'Refund · ' : '') + (p.method || '')), el('td', {}, p.paid_for || ''),
          num(money(view === 'all' || p.view_cents === undefined ? p.amount_cents : p.view_cents)))) : none(4, 'No payments in this period.'),
        pay.length ? el('tr', {}, el('td', { colspan: '3' }, 'Total paid' + (Number(t.refunded_cents) || Number(t.returned_cents) ? ' (after refunds and returns)' : '')), num(money(t.net_paid_cents !== undefined ? t.net_paid_cents : t.paid_cents || 0))) : null);
      body = [prepay && view !== 'other' ? [summary, ppTable] : summary, svcTable, invTable, payTable,
        view !== 'all' && inv.some(i => i.service_class === 'mixed') ? el('p', { class: 'muted small st-mixed-note', id: 'st-mixed-note' }, 'An invoice with both kinds of work shows here with only its ' + U.SVC_LABEL[view].toLowerCase() + ' part counted.') : null];
    }
    const billLines = Array.isArray(c.billing_address) ? c.billing_address.filter(Boolean) : c.billing_address ? [String(c.billing_address)] : [];
    const doc = el('article', { class: 'statement', id: 'statement', 'data-client': id, 'data-service': view },
      el('header', { class: 'st-head' }, el('img', { class: 'st-logo', src: 'assets/wrightway_logo_sage_transparent.png', alt: co.name || 'Wright Way Landscaping', width: '984', height: '190' }),
        el('div', { class: 'st-co' }, el('strong', { class: 'st-co-name', id: 'st-co-name' }, co.name || 'Wright Way Landscaping'),
          [co.address, co.phone, co.email].filter(Boolean).map(x => el('span', { class: 'st-co-line' }, x))),
        el('div', { class: 'st-title' }, el('span', { class: 'st-kind' }, 'Statement'), view !== 'all' ? el('span', { class: 'st-view', id: 'st-view' }, U.SVC_LABEL[view]) : null,
          el('span', { class: 'st-period', id: 'st-period' }, longDate(d.from || from) + ' – ' + longDate(toDate)),
          el('span', { class: 'st-prepared', id: 'st-prepared' }, 'Prepared ' + longDate(prepared)))),
      el('section', { class: 'st-to' }, el('span', { class: 'st-to-l' }, 'Statement for'), el('strong', { id: 'st-client' }, c.display_name || id),
        c.service_address ? el('span', { id: 'st-addr' }, 'Service address: ' + c.service_address) : null,
        billLines.length && billLines.join(', ') !== c.service_address ? el('span', { class: 'st-bill' }, 'Billing: ' + billLines.join(', ')) : null),
      ...body.flat(2),
      el('footer', { class: 'st-foot' }, el('p', {}, 'Questions about this statement? ' + [co.phone, co.email].filter(Boolean).join(' · ')), el('p', { class: 'muted' }, 'Thank you for your business.')));
    const actions = el('div', { class: 'grid2 st-acts no-print', id: 'st-acts' },
      U.tip(btn('Print / Save as PDF', () => window.print(), 'btn-primary', { id: 'st-print' }), 'Opens the print window; choose "Save as PDF" there to keep a file'),
      U.tip(btn('Email draft…', () => emailDraft(d, id, from, to, view), 'btn-ghost', { id: 'st-email' }), 'Opens an email to the client with this statement. Nothing is sent until you tap Send.'));
    document.title = 'Statement · ' + (c.display_name || id);
    screen('Statement', tools, d.is_test ? el('p', { class: 'note no-print', id: 'st-test' }, 'Test account: this statement is for trying the Hub.') : null, actions, doc,
      link('‹ ' + (c.display_name || 'Client'), '#/client/' + enc(id), 'btn btn-ghost no-print'));
  }
  window.addEventListener('hashchange', () => { if (!/^#\/statement\//.test(location.hash) && /^Statement · /.test(document.title)) document.title = 'Wright Way Hub'; });
  function emailDraft(d, id, from, to, view) {
    const c = d.client || {}, co = d.business || {}, dr = d.email_draft || {};
    const body = dr.body || ('Hello,\n\nHere is your statement from ' + (co.name || 'Wright Way Landscaping') + ' for ' + longDate(from) + ' – ' + longDate(to) + '.\n\nThank you,\n' + (co.name || 'Wright Way Landscaping'));
    if (!U.messageSheet) return toast('The message sheet is not loaded yet. Try again.');
    U.messageSheet({ client_id: id, client_name: c.display_name, title: 'Email statement', channel: 'email', email_only: true, to_masked: dr.to_masked || '',
      subject: dr.subject || 'Your statement from ' + (co.name || 'Wright Way Landscaping'), body,
      note: 'The statement goes with the email as a page the client can open and print. Nothing is sent until you tap Send.',
      send: (subject, text) => A.call('sendClientStatement', Object.assign({ client_id: id, from, to, subject, body: text }, view && view !== 'all' ? { service: view } : {})) });
  }

  /* ---------- pass 29 (owner ask): All · Maintenance · Other services over a client's service history ----------
   * Rows carry service_class 'maintenance' | 'other' | 'mixed' (a mixed invoice shows in both views, with service_cents {maintenance, other}).
   * U.serviceSwitch(cur, onPick, idp) -> the three-way switch (default All). U.svcShows(row, view) -> whether the row shows. */
  const SVC = [['all', 'All'], ['maintenance', 'Maintenance'], ['other', 'Other services']];
  const SVC_TIP = 'Maintenance = mowing, lawn treatments and other recurring care. Other services = everything else (installs, cleanups, repairs…). A bill with both shows in both.';
  function serviceSwitch(cur, onPick, idp) {
    const box = el('div', { class: 'seg svc-seg', role: 'group', 'aria-label': 'Which services', id: idp + '-svc' },
      SVC.map(([k, t]) => btn(t, () => { if (k !== cur) onPick(k); }, 'btn-toggle btn-sm', { id: idp + '-svc-' + k, 'aria-pressed': String(k === cur), 'data-svc': k })));
    return U.tip(box, SVC_TIP);
  }
  const svcShows = (x, view) => view === 'all' || !x || !x.service_class || x.service_class === view || x.service_class === 'mixed';
  const svcSplit = x => (x && x.service_class === 'mixed' && x.service_cents ? 'Maintenance ' + money(x.service_cents.maintenance || 0) + ' · Other services ' + money(x.service_cents.other || 0) : '');
  Object.assign(U, { serviceSwitch, svcShows, svcSplit, SVC_LABEL: { all: 'All', maintenance: 'Maintenance', other: 'Other services' } });

  // client page: the "Statement" link (owner.js draws the page; this adds the button under the billing block)
  U.statementLink = cid => (office() ? U.tip(el('a', { href: '#/statement/' + enc(cid), class: 'btn btn-ghost', id: 'client-statement' }, 'Statement'),
    'Services, invoices, payments and prepaid credit for a period, ready to print or email') : null);

  Object.assign(U.officeScreens, { clients, statement });
  Object.assign(U, { addClientSheet });
})();

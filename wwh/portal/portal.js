/* portal.js — the client's account page (no sign-in; pass 23). The link is …/portal/#<token>; the token is the only credential and never
 * leaves this page except in the POST body to the API (the hash is not sent to servers, and the page sends no Referer).
 * Shows: greeting + balance with a Pay button per open invoice (Stripe's hosted page in a new tab; on return the page asks again and shows
 * "Payment processing" until the invoice reads Paid), Your plan, Upcoming visits, Invoice history, Preferences (receipts; newsletter only when
 * the server says it is available), a "Request work or ask a question" box, and the business's phone / email. A rotated or unknown link gets a
 * friendly "this link isn't active" page; pass 23b: the page asks again on focus / when it comes back into view / every 5 minutes, and a link
 * that stopped working meanwhile replaces the whole page with that screen. Nothing is cached by the service worker or kept in storage except which invoice numbers were just
 * paid (sessionStorage, this tab only, 2 hours).
 * Privacy: the reply is copied through pick() into a fixed whitelist before anything is drawn, so a field the server should never send (client
 * phone or email, gate codes, notes, crew names, card details, ids) cannot reach the page even if it arrives. Text goes in with textContent only.
 * With a blank API_URL (local testing) it answers from ../mock/mock-api.js instead. */
(function () {
  'use strict';
  const CFG = window.WWH || {}, isMock = !CFG.API_URL, view = document.getElementById('view');
  const token = decodeURIComponent((location.hash || '').replace(/^#\/?/, '')).trim();
  const DEAD = ['expired', 'not_found', 'invalid_token', 'bad_token', 'unauthorized', 'forbidden'];
  const PAY_TTL = 2 * 3600e3, POLL_MS = 15000, REVAL_MS = 5 * 60e3;
  let data = null, built = false, pollT = 0, prefBusy = false, lastPaidMsg = '', dead = false, revalT = 0, refreshing = null;

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v === false || v === null || v === undefined) return;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'class') n.className = v; else n.setAttribute(k, v === true ? '' : v);
    });
    kids.flat(3).forEach(c => { if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : String(c)); });
    return n;
  }
  const money = c => { const n = Number(c) || 0, p = (Math.abs(n) / 100).toFixed(2).split('.'); return (n <= -0.5 ? '-$' : '$') + p[0].replace(/\B(?=(\d{3})+$)/g, ',') + '.' + p[1]; };
  const dOf = ymd => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || '')); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : null; };
  const fmtDate = ymd => { const d = dOf(ymd); return d ? d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' }) : ''; };
  const fmtShort = ymd => { const d = dOf(ymd); return d ? d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : ''; };
  function fmtRange(a, b) {
    const x = dOf(a), y = dOf(b);
    if (!x) return y ? fmtShort(b) : '';
    if (!y || +x === +y) return fmtShort(a);
    const md = d => d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return (x.getFullYear() === y.getFullYear() ? md(x) : fmtShort(a)) + ' – ' + fmtShort(b);
  }
  const telHref = p => 'tel:' + String(p).replace(/[^\d+]/g, '');

  /* ---------- the whitelist: only these fields, as these types, ever reach the page ---------- */
  const str = (v, max) => (v === null || v === undefined ? '' : String(v)).slice(0, max || 200);
  const int = v => (isFinite(Number(v)) ? Math.round(Number(v)) : 0);
  const ymd = v => { const m = /^\d{4}-\d{2}-\d{2}/.exec(str(v, 40)); return m ? m[0] : ''; };
  const arr = v => (Array.isArray(v) ? v : []);
  const safePay = u => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' && /(^|\.)stripe\.com$/.test(x.hostname) ? x.href : ''; } catch (e) { return ''; } };
  // pass 29 (owner ask): 'maintenance' | 'other' | 'mixed' (a bill with both), else '' (shown in every view)
  const svcOf = v => (['maintenance', 'other', 'mixed'].indexOf(v) >= 0 ? v : '');
  function pick(r) {
    r = r || {};
    const b = r.business || {}, c = r.client || {}, p = r.prefs || {};
    const nl = ['on', 'off', 'pending'].indexOf(p.newsletter) >= 0 ? p.newsletter : 'off';
    return {
      business: { name: str(b.name, 120) || 'Wright Way Landscaping', phone: str(b.phone, 40), email: /^[^\s@]+@[^\s@]+$/.test(str(b.email, 200)) ? str(b.email, 200) : '' },
      client: { display_name: str(c.display_name, 120) },
      // pass 23c: price_unit only 'per visit' | 'per month' (anything else: no unit shown)
      plan: arr(r.plan).slice(0, 50).map(x => ({ title: str(x.title, 160), frequency: str(x.frequency, 40), price_cents: int(x.price_cents),
        price_unit: ['per visit', 'per month'].indexOf(x.price_unit) >= 0 ? x.price_unit : '', property_label: str(x.property_label, 160),
        effective_from: ymd(x.effective_from), effective_to: ymd(x.effective_to) })),
      invoices: arr(r.invoices).slice(0, 36).map(x => {
        const st = ['Open', 'Paid', 'Void', 'Processing'].indexOf(x.status) >= 0 ? x.status : 'Open';
        return { number: str(x.number, 40), invoice_date: ymd(x.invoice_date), service_from: ymd(x.service_from), service_to: ymd(x.service_to),
          total_cents: int(x.total_cents), paid_cents: int(x.paid_cents), status: st, pay_url: st === 'Open' ? safePay(x.pay_url) : '', service_class: svcOf(x.service_class),
          service_cents: x.service_class === 'mixed' && x.service_cents ? { maintenance: int(x.service_cents.maintenance), other: int(x.service_cents.other) } : null };
      }),
      balance_cents: int(r.balance_cents),
      service: ['all', 'maintenance', 'other'].indexOf(r.service) >= 0 ? r.service : '', service_balance_cents: r.service_balance_cents === undefined ? null : int(r.service_balance_cents),
      upcoming: arr(r.upcoming).slice(0, 100).map(x => ({ date: ymd(x.date), title: str(x.title, 160), property_label: str(x.property_label, 160), service_class: svcOf(x.service_class) })).filter(x => x.date),
      prefs: { receipts: p.receipts !== false, newsletter: nl, newsletter_available: p.newsletter_available === true },
      // pass 29 (§5): "Notes from Wright Way": the date, the author's first name and the text, nothing else (never a note id, status or email)
      notes: arr(r.notes).slice(0, 50).map(x => ({ date: ymd(x.date || x.created_at), author: str(x.author, 40).split(/\s+/)[0], body: str(x.body, 1000) })).filter(x => x.body)
        .sort((a, b) => b.date.localeCompare(a.date)),
      test_mode: r.test_mode === true
    };
  }

  /* ---------- API (plain text POST, no credentials, so no CORS preflight; never cached) ---------- */
  function loadScript(src) {
    return new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => fail(new Error('load ' + src)); document.head.append(s); });
  }
  async function call(fn, args) {
    const body = { fn, args: Object.assign({ token }, args || {}), opId: fn + '-' + Date.now() };
    try {
      if (isMock) { if (!window.WWHMock) await loadScript('../mock/mock-api.js'); return await window.WWHMock.handle(body); }
      const r = await fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body),
        redirect: 'follow', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
      const text = await r.text();
      if (r.status >= 400) return { ok: false, error: { code: 'server', message: 'Server error (HTTP ' + r.status + ')' } };
      try { return JSON.parse(text); } catch (e) { return { ok: false, error: { code: 'server', message: 'Server error (HTTP ' + r.status + ')' } }; }
    } catch (e) { return { ok: false, error: { code: 'network', message: 'No connection. Check your signal and try again.' } }; }
  }
  const isDead = r => !!(r && r.error && DEAD.indexOf(r.error.code) >= 0);
  const errText = r => (r && r.error && r.error.code === 'rate_limited' ? 'Please try again in a minute.' : (r && r.error && r.error.message) || 'Something went wrong. Please try again.');

  /* ---------- invoices the client just paid (this tab only) ---------- */
  function paying() {
    let m = {}; try { m = JSON.parse(sessionStorage.getItem('wwh.portal.paying') || '{}') || {}; } catch (e) { m = {}; }
    const now = Date.now(); Object.keys(m).forEach(k => { if (!(now - m[k] < PAY_TTL)) delete m[k]; });
    return m;
  }
  function setPaying(m) { try { sessionStorage.setItem('wwh.portal.paying', JSON.stringify(m)); } catch (e) { /* private mode */ } }
  const isProcessing = i => i.status === 'Processing' || (i.status === 'Open' && !!paying()[i.number]);

  /* ---------- screens ---------- */
  /* Pass 23b (P2): a link that stops working while the page is open (rotated, or the property changed hands) takes everything off the
   * screen: the whole page becomes the dead-link screen, the data kept for redraws is dropped, the timers stop, the footer and the TEST MODE
   * ribbon go, this tab's "just paid" note is cleared, and a reply still on its way is ignored when it lands. */
  function deadLink(msg) {
    dead = true; data = null; built = false; lastPaidMsg = '';
    clearTimeout(pollT); clearInterval(revalT); revalT = 0;
    try { sessionStorage.removeItem('wwh.portal.paying'); } catch (e) { /* private mode */ }
    const f = document.getElementById('p-footer'); f.replaceChildren(); f.hidden = true;
    document.getElementById('test-ribbon').hidden = true;
    view.replaceChildren(el('div', { id: 'dead-link', class: 'p-sec' },
      el('h1', { tabindex: '-1' }, 'This link isn’t active'),
      el('p', {}, msg || 'It may have been replaced with a newer link. Your account is fine — only the link changed.'),
      el('p', {}, 'To get your current link, reply to any email from Wright Way Landscaping or give us a call, and we will send it right over.')));
    view.querySelector('h1').focus({ preventScroll: true });
  }
  function failScreen(r) {
    view.replaceChildren(el('h1', { tabindex: '-1' }, 'Your account'), el('p', { class: 'error', role: 'alert' }, errText(r)),
      el('button', { type: 'button', class: 'btn btn-primary', id: 'p-retry', onclick: () => boot() }, 'Try again'));
  }

  function balanceBlock(d) {
    const open = d.invoices.filter(i => i.status === 'Open' || i.status === 'Processing'), anyProc = open.some(isProcessing);
    return el('section', { class: 'p-balance', id: 'p-balance', 'aria-labelledby': 'p-bal-label' },
      el('div', { class: 'p-bal-label', id: 'p-bal-label' }, 'Balance due'),
      el('div', { class: 'p-bal-amt', id: 'p-bal-amt' }, money(Math.max(0, d.balance_cents))),
      d.balance_cents <= 0 && !open.length ? el('p', { class: 'p-bal-ok' }, 'You’re all paid up. Thank you!') : null,
      anyProc ? el('p', { class: 'note p-msg', id: 'pay-processing', role: 'status' }, 'Payment processing. This page updates by itself once it goes through; a bank payment can take a few days.') : null,
      lastPaidMsg ? el('p', { class: 'note p-msg', id: 'pay-done', role: 'status' }, lastPaidMsg) : null,
      open.length ? el('ul', { class: 'p-due' }, open.map(i => {
        const due = i.total_cents - i.paid_cents, proc = isProcessing(i);
        return el('li', { 'data-number': i.number },
          el('div', { class: 'p-due-main' }, el('strong', {}, 'Invoice #' + i.number), el('small', {}, [i.service_from || i.service_to ? 'Service ' + fmtRange(i.service_from, i.service_to) : '', i.invoice_date ? 'sent ' + fmtShort(i.invoice_date) : ''].filter(Boolean).join(' · '))),
          el('span', { class: 'p-due-amt' }, money(due)),
          proc ? el('div', {}, el('span', { class: 'p-chip p-chip-proc' }, 'Payment processing'),
            i.pay_url ? el('div', {}, el('a', { href: i.pay_url, target: '_blank', rel: 'noopener noreferrer', class: 'p-pay-again', onclick: () => markPaying(i.number) }, 'Open the payment page again')) : null)
            : i.pay_url ? el('a', { href: i.pay_url, target: '_blank', rel: 'noopener noreferrer', class: 'btn btn-primary p-pay', id: 'pay-' + i.number, onclick: () => markPaying(i.number) }, 'Pay ' + money(due))
              : el('small', { class: 'muted' }, 'Pay from your invoice email'));
      })) : null);
  }
  function markPaying(num) {
    const m = paying(); m[num] = Date.now(); setPaying(m);
    setTimeout(() => { if (data) fill(data); schedulePoll(); }, 0);   // after the browser has opened the new tab
  }

  function planBlock(d) {
    return d.plan.length ? el('ul', { class: 'p-list' }, d.plan.map(x => el('li', {},
      el('div', { class: 'p-row' }, el('strong', {}, x.title), x.price_cents ? el('span', { class: 'n' }, money(x.price_cents) + (x.price_unit ? ' ' + x.price_unit : '')) : null),
      el('div', { class: 'p-meta' }, [x.frequency, x.property_label].filter(Boolean).join(' · ')),
      x.effective_from || x.effective_to ? el('div', { class: 'p-meta' }, [x.effective_from ? 'Since ' + fmtDate(x.effective_from) : '', x.effective_to ? 'through ' + fmtDate(x.effective_to) : ''].filter(Boolean).join(', ')) : null)))
      : el('p', { class: 'p-empty' }, 'No regular service on file right now.');
  }
  /* pass 29 (owner ask): All · Maintenance · Other services over the visits and invoices (default All); nothing is asked of the server */
  let svcView = 'all', svcBusy = false;
  const SVC = [['all', 'All'], ['maintenance', 'Maintenance'], ['other', 'Other services']];
  const shows = x => svcView === 'all' || !x.service_class || x.service_class === svcView || x.service_class === 'mixed';
  function svcBar(d) {
    if (!d.service && !d.upcoming.concat(d.invoices).some(x => x.service_class)) return '';
    return el('div', { class: 'p-svc', role: 'group', 'aria-label': 'Which services', id: 'p-svc' }, SVC.map(([k, t]) => el('button', { type: 'button', class: 'btn btn-sm p-svc-btn' + (k === svcView ? ' on' : ''),
      'aria-pressed': String(k === svcView), id: 'p-svc-' + k, onclick: e => { if (k === svcView || svcBusy) return; svcView = k; svcBusy = true; e.currentTarget.setAttribute('aria-busy', 'true');
        refresh().finally(() => { svcBusy = false; }); } }, t)),
      el('p', { class: 'muted small p-svc-help' }, 'Maintenance is your mowing, lawn treatments and other regular care. Other services are everything else.'),
      svcView !== 'all' && d.service_balance_cents !== null && d.balance_cents > 0 ? el('p', { class: 'small p-svc-bal', id: 'p-svc-bal' }, 'Of your balance, ' + money(d.service_balance_cents) + ' is for ' + (svcView === 'maintenance' ? 'maintenance' : 'other services') + '.') : null);
  }
  function drawHistory(d) {
    const v = Object.assign({}, d, { upcoming: d.upcoming.filter(shows), invoices: d.invoices.filter(shows) });
    document.getElementById('p-svc-slot').replaceChildren(svcBar(d));
    document.getElementById('p-up-body').replaceChildren(upcomingBlock(v));
    document.getElementById('p-inv-body').replaceChildren(invoiceBlock(v));
  }
  function upcomingBlock(d) {
    const box = el('div', {}), N = 8;
    const draw = all => box.replaceChildren(d.upcoming.length ? el('ul', { class: 'p-list' }, (all ? d.upcoming : d.upcoming.slice(0, N)).map(x => {
      const t = dOf(x.date);
      return el('li', { class: 'p-date' },
        el('div', { class: 'p-cal', 'aria-hidden': 'true' }, el('span', {}, t.toLocaleDateString([], { month: 'short' })), el('b', {}, String(t.getDate()))),
        el('div', {}, el('strong', {}, t.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })), el('div', { class: 'p-meta' }, [x.title, x.property_label].filter(Boolean).join(' · '))));
    })) : el('p', { class: 'p-empty' }, 'Nothing scheduled in the next 60 days.'),
      !all && d.upcoming.length > N ? el('button', { type: 'button', class: 'btn btn-ghost p-more', id: 'up-all', onclick: () => draw(true) }, 'Show all ' + d.upcoming.length + ' visits') : null,
      d.upcoming.length ? el('p', { class: 'muted small' }, 'Dates can move for weather. We will let you know about big changes.') : null);
    draw(false);
    return box;
  }
  function invoiceBlock(d) {
    const box = el('div', {}), N = 12;
    const chip = i => isProcessing(i) ? el('span', { class: 'p-chip p-chip-proc' }, 'Processing')
      : el('span', { class: 'p-chip p-chip-' + i.status.toLowerCase() }, i.status === 'Paid' ? 'Paid' : i.status === 'Void' ? 'Void' : 'Open');
    const draw = all => box.replaceChildren(d.invoices.length ? el('ul', { class: 'p-list', id: 'p-inv-list' }, (all ? d.invoices : d.invoices.slice(0, N)).map(i => el('li', { 'data-number': i.number, 'data-status': i.status },
      el('div', { class: 'p-row' }, el('span', {}, el('strong', {}, 'Invoice #' + i.number), ' ', chip(i)), el('span', { class: 'n' }, money(i.total_cents))),
      el('div', { class: 'p-meta' }, 'Date of service: ' + (fmtRange(i.service_from, i.service_to) || '—')),
      el('div', { class: 'p-meta' }, 'Invoice date: ' + (fmtShort(i.invoice_date) || '—')),
      i.status === 'Open' && i.paid_cents > 0 ? el('div', { class: 'p-meta' }, 'Paid so far ' + money(i.paid_cents) + ' · ' + money(i.total_cents - i.paid_cents) + ' left') : null,
      i.service_class === 'mixed' && i.service_cents ? el('div', { class: 'p-meta p-split' }, 'Maintenance ' + money(i.service_cents.maintenance) + ' · Other services ' + money(i.service_cents.other)) : null)))
      : el('p', { class: 'p-empty' }, 'No invoices yet.'),
      !all && d.invoices.length > N ? el('button', { type: 'button', class: 'btn btn-ghost p-more', id: 'inv-all', onclick: () => draw(true) }, 'Show all ' + d.invoices.length + ' invoices') : null);
    draw(false);
    return box;
  }

  function prefsBlock(d) {
    const msg = el('p', { id: 'pref-msg', 'aria-live': 'polite', class: 'p-msg' });
    const sw = (id, title, sub, on) => {
      const inp = el('input', { type: 'checkbox', role: 'switch', id, checked: on || false });
      return { inp, row: el('label', { class: 'p-switch', for: id }, el('span', { class: 'p-switch-text' }, el('strong', {}, title), el('small', {}, sub)), inp) };
    };
    const rc = sw('pref-receipts', 'Payment receipts', 'Email me a receipt each time a payment goes through.', d.prefs.receipts);
    const nlOn = d.prefs.newsletter !== 'off';
    const nl = d.prefs.newsletter_available ? sw('pref-newsletter', 'Newsletter', 'Seasonal lawn and garden tips, a few times a year.', nlOn) : null;
    async function save(inp, args) {
      const was = !inp.checked;
      prefBusy = true; inp.disabled = true; msg.replaceChildren(el('span', { class: 'muted' }, 'Saving…'));
      const r = await call('publicPortalSetPrefs', args);
      prefBusy = false; inp.disabled = false;
      if (dead) return;
      if (isDead(r)) return deadLink();
      if (!r.ok) { inp.checked = was; msg.replaceChildren(el('span', { class: 'error', role: 'alert' }, errText(r))); return; }
      const before = data.prefs.newsletter;
      data.prefs = pick({ prefs: r.data.prefs }).prefs;
      if (args.newsletter !== undefined && (args.newsletter ? data.prefs.newsletter === 'off' : data.prefs.newsletter !== 'off')) {
        // the server could not change Mailchimp (blocked or failed): it answers with the newsletter state unchanged
        drawPrefs(); document.getElementById('pref-msg').replaceChildren(el('span', { class: 'error', role: 'alert' }, 'Couldn’t update the newsletter right now. Please try again later.'));
        return;
      }
      drawPrefs(args.newsletter !== undefined ? (data.prefs.newsletter === 'pending' ? '' : data.prefs.newsletter === 'on' ? 'You’re signed up. Thanks!' : before === 'off' ? '' : 'You’re unsubscribed from the newsletter.')
        : (data.prefs.receipts ? 'Receipts on.' : 'Receipts off. You can still see every payment here.'));
    }
    rc.inp.addEventListener('change', () => save(rc.inp, { receipts: rc.inp.checked }));
    if (nl) nl.inp.addEventListener('change', () => save(nl.inp, { newsletter: nl.inp.checked }));
    return [rc.row, nl ? nl.row : null,
      nl && d.prefs.newsletter === 'pending' ? el('p', { class: 'note p-pending', id: 'nl-pending', role: 'status' }, 'Almost done: check your email to confirm. Mailchimp just sent you a confirmation link.') : null,
      msg];
  }
  function drawPrefs(said) {
    const box = document.getElementById('p-prefs'); if (!box) return;
    box.replaceChildren(...prefsBlock(data).filter(Boolean));
    if (said) document.getElementById('pref-msg').replaceChildren(el('span', { class: 'muted' }, said));
  }

  function requestBlock() {
    const box = el('div', { id: 'p-req' });
    const form = () => {
      const ta = el('textarea', { id: 'req-text', rows: '4', maxlength: '1000', placeholder: 'For example: Can you add a hedge trim next visit? Or: Please skip next week, we have a party.' });
      const count = el('div', { class: 'p-count', id: 'req-count', 'aria-live': 'off' }, '0 / 1,000');
      const msg = el('div', { id: 'req-msg', 'aria-live': 'polite' });
      const send = el('button', { type: 'button', class: 'btn btn-primary', id: 'req-send', disabled: true, onclick: async () => {
        const m = ta.value.trim(); if (!m) return;
        send.disabled = true; ta.disabled = true; msg.replaceChildren(el('p', { class: 'muted' }, 'Sending…'));
        const r = await call('publicPortalRequest', { message: m });
        ta.disabled = false;
        if (dead) return;
        if (isDead(r)) return deadLink();
        if (!r.ok) { send.disabled = false; msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, r.error && r.error.code === 'rate_limited'
          ? 'We have had a lot of messages from this page today. Please call us, or try again tomorrow.' : errText(r))); return; }
        box.replaceChildren(el('div', { class: 'p-thanks', id: 'req-done', role: 'status' }, el('strong', {}, 'Thanks, we got it.'), el('p', {}, 'The office will get back to you, usually within one business day.')),
          el('button', { type: 'button', class: 'btn btn-ghost', id: 'req-again', onclick: () => { form(); document.getElementById('req-text').focus(); } }, 'Send another'));
      } }, 'Send to the office');
      ta.addEventListener('input', () => { count.textContent = ta.value.length.toLocaleString() + ' / 1,000'; send.disabled = !ta.value.trim(); });
      box.replaceChildren(el('label', { for: 'req-text' }, 'What can we help with?'), ta, count, send, msg);
    };
    form();
    return box;
  }

  // pass 29 (§5): newest first, date + first name; an empty list draws no section at all
  function notesBlock(d) {
    return el('ul', { class: 'p-list p-notes-list', id: 'p-notes-list' }, d.notes.map(x => el('li', { class: 'p-note' },
      el('div', { class: 'p-meta' }, [x.date ? fmtDate(x.date) : '', x.author].filter(Boolean).join(' · ')), el('p', { class: 'p-note-body' }, x.body))));
  }

  function footer(d) {
    const f = document.getElementById('p-footer'), b = d.business;
    f.replaceChildren(el('strong', {}, b.name), el('div', {}, 'Questions about your account? We are happy to help.'),
      el('div', { class: 'p-contact' }, b.phone ? el('a', { href: telHref(b.phone), id: 'p-phone' }, 'Call ' + b.phone) : null, b.email ? el('a', { href: 'mailto:' + b.email, id: 'p-email' }, b.email) : null));
    f.hidden = false;
  }

  const sec = (id, title, ...kids) => el('section', { class: 'p-sec', id, 'aria-labelledby': id + '-h' }, el('h2', { id: id + '-h' }, title), ...kids);
  function fill(d) {
    data = d;
    document.getElementById('test-ribbon').hidden = !d.test_mode;
    if (!built) {
      const name = d.client.display_name;
      view.replaceChildren(el('h1', { tabindex: '-1', id: 'p-greet' }, name ? 'Hi, ' + name : 'Your account'),
        el('p', { class: 'p-sub' }, 'Your account with ' + d.business.name),
        el('div', { id: 'p-bal-slot' }),
        sec('p-plan', 'Your plan', el('div', { id: 'p-plan-body' })),
        el('div', { id: 'p-svc-slot' }),
        sec('p-upcoming', 'Upcoming visits', el('div', { id: 'p-up-body' })),
        el('div', { id: 'p-notes-slot' }),
        sec('p-invoices', 'Invoice history', el('div', { id: 'p-inv-body' })),
        sec('p-prefs-sec', 'Preferences', el('div', { id: 'p-prefs' })),
        sec('p-request', 'Request work or ask a question', el('p', { class: 'muted small' }, 'Goes straight to our office. For anything urgent, please call.'), requestBlock()));
      built = true;
      view.querySelector('h1').focus({ preventScroll: true });
    }
    document.getElementById('p-bal-slot').replaceChildren(balanceBlock(d));
    document.getElementById('p-plan-body').replaceChildren(planBlock(d));
    document.getElementById('p-notes-slot').replaceChildren(d.notes.length ? sec('p-notes', 'Notes from Wright Way', notesBlock(d)) : '');
    drawHistory(d);
    if (!prefBusy) drawPrefs();
    footer(d);
  }

  // pass 23b: a refresh that fails (server_error, busy, no connection) leaves the page as it is and says so in one line at the top
  function note(t) {
    let n = document.getElementById('p-note');
    if (!t) { if (n) n.remove(); return; }
    if (!n) { n = el('p', { id: 'p-note', class: 'note p-msg', role: 'status' }); const g = document.getElementById('p-greet'); if (g) g.after(n); else return; }
    n.textContent = t;
  }
  /* ---------- refresh: whenever the page comes back into view or gets focus, every 5 minutes while open, and every 15 s while a payment
   * is processing (pass 23b P2: before, only on return from the payment tab, so a rotated link kept showing the account until a reload) ---------- */
  function refresh() {
    if (dead) return Promise.resolve();
    if (refreshing) return refreshing;   // focus + visibilitychange together: one call
    refreshing = refresh1().finally(() => { refreshing = null; });
    return refreshing;
  }
  async function refresh1() {
    const r = await call('publicPortalGet', { service: svcView });   // pass 29: the view (All / Maintenance / Other services); the server filters the rows
    if (dead) return;
    if (isDead(r)) return deadLink();
    if (!r.ok) { note(errText(r)); return; }   // keep what is on screen with the message above it (pass 23b: server_error / busy); the next refresh tries again
    note('');
    const d = pick(r.data), m = paying(), was = Object.keys(m);
    was.forEach(n => { const i = d.invoices.find(x => x.number === n); if (!i || i.status !== 'Open') { delete m[n]; if (i && i.status === 'Paid') lastPaidMsg = 'Payment received for invoice #' + n + '. Thank you!'; } });
    setPaying(m);
    fill(d);
    schedulePoll();
  }
  function schedulePoll() {
    clearTimeout(pollT);
    if (data && data.invoices.some(i => i.status === 'Processing' || (i.status === 'Open' && paying()[i.number]))) pollT = setTimeout(() => { if (document.visibilityState !== 'hidden') refresh(); else schedulePoll(); }, POLL_MS);
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && built) refresh(); });
  window.addEventListener('focus', () => { if (built) refresh(); });
  function tick() { if (built && !dead && document.visibilityState !== 'hidden') refresh(); }
  function startReval() { clearInterval(revalT); revalT = setInterval(tick, REVAL_MS); }

  async function boot() {
    if (!/^[0-9a-fA-F]{64}$/.test(token)) return deadLink('This link is incomplete. Open it again from your email, or ask us for a new one.');
    const r = await call('publicPortalGet', { service: svcView });
    if (isDead(r)) return deadLink();
    if (!r.ok) return failScreen(r);
    fill(pick(r.data));
    schedulePoll();
    startReval();
  }
  // test hooks (pwa-smoke): refresh() is what a return to the page runs; tick() is what the 5-minute timer runs
  window.WWHPortal = { refresh, pick, tick, revalMs: REVAL_MS, timerOn: () => !!revalT, hasData: () => data !== null };
  boot();
})();

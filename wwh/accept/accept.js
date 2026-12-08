/* accept.js — the public quote page (no sign-in). The link is …/accept/#<token>; the token is the only credential and
 * never leaves this page except in the POST body to the API (the hash is not sent to servers or in the Referer).
 * Non-Robot quotes: click-to-accept (name and email optional). Robot agreements: typed full name + "I agree" + Sign;
 * the page reads its own IP from api.ipify.org (blank if blocked) and the server stores it as client-reported.
 * With a blank API_URL (local testing) it answers from ../mock/mock-api.js instead. Text goes in with textContent only;
 * the terms HTML (owner-written, from TermsTemplates) is passed through a small tag whitelist before it is shown. */
(function () {
  'use strict';
  const CFG = window.WWH || {}, isMock = !CFG.API_URL, view = document.getElementById('view');
  // Links are #<token>; Stripe Checkout returns to #pm=ok&token=<token> or #pm=skip&token=<token> (session 4).
  const hash = decodeURIComponent((location.hash || '').replace(/^#\/?/, '')).trim();
  const back = /^pm=(ok|skip)&token=([0-9a-fA-F]{64})$/.exec(hash);
  const token = back ? back[2] : hash, pmReturn = back ? back[1] : '';
  let q = null;

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v === false || v === null || v === undefined) return;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'class') n.className = v; else n.setAttribute(k, v === true ? '' : v);
    });
    kids.flat().forEach(c => { if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : String(c)); });
    return n;
  }
  const money = c => { const n = Number(c) || 0, p = (Math.abs(n) / 100).toFixed(2).split('.'); return (n <= -0.5 ? '-$' : '$') + p[0].replace(/\B(?=(\d{3})+$)/g, ',') + '.' + p[1]; };
  const fmtDate = ymd => { if (!ymd) return ''; const d = new Date(String(ymd).slice(0, 10) + 'T12:00:00'); return isNaN(d) ? ymd : d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' }); };
  const fmtWhen = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString([], { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  function show(title, ...kids) {
    view.replaceChildren(el('h1', { tabindex: '-1' }, title), ...kids.flat().filter(Boolean));
    view.querySelector('h1').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  /* ---------- API (plain text POST, no credentials, so no CORS preflight) ---------- */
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

  /* ---------- terms HTML: whitelist of simple formatting tags, no attributes ---------- */
  const OK_TAGS = { P: 1, BR: 1, H2: 1, H3: 1, H4: 1, UL: 1, OL: 1, LI: 1, STRONG: 1, B: 1, EM: 1, I: 1, U: 1, SMALL: 1 };
  function safeTerms(html) {
    const doc = new DOMParser().parseFromString('<div>' + String(html || '') + '</div>', 'text/html'), out = document.createElement('div');
    (function copy(src, dst) {
      src.childNodes.forEach(n => {
        if (n.nodeType === 3) { dst.append(n.textContent); return; }
        if (n.nodeType !== 1 || /^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|TEMPLATE)$/.test(n.tagName)) return;
        if (OK_TAGS[n.tagName]) { const c = document.createElement(n.tagName.toLowerCase()); dst.append(c); copy(n, c); } else copy(n, dst);
      });
    })(doc.body.firstChild || doc.body, out);
    return out;
  }

  /* ---------- pieces ---------- */
  const recurring = () => q.kind === 'Recurring' || q.kind === 'Commercial';
  function addressLine(p) { return [p.address1, p.address2, p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '); }
  function lineTable() {
    const rate = (Number(q.tax_rate_bp) / 100).toFixed(2).replace(/\.?0+$/, '');
    return el('table', { class: 'qtable' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Service'), el('th', { class: 'n' }, 'Qty'), el('th', { class: 'n' }, 'Each'), el('th', { class: 'n' }, 'Price'))),
      el('tbody', {}, q.lines.map(l => el('tr', {},
        el('td', {}, l.name, l.cadence || l.inclusion === 'AddOn' ? el('small', {}, [l.cadence, l.inclusion === 'AddOn' ? 'optional add-on' : ''].filter(Boolean).join(' · ')) : null),
        el('td', { class: 'n' }, String(l.qty)), el('td', { class: 'n' }, money(l.price_cents)), el('td', { class: 'n' }, money(l.amount_cents))))),
      el('tfoot', {},
        el('tr', {}, el('td', { colspan: '3' }, 'Subtotal'), el('td', { class: 'n' }, money(q.subtotal_cents))),
        el('tr', {}, el('td', { colspan: '3' }, q.tax_exempt ? 'Tax (exempt)' : 'Estimated tax (' + rate + '%)'), el('td', { class: 'n' }, money(q.tax_cents))),
        el('tr', { class: 'grand' }, el('td', { colspan: '3' }, recurring() ? 'Total per visit' : 'Total'), el('td', { class: 'n' }, money(q.total_cents)))));
  }
  function terms(open) {
    return el('details', { class: 'terms', open: open || false }, el('summary', {}, (q.terms.title || 'Terms') + ' (tap to read)'), el('div', { class: 'terms-body' }, safeTerms(q.terms.body_html)));
  }
  function contactLine() {
    const b = q.business || {};
    return el('p', { class: 'muted small' }, 'Questions? ', b.phone ? el('a', { href: 'tel:' + String(b.phone).replace(/[^\d+]/g, '') }, 'Call ' + b.phone) : 'Reply to the email this link came in',
      b.email ? [' or email ', el('a', { href: 'mailto:' + b.email }, b.email)] : null, '.');
  }
  function errorBox(r) { return el('p', { class: 'error', role: 'alert' }, (r.error && r.error.message) || 'Something went wrong. Please try again.'); }

  /* ---------- screens ---------- */
  function expired(msg) {
    show('This link is no longer active', el('p', {}, msg || 'It may have expired, been replaced by a newer link, or already been answered.'),
      el('p', {}, 'Please contact Wright Way Landscaping for a new link.'));
  }

  // Optional: save a card or bank account for future invoices (setup-mode Stripe Checkout; nothing is charged).
  function pmBlock(extra) {
    if (pmReturn === 'ok') return el('p', { class: 'note', id: 'pm-msg' }, extra && extra.pm_status === 'Saved' ? 'Payment method saved. Thank you!' : 'Thanks! We are confirming your payment method.');
    if (pmReturn === 'skip') return el('p', { class: 'muted', id: 'pm-msg' }, 'No payment method saved. You can pay each invoice by card or bank from the invoice email.');
    if (!extra || !extra.checkout_url) return null;
    return el('div', { class: 'pm' }, el('a', { href: extra.checkout_url, class: 'btn btn-ghost btn-xl', id: 'save-pm', rel: 'noopener' }, 'Save a payment method (optional)'),
      el('p', { class: 'muted small' }, 'Card or bank account, saved securely with Stripe for your future invoices. Nothing is charged now.'));
  }

  // Pass 23: the client's account page (portal/#<64 hex>): portal_url comes only on the publicAccept / publicSign reply; hidden when missing.
  function portalLink(extra) {
    const u = String((extra && extra.portal_url) || (q && q.portal_url) || '');
    if (!/^https?:\/\/[^\s#]+\/portal\/#[0-9a-fA-F]{64}$/.test(u)) return null;
    return el('div', { class: 'acc-portal' }, el('a', { href: u, class: 'btn btn-ghost btn-xl', id: 'portal-link', rel: 'noopener' }, 'Your account page'),
      el('p', { class: 'muted small' }, 'See your plan, upcoming visits and invoices, and pay online. Bookmark it; the link is just for you.'));
  }

  function doneScreen(extra) {
    const signed = q.status === 'Signed' || !!q.signed_at, who = q.accepted_by ? ', ' + q.accepted_by.split(' ')[0] : '';
    show(signed ? 'Signed. Thank you' + who + '!' : 'Accepted. Thank you' + who + '!',
      el('div', { class: 'thanks' },
        el('p', {}, (signed ? 'Your agreement was signed ' : 'Your quote was accepted ') + fmtWhen(q.signed_at || q.accepted_at) + '.'),
        el('p', {}, el('strong', {}, 'What happens next: '), signed ? 'we will call you to set an installation date for your robot mower.' : 'we will confirm your start date and put your first visit on the schedule.'),
        el('p', {}, q.payment_note)),
      pmBlock(extra),
      portalLink(extra),
      extra && extra.emailed_to ? el('p', {}, 'A signed copy was emailed to ' + extra.emailed_to + '.') : (signed ? el('p', {}, 'We will email you a signed copy.') : null),
      el('p', { class: 'acc-addr' }, addressLine(q.property)), lineTable(), terms(false), contactLine());
  }

  function declinePanel(box) {
    const ta = el('textarea', { id: 'reason', rows: '3', maxlength: '500', placeholder: 'Optional: tell us why' });
    const go = el('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => {
      go.disabled = true;
      const r = await call('publicDecline', { reason: ta.value.trim() });
      if (r.ok) return show('Thanks for letting us know', el('p', {}, 'We have marked this quote as declined. If anything changes, just get in touch.'), contactLine());
      go.disabled = false;
      if (r.error && r.error.code === 'expired') return expired();
      box.append(errorBox(r));
    } }, 'Decline this quote');
    box.replaceChildren(el('label', { for: 'reason' }, 'Decline this quote?'), ta, go);
    ta.focus();
  }

  function quoteScreen() {
    const robot = !!q.needs_signature, first = q.client_first_name ? ' for ' + q.client_first_name : '';
    const msg = el('div', { 'aria-live': 'polite' }), declineBox = el('div', {});
    const nameIn = el('input', { id: 'name', type: 'text', autocomplete: 'name', maxlength: '120', required: robot || false });
    const emailIn = el('input', { id: 'email', type: 'email', autocomplete: 'email', maxlength: '200', inputmode: 'email' });
    const agree = el('input', { id: 'agree', type: 'checkbox' });
    const act = el('button', { type: 'button', class: 'btn btn-primary btn-xl', id: robot ? 'sign' : 'accept', onclick: () => (robot ? sign() : accept()) }, robot ? 'Sign' : 'Accept quote');
    async function accept() {
      act.disabled = true; msg.replaceChildren(el('p', { class: 'muted' }, 'Sending…'));
      const r = await call('publicAccept', { name: nameIn.value.trim(), email: emailIn.value.trim(), agent: navigator.userAgent });
      act.disabled = false;
      if (r.ok) { q = r.data; return doneScreen(r.data); }
      if (r.error && r.error.code === 'expired') return expired();
      msg.replaceChildren(errorBox(r));
    }
    async function sign() {
      if (nameIn.value.trim().length < 2) { msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, 'Type your full name to sign.')); nameIn.focus(); return; }
      if (!agree.checked) { msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, 'Tick the box to agree to the Robot Rental Agreement.')); agree.focus(); return; }
      act.disabled = true; msg.replaceChildren(el('p', { class: 'muted' }, 'Signing…'));
      let ip = '';
      try {
        const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 3500);
        const r = await fetch('https://api.ipify.org?format=json', { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
        clearTimeout(t); ip = String((await r.json()).ip || '');
      } catch (e) { ip = ''; }   // blocked or offline: signed without an IP, which the server records as not available
      const r = await call('publicSign', { name: nameIn.value.trim(), email: emailIn.value.trim(), agree: true, ip, agent: navigator.userAgent });
      act.disabled = false;
      if (r.ok) { q = r.data; return doneScreen(r.data); }
      if (r.error && r.error.code === 'expired') return expired();
      msg.replaceChildren(errorBox(r));
    }
    show((robot ? 'Agreement' : 'Quote') + first,
      el('p', { class: 'acc-addr' }, addressLine(q.property)),
      lineTable(),
      recurring() ? el('p', { class: 'muted small' }, 'Prices are per visit. Each visit is billed after it is done.') : null,
      q.quote_note ? el('div', { class: 'note' }, q.quote_note) : null,
      q.valid_until ? el('p', { class: 'muted' }, 'Quote valid until ' + fmtDate(q.valid_until) + '.') : null,
      terms(robot),
      el('p', {}, q.payment_note),
      robot ? [el('label', { for: 'name' }, 'Full name (required)'), nameIn, el('label', { for: 'email' }, 'Email (optional)'), emailIn,
        el('label', { class: 'check', for: 'agree' }, agree, el('span', {}, 'I have read and agree to the Robot Rental Agreement'))]
        : [el('label', { for: 'name' }, 'Your name (optional)'), nameIn, el('label', { for: 'email' }, 'Email (optional)'), emailIn],
      act, msg,
      robot ? el('p', { class: 'muted small' }, 'Signing records your name, the time, your browser and your internet address with a copy of this agreement.') : null,
      contactLine(),
      el('a', { href: '#' + token, class: 'decline-link', id: 'decline', onclick: e => { e.preventDefault(); declinePanel(declineBox); } }, robot ? 'Not right for you? Decline this agreement' : 'Not right for you? Decline this quote'),
      declineBox);
  }

  async function boot() {
    if (!/^[0-9a-fA-F]{64}$/.test(token)) return expired('This link is incomplete. Open it again from your email, or ask us for a new one.');
    const r = await call('publicGetAgreement', {});
    if (!r.ok) {
      if (r.error && r.error.code === 'expired') return expired();
      return show('Your quote', errorBox(r), el('button', { type: 'button', class: 'btn btn-primary', onclick: boot }, 'Try again'));
    }
    q = r.data;
    if (r.data.link === 'done') {
      if (pmReturn === 'ok') { const pm = await call('publicPaymentMethod', {}); return doneScreen(pm.ok ? pm.data : {}); }
      return doneScreen();
    }
    quoteScreen();
  }
  boot();
})();

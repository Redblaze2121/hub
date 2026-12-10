/* request.js — the public "Request a quote" page (no sign-in; pass 29 §8). Name, phone, email, address, what they need, and an OPTIONAL
 * "When are you available?" section: the next 7 days (today included) x Morning / Midday / Afternoon / Evening (finger-sized toggles) + a note.
 * It shows nothing about our calendar: no slots, no busy days, no times we have — only the client's own choices go out.
 * Sends publicQuoteRequest {name, phone?, email?, address?, city?, zip?, service?, message?, availability?: {days: [{date, parts: ['Morning' |
 * 'Midday' | 'Afternoon' | 'Evening']}], note?}, website (honeypot, must stay empty)} -> {received: true}. The request becomes a lead in the Hub (Inbox + Pipeline); the Hub may suggest a
 * site-visit time to the office, and a PERSON confirms it with the client. This page never books anything.
 * With a blank API_URL (local testing) it answers from ../mock/mock-api.js. Text goes in with textContent only. */
(function () {
  'use strict';
  const CFG = window.WWH || {}, isMock = !CFG.API_URL, view = document.getElementById('view');
  const PARTS = [['Morning', 'Morning', '8–11'], ['Midday', 'Midday', '11–2'], ['Afternoon', 'Afternoon', '2–5'], ['Evening', 'Evening', '5–8']];   // Builder S: Morning 08-11, Midday 11-14, Afternoon 14-17, Evening 17-20
  const SERVICES = ['', 'Weekly mowing', 'Every other week mowing', 'Bed care / weeding', 'Shrub trimming', 'Mulch', 'Leaf cleanup', 'Robot mower rental', 'Landscape project', 'Something else'];
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v === false || v === null || v === undefined) return;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'class') n.className = v; else n.setAttribute(k, v === true ? '' : v);
    });
    kids.flat(3).forEach(c => { if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : String(c)); });
    return n;
  }
  const localYmd = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dayName = (ymd, i) => { const d = new Date(ymd + 'T12:00:00Z'), w = d.toLocaleDateString([], { weekday: 'long', timeZone: 'UTC' }), md = d.toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return (i === 0 ? 'Today · ' : i === 1 ? 'Tomorrow · ' : '') + w + ', ' + md; };
  function loadScript(src) { return new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => fail(new Error('load ' + src)); document.head.append(s); }); }
  async function call(fn, args) {
    const body = { fn, args, opId: fn + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) };
    try {
      if (isMock) { if (!window.WWHMock) await loadScript('../mock/mock-api.js'); return await window.WWHMock.handle(body); }
      const r = await fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
      const text = await r.text();
      if (r.status >= 400) return { ok: false, error: { code: 'server', message: 'Something went wrong on our side. Please try again, or call us.' } };
      try { return JSON.parse(text); } catch (e) { return { ok: false, error: { code: 'server', message: 'Something went wrong on our side. Please try again, or call us.' } }; }
    } catch (e) { return { ok: false, error: { code: 'network', message: 'No connection. Check your signal and try again.' } }; }
  }
  const inp = (id, extra) => el('input', Object.assign({ id, type: 'text', autocomplete: 'off' }, extra || {}));
  const fld = (label, input, opt) => el('div', { class: 'fld' }, el('label', { for: input.id }, label, opt ? el('span', { class: 'rq-opt' }, ' (optional)') : null), input);

  function draw() {
    const today = localYmd(new Date()), days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
    const f = { name: inp('rq-name', { autocomplete: 'name', maxlength: '80', autocapitalize: 'words', required: true }), phone: inp('rq-phone', { type: 'tel', autocomplete: 'tel', inputmode: 'tel', maxlength: '20' }),
      email: inp('rq-email', { type: 'email', autocomplete: 'email', maxlength: '120' }), addr: inp('rq-addr', { autocomplete: 'street-address', maxlength: '120' }),
      city: inp('rq-city', { autocomplete: 'address-level2', maxlength: '60' }), zip: inp('rq-zip', { autocomplete: 'postal-code', inputmode: 'numeric', maxlength: '5' }),
      service: el('select', { id: 'rq-service' }, SERVICES.map(s => el('option', { value: s }, s || 'Choose one'))),
      message: el('textarea', { id: 'rq-msg', rows: '3', maxlength: '1000', placeholder: 'Anything we should know (size of the yard, gate, dog…)' }),
      when: el('textarea', { id: 'rq-when-note', rows: '2', maxlength: '300', placeholder: 'e.g. after 4 on weekdays; call before coming' }),
      hp: el('input', { id: 'rq-website', type: 'text', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' }) };
    const grid = el('ul', { class: 'rq-days', id: 'rq-days' }, days.map((d, i) => el('li', { class: 'rq-day', 'data-date': d },
      el('span', { class: 'rq-dname', id: 'rq-d-' + d }, dayName(d, i)),
      el('div', { class: 'rq-parts', role: 'group', 'aria-labelledby': 'rq-d-' + d }, PARTS.map(([k, label]) => el('label', { class: 'rq-part' },
        el('input', { type: 'checkbox', name: 'avail', value: k, 'data-date': d, id: 'rq-' + d + '-' + k.toLowerCase(), 'aria-label': dayName(d, i) + ': ' + label + ' (' + PARTS.find(p => p[0] === k)[2] + ')' }), el('span', {}, label, el('small', { class: 'rq-hrs' }, PARTS.find(p => p[0] === k)[2]))))))));
    const out = el('div', { id: 'rq-out', 'aria-live': 'polite' });
    const bad = (t, focus) => { out.replaceChildren(el('p', { class: 'error', role: 'alert' }, t)); if (focus) focus.focus(); };
    const send = el('button', { type: 'submit', class: 'btn btn-primary', id: 'rq-send' }, 'Send request');
    const form = el('form', { class: 'rq-form', id: 'rq-form', novalidate: true, onsubmit: async e => {
      e.preventDefault();
      const v = { name: f.name.value.trim(), phone: f.phone.value.trim(), email: f.email.value.trim(), address1: f.addr.value.trim(), city: f.city.value.trim(), zip: f.zip.value.trim() };
      if (!v.name) return bad('Please tell us your name.', f.name);
      if (!v.phone && !v.email) return bad('Please give a phone number or an email so we can reach you.', f.phone);
      if (v.phone && v.phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '').length !== 10) return bad('The phone number needs 10 digits.', f.phone);
      if (v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) return bad('That email does not look right.', f.email);
      if (v.zip && !/^\d{5}$/.test(v.zip)) return bad('The zip code is 5 digits.', f.zip);
      const picked = {};
      grid.querySelectorAll('input:checked').forEach(c => { (picked[c.dataset.date] = picked[c.dataset.date] || []).push(c.value); });
      const avDays = days.filter(d => picked[d]).map(d => ({ date: d, parts: PARTS.map(p => p[0]).filter(k => picked[d].indexOf(k) >= 0) }));
      const args = Object.assign({ name: v.name, website: f.hp.value }, ...['phone', 'email', 'city', 'zip'].filter(k => v[k]).map(k => ({ [k]: v[k] })), v.address1 ? { address: v.address1 } : {},
        f.service.value ? { service: f.service.value } : {}, f.message.value.trim() ? { message: f.message.value.trim() } : {},
        avDays.length || f.when.value.trim() ? { availability: Object.assign({ days: avDays }, f.when.value.trim() ? { note: f.when.value.trim() } : {}) } : {});
      send.disabled = true; out.replaceChildren(el('p', { class: 'muted' }, 'Sending…'));
      const r = await call('publicQuoteRequest', args);
      send.disabled = false;
      if (!r || !r.ok) return bad((r && r.error && (r.error.code === 'rate_limited' ? 'Please try again in a minute.' : r.error.message)) || 'Something went wrong. Please try again, or call us.');
      view.replaceChildren(el('h1', { tabindex: '-1' }, 'Thank you!'), el('section', { class: 'p-sec rq-done', id: 'rq-done' },
        el('p', {}, 'We got your request' + (v.name ? ', ' + v.name.split(' ')[0] : '') + '.'),
        el('p', {}, avDays.length ? 'We will contact you to confirm a time to come by, using the times you gave us.' : 'We will contact you soon to set up a time to come by.'),
        el('p', { class: 'muted small' }, 'Nothing is booked until we confirm it with you.')));
      view.querySelector('h1').focus();
    } },
      el('section', { class: 'p-sec' }, el('h2', {}, 'About you'), fld('Name', f.name), el('div', { class: 'rq-grid2' }, fld('Phone', f.phone), fld('Email', f.email)),
        el('p', { class: 'muted small rq-hint' }, 'A phone number or an email is enough.'),
        fld('Service address', f.addr, true), el('div', { class: 'rq-grid2' }, fld('City', f.city, true), fld('Zip', f.zip, true)),
        el('div', { class: 'rq-hp', 'aria-hidden': 'true' }, el('label', { for: 'rq-website' }, 'Website (leave empty)'), f.hp)),
      el('section', { class: 'p-sec' }, el('h2', {}, 'What do you need?'), fld('Service', f.service, true), fld('Details', f.message, true)),
      el('section', { class: 'p-sec', id: 'rq-avail', 'aria-describedby': 'rq-avail-help' }, el('h2', {}, 'When are you available?', el('span', { class: 'rq-opt' }, ' (optional)')),
        el('p', { class: 'muted small', id: 'rq-avail-help' }, 'Tap the times that work for you to have us stop by and look at the property. Skip this if you prefer; we will call you.'),
        grid, fld('Anything about timing?', f.when, true)),
      out, send);
    view.replaceChildren(el('h1', { tabindex: '-1' }, 'Request a quote'), el('p', { class: 'p-sub' }, 'Wright Way Landscaping · Denton, Texas'), form);
  }
  draw();
})();

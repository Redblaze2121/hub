/* app.js — Wright Way Hub PWA core: shared helpers, top bar (clock, logo + sync indicator, avatar menu), hash router,
 * sign-in and boot. Screens live in crew.js (Route, Job, Sync) and owner.js (Schedule, Visit, Clients, Property,
 * Estimates, Invoices, Approvals, Settings); they register themselves on window.WWHApp before boot runs
 * (all three scripts are deferred, so they run in order before DOMContentLoaded).
 * Layout: UI_NOTES (Justin, 2026-11-27/28). Top bar = crew clock (left), logo with "Updated N min ago ↻" under it
 * (centre; tap = sync now: send the queue and reload the screen), avatar menu with sync dot and queue count (right).
 * Crew get two bottom tabs (Route, Job) and a small third one (All jobs). Owner/Office get Schedule / Clients / Estimates /
 * Invoices / Approvals (+ Settings for Owner): bottom tabs on a phone, top nav from 700 px. Their Home (the logo) is the Dashboard.
 * The logo is the Home button (routing pass, 2026-11-30): Owner/Office see it top-left and it opens HOME_ROUTE; crew keep
 * it centred (clock top-left) and it opens Route.
 * Role scoping here is cosmetic; the server filters. Crew views still drop every *_cents field. */
(function () {
  'use strict';
  const Q = window.WWHQueue, A = window.WWHApi, CFG = window.WWH || {};
  const STATUS = { Planned: ['Planned', 'planned'], InProgress: ['Started', 'started'], Done: ['Done', 'done'],
    Skipped: ['Skipped', 'skipped'], Moved: ['Moved', 'planned'], Cancelled: ['Cancelled', 'planned'],
    Draft: ['Draft', 'planned'], Sent: ['Sent', 'started'], Viewed: ['Viewed', 'started'], Accepted: ['Accepted', 'done'], Signed: ['Signed', 'done'],
    Active: ['Active', 'done'], Ended: ['Ended', 'planned'], Declined: ['Declined', 'skipped'], Expired: ['Expired', 'skipped'],
    Lead: ['Lead', 'started'], Prospect: ['Prospect', 'started'], Paused: ['Paused', 'skipped'], Inactive: ['Inactive', 'planned'],
    Hold: ['On hold', 'skipped'], Held: ['Held', 'skipped'], Approved: ['Approved', 'started'], Pushing: ['Sending', 'started'], Open: ['Open', 'started'],
    Processing: ['Processing', 'started'], Paid: ['Paid', 'done'], PaidOutOfBand: ['Paid', 'done'], Returned: ['Returned', 'skipped'], Void: ['Void', 'planned'],
    Uncollectible: ['Uncollectible', 'skipped'], Down: ['Down', 'skipped'], Retired: ['Retired', 'planned'], OK: ['OK', 'done'], Reminded: ['Reminded', 'started'], CallNeeded: ['Call needed', 'skipped'], OnHold: ['On hold', 'skipped'] };
  // Home for Owner/Office (the logo button): the Dashboard (dashboard pass, 2026-11-30).
  const HOME_ROUTE = '#/dashboard', CREW_HOME = '#/route';
  const SKIP_REASONS = [['Rain', 'Rain'], ['ClientRequest', 'Client asked'], ['NoAccess', 'No access'], ['Other', 'Other']];
  const CREWS = ['Maintenance', 'Horticulture', 'Landscape', 'Treatment', 'Irrigation'];
  const view = document.getElementById('view'), nav = document.getElementById('nav'), banner = document.getElementById('banner');
  const topL = document.getElementById('topl'), topC = document.getElementById('topc'), topR = document.getElementById('topr'), sheet = document.getElementById('sheet');
  const U = window.WWHApp = window.WWHApp || {};
  let me = null, sync = Q.status(), clock = null, serverMins = null, lastFresh = 0, syncing = false, navSeq = 0;
  // One quiet line above the screen: "showing a saved copy, could not refresh: …" (perf pass, stale-while-revalidate).
  const notice = document.createElement('p');
  notice.id = 'notice'; notice.className = 'notice'; notice.setAttribute('role', 'status'); notice.hidden = true;
  view.parentNode.insertBefore(notice, view);

  /* ---------- tiny DOM helpers (textContent only, never innerHTML with data) ---------- */
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v === false || v === null || v === undefined) return;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'class') n.className = v; else n.setAttribute(k, v === true ? '' : v);
    });
    kids.flat().forEach(c => { if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : String(c)); });
    return n;
  }
  const btn = (label, on, cls, extra) => el('button', Object.assign({ type: 'button', class: 'btn ' + (cls || ''), onclick: on }, extra || {}), label);
  const link = (label, href, cls) => el('a', { href, class: cls || '' }, label);
  const ext = (label, href, cls) => el('a', { href, class: cls || '', target: '_blank', rel: 'noopener' }, label);
  const chip = s => { const m = STATUS[s] || [s || '—', 'planned']; return el('span', { class: 'chip chip-' + m[1] }, m[0]); };
  // Pass 12: a visit's live status pill (owner Schedule / Routing / visit page, crew Route / Job / All jobs). Planned grey; In progress green
  // with a soft pulse and the start time; Done dark green with ✓ and start–done times; Skipped red with the reason struck through the label;
  // Moved; Hold (payment). o.status / o.startedAt override the visit's own (the crew phone's taps not yet folded). .pill-l = the label.
  const SKIP_LABEL = { Rain: 'Rain', Holiday: 'Holiday', ClientRequest: 'Client asked', NoAccess: 'No access', Other: 'Other' };
  function timeRange(a, b) {
    const x = fmtTime(a), y = fmtTime(b), sx = / ?[AP]M$/i.exec(x), sy = / ?[AP]M$/i.exec(y);
    if (!x) return y;
    if (!y) return x;
    return (sx && sy && sx[0].toUpperCase() === sy[0].toUpperCase() ? x.slice(0, -sx[0].length) : x) + '–' + y;
  }
  function pill(v, o) {
    o = o || {};
    const st = o.status || (v && v.status) || 'Planned', started = o.startedAt || (v && v.started_at) || '', done = (v && v.done_at) || o.doneAt || '';
    let cls = 'planned', label = st, detail = '';
    if (st === 'InProgress') { cls = 'live'; label = 'In progress'; detail = started ? ' — clocked in ' + fmtTime(started) : ''; }
    else if (st === 'Done') { cls = 'done'; label = '✓ Done'; detail = started || done ? ' ' + timeRange(started, done) : ''; }
    else if (st === 'Skipped') { cls = 'skip'; label = 'Skipped'; detail = v && v.skip_reason ? ' — ' + (SKIP_LABEL[v.skip_reason] || v.skip_reason) : ''; }
    else if (st === 'Moved') { cls = 'moved'; label = 'Moved'; }
    else if (st === 'Hold') { cls = 'hold'; label = 'Hold'; detail = ' (payment)'; }
    else if (st === 'Cancelled') { cls = 'planned'; label = 'Cancelled'; }
    return el('span', { class: 'pill pill-' + cls, 'data-status': st }, el('span', { class: 'pill-l' }, label), detail ? el('span', { class: 'pill-d' }, detail) : null);
  }
  const isCrew = () => !!me && me.role === 'Crew';
  const toast = msg => { const t = el('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); setTimeout(() => t.remove(), 2600); };

  // Crew never renders money, even if a field slips through.
  function scrub(o) {
    if (!isCrew() || !o || typeof o !== 'object') return o;
    if (Array.isArray(o)) return o.map(scrub);
    const c = {};
    Object.keys(o).forEach(k => { if (!/_cents$/.test(k)) c[k] = scrub(o[k]); });
    return c;
  }

  function screen(title, ...kids) {
    const prev = view.querySelector('h1'), same = prev && prev.textContent === title && view.dataset.hash === location.hash;
    const h = el('h1', { tabindex: '-1' }, title);
    view.replaceChildren(h, ...kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false));   // deep: field() pairs inside section arrays
    view.dataset.hash = location.hash;
    if (!same) { h.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  }
  const fmtTime = iso => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  const fmtWhen = iso => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const addr = p => (p ? [p.address1, p.address2, p.city].filter(Boolean).join(', ') : '');
  const fullAddr = p => (p ? [p.address1, p.address2, p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '');
  const place = p => (p && p.address1 ? fullAddr(p) : (p && p.lat && p.lng ? p.lat + ',' + p.lng : ''));
  const mapsUrl = p => (place(p) ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place(p)) : '');
  const stopMaps = s => s.maps_url || mapsUrl(s.property);
  // "Title on top, client + address under it" (UI_NOTES Titles, 2026-11-30) for every schedule / route / job list.
  // Rule titles join the crew names of the rule's lines; rules made before the de-dup fix can read "Bed care + Bed care". Shown once.
  const cleanTitle = t => { const p = String(t || '').split(' + ').map(x => x.trim()); return p.filter((x, i) => x && p.findIndex(y => y.toLowerCase() === x.toLowerCase()) === i).join(' + '); };
  const stopTitle = s => cleanTitle(s.visit && s.visit.title) || s.client_name || (s.visit && s.visit.kind === 'Task' ? 'Task' : 'Stop');
  const stopSub = s => [s.client_name, addr(s.property)].filter(Boolean).join(' · ');
  // Turn-by-turn Maps links for stops in order (at most 11 per link, so a long day becomes legs; each leg starts where the
  // last one ended). Stops with no address or lat/lng (Tasks) are left out. Shared by crew Route and owner Routing.
  const MAPS_LEG = 11;
  function routeLegs(stops) {
    const pts = stops.map(s => place(s.property)).filter(Boolean), legs = [];
    if (!pts.length) return legs;
    if (pts.length === 1) return [{ from: 1, to: 1, url: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(pts[0]) }];
    for (let i = 0; i < pts.length - 1; i += MAPS_LEG - 1) {
      const leg = pts.slice(i, i + MAPS_LEG), mid = leg.slice(1, -1);
      legs.push({ from: i + 1, to: i + leg.length, url: 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(leg[0]) +
        '&destination=' + encodeURIComponent(leg[leg.length - 1]) + (mid.length ? '&waypoints=' + mid.map(encodeURIComponent).join('|') : '') + '&travelmode=driving' });
    }
    return legs;
  }
  // Static map only with a key (WWH.MAPS_KEY); callers hide the map without one. Pins labelled 1-9 then A-Z in list order.
  function staticMapUrl(stops) {
    const lab = i => (i < 9 ? String(i + 1) : String.fromCharCode(56 + i));
    const marks = stops.slice(0, 35).map((s, i) => (place(s.property) ? 'markers=' + encodeURIComponent('color:0x415240|label:' + lab(i) + '|' + place(s.property)) : '')).filter(Boolean);
    return 'https://maps.googleapis.com/maps/api/staticmap?size=640x480&scale=2&' + marks.join('&') + '&key=' + encodeURIComponent(CFG.MAPS_KEY);
  }
  // e is the API's {code, message}. A dead network and a server fault read differently (UI_NOTES nitpick, Nov 28).
  function errMsg(e) {
    const code = e && e.code, text = A.errText(e);
    if (code === 'network' || /^network/.test(text)) return 'No connection. Try again when you have signal.';
    if (code === 'server') return 'Server problem — tell Justin (' + (/HTTP \d+/.exec(text) || ['HTTP ?'])[0] + ')';
    return text;
  }
  const fmtH = mins => (Math.max(0, Number(mins) || 0) / 60).toFixed(1);
  // $1,024.00 / -$12.00 everywhere (P4P pass): thousands separators on the whole-dollar part only.
  const money = c => {
    if (c === '' || c === undefined || c === null || !isFinite(Number(c))) return '';
    const n = Number(c), [i, d] = (Math.abs(n) / 100).toFixed(2).split('.');
    return (n < 0 && Math.abs(n) >= 0.5 ? '-$' : '$') + i.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + d;
  };
  const ymdAdd = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dow = ymd => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ymd + 'T12:00:00Z').getUTCDay()];
  const kv = (k, v) => (v === '' || v === undefined || v === null ? null : el('div', { class: 'kv' }, el('span', { class: 'muted' }, k), el('span', {}, v.nodeType ? v : String(v))));
  const store = { get: k => { try { return localStorage.getItem('wwh.' + k) || ''; } catch (e) { return ''; } }, set: (k, v) => { try { localStorage.setItem('wwh.' + k, v); } catch (e) { /* private mode */ } } };

  /* ---------- top bar: sync indicator (centre), sync dot + avatar menu (right) ---------- */
  function syncLevel(s) {
    if (s.rejected) return ['bad', s.rejected + ' need attention'];
    if (s.waiting) return ['wait', s.waiting + ' waiting to send' + (s.online ? '' : ' (offline)')];
    return ['ok', s.online ? 'All synced' : 'Offline · nothing waiting'];
  }
  function ago(t) {
    if (!t) return 'not yet';
    const m = Math.floor((Date.now() - t) / 60000);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.floor(m / 60) + ' h ago';
  }
  function drawSync() {
    if (!me) { topC.querySelector('.syncbtn') && topC.querySelector('.syncbtn').remove(); return; }
    const [lvl, text] = syncLevel(sync), label = syncing ? 'Syncing…' : (navigator.onLine ? 'Updated ' + ago(lastFresh) : 'Offline · ' + ago(lastFresh)) + ' ↻';
    let b = topC.querySelector('.syncbtn');
    if (!b) { b = el('button', { type: 'button', class: 'syncbtn', id: 'syncbtn', onclick: syncNow }); topC.append(b); }
    b.textContent = label;
    b.className = 'syncbtn sync-' + lvl;
    b.setAttribute('aria-label', label.replace(' ↻', '') + '. ' + text + '. Tap to sync now.');
  }
  async function syncNow() {
    if (syncing) return;
    syncing = true; drawSync();
    try { await Q.retryAll(); } catch (e) { /* the queue keeps its own error */ }
    syncing = false;
    A.forceFresh();
    render();   // refetch the current screen (even a fresh cached copy); a successful call updates "Updated …"
  }
  window.addEventListener('wwh:apiok', () => { lastFresh = Date.now(); hideNotice(); drawSync(); });
  function showNotice(text) { notice.textContent = text; notice.hidden = false; }
  function hideNotice() { notice.hidden = true; notice.textContent = ''; }
  setInterval(() => { if (me) drawSync(); }, 30000);
  window.addEventListener('online', () => me && drawSync());
  window.addEventListener('offline', () => me && drawSync());

  function drawAvatar() {
    const [lvl, text] = syncLevel(sync), initial = ((me && (me.name || me.email)) || '?').trim().charAt(0).toUpperCase();
    topR.replaceChildren(el('button', { type: 'button', class: 'avatar', id: 'avatar', 'aria-haspopup': 'true', 'aria-expanded': String(!sheet.hidden && sheet.dataset.kind === 'menu'),
      'aria-label': 'Account and sync: ' + text, onclick: toggleMenu }, initial, el('span', { class: 'dot dot-' + lvl, 'aria-hidden': 'true' })));
    drawSync();
  }
  function closeSheet() { sheet.hidden = true; sheet.dataset.kind = ''; sheet.replaceChildren(); if (me) drawAvatar(); }
  function openSheet(kind, cls, ...kids) {
    sheet.className = 'sheet ' + cls; sheet.dataset.kind = kind; sheet.replaceChildren(...kids.filter(k => k !== null && k !== undefined && k !== '')); sheet.hidden = false;
    const f = sheet.querySelector('button, a'); if (f) f.focus();
    if (me) drawAvatar();
  }
  // Sync now lives in the top bar (UI_NOTES Nov 28); the menu keeps the queue count and the queue details link.
  function toggleMenu() {
    if (!sheet.hidden && sheet.dataset.kind === 'menu') return closeSheet();
    const [lvl, text] = syncLevel(sync), s = sync;
    openSheet('menu', 'menu', el('p', { class: 'menu-name' }, me.name || me.email), el('p', { class: 'muted' }, me.role + (me.crew ? ' · ' + me.crew : '')),
      el('div', { class: 'menu-sync' }, el('span', { class: 'dot dot-' + lvl, 'aria-hidden': 'true' }), el('span', {}, text)),
      el('p', { class: 'muted small', id: 'queue-count' }, 'Queue: ' + (s.waiting || 0) + ' waiting · ' + (s.rejected || 0) + ' need attention'),
      s.lastError && (s.waiting || s.rejected) ? el('p', { class: 'error small' }, 'Last error: ' + s.lastError) : null,
      s.lastOk ? el('p', { class: 'muted small' }, 'Last sent ' + fmtTime(s.lastOk)) : null,
      link('Queue details', '#/sync', 'btn btn-ghost'), btn('Sign out', signOut, 'btn-ghost'));
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });
  document.addEventListener('click', e => {
    // A button the open handler just redrew is detached by now; that click opened the sheet, so keep it.
    if (sheet.hidden || !e.target.isConnected || sheet.contains(e.target) || (topL.contains(e.target) && sheet.dataset.kind === 'clock') || topR.contains(e.target)) return;
    closeSheet();
  });
  window.addEventListener('wwh:sync', e => {
    sync = e.detail;
    if (me) drawAvatar();
    if (location.hash === '#/sync') render();
  });

  /* ---------- top bar: clock control (crew) ---------- */
  const clockOn = c => c && c.date === (me && me.today) && c.on;
  function hours(c) {
    if (!c || c.date !== me.today || !c.log) return '0.0';
    let ms = 0, inAt = null, lunchAt = null;
    c.log.concat(c.on ? [{ t: 'now', at: Date.now() }] : []).forEach(x => {
      if (x.t === 'in') inAt = x.at;
      if ((x.t === 'out' || x.t === 'now') && inAt) { ms += x.at - inAt; inAt = null; if (lunchAt) { ms -= x.at - lunchAt; lunchAt = null; } }
      if (x.t === 'brk' && x.kind === 'Lunch') lunchAt = x.at;
      if ((x.t === 'end' || (x.t === 'brk' && x.kind !== 'Lunch')) && lunchAt) { ms -= x.at - lunchAt; lunchAt = null; }
    });
    return (Math.max(0, ms) / 3600e3).toFixed(1);
  }
  async function loadClock() {
    let c = (await Q.kvGet('clock')) || {};
    if (c.date !== me.today) c = { date: me.today, on: false, brk: '', log: [] };
    clock = c;
  }
  function shownHours() { return serverMins !== null && !sync.waiting ? fmtH(serverMins) : hours(clock); }
  function drawClock() {
    if (!isCrew()) { topL.replaceChildren(); return; }
    const on = clockOn(clock), state = on ? (clock.brk ? 'On ' + clock.brk.toLowerCase() : 'Clocked in') : 'Clocked out';
    topL.replaceChildren(
      el('button', { type: 'button', class: 'clock' + (on ? ' clock-on' : ''), id: 'clockbtn', onclick: toggleClock, 'aria-label': state + ', ' + shownHours() + ' hours today. Tap to clock ' + (on ? 'out' : 'in') },
        el('span', { class: 'clock-state' }, state), el('span', { class: 'clock-h' }, shownHours() + ' h')),
      el('button', { type: 'button', class: 'clock-more', id: 'clockmore', 'aria-label': 'Lunch or drive', onclick: toggleClockSheet, disabled: !on }, '▾'));
  }
  async function clockTap(type, logItem, payload) {
    await tap(type, payload ? { payload } : {});
    clock.log.push(Object.assign({ at: Date.now() }, logItem));
    await Q.kvSet('clock', clock);
    if (type === 'clock_in') loadToday(undefined, { force: true });   // spec 6: route snapshot on clock-in
    serverMins = null; drawClock(); refreshServerHours(); clockEvent();
  }
  // Pass 11 (geo.js): position is only sampled while clocked in, so geo.js starts / stops on this event.
  function clockEvent() { window.dispatchEvent(new CustomEvent('wwh:clock', { detail: { on: !!clockOn(clock) } })); }
  function toggleClock() {
    const on = clockOn(clock);
    if (!confirm(on ? 'Clock out now?' : 'Clock in now?')) return;
    closeSheet();
    if (on) { clock.on = false; clock.brk = ''; clockTap('clock_out', { t: 'out' }); } else { clock.on = true; clockTap('clock_in', { t: 'in' }); }
  }
  function toggleBreak(kind) {
    if (clock.brk === kind) { clock.brk = ''; clockTap('break_end', { t: 'end' }); } else { clock.brk = kind; clockTap('break_start', { t: 'brk', kind }, { kind }); }
    closeSheet();
  }
  function toggleClockSheet() {
    if (!sheet.hidden && sheet.dataset.kind === 'clock') return closeSheet();
    openSheet('clock', 'clock-sheet', el('p', { class: 'menu-name' }, shownHours() + ' h today'),
      el('div', { class: 'grid2' },
        btn(clock.brk === 'Lunch' ? 'End lunch' : 'Lunch', () => toggleBreak('Lunch'), 'btn-toggle', { 'aria-pressed': String(clock.brk === 'Lunch') }),
        btn(clock.brk === 'Drive' ? 'End drive' : 'Drive', () => toggleBreak('Drive'), 'btn-toggle', { 'aria-pressed': String(clock.brk === 'Drive') })),
      el('ul', { class: 'log' }, clock.log.slice().reverse().slice(0, 8).map(x => el('li', {}, fmtTime(new Date(x.at).toISOString()) + ' · ' +
        ({ in: 'Clock in', out: 'Clock out', end: 'Break end' }[x.t] || 'Start ' + (x.kind || '').toLowerCase())))));
  }
  // Pass 10 (voice.js): a confirmed voice "clock in / out / break" goes through the same taps and local clock state as the buttons.
  function clockDo(type, kind) {
    if (!isCrew() || !clock) return tap(type, kind ? { payload: { kind } } : {});
    if (type === 'clock_in') { clock.on = true; clock.brk = ''; return clockTap('clock_in', { t: 'in' }); }
    if (type === 'clock_out') { clock.on = false; clock.brk = ''; return clockTap('clock_out', { t: 'out' }); }
    if (type === 'break_end') { clock.brk = ''; return clockTap('break_end', { t: 'end' }); }
    const k = kind || 'Break'; clock.brk = k; return clockTap('break_start', { t: 'brk', kind: k }, { kind: k });
  }
  async function refreshServerHours() {
    if (!isCrew() || !navigator.onLine) return;
    const r = await A.call('myTimesheet', {});
    if (r.ok) { serverMins = r.data.total_minutes; drawClock(); }
  }

  /* ---------- events (crew taps and owner clock) ---------- */
  // Pass 11 privacy rule: a crew phone's position is read only while clocked in (the Me tab says so). Owner / Office have no clock.
  function position(ask) {
    if (!navigator.geolocation || (isCrew() && !clockOn(clock))) return Promise.resolve(null);
    const get = () => new Promise(ok => navigator.geolocation.getCurrentPosition(
      p => ok({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy) }), () => ok(null),
      { enableHighAccuracy: true, timeout: ask ? 8000 : 3000, maximumAge: 120000 }));
    if (ask || !navigator.permissions) return ask ? get() : Promise.resolve(null);
    return navigator.permissions.query({ name: 'geolocation' }).then(p => (p.state === 'granted' ? get() : null), () => null);
  }
  async function tap(type, fields, opts) {
    const gps = await position(opts && opts.askGps);
    return Q.enqueue(Object.assign({ type }, fields, gps || {}), opts && opts.blob);
  }

  /**
   * getToday with an IndexedDB copy for offline use (crew route snapshot). A snapshot under a minute old is used as is
   * (tab switches cost no call) unless opts.force; the bootstrap call fills it on app open (A.prime).
   */
  async function loadToday(date, opts) {
    const own = !date || date === me.today;
    if (own && !(opts && opts.force) && !A.forced()) {
      const snap = await Q.kvGet('today');
      if (snap && snap.date === me.today && Date.now() - Date.parse(snap.fetched_at) < A.FRESH_MS) return { snap, fresh: true, recent: true };
    }
    const res = await A.fetchFor('getToday', date ? { date } : {});
    if (res.ok) {
      const snap = { date: res.data.date, stops: scrub(res.data.stops || []), by_crew: res.data.by_crew || null, up_next: res.data.up_next || [], on_the_way: res.data.on_the_way === true, fetched_at: new Date().toISOString() };
      if (own) await Q.kvSet('today', snap);
      return { snap, fresh: true };
    }
    const cached = await Q.kvGet('today');
    if (cached && (!date || cached.date === date)) return { snap: cached, fresh: false, error: res.error };
    return { snap: null, error: res.error };
  }

  /* ---------- stale-while-revalidate screens (perf pass) ---------- */

  // A screen the person is working in (an open panel, focus in a form field) is not redrawn under them.
  function busy() {
    const a = document.activeElement;
    return !!view.querySelector('.panel:not([hidden])') || !!(a && view.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'search');
  }
  /**
   * swr([[fn, args], ...], draw, opts): draw(replies) at once from the saved copies, then refresh in the background
   * (not when every copy is under a minute old) and draw again only if something changed. A failed refresh keeps the copy
   * on screen and says so in the notice line. draw gets replies shaped like A.call's ({ok, data} | {ok:false, error}).
   * Pass 15: when only SOME parts have a saved copy, those draw at once and each missing part is a placeholder reply
   * ({ok:false, loading:true, error:{code:'loading', message:'Loading…'}}) until the network fills it. "Changed" compares
   * revisions (A.rev: the JSON without generated_at / cached / ms / reads / section_ages), so a reply that differs only in
   * when it was made does not redraw the screen.
   */
  const LOADING = { ok: false, loading: true, error: { code: 'loading', message: 'Loading…' } };
  async function swr(reqs, draw, opts) {
    const seq = navSeq, keys = reqs.map(([f, a]) => A.keyOf(f, a));
    const hits = await Promise.all(keys.map(k => A.cacheGet(k).catch(() => null)));
    const all = hits.every(Boolean), some = hits.some(Boolean), here = () => seq === navSeq;
    const oldest = () => Math.min(...hits.filter(Boolean).map(h => h.at));
    if (some && here()) {
      const at = oldest();
      lastFresh = at; drawSync();
      await draw(hits.map(h => (h ? { ok: true, data: h.data } : LOADING)), { cached: true, at, partial: !all });
      if (all && hits.every(A.isFresh)) return;
    }
    const res = await Promise.all(reqs.map(([f, a]) => A.fetchFor(f, a, opts && opts.callOpts)));
    if (!here()) return;
    const bad = res.find((r, i) => !r.ok && hits[i]);
    if (some) {
      if (bad) showNotice('Showing the copy from ' + ago(oldest()) + '. ' + errMsg(bad.error));
      const changed = !all || res.some((r, i) => r.ok && A.rev(r.data) !== A.rev(hits[i].data));
      if (!changed) return;
      const merged = res.map((r, i) => (r.ok || !hits[i] ? r : { ok: true, data: hits[i].data }));
      if (all && busy() && !(opts && opts.always)) {
        showNotice('Newer data is ready.');
        notice.append(' ', btn('Show it', () => { hideNotice(); draw(merged, { cached: false, changed: true }); }, 'btn-ghost btn-sm'));
        return;
      }
      return draw(merged, { cached: false, changed: true });
    }
    return draw(res, { cached: false });
  }
  /** Warm the cache for a likely next screen, quietly (no "Updated" change, no redraw). Skipped when the copy is fresh. */
  async function prefetch(fn, args) {
    try { const k = A.keyOf(fn, args), hit = await A.cacheGet(k); if (A.isFresh(hit) || !navigator.onLine) return; await A.fetchFor(fn, args, { quiet: true }); } catch (e) { /* only a warm-up */ }
  }

  /* ---------- router ---------- */
  // P4P pass: crew get a small "Me" tab (scorecard + equipment quick log); Office get a Team tab; the Owner opens Team from Settings.
  const CREW_TABS = [['#/route', 'Route'], ['#/job', 'Job'], ['#/all', 'All jobs', 'nav-small'], ['#/me', 'Me', 'nav-small']];
  // Hub merge: Inbox is a top-nav tab on a laptop (nav-wide: hidden under 700 px, where the Dashboard's work row links Inbox / Pipeline / Tasks).
  const OFFICE_TABS = [['#/inbox', 'Inbox', 'nav-wide'], ['#/schedule', 'Schedule'], ['#/clients', 'Clients'], ['#/estimates', 'Estimates'], ['#/invoices', 'Invoices'], ['#/approvals', 'Approvals']];
  const TAB_OF = { stop: 'job', photo: 'job', today: 'schedule', visit: 'schedule', client: 'clients', property: 'clients', measure: 'clients', estimate: 'estimates', invoice: 'invoices',
    pipeline: 'inbox', tasks: 'inbox', recon: 'invoices' };
  U.crewScreens = U.crewScreens || {};
  U.officeScreens = U.officeScreens || {};
  function drawNav() {
    const items = isCrew() ? CREW_TABS : OFFICE_TABS.concat(me.role === 'Owner' ? [['#/settings', 'Settings']] : [['#/team', 'Team']]);
    const name = location.hash.split('/')[1] || (isCrew() ? 'route' : 'dashboard'),
      cur = '#/' + ((name === 'team' || name === 'activity') && me.role === 'Owner' ? 'settings' : name === 'activity' ? 'team' : TAB_OF[name] || name);
    nav.replaceChildren(...items.map(([h, t, cls]) => el('a', { href: h, class: cls || false, 'aria-current': h === cur ? 'page' : false }, t)));
    nav.className = 'nav' + (isCrew() ? '' : ' nav-office');
    nav.hidden = false;
  }

  function render() {
    if (!me) return;
    navSeq++;
    hideNotice();
    closeSheet();
    const parts = location.hash.split('/').slice(1).map(x => decodeURIComponent(x || '')), name = parts[0], args = parts.slice(1);
    drawNav(); drawClock(); drawSync();
    const table = isCrew() ? U.crewScreens : U.officeScreens;
    // pass 15 (Gemini f): a screen whose file is not loaded yet (LAZY_SCREENS) loads it first, then draws
    if (!table[name] && LAZY_SCREENS[name] && !isCrew()) {
      const seq = navSeq;
      screen('Loading', el('p', { class: 'muted' }, 'Loading…'));
      loadScript(LAZY_SCREENS[name]).then(() => { if (seq === navSeq) render(); }, e => screen('Error', el('p', { class: 'error' }, e.message)));
      return;
    }
    const route = table[name] || table[isCrew() ? 'route' : 'dashboard'];
    Promise.resolve(route(args)).catch(e => screen('Error', el('p', { class: 'error' }, e.message)));
  }
  window.addEventListener('hashchange', render);
  // Pass 15 (Gemini f): feature files the first screen never needs. team.js loads when Team opens (or when the browser is idle);
  // voice.js (the mic button) loads once the first screen is on its way. The service worker still keeps both for offline use.
  const LAZY_SCREENS = { team: 'team.js' }, LAZY_IDLE = ['voice.js', 'team.js'], loaded = {};
  function loadLazy(src) { if (!loaded[src]) loaded[src] = loadScript(src).catch(e => { delete loaded[src]; throw e; }); return loaded[src]; }
  const idle = (f, ms) => setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 2000 }) : f()), ms || 0);
  function lazyAfterPaint() { idle(() => LAZY_IDLE.forEach(src => loadLazy(src).catch(() => { /* retried when its screen opens */ })), 50); }
  // Pass 15 (Gemini g): the likely-next-screen prefetch waits PREFETCH_DELAY_MS and an idle moment, and is skipped on a slow or
  // data-saver connection (it was 300 ms after bootstrap, competing with the first screen's own calls).
  const PREFETCH_DELAY_MS = 3000;
  function idlePrefetch(fn, args) {
    const c = navigator.connection;
    if (c && (c.saveData || /(^|-)2g$/.test(String(c.effectiveType || '')))) return;
    idle(() => { if (me && !isCrew()) prefetch(fn, args); }, PREFETCH_DELAY_MS);
  }

  /* ---------- sign-in and boot ---------- */
  function signInScreen(msg) {
    nav.hidden = true; topL.replaceChildren(); topR.replaceChildren(); drawSync(); document.body.className = '';
    const box = el('div', { class: 'gbtn' });
    const kids = [el('img', { src: 'assets/icon_192.png', alt: '', class: 'hero', width: '96', height: '96' }),
      el('p', {}, 'Sign in with your Wright Way Google account.'), box, msg ? el('p', { class: 'error' }, msg) : null];
    if (A.isMock) kids.push(el('p', { class: 'note' }, 'Mock mode (no API_URL). Pick a role:'),
      el('div', { class: 'grid2' }, window.WWHMock.roles.map(r => btn(r, () => { window.WWHMock.setRole(r); A.setToken('mock'); afterSignIn(); }, 'btn-primary'))));
    screen('Wright Way Hub', ...kids);
    if (!A.isMock) A.renderButton(box).catch(e => box.replaceChildren(el('p', { class: 'error' }, e.message)));
  }

  // Pass 15: the enter hooks (crew local state, geo reset, voice button) do not depend on each other, so they run together, with the crew
  // clock load beside them. Owner / Office have no clock control: their clock state loads after the first screen is on its way.
  const enterHooks = [];
  async function enter(who, booting) {
    me = who; me.email = String(me.email || '').toLowerCase();
    const crew = isCrew();
    document.body.className = crew ? 'role-crew' : 'role-office';
    if (!crew) clock = null;
    await Promise.all(enterHooks.map(f => Promise.resolve().then(() => f(me))).concat(crew ? [loadClock()] : []));
    Q.setUser(me.email);
    clockEvent();
    drawAvatar(); drawClock();
    if (!booting) refreshServerHours();   // on open the bootstrap reply carries the hours
    const home = homeRoute();
    if (!location.hash || location.hash === '#/') location.hash = home; else render();
    if (!crew) setTimeout(() => { if (me === who) loadClock().then(clockEvent).catch(() => {}); }, 0);
    lazyAfterPaint();
  }

  /* ---------- logo = Home button ---------- */
  const homeRoute = () => (isCrew() ? CREW_HOME : HOME_ROUTE);
  document.getElementById('homebtn').addEventListener('click', () => {
    if (!me) return;
    if (location.hash === homeRoute()) render(); else location.hash = homeRoute();
  });

  /* ---------- bootstrap: the first screen in one call (perf pass) ---------- */
  const localYmd = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  // Pass 15 (perf review #1): bootstrap builds only the opening screen's data. bootArgs names that screen (Api.gs BOOT_SCREENS_) and the
  // window / args the screen will ask for, so each part files under the same cache key as the screen's own call; bootParts says which
  // parts to prime. The Dashboard (Gemini review h) is not in bootstrap: its screen asks getDashboard alongside and draws the saved copy first.
  function bootArgs(today, known) {
    const parts = location.hash.split('/').slice(1).map(x => decodeURIComponent(x || '')), name = parts[0] || 'dashboard';
    if (known && known.role === 'Crew') return { date: today, screen: 'crew-route' };
    if ((name === 'schedule' || name === 'today') && U.scheduleWindow) {
      const w = U.scheduleWindow(name === 'today' ? ['day'].concat(parts.slice(1)) : parts.slice(1), today);
      return { date: today, from: w.from, to: w.to, screen: w.mode === 'routing' ? 'routing' : 'schedule' };
    }
    if (name === 'dashboard' && !parts[1]) return { date: today, screen: 'dashboard' };   // Gemini h: getDashboard goes out at the same time
    if (name === 'clients') return { date: today, screen: 'clients' };
    if (name === 'approvals') return { date: today, screen: 'billing' };
    return { date: today, screen: 'none' };
  }
  function bootParts(args, today) {
    const range = { from: args.from || today, to: args.to || today };
    if (args.screen === 'schedule') return { schedule: ['getSchedule', range], flags: ['getBillingFlags', {}] };
    if (args.screen === 'routing') return { schedule: ['getSchedule', range] };
    if (args.screen === 'dashboard') return { flags: ['getBillingFlags', {}] };
    if (args.screen === 'clients') return { clients: ['listClients', { q: '', limit: 50 }] };
    if (args.screen === 'billing') return { approvals: ['listApprovals', {}] };
    return {};
  }
  /** Starts bootstrap and lets it answer whoAmI (+ getToday / myTimesheet for crew, + the opening screen's call) for this load. */
  function startBootstrap(known) {
    const today = (known && known.today) || localYmd(), args = bootArgs(today, known), crew = known && known.role === 'Crew';
    const p = A.call('bootstrap', args);
    const parts = { me: ['whoAmI', {}] };
    if (!known || crew) Object.assign(parts, { today: ['getToday', {}], timesheet: ['myTimesheet', {}] });
    if (!known || !crew) Object.assign(parts, bootParts(args, today));
    A.prime(parts, p);
    p.then(r => afterBootstrap(r, known));
    return p;
  }
  async function afterBootstrap(r, known) {
    if (!r.ok) {
      if (known && me) showNotice('Showing the last saved copy. ' + errMsg(r.error));
      if (known && me && r.error && (r.error.code === 'unknown_employee' || r.error.code === 'inactive_employee')) { me = null; signInScreen(notListedMsg); }
      return;
    }
    const d = r.data;
    await Q.kvSet('me', d.me);
    if (d.today && d.me.role === 'Crew') {
      await Q.kvSet('today', { date: d.today.date, stops: scrub(d.today.stops || []), by_crew: null, up_next: d.today.up_next || [], on_the_way: d.today.on_the_way === true, fetched_at: new Date().toISOString() });
    }
    if (d.timesheet && d.me.role === 'Crew') { serverMins = d.timesheet.total_minutes; drawClock(); }
    if (!known) return;
    const same = ['role', 'crew', 'today', 'name', 'employee_id'].every(k => String(known[k] || '') === String(d.me[k] || ''));
    if (!same && me) return enter(d.me);   // a new day or a changed role: start over with the server's answer
    if (me && !isCrew()) idlePrefetch('listClients', { q: '', limit: 50 });   // likely next screen
  }
  const notListedMsg = 'This Google account is not on the Wright Way team list. Ask Justin to add it.';

  async function afterSignIn() {
    const r = await startBootstrap(null);
    if (r.ok) {
      banner.hidden = true;
      if (r.data.timesheet && r.data.me.role === 'Crew') serverMins = r.data.timesheet.total_minutes;
      await enter(r.data.me, true);
      if (!isCrew()) idlePrefetch('listClients', { q: '', limit: 50 });   // likely next screen
      return;
    }
    const cached = await Q.kvGet('me');
    if (r.network && cached) return enter(cached);
    const code = r.error && r.error.code, notListed = code === 'unknown_employee' || code === 'inactive_employee' ||
      /no Employees row|employee inactive/.test(A.errText(r.error));   // message match: fallback for an older backend
    signInScreen(notListed ? notListedMsg : errMsg(r.error));
  }

  window.addEventListener('wwh:token', () => { if (!me) afterSignIn(); else { banner.hidden = true; Q.flush(); } });
  window.addEventListener('wwh:needsignin', () => {
    if (!me || A.isMock) return;
    const box = el('div', {});
    banner.replaceChildren(el('span', {}, 'Sign in again to sync.'), box);
    banner.hidden = false;
    A.renderButton(box).catch(() => {});
  });

  async function signOut() {
    const s = Q.status();
    if (s.waiting + s.rejected && !confirm('You have unsent events. They stay on this phone and send when you sign back in. Sign out?')) return;
    closeSheet();
    A.signOut(); for (const k of ['me', 'today', 'clock', 'local', 'job']) await Q.kvDel(k); Q.setUser('');
    hideNotice();
    if (A.isMock && window.WWHMock.reset) window.WWHMock.reset();
    me = null; clock = null; serverMins = null; lastFresh = 0; clockEvent();
    location.hash = ''; signInScreen();
  }

  function loadScript(src) {
    if (loaded[src]) return loaded[src];
    return (loaded[src] = new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; fail(new Error('load ' + src)); }; document.head.append(s); }));
  }

  async function boot() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    if (A.isMock) await loadScript('mock/mock-api.js');
    const cached = await Q.kvGet('me').catch(() => null);
    if (A.hasValidToken()) {
      // Known person: draw the saved screen now and let one bootstrap call refresh it (perf pass). New person: wait for it.
      if (cached) { startBootstrap(cached); return enter(cached, true); }
      return afterSignIn();
    }
    if (cached && !A.isMock) { enter(cached); return; }   // offline-friendly: work from the cache; sender asks for sign-in
    signInScreen();
  }

  Object.assign(U, { Q, A, CFG, STATUS, SKIP_REASONS, CREWS, HOME_ROUTE, homeRoute, cleanTitle, stopTitle, stopSub, routeLegs, staticMapUrl, el, btn, link, ext, chip, pill, timeRange, isCrew, toast, scrub, screen, fmtTime, fmtWhen, addr, fullAddr, place,
    mapsUrl, stopMaps, errMsg, fmtH, money, ymdAdd, dow, kv, store, tap, clockDo, loadToday, position, clockedIn: () => !!clockOn(clock), openSheet, closeSheet, render, swr, prefetch, showNotice, hideNotice,
    navSeq: () => navSeq,
    me: () => me, sync: () => sync, onEnter: f => enterHooks.push(f) });
  document.addEventListener('DOMContentLoaded', boot);
})();

/* app.js — Wright Way Hub PWA: boot, sign-in, hash router and screens (spec 6 crew, spec 7 owner/office).
 * Layout follows UI_NOTES (Justin, 2026-11-27): top bar = clock (left), logo (centre), avatar menu with sync
 * status (right). Crew get exactly two bottom tabs, Route and Job. Owner/Office get Today / Clients /
 * Approvals / Settings: bottom tabs on a phone, top nav from 700 px.
 * Role scoping here is cosmetic; the server filters. Crew views still drop every *_cents field. */
(function () {
  'use strict';
  const Q = window.WWHQueue, A = window.WWHApi, CFG = window.WWH || {};
  const STATUS = { Planned: ['Planned', 'planned'], InProgress: ['Started', 'started'], Done: ['Done', 'done'],
    Skipped: ['Skipped', 'skipped'], Moved: ['Moved', 'planned'], Cancelled: ['Cancelled', 'planned'] };
  const SKIP_REASONS = [['Rain', 'Rain'], ['ClientRequest', 'Client asked'], ['NoAccess', 'No access'], ['Other', 'Other']];
  const CREWS = ['Maintenance', 'Horticulture', 'Landscape', 'Treatment', 'Irrigation'];
  const MAPS_LEG = 11;   // Google Maps links take origin + 9 waypoints + destination
  const view = document.getElementById('view'), nav = document.getElementById('nav'), banner = document.getElementById('banner');
  const topL = document.getElementById('topl'), topR = document.getElementById('topr'), sheet = document.getElementById('sheet');
  let me = null, sync = Q.status(), today = null, local = { date: '', map: {} }, clock = null, serverMins = null, routeMode = 'list';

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
  const isCrew = () => me && me.role === 'Crew';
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
    view.replaceChildren(h, ...kids.flat(2).filter(k => k !== null && k !== undefined && k !== false));
    view.dataset.hash = location.hash;
    if (!same) { h.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  }
  const fmtTime = iso => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  const addr = p => (p ? [p.address1, p.address2, p.city].filter(Boolean).join(', ') : '');
  const fullAddr = p => (p ? [p.address1, p.address2, p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '');
  const place = p => (p && p.address1 ? fullAddr(p) : (p && p.lat && p.lng ? p.lat + ',' + p.lng : ''));
  const mapsUrl = p => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place(p));
  const stopMaps = s => s.maps_url || mapsUrl(s.property);
  // e is the API's {code, message} (or a plain string from older code paths).
  const errMsg = e => (((e && e.code) === 'network' || /^network/.test(A.errText(e))) ? 'No connection. Try again when you have signal.' : A.errText(e));
  const fmtH = mins => (Math.max(0, Number(mins) || 0) / 60).toFixed(1);
  const money = c => (c === '' || c === undefined || c === null ? '' : '$' + (Number(c) / 100).toFixed(2));
  const ymdAdd = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dow = ymd => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ymd + 'T12:00:00Z').getUTCDay()];

  /* ---------- top bar: sync dot + avatar menu ---------- */
  function syncLevel(s) {
    if (s.rejected) return ['bad', s.rejected + ' need attention'];
    if (s.waiting) return ['wait', s.waiting + ' waiting to send' + (s.online ? '' : ' (offline)')];
    return ['ok', s.online ? 'All synced' : 'Offline · nothing waiting'];
  }
  function drawAvatar() {
    const [lvl, text] = syncLevel(sync), initial = ((me && (me.name || me.email)) || '?').trim().charAt(0).toUpperCase();
    topR.replaceChildren(el('button', { type: 'button', class: 'avatar', id: 'avatar', 'aria-haspopup': 'true', 'aria-expanded': String(!sheet.hidden && sheet.dataset.kind === 'menu'),
      'aria-label': 'Account and sync: ' + text, onclick: toggleMenu }, initial, el('span', { class: 'dot dot-' + lvl, 'aria-hidden': 'true' })));
  }
  function closeSheet() { sheet.hidden = true; sheet.dataset.kind = ''; sheet.replaceChildren(); if (me) drawAvatar(); }
  function openSheet(kind, cls, ...kids) {
    sheet.className = 'sheet ' + cls; sheet.dataset.kind = kind; sheet.replaceChildren(...kids.filter(k => k !== null && k !== undefined && k !== '')); sheet.hidden = false;
    const f = sheet.querySelector('button, a'); if (f) f.focus();
    if (me) drawAvatar();
  }
  function toggleMenu() {
    if (!sheet.hidden && sheet.dataset.kind === 'menu') return closeSheet();
    const [lvl, text] = syncLevel(sync), s = sync;
    openSheet('menu', 'menu', el('p', { class: 'menu-name' }, me.name || me.email), el('p', { class: 'muted' }, me.role + (me.crew ? ' · ' + me.crew : '')),
      el('div', { class: 'menu-sync' }, el('span', { class: 'dot dot-' + lvl, 'aria-hidden': 'true' }), el('span', {}, text)),
      s.lastError && (s.waiting || s.rejected) ? el('p', { class: 'error small' }, 'Last error: ' + s.lastError) : null,
      s.lastOk ? el('p', { class: 'muted small' }, 'Last sent ' + fmtTime(s.lastOk)) : null,
      btn('Retry now', () => { Q.retryAll(); closeSheet(); toast('Sending…'); }, 'btn-primary', { disabled: s.sending || !(s.waiting || s.rejected) }),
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
    if (type === 'clock_in') loadToday();   // spec 6: route snapshot on clock-in
    serverMins = null; drawClock(); refreshServerHours();
  }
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
  async function refreshServerHours() {
    if (!isCrew() || !navigator.onLine) return;
    const r = await A.call('myTimesheet', {});
    if (r.ok) { serverMins = r.data.total_minutes; drawClock(); }
  }

  /* ---------- local status overlay (taps not yet folded by the server) ---------- */
  async function loadLocal() { local = (await Q.kvGet('local')) || { date: '', map: {} }; if (me && local.date !== me.today) local = { date: me.today, map: {} }; }
  async function setLocal(id, status) { local.map[id] = status; local.date = me.today; await Q.kvSet('local', local); }
  function shownStatus(v) {
    const l = local.map[v.visit_id];
    if (!l) return v.status;
    if (v.status === 'Done' || v.status === 'Cancelled' || v.status === 'Moved') return v.status;
    return l;
  }

  /* ---------- events ---------- */
  function position(ask) {
    if (!navigator.geolocation) return Promise.resolve(null);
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

  /* ---------- data ---------- */
  async function loadToday(date) {
    const res = await A.call('getToday', date ? { date } : {});
    if (res.ok) {
      const snap = { date: res.data.date, stops: scrub(res.data.stops || []), by_crew: res.data.by_crew || null, fetched_at: new Date().toISOString() };
      if (!date || date === me.today) await Q.kvSet('today', snap);
      return { snap, fresh: true };
    }
    const cached = await Q.kvGet('today');
    if (cached && (!date || cached.date === date)) return { snap: cached, fresh: false, error: res.error };
    return { snap: null, error: res.error };
  }
  const findStop = id => (today && today.stops.find(s => s.visit && s.visit.visit_id === id)) || null;
  const openStop = s => ['Planned', 'InProgress', 'Moved'].indexOf(shownStatus(s.visit)) >= 0;

  /* ---------- Maps links ---------- */
  // Turn-by-turn for the stops still to do, in route order. A Maps link carries at most 11 stops, so a
  // longer day becomes several legs; each leg starts where the last one ended.
  function routeLegs(stops) {
    const pts = stops.filter(openStop).map(s => place(s.property)).filter(Boolean), legs = [];
    if (!pts.length) return legs;
    if (pts.length === 1) return [{ from: 1, to: 1, url: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(pts[0]) }];
    for (let i = 0; i < pts.length - 1; i += MAPS_LEG - 1) {
      const leg = pts.slice(i, i + MAPS_LEG), mid = leg.slice(1, -1);
      legs.push({ from: i + 1, to: i + leg.length, url: 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(leg[0]) +
        '&destination=' + encodeURIComponent(leg[leg.length - 1]) + (mid.length ? '&waypoints=' + mid.map(encodeURIComponent).join('|') : '') + '&travelmode=driving' });
    }
    return legs;
  }
  // Static map only with a key (WWH.MAPS_KEY); without one the Map toggle is hidden. Labels 1-9 then A-Z.
  function staticMapUrl(stops) {
    const lab = i => (i < 9 ? String(i + 1) : String.fromCharCode(56 + i));
    const marks = stops.slice(0, 35).map((s, i) => 'markers=' + encodeURIComponent('color:0x415240|label:' + lab(i) + '|' + place(s.property))).filter(m => !/%7C$/.test(m));
    return 'https://maps.googleapis.com/maps/api/staticmap?size=640x480&scale=2&' + marks.join('&') + '&key=' + encodeURIComponent(CFG.MAPS_KEY);
  }

  /* ---------- crew: Route ---------- */
  async function crewRoute() {
    screen('Route', el('p', { class: 'muted' }, 'Loading…'));
    const r = await loadToday();
    today = r.snap;
    if (!today) return screen('Route', el('p', { class: 'error' }, 'Could not load today: ' + errMsg(r.error)), btn('Try again', crewRoute, 'btn-primary'));
    const stops = today.stops, done = stops.filter(s => shownStatus(s.visit) === 'Done').length, legs = routeLegs(stops);
    const head = [el('p', { class: 'muted' }, today.date + ' · ' + stops.length + ' stops · ' + done + ' done'),
      !r.fresh ? el('p', { class: 'note' }, 'Offline copy from ' + fmtTime(today.fetched_at)) : null];
    if (CFG.MAPS_KEY && stops.length) {
      head.push(el('div', { class: 'seg', role: 'group', 'aria-label': 'Show as' },
        btn('List', () => { routeMode = 'list'; crewRoute(); }, 'btn-toggle', { 'aria-pressed': String(routeMode === 'list') }),
        btn('Map', () => { routeMode = 'map'; crewRoute(); }, 'btn-toggle', { 'aria-pressed': String(routeMode === 'map') })));
    }
    const routeLinks = legs.map(l => ext(legs.length > 1 ? 'Open route in Maps (stops ' + l.from + '–' + l.to + ')' : 'Open whole route in Maps', l.url, 'btn btn-sage'));
    if (!stops.length) return screen('Route', head, el('p', { class: 'muted' }, 'No stops today.'), btn('Refresh', crewRoute, 'btn-ghost'));
    const body = CFG.MAPS_KEY && routeMode === 'map'
      ? el('img', { class: 'map', src: staticMapUrl(stops), alt: 'Map of today\'s ' + stops.length + ' stops, numbered in route order', width: '640', height: '480' })
      : el('ol', { class: 'stops' }, stops.map((s, i) => el('li', { class: 'stop-row' },
        el('a', { href: '#/job/' + encodeURIComponent(s.visit.visit_id), class: 'stop', onclick: () => Q.kvSet('job', s.visit.visit_id) },
          el('span', { class: 'num' }, String(i + 1)),
          el('span', { class: 'stop-main' }, el('strong', {}, s.client_name || 'Stop'), el('span', {}, addr(s.property) || 'No address'),
            s.visit.title ? el('span', { class: 'muted' }, s.visit.title) : null),
          chip(shownStatus(s.visit))),
        ext('Maps', stopMaps(s), 'btn btn-ghost btn-maps'))));
    screen('Route', head, routeLinks, body, btn('Refresh', crewRoute, 'btn-ghost'));
  }

  /* ---------- crew: Job ---------- */
  async function pickJob(id) {
    if (!today) today = await Q.kvGet('today');
    if (!today) { const r = await loadToday(); today = r.snap; }
    if (id) return findStop(id);
    const saved = await Q.kvGet('job'), s = saved && findStop(saved);
    if (s) return s;
    return (today && (today.stops.find(openStop) || today.stops[0])) || null;
  }

  async function crewJob(id) {
    const s = await pickJob(id);
    if (!s) return screen('Job', el('p', { class: 'muted' }, today && today.stops.length ? 'Pick a stop on the Route tab.' : 'No stops today.'), link('Go to Route', '#/route', 'btn btn-primary'));
    await Q.kvSet('job', s.visit.visit_id);
    const v = s.visit, p = s.property || {}, refs = { visit_id: v.visit_id, property_id: v.property_id || p.property_id || '' };
    const panel = el('div', { class: 'panel', hidden: true }), st = shownStatus(v);
    const again = () => crewJob(v.visit_id);
    const act = async (type, status, payload) => {
      await tap(type, Object.assign({}, refs, payload ? { payload } : {}));
      if (status) await setLocal(v.visit_id, status);
      toast(status ? 'Saved: ' + STATUS[status][0] : 'Saved'); again();
    };
    const closeBtn = () => btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost');
    const showSkip = () => { panel.hidden = false; panel.replaceChildren(el('h2', {}, 'Skip — why?'),
      el('div', { class: 'grid2' }, SKIP_REASONS.map(([k, label]) => btn(label, () => act('visit_skip', 'Skipped', { reason: k }), 'btn-amber'))), closeBtn());
      panel.querySelector('button').focus(); };
    const showNote = () => {
      const ta = el('textarea', { id: 'note', rows: '4', maxlength: '1000' });
      panel.hidden = false;
      panel.replaceChildren(el('label', { for: 'note' }, 'Note for this stop'), ta,
        el('div', { class: 'grid2' }, btn('Save note', () => { if (ta.value.trim()) act('note', null, { text: ta.value.trim() }); }, 'btn-primary'), closeBtn()));
      ta.focus();
    };
    const showPhoto = () => { panel.hidden = false; photoPanel(panel, v, refs, again, closeBtn()); };
    const checklist = [v.title, p.bed_notes, p.turf_sqft ? 'Turf: ' + p.turf_sqft + ' sq ft' : ''].filter(Boolean);
    const idx = today.stops.indexOf(s), next = today.stops.slice(idx + 1).find(openStop);
    screen(s.client_name || 'Job',
      el('div', { class: 'row between' }, chip(st), el('span', { class: 'muted' }, 'Stop ' + (idx + 1) + ' of ' + today.stops.length)),
      el('p', { class: 'addr' }, addr(p) || 'No address on file'),
      ext('Open in Maps', stopMaps(s), 'btn btn-ghost'),
      p.access_notes ? el('div', { class: 'card' }, el('h2', {}, 'Access'), el('p', {}, p.access_notes)) : null,
      el('div', { class: 'card' }, el('h2', {}, 'Checklist'), checklist.length ? el('ul', {}, checklist.map(t => el('li', {}, t))) : el('p', { class: 'muted' }, 'Nothing listed.')),
      el('div', { class: 'grid2 actions' },
        btn('Start', () => act('visit_start', 'InProgress'), 'btn-sage', { disabled: st !== 'Planned' && st !== 'Skipped' && st !== 'Moved' }),
        btn('Done', () => act('visit_done', 'Done'), 'btn-primary', { disabled: st === 'Done' }),
        btn('Skip…', showSkip, 'btn-amber', { disabled: st === 'Done' }),
        btn('Photo', showPhoto, 'btn-ghost'),
        btn('Note…', showNote, 'btn-ghost'),
        next ? link('Next stop ›', '#/job/' + encodeURIComponent(next.visit.visit_id), 'btn btn-ghost') : link('‹ Route', '#/route', 'btn btn-ghost')),
      panel);
  }

  // Downscale to max 1600 px JPEG ~0.8; shrink further until base64 fits under 1.5 MB.
  function loadImg(file) {
    return new Promise((ok, fail) => { const u = URL.createObjectURL(file), i = new Image();
      i.onload = () => { URL.revokeObjectURL(u); ok(i); }; i.onerror = () => { URL.revokeObjectURL(u); fail(new Error('Not an image')); }; i.src = u; });
  }
  async function downscale(file) {
    const img = await loadImg(file);
    let max = 1600, q = 0.8, blob;
    for (let i = 0; i < 6; i++) {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement('canvas');
      cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', q));
      if (blob && blob.size * 4 / 3 < 1.45e6) return blob;
      max = Math.round(max * 0.8); q = Math.max(0.55, q - 0.08);
    }
    return blob;
  }

  // Photo is an action inside Job (UI_NOTES), so capture happens in the Job panel, not on its own screen.
  function photoPanel(panel, v, refs, done, cancel) {
    let blob = null;
    const prev = el('div', { class: 'preview' }), cap = el('input', { id: 'cap', type: 'text', maxlength: '300', placeholder: 'Optional' });
    const save = btn('Save photo', async () => {
      if (!blob) return;
      save.disabled = true;
      await tap('photo', Object.assign({}, refs, { payload: { caption: cap.value.trim() } }), { askGps: true, blob });
      toast('Photo saved; it uploads when online'); done();
    }, 'btn-primary', { disabled: true });
    const input = el('input', { id: 'cam', type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden', onchange: async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      prev.replaceChildren(el('p', { class: 'muted' }, 'Preparing…'));
      try { blob = await downscale(f); prev.replaceChildren(el('img', { src: URL.createObjectURL(blob), alt: 'Photo preview' }),
        el('p', { class: 'muted' }, Math.round(blob.size / 1024) + ' KB')); save.disabled = false; }
      catch (err) { prev.replaceChildren(el('p', { class: 'error' }, err.message)); }
    } });
    panel.replaceChildren(el('h2', {}, 'Photo'), input,
      el('label', { for: 'cam', class: 'btn btn-sage', tabindex: '0', onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } } }, 'Take photo'),
      prev, el('label', { for: 'cap' }, 'Caption'), cap, el('div', { class: 'grid2' }, save, cancel));
  }

  async function syncScreen() {
    const items = (await Q.list()).sort((a, b) => a.seq - b.seq), mine = items.filter(r => r.owner === me.email);
    const s = sync, [lvl, text] = syncLevel(s);
    screen('Sync', el('div', { class: 'menu-sync' }, el('span', { class: 'dot dot-' + lvl, 'aria-hidden': 'true' }), el('span', {}, text)),
      btn('Retry now', () => Q.retryAll(), 'btn-primary', { disabled: s.sending }),
      el('p', { class: 'muted' }, s.sending ? 'Sending…' : s.nextRetryAt ? 'Next try ' + fmtTime(new Date(s.nextRetryAt).toISOString()) : ''),
      s.lastError ? el('p', { class: 'error' }, 'Last error: ' + s.lastError) : null,
      s.lastOk ? el('p', { class: 'muted' }, 'Last sent ' + fmtTime(s.lastOk)) : null,
      s.other ? el('p', { class: 'note' }, s.other + ' event(s) from another account on this phone wait for that person to sign in.') : null,
      mine.length ? el('ul', { class: 'queue' }, mine.map(r => el('li', { class: r.state === 'rejected' ? 'rej' : '' },
        el('strong', {}, r.event.type.replace('_', ' ')), ' · ', fmtTime(r.event.device_at), r.event.visit_id ? ' · ' + r.event.visit_id : '',
        r.blob ? ' · photo ' + Math.round(r.blob.size / 1024) + ' KB' : '',
        r.error ? el('div', { class: 'error' }, r.error) : null,
        r.state === 'rejected' ? btn('Delete', () => { if (confirm('Delete this event? It will never reach the office.')) Q.drop(r.seq).then(syncScreen); }, 'btn-ghost btn-sm') : null)))
        : el('p', { class: 'muted' }, 'Nothing waiting.'),
      link('‹ Back', isCrew() ? '#/route' : '#/today', 'btn btn-ghost'));
  }

  /* ---------- owner / office: Today ---------- */
  function rainPanel(panel, date, reload) {
    const d = el('input', { id: 'rain-date', type: 'date', value: date, required: true });
    const c = el('select', { id: 'rain-crew' }, el('option', { value: '' }, 'All crews'), CREWS.map(x => el('option', { value: x }, x)));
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
    panel.replaceChildren(el('h2', {}, 'Rain day'), el('label', { for: 'rain-date' }, 'Date'), d, el('label', { for: 'rain-crew' }, 'Crew'), c,
      el('div', { class: 'grid2' }, go, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    d.focus();
  }

  // Monday-start week around the viewed date; counts come from getSchedule.
  async function weekStrip(date) {
    const wd = new Date(date + 'T12:00:00Z').getUTCDay(), from = ymdAdd(date, -((wd + 6) % 7)), to = ymdAdd(from, 6);
    const box = el('div', { class: 'week', role: 'list', 'aria-label': 'This week' });
    const r = await A.call('getSchedule', { from, to });
    for (let d = from; d <= to; d = ymdAdd(d, 1)) {
      const c = r.ok && r.data.days && r.data.days[d];
      box.append(el('a', { role: 'listitem', class: 'day' + (d === date ? ' day-on' : ''), href: '#/today/' + d, 'aria-current': d === date ? 'date' : false,
        'aria-label': dow(d) + ' ' + d + (c ? ': ' + c.total + ' stops' : '') },
        el('span', { class: 'day-w' }, dow(d)), el('span', { class: 'day-n' }, String(Number(d.slice(8)))), el('span', { class: 'day-c' }, c ? String(c.total) : '·')));
    }
    return box;
  }

  async function ownerToday(date) {
    date = date || me.today;
    const reload = () => ownerToday(date);
    screen('Today', el('p', { class: 'muted' }, 'Loading…'));
    const [r, strip] = await Promise.all([loadToday(date), weekStrip(date)]);
    const panel = el('div', { class: 'panel', hidden: true });
    const head = el('div', { class: 'row between' }, link('‹ Prev', '#/today/' + ymdAdd(date, -1), 'btn btn-ghost btn-sm'), el('strong', {}, dow(date) + ' ' + date),
      link('Next ›', '#/today/' + ymdAdd(date, 1), 'btn btn-ghost btn-sm'));
    const rainBtn = btn('Rain day…', () => rainPanel(panel, date, reload), 'btn-amber');
    if (!r.snap) return screen('Today', strip, head, rainBtn, panel, el('p', { class: 'error' }, errMsg(r.error)));
    const stops = r.snap.stops, groups = {};
    stops.forEach(s => { const k = s.visit.crew || 'Unassigned'; (groups[k] = groups[k] || []).push(s); });
    const counts = st => stops.filter(s => s.visit.status === st).length;
    screen('Today', strip, head, r.fresh ? null : el('p', { class: 'note' }, 'Offline copy'),
      el('p', { class: 'muted' }, stops.length + ' stops · ' + counts('Done') + ' done · ' + counts('Skipped') + ' skipped'), rainBtn, panel,
      Object.keys(groups).sort().map(crew => el('section', {}, el('h2', {}, crew + ' (' + groups[crew].length + ')'), el('ul', { class: 'stops' }, groups[crew].map((s, i) => el('li', { class: 'stop-row' },
        el('a', { class: 'stop', href: '#/client/' + encodeURIComponent(s.visit.client_id || '') },
          el('span', { class: 'num' }, String(s.visit.route_order || i + 1)),
          el('span', { class: 'stop-main' }, el('strong', {}, s.client_name || ''), el('span', { class: 'muted' }, addr(s.property) + (s.visit.title ? ' · ' + s.visit.title : '')),
            s.visit.kind === 'Makeup' ? el('span', { class: 'muted' }, 'Rain makeup') : null,
            s.visit.skip_reason ? el('span', { class: 'muted' }, 'Reason: ' + s.visit.skip_reason) : null),
          chip(s.visit.status)),
        ext('Maps', stopMaps(s), 'btn btn-ghost btn-maps')))))),
      stops.length ? null : el('p', { class: 'muted' }, 'No stops on this day.'));
  }

  /* ---------- owner / office: Clients ---------- */
  async function clients() {
    const q = el('input', { id: 'q', type: 'search', placeholder: 'Name, phone or email', autocomplete: 'off' }), out = el('div', {});
    let t = null, seq = 0;
    const run = async () => {
      const my = ++seq; out.replaceChildren(el('p', { class: 'muted' }, 'Searching…'));
      const r = await A.call('listClients', { q: q.value.trim(), limit: 50 });
      if (my !== seq) return;
      if (!r.ok) return out.replaceChildren(el('p', { class: 'error' }, errMsg(r.error)));
      out.replaceChildren(el('p', { class: 'muted' }, r.data.total + ' found'), el('ul', { class: 'stops' }, r.data.clients.map(c => el('li', {},
        el('a', { class: 'stop', href: '#/client/' + encodeURIComponent(c.client_id) }, el('span', { class: 'stop-main' }, el('strong', {}, c.display_name),
          el('span', { class: 'muted' }, [c.billing_city, c.phone].filter(Boolean).join(' · '))), chip(c.status))))));
    };
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 300); });
    screen('Clients', el('label', { for: 'q' }, 'Search'), q, out);
    run();
  }

  const ruleLine = r => [r.frequency + (r.interval_days ? ' (' + r.interval_days + ' d)' : ''), r.weekday, r.crew].filter(Boolean).join(' · ');
  async function clientPage(id) {
    screen('Client', el('p', { class: 'muted' }, 'Loading…'));
    const [r, rr] = await Promise.all([A.call('getClient', { client_id: id }), A.call('listRules', { client_id: id })]);
    if (!r.ok) return screen('Client', el('p', { class: 'error' }, errMsg(r.error)), link('‹ Clients', '#/clients', 'btn btn-ghost'));
    const c = r.data.client || {}, owner = me.role === 'Owner', rules = rr.ok ? rr.data.rules : [], inv = r.data.open_invoices || [];
    const kv = (k, v) => (v === '' || v === undefined || v === null ? null : el('div', { class: 'kv' }, el('span', { class: 'muted' }, k), el('span', {}, String(v))));
    const propName = pid => { const p = (r.data.properties || []).find(x => x.property_id === pid); return p ? addr(p) : pid; };
    screen(c.display_name || id, chip(c.status),
      el('div', { class: 'card' }, c.phone ? el('a', { href: 'tel:' + String(c.phone).replace(/[^\d+]/g, ''), class: 'btn btn-ghost' }, 'Call ' + c.phone) : null,
        kv('Email', c.billing_email), kv('Billing city', c.billing_city), kv('Terms', c.payment_terms),
        owner ? kv('Usual invoice', money(c.usual_invoice_cents)) : null, owner ? kv('Private note', c.private_note) : null),
      el('h2', {}, 'Contacts'), el('ul', { class: 'plain' }, (r.data.contacts || []).map(k => el('li', {}, (k.name || '') + (k.role ? ' (' + k.role + ')' : '') + (k.phone ? ' · ' + k.phone : '') + (k.email ? ' · ' + k.email : '')))),
      el('h2', {}, 'Properties'), (r.data.properties || []).map(p => el('div', { class: 'card' }, el('strong', {}, (p.label ? p.label + ' · ' : '') + addr(p)),
        p.access_notes ? el('p', {}, 'Access: ' + p.access_notes) : null, kv('Crew', p.crew), kv('Route day', p.route_day),
        ext('Open in Maps', mapsUrl(p), 'btn btn-ghost btn-sm'))),
      el('h2', {}, 'Recurring rules'), !rr.ok ? el('p', { class: 'error' }, errMsg(rr.error)) : rules.length ? el('ul', { class: 'plain' }, rules.map(x => el('li', {},
        el('div', { class: 'row between' }, el('strong', {}, x.title), chip(x.status === 'Active' ? 'Planned' : 'Cancelled')),
        el('div', { class: 'muted' }, ruleLine(x)), el('div', { class: 'muted small' }, propName(x.property_id) + ' · from ' + x.effective_from + (x.effective_to ? ' to ' + x.effective_to : '') +
          (x.superseded_by ? ' · then ' + x.superseded_by : '')))))
        : el('p', { class: 'muted' }, 'No rules.'),
      el('h2', {}, 'Open invoices'), inv.length ? el('ul', { class: 'plain' }, inv.map(i => el('li', {}, el('div', { class: 'row between' },
        el('strong', {}, i.invoice_num ? '#' + i.invoice_num : (i.yb_invoice_num ? 'Yardbook #' + i.yb_invoice_num : i.invoice_id)), el('span', {}, money(i.amount_due_cents !== '' ? i.amount_due_cents : i.total_cents))),
        el('div', { class: 'muted small' }, i.status + (i.due_date ? ' · due ' + i.due_date : '') + (i.hold_reason ? ' · ' + i.hold_reason : '')))))
        : el('p', { class: 'muted' }, 'None open.'),
      link('‹ Clients', '#/clients', 'btn btn-ghost'));
  }

  function approvals() { screen('Approvals', el('div', { class: 'card' }, el('p', {}, 'Invoice approvals are coming in WP7.'))); }

  async function settings() {
    if (me.role !== 'Owner') return screen('Settings', el('p', { class: 'muted' }, 'Owner only.'));
    screen('Settings', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getSettings');
    if (!r.ok) return screen('Settings', el('p', { class: 'error' }, errMsg(r.error)));
    const props = r.data.script_properties || {};
    screen('Settings', el('p', { class: 'muted' }, 'Read-only. Schema ' + r.data.schema_version + '.'),
      el('h2', {}, 'Script properties'), el('div', { class: 'card' }, Object.keys(props).map(k => el('div', { class: 'kv' }, el('span', { class: 'muted' }, k), el('span', {}, props[k])))),
      el('h2', {}, 'Settings tab'), el('div', { class: 'card' }, (r.data.settings || []).map(s => el('div', { class: 'kv' }, el('span', { class: 'muted' }, s.key), el('span', {}, String(s.value)),
        s.note ? el('small', { class: 'muted' }, s.note) : null))));
  }

  /* ---------- router ---------- */
  const CREW_TABS = [['#/route', 'Route'], ['#/job', 'Job']];
  const OFFICE_TABS = [['#/today', 'Today'], ['#/clients', 'Clients'], ['#/approvals', 'Approvals']];
  const TAB_OF = { stop: 'job', photo: 'job', client: 'clients', today: 'today' };
  function drawNav() {
    const items = isCrew() ? CREW_TABS : OFFICE_TABS.concat(me.role === 'Owner' ? [['#/settings', 'Settings']] : []);
    const name = location.hash.split('/')[1] || (isCrew() ? 'route' : 'today'), cur = '#/' + (TAB_OF[name] || name);
    nav.replaceChildren(...items.map(([h, t]) => el('a', { href: h, 'aria-current': h === cur ? 'page' : false }, t)));
    nav.hidden = false;
  }

  function render() {
    if (!me) return;
    closeSheet();
    const [, name, arg] = location.hash.split('/'), id = arg ? decodeURIComponent(arg) : '';
    drawNav(); drawClock();
    const crew = { route: crewRoute, today: crewRoute, job: () => crewJob(id), stop: () => crewJob(id), photo: () => crewJob(id), sync: syncScreen };
    const office = { today: () => ownerToday(id), clients, client: () => clientPage(id), approvals, settings, sync: syncScreen };
    const table = isCrew() ? crew : office, route = table[name] || table[isCrew() ? 'route' : 'today'];
    Promise.resolve(route()).catch(e => screen('Error', el('p', { class: 'error' }, e.message)));
  }
  window.addEventListener('hashchange', render);

  /* ---------- sign-in and boot ---------- */
  function signInScreen(msg) {
    nav.hidden = true; topL.replaceChildren(); topR.replaceChildren(); document.body.className = '';
    const box = el('div', { class: 'gbtn' });
    const kids = [el('img', { src: 'assets/icon_192.png', alt: '', class: 'hero', width: '96', height: '96' }),
      el('p', {}, 'Sign in with your Wright Way Google account.'), box, msg ? el('p', { class: 'error' }, msg) : null];
    if (A.isMock) kids.push(el('p', { class: 'note' }, 'Mock mode (no API_URL). Pick a role:'),
      el('div', { class: 'grid2' }, window.WWHMock.roles.map(r => btn(r, () => { window.WWHMock.setRole(r); A.setToken('mock'); afterSignIn(); }, 'btn-primary'))));
    screen('Wright Way Hub', ...kids);
    if (!A.isMock) A.renderButton(box).catch(e => box.replaceChildren(el('p', { class: 'error' }, e.message)));
  }

  async function enter(who) {
    me = who; me.email = String(me.email || '').toLowerCase();
    document.body.className = isCrew() ? 'role-crew' : 'role-office';
    await loadLocal(); await loadClock();
    Q.setUser(me.email);
    drawAvatar(); drawClock(); refreshServerHours();
    const home = isCrew() ? '#/route' : '#/today';
    if (!location.hash || location.hash === '#/') location.hash = home; else render();
  }

  async function afterSignIn() {
    const r = await A.call('whoAmI');
    if (r.ok) { await Q.kvSet('me', r.data); banner.hidden = true; return enter(r.data); }
    const cached = await Q.kvGet('me');
    if (r.network && cached) return enter(cached);
    const code = r.error && r.error.code, notListed = code === 'unknown_employee' || code === 'inactive_employee' ||
      /no Employees row|employee inactive/.test(A.errText(r.error));   // message match: fallback for an older backend
    signInScreen(notListed ? 'This Google account is not on the Wright Way team list. Ask Justin to add it.' : errMsg(r.error));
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
    me = null; clock = null; serverMins = null; today = null;
    location.hash = ''; signInScreen();
  }

  function loadScript(src) {
    return new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => fail(new Error('load ' + src)); document.head.append(s); });
  }

  async function boot() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    if (A.isMock) await loadScript('mock/mock-api.js');
    const cached = await Q.kvGet('me').catch(() => null);
    if (A.hasValidToken()) return afterSignIn();
    if (cached && !A.isMock) { enter(cached); return; }   // offline-friendly: work from the cache; sender asks for sign-in
    signInScreen();
  }
  boot();
})();

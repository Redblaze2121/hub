/* app.js — Wright Way Hub PWA: boot, sign-in, hash router and screens (spec 6 crew, spec 7 owner/office).
 * Role scoping here is cosmetic; the server filters. Crew views still drop every *_cents field. */
(function () {
  'use strict';
  const Q = window.WWHQueue, A = window.WWHApi;
  const STATUS = { Planned: ['Planned', 'planned'], InProgress: ['Started', 'started'], Done: ['Done', 'done'],
    Skipped: ['Skipped', 'skipped'], Moved: ['Moved', 'planned'], Cancelled: ['Cancelled', 'planned'] };
  const SKIP_REASONS = [['Rain', 'Rain'], ['Holiday', 'Holiday'], ['ClientRequest', 'Client asked'], ['NoAccess', 'No access'], ['Other', 'Other']];
  const view = document.getElementById('view'), nav = document.getElementById('nav'), banner = document.getElementById('banner');
  let me = null, sync = Q.status(), today = null, local = { date: '', map: {} };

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
  const mapsUrl = p => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p && p.lat && p.lng ? p.lat + ',' + p.lng : [addr(p), p && p.state, p && p.zip].filter(Boolean).join(' '));
  // e is the API's {code, message} (or a plain string from older code paths).
  const errMsg = e => (((e && e.code) === 'network' || /^network/.test(A.errText(e))) ? 'No connection. Try again when you have signal.' : A.errText(e));
  const fmtH = mins => (Math.max(0, Number(mins) || 0) / 60).toFixed(1);
  const money = c => (c === '' || c === undefined || c === null ? '' : '$' + (Number(c) / 100).toFixed(2));

  /* ---------- sync badge ---------- */
  function badgeText(s) {
    if (!s.online) return ['Offline', 'off'];
    if (s.rejected) return [s.rejected + ' need attention', 'bad'];
    if (s.waiting) return [s.waiting + ' waiting', 'wait'];
    return ['All synced', 'ok'];
  }
  function badge() { const [t, c] = badgeText(sync); return link(t, '#/sync', 'badge badge-' + c); }
  window.addEventListener('wwh:sync', e => {
    sync = e.detail;
    document.querySelectorAll('.badge').forEach(b => b.replaceWith(badge()));
    if (location.hash === '#/sync') render();
  });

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
      const snap = { date: res.data.date, stops: scrub(res.data.stops || []), fetched_at: new Date().toISOString() };
      if (!date || date === me.today) await Q.kvSet('today', snap);
      return { snap, fresh: true };
    }
    const cached = await Q.kvGet('today');
    if (cached && (!date || cached.date === date)) return { snap: cached, fresh: false, error: res.error };
    return { snap: null, error: res.error };
  }
  const findStop = id => (today && today.stops.find(s => s.visit && s.visit.visit_id === id)) || null;

  /* ---------- crew screens ---------- */
  async function crewToday() {
    screen('Today', el('p', { class: 'muted' }, 'Loading…'));
    const r = await loadToday();
    today = r.snap;
    const clock = (await Q.kvGet('clock')) || {};
    const kids = [el('div', { class: 'row between' }, el('p', { class: 'muted' }, me.name + ' · ' + me.today), badge()),
      link(clockOn(clock) ? 'Clocked in · ' + hours(clock) + ' h' : 'Not clocked in — tap to clock in', '#/clock', 'card card-link')];
    if (!r.fresh && today) kids.push(el('p', { class: 'note' }, 'Offline copy from ' + fmtTime(today.fetched_at)));
    if (!today) kids.push(el('p', { class: 'error' }, 'Could not load today: ' + errMsg(r.error)));
    else if (!today.stops.length) kids.push(el('p', { class: 'muted' }, 'No stops today.'));
    else kids.push(el('ol', { class: 'stops' }, today.stops.map((s, i) => el('li', {},
      el('a', { href: '#/stop/' + encodeURIComponent(s.visit.visit_id), class: 'stop' },
        el('span', { class: 'num' }, String(s.visit.route_order || i + 1)),
        el('span', { class: 'stop-main' }, el('strong', {}, s.client_name + ' · ' + ((s.property && s.property.address1) || '')),
          el('span', { class: 'muted' }, s.visit.title || '')),
        chip(shownStatus(s.visit)))))));
    kids.push(btn('Refresh', crewToday, 'btn-ghost'));
    screen('Today', ...kids);
  }

  async function crewStop(id) {
    if (!today) today = await Q.kvGet('today');
    const s = findStop(id);
    if (!s) return screen('Stop', el('p', { class: 'error' }, 'This stop is not in today\'s route.'), link('Back to Today', '#/today', 'btn'));
    const v = s.visit, p = s.property || {}, refs = { visit_id: v.visit_id, property_id: v.property_id || p.property_id || '' };
    const panel = el('div', { class: 'panel', hidden: true });
    const act = async (type, status, payload) => {
      await tap(type, Object.assign({}, refs, payload ? { payload } : {}));
      if (status) await setLocal(v.visit_id, status);
      toast(status ? 'Saved: ' + STATUS[status][0] : 'Saved'); crewStop(id);
    };
    const showSkip = () => { panel.hidden = false; panel.replaceChildren(el('h2', {}, 'Skip — why?'),
      el('div', { class: 'grid2' }, SKIP_REASONS.map(([k, label]) => btn(label, () => act('visit_skip', 'Skipped', { reason: k }), 'btn-amber'))),
      btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')); panel.querySelector('button').focus(); };
    const showNote = () => {
      const ta = el('textarea', { id: 'note', rows: '4', maxlength: '1000' });
      panel.hidden = false;
      panel.replaceChildren(el('label', { for: 'note' }, 'Note for this stop'), ta,
        el('div', { class: 'grid2' }, btn('Save note', () => { if (ta.value.trim()) act('note', null, { text: ta.value.trim() }); }, 'btn-primary'),
          btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
      ta.focus();
    };
    const st = shownStatus(v), checklist = [v.title, p.bed_notes, p.turf_sqft ? 'Turf: ' + p.turf_sqft + ' sq ft' : ''].filter(Boolean);
    screen(s.client_name || 'Stop',
      el('div', { class: 'row between' }, chip(st), badge()),
      el('p', { class: 'addr' }, addr(p) || 'No address on file'),
      el('a', { class: 'btn btn-ghost', href: mapsUrl(p), target: '_blank', rel: 'noopener' }, 'Open in Maps'),
      p.access_notes ? el('div', { class: 'card' }, el('h2', {}, 'Access'), el('p', {}, p.access_notes)) : null,
      el('div', { class: 'card' }, el('h2', {}, 'Checklist'), checklist.length ? el('ul', {}, checklist.map(t => el('li', {}, t))) : el('p', { class: 'muted' }, 'Nothing listed.')),
      el('div', { class: 'grid2' },
        btn('Start', () => act('visit_start', 'InProgress'), 'btn-sage', { disabled: st !== 'Planned' && st !== 'Skipped' }),
        btn('Done', () => act('visit_done', 'Done'), 'btn-primary', { disabled: st === 'Done' }),
        btn('Skip…', showSkip, 'btn-amber', { disabled: st === 'Done' }),
        link('Photo', '#/photo/' + encodeURIComponent(v.visit_id), 'btn btn-ghost'),
        btn('Note…', showNote, 'btn-ghost')),
      panel, link('← Back to Today', '#/today', 'btn btn-ghost'));
  }

  // Clock state is kept on the phone for the offline hours display; the server's Timesheets are the record,
  // and the Clock screen shows them (myTimesheet) whenever the phone is online.
  const clockOn = c => c.date === (me && me.today) && c.on;
  function hours(c) {
    if (c.date !== me.today || !c.log) return '0.0';
    let ms = 0, inAt = null, lunchAt = null;
    c.log.concat(c.on ? [{ t: 'now', at: Date.now() }] : []).forEach(x => {
      if (x.t === 'in') inAt = x.at;
      if ((x.t === 'out' || x.t === 'now') && inAt) { ms += x.at - inAt; inAt = null; if (lunchAt) { ms -= x.at - lunchAt; lunchAt = null; } }
      if (x.t === 'brk' && x.kind === 'Lunch') lunchAt = x.at;
      if ((x.t === 'end' || (x.t === 'brk' && x.kind !== 'Lunch')) && lunchAt) { ms -= x.at - lunchAt; lunchAt = null; }
    });
    return (Math.max(0, ms) / 3600e3).toFixed(1);
  }

  async function crewClock() {
    let c = (await Q.kvGet('clock')) || {};
    if (c.date !== me.today) c = { date: me.today, on: false, brk: '', log: [] };
    const save = async (type, logItem, payload) => {
      await tap(type, payload ? { payload } : {});
      c.log.push(Object.assign({ at: Date.now() }, logItem));
      await Q.kvSet('clock', c);
      if (type === 'clock_in') loadToday();   // spec 6: route snapshot on clock-in
      crewClock();
    };
    const toggle = kind => () => {
      if (c.brk === kind) { c.brk = ''; save('break_end', { t: 'end' }); } else { c.brk = kind; save('break_start', { t: 'brk', kind }, { kind }); }
    };
    const big = el('p', { class: 'big' }, hours(c) + ' h today');
    const src = el('p', { class: 'muted' }, navigator.onLine ? 'Checking server hours…' : 'Offline: hours counted on this phone.');
    screen('Clock',
      el('div', { class: 'row between' }, big, badge()), src,
      c.on ? btn('Clock out', () => { c.on = false; c.brk = ''; save('clock_out', { t: 'out' }); }, 'btn-xl btn-amber')
        : btn('Clock in', () => { c.on = true; save('clock_in', { t: 'in' }); }, 'btn-xl btn-primary'),
      el('div', { class: 'grid2' },
        btn(c.brk === 'Lunch' ? 'End lunch' : 'Lunch', toggle('Lunch'), 'btn-toggle', { 'aria-pressed': String(c.brk === 'Lunch'), disabled: !c.on }),
        btn(c.brk === 'Drive' ? 'End drive' : 'Drive', toggle('Drive'), 'btn-toggle', { 'aria-pressed': String(c.brk === 'Drive'), disabled: !c.on })),
      el('p', { class: 'muted' }, c.on ? (c.brk ? 'On ' + c.brk.toLowerCase() + '.' : 'Working.') : 'Clocked out.'),
      el('ul', { class: 'log' }, c.log.slice().reverse().map(x => el('li', {}, fmtTime(new Date(x.at).toISOString()) + ' · ' +
        ({ in: 'Clock in', out: 'Clock out', end: 'Break end' }[x.t] || 'Start ' + (x.kind || '').toLowerCase())))));
    if (!navigator.onLine) return;
    const r = await A.call('myTimesheet', {});
    if (!big.isConnected) return;   // the person moved on (or tapped again) while this was loading
    if (!r.ok) { src.textContent = 'Hours counted on this phone (' + errMsg(r.error) + ').'; return; }
    big.textContent = fmtH(r.data.total_minutes) + ' h today';
    src.textContent = 'Server hours as of ' + fmtTime(r.data.as_of) + '; this phone counts ' + hours(c) + ' h' +
      (sync.waiting ? '; ' + sync.waiting + ' tap(s) still sending' : '') + '.';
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

  async function crewPhoto(id) {
    if (!today) today = await Q.kvGet('today');
    const s = findStop(id);
    let blob = null;
    const prev = el('div', { class: 'preview' }), cap = el('input', { id: 'cap', type: 'text', maxlength: '300', placeholder: 'Optional' });
    const save = btn('Save photo', async () => {
      if (!blob) return;
      save.disabled = true;
      await tap('photo', { visit_id: id, property_id: s ? s.visit.property_id || (s.property || {}).property_id || '' : '', payload: { caption: cap.value.trim() } }, { askGps: true, blob });
      toast('Photo saved; it will upload when online'); location.hash = '#/stop/' + encodeURIComponent(id);
    }, 'btn-primary', { disabled: true });
    const input = el('input', { id: 'cam', type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden', onchange: async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      prev.replaceChildren(el('p', { class: 'muted' }, 'Preparing…'));
      try { blob = await downscale(f); prev.replaceChildren(el('img', { src: URL.createObjectURL(blob), alt: 'Photo preview' }),
        el('p', { class: 'muted' }, Math.round(blob.size / 1024) + ' KB')); save.disabled = false; }
      catch (err) { prev.replaceChildren(el('p', { class: 'error' }, err.message)); }
    } });
    screen('Photo', el('p', { class: 'muted' }, s ? 'For ' + s.client_name + ' · ' + ((s.property && s.property.address1) || '') : 'Stop ' + id),
      input, el('label', { for: 'cam', class: 'btn btn-sage btn-xl', tabindex: '0', onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } } }, 'Take photo'),
      prev, el('label', { for: 'cap' }, 'Caption'), cap, save, link('← Back to stop', '#/stop/' + encodeURIComponent(id), 'btn btn-ghost'));
  }

  async function syncScreen() {
    const items = (await Q.list()).sort((a, b) => a.seq - b.seq), mine = items.filter(r => r.owner === me.email);
    const s = sync;
    screen('Sync', el('div', { class: 'row between' }, badge(), btn('Retry now', () => Q.retryAll(), 'btn-primary', { disabled: s.sending })),
      el('p', { class: 'muted' }, s.sending ? 'Sending…' : s.nextRetryAt ? 'Next try ' + fmtTime(new Date(s.nextRetryAt).toISOString()) : ''),
      s.lastError ? el('p', { class: 'error' }, 'Last error: ' + s.lastError) : null,
      s.lastOk ? el('p', { class: 'muted' }, 'Last sent ' + fmtTime(s.lastOk)) : null,
      s.other ? el('p', { class: 'note' }, s.other + ' event(s) from another account on this phone wait for that person to sign in.') : null,
      mine.length ? el('ul', { class: 'queue' }, mine.map(r => el('li', { class: r.state === 'rejected' ? 'rej' : '' },
        el('strong', {}, r.event.type.replace('_', ' ')), ' · ', fmtTime(r.event.device_at), r.event.visit_id ? ' · ' + r.event.visit_id : '',
        r.blob ? ' · photo ' + Math.round(r.blob.size / 1024) + ' KB' : '',
        r.error ? el('div', { class: 'error' }, r.error) : null,
        r.state === 'rejected' ? btn('Delete', () => { if (confirm('Delete this event? It will never reach the office.')) Q.drop(r.seq).then(syncScreen); }, 'btn-ghost btn-sm') : null)))
        : el('p', { class: 'muted' }, 'Nothing waiting.'));
  }

  /* ---------- owner / office screens ---------- */
  async function ownerToday(date) {
    date = date || me.today;
    const shift = n => { const d = new Date(date + 'T12:00:00'); d.setDate(d.getDate() + n); location.hash = '#/today/' + d.toISOString().slice(0, 10); };
    screen('Today', el('p', { class: 'muted' }, 'Loading…'));
    const r = await loadToday(date), groups = {};
    const head = el('div', { class: 'row between' }, btn('‹ Prev', () => shift(-1), 'btn-ghost btn-sm'), el('strong', {}, date), btn('Next ›', () => shift(1), 'btn-ghost btn-sm'));
    if (!r.snap) return screen('Today', head, el('p', { class: 'error' }, errMsg(r.error)));
    r.snap.stops.forEach(s => { (groups[s.visit.crew || 'Unassigned'] = groups[s.visit.crew || 'Unassigned'] || []).push(s); });
    const counts = st => r.snap.stops.filter(s => s.visit.status === st).length;
    screen('Today', head, r.fresh ? null : el('p', { class: 'note' }, 'Offline copy'),
      el('p', { class: 'muted' }, r.snap.stops.length + ' stops · ' + counts('Done') + ' done · ' + counts('Skipped') + ' skipped'),
      Object.keys(groups).sort().map(crew => el('section', {}, el('h2', {}, crew), el('ul', { class: 'stops' }, groups[crew].map(s => el('li', {},
        el('a', { class: 'stop', href: '#/client/' + encodeURIComponent(s.visit.client_id || '') },
          el('span', { class: 'num' }, String(s.visit.route_order || '·')),
          el('span', { class: 'stop-main' }, el('strong', {}, s.client_name || ''), el('span', { class: 'muted' }, addr(s.property) + (s.visit.title ? ' · ' + s.visit.title : '')),
            s.visit.skip_reason ? el('span', { class: 'muted' }, 'Reason: ' + s.visit.skip_reason) : null),
          chip(s.visit.status))))))),
      r.snap.stops.length ? null : el('p', { class: 'muted' }, 'No stops on this day.'));
  }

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

  async function clientPage(id) {
    screen('Client', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getClient', { client_id: id });
    if (!r.ok) return screen('Client', el('p', { class: 'error' }, errMsg(r.error)), link('← Clients', '#/clients', 'btn btn-ghost'));
    const c = r.data.client || {}, owner = me.role === 'Owner';
    const kv = (k, v) => (v === '' || v === undefined || v === null ? null : el('div', { class: 'kv' }, el('span', { class: 'muted' }, k), el('span', {}, String(v))));
    screen(c.display_name || id, chip(c.status),
      el('div', { class: 'card' }, c.phone ? el('a', { href: 'tel:' + String(c.phone).replace(/[^\d+]/g, ''), class: 'btn btn-ghost' }, 'Call ' + c.phone) : null,
        kv('Email', c.billing_email), kv('Billing city', c.billing_city), kv('Terms', c.payment_terms),
        owner ? kv('Usual invoice', money(c.usual_invoice_cents)) : null, owner ? kv('Private note', c.private_note) : null),
      el('h2', {}, 'Contacts'), el('ul', { class: 'plain' }, (r.data.contacts || []).map(k => el('li', {}, (k.name || '') + (k.role ? ' (' + k.role + ')' : '') + (k.phone ? ' · ' + k.phone : '') + (k.email ? ' · ' + k.email : '')))),
      el('h2', {}, 'Properties'), (r.data.properties || []).map(p => el('div', { class: 'card' }, el('strong', {}, (p.label ? p.label + ' · ' : '') + addr(p)),
        p.access_notes ? el('p', {}, 'Access: ' + p.access_notes) : null, kv('Crew', p.crew), kv('Route day', p.route_day),
        el('a', { class: 'btn btn-ghost btn-sm', href: mapsUrl(p), target: '_blank', rel: 'noopener' }, 'Open in Maps'))),
      link('← Clients', '#/clients', 'btn btn-ghost'));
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
  const CREW = [['#/today', 'Today'], ['#/clock', 'Clock'], ['#/sync', 'Sync']];
  const OFFICE = [['#/today', 'Today'], ['#/clients', 'Clients'], ['#/approvals', 'Approvals']];
  function drawNav() {
    const items = isCrew() ? CREW : OFFICE.concat(me.role === 'Owner' ? [['#/settings', 'Settings']] : []);
    const cur = '#/' + (location.hash.split('/')[1] || 'today');
    nav.replaceChildren(...items.map(([h, t]) => el('a', { href: h, 'aria-current': h === cur ? 'page' : false }, t)));
    nav.hidden = false;
  }

  function render() {
    if (!me) return;
    const [, name, arg] = location.hash.split('/'), id = arg ? decodeURIComponent(arg) : '';
    drawNav();
    const crew = { today: crewToday, stop: () => crewStop(id), clock: crewClock, photo: () => crewPhoto(id), sync: syncScreen };
    const office = { today: () => ownerToday(id), clients, client: () => clientPage(id), approvals, settings, sync: syncScreen };
    const route = (isCrew() ? crew : office)[name] || (isCrew() ? crew : office).today;
    Promise.resolve(route()).catch(e => screen('Error', el('p', { class: 'error' }, e.message)));
  }
  window.addEventListener('hashchange', render);

  /* ---------- sign-in and boot ---------- */
  function signInScreen(msg) {
    nav.hidden = true;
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
    document.getElementById('who').textContent = me.name || '';
    document.getElementById('signout').hidden = false;
    await loadLocal();
    Q.setUser(me.email);
    if (!location.hash || location.hash === '#/') location.hash = '#/today'; else render();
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

  document.getElementById('signout').addEventListener('click', async () => {
    const s = Q.status();
    if (s.waiting + s.rejected && !confirm('You have unsent events. They stay on this phone and send when you sign back in. Sign out?')) return;
    A.signOut(); for (const k of ['me', 'today', 'clock', 'local']) await Q.kvDel(k); Q.setUser('');
    me = null; document.getElementById('who').textContent = ''; document.getElementById('signout').hidden = true;
    location.hash = ''; signInScreen();
  });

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

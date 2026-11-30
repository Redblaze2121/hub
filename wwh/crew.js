/* crew.js — crew screens (spec 6, UI_NOTES Nov 27): Route (ordered stops, Maps links, optional static map) and Job
 * (the selected stop: address, access, checklist, Start/Done/Skip, Photo, Note), plus the Sync queue screen that every
 * role can open from the avatar menu. Task visits (blades, parts runs) show like a stop with no address or Maps link. */
(function () {
  'use strict';
  const U = window.WWHApp, { Q, CFG, STATUS, SKIP_REASONS, el, btn, link, ext, chip, toast, screen, fmtTime, addr, place, stopMaps, errMsg } = U;
  const MAPS_LEG = 11;   // Google Maps links take origin + 9 waypoints + destination
  let today = null, local = { date: '', map: {} }, routeMode = 'list';

  /* ---------- local status overlay (taps not yet folded by the server) ---------- */
  async function loadLocal(me) { local = (await Q.kvGet('local')) || { date: '', map: {} }; if (local.date !== me.today) local = { date: me.today, map: {} }; today = null; }
  U.onEnter(loadLocal);
  async function setLocal(id, status) { local.map[id] = status; local.date = U.me().today; await Q.kvSet('local', local); }
  function shownStatus(v) {
    const l = local.map[v.visit_id];
    if (!l) return v.status;
    if (v.status === 'Done' || v.status === 'Cancelled' || v.status === 'Moved') return v.status;
    return l;
  }
  const findStop = id => (today && today.stops.find(s => s.visit && s.visit.visit_id === id)) || null;
  const openStop = s => ['Planned', 'InProgress', 'Moved'].indexOf(shownStatus(s.visit)) >= 0;
  const isTask = s => s.visit && s.visit.kind === 'Task';

  /* ---------- Maps links ---------- */
  // Turn-by-turn for the stops still to do, in route order. A Maps link carries at most 11 stops, so a
  // longer day becomes several legs; each leg starts where the last one ended. Tasks have no address and are left out.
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
    const marks = stops.slice(0, 35).map((s, i) => (place(s.property) ? 'markers=' + encodeURIComponent('color:0x415240|label:' + lab(i) + '|' + place(s.property)) : '')).filter(Boolean);
    return 'https://maps.googleapis.com/maps/api/staticmap?size=640x480&scale=2&' + marks.join('&') + '&key=' + encodeURIComponent(CFG.MAPS_KEY);
  }

  /* ---------- Route ---------- */
  // Perf pass: the saved route draws at once; the server copy replaces it only if it changed. A copy under a minute old
  // (a tab switch) costs no call; Refresh and Sync now always ask the server.
  async function crewRoute(opts) {
    const force = !!(opts && opts.force), seq = U.navSeq(), old = await Q.kvGet('today');
    let shown = '';
    if (old && old.date === U.me().today) { today = old; drawRoute({ snap: old, fresh: true }); shown = JSON.stringify(old.stops); }
    else screen('Route', el('p', { class: 'muted' }, 'Loading…'));
    const r = await U.loadToday(undefined, { force });
    if (seq !== U.navSeq()) return;
    if (shown && r.snap && (r.recent || (r.fresh && JSON.stringify(r.snap.stops) === shown))) return;
    if (r.snap) today = r.snap;
    drawRoute(r);
  }
  const refresh = () => crewRoute({ force: true });
  function drawRoute(r) {
    if (!r.snap) return screen('Route', el('p', { class: 'error' }, 'Could not load today: ' + errMsg(r.error)), btn('Try again', refresh, 'btn-primary'));
    const today = r.snap;
    const stops = today.stops, done = stops.filter(s => shownStatus(s.visit) === 'Done').length, legs = routeLegs(stops);
    const head = [el('p', { class: 'muted' }, today.date + ' · ' + stops.length + ' stops · ' + done + ' done'),
      !r.fresh ? el('p', { class: 'note' }, 'Offline copy from ' + fmtTime(today.fetched_at)) : null];
    if (CFG.MAPS_KEY && stops.length) {
      head.push(el('div', { class: 'seg', role: 'group', 'aria-label': 'Show as' },
        btn('List', () => { routeMode = 'list'; crewRoute(); }, 'btn-toggle', { 'aria-pressed': String(routeMode === 'list') }),
        btn('Map', () => { routeMode = 'map'; crewRoute(); }, 'btn-toggle', { 'aria-pressed': String(routeMode === 'map') })));
    }
    const routeLinks = legs.map(l => ext(legs.length > 1 ? 'Open route in Maps (stops ' + l.from + '–' + l.to + ')' : 'Open whole route in Maps', l.url, 'btn btn-sage'));
    if (!stops.length) return screen('Route', head, el('p', { class: 'muted' }, 'No stops today.'), btn('Refresh', refresh, 'btn-ghost'));
    const body = CFG.MAPS_KEY && routeMode === 'map'
      ? el('img', { class: 'map', src: staticMapUrl(stops), alt: 'Map of today\'s ' + stops.length + ' stops, numbered in route order', width: '640', height: '480' })
      : el('ol', { class: 'stops' }, stops.map((s, i) => el('li', { class: 'stop-row' + (isTask(s) ? ' stop-task' : '') },
        el('a', { href: '#/job/' + encodeURIComponent(s.visit.visit_id), class: 'stop', onclick: () => Q.kvSet('job', s.visit.visit_id) },
          el('span', { class: 'num' }, String(i + 1)),
          isTask(s)
            ? el('span', { class: 'stop-main' }, el('strong', {}, s.visit.title || 'Task'), el('span', { class: 'muted' }, 'Task' + (s.visit.est_minutes ? ' · ' + s.visit.est_minutes + ' min' : '')),
              s.visit.notes ? el('span', { class: 'muted' }, s.visit.notes) : null)
            : el('span', { class: 'stop-main' }, el('strong', {}, s.client_name || 'Stop'), el('span', {}, addr(s.property) || 'No address'),
              s.visit.title ? el('span', { class: 'muted' }, s.visit.title) : null),
          chip(shownStatus(s.visit))),
        stopMaps(s) ? ext('Maps', stopMaps(s), 'btn btn-ghost btn-maps') : null)));
    screen('Route', head, routeLinks, body, btn('Refresh', refresh, 'btn-ghost'));
  }

  /* ---------- Job ---------- */
  async function pickJob(id) {
    if (!today) today = await Q.kvGet('today');
    if (!today) { const r = await U.loadToday(); today = r.snap; }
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
    const panel = el('div', { class: 'panel', hidden: true }), st = shownStatus(v), task = isTask(s);
    const again = () => crewJob(v.visit_id);
    const act = async (type, status, payload) => {
      await U.tap(type, Object.assign({}, refs, payload ? { payload } : {}));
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
    const showPhoto = () => { panel.hidden = false; photoPanel(panel, refs, again, closeBtn()); };
    const checklist = [v.title, v.notes, v.est_minutes ? 'About ' + v.est_minutes + ' min' : '', p.bed_notes, p.turf_sqft ? 'Turf: ' + p.turf_sqft + ' sq ft' : ''].filter(Boolean);
    const idx = today.stops.indexOf(s), next = today.stops.slice(idx + 1).find(openStop);
    screen(task ? (v.title || 'Task') : (s.client_name || 'Job'),
      el('div', { class: 'row between' }, chip(st), el('span', { class: 'muted' }, 'Stop ' + (idx + 1) + ' of ' + today.stops.length)),
      task ? el('p', { class: 'addr' }, 'Task (no address)') : el('p', { class: 'addr' }, addr(p) || 'No address on file'),
      !task && stopMaps(s) ? ext('Open in Maps', stopMaps(s), 'btn btn-ghost') : null,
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
  function photoPanel(panel, refs, done, cancel) {
    let blob = null;
    const prev = el('div', { class: 'preview' }), cap = el('input', { id: 'cap', type: 'text', maxlength: '300', placeholder: 'Optional' });
    const save = btn('Save photo', async () => {
      if (!blob) return;
      save.disabled = true;
      await U.tap('photo', Object.assign({}, refs, { payload: { caption: cap.value.trim() } }), { askGps: true, blob });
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

  /* ---------- Sync queue (every role) ---------- */
  function syncLevel(s) {
    if (s.rejected) return ['bad', s.rejected + ' need attention'];
    if (s.waiting) return ['wait', s.waiting + ' waiting to send' + (s.online ? '' : ' (offline)')];
    return ['ok', s.online ? 'All synced' : 'Offline · nothing waiting'];
  }
  async function syncScreen() {
    const me = U.me(), items = (await Q.list()).sort((a, b) => a.seq - b.seq), mine = items.filter(r => r.owner === me.email);
    const s = U.sync(), [lvl, text] = syncLevel(s);
    screen('Sync', el('div', { class: 'menu-sync' }, el('span', { class: 'dot dot-' + lvl, 'aria-hidden': 'true' }), el('span', {}, text)),
      btn('Send now', () => Q.retryAll(), 'btn-primary', { disabled: s.sending }),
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
      link('‹ Back', U.isCrew() ? '#/route' : '#/schedule', 'btn btn-ghost'));
  }

  const job = args => crewJob(args[0] || '');
  const route = () => crewRoute();   // the router passes hash args; a route load is never forced
  Object.assign(U.crewScreens, { route, today: route, job, stop: job, photo: job, sync: syncScreen });
  U.officeScreens.sync = syncScreen;
})();

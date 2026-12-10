/* crew.js — crew screens (spec 6, UI_NOTES Nov 27): Route (ordered stops, Maps links, optional static map) and Job
 * (the selected stop: address, access, checklist, Start/Done/Skip, Photo, Note), plus the Sync queue screen that every
 * role can open from the avatar menu. Task visits (blades, parts runs) show like a stop with no address or Maps link.
 * Routing pass (2026-11-30): a small third tab, All jobs: Available (unassigned and other crews' stops today, Start =
 * claimVisit then the normal Start) and Other routes (read-only, per crew). Every list: title bold, client + address under.
 * P4P pass (1.7.0): a small fourth tab, Me: this week's scorecard (own numbers only) and the equipment hours/miles quick log.
 * Pass 11 (geo.js): distance to each stop when the phone's position is known (clocked in only); U.crewStops / U.crewAct let the
 * auto-arrive proposal start or finish a stop through the same tap as the buttons; Me says what the app does with location.
 * Pass 17 (media.js): the Job screen shows "Photos & notes for this property" (the stop's property_media: the owner's site-visit photos,
 * videos and notes for the crew), a Video button (record -> sent in parts by the queue, with a progress bar), and the Route row a small
 * "3 photos · 1 note" badge. Route and Me carry the auto-arrive status line; Me asks once (on a tap) to allow alerts in the background.
 * Pass 25 (checklist.js, waitlist.js): the Job screen shows the visit checklist inline (stop.checklist, autosaved; a photo item opens the photo
 * panel below); every Done (Job, Route row, "Yes, it is done", auto-arrive) goes through U.checklistGate first ("2 checklist items not done":
 * Finish anyway / Go back, never blocked). Route ends with a read-only "Waiting for our crew" list (loaded when opened). */
(function () {
  'use strict';
  const U = window.WWHApp, { Q, A, CFG, STATUS, SKIP_REASONS, el, btn, link, ext, chip, pill, toast, screen, fmtTime, addr, place, stopMaps, stopTitle, stopSub, errMsg } = U;
  let today = null, local = { date: '', map: {} }, routeMode = 'list';
  const chemAsk = {};   // pass 10: visit_id -> open the Log application form once (after Done on a treatment stop)
  const otwSent = {};   // pass 9: visit_id -> when this phone sent "On the way" (until the next route refresh shows on_the_way_at)

  /* ---------- local status overlay (taps not yet folded by the server) ---------- */
  async function loadLocal(me) { local = (await Q.kvGet('local')) || { date: '', map: {} }; if (local.date !== me.today) local = { date: me.today, map: {} }; local.at = local.at || {}; today = null; }
  U.onEnter(loadLocal);
  // pass 12: the tap time too, so the pill can say "In progress — clocked in 8:14 AM" before the server has folded the tap
  async function setLocal(id, status, reason) {
    local.map[id] = status; local.date = U.me().today; local.at = local.at || {};
    const t = new Date().toISOString(), was = local.at[id] || {};
    local.at[id] = { start: status === 'InProgress' ? was.start || t : was.start || '', done: status === 'Done' ? t : '', reason: status === 'Skipped' ? reason || '' : '' };
    await Q.kvSet('local', local);
  }
  function shownStatus(v) {
    const l = local.map[v.visit_id];
    if (!l) return v.status === 'InProgress' && (v.paused_at || v.paused) ? 'Paused' : v.status;   // pass 16: paused = InProgress + paused_at
    if (v.status === 'Done' || v.status === 'Cancelled' || v.status === 'Moved') return v.status;
    return l;
  }
  // pass 12: the live status pill with this phone's own taps on top of the server copy
  function stopPill(v) {
    const st = shownStatus(v), at = (local.at && local.at[v.visit_id]) || {};
    const extra = st === 'Done' && !v.done_at ? { done_at: at.done || '' } : st === 'Skipped' && v.status !== 'Skipped' ? { skip_reason: at.reason || '' } : {};
    return pill(Object.assign({}, v, extra), { status: st, startedAt: v.started_at || at.start || '' });
  }
  const findStop = id => (today && today.stops.find(s => s.visit && s.visit.visit_id === id)) || null;
  const openStop = s => ['Planned', 'InProgress', 'Moved', 'Paused'].indexOf(shownStatus(s.visit)) >= 0;   // pass 16: Paused = clocked out, not finished
  const isTask = s => s.visit && s.visit.kind === 'Task';
  // Pass 11: "350 m" / "1.2 mi" from the phone to the stop, or '' when either position is unknown.
  const distText = s => (U.geoDistTo && !isTask(s) && s.property ? U.fmtDist(U.geoDistTo(s.property)) : '');
  const distSpan = s => el('span', { class: 'dist muted small', 'data-vid': s.visit.visit_id }, distText(s));
  // pass 17: "3 photos · 1 note" under the stop when the property has media for the crew (contract 1: getToday stop.property_media)
  const mediaBadge = s => { const pm = s.property_media || [], t = U.mediaCount ? U.mediaCount(pm) : '';
    return pm.length && t ? el('span', { class: 'mbadge', 'data-vid': s.visit.visit_id, 'aria-label': 'This property has ' + t + ' for the crew' }, t) : null; };
  window.addEventListener('wwh:pos', () => {
    if (!today) return;
    document.querySelectorAll('.dist[data-vid]').forEach(sp => { const st = findStop(sp.dataset.vid); if (st) sp.textContent = distText(st); });
  });
  // Auto-arrive (geo.js) reads the route with the statuses this phone shows, and acts through the same tap as the buttons.
  U.crewStops = () => {
    if (!today) { Q.kvGet('today').then(t => { if (t && U.me() && t.date === U.me().today && !today) today = t; }); return null; }
    return today.stops.map(st => ({ stop: st, status: shownStatus(st.visit), task: isTask(st) }));
  };
  U.crewAct = async (id, type) => {
    const st = findStop(id);
    if (!st) return;
    // pass 25: an auto-arrive "Done" asks about an unfinished checklist like the Done button does
    if (type === 'visit_done' && U.checklistGate && !U.crewAct.gated) return U.checklistGate({ visit_id: id, data: st.checklist, back: () => { location.hash = '#/job/' + encodeURIComponent(id); },
      proceed: () => { U.crewAct.gated = true; return U.crewAct(id, type).finally(() => { U.crewAct.gated = false; }); } });
    const v = st.visit, refs = { visit_id: v.visit_id, property_id: v.property_id || (st.property && st.property.property_id) || '' };
    await U.tap(type, refs);
    const status = type === 'visit_start' ? 'InProgress' : 'Done';
    await setLocal(v.visit_id, status);
    if (type === 'visit_done' && st.treatment) chemAsk[v.visit_id] = true;
    toast('Saved: ' + STATUS[status][0] + ' · ' + stopTitle(st));
    if (/^#\/(route|today|job)/.test(location.hash) || !location.hash) U.render();
  };

  /* ---------- Maps links (app.js routeLegs / staticMapUrl): the stops still to do, in route order ---------- */
  // pass 27: a Tech+ with their own start / end place: the route link starts / ends there (U.myPlace: '' for everyone else)
  const routeLegs = stops => U.routeLegs(stops.filter(openStop), U.myPlace ? { start: U.myPlace('start'), end: U.myPlace('end') } : null);
  const staticMapUrl = U.staticMapUrl;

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
  /* Pass 16: Crew view (Owner / Office): the stops assigned to the signed-in person; with none assigned, every stop today (said so). */
  function viewRoute(r) {
    if (!r.snap || U.isCrew() || !U.crewView()) return r;
    const me = U.me(), mine = r.snap.stops.filter(s => s.col === me.employee_id || String((s.visit && s.visit.assigned_ids) || '').split(',').map(x => x.trim()).indexOf(me.employee_id) >= 0);
    if (mine.length) return Object.assign({}, r, { snap: Object.assign({}, r.snap, { stops: mine }), note: el('p', { class: 'note', id: 'crewview-note' }, 'Crew view: the stops assigned to you.') });
    return Object.assign({}, r, { note: el('p', { class: 'note', id: 'crewview-note' }, 'Crew view: nothing is assigned to you today, so this is every stop.') });
  }
  function drawRoute(r0) {
    const r = viewRoute(r0);
    if (!r.snap) return screen('Route', el('p', { class: 'error' }, 'Could not load today: ' + errMsg(r.error)), btn('Try again', refresh, 'btn-primary'));
    const today = r.snap;
    const stops = today.stops, done = stops.filter(s => shownStatus(s.visit) === 'Done').length, legs = routeLegs(stops);
    const head = [el('p', { class: 'muted' }, today.date + ' · ' + stops.length + ' stops · ' + done + ' done'),
      U.autoArriveLine && U.isCrew() ? U.autoArriveLine() : null,   // pass 17
      !r.fresh ? el('p', { class: 'note' }, 'Offline copy from ' + fmtTime(today.fetched_at)) : null, upNext(today.up_next)];
    if (CFG.MAPS_KEY && stops.length) {
      head.push(el('div', { class: 'seg', role: 'group', 'aria-label': 'Show as' },
        btn('List', () => { routeMode = 'list'; crewRoute(); }, 'btn-toggle', { 'aria-pressed': String(routeMode === 'list') }),
        btn('Map', () => { routeMode = 'map'; crewRoute(); }, 'btn-toggle', { 'aria-pressed': String(routeMode === 'map') })));
    }
    // pass 27 (techplus.js): a Tech+ adds a job from here (search client -> property -> what -> when -> for whom); a plain Tech never sees it
    const addJob = U.isCrew() && U.crewAddJobButton ? U.crewAddJobButton() : null;
    if (addJob) head.push(addJob);
    // pass 28 (Part 1): "Change order" when the Owner turned "Reorder own route" on for this person (today, own stops; setRouteOrder)
    if (U.isCrew() && U.can('reorder_route') && today.date === U.me().today && stops.filter(x => !isTask(x)).length > 1) head.push(btn('Change order', e => { e.stopPropagation(); reorderSheet(today); }, 'btn-ghost', { id: 'route-reorder' }));
    // pass 29 (§3, fieldops.js): Push day / Rain day for the person's own crew (today or tomorrow) when the Owner turned the switch on
    if (U.isCrew() && U.crewDayButton) { const b = U.crewDayButton(today, refresh); if (b) head.push(b); }
    const routeLinks = legs.map(l => ext(legs.length > 1 ? 'Open route in Maps (stops ' + l.from + '–' + l.to + ')' : 'Open whole route in Maps', l.url, 'btn btn-sage'));
    if (!stops.length) return screen('Route', head, r.note || null, el('p', { class: 'muted' }, 'No stops today.'), btn('Refresh', refresh, 'btn-ghost'));
    // pass 16: the shared row (U.vrow, same as the office Day / Week / Routing lists): title + client · address over the whole width,
    // the pill and Maps on the second line under 600 px, then Start / Done / Skip
    const body = CFG.MAPS_KEY && routeMode === 'map'
      ? el('img', { class: 'map', src: staticMapUrl(stops), alt: 'Map of today\'s ' + stops.length + ' stops, numbered in route order', width: '640', height: '480' })
      : el('ol', { class: 'stops' }, stops.map((s, i) => U.vrow({ id: s.visit.visit_id, href: '#/job/' + encodeURIComponent(s.visit.visit_id), onclick: () => Q.kvSet('job', s.visit.visit_id),
        num: i + 1, cls: isTask(s) ? 'stop-task' : '',
        title: isTask(s) ? s.visit.title || 'Task' : stopTitle(s),
        sub: isTask(s) ? 'Task' + (s.visit.est_minutes ? ' · ' + s.visit.est_minutes + ' min' : '') + (s.visit.notes ? ' · ' + s.visit.notes : '') : stopSub(s) || 'No address',
        extra: isTask(s) ? null : [distSpan(s), mediaBadge(s)], pill: stopPill(s.visit), acts: stopMaps(s) ? ext('Maps', stopMaps(s), 'btn btn-ghost btn-maps') : null, after: [noPosRow(s, today), quickActs(s)] })));
    // pass 16: Route from here (the phone's position, the next 9 stops still to do, the shop); Open whole route stays for planning
    screen('Route', head, r.note || null, U.routeFromHere(stops, shownStatus), routeLinks, body, moreBlock(today), btn('Refresh', refresh, 'btn-ghost'),
      U.crewWaitBlock ? U.crewWaitBlock() : null);   // pass 25: read-only "Waiting for our crew" (loads when opened)
    if (U.geoSample) U.geoSample();   // pass 11: one position read for the distances (clocked in, permission already given)
  }

  /* Pass 28 (Part 1): the crew's own route order. A sheet with the stops and ↑ / ↓ on each; Save -> setRouteOrder {date, visit_ids} (needs a
   * connection; the server allows only the person's own stops, today or tomorrow, with the switch on). */
  function reorderSheet(snap) {
    const list = snap.stops.slice(), msg = el('p', { class: 'muted small', id: 'ro-msg', 'aria-live': 'polite' }), ol = el('ol', { class: 'plain route-edit', id: 'ro-list' });
    const mv = (i, d) => { const j = i + d; if (j < 0 || j >= list.length) return; const t = list[i]; list[i] = list[j]; list[j] = t; draw(); const b = ol.querySelector('[data-ro="' + list[j].visit.visit_id + '"][data-dir="' + (d < 0 ? 'up' : 'down') + '"]'); if (b) b.focus(); };
    const draw = () => ol.replaceChildren(...list.map((x, i) => el('li', { 'data-vid': x.visit.visit_id }, el('span', { class: 'stop-num' }, String(i + 1)),
      el('span', { class: 'stop-main' }, isTask(x) ? x.visit.title || 'Task' : stopTitle(x)),
      el('span', { class: 'arrows' }, btn('↑', () => mv(i, -1), 'btn-ghost arrow', { 'data-ro': x.visit.visit_id, 'data-dir': 'up', disabled: i === 0, 'aria-label': 'Move up: ' + stopTitle(x) }),
        btn('↓', () => mv(i, 1), 'btn-ghost arrow', { 'data-ro': x.visit.visit_id, 'data-dir': 'down', disabled: i === list.length - 1, 'aria-label': 'Move down: ' + stopTitle(x) })))));
    const save = btn('Save order', async () => {
      save.disabled = true; msg.textContent = 'Saving…';
      const r = await A.call('setRouteOrder', { date: snap.date, visit_ids: list.map(x => x.visit.visit_id) });
      save.disabled = false;
      if (!r.ok) { msg.textContent = r.error && (r.error.code === 'network' || /^network/.test(A.errText(r.error))) ? 'Saving needs a connection.' : errMsg(r.error); return; }
      U.closeSheet(); toast('Route order saved'); A.forceFresh(); refresh();
    }, 'btn-primary', { id: 'ro-save' });
    draw();
    U.openSheet('reorder', 'form-sheet', el('h2', {}, 'Change the order'), el('p', { class: 'muted small' }, 'Your stops today, top to bottom.'), ol, msg,
      el('div', { class: 'grid2' }, save, btn('Cancel', () => U.closeSheet(), 'btn-ghost', { id: 'ro-cancel' })));
  }

  /* ---------- pass 20 (L4): a route cut at the server's reply cap ----------
   * getToday answered truncated: true + next_from: Route says "Showing first N stops — pull to load more"; pulling up at the end of the list
   * (or the Load more button) asks getToday {date, from: next_from} and adds those stops to the saved route (they stay through a refresh). */
  function moreBlock(t) {
    if (!t || !t.truncated || U.crewView()) return null;
    const n = (t.stops || []).length;
    return el('div', { class: 'card', id: 'route-more-box' }, el('p', { class: 'note', id: 'route-more-note', role: 'status' }, 'Showing first ' + n + ' stops — pull to load more'),
      btn('Load more stops', loadMoreStops, 'btn-ghost', { id: 'route-more', 'aria-describedby': 'route-more-note' }));
  }
  let loadingMore = null;
  function loadMoreStops() {
    if (loadingMore) return loadingMore;
    loadingMore = (async () => {
      const t0 = await Q.kvGet('today');
      if (!t0 || !t0.truncated || t0.date !== U.me().today) return;
      const b = document.getElementById('route-more'); if (b) { b.disabled = true; b.textContent = 'Loading…'; }
      const res = await A.call('getToday', { date: t0.date, from: t0.next_from });
      if (!res.ok) { if (b) { b.disabled = false; b.textContent = 'Load more stops'; } return toast('Could not load more stops: ' + errMsg(res.error)); }
      const have = {}; t0.stops.forEach(st => { if (st.visit) have[st.visit.visit_id] = 1; });
      const add = U.scrub(res.data.stops || []).filter(st => st.visit && !have[st.visit.visit_id]), cut = res.data.truncated === true;
      const snap = Object.assign({}, t0, { stops: t0.stops.concat(add), truncated: cut, next_from: cut ? res.data.next_from : null, more_loaded: true });
      await Q.kvSet('today', snap);
      today = snap;
      if (/^#\/(route|today)/.test(location.hash) || !location.hash) drawRoute({ snap, fresh: true });
    })().finally(() => { loadingMore = null; });
    return loadingMore;
  }
  // the pull: a finger dragged up at least 60 px while the page is already at its end, with the Load more box on screen
  let pullY = null;
  const atEnd = () => innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
  window.addEventListener('touchstart', e => { pullY = document.getElementById('route-more') && atEnd() && e.touches[0] ? e.touches[0].clientY : null; }, { passive: true });
  window.addEventListener('touchend', e => { const t = e.changedTouches && e.changedTouches[0]; if (pullY !== null && t && pullY - t.clientY >= 60 && atEnd()) loadMoreStops(); pullY = null; }, { passive: true });

  /* ---------- pass 12: Start / Done / Skip right on the Route row (the same events and skip reasons as the Job screen) ---------- */
  function quickActs(s) {
    const st = shownStatus(s.visit), t = stopTitle(s), b = [];
    if (['Planned', 'Moved', 'Skipped', 'Paused'].indexOf(st) >= 0) b.push(btn(st === 'Paused' ? 'Resume' : 'Start', () => quickTap(s, 'visit_start'), 'btn-sage', { 'aria-label': (st === 'Paused' ? 'Resume: ' : 'Start: ') + t, 'data-act': 'start' }));
    if (st === 'InProgress' || st === 'Paused') b.push(btn('Done', () => quickTap(s, 'visit_done'), 'btn-primary', { 'aria-label': 'Done: ' + t, 'data-act': 'done' }));
    if (['Planned', 'Moved', 'InProgress', 'Paused'].indexOf(st) >= 0 && U.can('skip_visit')) b.push(btn('Skip…', e => { e.stopPropagation(); skipSheet(s); }, 'btn-ghost', { 'aria-label': 'Skip: ' + t, 'data-act': 'skip' }));
    return b.length ? el('div', { class: 'quick' }, b) : null;
  }
  /* Pass 24 (BUILD_BRIEF_PASS24 Part 2): a stop whose property has no map position (stop.has_position false) gets no arrival prompt. On
   * today's route the row says so, and one tap sets the position to where the phone is (geo.js setPositionHere: a fresh fix, ±75 m or
   * better; the server lets crew do it only for their own stops today). The saved route copy is updated in place (no extra call). */
  function noPosRow(s, snap) {
    if (isTask(s) || s.has_position !== false || !snap || snap.date !== U.me().today || !U.setPositionHere) return null;
    const pid = (s.property && s.property.property_id) || s.visit.property_id;
    if (!pid) return null;
    const out = el('p', { class: 'small nopos-msg', role: 'status', 'aria-live': 'polite' });
    const say = (t, k) => { out.textContent = t; out.className = 'small nopos-msg' + (k === 'error' ? ' error' : k === 'ok' ? ' pos-ok' : ' muted'); };
    const b = btn('No map position: arrival prompt off — tap to set', async () => {
      b.disabled = true;
      const np = await U.setPositionHere(pid, say);
      b.disabled = false;
      if (!np) return;
      const st = findStop(s.visit.visit_id) || s;
      st.has_position = true;
      if (st.property) Object.assign(st.property, { lat: np.lat, lng: np.lng });
      if (today) await Q.kvSet('today', today);
      toast('Map position set: the arrival prompt works at ' + stopTitle(s));
      b.remove();
    }, 'btn-ghost nopos-btn', { 'data-vid': s.visit.visit_id, 'aria-label': 'No map position for ' + stopTitle(s) + ': arrival prompt off. Tap to set it to where you are standing.' });
    return el('div', { class: 'nopos', 'data-vid': s.visit.visit_id }, b, out);
  }
  async function quickTap(s, type, payload, gated) {
    // pass 25: Done with checklist items still empty -> the reminder first (Finish anyway / Go back to the Job screen)
    if (type === 'visit_done' && !gated && U.checklistGate) return U.checklistGate({ visit_id: s.visit.visit_id, data: s.checklist, proceed: () => quickTap(s, type, payload, true),
      back: () => { Q.kvSet('job', s.visit.visit_id); location.hash = '#/job/' + encodeURIComponent(s.visit.visit_id); } });
    const v = s.visit, status = type === 'visit_start' ? 'InProgress' : type === 'visit_done' ? 'Done' : 'Skipped';
    await U.tap(type, Object.assign({ visit_id: v.visit_id, property_id: v.property_id || (s.property && s.property.property_id) || '' }, payload ? { payload } : {}));
    await setLocal(v.visit_id, status, payload && payload.reason);
    if (type === 'visit_done' && s.treatment) chemAsk[v.visit_id] = true;   // pass 10: opens the application log when they next open the Job
    U.closeSheet();
    toast('Saved: ' + (STATUS[status] || [status])[0] + ' · ' + stopTitle(s));
    crewRoute();
  }
  function skipSheet(s) {
    U.openSheet('skip', 'form-sheet', el('h2', {}, 'Skip — why?'), el('p', { class: 'muted small' }, stopTitle(s)),
      ...U.skipPicker('qs', (k, note) => quickTap(s, 'visit_skip', Object.assign({ reason: k }, note ? { note } : {}))),   // pass 28 (C)
      btn('Cancel', () => U.closeSheet(), 'btn-ghost'));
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

  /* Pass 16 (contract 3): Clock out (not finished). "Mark complete?" Yes = the normal Done tap; No = clockOut (needs a connection): the
   * open time on the job closes and the stop stays open as Paused (Resume / Done later). Queued taps go first, so the server has the Start. */
  function clockOutSheet(s, act, again) {
    const v = s.visit;
    const no = btn('No, I will come back', async () => {
      no.disabled = true;
      try { await Q.retryAll(); } catch (e) { /* the queue keeps its own error */ }
      const r = await A.call('clockOut', { visit_id: v.visit_id });
      no.disabled = false;
      if (!r.ok) { toast(r.error && (r.error.code === 'network' || /^network/.test(A.errText(r.error))) ? 'Clock out needs a connection.' : errMsg(r.error)); return; }
      await setLocal(v.visit_id, 'Paused');
      U.closeSheet(); toast('Clocked out · the job stays open'); again();
    }, 'btn-ghost', { id: 'co-no' });
    U.openSheet('clockout', 'form-sheet', el('h2', {}, 'Mark complete?'), el('p', { class: 'muted small' }, stopTitle(s)),
      el('div', { class: 'grid2', id: 'clockout-sheet' }, btn('Yes, it is done', () => { U.closeSheet(); act('visit_done', 'Done'); }, 'btn-primary', { id: 'co-yes' }), no),
      btn('Cancel', () => U.closeSheet(), 'btn-ghost', { id: 'co-cancel' }));
  }

  /* Pass 16 (contract 4): what the crew knows about the property, set from the Job screen: dry-out days after rain (0 = same day … 3+;
   * rain pushes use it) and Early start OK (default yes for commercial, no for residential; tap to override, with a note). setPropertyFlags
   * needs a connection; the saved route copy is updated so the screen shows the new values at once. */
  const DRY = [['0', 'Same day'], ['1', '1 day'], ['2', '2 days'], ['3', '3+ days']];
  const yes = x => x === true || x === 'true';
  function flagsBlock(s, again) {
    const p = s.property || {}, pid = p.property_id || s.visit.property_id;
    if (!pid) return null;
    const dry = p.dry_out_days === '' || p.dry_out_days === undefined || p.dry_out_days === null ? '' : String(Math.min(3, Number(p.dry_out_days)));
    const def = yes(p.early_start_default), early = p.early_start_ok === undefined || p.early_start_ok === '' ? def : yes(p.early_start_ok);
    const msg = el('p', { class: 'muted small', id: 'pf-msg', 'aria-live': 'polite' });
    const note = el('input', { id: 'pf-note', type: 'text', maxlength: '300', value: p.flags_note || '', placeholder: 'e.g. low spot by the back gate stays wet' });
    const save = async (patch, b) => {
      if (b) b.disabled = true;
      msg.textContent = 'Saving…';
      const r = await A.call('setPropertyFlags', Object.assign({ property_id: pid }, patch));
      if (b) b.disabled = false;
      if (!r.ok) { msg.textContent = r.error && (r.error.code === 'network' || /^network/.test(A.errText(r.error))) ? 'Saving needs a connection.' : errMsg(r.error); return; }
      // what was asked, then whatever the server says it saved (its flags object, when it sends one)
      Object.assign(p, 'dry_out_days' in patch ? { dry_out_days: patch.dry_out_days } : {}, 'early_start_ok' in patch ? { early_start_ok: patch.early_start_ok } : {},
        'note' in patch ? { flags_note: patch.note } : {}, r.data && r.data.flags && typeof r.data.flags === 'object' ? r.data.flags : {});
      if (today) await Q.kvSet('today', today);
      toast('Saved for this property'); again();
    };
    return el('div', { class: 'card', id: 'prop-flags' }, el('h2', {}, 'Property'),
      el('p', { class: 'small pf-label', id: 'pf-dry-label' }, 'Dry-out days after rain'),
      el('div', { class: 'seg seg4', role: 'group', 'aria-labelledby': 'pf-dry-label' }, DRY.map(([k, t]) => btn(t, e => save({ dry_out_days: Number(k) }, e.currentTarget), 'btn-toggle btn-sm',
        { id: 'pf-dry-' + k, 'aria-pressed': String(dry === k) }))),
      el('p', { class: 'small pf-label', id: 'pf-early-label' }, 'Early start OK (gas equipment before 8)', el('span', { class: 'muted' }, ' · default ' + (def ? 'yes (commercial)' : 'no (residential)'))),
      el('div', { class: 'seg', role: 'group', 'aria-labelledby': 'pf-early-label' },
        btn('Yes', e => save({ early_start_ok: true }, e.currentTarget), 'btn-toggle btn-sm', { id: 'pf-early-yes', 'aria-pressed': String(early) }),
        btn('No', e => save({ early_start_ok: false }, e.currentTarget), 'btn-toggle btn-sm', { id: 'pf-early-no', 'aria-pressed': String(!early) })),
      el('label', { for: 'pf-note' }, 'Note'), el('div', { class: 'row-inline' }, note, btn('Save note', e => save({ note: note.value.trim() }, e.currentTarget), 'btn-ghost', { id: 'pf-note-save' })),
      msg);
  }

  async function crewJob(id) {
    const s = await pickJob(id);
    if (!s) return screen('Job', el('p', { class: 'muted' }, today && today.stops.length ? 'Pick a stop on the Route tab.' : 'No stops today.'), link('Go to Route', '#/route', 'btn btn-primary'));
    await Q.kvSet('job', s.visit.visit_id);
    const v = s.visit, p = s.property || {}, refs = { visit_id: v.visit_id, property_id: v.property_id || p.property_id || '' };
    const panel = el('div', { class: 'panel', hidden: true }), st = shownStatus(v), task = isTask(s);
    const again = () => crewJob(v.visit_id);
    const act = async (type, status, payload, gated) => {
      // pass 25: Done with checklist items still empty -> "2 checklist items not done" (Finish anyway / Go back), never blocked
      if (type === 'visit_done' && !gated && U.checklistGate) return U.checklistGate({ visit_id: v.visit_id, data: s.checklist, proceed: () => act(type, status, payload, true),
        back: () => { const c = document.getElementById('ckl-card'); if (c) again(); } });
      await U.tap(type, Object.assign({}, refs, payload ? { payload } : {}));
      if (status) await setLocal(v.visit_id, status, payload && payload.reason);
      if (type === 'visit_done' && s.treatment) chemAsk[v.visit_id] = true;   // pass 10: a treatment stop asks for the application log
      toast(status ? 'Saved: ' + STATUS[status][0] : 'Saved'); again();
    };
    const closeBtn = () => btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost');
    const showSkip = () => { panel.hidden = false; panel.replaceChildren(el('h2', {}, 'Skip — why?'),
      ...U.skipPicker('js', (k, note) => act('visit_skip', 'Skipped', Object.assign({ reason: k }, note ? { note } : {}))), closeBtn());   // pass 28 (C)
      panel.querySelector('button').focus(); };
    const showNote = () => {
      const ta = el('textarea', { id: 'note', rows: '4', maxlength: '1000' });
      panel.hidden = false;
      panel.replaceChildren(el('label', { for: 'note' }, 'Note for this stop'), ta,
        el('div', { class: 'grid2' }, btn('Save note', () => { if (ta.value.trim()) act('note', null, { text: ta.value.trim() }); }, 'btn-primary'), closeBtn()));
      ta.focus();
    };
    const showPhoto = () => { panel.hidden = false; photoPanel(panel, refs, again, closeBtn()); };
    // pass 17: record a clip; the queue sends it in parts (offline: it waits on the phone), the bar under the buttons shows how far
    const showVideo = () => { panel.hidden = false; U.videoPanel(panel, refs, again, closeBtn(), { crew: true, idp: 'jv' }); };
    const checklist = [v.notes, v.est_minutes ? 'About ' + v.est_minutes + ' min' : '', p.bed_notes, p.turf_sqft ? 'Turf: ' + p.turf_sqft + ' sq ft' : ''].filter(Boolean);
    const idx = today.stops.indexOf(s), next = today.stops.slice(idx + 1).find(openStop);
    // Pass 9: "On the way" texts the client once per visit (Quo; Settings ONTHEWAY_ENABLED). Needs a connection; never queued.
    const otwAt = v.on_the_way_at || otwSent[v.visit_id] || '';
    const otw = !task && today.on_the_way && (otwAt || ['Planned', 'Moved', 'InProgress', 'Skipped'].indexOf(st) >= 0) ? btn(otwAt ? 'Texted: on the way ✓' : 'On the way', async e => {
      const b = e.currentTarget; b.disabled = true;
      const r = await A.call('onTheWay', { visit_id: v.visit_id });
      if (!r.ok) { b.disabled = r.error && r.error.code === 'already'; toast(r.error && (r.error.code === 'network' || /^network/.test(A.errText(r.error))) ? 'On the way needs a connection.' : errMsg(r.error)); return; }
      otwSent[v.visit_id] = r.data.on_the_way_at; toast('Texted: on the way (' + r.data.to + ')'); again();
    }, 'btn-sage', { id: 'job-otw', disabled: !!otwAt }) : null;
    screen(task ? (U.cleanTitle(v.title) || 'Task') : stopTitle(s),
      el('div', { class: 'row between' }, stopPill(v), el('span', { class: 'muted' }, 'Stop ' + (idx + 1) + ' of ' + today.stops.length)),
      !task && s.client_name ? el('p', { class: 'client-line' }, s.client_name) : null,
      task ? el('p', { class: 'addr' }, 'Task (no address)') : el('p', { class: 'addr' }, addr(p) || 'No address on file', ' ', distSpan(s)),
      !task && stopMaps(s) ? ext('Open in Maps', stopMaps(s), 'btn btn-ghost') : null,
      p.access_notes ? el('div', { class: 'card' }, el('h2', {}, 'Access'), el('p', {}, p.access_notes)) : null,
      otw,
      // pass 28 (Part 1): call / text the client, only when the Owner turned "Call / text the client" on for this person (the server then sends client_phone)
      !task && U.isCrew() && U.can('see_client_phone') && /^\d{10}$/.test(String(s.client_phone || '')) ? el('div', { class: 'grid2', id: 'job-contact' },
        el('a', { href: 'tel:+1' + s.client_phone, class: 'btn btn-ghost', id: 'job-call' }, 'Call ' + (s.client_name || 'client')),
        el('a', { href: 'sms:+1' + s.client_phone, class: 'btn btn-ghost', id: 'job-text' }, 'Text ' + (s.client_name || 'client')),
        // pass 29 (Codex 12-09c X6 / 28b): these open the phone's own apps; the Hub sends nothing here
        el('p', { class: 'muted small job-contact-cap', id: 'job-contact-cap' }, 'Opens your phone\'s own messages')) : null,
      // pass 25: the visit checklist (when one matches this visit), right above the job notes; a photo item opens the photo panel below
      task || !U.checklistCard ? null : U.checklistCard({ visit_id: v.visit_id, data: s.checklist,
        photo: !U.can('add_photos_notes') ? null : (item, onSaved) => { panel.hidden = false; photoPanel(panel, refs, again, closeBtn(), { onSaved, title: 'Photo: ' + item.label }); panel.scrollIntoView && panel.scrollIntoView({ block: 'center' }); } }),
      el('div', { class: 'card' }, el('h2', {}, 'Job notes'), checklist.length ? el('ul', {}, checklist.map(t => el('li', {}, t))) : el('p', { class: 'muted' }, 'Nothing listed.')),
      // pass 17: the office's photos, videos and notes for this property (site visits included); nothing drawn when there are none
      task || !U.mediaGallery ? null : U.mediaGallery(s.property_media || [], { id: 'job-gallery', empty: null, total: s.property_media_total, propertyId: p.property_id || v.property_id, crew: true }),
      task ? null : flagsBlock(s, again),   // pass 16: dry-out days, early start (crew can set them)
      task || !U.crewNotesBlock ? null : U.crewNotesBlock(s, again),   // pass 29 (§5, notes.js): account notes (internal / client-visible)
      el('div', { class: 'grid2 actions' },
        btn(st === 'Paused' ? 'Resume' : 'Start', () => act('visit_start', 'InProgress'), 'btn-sage', { id: 'job-start', disabled: ['Planned', 'Skipped', 'Moved', 'Paused'].indexOf(st) < 0 }),
        btn('Done', () => act('visit_done', 'Done'), 'btn-primary', { id: 'job-done', disabled: st === 'Done' }),
        // pass 16 (Yardbook pattern): leave the job without finishing it; the sheet asks "Mark complete?" first
        st === 'InProgress' ? btn('Clock out (not finished)', e => { e.stopPropagation(); clockOutSheet(s, act, again); }, 'btn-ghost', { id: 'job-clockout' }) : null,
        // pass 28 (Part 1): Skip / Photo / Video / Note follow the person's switches (the server refuses them too when off)
        U.can('skip_visit') ? btn('Skip…', showSkip, 'btn-amber', { disabled: st === 'Done', id: 'job-skip' }) : null,
        U.can('add_photos_notes') ? btn('Photo', showPhoto, 'btn-ghost', { id: 'job-photo' }) : null,
        U.can('add_photos_notes') && U.videoPanel ? btn('Video', showVideo, 'btn-ghost', { id: 'job-video' }) : null,
        U.can('add_photos_notes') ? btn('Note…', showNote, 'btn-ghost', { id: 'job-note' }) : null,
        task || !U.chemForm ? null : btn('Log application', () => U.chemForm(panel, { visit_id: v.visit_id }, again), s.treatment ? 'btn-sage' : 'btn-ghost', { id: 'job-chem' }),
        // pass 11: a robot mower or irrigation controller at this stop -> log an event for it (Robots.gs; needs a connection)
        task || !U.robotForm || !((s.robots || []).length || (s.irrigation || []).length) ? null
          : btn('Robot / irrigation…', () => U.robotForm(panel, { robots: s.robots || [], irrigation: s.irrigation || [], visit_id: v.visit_id }, again), 'btn-ghost', { id: 'job-robot' }),
        next ? link('Next stop ›', '#/job/' + encodeURIComponent(next.visit.visit_id), 'btn btn-ghost') : link('‹ Route', '#/route', 'btn btn-ghost')),
      // pass 29 (§4, fieldops.js): "Lawn is slowing down" (or "Lawn is picking up" on a Hybrid rule now every other week), a secondary button under the
      // actions; the visit stays done and billed as normal
      task || !U.slowGrowthButton ? null : U.slowGrowthButton(s, panel, again, closeBtn),
      U.uploadBar ? U.uploadBar({ visit_id: v.visit_id, property_id: refs.property_id }) : null,
      panel);
    if (chemAsk[v.visit_id] && U.chemForm) {   // pass 10: Done on a treatment stop -> the log form opens once
      delete chemAsk[v.visit_id];
      U.chemForm(panel, { visit_id: v.visit_id }, again).then(() => { if (!panel.hidden) panel.prepend(el('p', { class: 'note', id: 'chem-ask' }, 'Treatment done: log what you applied.')); });
    }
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
  // pass 25: opts {onSaved(ev), title}: a checklist photo item learns the photo's event (its answer) before the Job redraws
  function photoPanel(panel, refs, done, cancel, opts) {
    let blob = null;
    const prev = el('div', { class: 'preview' }), cap = el('input', { id: 'cap', type: 'text', maxlength: '300', placeholder: 'Optional' });
    const save = btn('Save photo', async () => {
      if (!blob) return;
      save.disabled = true;
      const ev = await U.tap('photo', Object.assign({}, refs, { payload: { caption: cap.value.trim() } }), { askGps: true, blob });
      if (!ev) { save.disabled = false; return; }   // pass 19 (H9)
      if (opts && opts.onSaved) await opts.onSaved(ev);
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
    panel.replaceChildren(el('h2', {}, (opts && opts.title) || 'Photo'), input,
      el('label', { for: 'cam', class: 'btn btn-sage', tabindex: '0', onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } } }, 'Take photo'),
      prev, el('label', { for: 'cap' }, 'Caption'), cap, el('div', { class: 'grid2' }, save, cancel));
  }

  /* ---------- All jobs (small third tab): Available + Other routes ---------- */
  const CLAIMABLE = ['Planned'];
  const crewName = v => v.crew || 'Unassigned';
  function otherRow(s, i, action) {
    const v = s.visit;
    return el('li', { class: 'claim-row' + (isTask(s) ? ' stop-task' : '') },
      el('span', { class: 'stop-num' }, String(i + 1)),
      el('span', { class: 'stop-main' }, el('strong', {}, stopTitle(s)), el('span', { class: 'stop-sub' }, isTask(s) ? 'Task' : (stopSub(s) || 'No address')),
        el('span', { class: 'crew-tag' }, crewName(v))),
      action || pill(v));
  }
  async function claimAndStart(s, b) {
    const v = s.visit;
    if (!confirm('Take "' + stopTitle(s) + '" onto your route and start it?')) return;
    b.disabled = true;
    const r = await A.call('claimVisit', { visit_id: v.visit_id });
    if (!r.ok) { b.disabled = false; toast(r.error && (r.error.code === 'network' || /^network/.test(A.errText(r.error))) ? 'Taking a stop needs a connection.' : errMsg(r.error)); return; }
    await U.tap('visit_start', { visit_id: v.visit_id, property_id: v.property_id || (s.property && s.property.property_id) || '' });
    await setLocal(v.visit_id, 'InProgress');
    await U.loadToday(undefined, { force: true });   // the claimed stop is on our route now; Job needs it in the saved route
    today = null;
    toast('Started: ' + stopTitle(s));
    location.hash = '#/job/' + encodeURIComponent(v.visit_id);
  }
  // Hub merge: "Up next" at the top of Route = the crew member's own office tasks due and today's site visits (from getToday).
  function upNext(items) {
    if (!items || !items.length) return null;
    return el('section', { class: 'upnext', id: 'upnext', 'aria-label': 'Up next' }, el('h2', {}, 'Up next'),
      el('ul', { class: 'plain' }, items.map(x => el('li', {}, el('a', { href: x.kind === 'task' ? '#/all/tasks' : (x.href || '#/route'), class: 'row between' },
        el('span', {}, el('strong', {}, x.title), x.sub ? el('span', { class: 'muted small' }, ' · ' + x.sub) : null), x.overdue ? chip('Late') : null)))));
  }
  // All jobs > My tasks: office tasks assigned to this crew member (no money); Done closes one.
  async function myTasks(seg) {
    screen('All jobs', seg, el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listMyTasks', {}]], ([r]) => {
      if (!r.ok) return screen('All jobs', seg, el('p', { class: 'error' }, errMsg(r.error)));
      const ts = U.scrub(r.data.tasks || []);
      return screen('All jobs', seg, el('p', { class: 'muted' }, 'Office tasks for you.'),
        ts.length ? el('ul', { class: 'plain', id: 'my-tasks' }, ts.map(t => {
          const b = btn('Done', async () => {
            b.disabled = true;
            const res = await A.call('updateOfficeTask', { task_id: t.task_id, patch: { status: 'Done' } });
            if (!res.ok) { b.disabled = false; return toast(errMsg(res.error)); }
            toast('Done: ' + t.title); A.forceFresh(); allJobs(['tasks']);
          }, 'btn-sage', { 'aria-label': 'Done: ' + t.title });
          return el('li', { class: 'card' }, el('strong', {}, t.title), el('div', { class: 'muted small' }, [t.due ? 'due ' + t.due : '', t.client_name, t.address].filter(Boolean).join(' · ')),
            t.next_step ? el('div', { class: 'small' }, t.next_step) : null, t.instructions ? el('div', { class: 'muted small' }, t.instructions) : null, b);
        })) : el('p', { class: 'muted' }, 'No tasks for you.'));
    });
  }
  async function allJobs(args) {
    const sub = args[0] === 'routes' ? 'routes' : args[0] === 'tasks' ? 'tasks' : 'available';
    const seg = el('div', { class: 'seg seg3', role: 'group', 'aria-label': 'Show' },
      link('Available', '#/all/available', 'btn btn-toggle' + (sub === 'available' ? ' on' : '')),
      link('Other routes', '#/all/routes', 'btn btn-toggle' + (sub === 'routes' ? ' on' : '')),
      link('My tasks', '#/all/tasks', 'btn btn-toggle' + (sub === 'tasks' ? ' on' : '')));
    if (sub === 'tasks') return myTasks(seg);
    screen('All jobs', seg, el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getToday', { include_others: true }]], ([r]) => {
      if (!r.ok) return screen('All jobs', seg, el('p', { class: 'error' }, errMsg(r.error)), btn('Try again', () => { A.forceFresh(); allJobs(args); }, 'btn-primary'));
      const others = U.scrub(r.data.others || []);
      if (sub === 'available') {
        const avail = others.filter(s => s.claimable !== false && CLAIMABLE.indexOf(s.visit.status) >= 0);
        return screen('All jobs', seg, el('p', { class: 'muted' }, 'Unassigned stops and other crews\' stops today. Start takes one onto your route.'),
          avail.length ? el('ol', { class: 'stops', id: 'avail' }, avail.map((s, i) => {
            const b = btn('Start', () => claimAndStart(s, b), 'btn-sage', { 'aria-label': 'Take and start: ' + stopTitle(s) });
            return otherRow(s, i, b);
          })) : el('p', { class: 'muted' }, 'Nothing waiting today.'));
      }
      const by = {};
      others.filter(s => s.visit.crew).forEach(s => { (by[s.visit.crew] = by[s.visit.crew] || []).push(s); });
      const crews = Object.keys(by).sort();
      return screen('All jobs', seg, el('p', { class: 'muted' }, 'Other crews\' routes today (read only).'),
        crews.length ? crews.map(c => el('section', { class: 'other-route' }, el('h2', {}, c + ' (' + by[c].length + ')'),
          el('ol', { class: 'stops' }, by[c].map((s, i) => otherRow(s, i, null))))) : el('p', { class: 'muted' }, 'No other routes today.'));
    });
  }

  /* ---------- Me (P4P pass): this week's scorecard + equipment quick log ---------- */
  // The one crew screen with money: the server's myScorecard is the caller's own card only (Auth.gs allowlist). Not scrubbed.
  async function meScreen() {
    screen('Me', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['myScorecard', {}], ['listEquipment', {}]], ([s, q]) => drawMe(s, q));
  }
  function drawMe(s, q) {
    const c = s.ok ? s.data : null, row = (k, v, id) => el('div', { class: 'kv', id: id || false }, el('span', { class: 'muted' }, k), el('strong', {}, v));
    const card = c ? el('div', { class: 'card score', id: 'scorecard' },
      el('p', { class: 'muted small' }, 'This week · ' + c.period_from.slice(5) + ' to ' + c.period_to.slice(5) + (c.preview ? ' · practice numbers (before cut-over)' : '')),
      el('div', { class: 'score-big' }, el('span', { class: 'muted small' }, 'Projected pay'), el('strong', { id: 'score-pay' }, U.money(c.projected_pay_cents)),
        el('span', { class: 'muted small' }, c.method === 'Floor' ? 'hourly floor this week' : c.method === 'Hourly' ? 'hourly' : 'pay for performance')),
      row('Hours today', U.fmtH(c.hours_today * 60), 'score-today'), row('Hours this week', U.fmtH(c.hours_week * 60)), row('Visits done', String(c.visits_done_week)),
      c.budget_text_week ? row('Budget', c.budget_text_week.replace(/^This week: /, ''), 'score-budget') : null,   // pass 13: minutes only
      c.callbacks_30d !== undefined && U.slipText ? row('Callbacks', U.slipText(c), 'score-callbacks') : null,   // pass 14 E: yellow slips (counts)
      c.pay_type !== 'Hourly' ? row('Labor revenue', U.money(c.labor_revenue_cents), 'score-rev') : null,
      c.rate_pct !== '' && c.rate_pct !== undefined ? row('Your rate', c.rate_pct + '%') : null,
      c.hourly_equivalent_cents !== null && c.hourly_equivalent_cents !== undefined ? row('Hourly equivalent', U.money(c.hourly_equivalent_cents) + '/h', 'score-hourly') : null)
      : el('p', { class: 'error' }, 'Could not load your numbers: ' + errMsg(s.error));
    const units = q.ok ? q.data.equipment : [], msg = el('div', { 'aria-live': 'polite' });
    let kind = 'Hours';
    const unit = el('select', { id: 'eq-unit' }, units.map(u => el('option', { value: u.equipment_id }, u.name + (u.hours_total !== '' && u.hours_total !== undefined ? ' · ' + u.hours_total + ' h' : '') +
      (u.miles_total !== '' && u.miles_total !== undefined ? ' · ' + u.miles_total + ' mi' : ''))));
    const val = el('input', { id: 'eq-value', type: 'text', inputmode: 'decimal', placeholder: 'Meter reading' });
    const kb = k => btn(k === 'Hours' ? 'Hours' : 'Miles', () => { kind = k; seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.textContent === k))); }, 'btn-toggle', { 'aria-pressed': String(k === kind) });
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Reading' }, kb('Hours'), kb('Miles'));
    const save = btn('Save reading', async () => {
      const v = Number(String(val.value).replace(/,/g, ''));
      if (!val.value.trim() || !isFinite(v) || v < 0) { msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, 'Type the number on the meter.')); return val.focus(); }
      save.disabled = true;
      const r = await A.call('logEquipment', { equipment_id: unit.value, kind, value: v });
      save.disabled = false;
      if (!r.ok) return msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, errMsg(r.error)));
      val.value = ''; msg.replaceChildren(); toast('Saved: ' + r.data.equipment.name + ' ' + v + (kind === 'Hours' ? ' h' : ' mi'));
    }, 'btn-primary', { id: 'eq-save' });
    const g = U.geoCfg ? U.geoCfg() : { auto_arrive: false, fence_m: 120 };
    const where = el('div', { class: 'card', id: 'me-location' }, el('h2', {}, 'Location'),
      el('p', { class: 'small' }, 'The app reads your phone\'s location only while you are clocked in. It is saved only with the taps you make (Start, Done, Skip, Photo, Note), so the office can see you were at the stop and photos land with the right property. It is never tracked or saved in between, and never after you clock out.'),
      U.autoArriveLine ? U.autoArriveLine() : null,   // pass 17
      el('p', { class: 'small', id: 'me-auto' }, g.auto_arrive ? 'Auto-arrive is ON (the office set it): when you have been within ' + g.fence_m + ' m of your next stop for a minute, the app asks "Start …?", and when you leave a started stop it asks "Done …?". The phone buzzes and beeps when it asks. It only asks; nothing is saved until you tap.'
        : 'Auto-arrive is off. The office can turn it on for you in Team; it would only suggest Start and Done, never tap them for you.'),
      g.auto_arrive ? notifyBlock() : null);
    screen('Me', card, where, el('h2', {}, 'Equipment'), units.length ? el('div', { class: 'card', id: 'eq-quick' },
      el('label', { for: 'eq-unit' }, 'Unit'), unit, seg, el('label', { for: 'eq-value' }, 'Reading'), val, msg, save,
      el('p', { class: 'muted small' }, 'Service jobs ("Service: …") show up on your Route when a unit is due.'))
      : el('p', { class: 'muted' }, q.ok ? 'No equipment set up yet.' : 'Could not load equipment: ' + errMsg(q.error)));
  }

  /* Pass 17: alerts while the app is in the background. Asked once, on a tap, in plain words; never on its own and never again after an
   * answer. Android may pause a PWA that is not on screen, so the note says a suggestion can come late. */
  function notifyBlock() {
    const box = el('div', { id: 'me-notify-box' });
    const has = 'Notification' in window, perm = has ? Notification.permission : 'unsupported', asked = U.store.get('notifyAsked') === '1';
    const android = el('p', { class: 'muted small', id: 'me-android' }, 'Android can pause the app when it is not on screen, so a suggestion may only come when you open it again. Leaving the app open on Route works best.');
    let body;
    if (perm === 'unsupported') body = el('p', { class: 'small', id: 'me-notify-state' }, 'This phone\'s browser cannot show alerts from the app. Suggestions show when the app is open.');
    else if (perm === 'granted') body = el('p', { class: 'small', id: 'me-notify-state' }, 'Alerts are on: when the app is in the background, a suggestion shows as a notification. Tap it to open the stop.');
    else if (perm === 'denied') body = el('p', { class: 'small', id: 'me-notify-state' }, 'Alerts are off for this app (phone settings). Suggestions still show, buzz and beep while the app is open.');
    else if (asked) body = el('p', { class: 'small', id: 'me-notify-state' }, 'Alerts were not turned on. You can turn them on later in the phone\'s settings for this app.');
    else body = [el('p', { class: 'small', id: 'me-notify-state' }, 'Want a notification when the app is in your pocket? The phone will ask you once. The app only uses it for these Start / Done suggestions.'),
      btn('Allow alerts', async e => {
        e.currentTarget.disabled = true; U.store.set('notifyAsked', '1');
        try { await Notification.requestPermission(); } catch (x) { /* an old browser: the callback form, or nothing */ }
        box.replaceWith(notifyBlock());
      }, 'btn-ghost', { id: 'me-notify' })];
    box.append(el('h2', {}, 'Alerts'), ...[].concat(body), android);
    return box;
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
        r.blob ? (r.event.type === 'video' ? ' · video ' + (r.blob.size / 1048576).toFixed(1) + ' MB' : ' · photo ' + Math.round(r.blob.size / 1024) + ' KB') : '',
        r.error ? el('div', { class: 'error' }, r.error) : null,
        r.state === 'rejected' ? btn('Delete', () => { if (confirm('Delete this event? It will never reach the office.')) Q.drop(r.seq).then(syncScreen); }, 'btn-ghost btn-sm') : null)))
        : el('p', { class: 'muted' }, 'Nothing waiting.'),
      U.uploadBar ? U.uploadBar(null) : null,   // pass 17: how far each video got
      link('‹ Back', U.homeRoute(), 'btn btn-ghost'));
  }

  const job = args => crewJob(args[0] || '');
  const route = () => crewRoute();   // the router passes hash args; a route load is never forced
  U.downscale = downscale;   // pass 16: the office visit page's "Add photo…" shrinks a file the same way
  Object.assign(U.crewScreens, { route, today: route, job, stop: job, photo: job, sync: syncScreen, all: allJobs, me: meScreen });
  U.officeScreens.sync = syncScreen;
})();

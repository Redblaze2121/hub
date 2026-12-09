/* geo.js — pass 11 geolocation on the crew phone. Two things, both only while the person is clocked in (app.js 'wwh:clock'):
 *  1. Distance to each stop on Route (and on Job) when the phone's position is known. With location permission already granted the
 *     position is read once when Route draws (never a prompt for this alone).
 *  2. Auto-arrive (Employees.auto_arrive, set by the office in Team; whoAmI.geo): the phone watches its position (low power). Inside
 *     GEOFENCE_M of the NEXT Planned stop for 60 s -> a sheet proposes "Start <stop>?"; after a Started stop, leaving its fence ->
 *     "Done at <stop>?". Nothing starts or finishes without the tap (owner's human-in-the-loop rule). Each proposal comes once per
 *     stop per day on this phone; "Not now" keeps it quiet.
 * Positions are kept in memory only; the server sees a position only on the taps the person makes (Start, Done, Photo ...).
 * Same haversine as Geo.gs distanceM_. Test hook: window.WWHGeo.feed({lat, lng, accuracy}) pushes a position (pwa-smoke).
 * Pass 17: a proposal also buzzes (navigator.vibrate [200,100,200]) and, with the app on screen, gives a short beep (WebAudio); with the app
 * in the background it shows a system notification through the service worker, only when the person allowed notifications (asked once,
 * from the Me screen, never on its own). U.autoArriveLine() is the status line on Route and Me ("Auto-arrive ON · watching while clocked
 * in" / "OFF (office setting)"). WWHGeo.state().alerts lists what each proposal did (pwa-smoke). */
(function () {
  'use strict';
  const U = window.WWHApp, { el, btn } = U;
  const R = 6371008.8;
  let watchId = null, last = null, dwellId = '', dwellSince = 0, timer = null, actx = null;
  const inside = {}, proposed = {}, alerts = [];

  function distanceM(lat1, lng1, lat2, lng2) {
    const rad = x => x * Math.PI / 180, dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
  }
  const hasPos = o => !!o && o.lat !== '' && o.lng !== '' && o.lat !== null && o.lng !== null && isFinite(Number(o.lat)) && isFinite(Number(o.lng)) && !(Number(o.lat) === 0 && Number(o.lng) === 0);
  function fmtDist(m) {
    if (m === null || m === undefined || !isFinite(m)) return '';
    if (m < 1000) return (m < 100 ? Math.round(m / 5) * 5 : Math.round(m / 10) * 10) + ' m';
    const mi = m / 1609.344;
    return (mi < 10 ? mi.toFixed(1) : Math.round(mi)) + ' mi';
  }
  /** Metres from the phone to a property (or null when either position is unknown). */
  function distTo(p) { return last && hasPos(p) ? distanceM(last.lat, last.lng, Number(p.lat), Number(p.lng)) : null; }

  const cfg = () => Object.assign({ fence_m: 120, auto_arrive: false, dwell_sec: 60 }, (U.me() && U.me().geo) || {});
  const active = () => U.isCrew() && U.clockedIn();

  function emit() { window.dispatchEvent(new CustomEvent('wwh:pos', { detail: last ? Object.assign({}, last) : null })); }

  function stop() {
    if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
    watchId = null; clearInterval(timer); timer = null;
    if (last) { last = null; emit(); }
    dwellId = '';
  }

  /** Start / stop watching to match the clock and the auto-arrive setting. */
  function sync() {
    if (!active()) return stop();
    if (cfg().auto_arrive && navigator.geolocation) {
      if (watchId === null) {
        watchId = navigator.geolocation.watchPosition(p => feed({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }), () => {},
          { enableHighAccuracy: false, maximumAge: 30000, timeout: 60000 });
        timer = setInterval(check, 10000);   // a phone standing still may not report again: the 60 s dwell is re-checked on a timer
      }
    } else if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; clearInterval(timer); timer = null; }
  }

  /** One position read for the Route distances, only when permission is already granted (U.position never prompts here). */
  async function sample() {
    if (!active() || watchId !== null) return;
    const p = await U.position(false);
    if (p && active()) feed({ lat: p.lat, lng: p.lng, accuracy: p.accuracy_m });
  }

  function feed(p) {
    if (!active() || !p || !isFinite(p.lat) || !isFinite(p.lng)) return;
    last = { lat: p.lat, lng: p.lng, accuracy: Math.round(p.accuracy || 0), at: Date.now() };
    emit();
    check();
  }

  /* ---------- auto-arrive ---------- */
  function check() {
    const c = cfg();
    if (!active() || !c.auto_arrive || !last || !U.crewStops) return;
    if (last.accuracy > 3 * c.fence_m) return;   // a fix this rough cannot say in or out
    const stops = U.crewStops() || [], now = Date.now();
    // Leaving a started stop -> propose Done (once). "Inside" must have been seen first, so starting from the truck does not trigger it.
    stops.filter(x => x.status === 'InProgress' && x.stop.property).forEach(x => {
      const id = x.stop.visit.visit_id, d = distTo(x.stop.property);
      if (d === null) return;
      if (d <= c.fence_m) inside[id] = true;
      else if (inside[id] && d > c.fence_m * 1.2 && !proposed['done:' + id]) propose('done', x.stop, d);
    });
    const next = stops.find(x => x.status === 'Planned' && !x.task);
    const d = next ? distTo(next.stop.property) : null;
    if (!next || d === null || d > c.fence_m) { dwellId = ''; return; }
    const id = next.stop.visit.visit_id;
    if (dwellId !== id) { dwellId = id; dwellSince = now; return; }
    if (now - dwellSince >= c.dwell_sec * 1000 && !proposed['start:' + id]) { inside[id] = true; propose('start', next.stop, d); }
  }

  /* ---------- pass 17: buzz, beep, or a notification when the app is in the background ---------- */
  // Browsers start WebAudio only after a tap, so the first tap anywhere in the app makes (or wakes) the audio context.
  const unlock = () => { try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; actx = actx || new AC(); if (actx.state === 'suspended') actx.resume(); } catch (e) { /* no audio */ } };
  document.addEventListener('pointerdown', unlock, { once: true, capture: true });
  function beep() {
    try {
      unlock();
      if (!actx) return false;
      const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
      o.type = 'sine'; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + 0.4);
      return true;
    } catch (e) { return false; }
  }
  function alertPerson(kind, id, title, body) {
    const a = { kind, visit_id: id, at: Date.now(), vibrate: false, beep: false, notified: false, visible: document.visibilityState === 'visible' };
    try { a.vibrate = !!(navigator.vibrate && navigator.vibrate([200, 100, 200])); } catch (e) { /* not on this device */ }
    if (a.visible) a.beep = beep();
    else if ('Notification' in window && Notification.permission === 'granted' && navigator.serviceWorker) {
      a.notified = true;
      navigator.serviceWorker.ready.then(reg => reg.showNotification(title, { body, tag: 'wwh-geo-' + kind + '-' + id, icon: 'assets/icon_192.png', badge: 'assets/icon_192.png',
        data: { hash: '#/job/' + encodeURIComponent(id) } })).catch(() => {});
    }
    alerts.push(a); if (alerts.length > 20) alerts.shift();
    return a;
  }
  // A tap on that notification: the service worker brings the app forward and asks for the stop's Job screen.
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', e => { const d = e.data || {}; if (d.type === 'wwh-open' && /^#\/[a-z]+(\/[^\s]*)?$/.test(d.hash || '')) location.hash = d.hash; });

  /** Pass 17: the auto-arrive status line (crew Route and Me). Redrawn in place when the clock changes. */
  function statusText() {
    const c = cfg();
    if (!c.auto_arrive) return 'Auto-arrive OFF (office setting)';
    return U.clockedIn() ? 'Auto-arrive ON · watching while clocked in' : 'Auto-arrive ON · starts watching when you clock in';
  }
  function autoArriveLine() { return el('p', { class: 'aa-status small' + (cfg().auto_arrive ? ' aa-on' : ''), id: 'aa-status', role: 'status' }, statusText()); }
  window.addEventListener('wwh:clock', () => { const n = document.getElementById('aa-status'); if (n) n.textContent = statusText(); });

  function propose(kind, s, d) {
    const id = s.visit.visit_id, title = U.stopTitle(s), name = s.client_name || title, near = d < 15 ? 'right at it' : 'about ' + fmtDist(d) + ' away';
    proposed[kind + ':' + id] = Date.now();
    if (document.getElementById('geo-ask')) return;   // one question at a time
    alertPerson(kind, id, kind === 'start' ? 'Start ' + name + '?' : 'Done at ' + name + '?',
      kind === 'start' ? 'You have been at this stop for a minute. Open the app to start it.' : 'You left this stop. Open the app if it is finished.');
    const yes = btn(kind === 'start' ? 'Start' : 'Done', () => { U.closeSheet(); U.crewAct(id, kind === 'start' ? 'visit_start' : 'visit_done'); }, kind === 'start' ? 'btn-sage' : 'btn-primary', { id: 'geo-yes' });
    U.openSheet('geo', 'geo-sheet', el('div', { id: 'geo-ask', role: 'group', 'aria-label': 'Location suggestion' },
      el('p', { class: 'menu-name' }, kind === 'start' ? 'Start ' + name + '?' : 'Done at ' + name + '?'),
      el('p', { class: 'muted small' }, (name !== title ? title + '. ' : '') + (kind === 'start' ? 'You have been at this stop for a minute (' + near + ').' : 'You left this stop (' + fmtDist(d) + ' away). Finished?')),
      el('div', { class: 'grid2' }, yes, btn('Not now', () => U.closeSheet(), 'btn-ghost', { id: 'geo-no' })),
      el('p', { class: 'muted small' }, 'Auto-arrive only suggests. Nothing is saved until you tap.')));
  }

  /* ---------- pass 24: map positions (BUILD_BRIEF_PASS24 Part 2) ----------
   * Why: the arrival prompt needs the property's map position, and most properties had none. setPropertyPosition {property_id, lat, lng,
   * accuracy_m?, source:'device'|'manual'} -> {property} (Owner / Office; Crew only for their own stops today; the server refuses a fix worse
   * than 75 m). Three ways in, each one tap: the property page card ("Set to where I'm standing" / "Pick on map"), and the crew Route row
   * "No map position: arrival prompt off — tap to set". A crew phone reads its position only while clocked in (pass 11 rule). */
  const MAX_ACC_M = 75;
  const GEO_SRC = { google: 'Google address lookup', nominatim: 'Free address lookup', device: 'Set on site (phone location)', manual: 'Picked on the map' };
  const fmtDay = iso => { const d = new Date(iso); return iso && !isNaN(d) ? d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : ''; };
  /** One fresh, high-accuracy read on a tap -> {lat, lng, acc} | {error}. Never a cached fix. */
  function readHere() {
    if (!navigator.geolocation) return Promise.resolve({ error: 'This phone has no location service.' });
    if (U.isCrew() && !U.clockedIn()) return Promise.resolve({ error: 'Clock in first: the app reads your location only while you are clocked in.' });
    return new Promise(ok => navigator.geolocation.getCurrentPosition(
      p => ok({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy) }),
      e => ok({ error: e && e.code === 1 ? 'Location is blocked for this app. Allow location in the phone’s settings, then tap again.' : 'Could not get a location fix. Step outside and tap again.' }),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }));
  }
  /* Pass 24b (T2): a spot far from where the address says the property is -> error too_far {distance_m, limit_m, reference: 'address'|'zip',
   * confirm_allowed}. The words say how far; Owner / Office (confirm_allowed) get "Save anyway" = the same arguments + confirm_far: true; Crew
   * only the message (the office confirms). */
  const kmText = m => (Number(m) < 1000 ? Math.round(Number(m)) + ' m' : (Number(m) / 1000).toFixed(1) + ' km');
  const farText = e => 'That spot is about ' + kmText(e.distance_m) + ' from the ' + (e.reference === 'zip' ? 'middle of its zip area' : 'address position') + '. ' +
    (e.confirm_allowed && !U.isCrew() ? 'Check it; Save anyway keeps it.' : 'Ask the office to confirm the position.');
  const canConfirm = e => !!e && e.code === 'too_far' && e.confirm_allowed === true && !U.isCrew();
  /** Set the property's position to where the phone is. say(text, kind) shows progress / outcome. Resolves {property} or null. offerFar(retry):
   * called on a too_far the person may confirm; retry() sends the same position with confirm_far: true and resolves {property} or null. */
  async function setHere(propertyId, say, offerFar) {
    say('Finding where you are…', 'muted');
    const h = await readHere();
    if (h.error) { say(h.error, 'error'); return null; }
    if (!(h.acc <= MAX_ACC_M)) { say('Your location is only accurate to ±' + h.acc + ' m, so it was not saved (it needs ±' + MAX_ACC_M + ' m or better). Step outside, away from the house, and tap again.', 'error'); return null; }
    say('Saving (±' + h.acc + ' m)…', 'muted');
    const args = { property_id: propertyId, lat: h.lat, lng: h.lng, accuracy_m: h.acc, source: 'device' };
    const r = await U.A.call('setPropertyPosition', args);
    if (!r.ok && r.error && r.error.code === 'too_far') {
      say(farText(r.error), 'error');
      if (canConfirm(r.error) && offerFar) offerFar(async () => {
        say('Saving anyway (±' + h.acc + ' m)…', 'muted');
        const r2 = await U.A.call('setPropertyPosition', Object.assign({}, args, { confirm_far: true }));
        if (!r2.ok) { say(U.errMsg(r2.error), 'error'); return null; }
        say('Map position set to where you are standing (±' + h.acc + ' m), confirmed far from the address.', 'ok');
        return r2.data.property || null;
      });
      return null;
    }
    if (!r.ok) { say(U.errMsg(r.error), 'error'); return null; }
    say('Map position set to where you are standing (±' + h.acc + ' m).', 'ok');
    return r.data.property || null;
  }
  /** Full-screen satellite map with a crosshair: tap the map (or drag it) to put the spot under the cross, then "Use this spot". */
  async function pickOnMap(p, done) {
    let maps;
    try { maps = await U.propIntel.loadMaps(); } catch (e) { U.toast(e.message); return; }
    const has = hasPos(p), center = has ? { lat: Number(p.lat), lng: Number(p.lng) } : { lat: 33.2148, lng: -97.1331 };
    const mapDiv = el('div', { class: 'measure-map', id: 'pos-map', role: 'application', 'aria-label': 'Satellite map. Tap the house to put it under the cross.' });
    const msg = el('p', { class: 'small', id: 'pos-map-msg', role: 'status', 'aria-live': 'polite' }, 'Tap the house (or drag the map) so the cross is on it.');
    const onHash = () => close(), close = () => { window.removeEventListener('hashchange', onHash); ov.remove(); document.body.classList.remove('measuring'); };
    const save = async (args, b) => {
      b.disabled = true; msg.textContent = 'Saving…'; msg.className = 'small';
      const r = await U.A.call('setPropertyPosition', args);
      b.disabled = false;
      if (!r.ok) {
        msg.className = 'small error';
        if (r.error && r.error.code === 'too_far') {   // pass 24b: say how far; Owner / Office may save anyway
          msg.textContent = farText(r.error) + ' ';
          if (canConfirm(r.error)) { const again = btn('Save anyway', () => save(Object.assign({}, args, { confirm_far: true }), again), 'btn-amber btn-sm', { id: 'pos-far-map' }); msg.append(again); }
        } else msg.textContent = U.errMsg(r.error);
        return;
      }
      close(); U.toast('Map position saved'); done(r.data.property || null);
    };
    const use = btn('Use this spot', () => { const c = map.getCenter(); save({ property_id: p.property_id, lat: Math.round(c.lat() * 1e6) / 1e6, lng: Math.round(c.lng() * 1e6) / 1e6, source: 'manual' }, use); },
      'btn-sage', { id: 'pos-use' });
    const ov = el('div', { class: 'measure-full pos-full', id: 'pos-pick', role: 'dialog', 'aria-label': 'Pick the map position' },
      el('div', { class: 'measure-top' }, el('strong', { class: 'measure-title' }, 'Map position · ' + (U.addr(p) || p.property_id)), use, btn('Cancel', close, 'btn-ghost', { id: 'pos-cancel' })),
      el('div', { class: 'pos-wrap' }, mapDiv, el('span', { class: 'pos-cross', 'aria-hidden': 'true' })), msg);
    document.body.append(ov); document.body.classList.add('measuring');
    const map = new maps.Map(mapDiv, { center, zoom: has ? 20 : 13, mapTypeId: 'satellite', tilt: 0, gestureHandling: 'greedy', clickableIcons: false,
      streetViewControl: false, fullscreenControl: false, mapTypeControl: false, rotateControl: false });
    maps.event.addListener(map, 'click', e => { if (e && e.latLng) map.panTo(e.latLng); });
    window.addEventListener('hashchange', onHash);
    use.focus();
  }
  /** Property page card: status, source, date, accuracy; "Set to where I'm standing"; "Pick on map" when the Measure map can load. */
  // opts {suspect: getProperty.geo_suspect (the reason, '' = fine), has: getProperty.has_position}
  function positionCard(p0, opts) {
    const box = el('div', { class: 'card', id: 'pos-card' }), o = opts || {}, onChange = o.onChange;
    let suspect = String(o.suspect || ''), hasFlag = typeof o.has === 'boolean' ? o.has : null;
    const draw = (p, note) => {
      const has = hasFlag === null ? hasPos(p) : hasFlag, sus = has && !!suspect;
      const out = el('p', { class: 'small', id: 'pos-msg', role: 'status', 'aria-live': 'polite' }, note || '');
      const say = (t, k) => { out.textContent = t; out.className = 'small' + (k === 'error' ? ' error' : k === 'ok' ? ' pos-ok' : ' muted'); };
      const got = np => { if (np) { suspect = ''; hasFlag = true; draw(Object.assign({}, p, np), out.textContent); if (onChange) onChange(np); } };
      // pass 24b: too far from the address -> "Save anyway" under the message (Owner / Office), the same position + confirm_far
      const offerFar = retry => { const b = btn('Save anyway', async () => { b.disabled = true; const np = await retry(); b.disabled = false; if (np) got(np); }, 'btn-amber', { id: 'pos-far' });
        out.after(b); };
      const here = btn('Set to where I’m standing', async () => {
        here.disabled = true;
        const old = document.getElementById('pos-far'); if (old) old.remove();
        const np = await setHere(p.property_id, say, offerFar);
        here.disabled = false;
        got(np);
      }, has && !sus ? 'btn-ghost' : 'btn-primary', { id: 'pos-here' });
      const pick = U.CFG.MAPS_KEY && U.propIntel && U.propIntel.loadMaps ? btn('Pick on map', () => pickOnMap(p, np => { if (np) { suspect = ''; hasFlag = true; draw(Object.assign({}, p, np), 'Map position saved (picked on the map).'); if (onChange) onChange(np); } }), 'btn-ghost', { id: 'pos-pick-btn' }) : null;
      const src = GEO_SRC[p.geo_source] || p.geo_source || '';
      fill(box,
        el('div', { class: 'row between' }, el('strong', { id: 'pos-status', 'data-state': !has ? 'missing' : sus ? 'suspect' : 'set' },
          !has ? 'No map position' : sus ? 'Map position may be wrong' : 'On the map'),
          has && p.geo_at ? el('span', { class: 'muted small', id: 'pos-date' }, fmtDay(p.geo_at)) : null),
        has ? el('p', { class: 'muted small', id: 'pos-source' }, [src, p.geo_accuracy_m !== undefined && p.geo_accuracy_m !== '' ? '±' + p.geo_accuracy_m + ' m' : '',
          sus ? 'check it: ' + suspect : ''].filter(Boolean).join(' · '))
          : el('p', { class: 'small', id: 'pos-source' }, 'The arrival prompt is off here until the property is on the map.'),
        el('div', { class: pick ? 'grid2' : '' }, here, pick), out);
    };
    draw(p0 || {});
    return [el('h2', {}, 'Map position'), box];
  }
  function fill(node, ...kids) { node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== '')); }

  window.addEventListener('wwh:clock', () => { sync(); if (active()) sample(); });
  U.onEnter(() => { for (const k of Object.keys(proposed)) delete proposed[k]; for (const k of Object.keys(inside)) delete inside[k]; });
  Object.assign(U, { positionCard, setPositionHere: setHere, readHere, distanceM, fmtDist, geoDistTo: distTo, geoPos: () => (last ? Object.assign({}, last) : null), geoSample: sample, geoCfg: cfg, autoArriveLine });
  window.WWHGeo = { feed, check, sync, alertPerson, state: () => ({ watching: watchId !== null, last, dwellId, proposed: Object.assign({}, proposed), alerts: alerts.slice() }) };
})();

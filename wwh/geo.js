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

  window.addEventListener('wwh:clock', () => { sync(); if (active()) sample(); });
  U.onEnter(() => { for (const k of Object.keys(proposed)) delete proposed[k]; for (const k of Object.keys(inside)) delete inside[k]; });
  Object.assign(U, { distanceM, fmtDist, geoDistTo: distTo, geoPos: () => (last ? Object.assign({}, last) : null), geoSample: sample, geoCfg: cfg, autoArriveLine });
  window.WWHGeo = { feed, check, sync, alertPerson, state: () => ({ watching: watchId !== null, last, dwellId, proposed: Object.assign({}, proposed), alerts: alerts.slice() }) };
})();

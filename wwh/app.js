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
    Uncollectible: ['Uncollectible', 'skipped'], Down: ['Down', 'skipped'], Retired: ['Retired', 'planned'], OK: ['OK', 'done'], Reminded: ['Reminded', 'started'], CallNeeded: ['Call needed', 'skipped'], OnHold: ['On hold', 'skipped'],
    Blocked: ['Blocked (test mode)', 'skipped'],   // pass 19: the outbound guard held a client message back
    Deleted: ['Deleted', 'skipped'], Refunded: ['Refunded', 'planned'], PartRefunded: ['Part refunded', 'started'] };   // pass 28 (Part 3)
  // Home for Owner/Office (the logo button): the Dashboard (dashboard pass, 2026-11-30).
  const HOME_ROUTE = '#/dashboard', CREW_HOME = '#/route';
  // pass 28 (C): the skip reasons come from the server (bootstrap.skip_reasons [{code, label}], kept on this device); this list is the fallback
  const SKIP_DEFAULT = [['NoGrowth', 'No growth / drought'], ['Rain', 'Rain'], ['ClientRequest', 'Client asked to skip'], ['NoAccess', 'Gate locked / no access'],
    ['ClientPaused', 'Client paused'], ['OutOfTime', 'Crew ran out of time'], ['Other', 'Other']];
  const SKIP_REASONS = SKIP_DEFAULT;
  const CREWS = ['Maintenance', 'Horticulture', 'Landscape', 'Treatment', 'Irrigation'];
  const view = document.getElementById('view'), nav = document.getElementById('nav'), banner = document.getElementById('banner');
  const topL = document.getElementById('topl'), topC = document.getElementById('topc'), topR = document.getElementById('topr'), sheet = document.getElementById('sheet');
  const U = window.WWHApp = window.WWHApp || {};
  let me = null, sync = Q.status(), clock = null, serverMins = null, lastFresh = 0, syncing = false, navSeq = 0;
  // One quiet line above the screen: "showing a saved copy, could not refresh: …" (perf pass, stale-while-revalidate).
  const notice = document.createElement('p');
  notice.id = 'notice'; notice.className = 'notice'; notice.setAttribute('role', 'status'); notice.hidden = true;
  view.parentNode.insertBefore(notice, view);
  /* Pass 19 (owner addition): the server's outbound guard. While OUTBOUND_MODE is 'test', client emails / texts go only to the test list;
   * Owner / Office see a compact banner on every screen: "TEST MODE — client emails/texts are blocked except: …". Dismissed, it stays
   * away for this page session (in memory) and comes back on reload. The mode comes from bootstrap (and getSettings), kept on this device for the next open. */
  const testBar = document.createElement('div');
  testBar.id = 'testmode'; testBar.className = 'testmode'; testBar.setAttribute('role', 'status'); testBar.hidden = true;
  view.parentNode.insertBefore(testBar, notice);
  let outbound = null, testDismissed = false;
  try { outbound = JSON.parse(localStorage.getItem('wwh.outbound') || 'null'); } catch (e) { outbound = null; }
  function setOutbound(src) {
    if (!src || typeof src !== 'object' || src.outbound_mode === undefined) return;
    outbound = { mode: String(src.outbound_mode || ''), recipients: Array.isArray(src.outbound_test_recipients) ? src.outbound_test_recipients.map(String) : [] };
    try { localStorage.setItem('wwh.outbound', JSON.stringify(outbound)); } catch (e) { /* private mode */ }
    drawTestBar();
  }
  function drawTestBar() {
    const show = !!me && me.role !== 'Crew' && !!outbound && outbound.mode === 'test' && !testDismissed;
    testBar.hidden = !show;
    if (!show) { testBar.replaceChildren(); return; }
    const list = outbound.recipients.length ? outbound.recipients.join(', ') : 'nobody';
    testBar.replaceChildren(el('span', { class: 'testmode-t', id: 'testmode-text' }, 'TEST MODE — client emails/texts are blocked except: ' + list),
      btn('✕', () => { testDismissed = true; drawTestBar(); }, 'btn-ghost btn-sm testmode-x',
        { id: 'testmode-dismiss', 'aria-label': 'Hide the test mode notice until the app is reopened' }));
  }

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
  const SKIP_LABEL = { Rain: 'Rain', Holiday: 'Holiday', ClientRequest: 'Client asked', NoAccess: 'No access', Other: 'Other', NoGrowth: 'No growth / drought', ClientPaused: 'Client paused', OutOfTime: 'Ran out of time' };
  function timeRange(a, b) {
    const x = fmtTime(a), y = fmtTime(b), sx = / ?[AP]M$/i.exec(x), sy = / ?[AP]M$/i.exec(y);
    if (!x) return y;
    if (!y) return x;
    return (sx && sy && sx[0].toUpperCase() === sy[0].toUpperCase() ? x.slice(0, -sx[0].length) : x) + '–' + y;
  }
  function pill(v, o) {
    o = o || {};
    // pass 16: a paused visit (clockOut) stays InProgress on the server with paused_at set; it shows as Paused
    const st0 = o.status || (v && v.status) || 'Planned', st = st0 === 'InProgress' && !o.status && v && (v.paused_at || v.paused) ? 'Paused' : st0, started = o.startedAt || (v && v.started_at) || '', done = (v && v.done_at) || o.doneAt || '';
    let cls = 'planned', label = st, detail = '';
    if (st === 'InProgress') { cls = 'live'; label = 'In progress'; detail = started ? ' — clocked in ' + fmtTime(started) : ''; }
    else if (st === 'Done') { cls = 'done'; label = '✓ Done'; detail = started || done ? ' ' + timeRange(started, done) : ''; }
    else if (st === 'Skipped') { cls = 'skip'; label = 'Skipped'; detail = v && v.skip_reason ? ' — ' + (SKIP_LABEL[v.skip_reason] || (skipReasons().find(x => x[0] === v.skip_reason) || [0, v.skip_reason])[1]) : ''; }
    else if (st === 'Moved') { cls = 'moved'; label = 'Moved'; }
    else if (st === 'Paused') { cls = 'paused'; label = 'Paused'; detail = ' (clocked out, not done)'; }   // pass 16: clockOut
    else if (st === 'Hold') { cls = 'hold'; label = 'Hold'; detail = ' (payment)'; }
    else if (st === 'Cancelled') { cls = 'planned'; label = 'Cancelled'; }
    return el('span', { class: 'pill pill-' + cls, 'data-status': st }, el('span', { class: 'pill-l' }, label), detail ? el('span', { class: 'pill-d' }, detail) : null);
  }
  const isCrew = () => !!me && me.role === 'Crew';
  /* Pass 28 (C): the one-tap skip reason picker (crew Route / Job, office visit page). An optional note first, then one tap on a reason sends it
   * (onPick(code, note)). The reason this person used last today is highlighted and first (kept on this device per person and day). */
  function skipReasons() {
    try { const l = JSON.parse(store.get('skipReasons') || 'null'); if (Array.isArray(l) && l.length) return l.filter(x => x && x.code).map(x => [String(x.code), String(x.label || x.code)]); } catch (e) { /* fall back */ }
    return SKIP_DEFAULT;
  }
  const lastSkipKey = () => 'lastSkip.' + ((me && me.email) || '');
  function lastSkip() { try { const o = JSON.parse(store.get(lastSkipKey()) || 'null'); return o && o.date === (me && me.today) ? o.code : ''; } catch (e) { return ''; } }
  function skipPicker(idp, onPick) {
    const note = el('input', { id: idp + '-note', type: 'text', maxlength: '200', placeholder: 'Note (optional)', 'aria-label': 'Note (optional)' }), last = lastSkip();
    const list = skipReasons().slice().sort((a, b) => (b[0] === last) - (a[0] === last));
    const pick = code => { store.set(lastSkipKey(), JSON.stringify({ date: me.today, code })); onPick(code, note.value.trim()); };
    return [note, el('div', { class: 'grid2 skip-grid', id: idp === 'qs' ? 'skip-sheet' : idp + '-reasons' }, list.map(([k, label]) => btn(label, () => pick(k), k === last ? 'btn-primary skip-last' : 'btn-amber',
      { 'data-reason': k, 'aria-current': k === last ? 'true' : false, title: k === last ? 'Your last reason today' : false })))];
  }
  /* Pass 28 (Part 1): per-person switches. whoAmI / bootstrap caps = every key that applies to the person (preset, then their override).
   * can(k): the app shows a control only when its cap is not false. A key the server did not send keeps today's behaviour (on), except the
   * two crew keys that are off today (see_client_phone, reorder_route) and the pass-27 Tech+ keys: those need an explicit true. The server
   * enforces every one of them; hiding is only so nobody taps a button that will be refused. */
  const CAP_OPT_IN = { see_client_phone: 1, reorder_route: 1, create_jobs: 1, set_route_places: 1, push_day: 1, rain_day: 1, post_client_notes: 1 };   // pass 29: + push_day, rain_day, post_client_notes (preset off)
  const can = k => { if (!me) return false; if (me.role === 'Owner') return true; const c = me.caps || {}; return CAP_OPT_IN[k] ? c[k] === true : c[k] !== false; };
  // Pass 28 (Part 4): the TEST chip on a test client's rows (client, visit, invoice, batch rows). x = anything carrying is_test.
  const testChip = (x, id) => (x && x.is_test === true ? el('span', Object.assign({ class: 'chip chip-test', title: 'Test account: left out of revenue and other business numbers' }, id ? { id } : {}), 'TEST') : null);
  /* Pass 16: Crew view (Owner / Office, avatar menu): the crew tabs (Route, Job, All jobs, Me) for the signed-in person, remembered on
   * this device until "Back to office". Only the screens and the tabs change: the role (and what the server shows or hides) stays the same,
   * and money is still shown to the Owner. crewUi() = the person sees the crew app (a crew member, or Owner / Office in Crew view). */
  let crewView = false;
  const crewUi = () => isCrew() || (!!me && crewView);
  /* Pass 28 (owner, PC first): one small tooltip helper for unclear or icon-only controls. tip(node, text): the native title, a styled tooltip
   * on desktop hover / keyboard focus (CSS, data-tip), and on a touch screen a long press (0.5 s) shows the same words as a toast. Returns node. */
  function tip(node, text) {
    if (!node || !text) return node;
    node.setAttribute('title', text); node.setAttribute('data-tip', text); node.classList.add('has-tip');
    let t = null, shown = false;
    node.addEventListener('touchstart', () => { shown = false; clearTimeout(t); t = setTimeout(() => { shown = true; toast(text); }, 500); }, { passive: true });
    ['touchend', 'touchmove', 'touchcancel'].forEach(e => node.addEventListener(e, ev => { clearTimeout(t); if (shown && e === 'touchend' && ev.cancelable) ev.preventDefault(); }, { passive: false }));
    return node;
  }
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
  // pass 27: ends {start, end} ('lat,lng' or '') = a Tech+'s own start / end place, put before the first stop and after the last (stop numbers unchanged)
  function routeLegs(stops, ends) {
    const sp = stops.map(s => place(s.property)).filter(Boolean), st = (ends && ends.start) || '', en = (ends && ends.end) || '', legs = [];
    if (!sp.length) return legs;
    const pts = (st ? [st] : []).concat(sp, en ? [en] : []), off = st ? 1 : 0, n = sp.length;
    if (pts.length === 1) return [{ from: 1, to: 1, url: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(pts[0]) }];
    for (let i = 0; i < pts.length - 1; i += MAPS_LEG - 1) {
      const leg = pts.slice(i, i + MAPS_LEG), mid = leg.slice(1, -1);
      legs.push({ from: Math.max(1, i + 1 - off), to: Math.min(n, i + leg.length - off), url: 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(leg[0]) +
        '&destination=' + encodeURIComponent(leg[leg.length - 1]) + (mid.length ? '&waypoints=' + mid.map(encodeURIComponent).join('|') : '') + '&travelmode=driving' });
    }
    return legs;
  }
  /* Pass 16 (P0, owner run-through 2026-12-03): ONE visit row for Day / Week / Routing (Owner/Office) and the crew Route. The title gets
   * the whole width; the status pill and the buttons are a second line under 600 px (before, the pill + Maps + Assign sat on the title's
   * line and squeezed it to ~90 px: one letter cluster per line). o = {id, href, onclick, num, lead, title (nodes), sub (text), extra (nodes),
   * pill, acts (nodes), after (nodes under the row: menus, quick buttons), cls, attrs (li attributes / drag handlers)}. */
  function vrow(o0) {
    const flat = x => (Array.isArray(x) ? x.flat(Infinity) : x), o = Object.assign({}, o0, { title: flat(o0.title), extra: flat(o0.extra), acts: flat(o0.acts), after: flat(o0.after) });
    return el('li', Object.assign({ class: 'stop-wrap vrow' + (o.cls ? ' ' + o.cls : ''), 'data-id': o.id }, o.attrs || {}),
      el('div', { class: 'vrow-in' },
        el('a', { class: 'stop vrow-link', href: o.href, onclick: o.onclick || false }, o.lead || null, o.num !== undefined && o.num !== null ? el('span', { class: 'stop-num' }, String(o.num)) : null,
          el('span', { class: 'stop-main vrow-text' }, el('strong', { class: 'vrow-t' }, o.title), o.sub ? el('span', { class: 'stop-sub vrow-s' }, o.sub) : null, o.extra || null)),
        el('div', { class: 'vrow-acts' }, o.pill || null, o.acts || null)),
      o.after || null);
  }
  /* Pass 16: "Route from here" (phones): Google Maps directions from where the phone is (one position read, on the tap) through the next
   * ROUTE_BATCH stops still to do (not Done / Skipped) in route order, ending at the shop (Settings SHOP_* when the server sends it, else the
   * batch's last stop). Google takes about ten points a link, so a long day goes in batches: once those are Done the button offers the next. */
  const ROUTE_BATCH = 9, NOT_LEFT = ['Done', 'Skipped', 'Cancelled'];
  // pass 27: a Tech+'s own start / end place ('lat,lng'; '' = not set: the shop), from whoAmI route_places {start, end} ({lat, lng, label, from:
  // 'own' | 'shop'}); only an own place changes the links (the shop stays as before: Settings SHOP_*)
  function myPlace(k) {
    if (!me || me.role !== 'Crew') return '';
    const p = me.route_places && me.route_places[k], ok = v => v !== '' && v !== null && v !== undefined && isFinite(Number(v));
    return p && p.from === 'own' && ok(p.lat) && ok(p.lng) ? Number(p.lat) + ',' + Number(p.lng) : '';
  }
  function shopPlace() {
    const b = bootSettings();
    if (b.SHOP_LAT && b.SHOP_LNG) return b.SHOP_LAT + ',' + b.SHOP_LNG;
    return b.SHOP_ADDRESS || '';
  }
  function routeFromHere(stops, statusOf) {
    const left = stops.filter(s => s.visit && s.visit.kind !== 'Task' && NOT_LEFT.indexOf(statusOf ? statusOf(s.visit) : s.visit.status) < 0 && place(s.property));
    if (!left.length) return null;
    const total = stops.filter(s => s.visit && s.visit.kind !== 'Task' && place(s.property)).length, batch = left.slice(0, ROUTE_BATCH), done = total - left.length;
    const shop = myPlace('end') || shopPlace(), pts = batch.map(s => place(s.property)), dest = shop || pts[pts.length - 1], way = shop ? pts : pts.slice(0, -1);
    const label = 'Route from here' + (left.length > ROUTE_BATCH || done ? ' (stops ' + (done + 1) + '–' + (done + batch.length) + ' of ' + total + ')' : '');
    const url = o => 'https://www.google.com/maps/dir/?api=1' + (o ? '&origin=' + encodeURIComponent(o) : '') + '&destination=' + encodeURIComponent(dest) +
      (way.length ? '&waypoints=' + way.map(encodeURIComponent).join('|') : '') + '&travelmode=driving';
    const b = btn(label, async () => {
      b.disabled = true;
      // one read, on the tap; no position (denied, timed out) = no origin, and Google Maps starts from the phone's own location
      const pos = navigator.geolocation ? await new Promise(ok => navigator.geolocation.getCurrentPosition(p => ok(p.coords.latitude.toFixed(6) + ',' + p.coords.longitude.toFixed(6)), () => ok(''),
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 })) : '';
      b.disabled = false;
      const u = url(pos);
      b.dataset.url = u;
      window.open(u, '_blank', 'noopener');
    }, 'btn-primary route-here', { id: 'route-here', 'data-url': url(''), 'data-stops': String(batch.length) });
    return b;
  }
  // Bootstrap's settings part (WORK_DAYS, SHOP_* when the server sends them), kept on this device for the next open.
  let bootSet = null;
  function bootSettings() { if (!bootSet) { try { bootSet = JSON.parse(store.get('bootSettings') || '{}') || {}; } catch (e) { bootSet = {}; } } return bootSet; }
  function setBootSettings(o) { if (o && typeof o === 'object') { bootSet = o; store.set('bootSettings', JSON.stringify(o)); } }
  const workDays = () => String(bootSettings().WORK_DAYS || 'Mon,Tue,Wed,Thu,Fri').split(',').map(x => x.trim()).filter(Boolean);
  function nextWorkDay(ymd) { let d = ymdAdd(ymd, 1); for (let i = 0; i < 14 && workDays().indexOf(dow(d)) < 0; i++) d = ymdAdd(d, 1); return d; }
  /* Pass 16: "Move ▾" on Day / Week / Routing rows and day cards: Tomorrow / Next work day / Pick a date -> moveVisits. host = the row's menu
   * box (a second tap closes it); done(result) runs after the call. Done / Skipped / billed stops come back refused, with the reason. */
  const MOVABLE = ['Planned', 'Moved', 'Hold', 'InProgress', 'Paused'];
  function moveMenu(v, title, host, done) {
    if (host.firstChild) { host.replaceChildren(); return; }
    const t1 = ymdAdd(v.date, 1), nw = nextWorkDay(v.date), pick = el('input', { type: 'date', id: 'mv-date-' + v.visit_id, value: nw, 'aria-label': 'Move ' + title + ' to date' });
    const go = async to => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(to || '')) return pick.focus();
      host.replaceChildren(el('p', { class: 'muted small' }, 'Moving…'));
      const r = await A.call('moveVisits', { visit_ids: [v.visit_id], to_date: to });
      host.replaceChildren();
      if (!r.ok) return toast(errMsg(r.error));
      const no = (r.data.refused || [])[0];
      toast(no ? 'Not moved: ' + (no.why || 'refused') : 'Moved to ' + dow(to) + ' ' + to.slice(5) + ': ' + title);
      A.forceFresh(); done(r.data);
    };
    host.replaceChildren(el('div', { class: 'assign-menu move-menu', role: 'menu', 'aria-label': 'Move ' + title },
      btn('Tomorrow (' + dow(t1) + ')', () => go(t1), 'btn-ghost', { role: 'menuitem', 'data-move': 'tomorrow' }),
      nw !== t1 ? btn('Next work day (' + dow(nw) + ' ' + nw.slice(5) + ')', () => go(nw), 'btn-ghost', { role: 'menuitem', 'data-move': 'nextwork' }) : null,
      el('div', { class: 'row move-pick' }, pick, btn('Move', () => go(pick.value), 'btn-primary btn-sm', { 'data-move': 'pick', 'aria-label': 'Move to the picked date' }))));
    const f = host.querySelector('button'); if (f) f.focus();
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
  // live fix 12-09: a long call (a Yardbook refresh dry run, a season apply …) still running on the server: one line on screen, no error
  const LONG_WORDS = 'Still working… (this can take a few minutes)';
  const longWaits = {};
  window.addEventListener('wwh:longwait', e => {
    const d = (e && e.detail) || {};
    if (d.done) delete longWaits[d.opId]; else longWaits[d.opId] = d.elapsed_s || 0;
    let n = document.getElementById('longwait');
    if (!Object.keys(longWaits).length) { if (n) n.remove(); return; }
    if (!n) { n = el('p', { id: 'longwait', class: 'note small longwait', role: 'status', 'aria-live': 'polite' }); document.body.append(n); }
    n.textContent = LONG_WORDS;
  });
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
      // pass 17: Inbox is not on the phone's tab row (seven tabs fit); the menu reaches it from any screen, with the unread count
      !crewUi() ? el('a', { href: '#/inbox', class: 'btn btn-ghost', id: 'menu-inbox', 'aria-label': 'Inbox' + (navCounts && Number(navCounts.inbox_unread) > 0 ? ', ' + Number(navCounts.inbox_unread) + ' unread' : '') },
        'Inbox', navCounts && Number(navCounts.inbox_unread) > 0 ? el('span', { class: 'nbadge menu-badge', 'aria-hidden': 'true' }, String(Math.min(99, Number(navCounts.inbox_unread)))) : null) : null,
      // pass 16: Settings left the tab row; it lives here with the Crew view switch (owner run-through 2026-12-03)
      !isCrew() && me.role === 'Owner' ? el('a', { href: '#/settings', class: 'btn btn-ghost', id: 'menu-settings' }, 'Settings') : null,
      // pass 29 (2): Season moved into Settings (a "Season" card); it left this menu and the Schedule header
      // pass 25 (checklist.js): the visit checklist templates, Owner + Office (Settings is Owner only)
      !crewUi() && U.officeScreens.checklists ? el('a', { href: '#/checklists', class: 'btn btn-ghost', id: 'menu-checklists' }, 'Checklists') : null,
      // pass 27 (techplus.js): a Tech+ sets their own start / end place (a plain Tech never sees it)
      isCrew() && can('set_route_places') && U.routePlacesSheet ? btn('My start / end place', () => U.routePlacesSheet(), 'btn-ghost', { id: 'menu-places' }) : null,
      !isCrew() ? tip(btn(crewView ? 'Back to office' : 'Crew view', () => setCrewView(!crewView), crewView ? 'btn-primary' : 'btn-ghost', { id: 'menu-crewview', 'aria-pressed': String(crewView) }), crewView ? 'Back to the office screens' : 'See the crew app (Route, Job) as yourself; money still shows to the Owner') : null,
      tip(el('a', { href: '#/sync', class: 'btn btn-ghost', id: 'menu-sync' }, 'Sync'), 'What is waiting to send from this device, and anything that needs attention'), btn('Sign out', signOut, 'btn-ghost', { id: 'menu-signout' }));
  }
  function setCrewView(on) {
    crewView = !!on && !isCrew(); store.set('crewView', crewView ? '1' : '');
    closeSheet();
    document.body.className = crewUi() ? 'role-crew' + (crewView ? ' crew-view' : '') : 'role-office';
    toast(crewView ? 'Crew view: your route and jobs. Avatar menu → Back to office.' : 'Back to the office screens');
    const h = homeRoute(), go = () => { if (location.hash === h) render(); else location.hash = h; };
    if (crewView) loadClock().then(() => { clockEvent(); go(); }, go); else { clock = null; clockEvent(); go(); }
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
    const back = backNode();   // pass 28 (Part 2): the back arrow sits left of the clock (crew) or alone at the left of the bar (Owner / Office)
    if (!crewUi()) { topL.replaceChildren(...(back ? [back] : [])); return; }
    const on = clockOn(clock), state = on ? (clock.brk ? 'On ' + clock.brk.toLowerCase() : 'Clocked in') : 'Clocked out';
    topL.replaceChildren(...(back ? [back] : []),
      el('button', { type: 'button', class: 'clock' + (on ? ' clock-on' : ''), id: 'clockbtn', onclick: toggleClock, 'aria-label': state + ', ' + shownHours() + ' hours today. Tap to clock ' + (on ? 'out' : 'in') },
        el('span', { class: 'clock-state' }, state), el('span', { class: 'clock-h' }, shownHours() + ' h')),
      el('button', { type: 'button', class: 'clock-more', id: 'clockmore', 'aria-label': 'Lunch or drive', onclick: toggleClockSheet, disabled: !on }, '▾'));
  }
  async function clockTap(type, logItem, payload) {
    if (!(await tap(type, payload ? { payload } : {}))) return;   // pass 19 (H9): not queued (the account changed): no local clock change either
    if (!clock) return;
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
    if (!crewUi() || !clock) return tap(type, kind ? { payload: { kind } } : {});
    if (type === 'clock_in') { clock.on = true; clock.brk = ''; return clockTap('clock_in', { t: 'in' }); }
    if (type === 'clock_out') { clock.on = false; clock.brk = ''; return clockTap('clock_out', { t: 'out' }); }
    if (type === 'break_end') { clock.brk = ''; return clockTap('break_end', { t: 'end' }); }
    const k = kind || 'Break'; clock.brk = k; return clockTap('break_start', { t: 'brk', kind: k }, { kind: k });
  }
  async function refreshServerHours() {
    if (!crewUi() || !navigator.onLine) return;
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
  /* Pass 19 (H9): the tap belongs to whoever was signed in WHEN it was tapped. The person (queue owner), the verified principal and the
   * identity generation are captured before the GPS wait (up to 8 s); the queue refuses the enqueue if any of them changed meanwhile (another
   * account signed in, signed out), so the tap is never filed under the next person. Then: a toast "signed-in account changed — tap again"
   * and null (callers that keep a sheet open check for null). */
  const ACCOUNT_CHANGED = 'Signed-in account changed — tap again';
  async function tap(type, fields, opts) {
    const pin = { user: Q.user(), gen: A.authGen(), who: A.principal() };
    const gps = await position(opts && opts.askGps);
    try {
      return await Q.enqueue(Object.assign({ type }, fields, gps || {}), opts && opts.blob, pin);
    } catch (e) {
      if (e && e.code === 'account_changed') { toast(ACCOUNT_CHANGED); return null; }
      throw e;
    }
  }

  /**
   * getToday with an IndexedDB copy for offline use (crew route snapshot). A snapshot under a minute old is used as is
   * (tab switches cost no call) unless opts.force; the bootstrap call fills it on app open (A.prime).
   */
  /* Pass 20 (L4): the saved route from a getToday reply. Over the server's reply cap the stop list comes cut: truncated: true and next_from
   * (Route says "Showing first N stops — pull to load more" and asks getToday {date, from: next_from}). Stops already loaded that way stay
   * when the first part is asked again the same day (a refresh), so a stop the crew opened never drops out of the saved route. */
  function todaySnap(d, old) {
    const cut = d.truncated === true;
    const snap = { date: d.date, stops: scrub(d.stops || []), by_crew: d.by_crew || null, up_next: d.up_next || [], on_the_way: d.on_the_way === true, fetched_at: new Date().toISOString(),
      truncated: cut, next_from: cut && d.next_from !== undefined ? d.next_from : null };
    if (cut && old && old.date === snap.date && old.more_loaded) {
      const have = {}; snap.stops.forEach(st => { if (st.visit) have[st.visit.visit_id] = 1; });
      const extra = (old.stops || []).filter(st => st.visit && !have[st.visit.visit_id]);
      if (extra.length) Object.assign(snap, { stops: snap.stops.concat(extra), truncated: old.truncated === true, next_from: old.next_from, more_loaded: true });
    }
    return snap;
  }
  async function loadToday(date, opts) {
    const own = !date || date === me.today;
    if (own && !(opts && opts.force) && !A.forced()) {
      const snap = await Q.kvGet('today');
      if (snap && snap.date === me.today && Date.now() - Date.parse(snap.fetched_at) < A.FRESH_MS) return { snap, fresh: true, recent: true };
    }
    const res = await A.fetchFor('getToday', date ? { date } : {});
    if (res.ok) {
      const snap = todaySnap(res.data, own ? await Q.kvGet('today').catch(() => null) : null);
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
    // pass 19: a section the person opened (details[open], e.g. Settings > Agent access) counts as working in it: an admin screen's
    // revalidation then offers "Newer data is ready" instead of closing it under them
    return !!view.querySelector('.panel:not([hidden]), details[open]') || !!(a && view.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'search');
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
  /* Pass 19 (M22): answers that say this person may not see the screen. A saved copy is never kept on screen after one of these (before,
   * swr showed "Showing the copy from …" under it), and after one, swr draws nothing saved for that person until bootstrap succeeds again
   * (A.denied()). opts.revalidate: admin screens (Settings, Team, Approvals, invoices, Analysis) always ask the server on open, even when
   * the saved copy is under a minute old; the copy still draws first. */
  const DENIAL = { forbidden: 1, unauthorized_session: 1, inactive_employee: 1, unknown_employee: 1, session_revoked: 1, session_expired: 1 };
  const isDenial = r => !!r && !r.ok && !!r.error && !!DENIAL[r.error.code];
  async function swr(reqs, draw, opts) {
    const seq = navSeq, keys = reqs.map(([f, a]) => A.keyOf(f, a));
    const hits = A.denied() ? keys.map(() => null) : await Promise.all(keys.map(k => A.cacheGet(k).catch(() => null)));
    const all = hits.every(Boolean), some = hits.some(Boolean), here = () => seq === navSeq;
    const oldest = () => Math.min(...hits.filter(Boolean).map(h => h.at));
    if (some && here()) {
      const at = oldest();
      lastFresh = at; drawSync();
      await draw(hits.map(h => (h ? { ok: true, data: h.data } : LOADING)), { cached: true, at, partial: !all });
      if (all && hits.every(A.isFresh) && (!(opts && opts.revalidate) || keys.map(A.takePrimed).every(Boolean))) return;   // revalidate: unless bootstrap just answered it
    }
    const res = await Promise.all(reqs.map(([f, a]) => A.fetchFor(f, a, opts && opts.callOpts)));
    if (!here()) return;
    if (res.some(isDenial)) { hideNotice(); return draw(res, { cached: false, denied: true }); }   // M22: the saved copy goes off the screen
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
  // P4P pass: crew get a small "Me" tab (scorecard + equipment quick log).
  const CREW_TABS = [['#/route', 'Route'], ['#/job', 'Job'], ['#/all', 'All jobs', 'nav-small'], ['#/me', 'Me', 'nav-small']];
  // Pass 16 (owner, 2026-12-03 12:39): Dashboard · Inbox · Schedule · Clients · Estimates · Invoices · Approvals · Team for Owner and Office (Team
  // has no P4P for Office). Settings moved to the avatar menu. Inbox stays laptop-only (nav-wide: under 700 px the Dashboard's work row links
  // Inbox / Pipeline / Tasks), so a phone has seven tabs. Badges (Inbox unread, Approvals, Dashboard late jobs) come from nav_counts.
  const OFFICE_TABS = [['#/dashboard', 'Dashboard', '', 'dash'], ['#/inbox', 'Inbox', 'nav-wide', 'inbox'], ['#/schedule', 'Schedule'], ['#/clients', 'Clients'], ['#/estimates', 'Estimates'],
    ['#/invoices', 'Invoices'], ['#/approvals', 'Approvals', '', 'approvals'], ['#/team', 'Team']];
  const TAB_OF = { stop: 'job', photo: 'job', today: 'schedule', visit: 'schedule', client: 'clients', property: 'clients', measure: 'clients', estimate: 'estimates', invoice: 'invoices',
    pipeline: 'inbox', tasks: 'inbox', recon: 'invoices', activity: 'team', season: 'dashboard', statement: 'clients', hybrid: 'dashboard', recaps: 'dashboard', crewjobs: 'dashboard' };
  U.crewScreens = U.crewScreens || {};
  U.officeScreens = U.officeScreens || {};
  /* ---------- pass 16: nav badges from nav_counts (bootstrap on open; getNavCounts every NAV_TTL_MS on a timer, never on a screen open) ---------- */
  const NAV_TTL_MS = 120e3;
  let navCounts = null, navAt = 0, navTimer = null;
  try { const c0 = JSON.parse(store.get('navCounts') || 'null'); if (c0 && c0.c) { navCounts = c0.c; navAt = c0.at || 0; } } catch (e) { /* ignore */ }
  // late_jobs + failed_jobs (Builder S nav_counts); a number or a list of job names
  const lateN = c => (Array.isArray(c.late_jobs) ? c.late_jobs.length : Number(c.late_jobs) || 0) + (Array.isArray(c.failed_jobs) ? c.failed_jobs.length : Number(c.failed_jobs) || 0);
  function setNavCounts(part) {
    if (!part || typeof part !== 'object') return;
    navCounts = Object.assign({}, navCounts || {}, part); navAt = Date.now();
    store.set('navCounts', JSON.stringify({ c: navCounts, at: navAt }));
    if (me && !crewUi()) drawBadges();
    window.dispatchEvent(new CustomEvent('wwh:navcounts', { detail: navCounts }));
  }
  function badgeOf(key) {
    const c = navCounts || {}, n = key === 'inbox' ? Number(c.inbox_unread) || 0 : key === 'approvals' ? (Number(c.approvals) || 0) + (Number(c.collections_waiting) || 0) : key === 'dash' ? lateN(c) : 0;
    return n > 0 ? el('span', { class: 'nbadge' + (key === 'dash' ? ' nbadge-bad' : ''), 'data-badge': key, 'aria-hidden': 'true' }, n > 99 ? '99+' : String(n)) : null;
  }
  const BADGE_WORDS = { inbox: ' unread', approvals: ' waiting', dash: ' late or failed job(s)' };
  function drawBadges() {
    nav.querySelectorAll('a[data-key]').forEach(a => {
      const k = a.dataset.key, old = a.querySelector('.nbadge'), b = badgeOf(k), label = a.querySelector('.nav-l').textContent;
      if (old) old.remove();
      if (b) a.append(b);
      if (b) a.setAttribute('aria-label', label + ', ' + b.textContent + BADGE_WORDS[k]); else a.removeAttribute('aria-label');
    });
  }
  // A quiet refresh on a timer (and when the app comes back to the front), so a screen open never pays for the badges.
  function navTick() {
    clearTimeout(navTimer);
    navTimer = setTimeout(navTick, NAV_TTL_MS);
    if (!me || crewUi() || !navigator.onLine || document.hidden || Date.now() - navAt < NAV_TTL_MS - 1000) return;
    A.fetchFor('getNavCounts', {}, { quiet: true }).then(r => { if (r && r.ok) setNavCounts(r.data); }, () => {});
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && me) navTick(); });
  // A change that moves a badge (approve, hold, an inbox status, Mark done) asks again a moment later.
  window.addEventListener('wwh:apicall', e => { const f = (e.detail && e.detail.fn) || '';
    if (e.detail.ok && /^(approve|holdInvoice|voidInvoice|recordPayment|setInboxStatus|inboxTo|releaseHold|buildDrafts|completeVisit)/.test(f)) { navAt = 0; setTimeout(navTick, 1500); } });
  function drawNav() {
    const crew = crewUi(), items = crew ? CREW_TABS : OFFICE_TABS;
    const name = location.hash.split('/')[1] || (crew ? 'route' : 'dashboard'), cur = '#/' + (TAB_OF[name] || name);
    nav.replaceChildren(...items.map(([h, t, cls, key]) => el('a', { href: h, class: cls || false, 'aria-current': h === cur ? 'page' : false, 'data-key': key || false },
      el('span', { class: 'nav-l' }, t))));
    nav.className = 'nav' + (crew ? '' : ' nav-office');
    nav.hidden = false;
    if (!crew) drawBadges();
  }

  /* ---------- pass 28 (Part 2): the back arrow ----------
   * Every screen that is not a top-level tab (Owner / Office and Crew apps; the client portal is a separate page) gets a "‹" in the top bar.
   * Tap: in-app history when there is some (this tab moved here from another screen of the app: history.back()), else the screen's logical
   * parent (a visit -> its day, a client's invoice -> the client, a lead -> Pipeline), with location.replace so a deep link opened cold does not
   * leave a loop behind. No API call: the static parent comes from the route; a screen refines it from data it already drew (U.setBack). */
  let navStack = [], navReplacing = false, backHint = null;
  function trackNav() {
    const h = location.hash;
    if (navReplacing) { navReplacing = false; navStack[Math.max(0, navStack.length - 1)] = h; return; }
    if (navStack.length > 1 && navStack[navStack.length - 2] === h) navStack.pop();
    else if (navStack[navStack.length - 1] !== h) navStack.push(h);
    if (navStack.length > 50) navStack = navStack.slice(-50);
  }
  const CREW_TOP = { route: 1, today: 1, all: 1, me: 1 }, OFFICE_TOP = { dashboard: 1, inbox: 1, schedule: 1, today: 1, clients: 1, estimates: 1, approvals: 1 };
  const enc = encodeURIComponent;
  // The logical parent of a route ('' = a top-level tab: no arrow). parts = the hash split on '/', decoded.
  function parentOf(parts, crew) {
    const n = parts[0] || '', a = parts[1] || '', b = parts[2] || '';
    if (crew) {
      if (CREW_TOP[n] || !n || (n === 'job' && !a)) return '';
      return CREW_HOME;   // a job opened from the Route (job/<id>, stop, photo), the queue (sync), Settings in Crew view
    }
    if (OFFICE_TOP[n] || !n) return '';
    if (n === 'invoices') return a === 'deleted' ? '#/invoices' : '';
    if (n === 'team') return a === 'people' && b ? '#/team/people' : a === 'p4p' && b === 'run' ? '#/team/p4p' : '';
    const P = { visit: '#/schedule', client: '#/clients', property: '#/clients', estimate: '#/estimates', invoice: '#/invoices', recon: '#/invoices',
      pipeline: '#/inbox', tasks: '#/inbox', activity: '#/team', season: '#/schedule', recaps: '#/dashboard', crewjobs: '#/dashboard', robots: '#/dashboard',
      checklists: HOME_ROUTE, settings: HOME_ROUTE, sync: HOME_ROUTE, reminders: '#/approvals', pricing: '#/settings' };
    if (n === 'measure' && a) return '#/property/' + enc(a);
    if (n === 'invoice' && a === 'new' && b) return '#/client/' + enc(b);
    if (n === 'estimate' && a === 'new' && b) return '#/client/' + enc(b);
    if (n === 'recaps' && a === 'visit' && b) return '#/visit/' + enc(b);
    if ((n === 'reminders' || n === 'pricing') && a) return '#/' + n;
    // pass 29 (2): Season lives in Settings now (Owner); Office (no Settings) goes Home. A client's season goes to the client.
    if (n === 'season') return a === 'client' && b ? '#/client/' + enc(b) : me && me.role === 'Owner' ? '#/settings' : HOME_ROUTE;
    // pass 29: a client's statement -> the client; the hybrid list -> the Dashboard (its flag)
    if (n === 'statement' && a) return '#/client/' + enc(a);
    if (n === 'hybrid') return '#/dashboard';
    if (n === 'invoice' && b === 'deleted') return '#/invoices/deleted';   // pass 29: a deleted invoice opened from the Deleted list
    return P[n] || HOME_ROUTE;
  }
  function hashParts() { return location.hash.split('/').slice(1).map(x => { try { return decodeURIComponent(x || ''); } catch (e) { return x || ''; } }); }
  // A screen names a better parent once its data is on screen (no extra call): U.setBack('#/schedule/day/2026-12-09'). Only for this hash.
  function setBack(h) { backHint = h ? { at: location.hash, to: String(h) } : null; const b = document.getElementById('backbtn'); if (b) b.dataset.to = backTarget(); }
  function backTarget() {
    const st = parentOf(hashParts(), crewUi());
    if (!st) return '';
    return backHint && backHint.at === location.hash && backHint.to !== location.hash ? backHint.to : st;
  }
  function goBack() {
    const to = backTarget();
    if (navStack.length > 1) { history.back(); return; }
    if (!to) return;
    navReplacing = true;
    location.replace(location.href.split('#')[0] + to);
  }
  function backNode() {
    if (!me) return null;
    const to = backTarget();
    if (!to) return null;
    return el('button', { type: 'button', class: 'backbtn', id: 'backbtn', 'aria-label': 'Back', title: 'Back', 'data-to': to, onclick: goBack }, el('span', { 'aria-hidden': 'true' }, '‹'));
  }

  function render() {
    if (!me) return;
    trackNav();
    navSeq++;
    hideNotice();
    closeSheet();
    const parts = location.hash.split('/').slice(1).map(x => decodeURIComponent(x || '')), name = parts[0], args = parts.slice(1);
    drawNav(); drawClock(); drawSync();
    // pass 16: Crew view keeps Settings and the Sync queue reachable from the avatar menu
    const crew = crewUi(), table = crew ? Object.assign({}, U.crewScreens, isCrew() ? {} : { settings: U.officeScreens.settings }) : U.officeScreens;
    // pass 15 (Gemini f): a screen whose file is not loaded yet (LAZY_SCREENS) loads it first, then draws
    if (!table[name] && LAZY_SCREENS[name] && !crew) {
      const seq = navSeq;
      screen('Loading', el('p', { class: 'muted' }, 'Loading…'));
      loadScript(LAZY_SCREENS[name]).then(() => { if (seq === navSeq) render(); }, e => screen('Error', el('p', { class: 'error' }, e.message)));
      return;
    }
    const route = table[name] || table[crew ? 'route' : 'dashboard'];
    Promise.resolve(route(args)).catch(e => screen('Error', el('p', { class: 'error' }, e.message)));
  }
  window.addEventListener('hashchange', render);
  // pass 24b (api.js 'wwh:portallinkreplaced'): any reply with portal_link_replaced: true -> one toast for Owner / Office; never for Crew
  window.addEventListener('wwh:portallinkreplaced', () => { if (me && me.role !== 'Crew') toast('Client page link replaced; the next invoice email carries the new one.'); });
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
    idle(() => { if (me && !crewUi()) prefetch(fn, args); }, PREFETCH_DELAY_MS);
  }

  /* ---------- sign-in and boot ---------- */
  function signInScreen(msg, note) {
    nav.hidden = true; topL.replaceChildren(); topR.replaceChildren(); drawSync(); document.body.className = '';
    const box = el('div', { class: 'gbtn' });
    const kids = [el('img', { src: 'assets/icon_192.png', alt: '', class: 'hero', width: '96', height: '96' }),
      el('p', {}, 'Sign in with your Wright Way Google account.'), box, msg ? el('p', { class: 'error' }, msg) : null,
      note ? el('p', { class: 'note', id: 'signout-local', role: 'status' }, note) : null];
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
    navStack = []; backHint = null;   // pass 28: in-app history starts with this person
    crewView = !isCrew() && store.get('crewView') === '1';   // pass 16
    const crew = isCrew();
    document.body.className = crewUi() ? 'role-crew' + (crewView ? ' crew-view' : '') : 'role-office';
    if (!crewUi()) clock = null;
    await Promise.all(enterHooks.map(f => Promise.resolve().then(() => f(me))).concat(crewUi() ? [loadClock()] : []));
    Q.setUser(me.email);
    clockEvent();
    drawAvatar(); drawClock(); drawTestBar();
    if (!booting) refreshServerHours();   // on open the bootstrap reply carries the hours
    const home = homeRoute();
    if (!location.hash || location.hash === '#/') location.hash = home; else render();
    if (!crew && !crewView) setTimeout(() => { if (me === who) loadClock().then(clockEvent).catch(() => {}); }, 0);
    if (!crew) { clearTimeout(navTimer); navTimer = setTimeout(navTick, NAV_TTL_MS); }   // pass 16: badges refresh on a timer
    lazyAfterPaint();
  }

  /* ---------- logo = Home button ---------- */
  const homeRoute = () => (crewUi() ? CREW_HOME : HOME_ROUTE);
  document.getElementById('homebtn').addEventListener('click', () => {
    if (!me) return;
    if (location.hash === homeRoute()) render(); else location.hash = homeRoute();
  });

  /* ---------- bootstrap: the first screen in one call (perf pass) ---------- */
  let bootScreen = '';
  const localYmd = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  // Pass 15 (perf review #1): bootstrap builds only the opening screen's data. bootArgs names that screen (Api.gs BOOT_SCREENS_) and the
  // window / args the screen will ask for, so each part files under the same cache key as the screen's own call; bootParts says which
  // parts to prime. The Dashboard (Gemini review h) is not in bootstrap: its screen asks getDashboard alongside and draws the saved copy first.
  function bootArgs(today, known) {
    const parts = location.hash.split('/').slice(1).map(x => decodeURIComponent(x || '')), name = parts[0] || 'dashboard';
    if (known && known.role === 'Crew') return { date: today, screen: 'crew-route' };
    if ((name === 'schedule' || name === 'today') && U.scheduleWindow) {
      const w = U.scheduleWindow(name === 'today' ? ['day'].concat(parts.slice(1)) : parts.slice(1), today);
      // pass 16: the month view asks getSchedule {mode:'month'} (counts per day, no visit rows); bootstrap passes the mode through
      return Object.assign({ date: today, from: w.from, to: w.to, screen: w.mode === 'routing' ? 'routing' : 'schedule' }, w.mode === 'month' ? { mode: 'month' } : {});
    }
    if (name === 'dashboard' && !parts[1]) return { date: today, screen: 'dashboard' };   // Gemini h: getDashboard goes out at the same time
    if (name === 'clients') return { date: today, screen: 'clients' };
    if (name === 'approvals') return { date: today, screen: 'billing' };
    return { date: today, screen: 'none' };
  }
  function bootParts(args, today) {
    const range = Object.assign({ from: args.from || today, to: args.to || today }, args.mode === 'month' ? { mode: 'month' } : {});
    /* Pass 19 (Codex M, "PC month shows nothing"): the bootstrap's schedule part is used for the Month only when it is the Month reply's
     * own shape ({mode:'month', days: {date: {total, done, skipped, by_cat}}}); a part with visit rows (an older server that dropped the
     * mode) is not primed, so the Month asks getSchedule {mode:'month'} itself. There is one classification path: the server's by_cat. */
    const fits = args.mode === 'month' ? d => !!d && d.mode === 'month' && !!d.days && typeof d.days === 'object' && !Array.isArray(d.days)
      : d => !!d && Array.isArray(d.stops);
    if (args.screen === 'schedule') return { schedule: ['getSchedule', range, fits], flags: ['getBillingFlags', {}] };
    if (args.screen === 'routing') return { schedule: ['getSchedule', range, fits] };
    if (args.screen === 'dashboard') return { flags: ['getBillingFlags', {}] };
    if (args.screen === 'clients') return { clients: ['listClients', { q: '', limit: 50 }] };
    if (args.screen === 'billing') return { approvals: ['listApprovals', {}] };
    return {};
  }
  /** Starts bootstrap and lets it answer whoAmI (+ getToday / myTimesheet for crew, + the opening screen's call) for this load. */
  function startBootstrap(known) {
    const today = (known && known.today) || localYmd(), args = bootArgs(today, known), crew = known && known.role === 'Crew';
    const p = A.call('bootstrap', args);
    bootScreen = args.screen;   // pass 16: opening on the Dashboard already makes two calls (bootstrap + getDashboard): no prefetch on top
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
    if (d.nav_counts) setNavCounts(d.nav_counts);   // pass 16: the badges ride on bootstrap
    if (d.settings) setBootSettings(d.settings);
    if (Array.isArray(d.skip_reasons) && d.skip_reasons.length) store.set('skipReasons', JSON.stringify(d.skip_reasons));   // pass 28 (C); settings above: WORK_DAYS (Move ▾, Push day), SHOP_* (Route from here)
    if (d.me && d.me.role === 'Crew') store.set('crewItems', Array.isArray(d.crew_items) ? JSON.stringify(d.crew_items) : '');   // pass 27: Add job names (Tech+; no prices)
    setOutbound(d.outbound_mode !== undefined ? d : d.settings);   // pass 19: the outbound guard (test / live)
    await Q.kvSet('me', Object.assign({}, d.me, { principal: A.principal() }));   // pass 19 (H8): the snapshot says whose it is
    if (d.today && d.me.role === 'Crew') {
      await Q.kvSet('today', Object.assign(todaySnap(d.today, await Q.kvGet('today').catch(() => null)), { by_crew: null }));
    }
    if (d.timesheet && d.me.role === 'Crew') { serverMins = d.timesheet.total_minutes; drawClock(); }
    if (!known) return;
    const same = ['role', 'crew', 'today', 'name', 'employee_id', 'crew_level'].every(k => String(known[k] || '') === String(d.me[k] || ''));
    if (!same && me) return enter(d.me);   // a new day or a changed role: start over with the server's answer
    if (me && !crewUi() && bootScreen !== 'dashboard') idlePrefetch('listClients', { q: '', limit: 50 });   // likely next screen
  }
  const notListedMsg = 'This Google account is not on the Wright Way team list. Ask Justin to add it.';
  /* Pass 19 (H8): the offline 'me' snapshot is used only for the principal it was saved under (the verified email the calls go out as; the
   * mock: 'mock:<role>'). No principal (no Google token, no session) or another one (the snapshot is the last person's): it is deleted and
   * never drawn; the person signs in (or waits for signal). A pass-18 snapshot without the principal field counts by its email. */
  async function mySnapshot() {
    const snap = await Q.kvGet('me').catch(() => null), p = String(A.principal() || '').toLowerCase();
    if (!snap) return null;
    const owner = String(snap.principal || snap.email || '').toLowerCase();
    if (p && owner && owner === p) return snap;
    await Q.kvDel('me').catch(() => {});
    for (const k of ['today', 'clock', 'local', 'job']) await Q.kvDel(k).catch(() => {});
    return null;
  }

  async function afterSignIn() {
    const r = await startBootstrap(null);
    if (r.ok) {
      banner.hidden = true;
      if (r.data.timesheet && r.data.me.role === 'Crew') serverMins = r.data.timesheet.total_minutes;
      await enter(r.data.me, true);
      if (!crewUi() && bootScreen !== 'dashboard') idlePrefetch('listClients', { q: '', limit: 50 });   // likely next screen
      return;
    }
    const cached = await mySnapshot();
    if (r.network && cached) return enter(cached);
    const code = r.error && r.error.code, notListed = code === 'unknown_employee' || code === 'inactive_employee' ||
      /no Employees row|employee inactive/.test(A.errText(r.error));   // message match: fallback for an older backend
    signInScreen(notListed ? notListedMsg : errMsg(r.error));
  }

  /* Pass 18 (H8 / H9): another Google account signed in on this device (api.js dropped the old session and emptied the caches). The queue
   * stops for the old person at once (their events stay on the phone, sent when they sign back in), the screens forget them, and the
   * 'wwh:token' that follows starts over as the new person. Sign-out does its own clean-up (signOut below). */
  async function forgetPerson() {
    Q.setUser('');
    for (const k of ['me', 'today', 'clock', 'local', 'job']) await Q.kvDel(k).catch(() => {});
    store.set('crewView', ''); crewView = false; store.set('navCounts', ''); navCounts = null; navAt = 0; clearTimeout(navTimer);
    hideNotice(); closeSheet();
    me = null; clock = null; serverMins = null; lastFresh = 0; clockEvent(); drawTestBar();
  }
  let switching = null;
  window.addEventListener('wwh:principal', e => {
    const why = e.detail && e.detail.why;
    /* Pass 20 (H8): Sign out in another tab of this browser signs this tab out too (api.js dropped the token and session it held in memory):
     * the queue stops, the screens forget the person, the sign-in screen says why. Nothing is revoked from here (the other tab did that). */
    if (why === 'signed_out_elsewhere') {
      const was = !!me;
      switching = forgetPerson().then(() => { switching = null; if (was) { location.hash = ''; signInScreen(signedOutElsewhereMsg); } });
      return;
    }
    if (why !== 'account_changed' || !me) return;
    switching = forgetPerson().then(() => { switching = null; });
    toast(e.detail.remote ? 'Another Google account signed in (in another tab): starting over as that person' : 'Another Google account signed in: starting over as that person');
  });
  const signedOutElsewhereMsg = 'You signed out in another tab, so this tab is signed out too.';
  window.addEventListener('wwh:token', async () => {
    if (switching) await switching;
    if (!me) afterSignIn(); else { banner.hidden = true; Q.flush(); }
  });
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
    Q.setUser('');   // pass 18 (H9): nothing more goes out as this person once Sign out is tapped
    const out = await A.signOut(); for (const k of ['me', 'today', 'clock', 'local', 'job']) await Q.kvDel(k);   // pass 16: revokes the session first
    store.set('crewView', ''); crewView = false; store.set('navCounts', ''); navCounts = null; navAt = 0; clearTimeout(navTimer);
    hideNotice();
    if (A.isMock && window.WWHMock.reset && !/[?&]mocksessions=1/.test(location.search)) window.WWHMock.reset();
    me = null; clock = null; serverMins = null; lastFresh = 0; clockEvent(); drawTestBar();
    location.hash = '';
    // pass 18 (M16): say so when the server could not be told (offline): the session is ended here and revoked when this browser is next online
    signInScreen('', out && out.local_only ? localOnlyMsg : '');
  }
  const localOnlyMsg = 'Signed out on this device only: the server could not be reached, so that sign-in stays valid on the server until this browser is online again (it is ended then).';

  function loadScript(src) {
    if (loaded[src]) return loaded[src];
    return (loaded[src] = new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; fail(new Error('load ' + src)); }; document.head.append(s); }));
  }

  async function boot() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    if (A.isMock) await loadScript('mock/mock-api.js');
    A.revokePending();   // pass 18 (M16): a sign-out made offline ends that server session now
    const cached = await mySnapshot();   // pass 19 (H8): only this principal's
    if (A.hasValidToken()) {
      // Known person: draw the saved screen now and let one bootstrap call refresh it (perf pass). New person: wait for it.
      if (cached) { startBootstrap(cached); return enter(cached, true); }
      return afterSignIn();
    }
    if (cached && !A.isMock) { enter(cached); return; }   // offline-friendly: work from the cache; sender asks for sign-in
    signInScreen();
  }

  Object.assign(U, { myPlace, setOutbound, outbound: () => outbound, crewUi, crewView: () => crewView, setNavCounts, navCounts: () => navCounts, vrow, routeFromHere, moveMenu, MOVABLE, nextWorkDay, workDays, bootSettings,
    Q, A, CFG, STATUS, SKIP_REASONS, CREWS, HOME_ROUTE, homeRoute, cleanTitle, stopTitle, stopSub, routeLegs, staticMapUrl, el, btn, link, ext, chip, pill, timeRange, isCrew, toast, scrub, screen, fmtTime, fmtWhen, addr, fullAddr, place,
    mapsUrl, stopMaps, errMsg, fmtH, money, ymdAdd, dow, kv, store, tap, clockDo, loadToday, todaySnap, position, clockedIn: () => !!clockOn(clock), openSheet, closeSheet, render, swr, prefetch, showNotice, hideNotice,
    navSeq: () => navSeq, setBack, backTarget, parentOf, can, testChip, skipPicker, skipReasons, tip,
    me: () => me, sync: () => sync, onEnter: f => enterHooks.push(f) });
  document.addEventListener('DOMContentLoaded', boot);
})();

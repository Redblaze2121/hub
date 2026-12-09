/* techplus.js — pass 27 (BUILD_BRIEF_PASS27 Part 1, Builder A): what a Tech+ crew member can do that a plain Tech cannot, and the office's
 * review of it. The person's level comes from whoAmI / bootstrap: me.crew_level ('Tech' | 'TechPlus') and me.caps {create_jobs, set_route_places};
 * a plain Tech (caps false) sees none of this and the app never makes these calls for them.
 *   U.crewAddJobButton()   Route → "Add job" (caps.create_jobs). One sheet: client search (crewFindClients {q}, 3 letters or more, as you type)
 *                          → tap the property → what (a catalog name from bootstrap.crew_items, kept on the phone, or typed) → when (Today / Tomorrow / a date up to 30 days
 *                          ahead) → For me / For my crew → Save = crewAddVisit {client_id, property_id, title, item_id?, date, est_minutes?, notes?,
 *                          assign: 'me' | 'crew'} → {visit}. No price anywhere (none asked, none shown). Needs a connection (never queued). A job
 *                          for today reloads the Route. Under 20 s on a phone: 3 letters, tap, tap a job, Save.
 *   U.routePlacesSheet()   avatar menu → "My start / end place" (caps.set_route_places): for the start and the end of the day, Use the shop /
 *                          Use where I am (one fresh fix, ±75 m or better, clocked in: geo.js readHere, same refusals as setting a property's
 *                          position) / Pick on map (when the map can load) → setMyRoutePlaces {start | end: 'shop' | {lat, lng, label, accuracy_m?}}
 *                          → {employee: {route_start, route_end, places}}; places becomes U.me().route_places (Route links and "Route from here"
 *                          use an own place, app.js myPlace).
 *   Dashboard card         "Crew-created jobs (N)" (getDashboard flags.crew_created; a server without it: listCrewCreated asked quietly 3.5 s
 *                          after the screen) → #/crewjobs: listCrewCreated {} rows (title, client · address, day, for whom, added by, note) with
 *                          Open visit and Confirm = confirmCrewVisit {visit_id, price_cents? | agreement_id? | no_charge?} (not priced yet: a small
 *                          sheet asks for a price, an estimate of the client (listAgreements) or No charge; clears the review flag).
 * textContent only, never innerHTML with data. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, toast, screen, errMsg, openSheet, closeSheet, ymdAdd, dow } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const me = () => U.me() || {};
  const caps = () => (me().caps && typeof me().caps === 'object' ? me().caps : {});
  const today = () => me().today;
  const office = () => !!U.me() && (me().role === 'Owner' || me().role === 'Office');
  const isNet = e => !!e && (e.code === 'network' || /^network/.test(A.errText(e)));
  const MAX_DAYS = 30, MAX_ACC_M = 75;
  const short = d => new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const dayWord = d => (d === today() ? 'today' : d === ymdAdd(today(), 1) ? 'tomorrow' : dow(d) + ' ' + short(d));
  const afterTap = () => new Promise(r => setTimeout(r, 0));   // the tap that opened a sheet has passed the page's click-outside handler

  /* ======================= Add job (Tech+) ======================= */
  function crewAddJobButton() {
    if (!U.isCrew() || caps().create_jobs !== true) return null;
    return btn('+ Add job', () => addJobSheet(), 'btn-sage', { id: 'route-addjob' });
  }
  const crewItems = () => { try { const v = JSON.parse(U.store.get('crewItems') || '[]'); return Array.isArray(v) ? v.filter(x => x && x.item_id && x.name) : []; } catch (e) { return []; } };
  async function addJobSheet() {
    await afterTap();
    let pick = null, itemId = '', date = today(), assign = 'me', seq = 0, timer = null;
    const msg = el('div', { id: 'aj-msg', 'aria-live': 'polite' });
    const who = el('div', { id: 'aj-client' });
    const q = el('input', { id: 'aj-q', type: 'search', placeholder: 'Client name or street', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'search' });
    const hits = el('div', { id: 'aj-hits' });
    const title = el('input', { id: 'aj-title', type: 'text', maxlength: '120', placeholder: 'e.g. Shrub trim', autocomplete: 'off' });
    const cats = el('div', { class: 'aj-cats', id: 'aj-cats' });
    const dateIn = el('input', { id: 'aj-date', type: 'date', min: today(), max: ymdAdd(today(), MAX_DAYS), value: date });
    const mins = el('select', { id: 'aj-min' }, [['', 'Not sure'], ['15', '15 min'], ['30', '30 min'], ['45', '45 min'], ['60', '1 h'], ['90', '1.5 h'], ['120', '2 h'], ['180', '3 h'], ['240', '4 h']]
      .map(([v, t]) => el('option', { value: v }, t)));
    const notes = el('input', { id: 'aj-notes', type: 'text', maxlength: '500', placeholder: 'e.g. gate code is on the door', autocomplete: 'off' });
    const press = (box, b) => box.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    const tBtn = btn('Today', e => { date = today(); dateIn.value = date; press(whenSeg, e.currentTarget); }, 'btn-toggle', { id: 'aj-today', 'aria-pressed': 'true' });
    const tmBtn = btn('Tomorrow', e => { date = ymdAdd(today(), 1); dateIn.value = date; press(whenSeg, e.currentTarget); }, 'btn-toggle', { id: 'aj-tomorrow', 'aria-pressed': 'false' });
    const whenSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'When' }, tBtn, tmBtn);
    dateIn.addEventListener('change', () => { date = dateIn.value; whenSeg.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String((x === tBtn && date === today()) || (x === tmBtn && date === ymdAdd(today(), 1))))); });
    const forSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'For whom' },
      btn('For me', e => { assign = 'me'; press(forSeg, e.currentTarget); }, 'btn-toggle', { id: 'aj-me', 'aria-pressed': 'true' }),
      btn('For my crew', e => { assign = 'crew'; press(forSeg, e.currentTarget); }, 'btn-toggle', { id: 'aj-crew', 'aria-pressed': 'false' }));
    title.addEventListener('input', () => { if (itemId) { itemId = ''; cats.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', 'false')); } });

    function drawWho() {
      if (pick) {
        fill(who, el('div', { class: 'aj-picked row between', id: 'aj-picked', 'data-prop': pick.property_id },
          el('span', { class: 'stop-main' }, el('strong', {}, pick.display_name), el('span', { class: 'muted small' }, pick.address || 'No address')),
          btn('Change', () => { pick = null; drawWho(); q.focus(); }, 'btn-ghost btn-sm', { id: 'aj-change' })));
        return;
      }
      fill(who, el('label', { for: 'aj-q' }, 'Client'), q, hits);
    }
    async function search() {
      const v = q.value.trim(), my = ++seq;
      if (v.replace(/[^A-Za-z0-9]/g, '').length < 3) return fill(hits, v ? el('p', { class: 'muted small', id: 'aj-hint' }, 'Type at least 3 letters.') : null);
      fill(hits, el('p', { class: 'muted small', id: 'aj-searching' }, 'Searching…'));
      const r = await A.call('crewFindClients', { q: v });
      if (my !== seq || !hits.isConnected) return;
      if (!r.ok) return fill(hits, isNet(r.error) ? el('p', { class: 'error', role: 'alert' }, 'Searching needs a connection.') : errBox(r.error));
      const rows = Array.isArray(r.data) ? r.data : (r.data && (r.data.clients || r.data.results)) || [];
      fill(hits, rows.length ? el('ul', { class: 'plain picks', id: 'aj-list' }, rows.map(c => el('li', {},
        btn([el('strong', {}, c.display_name), el('span', { class: 'muted small aj-addr' }, c.address || 'No address')], () => { pick = c; drawWho(); title.focus(); },
          'btn-ghost btn-pick aj-hit', { 'data-prop': c.property_id, 'data-client': c.client_id, 'aria-label': c.display_name + ', ' + (c.address || 'no address') }))))
        : el('p', { class: 'muted small', id: 'aj-none' }, 'No client found. Check the spelling, or ask the office to add them.'));
    }
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 300); });

    const save = btn('Save job', async () => {
      const t = title.value.trim();
      if (!pick) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Pick the client first.')); return q.focus(); }
      if (!t) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Say what the job is (or tap one).')); return title.focus(); }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today() || date > ymdAdd(today(), MAX_DAYS)) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Pick a day from today to ' + MAX_DAYS + ' days ahead.')); return dateIn.focus(); }
      const args = { client_id: pick.client_id, property_id: pick.property_id, title: t, date, assign };
      if (itemId) args.item_id = itemId;
      if (mins.value) args.est_minutes = Number(mins.value);
      if (notes.value.trim()) args.notes = notes.value.trim();
      save.disabled = true; fill(msg, el('p', { class: 'muted small' }, 'Saving…'));
      const r = await A.call('crewAddVisit', args);
      save.disabled = false;
      if (!r.ok && r.error && r.error.code === 'duplicate') {   // the same job (property, day, title) was already added: say so, link to it
        const ref = r.error.reference || r.error.visit_id || '';
        return fill(msg, el('p', { class: 'note', id: 'aj-dup', role: 'status' }, 'Already added: ' + t + ' · ' + dayWord(date) + '. ',
          ref && date === today() ? link('Open it', '#/job/' + encodeURIComponent(ref), 'btn btn-ghost btn-sm') : null));
      }
      if (!r.ok) return fill(msg, isNet(r.error) ? el('p', { class: 'error', role: 'alert' }, 'Adding a job needs a connection. Try again when you have signal.') : errBox(r.error));
      closeSheet();
      toast('Added: ' + t + ' · ' + dayWord(date) + (assign === 'me' ? ' · on your route' : ' · for your crew'));
      if (date === today()) { await U.loadToday(undefined, { force: true }); if (/^#\/(route|today)/.test(location.hash) || !location.hash) U.render(); }
    }, 'btn-primary', { id: 'aj-save' });

    drawWho();
    openSheet('addjob', 'form-sheet addjob-sheet', el('h2', {}, 'Add a job'), who,
      el('label', { for: 'aj-title' }, 'What'), title, cats,
      el('p', { class: 'small aj-l', id: 'aj-when-l' }, 'When'), whenSeg, el('label', { for: 'aj-date', class: 'visually-hidden' }, 'Day'), dateIn,
      el('p', { class: 'small aj-l' }, 'Who does it'), forSeg,
      el('details', { id: 'aj-more' }, el('summary', {}, 'More (how long, a note)'), el('label', { for: 'aj-min' }, 'About how long'), mins, el('label', { for: 'aj-notes' }, 'Note for the job'), notes),
      el('p', { class: 'muted small', id: 'aj-noprice' }, 'No prices here: the office prices and confirms the job.'), msg,
      el('div', { class: 'grid2' }, save, btn('Cancel', closeSheet, 'btn-ghost', { id: 'aj-cancel' })));
    q.focus();
    const items = crewItems();
    if (!items.length) return;
    fill(cats, items.slice(0, 12).map(it => btn(it.name, e => { itemId = it.item_id; title.value = it.name; cats.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === e.currentTarget))); },
      'btn-ghost btn-sm aj-cat', { 'data-item': it.item_id, 'aria-pressed': 'false' })));
  }

  /* ======================= My start / end place (Tech+) ======================= */
  const has = v => v !== '' && v !== null && v !== undefined && isFinite(Number(v));
  const own = k => { const p = me().route_places && me().route_places[k]; return p && p.from === 'own' && has(p.lat) && has(p.lng) ? p : null; };
  const nowText = k => { const p = own(k); return p ? p.label || (k === 'start' ? 'My start' : 'My end') : 'The shop'; };
  const canMap = () => !!((U.CFG.MAPS_KEY || (window.google && window.google.maps && window.google.maps.Map)) && U.propIntel && U.propIntel.loadMaps);
  async function savePlace(k, value, say) {
    const r = await A.call('setMyRoutePlaces', { [k]: value });
    if (!r.ok) { say(isNet(r.error) ? 'Saving needs a connection.' : errMsg(r.error), 'error'); return false; }
    const e = (r.data && r.data.employee) || {}, m = U.me();
    if (m) {
      const pl = Object.assign({}, m.route_places || {}), mk = (x, w) => (x ? Object.assign({}, x, { from: 'own' }) : (pl[w] && pl[w].from === 'shop' ? pl[w] : null));
      if (e.places && typeof e.places === 'object') Object.assign(pl, e.places);
      else { if ('route_start' in e) pl.start = mk(e.route_start, 'start'); if ('route_end' in e) pl.end = mk(e.route_end, 'end'); }
      m.route_places = pl;
    }
    if (m) await U.Q.kvSet('me', Object.assign({}, m, { principal: A.principal() })).catch(() => {});
    return true;
  }
  async function routePlacesSheet() {
    await afterTap();
    const section = k => {
      const word = k === 'start' ? 'Start of my day' : 'End of my day';
      const now = el('p', { class: 'small rp-now', id: 'rp-' + k + '-now' }, 'Now: ' + nowText(k));
      const out = el('p', { class: 'small muted rp-msg', id: 'rp-' + k + '-msg', role: 'status', 'aria-live': 'polite' });
      const say = (t, kind) => { out.textContent = t; out.className = 'small rp-msg' + (kind === 'error' ? ' error' : kind === 'ok' ? ' pos-ok' : ' muted'); };
      const label = el('input', { id: 'rp-' + k + '-label', type: 'text', maxlength: '60', placeholder: 'Name it, e.g. Home', autocomplete: 'off' });
      const done = t => { say(t, 'ok'); now.textContent = 'Now: ' + nowText(k); };
      const lock = on => box.querySelectorAll('button').forEach(b => { b.disabled = on; });
      const shop = btn('Use the shop', async () => {
        lock(true); say('Saving…', 'muted');
        const ok = await savePlace(k, 'shop', say);
        lock(false); if (ok) done('Saved: the shop.');
      }, 'btn-ghost', { id: 'rp-' + k + '-shop' });
      const here = btn('Use where I am', async () => {
        lock(true); say('Finding where you are…', 'muted');
        const h = await U.readHere();
        if (h.error) { lock(false); return say(h.error, 'error'); }
        if (!(h.acc <= MAX_ACC_M)) { lock(false); return say('Your location is only accurate to ±' + h.acc + ' m, so it was not saved (it needs ±' + MAX_ACC_M + ' m or better). Step outside and tap again.', 'error'); }
        say('Saving (±' + h.acc + ' m)…', 'muted');
        const name = label.value.trim() || (k === 'start' ? 'My start' : 'My end');
        const ok = await savePlace(k, { lat: Math.round(h.lat * 1e6) / 1e6, lng: Math.round(h.lng * 1e6) / 1e6, label: name, accuracy_m: h.acc }, say);
        lock(false); if (ok) done('Saved: ' + name + ' (where you are, ±' + h.acc + ' m).');
      }, 'btn-primary', { id: 'rp-' + k + '-here' });
      const map = canMap() ? btn('Pick on map', () => pickOnMap(k, label.value.trim(), done), 'btn-ghost', { id: 'rp-' + k + '-map' }) : null;
      const box = el('section', { class: 'card rp-sec', 'data-k': k, id: 'rp-' + k }, el('h3', {}, word), now, el('label', { for: 'rp-' + k + '-label' }, 'Name (optional)'), label,
        el('div', { class: 'grid2 rp-acts' }, here, shop, map), out);
      return box;
    };
    openSheet('places', 'form-sheet places-sheet', el('h2', {}, 'My start / end place'),
      el('p', { class: 'muted small', id: 'rp-help' }, 'Your route, "Open whole route in Maps" and "Route from here" start and end here. Not set = the shop.'),
      section('start'), section('end'), btn('Close', closeSheet, 'btn-ghost', { id: 'rp-close' }));
  }
  /** Full-screen satellite map with a cross (the same picker as a property's map position): drag or tap, then "Use this spot". */
  async function pickOnMap(k, name, done) {
    let maps;
    try { maps = await U.propIntel.loadMaps(); } catch (e) { toast(e.message); return; }
    const p0 = own(k) || (me().route_places && me().route_places[k]) || null, set = !!own(k);
    const center = p0 && has(p0.lat) && has(p0.lng) ? { lat: Number(p0.lat), lng: Number(p0.lng) } : { lat: 33.2148, lng: -97.1331 };
    const mapDiv = el('div', { class: 'measure-map', id: 'rp-mapdiv', role: 'application', 'aria-label': 'Satellite map. Tap the place to put it under the cross.' });
    const msg = el('p', { class: 'small', id: 'rp-map-msg', role: 'status', 'aria-live': 'polite' }, 'Tap the place (or drag the map) so the cross is on it.');
    const onHash = () => close(), close = () => { window.removeEventListener('hashchange', onHash); ov.remove(); document.body.classList.remove('measuring'); };
    const label = name || (k === 'start' ? 'My start' : 'My end');
    const use = btn('Use this spot', async () => {
      const c = map.getCenter();
      use.disabled = true; msg.className = 'small'; msg.textContent = 'Saving…';
      const ok = await savePlace(k, { lat: Math.round(c.lat() * 1e6) / 1e6, lng: Math.round(c.lng() * 1e6) / 1e6, label }, (t, kind) => { msg.textContent = t; msg.className = 'small' + (kind === 'error' ? ' error' : ''); });
      use.disabled = false;
      if (!ok) return;
      close(); toast('Saved: ' + label); done('Saved: ' + label + ' (picked on the map).');
    }, 'btn-sage', { id: 'rp-use' });
    const ov = el('div', { class: 'measure-full pos-full', id: 'rp-pick', role: 'dialog', 'aria-label': 'Pick my ' + (k === 'start' ? 'start' : 'end') + ' place' },
      el('div', { class: 'measure-top' }, el('strong', { class: 'measure-title' }, k === 'start' ? 'Start of my day' : 'End of my day'), use, btn('Cancel', close, 'btn-ghost', { id: 'rp-cancel' })),
      el('div', { class: 'pos-wrap' }, mapDiv, el('span', { class: 'pos-cross', 'aria-hidden': 'true' })), msg);
    ov.addEventListener('click', e => e.stopPropagation());   // taps on the map keep the places sheet under it open (the page closes a sheet on an outside click)
    document.body.append(ov); document.body.classList.add('measuring');
    const map = new maps.Map(mapDiv, { center, zoom: set ? 19 : 13, mapTypeId: 'satellite', tilt: 0, gestureHandling: 'greedy', clickableIcons: false,
      streetViewControl: false, fullscreenControl: false, mapTypeControl: false, rotateControl: false });
    maps.event.addListener(map, 'click', e => { if (e && e.latLng) map.panTo(e.latLng); });
    window.addEventListener('hashchange', onHash);
    use.focus();
  }

  /* ======================= Office: Crew-created jobs ======================= */
  const baseFlags = U.extraFlags;
  const cjCard = (fcard, n) => fcard(n, 'Crew-created jobs (' + n + ')', 'added by Tech+ · price and confirm', '#/crewjobs', 'warn', 'flag-crewjobs');
  U.extraFlags = (d, fcard, owner) => {
    const out = baseFlags ? baseFlags(d, fcard, owner) : [], f = (d && d.flags) || {};
    if (f.crew_created !== undefined) { const n = Number(f.crew_created) || 0; if (n > 0) out.push(cjCard(fcard, n)); return out; }
    const seq = U.navSeq();   // a server without flags.crew_created: the count comes a few seconds after the screen, quietly
    setTimeout(async () => {
      if (seq !== U.navSeq() || !office()) return;
      const r = await A.fetchFor('listCrewCreated', {}, { quiet: true }).catch(() => null);
      const n = r && r.ok ? Number(r.data.counts && r.data.counts.open !== undefined ? r.data.counts.open : (r.data.visits || []).length) || 0 : 0;
      const box = document.querySelector('#dash-flags');
      if (!n || seq !== U.navSeq() || !box || document.getElementById('flag-crewjobs')) return;
      let cards = box.querySelector('.fcards');
      if (!cards) { cards = el('div', { class: 'fcards' }); box.replaceChildren(cards); }
      cards.append(cjCard((n0, l, sub, href, tone, id) => el('a', { class: 'fcard fcard-' + tone, href, id }, el('strong', { class: 'fcard-n' }, String(n0)), el('span', { class: 'fcard-l' }, l), el('span', { class: 'fcard-s' }, sub)), n));
    }, 3500);
    return out;
  };
  const cents = s => { const t = String(s || '').replace(/[$,\s]/g, ''); if (t === '') return ''; const n = Number(t); return isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN; };
  /* Confirm a job with no price: a price, an estimate of this client (Draft / Sent / Viewed / Accepted / Signed / Active) or No charge. */
  async function confirmSheet(v) {
    await afterTap();
    const out = el('div', { id: 'cj-out', 'aria-live': 'polite' });
    const price = el('input', { id: 'cj-price', type: 'text', inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', class: 'cj-price' });
    const nc = el('input', { id: 'cj-nc', type: 'checkbox' });
    const est = el('select', { id: 'cj-est' }, el('option', { value: '' }, 'Loading estimates…'));
    est.disabled = true;
    const go = btn('Confirm job', async () => {
      const args = { visit_id: v.visit_id };
      if (price.value.trim()) { const c = cents(price.value); if (isNaN(c)) { fill(out, el('p', { class: 'error', role: 'alert' }, 'The price is not a number.')); return price.focus(); } args.price_cents = c; }
      else if (est.value) args.agreement_id = est.value;
      else if (nc.checked) args.no_charge = true;
      else { fill(out, el('p', { class: 'error', role: 'alert' }, 'Give the price, pick an estimate, or tick No charge.')); return price.focus(); }
      go.disabled = true;
      const r = await A.call('confirmCrewVisit', args);
      go.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      closeSheet(); toast('Confirmed: ' + v.title); reload();
    }, 'btn-primary', { id: 'cj-go' });
    openSheet('crewconfirm', 'form-sheet', el('h2', {}, 'Confirm: ' + v.title), el('p', { class: 'muted small' }, [v.client_name, v.address, dayWord(v.date)].filter(Boolean).join(' · ')),
      el('label', { for: 'cj-price' }, 'Price ($)'), price, el('label', { for: 'cj-est' }, 'Or attach to an estimate'), est,
      el('label', { class: 'check' }, nc, ' No charge'), out, el('div', { class: 'grid2' }, go, btn('Cancel', closeSheet, 'btn-ghost', { id: 'cj-cancel' })));
    price.focus();
    const r = await A.call('listAgreements', { client_id: v.client_id });
    if (!est.isConnected) return;
    const list = r.ok ? (r.data.agreements || []).filter(g => ['Draft', 'Sent', 'Viewed', 'Accepted', 'Signed', 'Active'].indexOf(g.status) >= 0) : [];
    fill(est, el('option', { value: '' }, list.length ? '—' : 'No estimates for this client'), list.map(g => el('option', { value: g.agreement_id }, (g.title || g.kind || 'Estimate') + ' · ' + g.status + ' · ' + g.agreement_id)));
    est.disabled = !list.length;
  }
  async function crewJobs() {
    if (!office()) return screen('Crew-created jobs', el('p', { class: 'muted' }, 'The office reviews these.'));
    screen('Crew-created jobs', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listCrewCreated', {}]], ([r]) => drawCrewJobs(r), { revalidate: true });
  }
  const reload = () => { A.forceFresh(); return crewJobs(); };
  function drawCrewJobs(r) {
    if (!r.ok) return screen('Crew-created jobs', errBox(r.error), btn('Try again', reload, 'btn-primary'));
    const rows = (r.data && r.data.visits) || [], owner = me().role === 'Owner';
    const row = v => {
      const out = el('div', { 'aria-live': 'polite' }), priced = v.priced === true;
      const ok = btn('Confirm', async () => {
        if (!priced) return confirmSheet(v);   // a price, an estimate or No charge is needed: the small sheet
        ok.disabled = true;
        const res = await A.call('confirmCrewVisit', { visit_id: v.visit_id });
        ok.disabled = false;
        if (!res.ok) return fill(out, errBox(res.error));
        toast('Confirmed: ' + v.title); reload();
      }, 'btn-primary', { 'data-confirm': v.visit_id, 'aria-label': 'Confirm: ' + v.title, hidden: !priced && !U.can('edit_prices') });   // pass 28: pricing needs Change prices
      return el('li', { class: 'card cj-row', 'data-vid': v.visit_id },
        el('div', { class: 'row between' }, el('strong', {}, v.title), el('span', { class: 'muted small' }, dayWord(v.date))),
        el('div', { class: 'muted small' }, [v.client_name, v.address].filter(Boolean).join(' · ')),
        el('div', { class: 'small' }, ['For ' + (v.assigned_name || (v.assigned_ids ? 'one person' : v.crew ? 'the ' + v.crew + ' crew' : 'the crew')), v.created_by_name ? 'added by ' + v.created_by_name : '',
          v.est_minutes ? 'about ' + v.est_minutes + ' min' : ''].filter(Boolean).join(' · ')),
        v.notes ? el('p', { class: 'muted small' }, v.notes) : null,
        el('p', { class: 'small muted cj-priced' }, priced ? 'Price set.' : 'No price yet: Confirm asks for one.'),
        el('div', { class: 'grid2' }, link('Open visit', '#/visit/' + encodeURIComponent(v.visit_id), 'btn btn-ghost'), ok), out);
    };
    screen('Crew-created jobs',
      el('p', { class: 'muted small', id: 'cj-help' }, 'Jobs a Tech+ added from their route, with no price. Open the visit to check it, give the price (or No charge), then Confirm.'),
      rows.length ? el('ul', { class: 'plain', id: 'cj-list' }, rows.map(row)) : el('p', { class: 'muted', id: 'cj-none' }, 'No crew-created jobs waiting.'),
      link('‹ Dashboard', '#/dashboard', 'btn btn-ghost'));
  }

  Object.assign(U, { crewAddJobButton, routePlacesSheet });
  Object.assign(U.officeScreens, { crewjobs: crewJobs });
})();

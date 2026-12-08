/* property.js — Property intelligence (1.9.0, UI_NOTES "Property analysis / measurement"). Owner/Office only.
 *   Measure (#/measure/<property_id>)  full-screen satellite map (Maps JS API with WWH.MAPS_KEY; "Maps key not set" without one). Tap the
 *       map to add corners, Finish shape; kind picker Turf / Bed / Hardscape; drag the corner handles to edit; tap a shape to select it
 *       (change its kind, delete it); tree counter; live sq ft per kind and totals; Save -> saveMeasurement (the server recomputes the areas
 *       with the same module, docs/propcalc.js). Saved shapes load back and stay editable. Google retired the Drawing Library in May 2026,
 *       so drawing is done here with plain google.maps.Polygon (editable) and map clicks; only the core map is loaded.
 *   Property page section: measurement card (source badge Manual / Parcel / AI / Import, date, who, parcel info), "Estimate from parcel" /
 *       "Reset to parcel estimate", AI analysis card + "Analyze with AI" (Owner, only when it is switched on), Calculators (mulch yards and
 *       cost at a chosen depth, sod, mow tier) with "Add suggested lines to a new estimate".
 *   Estimate editor: "Suggested from measurements" chips (a tap adds the line).
 *   Settings: Property intelligence block (parcel service, field names, nightly run, AI switch, keys present (never the keys), Backfill
 *       agreements with a dry run first).
 * Registers itself on window.WWHApp.propIntel; owner.js calls it. */
(function () {
  'use strict';
  const U = window.WWHApp, PC = window.WWHPropCalc;
  const { A, CFG, el, btn, link, toast, screen, addr, errMsg, money, kv, fmtWhen } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const isOwner = () => U.me().role === 'Owner';
  const sqft = n => (n === null || n === undefined || n === '' || !isFinite(Number(n)) ? '—' : Math.round(Number(n)).toLocaleString('en-US') + ' sq ft');
  const KINDS = ['Turf', 'Bed', 'Hardscape'];
  const KIND_LABEL = { Turf: 'Turf', Bed: 'Beds', Hardscape: 'Hardscape' };
  const KIND_COLOR = { Turf: '#4caf50', Bed: '#c47a2c', Hardscape: '#9aa5b1' };
  const SRC_LABEL = { Manual: 'Measured', Parcel: 'Parcel estimate', AI: 'AI estimate', Import: 'Imported', '': 'Not measured' };
  const srcBadge = s => el('span', { class: 'srcbadge src-' + (s || 'none') }, SRC_LABEL[s || ''] || s);

  /* ======================= Google Maps loader ======================= */

  let mapsP = null;
  function loadMaps() {
    if (window.google && google.maps && google.maps.Map) return Promise.resolve(google.maps);
    if (!CFG.MAPS_KEY) return Promise.reject(new Error('Maps key not set (config.js MAPS_KEY)'));
    if (mapsP) return mapsP;
    mapsP = new Promise((ok, fail) => {
      const t = setTimeout(() => { mapsP = null; fail(new Error('Google Maps did not load. Check the connection and try again.')); }, 20000);
      window.__wwhMapsReady = () => { clearTimeout(t); ok(google.maps); };
      window.gm_authFailure = () => toast('Google Maps refused the key (API not enabled, or the referrer restriction)');
      const s = document.createElement('script');
      s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(CFG.MAPS_KEY) + '&v=weekly&loading=async&callback=__wwhMapsReady';
      s.async = true;
      s.onerror = () => { clearTimeout(t); mapsP = null; fail(new Error('Google Maps did not load. Check the connection and try again.')); };
      document.head.append(s);
    });
    return mapsP;
  }

  /* ======================= Measure screen ======================= */

  let overlay = null;
  function closeOverlay() { if (overlay) { overlay.remove(); overlay = null; document.body.classList.remove('measuring'); } }
  window.addEventListener('hashchange', () => { if (!/^#\/measure\//.test(location.hash)) closeOverlay(); });

  const ringOf = path => path.getArray().map(ll => [ll.lng(), ll.lat()]);
  const geoOf = path => { const r = ringOf(path); return { type: 'Polygon', coordinates: [r.concat([r[0]])] }; };

  async function measure(args) {
    const id = args[0] || '';
    closeOverlay();
    screen('Measure', el('p', { class: 'muted' }, 'Loading…'));
    const back = '#/property/' + encodeURIComponent(id);
    const [r, rp] = await Promise.all([A.call('getPropertyIntel', { property_id: id }), A.call('getProperty', { property_id: id })]);
    if (!r.ok) return screen('Measure', errBox(r.error), link('‹ Property', back, 'btn btn-ghost'));
    const p = rp.ok ? rp.data.property : { property_id: id };
    let maps;
    try { maps = await loadMaps(); } catch (e) {
      return screen('Measure', el('p', { class: 'error', role: 'alert', id: 'maps-missing' }, e.message), link('‹ Property', back, 'btn btn-ghost'));
    }
    drawMeasure(maps, r.data, p, back);
  }

  function drawMeasure(maps, d, p, back) {
    const shapes = [];        // {kind, poly}
    let kind = 'Turf', drawing = null, selected = null, trees = Number(d.measure.tree_count) || 0, dirty = false;
    const center = d.lat !== null && d.lng !== null ? { lat: d.lat, lng: d.lng } : { lat: 33.2148, lng: -97.1331 };
    const mapDiv = el('div', { class: 'measure-map', id: 'measure-map', role: 'application', 'aria-label': 'Satellite map. Tap to add corners of a shape.' });
    const totalsBox = el('div', { class: 'measure-totals', id: 'measure-totals', 'aria-live': 'polite' });
    const hint = el('p', { class: 'measure-hint', id: 'measure-hint' });
    const kindSeg = el('div', { class: 'seg seg3 kindseg', role: 'group', 'aria-label': 'Shape kind' });
    const treeOut = el('span', { id: 'tree-count', class: 'tree-n', 'aria-live': 'polite' });
    const finishB = btn('Finish shape', () => finish(), 'btn-primary btn-sm', { id: 'm-finish' });
    const undoB = btn('Undo corner', () => { if (drawing && drawing.getPath().getLength()) { drawing.getPath().pop(); update(); } }, 'btn-ghost btn-sm', { id: 'm-undo' });
    const delB = btn('Delete shape', () => removeSelected(), 'btn-ghost btn-sm', { id: 'm-delete' });
    const saveB = btn('Save', () => save(), 'btn-sage', { id: 'm-save' });
    const closeB = btn('Close', () => { if (dirty && !confirm('Leave without saving the shapes?')) return; location.hash = back; }, 'btn-ghost', { id: 'm-close' });
    const msg = el('div', { 'aria-live': 'polite' });

    const map = new maps.Map(mapDiv, { center, zoom: d.lat !== null ? 20 : 13, mapTypeId: 'satellite', tilt: 0, heading: 0, gestureHandling: 'greedy', clickableIcons: false,
      streetViewControl: false, fullscreenControl: false, mapTypeControl: false, rotateControl: false, keyboardShortcuts: true });

    const style = (k, sel) => ({ strokeColor: KIND_COLOR[k], strokeOpacity: 1, strokeWeight: sel ? 4 : 2, fillColor: KIND_COLOR[k], fillOpacity: sel ? 0.45 : 0.3 });
    function watch(poly) { const pth = poly.getPath(); ['set_at', 'insert_at', 'remove_at'].forEach(ev => maps.event.addListener(pth, ev, () => { dirty = true; update(); })); }
    function addShape(k, path) {
      const poly = new maps.Polygon(Object.assign({ map, paths: path, editable: true, clickable: true, zIndex: k === 'Turf' ? 1 : 2 }, style(k)));
      const s = { kind: k, poly };
      maps.event.addListener(poly, 'click', () => select(s));
      watch(poly);
      shapes.push(s);
      return s;
    }
    function select(s) {
      if (drawing) return;
      selected = selected === s ? null : s;
      shapes.forEach(x => x.poly.setOptions(style(x.kind, x === selected)));
      if (selected) { kind = selected.kind; drawKinds(); }
      update();
    }
    function removeSelected() {
      if (!selected) return;
      selected.poly.setMap(null);
      shapes.splice(shapes.indexOf(selected), 1);
      selected = null; dirty = true; update();
    }
    function startDrawing() {
      drawing = new maps.Polygon(Object.assign({ map, paths: [], editable: true, clickable: false, zIndex: 3 }, style(kind, true)));
      watch(drawing);
      shapes.forEach(x => x.poly.setOptions({ clickable: false }));
    }
    function finish() {
      if (!drawing) return;
      const pth = drawing.getPath();
      if (pth.getLength() < 3) { toast('A shape needs at least 3 corners'); return; }
      const pts = pth.getArray().slice();
      drawing.setMap(null); drawing = null;
      addShape(kind, pts);
      shapes.forEach(x => x.poly.setOptions({ clickable: true }));
      dirty = true; update();
    }
    maps.event.addListener(map, 'click', e => {
      if (!e || !e.latLng) return;
      if (selected) { select(selected); return; }   // a tap off the selected shape just deselects
      if (!drawing) startDrawing();
      drawing.getPath().push(e.latLng);
      dirty = true; update();
    });
    function drawKinds() {
      fill(kindSeg, KINDS.map(k => btn(KIND_LABEL[k], () => {
        kind = k;
        if (selected) { selected.kind = k; selected.poly.setOptions(style(k, true)); dirty = true; }
        if (drawing) drawing.setOptions(style(k, true));
        drawKinds(); update();
      }, 'btn-sm btn-toggle kind-' + k, { 'aria-pressed': String(kind === k), id: 'kind-' + k })));
    }
    function totals() {
      const t = { Turf: 0, Bed: 0, Hardscape: 0 };
      shapes.forEach(s => { t[s.kind] += PC.polygonSqft(geoOf(s.poly.getPath())); });
      return t;
    }
    function update() {
      const t = totals(), n = drawing ? drawing.getPath().getLength() : 0;
      fill(totalsBox, KINDS.map(k => el('div', { class: 'mt-row' }, el('span', { class: 'swatch', style: 'background:' + KIND_COLOR[k] }), el('span', {}, KIND_LABEL[k]),
        el('strong', { id: 'total-' + k }, sqft(t[k])), el('span', { class: 'muted small' }, shapes.filter(s => s.kind === k).length + ' shape(s)'))),
        el('div', { class: 'mt-row' }, el('span', { class: 'swatch swatch-tree' }), el('span', {}, 'Trees'), el('strong', {}, String(trees)), el('span', {})));
      hint.textContent = drawing ? (n < 3 ? 'Drawing ' + KIND_LABEL[kind].toLowerCase() + ': tap ' + (3 - n) + ' more corner' + (3 - n === 1 ? '' : 's') + '.' : n + ' corners. Tap Finish shape, or keep adding corners.')
        : selected ? KIND_LABEL[selected.kind] + ' shape selected (' + sqft(PC.polygonSqft(geoOf(selected.poly.getPath()))) + '). Drag its corners, change its kind, or delete it.'
          : 'Pick a kind, then tap the map at each corner of the area.';
      finishB.disabled = !drawing || n < 3; undoB.disabled = !drawing || !n; delB.disabled = !selected;
      saveB.disabled = !shapes.length || !!drawing;
      treeOut.textContent = String(trees);
    }
    // saved shapes come back editable
    ((d.shapes && d.shapes.features) || []).forEach(f => {
      const ring = (f.geometry && f.geometry.coordinates && f.geometry.coordinates[0]) || [];
      const pts = ring.slice(0, ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? -1 : undefined).map(q => new maps.LatLng(q[1], q[0]));
      if (pts.length >= 3 && KINDS.indexOf(f.properties && f.properties.kind) >= 0) addShape(f.properties.kind, pts);
    });
    async function save() {
      if (drawing) { toast('Finish or undo the shape you are drawing first'); return; }
      saveB.disabled = true;
      const res = await A.call('saveMeasurement', { property_id: d.property_id, tree_count: trees, shapes: shapes.map(s => ({ kind: s.kind, geojson: geoOf(s.poly.getPath()) })) });
      saveB.disabled = false;
      if (!res.ok) return fill(msg, errBox(res.error));
      dirty = false;
      toast('Saved: turf ' + sqft(res.data.areas.Turf) + ', beds ' + sqft(res.data.areas.Bed));
      location.hash = back;
    }
    const treeBtns = el('div', { class: 'tree-ctl', role: 'group', 'aria-label': 'Tree count' }, el('span', { class: 'muted small' }, 'Trees'),
      btn('−', () => { trees = Math.max(0, trees - 1); dirty = true; update(); }, 'btn-ghost btn-sm', { 'aria-label': 'One tree less', id: 'tree-minus' }), treeOut,
      btn('+', () => { trees = Math.min(1000, trees + 1); dirty = true; update(); }, 'btn-ghost btn-sm', { 'aria-label': 'One tree more', id: 'tree-plus' }));
    overlay = el('div', { class: 'measure-full', id: 'measure', role: 'dialog', 'aria-label': 'Measure ' + (addr(p) || d.property_id) },
      el('div', { class: 'measure-top' }, el('strong', { class: 'measure-title' }, 'Measure · ' + (addr(p) || d.property_id)), saveB, closeB),
      mapDiv,
      el('div', { class: 'measure-panel' }, kindSeg, hint, el('div', { class: 'measure-tools' }, finishB, undoB, delB, treeBtns), totalsBox, msg));
    document.body.append(overlay);
    document.body.classList.add('measuring');
    screen('Measure', el('p', { class: 'muted' }, 'Measuring ' + (addr(p) || d.property_id) + '.'), link('‹ Property', back, 'btn btn-ghost'));
    drawKinds(); update();
    closeB.focus();
  }

  /* ======================= property page section ======================= */

  // pass 22: "County parcel lookup failed: <why>" on the measurement card (the Estimate tap, or the last lookup the server kept: parcel.last_error)
  const parcelErr = (e, at) => el('p', { class: 'error small', role: 'alert', id: 'parcel-error' }, 'County parcel lookup failed' + (at ? ' (' + fmtWhen(at) + ')' : '') + ': ' + errMsg(e) +
    (/PARCEL_SERVICE_URL|not JSON|HTML/i.test(errMsg(e)) ? '' : '. Check the parcel service in Settings → Property intelligence.'));
  function measureCard(d, reload) {
    const m = d.measure, src = m.source, pl = d.parcel || {};
    const perr = el('div', { id: 'parcel-error-box' }, pl.last_error ? parcelErr({ message: String(pl.last_error) }, pl.last_error_at || '') : null);
    const reset = btn(src === 'Parcel' || !src ? 'Estimate from parcel' : 'Reset to parcel estimate', async () => {
      const replacing = src && src !== 'Parcel';
      if (replacing && !confirm('Replace the ' + (SRC_LABEL[src] || src).toLowerCase() + ' numbers with the county parcel estimate? The drawn shapes, beds and hardscape are cleared.')) return;
      reset.disabled = true;
      fill(perr);
      const res = await A.call('estimateProperty', { property_id: d.property_id, reset: !!replacing });
      reset.disabled = false;
      // pass 22 (BUILD_BRIEF_PASS22 Part 1): a county answer that is not JSON or is an error JSON is shown ON the card, not only a passing toast
      if (!res.ok) return fill(perr, parcelErr(res.error.message ? res.error : { message: errMsg(res.error) }, ''));
      toast('Parcel estimate: turf ' + sqft(res.data.result.turf_sqft)); reload(res.data.intel);
    }, 'btn-ghost', { id: 'parcel-estimate', disabled: !d.parcel.service || undefined });
    return [el('h2', {}, 'Measurements'), el('div', { class: 'card', id: 'measure-card' },
      el('div', { class: 'row between' }, srcBadge(src), m.measured_at ? el('span', { class: 'muted small' }, fmtWhen(m.measured_at) + (m.measure_by ? ' · ' + m.measure_by : '')) : null),
      kv('Turf', sqft(m.turf_sqft)), kv('Beds', sqft(m.bed_sqft)), kv('Hardscape', sqft(m.hardscape_sqft)), kv('Trees', m.tree_count === null ? '—' : String(m.tree_count)),
      kv('Lot (parcel)', sqft(m.lot_sqft)), kv('Building (parcel)', sqft(m.building_sqft)), m.parcel_id ? kv('Parcel id', m.parcel_id) : null,
      m.note ? el('p', { class: 'muted small', id: 'measure-note' }, m.note) : null, perr),
      el('div', { class: 'grid2' }, link('Measure on map', '#/measure/' + encodeURIComponent(d.property_id), 'btn btn-primary', ), reset)];
  }

  function aiCard(d, reload) {
    const ai = d.ai, a = ai.analysis;
    const go = ai.available && ai.maps_key ? btn(a ? 'Analyze again with AI' : 'Analyze with AI', async () => {
      if (!confirm('Send the satellite image of this property to the AI? It counts toward the monthly AI cap.')) return;
      go.disabled = true; go.textContent = 'Analyzing…';
      const res = await A.call('aiAnalyzeProperty', { property_id: d.property_id });
      go.disabled = false; go.textContent = 'Analyze with AI';
      if (!res.ok) return toast(errMsg(res.error));
      toast(res.data.wrote.length ? 'AI analysis saved (filled ' + res.data.wrote.join(', ') + ')' : 'AI analysis saved (your measurements kept)'); reload(res.data.intel);
    }, 'btn-sage', { id: 'ai-analyze' }) : null;
    if (!a && !go && !(ai.available && !ai.maps_key)) return null;
    const pct = v => (v === undefined || v === null ? '—' : v + '%');
    return [el('h2', {}, 'AI analysis'), el('div', { class: 'card', id: 'ai-card' },
      a ? [el('div', { class: 'row between' }, srcBadge('AI'), el('span', { class: 'muted small' }, (a.confidence || ai.confidence) + ' confidence' + (a.at ? ' · ' + fmtWhen(a.at) : ''))),
        kv('Lawn', pct(a.lawn_pct)), kv('Beds', pct(a.bed_pct)), kv('Hardscape', pct(a.hardscape_pct)), kv('Trees', String(a.tree_count)), kv('Canopy', pct(a.canopy_pct)),
        kv('Pool', a.pool ? 'yes' : 'no'), kv('Fence', a.fence ? 'yes' : 'no'), a.access_notes ? el('p', { class: 'small' }, 'Access: ', a.access_notes) : null,
        el('p', { class: 'muted small' }, 'AI numbers never replace measured (Manual) ones.')] : el('p', { class: 'muted' }, 'No AI analysis yet.'),
      ai.available && !ai.maps_key ? el('p', { class: 'muted small', id: 'ai-nokey' }, 'Server Maps key not set (Script Property MAPS_SERVER_KEY), so the AI cannot get the satellite image.') : null,
      go)];
  }

  function calcCard(d) {
    const c = d.calc, m = d.measure, cfg = c.cfg || {};
    const depth = el('input', { id: 'calc-depth', type: 'number', min: '1', max: '12', step: '0.5', inputmode: 'decimal', value: String(c.mulch_depth_in || 3), 'aria-describedby': 'calc-mulch' });
    const mulchOut = el('p', { id: 'calc-mulch', 'aria-live': 'polite' });
    const drawMulch = () => {
      const yd = PC.mulchYards(m.bed_sqft, Number(depth.value)), price = Number(c.mulch_price_cents) || 0;
      mulchOut.textContent = m.bed_sqft ? yd + ' cu yd' + (price ? ' · ' + money(Math.round(yd * price)) + ' at ' + money(price) + '/yd' : '') : 'Measure the beds to get mulch yards.';
    };
    depth.addEventListener('input', drawMulch); drawMulch();
    const picks = c.suggested.map((l, i) => ({ l, on: l.key === 'mow-weekly' }));
    const pickBox = el('div', { class: 'sugg-picks' }, picks.map((x, i) => el('label', { class: 'check-mini', for: 'sugg-' + i },
      el('input', { type: 'checkbox', id: 'sugg-' + i, checked: x.on || false, onchange: e => { x.on = e.target.checked; } }),
      el('span', {}, x.l.name + (x.l.qty !== 1 ? ' × ' + x.l.qty.toLocaleString('en-US') : '') + ' · ' + money(x.l.price_cents) + (x.l.cadence && x.l.cadence !== 'once' ? ' ' + x.l.cadence : ''),
        el('span', { class: 'muted small block' }, x.l.why)))));
    const addB = btn('Add suggested lines to a new estimate', async () => {
      const lines = picks.filter(x => x.on).map(x => ({ item_id: x.l.item_id, name: x.l.name, qty: x.l.qty, price_cents: x.l.price_cents, cadence: x.l.cadence }));
      if (!lines.length) return toast('Tick at least one line');
      const recurring = lines.some(l => /weekly|monthly/.test(l.cadence || ''));
      addB.disabled = true;
      const pr = await A.call('getProperty', { property_id: d.property_id });
      const cid = pr.ok && pr.data.client ? pr.data.client.client_id : '';
      const res = cid ? await A.call('createAgreement', { client_id: cid, property_id: d.property_id, kind: recurring ? 'Recurring' : 'OneOff', lines }) : pr;
      addB.disabled = false;
      if (!res.ok) return toast(errMsg(res.error));
      location.hash = '#/estimate/' + encodeURIComponent(res.data.agreement.agreement_id);
    }, 'btn-primary', { id: 'calc-add-lines', disabled: !picks.length || undefined });
    const t = c.tier;
    return [el('h2', {}, 'Calculators'), el('div', { class: 'card', id: 'calc-card' },
      el('div', { class: 'grid2 tight' }, el('div', {}, el('label', { for: 'calc-depth' }, 'Mulch depth (inches)'), depth), el('div', {}, el('strong', {}, 'Mulch'), mulchOut)),
      kv('Sod (turf + ' + ((cfg.sod_waste_bp === undefined ? 500 : cfg.sod_waste_bp) / 100) + '%)', c.sod_sqft ? c.sod_sqft.toLocaleString('en-US') + ' sq ft' + (c.sod_cost_cents ? ' · ' + money(c.sod_cost_cents) : ' (no sod price set)') : '—'),
      kv('Mow tier', t ? t.code + ' (' + t.min.toLocaleString('en-US') + (t.max === null ? '+' : '–' + t.max.toLocaleString('en-US')) + ' sq ft)' : 'needs a turf number'),
      picks.length ? [el('h3', { class: 'small-h' }, 'Suggested from measurements'), pickBox, addB] : el('p', { class: 'muted small' }, 'No suggestions until the property has a turf or bed number.'))];
  }

  /** Fills box with the measurement, AI and calculator cards for one property (the property page calls this). */
  function section(box, propertyId) {
    fill(box, el('p', { class: 'muted' }, 'Loading measurements…'));
    const draw = d => fill(box, measureCard(d, draw), aiCard(d, draw), calcCard(d));
    return U.swr([['getPropertyIntel', { property_id: propertyId }]], ([r]) => (r.ok ? draw(r.data) : fill(box, errBox(r.error))));
  }

  /** Estimate editor: chips from the property's measurements; onAdd(line) adds it to the editor. */
  function chips(propertyId, onAdd) {
    const box = el('div', { class: 'recbox', id: 'sugg-chips', 'aria-live': 'polite' });
    if (!propertyId) return box;
    A.call('getPropertyIntel', { property_id: propertyId }).then(r => {
      if (!r.ok || !r.data.calc.suggested.length) return fill(box);
      fill(box, el('p', { class: 'reclabel' }, 'Suggested from measurements'),
        el('div', { class: 'chips', role: 'group', 'aria-label': 'Suggested lines' }, r.data.calc.suggested.map(l => btn('+ ' + l.name + (l.qty !== 1 ? ' × ' + l.qty.toLocaleString('en-US') : '') + ' · ' + money(l.price_cents), e => {
          onAdd({ item_id: l.item_id, name: l.name, qty: l.qty, price_cents: l.price_cents, taxable: false, cadence: l.cadence === 'once' ? 'once' : (l.cadence || ''), inclusion: 'Included' });
          e.currentTarget.disabled = true; toast('Added: ' + l.name);
        }, 'btn-sm btn-ghost suggchip', { title: l.why, 'data-key': l.key }))),
        el('p', { class: 'muted small' }, srcBadge(r.data.measure.source), ' ', r.data.measure.turf_sqft ? 'turf ' + sqft(r.data.measure.turf_sqft) : ''));
    });
    return box;
  }

  /* ======================= Settings block ======================= */

  function settingsBlock(st0) {
    if (!st0) return null;
    const wrap = el('section', { id: 'propintel' }), out = el('div', { id: 'backfill-out', 'aria-live': 'polite' });
    // the switch redraws this block from its own answer (the Settings screen copy is cached for a minute)
    const draw = st => fill(wrap, blockOf(st, out, draw));
    draw(st0);
    return wrap;
  }
  function blockOf(st, out, redraw) {
    const aiT = btn('AI property analysis: ' + (st.ai_property ? 'ON' : 'off'), async () => {
      if (!confirm('Turn AI property analysis ' + (st.ai_property ? 'off' : 'ON') + '?')) return;
      const res = await A.call('setAiPropertySwitch', { value: !st.ai_property });
      if (!res.ok) return toast(errMsg(res.error));
      toast('AI property analysis ' + (res.data.ai_property ? 'on' : 'off')); redraw(res.data);
    }, st.ai_property ? 'btn-amber' : 'btn-ghost', { id: 'sw-ai-property', 'aria-pressed': String(!!st.ai_property) });
    const dry = btn('Backfill agreements (dry run)', async () => {
      dry.disabled = true; fill(out, el('p', { class: 'muted' }, 'Checking the imported rules…'));
      const res = await A.call('backfillAgreements', { dry: true });
      dry.disabled = false;
      if (!res.ok) return fill(out, errBox(res.error));
      const r = res.data;
      const runB = btn('Create ' + (r.agreements_created + r.agreements_extended) + ' agreement(s) now', async () => {
        if (!confirm('Create the agreements and link ' + r.rules_to_link + ' rule(s)? Their recurring invoices stop being "custom pricing".')) return;
        runB.disabled = true;
        const real = await A.call('backfillAgreements', { dry: false });
        if (!real.ok) return fill(out, errBox(real.error));
        const x = real.data;
        fill(out, el('p', { id: 'backfill-done' }, el('strong', {}, 'Done: '), x.agreements_created + ' created, ' + x.agreements_extended + ' extended, ' + x.rules_linked + ' rule(s) linked.' +
          (x.done ? '' : ' Time ran out: run it again to finish (it continues where it stopped).')));
      }, 'btn-primary', { id: 'backfill-run', disabled: !(r.agreements_created + r.agreements_extended) || undefined });
      fill(out, el('div', { class: 'card', id: 'backfill-dry' }, kv('Clients', String(r.clients)), kv('New agreements', String(r.agreements_created)), kv('Added to existing', String(r.agreements_extended)),
        kv('Lines (one per rule)', String(r.lines)), r.skipped.length ? kv('Rules skipped', String(r.skipped.length)) : null,
        r.warnings.length ? el('details', {}, el('summary', {}, r.warnings.length + ' warning(s)'), el('ul', { class: 'plain small' }, r.warnings.slice(0, 60).map(w => el('li', {}, w)))) : null,
        r.detail.length ? el('details', {}, el('summary', {}, 'Per client'), el('ul', { class: 'plain small' }, r.detail.slice(0, 60).map(c => el('li', {}, c.name + ' (' + c.client_id + '): ' +
          c.lines.map(l => (l.item_id || 'no item') + ' ' + money(l.price_cents) + ' ' + l.cadence).join('; '))))) : null,
        r.agreements_created + r.agreements_extended ? runB : el('p', { class: 'muted' }, 'Nothing to do: every active rule already has an agreement.')));
    }, 'btn-ghost', { id: 'backfill-dry-btn' });
    const f = st.fields || {};
    return [el('h2', {}, 'Property intelligence'), el('div', { class: 'card', id: 'propintel-panel' },
      kv('Parcel service', st.parcel_service ? 'on' : 'off (PARCEL_SERVICE_URL blank)'),
      kv('Parcel fields', [f.area ? 'area ' + f.area + (f.unit ? ' (' + f.unit + ')' : '') : 'area: polygon', f.id ? 'id ' + f.id : '', f.building ? 'building ' + f.building : 'building: default'].filter(Boolean).join(' · ')),
      kv('Nightly estimate', st.nightly.status + (st.nightly.last_ok ? ' · ' + fmtWhen(st.nightly.last_ok) : '')), kv('Properties without turf', String(st.unmeasured)),
      kv('Anthropic key', st.anthropic_key ? 'present' : 'not set'), kv('Server Maps key', st.maps_server_key ? 'present' : 'not set'),
      kv('AI analysis', st.ai_ready ? 'ready' : 'off' + (st.ai_why ? ' (' + st.ai_why + ')' : ''))),
      aiT, el('p', { class: 'muted small' }, 'Imported Yardbook rules have no agreement, so their visits are billed as custom pricing (always held). The backfill makes one accepted agreement per client from their active rules.'),
      dry, out];
  }

  U.propIntel = { section, chips, settingsBlock, loadMaps };
  Object.assign(U.officeScreens, { measure });
})();

/* propcalc.js — Wright Way Hub property intelligence math (1.9.0). Pure functions, no DOM, no network, no clock.
 * THE ONE IMPLEMENTATION: the PWA loads this file, Node tests require() it, and apps-script/PropCalc.gs is a generated
 * copy (tools/gen_propcalc.js; `node tools/gen_propcalc.js --check` fails when the copy is out of date). Edit here only.
 *   Areas      ringM2 / polygonSqft (geodesic, the same spherical-excess formula as google.maps.geometry.spherical.computeArea,
 *              radius 6,378,137 m), esriRingsSqft (ArcGIS rings in lat/lng), planarSqft (shoelace on projected feet).
 *   Estimates  turfEstimate (lot - building - driveway allowance) x factor, +/-25%.
 *   Calculators mulchYards, sodSqft, parseTierBreaks / tierFor / tierItems (mow tier from turf sq ft), suggestLines.
 *   Map        staticZoom (a zoom that fits a lot in a 640 px Static Maps image).
 * Coordinates are GeoJSON order: [lng, lat]. Results in square feet are whole numbers. */
(function (root) {
  'use strict';
  const R = 6378137;                    // metres (WGS84 equatorial radius, as Google's geometry library uses)
  const SQFT_PER_M2 = 10.763910416709722;
  const SQFT_PER_ACRE = 43560;
  const KINDS = ['Turf', 'Bed', 'Hardscape'];
  const rad = d => d * Math.PI / 180;
  const num = v => (v === '' || v === null || v === undefined ? NaN : Number(v));

  // Signed area of the spherical triangle (pole, a, b), Google's polarTriangleArea with tan((pi/2 - lat)/2) inputs.
  function polarTriangle(tan1, lng1, tan2, lng2) {
    const d = lng1 - lng2, t = tan1 * tan2;
    return 2 * Math.atan2(t * Math.sin(d), 1 + t * Math.cos(d));
  }

  /** Signed area in m2 of one closed or open ring [[lng, lat], ...] (sign = orientation; callers take abs). */
  function ringM2(ring) {
    const pts = (ring || []).filter(p => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]));
    if (pts.length < 3) return 0;
    let total = 0, prev = pts[pts.length - 1];
    let prevTan = Math.tan((Math.PI / 2 - rad(prev[1])) / 2), prevLng = rad(prev[0]);
    pts.forEach(p => {
      const tan = Math.tan((Math.PI / 2 - rad(p[1])) / 2), lng = rad(p[0]);
      total += polarTriangle(tan, lng, prevTan, prevLng);
      prevTan = tan; prevLng = lng;
    });
    return total * R * R;
  }

  const m2ToSqft = m2 => Math.round(Math.abs(m2) * SQFT_PER_M2);

  /** GeoJSON Polygon / MultiPolygon / Feature -> sq ft (outer ring minus holes). Anything else -> 0. */
  function polygonSqft(g) {
    if (!g || typeof g !== 'object') return 0;
    if (g.type === 'Feature') return polygonSqft(g.geometry);
    const poly = rings => { if (!Array.isArray(rings) || !rings.length) return 0;
      return Math.max(0, Math.abs(ringM2(rings[0])) - rings.slice(1).reduce((t, h) => t + Math.abs(ringM2(h)), 0)); };
    if (g.type === 'Polygon') return m2ToSqft(poly(g.coordinates));
    if (g.type === 'MultiPolygon') return m2ToSqft((g.coordinates || []).reduce((t, p) => t + poly(p), 0));
    return 0;
  }

  /** ArcGIS polygon rings in lat/lng (outer rings clockwise, holes counter-clockwise): |sum of signed areas|. */
  function esriRingsSqft(rings) {
    return m2ToSqft((rings || []).reduce((t, r) => t + ringM2(r), 0));
  }

  /** Shoelace on projected coordinates; unitToFt = 1 for State Plane feet, 3.28084 for metres. Signed rings summed like esri. */
  function planarSqft(rings, unitToFt) {
    const f = unitToFt || 1;
    const a = (rings || []).reduce((t, r) => {
      let s = 0;
      for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; s += p[0] * q[1] - q[0] * p[1]; }
      return t + s / 2;
    }, 0);
    return Math.round(Math.abs(a) * f * f);
  }

  /** '' when the shape is a usable polygon, else the reason (kind Turf/Bed/Hardscape, 3..maxPts points, lat/lng in range). */
  function shapeProblem(s, maxPts) {
    if (!s || KINDS.indexOf(s.kind) < 0) return 'kind must be Turf, Bed or Hardscape';
    const g = s.geojson && s.geojson.type === 'Feature' ? s.geojson.geometry : s.geojson;
    if (!g || g.type !== 'Polygon' || !Array.isArray(g.coordinates) || !Array.isArray(g.coordinates[0])) return 'geojson must be a Polygon';
    const ring = g.coordinates[0];
    if (ring.length < 3) return 'a shape needs at least 3 points';
    if (ring.length > (maxPts || 2000)) return 'a shape has more than ' + (maxPts || 2000) + ' points';
    const bad = g.coordinates.some(r => !Array.isArray(r) || r.some(p => !Array.isArray(p) || !(Math.abs(num(p[0])) <= 180) || !(Math.abs(num(p[1])) <= 90)));
    return bad ? 'coordinates must be [lng, lat] numbers' : '';
  }

  /** [{kind, geojson}] -> {Turf, Bed, Hardscape} sq ft totals and each shape's own sq ft. */
  function shapeTotals(shapes) {
    const t = { Turf: 0, Bed: 0, Hardscape: 0 }, each = [];
    (shapes || []).forEach(s => { const a = KINDS.indexOf(s && s.kind) >= 0 ? polygonSqft(s.geojson) : 0; if (a) t[s.kind] += a; each.push(a); });
    return { totals: t, each: each };
  }

  /** Turf estimate from the parcel: max(0, (lot - building - allowance) x factorBp / 10000), with a +/-25% range. */
  function turfEstimate(o) {
    const lot = num(o.lot_sqft), b = num(o.building_sqft) || 0, al = isFinite(num(o.allowance_sqft)) ? num(o.allowance_sqft) : 800;
    const f = isFinite(num(o.factor_bp)) ? num(o.factor_bp) : 9000;
    if (!(lot > 0)) return null;
    const turf = Math.max(0, Math.round((lot - b - al) * f / 10000));
    return { turf_sqft: turf, low_sqft: Math.round(turf * 0.75), high_sqft: Math.round(turf * 1.25) };
  }

  /** Cubic yards of mulch for bedSqft at depthIn inches, rounded UP to the half yard (what a supplier sells). */
  function mulchYards(bedSqft, depthIn) {
    const b = num(bedSqft), d = isFinite(num(depthIn)) ? num(depthIn) : 3;
    if (!(b > 0) || !(d > 0)) return 0;
    return Math.ceil(b * d / 12 / 27 * 2 - 1e-9) / 2;
  }

  /** Sod to order for turfSqft plus wasteBp (500 = 5%), whole sq ft rounded up. */
  function sodSqft(turfSqft, wasteBp) {
    const t = num(turfSqft), w = isFinite(num(wasteBp)) ? num(wasteBp) : 500;
    return t > 0 ? Math.ceil(t * (1 + w / 10000) - 1e-9) : 0;
  }

  /** "0:3000:MOW-S,3000:5500:MOW-ST,...,25000::MOW-OV" -> [{min, max (null = no top), code}] sorted by min. Bad parts are skipped. */
  function parseTierBreaks(s) {
    return String(s || '').split(',').map(x => x.trim()).filter(Boolean).map(x => {
      const p = x.split(':').map(y => y.trim());
      if (p.length < 3 || !p[2] || !isFinite(num(p[0]))) return null;
      return { min: num(p[0]), max: p[1] === '' ? null : num(p[1]), code: p[2] };
    }).filter(b => b && (b.max === null || isFinite(b.max))).sort((a, b) => a.min - b.min);
  }

  /** The tier whose [min, max) holds turfSqft, or null (blank / 0 turf, or no break fits). */
  function tierFor(turfSqft, breaks) {
    const t = num(turfSqft);
    if (!(t > 0)) return null;
    return (breaks || []).find(b => t >= b.min && (b.max === null || t < b.max)) || null;
  }

  /** Catalog ids for a tier code: the code itself when the catalog has it (weekly only), else code-CW / code-CB. */
  function tierItems(code, has) {
    if (!code) return { weekly: '', biweekly: '' };
    if (has && has(code)) return { weekly: code, biweekly: has(code + '-CB') ? code + '-CB' : '' };
    return { weekly: code + '-CW', biweekly: code + '-CB' };
  }

  /** A zoom (17..21) at which the lot fits in a 640 px Static Maps image at latitude lat (lot assumed square, 25% margin). */
  function staticZoom(lotSqft, lat) {
    const side = Math.sqrt(Math.max(num(lotSqft) || 10000, 100) / SQFT_PER_M2) * 1.6;   // metres incl. margin and the diagonal
    const mpp = side / 640, z = Math.log2(156543.03392 * Math.cos(rad(num(lat) || 33)) / mpp);
    return Math.max(17, Math.min(21, Math.floor(z)));
  }

  /**
   * Suggested estimate lines from a property's measurements. m = {turf_sqft, bed_sqft}; cfg = {breaks, mulch_depth_in, mulch_item_id,
   * mulch_yd_price_cents, sod_price_per_sqft_cents, sod_waste_bp}; item(id) -> {item_id, name, price_cents, cadence} | null (the caller
   * prices it: the server with property overrides, the mock with its catalog). Returns [{key, item_id, name, qty, price_cents, cadence, why}].
   */
  function suggestLines(m, cfg, item) {
    const out = [], turf = num(m.turf_sqft), bed = num(m.bed_sqft), c = cfg || {};
    const tier = tierFor(turf, c.breaks || []);
    if (tier) {
      const ids = tierItems(tier.code, id => !!item(id));
      [['weekly', 'mow-weekly'], ['biweekly', 'mow-biweekly']].forEach(([k, key]) => {
        const it = ids[k] ? item(ids[k]) : null;
        if (it) out.push({ key: key, item_id: it.item_id, name: it.name, qty: 1, price_cents: it.price_cents, cadence: it.cadence || k,
          why: Math.round(turf).toLocaleString('en-US') + ' sq ft turf -> ' + tier.code + ' (' + tier.min + (tier.max === null ? '+' : '-' + tier.max) + ')' });
      });
    }
    const yd = mulchYards(bed, c.mulch_depth_in);
    if (yd > 0) {
      const it = c.mulch_item_id ? item(c.mulch_item_id) : null, price = isFinite(num(c.mulch_yd_price_cents)) ? num(c.mulch_yd_price_cents) : (it ? it.price_cents : 0);
      out.push({ key: 'mulch', item_id: it ? it.item_id : '', name: it ? it.name : 'Mulch, installed', qty: yd, price_cents: price, cadence: 'once',
        why: Math.round(bed).toLocaleString('en-US') + ' sq ft beds x ' + (num(c.mulch_depth_in) || 3) + ' in = ' + yd + ' cu yd' });
    }
    if (turf > 0) {
      const sq = sodSqft(turf, c.sod_waste_bp), per = isFinite(num(c.sod_price_per_sqft_cents)) ? num(c.sod_price_per_sqft_cents) : 0;
      out.push({ key: 'sod', item_id: '', name: 'Sod, installed (per sq ft)', qty: sq, price_cents: per, cadence: 'once',
        why: 'turf + ' + ((isFinite(num(c.sod_waste_bp)) ? num(c.sod_waste_bp) : 500) / 100) + '% = ' + sq.toLocaleString('en-US') + ' sq ft' + (per ? '' : ' (set a price)') });
    }
    return out;
  }

  const PC = { R, SQFT_PER_M2, SQFT_PER_ACRE, KINDS, ringM2, polygonSqft, esriRingsSqft, planarSqft, shapeProblem, shapeTotals, turfEstimate,
    mulchYards, sodSqft, parseTierBreaks, tierFor, tierItems, staticZoom, suggestLines };
  if (typeof module === 'object' && module && module.exports) module.exports = PC;
  else root.WWHPropCalc = PC;
})(typeof globalThis !== 'undefined' ? globalThis : this);

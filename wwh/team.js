/* team.js — Team section (P4P pass, 1.7.0). Owner opens it from Settings; Office has a Team tab.
 *   People      Employees list + edit (name, email, role, crew, pay type, rate %, floor, override + its task types, weekly cap,
 *               active). Pay fields are Owner only (the server drops them for Office, and refuses Office writes to them).
 *   Timesheets  one week per person (Mon-Sun hours grid), each day's segments; Owner corrects a segment or adds missing time
 *               with a reason (the server writes an admin_correction, so a replay keeps it).
 *   P4P         Owner only: period -> Preview (per person: hours, labor revenue, P4P, floor, paid, method; per-visit lines) ->
 *               Create run -> Approve -> Mark paid (or Void); list of runs. Numbers only: the Hub never pays anyone.
 *   Equipment   units, hours/miles log, service intervals, the due list (serviceDue puts "Service: …" Tasks on the Route).
 * Money via U.money ($1,024.00). textContent only, never innerHTML with data. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, chip, toast, screen, money, kv, errMsg, ymdAdd, dow, fmtTime } = U;
  const isOwner = () => U.me().role === 'Owner';
  // pass 28 (owner change 2026-12-09 07:11): Office sees P4P (runs, previews: read-only) unless the Owner turned "See P4P" off for them
  const seesP4P = () => isOwner() || (U.me().role === 'Office' && U.can('see_p4p'));
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const sel = (id, opts, value) => el('select', { id }, opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const inp = (id, value, extra) => el('input', Object.assign({ id, type: 'text', value: value === undefined || value === null ? '' : String(value) }, extra || {}));
  const field = (label, input) => el('div', {}, el('label', { for: input.id }, label), input);
  const cents = s => { const t = String(s || '').replace(/[$,\s]/g, ''); if (t === '') return ''; const n = Number(t); return isFinite(n) ? Math.round(n * 100) : NaN; };
  const dollars = c => (c === '' || c === undefined || c === null ? '' : (Number(c) / 100).toFixed(2));
  const hrs = m => (Math.round((Number(m) || 0) / 6) / 10).toFixed(1);
  const today = () => U.me().today;
  const monday = ymd => ymdAdd(ymd, -((new Date(ymd + 'T12:00:00Z').getUTCDay() + 6) % 7));
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const TASK_TYPES = ['Visit', 'Drive', 'Shop', 'Lunch', 'Break', 'General'];
  const PAY_TYPES = [['P4P', 'P4P (pay for performance)'], ['Hourly', 'Hourly'], ['Salary', 'Salary (not in P4P runs)']];

  function tabs(cur) {
    const items = [['people', 'People'], ['timesheets', 'Timesheets']].concat(seesP4P() ? [['p4p', 'P4P']] : []).concat([['equipment', 'Equipment']]);
    const seg = el('div', { class: 'seg' + (items.length === 3 ? ' seg3' : ''), role: 'group', 'aria-label': 'Team', id: 'team-tabs' },
      items.map(([k, t]) => link(t, '#/team/' + k, 'btn btn-toggle' + (k === cur ? ' on' : ''))));
    // hub merge: Activity (with Undo) from Team; pass 16: Team is a top-level tab for the Owner too
    return [seg, el('a', { href: '#/activity', class: 'btn btn-ghost btn-sm', id: 'team-activity' }, 'Activity (undo) ›')];
  }
  function team(args) {
    const sub = args[0] || 'people';
    if (sub === 'timesheets') return timesheets(args.slice(1));
    if (sub === 'p4p') return seesP4P() ? p4p(args.slice(1)) : screen('Team', tabs(''), el('p', { class: 'muted' }, 'P4P is turned off for you (ask the owner).'));
    if (sub === 'equipment') return equipment();
    return people(args.slice(1));
  }

  /* ======================= People ======================= */
  const payType = e => (e.pay_type === 'Hourly' || e.pay_type === 'Salary' ? e.pay_type : 'P4P');
  function payLine(e, def) {
    const t = payType(e), rate = e.p4p_rate_bp === '' || e.p4p_rate_bp === undefined ? def : e.p4p_rate_bp;
    if (t === 'Salary') return 'Salary · not in P4P runs';
    if (t === 'Hourly') return 'Hourly ' + (e.hourly_floor_cents ? money(e.hourly_floor_cents) + '/h' : '(no rate set)');
    return 'P4P ' + rate / 100 + '%' + (e.hourly_floor_cents ? ' · floor ' + money(e.hourly_floor_cents) + '/h' : ' · no floor') +
      (e.hourly_override_cents && e.override_task_types ? ' · ' + e.override_task_types + ' at ' + money(e.hourly_override_cents) + '/h' : '');
  }
  async function people(args) {
    screen('Team', tabs('people'), el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listEmployees', {}]], ([r]) => drawPeople(r, args[0] || ''), { revalidate: true });   // pass 19 (M22): admin screens ask on open
  }
  function drawPeople(r, open) {
    if (!r.ok) return screen('Team', tabs('people'), errBox(r.error));
    const owner = isOwner(), def = r.data.default_rate_bp || 4000, list = r.data.employees || [];
    permHelp = {}; (r.data.perms_registry || []).forEach(P => { permHelp[P.key] = P.help || ''; });
    const editing = open === 'new' ? {} : list.find(e => e.employee_id === open) || null;
    const row = e => { const sw = owner && e.role === 'Crew' ? levelSwitch(e, open) : null, adv = owner && Array.isArray(e.perms) && e.perms.length ? permBlock(e) : null;
      const wrap = (...k) => (adv ? el('li', { class: 'emp-li', 'data-emp': e.employee_id }, el('div', { class: sw ? 'stop-row emp-row' : false }, ...k.slice(0, -1)), adv) : el('li', { class: sw ? 'stop-row emp-row' : false, 'data-emp': e.employee_id }, ...k.slice(0, -1)));
      return wrap(el('a', { class: 'stop', href: '#/team/people/' + encodeURIComponent(e.employee_id), 'aria-label': 'Edit ' + e.name },
      el('span', { class: 'stop-main' }, el('strong', {}, e.name), el('span', { class: 'muted' }, [e.role, e.crew, e.email].filter(Boolean).join(' · ')),
        seesP4P() ? el('span', { class: 'muted small emp-pay' }, payLine(e, def)) : null,   // pass 28: Office reads pay with See P4P on
        e.callbacks_30d || e.callbacks_season ? el('span', { class: 'muted small emp-slips' + (e.callbacks_30d >= 2 ? ' over-budget' : '') }, 'Callbacks: ' + U.slipText(e)) : null), chip(e.active ? 'Active' : 'Inactive')), sw, adv); };   // pass 14 E; pass 27: the Tech / Tech+ switch; pass 28: Advanced
    screen('Team', tabs('people'), editing ? personForm(editing, def, owner) : null,
      owner && !editing ? link('Add person', '#/team/people/new', 'btn btn-primary') : null,
      el('ul', { class: 'plain stops', id: 'emp-list' }, list.map(row)),
      owner && list.some(e => e.role === 'Crew') ? el('p', { class: 'muted small', id: 'lvl-help' }, 'Tech+ can add jobs on their Route (no prices; the office confirms them) and set their own start / end place. Tech cannot.') : null,
      owner ? el('p', { class: 'muted small' }, 'Blank rate = ' + def / 100 + '%. Override task types (e.g. "Task, Shop") are paid hourly at the override rate instead of P4P.') : null);
  }
  /* Pass 27: Tech / Tech+ (Owner only; Office never sees it): one tap = updateEmployee {employee_id, patch: {crew_level: 'Tech' | 'TechPlus'}}.
   * The person's phone picks it up at its next start (whoAmI / bootstrap crew_level + caps). */
  function levelSwitch(e, open) {
    const cur = e.crew_level === 'TechPlus' ? 'TechPlus' : 'Tech';
    const set = async (lv, b) => {
      if (lv === cur) return;
      b.disabled = true;
      const r = await A.call('updateEmployee', { employee_id: e.employee_id, patch: { crew_level: lv } });
      b.disabled = false;
      if (!r.ok) return toast(errMsg(r.error));
      const kept = Number(r.data.perm_overrides_kept) || 0;   // pass 28: personal switches stay when the preset changes
      toast(e.name + ' is now ' + (lv === 'TechPlus' ? 'Tech+' : 'Tech') + (kept ? ' · ' + kept + ' custom setting' + (kept === 1 ? '' : 's') + ' kept' : ''));
      people(open ? [open] : []);
    };
    const b = (lv, t) => btn(t, ev => set(lv, ev.currentTarget), 'btn-toggle btn-sm', { 'aria-pressed': String(cur === lv), 'data-level': lv, 'aria-label': e.name + ': ' + t });
    return el('div', { class: 'seg lvl-switch', role: 'group', 'aria-label': 'Permission set for ' + e.name, 'data-emp': e.employee_id }, b('Tech', 'Tech'), b('TechPlus', 'Tech+'));
  }
  /* Pass 28 (Part 1): per-person switches, Owner only, behind a collapsed "Advanced" on the person's row (listEmployees perms: [{key, label,
   * preset, override, value}], perms_registry for the help text). One tap flips a switch -> updateEmployee {employee_id, patch: {perm_overrides:
   * {key: true|false}}}; "Reset to preset" sends {key: null}. The block redraws from the reply in place (it stays open; no reload).
   * Money for crew (other than their own scorecard) and anything Owner-only are never switches. */
  const permOpen = {};
  let permHelp = {};
  function permBlock(e) {
    const box = el('details', { class: 'perm-adv', id: 'adv-' + e.employee_id, 'data-emp': e.employee_id, open: !!permOpen[e.employee_id] });
    box.addEventListener('toggle', () => { permOpen[e.employee_id] = box.open; });
    let perms = e.perms;
    const draw = () => {
      const n = perms.filter(x => x.override !== null && x.override !== undefined).length;
      fill(box, el('summary', { id: 'adv-sum-' + e.employee_id }, 'Advanced', n ? el('span', { class: 'perm-custom' }, ' · ' + n + ' custom') : null),
        el('p', { class: 'muted small' }, 'Switches for ' + e.name + ' only. "Preset" is what ' + (e.role === 'Crew' ? (e.crew_level === 'TechPlus' ? 'Tech+' : 'Tech') : e.role) + ' gets by default.'),
        perms.map(x => {
          const custom = x.override !== null && x.override !== undefined, help = permHelp[x.key] || '';
          const flip = btn(x.value ? 'On' : 'Off', ev => set({ [x.key]: !x.value }, ev.currentTarget, x.label + (x.value ? ' off' : ' on')), 'btn-toggle btn-sm',
            { 'aria-pressed': String(!!x.value), 'data-perm': x.key, 'aria-label': x.label + ' for ' + e.name + ': ' + (x.value ? 'on' : 'off') + '. Tap to turn ' + (x.value ? 'off' : 'on') });
          return el('div', { class: 'perm-row', 'data-perm-row': x.key },
            el('span', { class: 'perm-t' }, el('strong', {}, x.label), help ? el('span', { class: 'muted' }, help) : null,
              el('span', { class: 'muted', 'data-preset': x.key }, 'Preset: ' + (x.preset ? 'on' : 'off') + (custom ? ' · ' : ''), custom ? el('span', { class: 'perm-custom' }, 'custom') : null)),
            el('span', { class: 'perm-ctl' }, flip, custom ? btn('Reset to preset', ev => set({ [x.key]: null }, ev.currentTarget, x.label + ' back to preset'), 'linkbtn', { 'data-reset': x.key }) : null));
        }),
        e.role === 'Crew' ? placesBlock(e) : null);
    };
    const set = async (ov, b, said) => {
      b.disabled = true;
      const r = await A.call('updateEmployee', { employee_id: e.employee_id, patch: { perm_overrides: ov } });
      b.disabled = false;
      if (!r.ok) return toast(errMsg(r.error));
      perms = r.data.perms || perms; e.perms = perms;
      toast(e.name + ': ' + said);
      draw();
      const f = box.querySelector('[data-perm="' + Object.keys(ov)[0] + '"]'); if (f) f.focus();
    };
    draw();
    return box;
  }

  /* Pass 29 (2): the Owner sets a crew member's start / end place for them (setMyRoutePlaces {employee_id, start | end}: 'shop' or {lat, lng,
   * label}). From the PC there is no "where I am": the Owner pastes a map position ("33.21, -97.13", e.g. copied from Google Maps) or picks the shop. */
  const ownPlace = (e, k) => { const lat = e['route_' + k + '_lat'], lng = e['route_' + k + '_lng'];
    return lat !== '' && lat !== undefined && lat !== null && isFinite(Number(lat)) && lng !== '' && lng !== undefined && isFinite(Number(lng)) ? { lat: Number(lat), lng: Number(lng), label: e['route_' + k + '_label'] || '' } : null; };
  const placeText = p => (p ? (p.label ? p.label + ' · ' : '') + p.lat.toFixed(5) + ', ' + p.lng.toFixed(5) : 'The shop');
  function placesBlock(e) {
    const row = k => {
      const id = 'tp-' + e.employee_id + '-' + k, now = el('span', { class: 'muted small', id: id + '-now' }, 'Now: ' + placeText(ownPlace(e, k)));
      const pos = el('input', { id: id + '-pos', type: 'text', inputmode: 'decimal', placeholder: '33.2148, -97.1331', autocomplete: 'off', 'aria-label': (k === 'start' ? 'Start' : 'End') + ' place for ' + e.name + ': latitude, longitude' });
      const name = el('input', { id: id + '-label', type: 'text', maxlength: '60', placeholder: k === 'start' ? 'e.g. Home' : 'e.g. Home', autocomplete: 'off', 'aria-label': 'Name of the place (optional)' });
      const msg = el('span', { class: 'small', id: id + '-msg', role: 'status', 'aria-live': 'polite' });
      const send = async (value, b, said) => {
        b.disabled = true; msg.className = 'small muted'; msg.textContent = 'Saving…';
        const r = await A.call('setMyRoutePlaces', { employee_id: e.employee_id, [k]: value });
        b.disabled = false;
        if (!r.ok) { msg.className = 'small error'; msg.textContent = errMsg(r.error); return; }
        const emp = (r.data && r.data.employee) || {}, pl = emp.places && emp.places[k];
        const p = pl && pl.from === 'own' ? { lat: Number(pl.lat), lng: Number(pl.lng), label: pl.label || '' } : null;
        e['route_' + k + '_lat'] = p ? p.lat : ''; e['route_' + k + '_lng'] = p ? p.lng : ''; e['route_' + k + '_label'] = p ? p.label : '';
        now.textContent = 'Now: ' + placeText(p);
        msg.className = 'small pos-ok'; msg.textContent = said;
      };
      const save = btn('Save', ev => {
        const m = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(pos.value);
        if (!m) { msg.className = 'small error'; msg.textContent = 'Paste a map position like 33.2148, -97.1331 (from Google Maps: right-click the place).'; pos.focus(); return; }
        const label = name.value.trim() || (k === 'start' ? 'Start' : 'End');
        send({ lat: Number(m[1]), lng: Number(m[2]), label }, ev.currentTarget, 'Saved: ' + label + '.');
      }, 'btn-primary btn-sm', { id: id + '-save' });
      const shop = U.tip(btn('Use the shop', ev => send('shop', ev.currentTarget, 'Saved: the shop.'), 'btn-ghost btn-sm', { id: id + '-shop' }), 'Their route starts / ends at the shop (the default)');
      return el('div', { class: 'tp-place', 'data-k': k }, el('strong', {}, k === 'start' ? 'Start of day' : 'End of day'), now, el('div', { class: 'row tp-place-in' }, pos, name), el('div', { class: 'row' }, save, shop), msg);
    };
    return el('div', { class: 'tp-places', id: 'tp-places-' + e.employee_id }, el('h3', {}, 'Start / end place'),
      el('p', { class: 'muted small' }, e.name + '\'s route, "Open whole route in Maps" and "Route from here" start and end here. Not set = the shop.'), row('start'), row('end'));
  }

  function personForm(e, def, owner) {
    const isNew = !e.employee_id, msg = el('div', { 'aria-live': 'polite' });
    const f = {
      name: inp('pf-name', e.name, { maxlength: '80' }), email: inp('pf-email', e.email, { type: 'email', autocomplete: 'off' }),
      role: sel('pf-role', (owner ? ['Crew', 'Office', 'Owner'] : ['Crew', 'Office']), e.role || 'Crew'),
      crew: sel('pf-crew', [['', '—']].concat(U.CREWS), e.crew || ''), phone: inp('pf-phone', e.phone, { inputmode: 'tel' }),
      cap: inp('pf-cap', e.weekly_hours_cap, { inputmode: 'numeric', placeholder: 'Settings default' }),
      skills: inp('pf-skills', e.skills, { placeholder: 'e.g. mow, beds, treat (blank = crew)', maxlength: '120' }),   // pass 13: dispatch suggestions
      active: el('input', { id: 'pf-active', type: 'checkbox', checked: e.active !== false || false }),
      auto: el('input', { id: 'pf-auto', type: 'checkbox', checked: e.auto_arrive === true })   // pass 11: geolocation opt-in
    };
    const p = owner ? {
      type: sel('pf-type', PAY_TYPES, payType(e)), rate: inp('pf-rate', e.p4p_rate_bp === '' || e.p4p_rate_bp === undefined ? (isNew ? def / 100 : '') : e.p4p_rate_bp / 100, { inputmode: 'decimal' }),
      floor: inp('pf-floor', dollars(e.hourly_floor_cents), { inputmode: 'decimal', placeholder: '0.00' }), over: inp('pf-over', dollars(e.hourly_override_cents), { inputmode: 'decimal', placeholder: '0.00' }),
      types: inp('pf-types', e.override_task_types, { placeholder: 'Task, Shop' }),
      cls: sel('pf-class', [['1099', '1099 contractor'], ['W2', 'W-2 employee (overtime applies)']], e.pay_classification === 'W2' || (!e.pay_classification && e.pay_type === 'W2') ? 'W2' : '1099')   // pass 14
    } : null;
    const want = () => {
      const o = { name: f.name.value.trim(), email: f.email.value.trim().toLowerCase(), role: f.role.value, crew: f.crew.value, phone: f.phone.value.trim(),
        weekly_hours_cap: f.cap.value.trim() === '' ? null : Number(f.cap.value), active: f.active.checked, auto_arrive: f.auto.checked,
        skills: f.skills.value.trim().toLowerCase() };
      if (p) {
        const rate = p.rate.value.trim(), fl = cents(p.floor.value), ov = cents(p.over.value);
        Object.assign(o, { pay_type: p.type.value, p4p_rate_bp: rate === '' ? null : Math.round(Number(rate) * 100), hourly_floor_cents: fl === '' ? null : fl,
          hourly_override_cents: ov === '' ? null : ov, override_task_types: p.types.value.trim(), pay_classification: p.cls.value });
      }
      return o;
    };
    const save = btn(isNew ? 'Add person' : 'Save', async () => {
      const o = want();
      if (!o.name || !o.email) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Name and email are required.')); return; }
      if ([o.p4p_rate_bp, o.hourly_floor_cents, o.hourly_override_cents, o.weekly_hours_cap].some(x => x !== null && x !== undefined && (isNaN(x) || x < 0))) {
        fill(msg, el('p', { class: 'error', role: 'alert' }, 'Rates and hours must be numbers, 0 or more.')); return;
      }
      if (o.p4p_rate_bp > 10000) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'The rate is a percent (40 = 40%).')); return; }
      let r;
      save.disabled = true;
      if (isNew) {
        const a = {}; Object.keys(o).forEach(k => { if (o[k] !== null && o[k] !== '') a[k] = o[k]; });
        r = await A.call('addEmployee', a);
      } else {
        const patch = {};
        Object.keys(o).forEach(k => { const cur = k === 'auto_arrive' ? e.auto_arrive === true : e[k] === undefined || e[k] === '' ? null : e[k], nv = o[k] === '' ? null : o[k]; if (String(cur) !== String(nv) && !(k === 'pay_type' && payType(e) === nv)) patch[k] = nv; });
        if (!Object.keys(patch).length) { save.disabled = false; location.hash = '#/team/people'; return; }
        r = await A.call('updateEmployee', { employee_id: e.employee_id, patch });
      }
      save.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast((isNew ? 'Added ' : 'Saved ') + r.data.employee.name);
      location.hash = '#/team/people';
    }, 'btn-primary', { id: 'pf-save' });
    return el('div', { class: 'card', id: 'person-form' }, el('h2', {}, isNew ? 'Add person' : e.name),
      el('div', { class: 'grid2 tight' }, field('Name', f.name), field('Google email', f.email)),
      el('div', { class: 'grid2 tight' }, field('Role', f.role), field('Crew', f.crew)),
      el('div', { class: 'grid2 tight' }, field('Phone', f.phone), field('Weekly hours cap', f.cap)),
      field('Skills (mow, beds, landscape, treat, irrigation, robot, lights, fence)', f.skills),
      el('label', { class: 'check' }, f.active, ' Active (can sign in)'),
      el('label', { class: 'check' }, f.auto, ' Auto-arrive (while clocked in, the phone suggests Start / Done at a stop; never taps for them)'),
      p ? [el('h2', {}, 'Pay'), el('div', { class: 'grid2 tight' }, field('Pay type', p.type), field('P4P rate (%)', p.rate)),
        el('div', { class: 'grid2 tight' }, field('Hourly floor ($/h)', p.floor), field('Override rate ($/h)', p.over)), field('Paid hourly instead of P4P (task types)', p.types),
        field('Classification', p.cls)] : null,
      msg, el('div', { class: 'grid2' }, save, link('Cancel', '#/team/people', 'btn btn-ghost')));
  }

  /* ======================= Timesheets ======================= */
  async function timesheets(args) {
    const mon = isYmd(args[0]) ? monday(args[0]) : monday(today()), emp = args[1] || '';
    screen('Team', tabs('timesheets'), el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listTimesheets', { from: mon, to: ymdAdd(mon, 6) }]], ([r]) => drawTimesheets(r, mon, emp), { revalidate: true });
  }
  function drawTimesheets(r, mon, emp) {
    if (!r.ok) return screen('Team', tabs('timesheets'), errBox(r.error));
    const d = r.data, days = [0, 1, 2, 3, 4, 5, 6].map(i => ymdAdd(mon, i)), go = (m, e) => { location.hash = '#/team/timesheets/' + m + (e ? '/' + encodeURIComponent(e) : ''); };
    const people = d.employees.filter(e => e.role === 'Crew' || d.days.some(x => x.employee_id === e.employee_id) || e.employee_id === emp);
    const pick = sel('ts-emp', [['', 'Everyone']].concat(people.map(e => [e.employee_id, e.name])), emp);
    pick.addEventListener('change', () => go(mon, pick.value));
    const cell = (id, day) => { const x = d.days.find(z => z.employee_id === id && z.date === day); return x ? hrs(x.paid_minutes) + (x.open ? '*' : '') + (x.edited ? '✎' : '') : '—'; };   // pass 28: an empty day says "—"
    const total = id => hrs(d.days.filter(z => z.employee_id === id).reduce((t, z) => t + z.paid_minutes, 0));
    const shown = emp ? people.filter(e => e.employee_id === emp) : people;
    const grid = el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id: 'ts-grid' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Person'), days.map(x => el('th', { scope: 'col', class: 'num' }, dow(x))), el('th', { scope: 'col', class: 'num' }, 'Total'))),
      el('tbody', {}, shown.map(e => el('tr', {}, el('td', {}, link(e.name, '#/team/timesheets/' + mon + '/' + encodeURIComponent(e.employee_id))),
        days.map(x => el('td', { class: 'num' }, cell(e.employee_id, x))), el('td', { class: 'num' }, total(e.employee_id)))))));
    const nav = el('div', { class: 'row between' }, btn('‹ Prev', () => go(ymdAdd(mon, -7), emp), 'btn-ghost btn-sm'),
      el('strong', { class: 'sched-title' }, 'Week of ' + mon.slice(5)), btn('Next ›', () => go(ymdAdd(mon, 7), emp), 'btn-ghost btn-sm'));
    const panel = el('div', { class: 'panel', hidden: true, id: 'ts-panel' });
    const reload = () => { A.forceFresh(); timesheets([mon, emp]); };
    const segs = emp ? days.map(day => {
      const rows = d.rows.filter(t => t.employee_id === emp && t.date === day);
      if (!rows.length && !isOwner()) return null;
      return el('section', { class: 'ts-day' }, el('h2', {}, dow(day) + ' ' + day.slice(5)),
        rows.length ? el('ul', { class: 'plain' }, rows.map(t => el('li', { class: 'row between ts-seg' },
          el('span', {}, fmtTime(t.in_at) + '–' + (t.out_at ? fmtTime(t.out_at) : 'open') + ' · ' + t.task_type + (t.minutes !== '' ? ' · ' + hrs(t.minutes) + ' h' : '') +
            (t.visit_id ? ' · ' + t.visit_id : '') + (t.status === 'Edited' ? ' · edited' : '')),
          isOwner() ? btn('Edit', () => segPanel(panel, emp, day, t, reload), 'btn-ghost btn-sm') : null))) : el('p', { class: 'muted small' }, 'No time.'),
        isOwner() ? btn('Add time…', () => segPanel(panel, emp, day, null, reload), 'btn-ghost btn-sm') : null);
    }) : [];
    screen('Team', tabs('timesheets'), nav, field('Person', pick), grid,
      el('p', { class: 'muted small' }, 'Paid hours (Lunch and Break left out). * still clocked in · ✎ hand-edited.'), panel, segs);
  }
  // HH:MM on that day with the segment's own offset (-05:00/-06:00), so the server gets a full timestamp.
  const hhmm = iso => (iso ? new Date(iso).toTimeString().slice(0, 5) : '');
  const offOf = iso => ((/([+-]\d{2}:\d{2}|Z)$/.exec(String(iso || '')) || [])[1] || (() => { const m = -new Date().getTimezoneOffset(), a = Math.abs(m); return (m < 0 ? '-' : '+') + String(Math.floor(a / 60)).padStart(2, '0') + ':' + String(a % 60).padStart(2, '0'); })());
  function segPanel(panel, emp, day, t, reload) {
    const msg = el('div', { 'aria-live': 'polite' }), off = offOf(t && t.in_at);
    const tin = el('input', { id: 'sp-in', type: 'time', value: t ? hhmm(t.in_at) : '' }), tout = el('input', { id: 'sp-out', type: 'time', value: t && t.out_at ? hhmm(t.out_at) : '' });
    const type = sel('sp-type', TASK_TYPES, t ? t.task_type : 'General'), why = inp('sp-why', '', { maxlength: '300', placeholder: 'Why (kept with the change)' });
    const at = v => (v ? day + 'T' + v + ':00' + off : '');
    const save = btn('Save change', async () => {
      if (!why.value.trim()) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Say why (it is kept with the change).')); return why.focus(); }
      if (!tin.value || (!t && !tout.value)) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Enter the start and end times.')); return; }
      let args;
      if (t) {
        const patch = {};
        if (at(tin.value) !== t.in_at && hhmm(t.in_at) !== tin.value) patch.in_at = at(tin.value);
        if (tout.value && hhmm(t.out_at) !== tout.value) patch.out_at = at(tout.value);
        if (type.value !== t.task_type) patch.task_type = type.value;
        if (!Object.keys(patch).length) { panel.hidden = true; return; }
        args = { timesheet_id: t.ts_id, patch, reason: why.value.trim() };
      } else args = { employee_id: emp, date: day, add: { in_at: at(tin.value), out_at: at(tout.value), task_type: type.value }, reason: why.value.trim() };
      save.disabled = true;
      const r = await A.call('adjustTimesheet', args);
      save.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Timesheet updated'); reload();
    }, 'btn-primary', { id: 'sp-save' });
    panel.hidden = false;
    fill(panel, el('h2', {}, (t ? 'Correct ' : 'Add time · ') + dow(day) + ' ' + day.slice(5)),
      el('div', { class: 'grid2 tight' }, field('Start', tin), field('End', tout)), field('Type', type), field('Reason', why), msg,
      el('div', { class: 'grid2' }, save, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    tin.focus();
  }

  /* ======================= P4P (Owner) ======================= */
  const lastWeek = () => { const m = ymdAdd(monday(today()), -7); return [m, ymdAdd(m, 6)]; };
  async function p4p(args) {
    if (args[0] === 'run' && args[1]) return runPage(args[1]);
    const [f0, t0] = isYmd(args[0]) && isYmd(args[1]) ? [args[0], args[1]] : lastWeek();
    const from = el('input', { id: 'p4p-from', type: 'date', value: f0 }), to = el('input', { id: 'p4p-to', type: 'date', value: t0 });
    const out = el('div', { id: 'p4p-out' }), runs = el('div', { id: 'p4p-runs' }, el('p', { class: 'muted small' }, 'Loading runs…'));
    const preview = async () => {
      fill(out, el('p', { class: 'muted' }, 'Working it out…'));
      const r = await A.call('previewP4P', { from: from.value, to: to.value });
      if (!r.ok) return fill(out, errBox(r.error));
      drawPreview(out, r.data, from.value, to.value);
    };
    const week = k => btn(k === 0 ? 'This week' : 'Last week', () => { const m = ymdAdd(monday(today()), k * 7); from.value = m; to.value = ymdAdd(m, 6); preview(); }, 'btn-ghost btn-sm');
    screen('Team', tabs('p4p'), el('div', { class: 'card', id: 'p4p-period' },
      el('div', { class: 'grid2 tight' }, field('From', from), field('To', to)), el('div', { class: 'chips' }, week(-1), week(0)),
      btn('Preview', preview, 'btn-primary', { id: 'p4p-preview' }),
      el('p', { class: 'muted small' }, 'Labor revenue = what the visit earns from labor, minus materials (no overhead), split by minutes on the visit. Pay = the greater of rate × labor revenue and hours × floor. Numbers only: nothing is paid from here.')),
      out, el('h2', {}, 'Runs'), runs);
    preview();
    const lr = await A.call('listP4PRuns', {});
    if (!lr.ok) return fill(runs, errBox(lr.error));
    fill(runs, lr.data.runs.length ? el('ul', { class: 'plain stops', id: 'run-list' }, lr.data.runs.map(x => el('li', {}, el('a', { class: 'stop', href: '#/team/p4p/run/' + encodeURIComponent(x.run_id) },
      el('span', { class: 'stop-main' }, el('strong', {}, x.period_from + ' to ' + x.period_to), el('span', { class: 'muted' }, x.run_id + ' · ' + money(x.total_cents) + ' · ' + (x.employees || 0) + ' people' + (x.preview ? ' · preview' : ''))),
      chip(x.status))))) : el('p', { class: 'muted small' }, 'No runs yet.'));
  }
  const METHOD = { P4P: 'P4P', Floor: 'Floor', Hourly: 'Hourly' };
  function peopleTable(people, id) {
    const tot = (k) => people.reduce((t, p) => t + (Number(p[k]) || 0), 0);
    return el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id: id },
      el('thead', {}, el('tr', {}, ['Person', 'Hours', 'Labor rev.', 'P4P', 'Floor', 'OT premium', 'Paid', 'Method'].map((h, i) => el('th', { scope: 'col', class: i && i < 7 ? 'num' : false }, h)))),
      el('tbody', {}, people.map(p => el('tr', {}, el('td', {}, p.name), el('td', { class: 'num' }, String(p.hours)), el('td', { class: 'num' }, money(p.labor_revenue_cents)),
        el('td', { class: 'num' }, money(p.p4p_cents)), el('td', { class: 'num' }, p.hours_floor_cents === undefined ? '—' : money(p.hours_floor_cents)),
        // pass 14: the FLSA overtime premium, shown apart; "(if W-2)" = computed but not added (1099, or OT_ENABLED off)
        el('td', { class: 'num ot-cell' }, p.ot_premium_cents ? [money(p.ot_premium_cents), p.ot_paid_cents ? '' : el('div', { class: 'muted small' }, 'if W-2')] : '—'),
        el('td', { class: 'num' }, el('strong', {}, money(p.paid_cents))), el('td', {}, METHOD[p.method] || p.method)))),
      el('tfoot', {}, el('tr', {}, el('td', {}, 'Total'), el('td', { class: 'num' }, String(Math.round(tot('hours') * 10) / 10)), el('td', { class: 'num' }, money(tot('labor_revenue_cents'))),
        el('td', {}, ''), el('td', {}, ''), el('td', { class: 'num' }, money(tot('ot_premium_cents'))), el('td', { class: 'num' }, money(tot('paid_cents'))), el('td', {}, '')))));
  }
  function linesBlock(p) {
    const lines = p.lines || [];
    return el('details', { class: 'p4p-lines' }, el('summary', {}, p.name + ' · ' + lines.length + ' line(s) · ' + money(p.paid_cents)),
      el('div', { class: 'tablewrap' }, el('table', { class: 'tbl' },
        el('thead', {}, el('tr', {}, ['Date', 'Job / time', 'Min', 'Share', 'Labor rev.', 'P4P', 'Hourly', 'Paid', ''].map((h, i) => el('th', { scope: 'col', class: i >= 2 && i <= 7 ? 'num' : false }, h)))),
        el('tbody', {}, lines.map(l => el('tr', {}, el('td', {}, String(l.date).slice(5)),
          el('td', {}, l.visit_id ? link(l.title || l.visit_id, '#/visit/' + encodeURIComponent(l.visit_id)) : l.task_type, l.note ? el('div', { class: 'muted small' }, l.note) : null),
          el('td', { class: 'num' }, String(l.minutes)), el('td', { class: 'num' }, l.share_bp === '' || l.share_bp === undefined ? '' : Math.round(l.share_bp / 10) / 10 + '%'),
          el('td', { class: 'num' }, l.labor_revenue_cents ? money(l.labor_revenue_cents) : ''), el('td', { class: 'num' }, l.p4p_cents ? money(l.p4p_cents) : ''),
          el('td', { class: 'num' }, l.hourly_cents ? money(l.hourly_cents) : ''), el('td', { class: 'num' }, money(l.paid_cents)), el('td', {}, l.method)))))));
  }
  function drawPreview(out, d, from, to) {
    const note = inp('p4p-note', '', { maxlength: '300', placeholder: 'Note (optional)' }), msg = el('div', { 'aria-live': 'polite' });
    const create = btn('Create run (Draft)', async () => {
      create.disabled = true;
      const r = await A.call('createP4PRun', { from, to, note: note.value.trim() });
      create.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Run ' + r.data.run.run_id + ' saved as Draft'); location.hash = '#/team/p4p/run/' + encodeURIComponent(r.data.run.run_id);
    }, 'btn-primary', { id: 'p4p-create' });
    const warn = d.warnings || [];
    fill(out, el('div', { class: 'card', id: 'p4p-preview-box' },
      el('p', {}, el('strong', {}, 'Preview ' + d.period_from + ' to ' + d.period_to), ' · total ', el('strong', { id: 'p4p-total' }, money(d.total_cents))),
      d.preview ? el('p', { class: 'note', id: 'p4p-preview-flag' }, 'Preview numbers: CUTOVER_DATE is blank or later than this period, so Yardbook history counts here. Real pay runs start at cut-over.') : null,
      d.counted_from && d.counted_from !== d.period_from ? el('p', { class: 'muted small' }, 'Counted from ' + d.counted_from + ' (CUTOVER_DATE).') : null,
      d.ot_premium_cents ? el('p', { class: 'note', id: 'p4p-ot' }, 'Overtime (over ' + (d.ot_threshold_hours || 40) + ' h in a ' + (d.workweek_start || 'Mon') + '–' + (d.workweek_start === 'Sun' ? 'Sat' : 'Sun') + ' workweek): ' +
        money(d.ot_premium_cents) + ' premium at half the regular rate; ' + money(d.ot_paid_cents || 0) + ' added to pay' +
        (d.ot_paid_cents === d.ot_premium_cents ? '.' : ' (only W-2 people, and only when OT_ENABLED is on; the rest is shown as "if W-2").')) : null,
      d.people.length ? peopleTable(d.people, 'p4p-table') : el('p', { class: 'muted' }, 'Nobody worked in this period.'),
      d.people.map(linesBlock),
      warn.length ? el('details', { class: 'p4p-warn', id: 'p4p-warn' }, el('summary', {}, warn.length + ' thing(s) to check'),
        el('ul', {}, warn.slice(0, 40).map(w => el('li', {}, [w.date, w.visit_id, w.employee_id].filter(Boolean).join(' · ') + ': ' + w.text)))) : null,
      (d.excluded || []).length ? el('p', { class: 'muted small' }, 'Not in runs: ' + d.excluded.map(x => x.name + ' (' + x.why + ')').join(', ')) : null,
      d.people.length && isOwner() ? [field('Note', note), msg, create] : null));
  }
  async function runPage(id) {
    screen('P4P run', tabs('p4p'), el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getP4PRun', { run_id: id });
    if (!r.ok) return screen('P4P run', tabs('p4p'), errBox(r.error), link('‹ P4P', '#/team/p4p', 'btn btn-ghost'));
    const run = r.data.run, msg = el('div', { 'aria-live': 'polite' });
    const act = (label, fn, ask, cls, extra) => btn(label, async () => {
      if (ask && !confirm(ask)) return;
      const res = await A.call(fn, Object.assign({ run_id: run.run_id }, extra ? extra() : {}));
      if (!res.ok) return fill(msg, errBox(res.error));
      toast(label + ': done' + (fn === 'approveP4PRun' ? (res.data.emailed ? ' · summary emailed to you' : ' · (email not sent)') : '')); runPage(id);
    }, cls || 'btn-primary', { id: 'run-' + fn });
    const actions = [];
    if (run.status === 'Draft') actions.push(act('Approve', 'approveP4PRun', 'Approve ' + run.run_id + ' (' + money(run.total_cents) + ')? You get a summary email.'));
    if (run.status === 'Approved') actions.push(act('Mark paid', 'markP4PPaid', 'Mark ' + run.run_id + ' paid? Do this after payroll is done (the Hub does not pay anyone).'));
    if (run.status === 'Draft' || run.status === 'Approved') actions.push(act('Void', 'voidP4PRun', 'Void ' + run.run_id + '? Its days can then be run again.', 'btn-amber', () => ({ reason: 'voided in the app' })));
    if (!isOwner()) actions.length = 0;   // pass 28: Office sees runs; the Owner approves / pays / voids
    screen('P4P run', tabs('p4p'), el('div', { class: 'card', id: 'run-head' },
      el('div', { class: 'row between' }, el('strong', {}, run.run_id + ' · ' + run.period_from + ' to ' + run.period_to), chip(run.status)),
      kv('Total', money(run.total_cents)), kv('Created by', run.created_by), kv('Approved', run.approved_at ? fmtTime(run.approved_at) + ' ' + String(run.approved_at).slice(0, 10) + ' · ' + run.approved_by : ''),
      kv('Paid', run.paid_at ? String(run.paid_at).slice(0, 10) + ' · ' + (run.paid_by || '') : ''), kv('Note', run.note),
      run.preview ? el('p', { class: 'note' }, 'Preview run (before cut-over).') : null),
      peopleTable(r.data.people.map(p => Object.assign({ hours_floor_cents: undefined }, p)), 'run-table'), r.data.people.map(linesBlock),
      msg, actions.length ? el('div', { class: 'grid2' }, actions) : null, link('‹ P4P', '#/team/p4p', 'btn btn-ghost'));
  }

  /* ======================= Equipment ======================= */
  async function equipment() {
    screen('Team', tabs('equipment'), el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listEquipment', {}]], ([r]) => drawEquipment(r));
  }
  function drawEquipment(r) {
    if (!r.ok) return screen('Team', tabs('equipment'), errBox(r.error));
    const d = r.data, panel = el('div', { class: 'panel', hidden: true, id: 'eq-panel' }), reload = () => { A.forceFresh(); equipment(); };
    const unitCard = u => el('li', { class: 'card eq-unit' },
      el('div', { class: 'row between' }, el('strong', {}, u.name), chip(u.status)),
      el('p', { class: 'muted small' }, [u.type, u.identifier, u.hours_total !== '' ? u.hours_total + ' h' : '', u.miles_total !== '' ? u.miles_total + ' mi' : ''].filter(Boolean).join(' · ')),
      u.intervals.length ? el('ul', { class: 'plain small' }, u.intervals.map(si => el('li', { class: si.due ? 'error' : 'muted' },
        si.kind + ' every ' + [si.every_hours ? si.every_hours + ' h' : '', si.every_days ? si.every_days + ' days' : ''].filter(Boolean).join(' / ') +
        ' · next ' + [si.next_due_hours !== '' ? si.next_due_hours + ' h' : '', si.next_due || ''].filter(Boolean).join(' or ') + (si.due ? ' · DUE' : '') + (si.active === false ? ' · off' : '')))) : null,
      el('div', { class: 'chips' }, btn('Log…', () => logPanel(panel, u, d, reload), 'btn-ghost btn-sm'), btn('Edit…', () => unitPanel(panel, u, d, reload), 'btn-ghost btn-sm'),
        btn('Interval…', () => intervalPanel(panel, u, d, reload), 'btn-ghost btn-sm')));
    screen('Team', tabs('equipment'),
      d.due.length ? el('div', { class: 'card', id: 'eq-due' }, el('h2', {}, 'Service due'), el('ul', { class: 'plain' }, d.due.map(x => el('li', {},
        el('strong', {}, x.name + ' — ' + x.kind), ' · ' + x.why + (x.open_task_id ? ' · on the schedule (' + x.open_task_id + ')' : ' · task made tonight'))))) : null,
      btn('Add unit', () => unitPanel(panel, null, d, reload), 'btn-primary', { id: 'eq-add' }), panel,
      d.equipment.length ? el('ul', { class: 'plain', id: 'eq-list' }, d.equipment.map(unitCard)) : el('p', { class: 'muted' }, 'No equipment yet. Add the rider first.'),
      d.recent.length ? [el('h2', {}, 'Recent log'), el('ul', { class: 'plain small', id: 'eq-log' }, d.recent.slice(0, 12).map(l => el('li', {},
        l.date.slice(5) + ' · ' + ((d.equipment.find(u => u.equipment_id === l.equipment_id) || {}).name || l.equipment_id) + ' · ' + l.kind + (l.value !== '' ? ' ' + l.value : '') + (l.note ? ' · ' + l.note : ''))))] : null);
  }
  function unitPanel(panel, u, d, reload) {
    const msg = el('div', { 'aria-live': 'polite' }), x = u || {};
    const name = inp('eu-name', x.name, { maxlength: '80' }), type = sel('eu-type', d.types, x.type || 'Rider'), ident = inp('eu-id', x.identifier, { placeholder: 'Serial / VIN / plate' });
    const status = sel('eu-status', ['Active', 'Down', 'Retired'], x.status || 'Active'), notes = inp('eu-notes', x.notes, { maxlength: '500' });
    const save = btn(u ? 'Save' : 'Add unit', async () => {
      if (!name.value.trim()) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Give it a name (e.g. Rider 1).')); return name.focus(); }
      const r = await A.call('saveEquipment', Object.assign(u ? { equipment_id: u.equipment_id } : {}, { name: name.value.trim(), type: type.value, identifier: ident.value.trim(), status: status.value, notes: notes.value.trim() }));
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Saved ' + r.data.equipment.name); reload();
    }, 'btn-primary', { id: 'eu-save' });
    panel.hidden = false;
    fill(panel, el('h2', {}, u ? 'Edit ' + u.name : 'Add unit'), el('div', { class: 'grid2 tight' }, field('Name', name), field('Type', type)),
      el('div', { class: 'grid2 tight' }, field('Identifier', ident), field('Status', status)), field('Notes', notes), msg,
      el('div', { class: 'grid2' }, save, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    name.focus();
  }
  function logPanel(panel, u, d, reload) {
    const msg = el('div', { 'aria-live': 'polite' }), kind = sel('el-kind', d.kinds, 'Hours'), value = inp('el-value', '', { inputmode: 'decimal' }), note = inp('el-note', '', { maxlength: '300' });
    const ints = sel('el-int', [['', '—']].concat(u.intervals.map(si => [si.interval_id, si.kind])), '');
    const save = btn('Save', async () => {
      const r = await A.call('logEquipment', { equipment_id: u.equipment_id, kind: kind.value, value: value.value.trim() === '' ? '' : Number(value.value), note: note.value.trim(), interval_id: ints.value || undefined });
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Logged ' + kind.value + (r.data.reset.length ? ' · interval reset' : '')); reload();
    }, 'btn-primary', { id: 'el-save' });
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Log · ' + u.name), el('div', { class: 'grid2 tight' }, field('What', kind), field('Reading / value', value)),
      field('Service interval it resets (Service)', ints), field('Note', note), msg, el('div', { class: 'grid2' }, save, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    value.focus();
  }
  function intervalPanel(panel, u, d, reload) {
    const msg = el('div', { 'aria-live': 'polite' }), cur = el('select', { id: 'si-pick' }, [el('option', { value: '' }, 'New interval')].concat(u.intervals.map(si => el('option', { value: si.interval_id }, si.kind))));
    const kind = sel('si-kind', d.interval_kinds, 'Oil'), eh = inp('si-hours', '', { inputmode: 'decimal', placeholder: 'e.g. 50' }), ed = inp('si-days', '', { inputmode: 'numeric', placeholder: 'e.g. 14' });
    const ld = el('input', { id: 'si-last', type: 'date' }), lh = inp('si-lasth', '', { inputmode: 'decimal' }), on = el('input', { id: 'si-on', type: 'checkbox', checked: true });
    const load = () => { const si = u.intervals.find(x => x.interval_id === cur.value) || {}; kind.value = si.kind || 'Oil'; eh.value = si.every_hours === undefined ? '' : si.every_hours;
      ed.value = si.every_days === undefined ? '' : si.every_days; ld.value = si.last_done_at || ''; lh.value = si.last_done_hours === undefined ? '' : si.last_done_hours; on.checked = si.active !== false; };
    cur.addEventListener('change', load);
    const save = btn('Save interval', async () => {
      const n = s => (String(s).trim() === '' ? null : Number(s));
      const r = await A.call('saveServiceInterval', Object.assign(cur.value ? { interval_id: cur.value } : {}, { equipment_id: u.equipment_id, kind: kind.value, every_hours: n(eh.value), every_days: n(ed.value),
        last_done_at: ld.value || null, last_done_hours: n(lh.value), active: on.checked }));
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Interval saved'); reload();
    }, 'btn-primary', { id: 'si-save' });
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Service interval · ' + u.name), field('Interval', cur), field('Kind', kind),
      el('div', { class: 'grid2 tight' }, field('Every (hours)', eh), field('Every (days)', ed)),
      el('div', { class: 'grid2 tight' }, field('Last done', ld), field('At hours', lh)), el('label', { class: 'check' }, on, ' On'), msg,
      el('div', { class: 'grid2' }, save, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
  }

  U.officeScreens.team = team;
})();

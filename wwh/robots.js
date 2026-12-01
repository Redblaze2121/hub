/* robots.js — pass 11: robot mower and irrigation events (Robots.gs). Shared pieces:
 *   U.robotForm(panel, {robots, irrigation, visit_id?, property_id?}, done)  log an event for a robot or an irrigation controller
 *                         (crew Job: units at that stop, visit_id sent; owner pages: the client's units). Needs a connection (not queued).
 *   U.clientRobotBlock(data, reload)  client page: each robot (open problem, uptime %, blade hours, last 20 events) + irrigation events.
 *   #/robots              Owner / Office: every robot, problems and blade changes first (the dashboard "Robots" card opens it).
 * No money anywhere (the server never sends fee / buyout here). */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, toast, errMsg, screen, chip, fmtWhen } = U;
  const ROBOT_KINDS = ['Error', 'Stuck', 'Lifted', 'Offline', 'BladeChange', 'Mowing', 'Charging', 'Idle', 'Other'];
  const IRR_KINDS = ['Fault', 'Run', 'Skip', 'Manual'];
  const KIND_LABEL = { BladeChange: 'Blade change', Run: 'Ran', Skip: 'Skipped', Manual: 'Manual run' };
  const label = k => KIND_LABEL[k] || k;
  const field = (lab, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, lab), input);
  const when = iso => (fmtWhen ? fmtWhen(iso) : String(iso || '').replace('T', ' ').slice(0, 16));

  function robotForm(panel, ref, done) {
    const robots = ref.robots || [], irr = ref.irrigation || [];
    const units = robots.map(r => ['robot:' + r.robot_id, 'Robot · ' + (r.name || r.model || r.robot_id)]).concat(irr.map(d => ['irr:' + d.device_id, 'Irrigation · ' + (d.controller || d.device_id)]));
    if (!units.length && ref.property_id) units.push(['prop:' + ref.property_id, 'Irrigation at this property']);
    panel.hidden = false;
    const unit = el('select', { id: 'rb-unit' }, units.map(([v, t]) => el('option', { value: v }, t)));
    const kind = el('select', { id: 'rb-kind' }), mins = el('input', { id: 'rb-min', type: 'number', min: '0', max: '1440', step: '1', inputmode: 'numeric' });
    const detail = el('textarea', { id: 'rb-detail', rows: '2', maxlength: '500', placeholder: 'What happened (optional)' }), msg = el('div', { 'aria-live': 'polite' });
    const isRobot = () => /^robot:/.test(unit.value);
    const fillKinds = () => { kind.replaceChildren(...(isRobot() ? ROBOT_KINDS : IRR_KINDS).map(k => el('option', { value: k }, label(k)))); };
    unit.addEventListener('change', fillKinds); fillKinds();
    const save = btn('Save event', async () => {
      const m = mins.value.trim();
      if (m !== '' && !(Number.isInteger(Number(m)) && Number(m) >= 0 && Number(m) <= 1440)) { msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, 'Minutes: a whole number, 0 to 1440.')); return mins.focus(); }
      const [t, id] = unit.value.split(':'), base = Object.assign({ kind: kind.value, detail: detail.value.trim() }, ref.visit_id ? { visit_id: ref.visit_id } : {});
      let fn, args;
      if (t === 'robot') { fn = 'logRobotEvent'; args = Object.assign(base, { robot_id: id }, m !== '' ? { mow_minutes: Number(m) } : {}); }
      else { fn = 'logIrrigationEvent'; args = Object.assign(base, t === 'irr' ? { device_id: id } : { property_id: id }, m !== '' ? { minutes: Number(m) } : {}); }
      save.disabled = true;
      const r = await A.call(fn, args);
      save.disabled = false;
      if (!r.ok) { msg.replaceChildren(el('p', { class: 'error', role: 'alert' }, /network|connection/i.test(errMsg(r.error)) ? 'Logging needs a connection. Try again when you have signal.' : errMsg(r.error))); return; }
      toast('Logged: ' + label(kind.value)); panel.hidden = true; A.forceFresh(); if (done) done();
    }, 'btn-primary', { id: 'rb-save' });
    panel.replaceChildren(el('h2', {}, 'Robot / irrigation event'), field('Unit', unit), field('What', kind), field('Minutes (mowing or watering, optional)', mins), field('Note', detail), msg,
      el('div', { class: 'grid2' }, save, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    unit.focus();
  }

  function eventList(evs, id) {
    return evs.length ? el('ul', { class: 'plain rb-events', id: id || false }, evs.map(e => el('li', { class: 'row between' },
      el('span', {}, el('strong', {}, label(e.kind)), e.detail ? ' · ' + e.detail : '', e.mow_minutes !== '' && e.mow_minutes !== undefined && e.mow_minutes !== null ? ' · ' + e.mow_minutes + ' min' : '',
        e.minutes !== '' && e.minutes !== undefined && e.minutes !== null ? ' · ' + e.minutes + ' min' : ''),
      el('span', { class: 'muted small' }, when(e.at) + (e.source && e.source !== 'Manual' ? ' · ' + e.source : ''))))) : el('p', { class: 'muted' }, 'No events yet.');
  }

  const kvs = (k, v, id) => el('div', { class: 'kv', id: id || false }, el('span', { class: 'muted' }, k), el('strong', {}, v));
  function robotCard(r, reload, withClient) {
    const handle = r.problem ? btn('Mark handled', async e => {
      const b = e.currentTarget; b.disabled = true;
      const res = await A.call('handleRobotEvent', { event_id: r.problem.event_id });
      if (!res.ok) { b.disabled = false; return toast(errMsg(res.error)); }
      toast('Handled: ' + (r.name || r.robot_id)); A.forceFresh(); reload();
    }, 'btn-ghost btn-sm', { 'aria-label': 'Mark handled: ' + (r.name || r.robot_id) }) : null;
    return el('div', { class: 'card rb-card', 'data-robot': r.robot_id },
      el('div', { class: 'row between' }, el('strong', {}, (r.name || r.model || r.robot_id) + (r.name && r.model ? ' · ' + r.model : '')),
        r.problem ? chip(label(r.problem.kind)) : r.blade_due ? chip('Blade change') : chip(r.status || 'Active')),
      withClient && r.client_id ? el('p', { class: 'small' }, link(r.client_name || r.client_id, '#/client/' + encodeURIComponent(r.client_id)), r.address ? ' · ' + r.address : '') : null,
      r.problem ? el('p', { class: 'error small' }, label(r.problem.kind) + ' since ' + when(r.problem.at) + (r.problem.detail ? ': ' + r.problem.detail : '')) : null,
      kvs('Uptime (30 days)', r.uptime_pct === '' || r.uptime_pct === undefined ? r.mow_hours_30d + ' h mowed (no schedule set)' : r.uptime_pct + '% · ' + r.mow_hours_30d + ' of ' + r.sched_hours_30d + ' h'),
      kvs('Blades', r.blade_hours + ' of ' + r.blade_limit_hours + ' mowing h' + (r.blade_due ? ' · change due' : '') + (r.last_blade_change ? ' · last changed ' + when(r.last_blade_change) : '')),
      r.last_event ? kvs('Last event', label(r.last_event.kind) + ' · ' + when(r.last_event.at)) : null, handle);
  }

  function clientRobotBlock(d, reload) {
    const robots = d.robots || [], irrEv = d.irrigation_events || [], devs = d.irrigation_devices || [];
    if (!robots.length && !irrEv.length && !devs.length) return null;
    const panel = el('div', { class: 'panel', hidden: true });
    const out = [];
    if (robots.length) {
      out.push(el('h2', {}, robots.length > 1 ? 'Robots' : 'Robot'));
      robots.forEach(r => { out.push(robotCard(r, reload, false), el('h3', { class: 'small' }, 'Last ' + Math.min(20, r.events.length) + ' events'), eventList(r.events, 'rb-events-' + r.robot_id)); });
    }
    if (irrEv.length || devs.length) out.push(el('h2', {}, 'Irrigation'), eventList(irrEv, 'ir-events'));
    out.push(btn('Log robot / irrigation event', () => robotForm(panel, { robots, irrigation: devs, property_id: !devs.length && !robots.length && d.properties && d.properties[0] ? d.properties[0].property_id : '' }, reload), 'btn-ghost', { id: 'rb-log' }), panel);
    return el('section', { id: 'client-robots' }, out);
  }

  async function robotsScreen() {
    screen('Robots', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listRobots', {}]], ([r]) => {
      if (!r.ok) return screen('Robots', el('p', { class: 'error' }, errMsg(r.error)));
      const list = r.data.robots || [], probs = list.filter(x => x.problem).length, blades = list.filter(x => x.blade_due).length;
      return screen('Robots', el('p', { class: 'muted', id: 'rb-summary' }, list.length + ' robot(s) · ' + probs + ' need attention · ' + blades + ' blade change(s) due · blades every ' + r.data.blade_hours + ' mowing h'),
        list.length ? el('div', { id: 'rb-list' }, list.map(x => robotCard(x, () => robotsScreen(), true))) : el('p', { class: 'muted' }, 'No robots yet (Robots tab in WWH Data).'),
        el('p', { class: 'muted small' }, 'Events come from the Navimow emails (Gmail label in Settings ROBOT_MAIL_LABEL), the phone forwarder, or a log by hand.'));
    });
  }

  Object.assign(U, { robotForm, clientRobotBlock, robotKindLabel: label });
  Object.assign(U.officeScreens, { robots: robotsScreen });
})();

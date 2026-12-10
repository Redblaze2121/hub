/* owner.js — Owner/Office screens (spec 7 as decided by Justin on 2026-11-28):
 *   Schedule (Day / Week / Month / Routing, crew filter, Rain day, Add visit, Add task) -> Visit detail (client and property links,
 *   lines, photos/notes, timeline; Move, Skip, Link to agreement, Open in Maps)
 *   Clients (search by name, phone, email or any property address; primary address under each name) -> client page -> Property page
 *   Estimates (status filter) -> Estimate editor (tier, lines, terms, Save / Send / Activate / Cancel, timeline)
 *   Approvals (Clean / Held / Needs info, Approve all clean) and Invoices (status tabs, AR aging, search, New invoice by hand) -> invoice detail
 *   (lines, totals, Stripe links, visits, payments, timeline; Approve, Edit lines, Hold, Record check/cash, Resend, Copy pay link,
 *   Release hold, Void for Owner); billing block on the client page; billing badges on Schedule; Settings (Owner only, session 4;
 *   P4P pass: links into the Team section, team.js). 1.9.0: the property page's measurement / AI / calculator cards, the estimate editor's
 *   "Suggested from measurements" chips and the Settings "Property intelligence" block come from property.js (U.propIntel).
 * Estimates, visits and invoices are separate objects with optional links that can be set at any time.
 * Office sees no prices on visits (the server strips them too). */
(function () {
  'use strict';
  const U = window.WWHApp, { A, CFG, CREWS, SKIP_REASONS, el, btn, link, ext, chip, pill, toast, screen, fmtWhen, addr, fullAddr, mapsUrl, stopMaps, cleanTitle, stopTitle, stopSub, routeLegs, staticMapUrl, errMsg, money, ymdAdd, dow, kv, store } = U;
  const isOwner = () => U.me().role === 'Owner';
  const ADMIN = { revalidate: true };   // pass 19 (M22): admin screens (money, settings, people) always ask the server on open
  const KINDS =['Recurring', 'OneOff', 'Robot', 'Commercial'];
  const KIND_LABEL = { Recurring: 'Recurring service', OneOff: 'One-off job', Robot: 'Robot rental', Commercial: 'Commercial' };
  const AG_STATUSES = ['Draft', 'Sent', 'Viewed', 'Accepted', 'Signed', 'Active', 'Declined', 'Expired'];
  // pass 29 (2): only a mower rental is signed; tips on the steps that are not obvious
  const AG_LABEL = { Signed: 'Signed (mower rental)' };
  const AG_TIPS = { Accepted: 'Client accepted. Ready to activate.', Signed: 'Mower rental agreement signed by the client. Ready to activate.' };
  const CADENCES = ['', 'weekly', 'biweekly', 'monthly', 'once'];
  const today = () => U.me().today;
  const cents = s => { const t = String(s || '').replace(/[$,\s]/g, ''); if (t === '') return ''; const n = Number(t); return isFinite(n) ? Math.round(n * 100) : NaN; };
  const dollars = c => (c === '' || c === undefined || c === null ? '' : (Number(c) / 100).toFixed(2));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const sel = (id, opts, value, extra) => el('select', Object.assign({ id }, extra || {}), opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const field = (label, input) => [el('label', { for: input.id }, label), input];
  // replaceChildren() does not flatten arrays (field() returns two nodes), so every fill goes through here.
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  // Pass 16 (owner: bare ids confuse): "Estimate #A-0001", "Invoice #9500" / "Invoice #INV-0002" wherever an id shows.
  const estLabel = id => 'Estimate #' + id;
  // Pass 16: a photo from the computer (file picker, no camera hint), shrunk like the crew's (crew.js U.downscale), sent through the queue.
  // Pass 17: opts.crewVisible (true / false) adds the "Crew can see this" toggle with that default (on for site visits); it rides on the
  // photo event's payload and goes to uploadPhoto as crew_visible (contract 2: uploadPhoto = the uploadMedia alias).
  function officePhotoPanel(panel, refs, done, cancel, opts) {
    let blob = null;
    const prev = el('div', { class: 'preview' }), cap = el('input', { id: 'vp-cap', type: 'text', maxlength: '300', placeholder: 'Optional' });
    const vis = opts && opts.crewVisible !== undefined && U.crewVisibleBox ? U.crewVisibleBox('vp-crew', opts.crewVisible) : null;
    const save = btn('Save photo', async () => {
      if (!blob) return;
      save.disabled = true;
      const ev = await U.tap('photo', Object.assign({}, refs, { payload: Object.assign({ caption: cap.value.trim() }, vis ? { crew_visible: vis.input.checked } : {}) }), { blob });
      if (!ev) { save.disabled = false; return; }   // pass 19 (H9)
      if (opts && opts.onSaved) await opts.onSaved(ev);   // pass 25: a checklist photo item learns its photo before the page reloads
      toast('Photo saved; it uploads now'); done();
    }, 'btn-primary', { id: 'vp-save', disabled: true });
    const input = el('input', { id: 'vp-file', type: 'file', accept: 'image/*', onchange: async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      fill(prev, el('p', { class: 'muted' }, 'Preparing…'));
      try { blob = U.downscale ? await U.downscale(f) : f; fill(prev, el('img', { src: URL.createObjectURL(blob), alt: 'Photo preview' }), el('p', { class: 'muted' }, Math.round(blob.size / 1024) + ' KB')); save.disabled = false; }
      catch (err) { fill(prev, el('p', { class: 'error' }, err.message)); }
    } });
    fill(panel, el('h2', {}, (opts && opts.title) || 'Photo'), el('label', { for: 'vp-file' }, 'Pick a photo from this computer or phone'), input, prev, el('label', { for: 'vp-cap' }, 'Caption'), cap,
      vis ? vis.node : null, el('div', { class: 'grid2' }, save, cancel));
    input.focus();
  }
  /* Pass 17 (contract 9): a note for the crew without a photo -> addMediaNote (Owner / Office; needs a connection). With the toggle off on a
   * visit page, the note stays an office note on the visit's timeline (the queued note event, as before). refs: {visit_id?, property_id?}. */
  function crewNotePanel(panel, refs, done, cancel, opts) {
    const ip = opts.idp || 'mn', ta = el('textarea', { id: ip + '-text', rows: '3', maxlength: '1000', placeholder: 'e.g. Edge the back bed with steel; leave the iris by the gate' });
    const vis = U.crewVisibleBox(ip + '-crew', !!opts.crewVisible), out = el('div', { 'aria-live': 'polite' });
    const go = btn('Save note', async () => {
      const text = ta.value.trim();
      if (!text) return ta.focus();
      if (!vis.input.checked && opts.queueNote) { go.disabled = true; await opts.queueNote(text); return; }
      go.disabled = true;
      const r = await A.call('addMediaNote', Object.assign({}, refs, { text, crew_visible: vis.input.checked }));
      go.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      toast(vis.input.checked ? 'Note saved · the crew sees it on the Job screen' : 'Note saved (office only)'); done();
    }, 'btn-primary', { id: ip + '-save' });
    fill(panel, el('h2', {}, opts.title || 'Note'), field(opts.label || 'Note', ta), vis.node, out, el('div', { class: 'grid2' }, go, cancel));
    ta.focus();
  }
  let quoteOpts = null;
  // Catalog, tiers and templates change rarely: a saved copy under 10 minutes old is used without a call (perf pass).
  async function options() {
    if (quoteOpts) return quoteOpts;
    const hit = await A.cacheGet(A.keyOf('quoteOptions', {})).catch(() => null);
    if (hit && Date.now() - hit.at < 600e3) return (quoteOpts = hit.data);
    const r = await A.fetchFor('quoteOptions', {});
    quoteOpts = r.ok ? r.data : hit ? hit.data : null;
    return quoteOpts;
  }

  /* ======================= Schedule ======================= */

  const mondayOf = d => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return ymdAdd(d, -((w + 6) % 7)); };
  const monthName = d => new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const nice = d => dow(d) + ' ' + new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const isTask = v => v.kind === 'Task';

  /* Pass 16 (P0): the row is U.vrow (app.js), the same component as Week, Routing and the crew Route. Bold title = service + client;
   * the muted line under it = kind (recurring / one-off / rain makeup), planned minutes, price (Owner, when the list has it) and the address.
   * Under 600 px the status pill, Maps, Assign ▾ and Move ▾ sit on their own line under the title. opts.assign = {team, reload} (pass 12);
   * opts.move = reload (pass 16). */
  const KIND_WORD = { Recurring: 'Recurring', OneOff: 'One-off', Makeup: 'Rain makeup', Callback: 'Callback', SiteVisit: 'Site visit', Robot: 'Robot', Commercial: 'Commercial' };
  function rowTitle(s) {
    const v = s.visit, svc = cleanTitle(v.title);
    if (isTask(v)) return [el('span', { class: 'vrow-svc' }, svc || 'Task')];
    return [el('span', { class: 'vrow-svc' }, svc || s.client_name || 'Stop'), svc && s.client_name ? [el('span', { class: 'vrow-dot', 'aria-hidden': 'true' }, ' · '), el('span', { class: 'vrow-cli' }, s.client_name)] : null];
  }
  function rowSub(s) {
    const v = s.visit;
    if (isTask(v)) return ['Task', v.crew, v.est_minutes ? v.est_minutes + ' min' : ''].filter(Boolean).join(' · ');
    // pass 17 (contract 7): a site visit says what it is for (and when, if a time was set)
    const pur = s.purpose || v.purpose || '', why = v.kind === 'SiteVisit' ? [String(v.title || '').indexOf(pur) < 0 ? pur : '', v.start_time || ''].filter(Boolean).join(' · ') : '';
    return [KIND_WORD[v.kind] || v.kind, why, v.est_minutes ? v.est_minutes + ' min' : '', isOwner() && v.price_cents !== '' && v.price_cents !== undefined ? money(v.price_cents) : '',
      addr(s.property) || 'No address'].filter(Boolean).join(' · ');
  }
  function visitRow(s, n, opts) {
    const v = s.visit, task = isTask(v), host = el('div', { class: 'menu-host' }), t = stopTitle(s);
    const canAssign = opts && opts.assign && ASSIGNABLE.indexOf(v.status) >= 0, canMove = opts && opts.move && U.MOVABLE.indexOf(v.status) >= 0;
    return U.vrow({ id: v.visit_id, href: '#/visit/' + encodeURIComponent(v.visit_id), num: n, cls: task ? 'stop-task' : '', title: rowTitle(s), sub: rowSub(s),
      extra: s.who ? el('span', { class: 'who' }, s.who) : null, pill: pill(v),
      acts: [stopMaps(s) ? ext('Maps', stopMaps(s), 'btn btn-ghost btn-maps') : null,
        canAssign ? U.tip(btn(s.col ? 'Reassign ▾' : 'Assign ▾', () => { if (host.querySelector('.move-menu')) fill(host); assignMenu(s, opts.assign.team, host, opts.assign.reload); }, 'btn-ghost row-assign',
          { 'aria-haspopup': 'true', 'aria-label': (s.col ? 'Reassign: ' : 'Assign: ') + t }), 'Give this stop to another person (one tap)') : null,
        canMove ? U.tip(btn('Move ▾', () => { if (host.querySelector('[role=menu]:not(.move-menu)')) fill(host); U.moveMenu(v, t, host, opts.move); }, 'btn-ghost row-move',
          { 'aria-haspopup': 'true', 'aria-label': 'Move: ' + t, 'data-vid': v.visit_id }), 'Move this stop to tomorrow, the next work day or a date you pick') : null],
      after: host });
  }

  /* ---------- pass 12: assign (Day columns, Day list, visit page) ---------- */
  const ASSIGNABLE = ['Planned', 'Moved', 'InProgress', 'Hold'];
  // Who can take a stop: active crew first, then the Owner (and Office) — one tap each; "Unassigned" takes it off everyone.
  const assignees = team => (team || []).filter(e => e.role === 'Crew').concat((team || []).filter(e => e.role !== 'Crew'));
  async function assignTo(s, empId, reload) {
    const v = s.visit, res = await A.call('assignVisit', { visit_id: v.visit_id, employee_id: empId });
    if (!res.ok) { toast(errMsg(res.error)); return false; }
    toast(empId ? 'Assigned to ' + (res.data.who || empId) + ': ' + stopTitle(s) : 'Unassigned: ' + stopTitle(s));
    A.forceFresh(); reload();
    return true;
  }
  function assignMenu(s, team, host, reload) {
    if (host.firstChild) { fill(host); return; }   // a second tap closes it
    const cur = s.col || '';
    fill(host, el('div', { class: 'assign-menu', role: 'menu', 'aria-label': 'Assign ' + stopTitle(s) },
      assignees(team).map(e => btn(e.name + (e.role !== 'Crew' ? ' (' + e.role + ')' : e.crew ? ' · ' + e.crew : ''), () => { fill(host); assignTo(s, e.employee_id, reload); }, 'btn-ghost',
        { role: 'menuitem', 'data-emp': e.employee_id, 'aria-current': e.employee_id === cur ? 'true' : false })),
      btn('Unassigned', () => { fill(host); assignTo(s, '', reload); }, 'btn-ghost', { role: 'menuitem', 'data-emp': '', 'aria-current': cur === '' ? 'true' : false })));
    const first = host.querySelector('button'); if (first) first.focus();
  }

  /**
   * Day as crew columns (pass 12): Unassigned + one column per active Crew employee (+ the Owner / Office when a stop is theirs). The server
   * says which column a stop is in (getSchedule stop.col: an assigned person, else the one active member of its crew, else ''). Desktop drags
   * a card to another column (HTML5 drag and drop); every width has the one-tap "Assign ▾" menu; at <= 700 px the columns stack.
   */
  /* ---------- pass 13: dispatch suggestions (Dispatch.gs). Proposals only; Apply all / Apply per stop -> applyAssignments. ---------- */
  let SUGG = null;   // {date, data} for the day on screen; cleared on Apply / Clear / another day
  async function suggestFor(date, reload) {
    const res = await A.call('suggestAssignments', { date });
    if (!res.ok) { toast(errMsg(res.error)); return; }
    SUGG = { date, data: res.data };
    if (!res.data.proposals.length) toast(res.data.unplaced.length ? 'No suggestion: ' + res.data.unplaced.length + ' stop(s) nobody can take' : 'Nothing unassigned');
    reload();
  }
  async function applySugg(date, list, reload) {
    const res = await A.call('applyAssignments', { date, assignments: list.map(p => ({ visit_id: p.visit_id, employee_id: p.employee_id })) });
    if (!res.ok) { toast(errMsg(res.error)); return; }
    toast('Assigned ' + res.data.count + ' stop' + (res.data.count === 1 ? '' : 's'));
    if (SUGG && SUGG.date === date) {
      const done = {}; res.data.applied.forEach(x => { done[x.visit_id] = true; });
      SUGG.data.proposals = SUGG.data.proposals.filter(p => !done[p.visit_id]);
      if (!SUGG.data.proposals.length) SUGG = null;
    }
    A.forceFresh(); reload();
  }
  function suggestBar(date, reload) {
    const sg = SUGG && SUGG.date === date ? SUGG.data : null;
    const ask = U.tip(btn(sg ? 'Suggest again' : 'Suggest assignments', () => suggestFor(date, reload), sg ? 'btn-ghost' : 'btn-primary', { id: 'sugg-btn' }), 'Suggests who takes each unassigned stop (skills, free hours, drive time); nothing changes until you tap a suggestion');
    if (!sg) return el('div', { class: 'sugg-bar', id: 'sugg-bar' }, ask);
    return el('div', { class: 'sugg-bar card', id: 'sugg-bar', role: 'status' },
      sg.summary_ai ? el('p', { class: 'sugg-ai', id: 'sugg-ai' }, el('span', { class: 'chip' }, 'AI'), ' ', sg.summary_ai) : null,
      el('p', { class: 'small', id: 'sugg-count' }, sg.proposals.length + ' suggestion' + (sg.proposals.length === 1 ? '' : 's') +
        (sg.unplaced.length ? ' · ' + sg.unplaced.length + ' stop' + (sg.unplaced.length === 1 ? '' : 's') + ' nobody can take' : '') + '. Nothing changes until you apply.'),
      el('div', { class: 'grid2' }, sg.proposals.length ? btn('Apply all (' + sg.proposals.length + ')', () => applySugg(date, sg.proposals, reload), 'btn-primary', { id: 'sugg-apply-all' }) : ask,
        btn('Clear', () => { SUGG = null; reload(); }, 'btn-ghost', { id: 'sugg-clear' })));
  }
  function suggLine(s, date, reload) {
    const sg = SUGG && SUGG.date === date ? SUGG.data : null;
    if (!sg) return null;
    const p = sg.proposals.find(x => x.visit_id === s.visit.visit_id), u = sg.unplaced.find(x => x.visit_id === s.visit.visit_id);
    if (p) return el('div', { class: 'sugg-line', 'data-emp': p.employee_id }, el('span', {}, '→ ' + p.reason),
      btn('Apply', () => applySugg(date, [p], reload), 'btn-primary btn-sm', { 'aria-label': 'Apply: ' + p.name + ' takes ' + stopTitle(s) }));
    if (u) return el('div', { class: 'sugg-line sugg-none' }, 'No suggestion: ' + u.why);
    return null;
  }

  const UNASSIGNED_WARN = 2, UNASSIGNED_BAD = 4;
  const openForCount = s => ['Planned', 'Moved'].indexOf(s.visit.status) >= 0;
  function dayColumns(stops, team, crew, reload, date) {
    const narrow = window.matchMedia('(max-width: 700px)').matches;
    const cols = [{ id: '', name: 'Unassigned' }].concat(team.filter(e => e.role === 'Crew' && (!crew || e.crew === crew)).map(e => ({ id: e.employee_id, name: e.name, sub: e.crew })));
    const known = {}; cols.forEach(c => { known[c.id] = true; });
    stops.forEach(s => { const e = team.find(x => x.employee_id === s.col); if (s.col && !known[s.col] && e) { known[s.col] = true; cols.push({ id: e.employee_id, name: e.name, sub: e.role !== 'Crew' ? e.role : e.crew }); } });
    let dragId = '';
    const box = el('div', { class: 'daycols', id: 'daycols' });
    cols.forEach(c => {
      const mine = stops.filter(s => (s.col || '') === c.id && (c.id || known[s.col || ''] || !s.col)), open = mine.filter(openForCount).length;
      const tone = c.id === '' ? (open >= UNASSIGNED_BAD ? ' col-bad' : open >= UNASSIGNED_WARN ? ' col-warn' : '') : '';
      const col = el('section', { class: 'daycol', 'data-col': c.id, 'aria-label': c.name + ': ' + mine.length + ' stop(s)',
        ondragover: e => { if (narrow) return; e.preventDefault(); col.classList.add('drop-here'); },
        ondragleave: () => { col.classList.remove('drop-here'); },
        ondrop: e => { if (narrow) return; e.preventDefault(); col.classList.remove('drop-here');
          let id = dragId; try { id = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || dragId; } catch (x) { /* old browsers */ }
          const s = stops.find(x => x.visit.visit_id === id); dragId = '';
          if (s && (s.col || '') !== c.id && ASSIGNABLE.indexOf(s.visit.status) >= 0) assignTo(s, c.id, reload); } },
        el('h2', { class: 'daycol-h' + tone, id: c.id ? 'col-' + c.id : 'col-unassigned' }, el('span', {}, c.name), el('span', { class: 'small' }, c.id ? String(mine.length) : open + ' open')),
        el('ul', {}, mine.map(s => {
          const v = s.visit, host = el('div', { class: 'menu-host' }), can = ASSIGNABLE.indexOf(v.status) >= 0;
          const sl = c.id === '' ? suggLine(s, date, reload) : null;   // pass 13
          const li = el('li', { class: 'dcard' + (isTask(v) ? ' stop-task' : '') + (sl && !sl.classList.contains('sugg-none') ? ' dcard-suggest' : ''), 'data-id': v.visit_id, draggable: !narrow && can ? 'true' : false,
            ondragstart: e => { dragId = v.visit_id; li.classList.add('dragging'); try { e.dataTransfer.setData('text/plain', v.visit_id); e.dataTransfer.effectAllowed = 'move'; } catch (x) { /* old browsers */ } },
            ondragend: () => { li.classList.remove('dragging'); } },
            el('a', { class: 'dcard-t', href: '#/visit/' + encodeURIComponent(v.visit_id) }, stopTitle(s)),
            el('span', { class: 'stop-sub' }, isTask(v) ? 'Task' + (v.est_minutes ? ' · ' + v.est_minutes + ' min' : '') : stopSub(s) || 'No address'),
            el('span', {}, pill(v)), s.who ? el('span', { class: 'who' }, s.who) : null, sl,
            el('div', { class: 'dcard-acts' }, stopMaps(s) ? ext('Maps', stopMaps(s), 'btn btn-ghost btn-sm') : null,
              can ? U.tip(btn(s.col ? 'Reassign ▾' : 'Assign ▾', () => { if (host.querySelector('.move-menu')) fill(host); assignMenu(s, team, host, reload); }, 'btn-ghost btn-sm', { 'aria-haspopup': 'true', 'aria-label': (s.col ? 'Reassign: ' : 'Assign: ') + stopTitle(s) }), 'Give this stop to another person (one tap)') : null,
              U.MOVABLE.indexOf(v.status) >= 0 ? btn('Move ▾', () => { if (host.querySelector('[role=menu]:not(.move-menu)')) fill(host); U.moveMenu(v, stopTitle(s), host, reload); }, 'btn-ghost btn-sm row-move',
                { 'aria-haspopup': 'true', 'aria-label': 'Move: ' + stopTitle(s), 'data-vid': v.visit_id }) : null),
            host);
          return li;
        }), mine.length ? null : el('li', { class: 'muted small' }, 'No stops.')));
      box.append(col);
    });
    return box;
  }

  function rainPanel(panel, date, reload) {
    const d = el('input', { id: 'rain-date', type: 'date', value: date, required: true });
    const c = sel('rain-crew', [['', 'All crews']].concat(CREWS), '');
    const go = btn('Mark rain day', async () => {
      if (!d.value) return;
      const who = c.value || 'all crews';
      if (!confirm('Rain day ' + d.value + ' for ' + who + '?\n\nEvery planned or started stop that day becomes Skipped (Rain) and gets a makeup visit on the next work day.')) return;
      go.disabled = true;
      const r = await A.call('rainDay', c.value ? { date: d.value, crew: c.value } : { date: d.value });
      go.disabled = false;
      if (!r.ok) { toast(errMsg(r.error)); return; }
      panel.hidden = true;
      toast(r.data.skipped + ' stop(s) skipped · ' + r.data.makeups.length + ' makeup(s)' + (r.data.held.length ? ' · ' + r.data.held.length + ' held' : ''));
      reload();
      // pass 23b (Codex 12-08c S5): makeups the server did not create because they would fall after the rule's season end
      const pe = Array.isArray(r.data.past_end) ? r.data.past_end : [];
      if (pe.length) {
        document.querySelectorAll('#rain-pastend').forEach(x => x.remove());
        const t = el('div', { class: 'toast toast-act', role: 'status', id: 'rain-pastend' }, el('span', {}, pe.length + ' makeup(s) not created: past the season end. '),
          el('a', { href: '#/season', class: 'btn btn-sm toast-btn', id: 'rain-pastend-season', onclick: () => t.remove() }, 'Season'));
        document.body.append(t); setTimeout(() => t.remove(), 12000);
      } else if (U.waitFillToast) setTimeout(() => U.waitFillToast(r.data.date || d.value, r.data.wait_fill_count), 2700);   // pass 25: the freed day can take waiting jobs (after the toast above)
    }, 'btn-amber', { id: 'rain-go' });
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Rain day'), field('Date', d), field('Crew', c), el('div', { class: 'grid2' }, go, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    d.focus();
  }

  function taskPanel(panel, date, crew, reload) {
    const t = el('input', { id: 'task-title', type: 'text', maxlength: '200', placeholder: 'e.g. Sharpen blades' });
    const d = el('input', { id: 'task-date', type: 'date', value: date });
    const c = sel('task-crew', CREWS, crew || 'Maintenance');
    const m = el('input', { id: 'task-min', type: 'number', min: '0', step: '5', inputmode: 'numeric' });
    const n = el('textarea', { id: 'task-notes', rows: '2', maxlength: '1000' });
    const out = el('div', {});
    const go = btn('Add task', async () => {
      if (!t.value.trim()) { fill(out, el('p', { class: 'error' }, 'Give the task a title.')); t.focus(); return; }
      go.disabled = true;
      const r = await A.call('addTask', { title: t.value.trim(), date: d.value, crew: c.value, est_minutes: m.value ? Number(m.value) : '', notes: n.value.trim() });
      go.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      panel.hidden = true; toast('Task added for ' + c.value); reload();
    }, 'btn-primary');
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Add task (no client, no charge)'), field('Title', t), field('Date', d), field('Crew', c), field('Minutes (optional)', m), field('Notes for the crew', n),
      out, el('div', { class: 'grid2' }, go, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    t.focus();
  }

  // Client search -> property -> title/date/crew (+ price for Owner, + agreement link). preset: {client_id, property_id, agreement_id, title}
  function clientPicker(onPick, label) {
    const q = el('input', { id: 'pick-q', type: 'search', placeholder: 'Name, phone, email or address', autocomplete: 'off' }), list = el('div', {});
    let t = null, seq = 0;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
      const my = ++seq, v = q.value.trim();
      if (!v) return fill(list);
      const r = await A.call('listClients', { q: v, limit: 8 });
      if (my !== seq) return;
      if (!r.ok) return fill(list, errBox(r.error));
      fill(list, el('ul', { class: 'plain picks' }, r.data.clients.map(c => el('li', {}, btn(c.display_name + (c.address ? ' · ' + c.address : c.billing_city ? ' · ' + c.billing_city : '') +
        (c.match_hint ? ' (' + c.match_hint + ')' : ''), () => onPick(c), 'btn-ghost btn-pick')))));
    }, 250); });
    return [el('label', { for: 'pick-q' }, label || 'Client'), q, list];
  }

  function visitPanel(panel, date, reload, preset) {
    preset = preset || {};
    const out = el('div', {}), body = el('div', {});
    const close = btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost');
    async function withClient(clientId, name) {
      fill(body, el('p', { class: 'muted' }, 'Loading ' + (name || clientId) + '…'));
      const r = await A.call('getClient', { client_id: clientId });
      if (!r.ok) return fill(body, errBox(r.error));
      const props = r.data.properties || [], ags = (r.data.agreements || []).filter(g => ['Accepted', 'Signed', 'Active', 'Draft', 'Sent', 'Viewed'].indexOf(g.status) >= 0);
      if (!props.length) return fill(body, el('p', { class: 'error' }, 'This client has no property yet.'));
      const p = sel('v-prop', props.map(x => [x.property_id, (x.label ? x.label + ' · ' : '') + addr(x)]), preset.property_id || props[0].property_id);
      const ti = el('input', { id: 'v-title', type: 'text', maxlength: '200', value: preset.title || '' });
      const d = el('input', { id: 'v-date', type: 'date', value: date });
      const c = sel('v-crew', [['', 'Property crew']].concat(CREWS), '');
      const pr = el('input', { id: 'v-price', type: 'text', inputmode: 'decimal', placeholder: '0.00' });
      const ag = sel('v-ag', [['', 'No agreement']].concat(ags.map(g => [g.agreement_id, estLabel(g.agreement_id) + ' · ' + (KIND_LABEL[g.kind] || g.kind) + ' · ' + g.status])), preset.agreement_id || '');
      const go = btn('Add visit', async () => {
        if (!ti.value.trim()) { fill(out, el('p', { class: 'error' }, 'Give the visit a title.')); ti.focus(); return; }
        const args = { property_id: p.value, date: d.value, title: ti.value.trim() };
        if (c.value) args.crew = c.value;
        if (ag.value) args.agreement_id = ag.value;
        if (isOwner() && pr.value.trim()) { const v = cents(pr.value); if (isNaN(v)) { fill(out, el('p', { class: 'error' }, 'Price is not a number.')); return; } args.price_cents = v; }
        go.disabled = true;
        const res = await A.call('addVisit', args);
        go.disabled = false;
        if (!res.ok) return fill(out, errBox(res.error));
        panel.hidden = true; toast('Visit added'); location.hash = '#/visit/' + encodeURIComponent(res.data.visit.visit_id);
        if (reload) reload();
      }, 'btn-primary');
      fill(body, el('p', {}, el('strong', {}, r.data.client.display_name)), field('Property', p), field('Title', ti), field('Date', d), field('Crew', c),
        isOwner() ? field('Price (optional, $)', pr) : null, field('Agreement (optional)', ag), out, el('div', { class: 'grid2' }, go, close));
      ti.focus();
    }
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Add visit'), body);
    if (preset.client_id) withClient(preset.client_id);
    else fill(body, ...clientPicker(c => withClient(c.client_id, c.display_name)), close);
  }

  function scheduleArgs(args, todayYmd) {
    let [mode, date] = args || [];
    if (/^\d{4}-\d{2}-\d{2}$/.test(mode || '')) { date = mode; mode = 'day'; }
    if (['day', 'week', 'month', 'routing'].indexOf(mode) < 0) mode = store.get('schedMode') || 'day';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) date = todayYmd || today();
    return { mode, date };
  }
  // The getSchedule window for a Schedule hash; app.js asks for the same one in the bootstrap call on open.
  function scheduleWindow(args, todayYmd) {
    const { mode, date } = scheduleArgs(args, todayYmd);
    let from = date, to = date;
    if (mode === 'week') { from = mondayOf(date); to = ymdAdd(from, 6); }
    if (mode === 'month') { from = mondayOf(date.slice(0, 8) + '01'); to = ymdAdd(from, 41); }
    return { mode, date, from, to };
  }
  U.scheduleWindow = scheduleWindow;

  async function schedule(args) {
    const { mode, date } = scheduleArgs(args);
    store.set('schedMode', mode);
    if (mode === 'routing') return routing(date);
    const crew = store.get('crewFilter'), reload = () => schedule([mode, date]);
    const go = (m, d) => '#/schedule/' + m + '/' + d;
    const step = mode === 'day' ? 1 : mode === 'week' ? 7 : 0;   // routing returned above
    const prevD = step ? ymdAdd(date, -step) : ymdAdd(date.slice(0, 8) + '01', -1).slice(0, 8) + '01', nextD = step ? ymdAdd(date, step) : ymdAdd(date.slice(0, 8) + '28', 7).slice(0, 8) + '01';
    const panel = el('div', { class: 'panel', hidden: true });
    const crewSel = sel('crew-filter', [['', 'All crews']].concat(CREWS), crew, { onchange: e => { store.set('crewFilter', e.target.value); reload(); } });
    // pass 12: Day as crew Columns (default on a laptop) or the List (default on a phone); the choice is remembered on this device
    const dayView = ['list', 'columns'].indexOf(store.get('dayView')) >= 0 ? store.get('dayView') : (window.matchMedia('(max-width: 700px)').matches ? 'list' : 'columns');
    const dayToggle = mode === 'day' ? el('div', { class: 'seg', role: 'group', 'aria-label': 'Day as', id: 'day-view' },
      U.tip(btn('One list', () => { store.set('dayView', 'list'); reload(); }, 'btn-toggle', { 'aria-pressed': String(dayView === 'list'), 'data-view': 'list' }), 'Every stop of the day in one list, in route order'),
      U.tip(btn('By crew', () => { store.set('dayView', 'columns'); reload(); }, 'btn-toggle', { 'aria-pressed': String(dayView === 'columns'), 'data-view': 'columns' }), 'One column per person, so you can drag a stop from one to another')) : null;   // pass 28: was List / Columns
    /* Pass 17 (owner 12-03: ~600 px of controls before the first job on a phone): under 600 px the toolbar is the view switch and one date
     * row (‹ date · N stops ›, More ▾); crew filter, List / Columns, Today, Rain / Push and the Add buttons live in the "More" sheet that
     * opens under it. From 600 px the More part is always shown (the button hides) and the bar looks as before. */
    const more = el('div', { class: 'sched-more', id: 'sched-more', role: 'group', 'aria-label': 'More schedule controls' },
      // pass 25 (waitlist.js): Waiting (N) with its overdue / due-soon badge (nav_counts, no call); on a phone it sits under More ▾ (the More
      // button then carries the overdue / due-soon number), so the first job still starts high on the screen
      U.waitButton ? el('div', { class: 'sched-wait' }, U.tip(U.waitButton(panel, { date, crew, reload }), 'Jobs waiting for a day: see what fits today and schedule them')) : null,
      dayToggle,
      el('div', { class: 'grid2 tight sched-today-crew' }, el('div', { class: 'sched-crew' }, el('label', { for: 'crew-filter', class: 'visually-hidden' }, 'Crew'), crewSel),
        U.tip(link('Today', go(mode, today()), 'btn btn-ghost sched-today'), 'Back to today')),
      // pass 16: a rain day's other answer on the Day view: push every unfinished stop to the next work day (a dry run first shows the load there)
      el('div', { class: mode === 'day' ? 'grid2 day-acts' : 'grid3 day-acts' }, U.tip(btn('Rain day…', () => rainPanel(panel, date, reload), 'btn-amber', { id: 'rain-day' }), 'Mark this day\'s open stops skipped for rain and add a makeup visit for each on the next work day'),
        mode === 'day' ? U.tip(btn('Push day → ' + dow(U.nextWorkDay(date)) + '…', () => pushPanel(panel, date, reload), 'btn-ghost', { id: 'push-day' }), 'Move every open stop on this day to the next work day') : null,
        btn('Add visit…', () => visitPanel(panel, date, reload), 'btn-primary', { id: 'add-visit' }), btn('Add task…', () => taskPanel(panel, date, crew, reload), 'btn-sage', { id: 'add-task' }),
        // pass 17 (contract 7): a site visit (client -> property -> date / time -> purpose -> who) from the same Add row
        // (stopPropagation: the sheet opens inside this click; the page's click-outside handler must not close it straight away)
        U.siteVisitSheet ? btn('Add site visit…', e => e.stopPropagation() || U.siteVisitSheet({ pick: true, date: date >= today() ? date : today(), purpose: 'Estimate / look at the property' }, () => { A.forceFresh(); reload(); }), 'btn-ghost', { id: 'add-sitevisit' }) : null));
        // pass 29 (2): Season left the Schedule header (and the avatar menu); it lives in Settings → Season
    const moreBtn = btn('More ▾', () => { const open = !more.classList.contains('open'); more.classList.toggle('open', open); moreBtn.setAttribute('aria-expanded', String(open));
      moreBtn.firstChild.textContent = open ? 'Less ▴' : 'More ▾'; store.set('schedMore', open ? '1' : ''); }, 'btn-ghost btn-sm sched-more-btn', { id: 'sched-more-btn', 'aria-expanded': 'false', 'aria-controls': 'sched-more' });
    if (U.waitMoreBadge) U.waitMoreBadge(moreBtn);
    if (store.get('schedMore') === '1') { more.classList.add('open'); moreBtn.setAttribute('aria-expanded', 'true'); moreBtn.firstChild.textContent = 'Less ▴'; }
    // pass 28: at 900 px and wider the header is two compact rows (CSS): date, Day / Week / Month, Today, crew; then the actions
    const top = [flagsBar(), el('div', { class: 'sched-head', id: 'sched-head' },
      el('div', { class: 'sched-bar', id: 'sched-bar' }, viewSeg(mode, date, go),
        el('div', { class: 'row sched-date' }, el('a', { href: go(mode, prevD), class: 'btn btn-ghost btn-sm', 'aria-label': 'Previous ' + mode, id: 'sched-prev' }, '‹'),
          el('strong', { class: 'sched-title' }, mode === 'day' ? nice(date) : mode === 'week' ? 'Week of ' + nice(mondayOf(date)) : monthName(date), el('span', { class: 'sched-n muted', id: 'sched-n' })),
          el('a', { href: go(mode, nextD), class: 'btn btn-ghost btn-sm', 'aria-label': 'Next ' + mode, id: 'sched-next' }, '›'), moreBtn)),
      el('span', { class: 'sched-break', 'aria-hidden': 'true' }), more), panel];
    screen('Schedule', top, el('p', { class: 'muted' }, 'Loading…'));
    const { from, to } = scheduleWindow([mode, date]);
    // pass 16 (contract 5): Month asks for counts per day by category only (no visit rows): a small reply for six weeks
    const req = mode === 'month' ? { from, to, mode: 'month' } : { from, to };
    return U.swr([['getSchedule', req]], ([r]) => drawSchedule(r, { mode, date, from, to, crew, top, reload, go, dayView }));
  }

  // Pass 16: Push day. pushDay {dry:true} first ("N stops move; Tue would have X stops / Y h of Z h"), then Confirm -> pushDay. Never Done / Skipped.
  async function pushPanel(panel, date, reload) {
    const to = U.nextWorkDay(date), out = el('div', { id: 'push-out', 'aria-live': 'polite' }, el('p', { class: 'muted' }, 'Checking ' + nice(to) + '…'));
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Push ' + nice(date) + ' → ' + nice(to)), out, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost', { id: 'push-cancel' }));
    const r = await A.call('pushDay', { date, to_date: to, only_unfinished: true, dry: true });
    if (!r.ok) return fill(out, errBox(r.error));
    const d = r.data, L = d.target_load || {}, h = m => (Math.round((Number(m) || 0) / 6) / 10).toString(), over = L.over !== undefined ? !!L.over : L.capacity_minutes && L.budget_minutes > L.capacity_minutes;
    if (!d.moved) return fill(out, el('p', { class: 'muted', id: 'push-none' }, 'Nothing to push: every stop on ' + nice(date) + ' is done, skipped or started.'));
    const go = btn('Push ' + d.moved + ' stop' + (d.moved === 1 ? '' : 's') + ' to ' + dow(d.to_date || to), async () => {
      go.disabled = true;
      const res = await A.call('pushDay', { date, to_date: d.to_date || to, only_unfinished: true });
      go.disabled = false;
      if (!res.ok) return fill(out, errBox(res.error));
      panel.hidden = true;
      toast(res.data.moved + ' stop(s) moved to ' + nice(d.to_date || to) + (res.data.refused ? ' · ' + res.data.refused + ' stayed (started)' : ''));
      A.forceFresh(); reload();
      if (U.waitFillToast) setTimeout(() => U.waitFillToast(date, res.data.wait_fill_count), 2700);   // pass 25: after the toast above

    }, over ? 'btn-amber' : 'btn-primary', { id: 'push-go' });
    fill(out, el('p', { id: 'push-summary' }, d.moved + ' stop' + (d.moved === 1 ? '' : 's') + ' move' + (d.moved === 1 ? 's' : '') + '; ' + nice(d.to_date || to) + ' would have ' + L.stops + ' stops / ' +
      h(L.budget_minutes) + ' h of ' + h(L.capacity_minutes) + ' h.'), d.refused ? el('p', { class: 'muted small' }, d.refused + ' started stop(s) stay on ' + nice(date) + '.') : null,
      over ? el('p', { class: 'error', id: 'push-over' }, 'That day would be over capacity by ' + h(L.budget_minutes - L.capacity_minutes) + ' h.') : null, go);
    go.focus();
  }

  // Pass 16 month cell colours (proposal in the backlog): mowing green, treatments orange, projects purple, urgent red.
  const CATS = [['mow', 'Mowing'], ['treatment', 'Treatment'], ['project', 'Project'], ['urgent', 'Urgent'], ['other', 'Other']];   // other: grey (server category it could not place)
  // Pass 19: ONE classification path, the server's (getSchedule {mode:'month'} -> days[date].by_cat, also what bootstrap primes). The local
  // classification from visit rows is gone: a reply that is not the month shape is an error here, never a silently empty month.
  const monthDays = r => (r.data && r.data.mode === 'month' && r.data.days && typeof r.data.days === 'object' ? r.data.days : null);

  function drawSchedule(r, { mode, date, from, to, crew, top, reload, go, dayView }) {
    if (!r.ok) return screen('Schedule', top, errBox(r.error), btn('Try again', reload, 'btn-primary'));
    if (mode === 'month') {
      const days = monthDays(r), month = date.slice(0, 7), cells = [];
      if (!days) return screen('Schedule', top, errBox({ code: 'bad_response', message: 'The month counts did not come back in the month shape. Tap Try again.' }), btn('Try again', () => { A.forceFresh(); reload(); }, 'btn-primary', { id: 'month-retry' }));
      for (let d = from; d <= to; d = ymdAdd(d, 1)) {
        const c = days[d] || { total: 0, done: 0, skipped: 0, by_cat: {} }, bc = c.by_cat || {}, sk = c.skipped || 0, dn = c.done || 0;
        const parts = CATS.filter(([k]) => bc[k] > 0);
        cells.push(el('a', { class: 'mday' + (d.slice(0, 7) !== month ? ' mday-out' : '') + (d === today() ? ' mday-today' : ''), href: go('day', d), 'data-date': d,
          'aria-label': nice(d) + ': ' + c.total + ' stops' + (parts.length ? ' (' + parts.map(([k, w]) => bc[k] + ' ' + w.toLowerCase()).join(', ') + ')' : '') + (dn ? ', ' + dn + ' done' : '') + (sk ? ', ' + sk + ' skipped' : '') },
          el('span', { class: 'mday-n' }, String(Number(d.slice(8)))), el('span', { class: 'mday-c' }, c.total ? String(c.total) : '·'),
          parts.length ? el('span', { class: 'mday-cats', 'aria-hidden': 'true' }, parts.map(([k]) => el('span', { class: 'mc mc-' + k }, String(bc[k])))) : null,
          sk ? el('span', { class: 'mday-s' }, sk + ' skip') : null));
      }
      return screen('Schedule', top,
        el('p', { class: 'legend small', id: 'month-legend' }, CATS.map(([k, w]) => el('span', { class: 'mleg' }, el('span', { class: 'mc mc-' + k }, '■'), ' ' + w))),
        crew ? el('p', { class: 'muted small' }, 'Month counts cover every crew.') : null,
        el('div', { class: 'month-head' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => el('span', {}, x))), el('div', { class: 'month', role: 'list', id: 'month-grid' }, cells));
    }
    const stops = (r.data.stops || []).filter(s => !crew || s.visit.crew === crew);
    const byDay = {};
    stops.forEach(s => { (byDay[s.visit.date] = byDay[s.visit.date] || []).push(s); });
    const count = st => stops.filter(s => s.visit.status === st).length;
    let body;
    if (mode === 'day') {
      const groups = {}, team = r.data.team || [], assign = { team, reload };
      stops.forEach(s => { const k = s.visit.crew || 'Unassigned'; (groups[k] = groups[k] || []).push(s); });
      const n = document.getElementById('sched-n'); if (n) n.textContent = ' · ' + stops.length + ' stops';   // pass 17: the count in the phone's date row
      body = [el('p', { class: 'muted sched-count' }, stops.length + ' stops · ' + count('Done') + ' done · ' + count('Skipped') + ' skipped'),
        dayView === 'columns' ? [suggestBar(date, reload), dayColumns(stops, team, crew, reload, date)]
          : Object.keys(groups).sort().map(k => el('section', { class: 'sched-group' }, el('h2', {}, k + ' (' + groups[k].length + ')'),
            el('ul', { class: 'stops' }, groups[k].map((s, i) => visitRow(s, s.visit.route_order || i + 1, { assign, move: reload }))))),
        stops.length || dayView === 'columns' ? null : el('p', { class: 'muted' }, 'Nothing on this day.'),
        // pass 25: a quiet line under the day's stops, "3 waiting jobs fit today — show" (getSchedule.wait_fill_count covers every crew, so a crew
        // filter shows the plain line); the fit list loads on the tap
        U.waitDayLine ? U.waitDayLine({ date, crew, count: crew ? undefined : r.data.wait_fill_count, reload }) : null];
    } else {
      const days = []; for (let d = from; d <= to; d = ymdAdd(d, 1)) days.push(d);
      body = days.map(d => el('section', { class: 'week-day' }, el('h2', {}, link(nice(d) + ' (' + (byDay[d] || []).length + ')', go('day', d))),
        (byDay[d] || []).length ? el('ul', { class: 'stops' }, byDay[d].map((s, i) => visitRow(s, i + 1, { move: reload }))) : el('p', { class: 'muted small' }, 'Nothing planned.')));
    }
    screen('Schedule', top, body);
  }

  /* ======================= Schedule: Routing sub-tab (2026-11-30) ======================= */

  const VIEWS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['routing', 'Routing']];
  const viewSeg = (mode, date, go) => el('div', { class: 'seg seg4', role: 'group', 'aria-label': 'View' }, VIEWS.map(([m, t]) =>
    el('a', { href: go(m, date), class: 'btn btn-toggle' + (m === mode ? ' on' : ''), 'aria-current': m === mode ? 'true' : false }, t)));
  const ROUTE_OPEN = ['Planned', 'Moved', 'InProgress'];

  /**
   * One crew's day in route order: drag (desktop) or up/down arrows (phone) to reorder; "Order by distance" asks the server
   * for a nearest-neighbour order from the shop and applies it to the list (nothing saved); Save -> setRouteOrder.
   */
  async function routing(date) {
    const go = (m, d) => '#/schedule/' + m + '/' + d;
    const crew = CREWS.indexOf(store.get('routeCrew')) >= 0 ? store.get('routeCrew') : (CREWS.indexOf(store.get('crewFilter')) >= 0 ? store.get('crewFilter') : CREWS[0]);
    const reload = () => routing(date);
    const day = el('input', { id: 'route-date', type: 'date', value: date, onchange: e => { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) location.hash = go('routing', e.target.value); } });
    const crewSel = sel('route-crew', CREWS, crew, { onchange: e => { store.set('routeCrew', e.target.value); reload(); } });
    const top = [viewSeg('routing', date, go),
      el('div', { class: 'grid2 tight' }, el('div', {}, el('label', { for: 'route-date' }, 'Day'), day), el('div', {}, el('label', { for: 'route-crew' }, 'Crew'), crewSel))];
    screen('Schedule', top, el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getSchedule', { from: date, to: date }]], ([r]) => drawRouting(r, { date, crew, top, reload }));
  }

  function drawRouting(r, { date, crew, top, reload }) {
    if (!r.ok) return screen('Schedule', top, errBox(r.error), btn('Try again', reload, 'btn-primary'));
    let list = r.data.stops.filter(s => s.visit.crew === crew && s.visit.date === date);
    let dirty = false, dragFrom = -1, focusKey = '';
    const msg = el('div', { 'aria-live': 'polite' }), listEl = el('ol', { class: 'stops route-edit', id: 'route-list' }), extras = el('div', {});
    // Start from (routing follow-ups, 2026-11-30): the shop (Settings), any stop that day, or a typed address (geocoded on the fly).
    let typed = null;
    const startSel = sel('route-start', [['shop', 'Shop']].concat(list.filter(s => s.property).map(s => ['v:' + s.visit.visit_id, 'Stop: ' + stopTitle(s) + (addr(s.property) ? ' · ' + addr(s.property) : '')]),
      [['addr', 'Typed address…']]), 'shop', { onchange: () => { addrBox.hidden = startSel.value !== 'addr'; if (!addrBox.hidden) addrIn.focus(); } });
    const addrIn = el('input', { id: 'route-addr', type: 'text', autocomplete: 'off', placeholder: 'e.g. 1100 Dallas Dr, Denton' }), addrNote = el('p', { class: 'muted small', id: 'route-addr-note', 'aria-live': 'polite' });
    const findBtn = btn('Find', async () => {
      if (addrIn.value.trim().length < 4) return addrIn.focus();
      findBtn.disabled = true; addrNote.textContent = 'Looking it up…';
      const res = await A.call('geocodeAddress', { q: addrIn.value.trim() });
      findBtn.disabled = false;
      if (!res.ok) { typed = null; addrNote.textContent = errMsg(res.error); return; }
      typed = { lat: res.data.lat, lng: res.data.lng };
      addrNote.textContent = 'Found: ' + res.data.lat.toFixed(4) + ', ' + res.data.lng.toFixed(4) + '. Order by distance starts here.';
    }, 'btn-ghost btn-sm', { id: 'route-find' });
    const addrBox = el('div', { hidden: true, id: 'route-addr-box' }, el('label', { for: 'route-addr' }, 'Start address'), el('div', { class: 'row' }, addrIn, findBtn), addrNote);
    const startArg = () => (startSel.value === 'addr' ? typed : startSel.value.indexOf('v:') === 0 ? { visit_id: startSel.value.slice(2) } : null);
    // Pinned stops stay on top (in their order); the rest keep theirs. Stable, so a pin never shuffles the unpinned stops.
    const pinFirst = l => l.filter(s => s.visit.pinned === true).concat(l.filter(s => s.visit.pinned !== true));
    list = pinFirst(list);
    const state = el('p', { class: 'muted', id: 'route-state' });
    const saveBtn = btn('Save order', async () => {
      saveBtn.disabled = true;
      const res = await A.call('setRouteOrder', { date, crew, visit_ids: list.map(s => s.visit.visit_id) });
      if (!res.ok) { saveBtn.disabled = false; return fill(msg, errBox(res.error)); }
      toast('Route saved: ' + res.data.count + ' stop(s)'); dirty = false; reload();
    }, 'btn-primary', { id: 'route-save', disabled: true });
    const distBtn = btn('Order by distance', async () => {
      if (startSel.value === 'addr' && !typed) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Find the start address first.')); return addrIn.focus(); }
      distBtn.disabled = true;
      const st = startArg(), res = await A.call('orderByDistance', st ? { date, crew, start: st } : { date, crew });
      distBtn.disabled = false;
      if (!res.ok) return fill(msg, errBox(res.error));
      const pos = {}; res.data.order.forEach((id, i) => { pos[id] = i; });
      list = list.slice().sort((a, b) => (pos[a.visit.visit_id] === undefined ? 1e9 : pos[a.visit.visit_id]) - (pos[b.visit.visit_id] === undefined ? 1e9 : pos[b.visit.visit_id]));
      const from = { shop: 'the shop', first_stop: 'the first stop', arg: 'the typed address', stop: 'that stop', property: 'that property' }[res.data.start && res.data.start.from] || '';
      const pins = (res.data.pinned || []).length;
      fill(msg, el('p', { class: 'note', id: 'route-note' }, 'Ordered by distance' + (from ? ' from ' + from : '') + (res.data.km ? ' · about ' + res.data.km + ' km' : '') + '. Not saved yet.' +
        (pins ? ' ' + pins + ' pinned stop(s) stay first; the rest follow from the last pinned one.' : '') +
        (res.data.no_coords.length ? ' ' + res.data.no_coords.length + ' stop(s) have no map position yet and stay at the end.' : '') +
        (res.data.start && res.data.start.from === 'first_stop' ? ' Pick the shop in Settings → Shop to start there.' : '')));
      changed();
    }, 'btn-sage', { id: 'route-distance' });
    const move = (from, to, dir) => {
      if (to < 0 || to >= list.length || from === to) return;
      focusKey = dir ? list[from].visit.visit_id + '|' + dir : '';
      const l = list.slice(), [x] = l.splice(from, 1); l.splice(to, 0, x); list = l; changed();
    };
    // After an arrow move, focus follows the moved stop (its same arrow, or the other one at the end of the list).
    function changed() {
      dirty = true; draw();
      if (!focusKey) return;
      const [id, dir] = focusKey.split('|'), li = [...listEl.children].find(x => x.dataset.id === id);
      const b = li && (dir === 'pin' ? li.querySelector('.pin') : [...li.querySelectorAll('.arrow')].find(x => x.dataset.dir === dir && !x.disabled) || [...li.querySelectorAll('.arrow')].find(x => !x.disabled));
      if (b) b.focus();
      focusKey = '';
    }
    // pass 16: the shared row (U.vrow); grip in front, pill + Pin + Move ▾ + arrows on the second line under 600 px
    function row(s, i) {
      const v = s.visit, t = stopTitle(s), host = el('div', { class: 'menu-host' });
      let li = null;
      li = U.vrow({ id: v.visit_id, href: '#/visit/' + encodeURIComponent(v.visit_id), num: i + 1, cls: isTask(v) ? 'stop-task' : '',
        lead: el('span', { class: 'grip', 'aria-hidden': 'true', title: 'Drag to reorder' }, '⠿'),
        title: rowTitle(s), sub: rowSub(s), extra: s.who ? el('span', { class: 'who' }, s.who) : null, pill: pill(v), after: host,
        attrs: { draggable: 'true',
          ondragstart: e => { dragFrom = i; li.classList.add('dragging'); try { e.dataTransfer.setData('text/plain', v.visit_id); e.dataTransfer.effectAllowed = 'move'; } catch (x) { /* old browsers */ } },
          ondragend: () => { li.classList.remove('dragging'); },
          ondragover: e => { e.preventDefault(); li.classList.add('drop-here'); },
          ondragleave: () => { li.classList.remove('drop-here'); },
          ondrop: e => { e.preventDefault(); li.classList.remove('drop-here'); if (dragFrom >= 0) move(dragFrom, i); dragFrom = -1; } },
        acts: rowActs(s, v, t, i, host) });
      return li;
    }
    function rowActs(s, v, t, i, host) {
      return [
        btn('📌', async e => {
          const b = e.currentTarget, want = v.pinned !== true;
          b.disabled = true;
          const res = await A.call('setVisitPinned', { visit_id: v.visit_id, pinned: want });
          b.disabled = false;
          if (!res.ok) return fill(msg, errBox(res.error));
          v.pinned = want; list = pinFirst(list); focusKey = v.visit_id + '|pin';
          toast(want ? 'Pinned to the front' : 'Unpinned'); changed();
        }, 'btn-ghost pin' + (v.pinned === true ? ' pinned' : ''), { 'aria-pressed': String(v.pinned === true), 'aria-label': (v.pinned === true ? 'Unpin: ' : 'Pin to front: ') + t, 'data-dir': 'pin',
          title: v.pinned === true ? 'Pinned: stays first' : 'Pin to the front' }),
        U.MOVABLE.indexOf(v.status) >= 0 ? btn('Move ▾', () => U.moveMenu(v, t, host, reload), 'btn-ghost row-move', { 'aria-haspopup': 'true', 'aria-label': 'Move to another day: ' + t, 'data-vid': v.visit_id }) : null,
        el('span', { class: 'arrows' },
          btn('▲', () => { move(i, i - 1, 'up'); }, 'btn-ghost arrow', { 'aria-label': 'Move up: ' + t, 'data-dir': 'up', disabled: i === 0 }),
          btn('▼', () => { move(i, i + 1, 'down'); }, 'btn-ghost arrow', { 'aria-label': 'Move down: ' + t, 'data-dir': 'down', disabled: i === list.length - 1 }))];
    }
    function draw() {
      fill(listEl, list.map(row));
      state.textContent = list.length + ' stop(s) for ' + crew + (dirty ? '' : ' · saved order');
      if (dirty) state.append(' · ', el('span', { class: 'dirty' }, 'Not saved'));
      saveBtn.disabled = !dirty || !list.length;
      const open = list.filter(s => ROUTE_OPEN.indexOf(s.visit.status) >= 0), legs = routeLegs(open);
      // pass 16: Route from here (the phone's position, the next 9 stops still to do, then the shop); Open whole route stays for planning
      fill(extras, date === today() ? U.routeFromHere(list) : null,
        legs.map(l => ext(legs.length > 1 ? 'Open route in Maps (stops ' + l.from + '–' + l.to + ')' : 'Open whole route in Maps', l.url, 'btn btn-ghost route-maps')),
        CFG.MAPS_KEY && list.length ? el('img', { class: 'map', id: 'route-map', src: staticMapUrl(list), alt: 'Map of ' + crew + ' stops, numbered in this order', width: '640', height: '480' }) : null);
    }
    draw();
    screen('Schedule', top, state, list.length ? [el('label', { for: 'route-start' }, 'Start from'), startSel, addrBox, el('div', { class: 'grid2' }, distBtn, saveBtn), msg, listEl, extras]
      : el('p', { class: 'muted' }, 'No ' + crew + ' stops on ' + nice(date) + '.'));
  }

  /* ======================= Visit detail ======================= */

  const EVENT_LABEL = { visit_start: 'Started', visit_done: 'Done', visit_skip: 'Skipped', note: 'Note', admin_correction: 'Office change', moved: 'Moved', im_here: 'Arrived' };

  const metres = m => (m === '' || m === undefined || m === null ? '' : Number(m) < 1000 ? m + ' m' : (Number(m) / 1609.344).toFixed(1) + ' mi');
  const checkIn = v => [v.start_distance_m !== '' && v.start_distance_m !== undefined ? 'Start ' + metres(v.start_distance_m) : '',
    v.done_distance_m !== '' && v.done_distance_m !== undefined ? 'Done ' + metres(v.done_distance_m) : ''].filter(Boolean).join(' · ') + (v.start_distance_m !== '' && v.start_distance_m !== undefined || v.done_distance_m !== '' && v.done_distance_m !== undefined ? ' from the property' : '');
  async function visitDetail(args) {
    const id = args[0] || '';
    screen('Visit', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getVisit', { visit_id: id }]], ([r]) => drawVisit(r, id));
  }
  // Pass 15: getVisit sends the newest 15 timeline rows and 12 photos/notes; "Show all" asks for {full:true} and redraws in place.
  async function visitFull(id) {
    const r = await A.fetchFor('getVisit', { visit_id: id, full: true });
    if (!r.ok) return toast(errMsg(r.error));
    if (location.hash.indexOf('#/visit/') === 0) drawVisit(r, id);
  }
  function drawVisit(r, id) {
    if (!r.ok) return screen('Visit', errBox(r.error), link('‹ Schedule', '#/schedule', 'btn btn-ghost'));
    const d = r.data, v = d.visit, p = d.property, task = isTask(v), panel = el('div', { class: 'panel', hidden: true }), reload = () => visitDetail([id]);
    const out = el('div', {});
    const closeBtn = () => btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost');
    const canMove = v.status === 'Planned' || v.status === 'Moved', canSkip = ['Planned', 'Moved', 'InProgress'].indexOf(v.status) >= 0;
    // pass 12: Reassign (assignVisit) — one tap per person; the server refuses Done / Skipped stops
    const reassign = () => {
      panel.hidden = false;
      const cur = d.col || '';
      fill(panel, el('h2', {}, 'Reassign to'), el('div', { class: 'assign-menu', role: 'menu', id: 'reassign-menu' },
        assignees(d.team).map(e => btn(e.name + (e.role !== 'Crew' ? ' (' + e.role + ')' : e.crew ? ' · ' + e.crew : ''), async () => {
          const res = await A.call('assignVisit', { visit_id: v.visit_id, employee_id: e.employee_id });
          if (!res.ok) return fill(out, errBox(res.error));
          toast('Assigned to ' + e.name); A.forceFresh(); reload();
        }, 'btn-ghost', { role: 'menuitem', 'data-emp': e.employee_id, 'aria-current': e.employee_id === cur ? 'true' : false })),
        btn('Unassigned', async () => {
          const res = await A.call('assignVisit', { visit_id: v.visit_id, employee_id: '' });
          if (!res.ok) return fill(out, errBox(res.error));
          toast('Unassigned'); A.forceFresh(); reload();
        }, 'btn-ghost', { role: 'menuitem', 'data-emp': '' })), out, closeBtn());
      const first = panel.querySelector('.assign-menu button'); if (first) first.focus();
    };
    const move = () => {
      const di = el('input', { id: 'move-date', type: 'date', value: v.date });
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Move to'), field('New date', di), out, el('div', { class: 'grid2' }, btn('Move', async () => {
        const res = await A.call('moveVisit', { visit_id: v.visit_id, date: di.value });
        if (!res.ok) return fill(out, errBox(res.error));
        toast('Moved to ' + di.value); reload();
      }, 'btn-primary'), closeBtn()));
      di.focus();
    };
    const skip = () => {
      panel.hidden = false;
      // pass 28 (C): the server's reasons, one tap, optional note, this person's last reason today first
      fill(panel, el('h2', {}, 'Skip — why?'), U.skipPicker('vs', async (k, note) => {
        const res = await A.call('skipVisit', Object.assign({ visit_id: v.visit_id, reason: k }, note ? { note } : {}));
        if (!res.ok) return fill(out, errBox(res.error));
        toast('Skipped: ' + ((U.skipReasons().find(x => x[0] === k) || [0, k])[1])); reload();
      }), out, closeBtn());
    };
    const linkAg = () => {
      const s = sel('link-ag', [['', 'No agreement']].concat(d.client_agreements.map(g => [g.agreement_id, estLabel(g.agreement_id) + ' · ' + (KIND_LABEL[g.kind] || g.kind) + ' · ' + g.status])), v.agreement_id || '');
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Link to agreement'), field('Agreement', s), out, el('div', { class: 'grid2' }, btn('Save link', async () => {
        const res = await A.call('setVisitAgreement', { visit_id: v.visit_id, agreement_id: s.value });
        if (!res.ok) return fill(out, errBox(res.error));
        toast(s.value ? 'Linked to ' + s.value : 'Link removed'); reload();
      }, 'btn-primary'), closeBtn()));
    };
    const finished = ['Done', 'Skipped', 'Cancelled'].indexOf(v.status) >= 0, paused = !!(d.paused || v.paused_at);   // pass 16: paused = InProgress + paused_at
    // pass 16 (contract 3): Mark done from the office: who did it, minutes on site (a timesheet segment for them), date, note -> completeVisit.
    // The server runs the same Done hooks as a crew tap (invoice draft, callbacks, P4P).
    const markDone = () => {
      const me = U.me(), team = (d.team || []).length ? d.team : [{ employee_id: me.employee_id, name: me.name, role: me.role }];
      const pickWho = d.col && team.some(e => e.employee_id === d.col) ? d.col : team.some(e => e.employee_id === me.employee_id) ? me.employee_id : team[0].employee_id;
      const who = sel('md-who', team.map(e => [e.employee_id, e.name + (e.role !== 'Crew' ? ' (' + e.role + ')' : e.crew ? ' · ' + e.crew : '')]), pickWho);
      const mins = el('input', { id: 'md-min', type: 'number', min: '0', max: '1440', step: '5', inputmode: 'numeric', value: String(v.est_minutes || (d.budget && d.budget.budget_minutes) || '') });
      const dt = el('input', { id: 'md-date', type: 'date', value: v.date <= today() ? v.date : today() });
      const note = el('textarea', { id: 'md-note', rows: '2', maxlength: '500' });
      const finish = async () => {
        go.disabled = true;
        const res = await A.call('completeVisit', Object.assign({ visit_id: v.visit_id, done_by_employee_id: who.value, date: dt.value }, m0 ? { minutes: m0 } : {}, note.value.trim() ? { note: note.value.trim() } : {}));
        go.disabled = false;
        if (!res.ok) return fill(out, errBox(res.error));
        // pass 25: completeVisit names required checklist items left empty (it never blocks); then the one-tap way to the client recap
        const miss = Array.isArray(res.data.checklist_missing) ? res.data.checklist_missing.length : 0;
        const said = 'Done' + (m0 ? ' · ' + m0 + ' min on the timesheet' : '') + (miss ? ' · ' + miss + ' checklist item' + (miss === 1 ? '' : 's') + ' not done' : '');
        A.forceFresh(); reload();
        if (U.recapShortcut && !task) U.recapShortcut(v.visit_id, said); else toast(said);
      };
      let m0 = 0;
      const go = btn('Mark done', async () => {
        const m = mins.value === '' ? 0 : Number(mins.value);
        if (!(m >= 0 && m <= 1440)) { fill(out, el('p', { class: 'error', role: 'alert' }, 'Minutes: a number from 0 to 1440.')); return mins.focus(); }
        m0 = m;
        // pass 25: required checklist items still empty -> "N checklist items not done" (Finish anyway / Go back) before the call
        if (U.checklistGate && d.checklist) return U.checklistGate({ visit_id: v.visit_id, data: d.checklist, proceed: finish,
          back: () => { panel.hidden = true; const c = document.getElementById('ckl-card'); if (c) { c.scrollIntoView({ block: 'center' }); const f = c.querySelector('button, input, textarea'); if (f) f.focus(); } } });
        return finish();
      }, 'btn-primary', { id: 'md-go' });
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Mark done'), el('p', { class: 'muted small' }, 'Same as Done on a crew phone: the invoice draft, callbacks and P4P follow. The minutes go on that person\'s timesheet for that date.'),
        field('Done by', who), field('Minutes on site (optional)', mins), field('Date', dt), field('Note (optional)', note), out, el('div', { class: 'grid2' }, go, closeBtn()));
      who.focus();
    };
    // pass 16 (contract 3): Clock out (not finished): closes the open time on the visit; the visit stays open (Paused)
    const clockOutV = async e => {
      if (!confirm('Clock out of this visit without finishing it? It stays open (Paused) for later.')) return;
      const b = e.currentTarget; b.disabled = true;
      const res = await A.call('clockOut', { visit_id: v.visit_id });
      b.disabled = false;
      if (!res.ok) return fill(out, errBox(res.error));
      toast('Clocked out · the visit stays open'); A.forceFresh(); reload();
    };
    // pass 16: Photo / Note from a PC (a file from the computer, not only the camera), through the same queue as a crew phone (uploadPhoto / note event)
    const refs = { visit_id: v.visit_id, property_id: v.property_id || (p && p.property_id) || '' };
    const afterQueue = () => { panel.hidden = true; A.forceFresh(); setTimeout(() => { if (location.hash.indexOf('#/visit/') === 0) reload(); }, 1500); };
    // pass 17: what the office adds here can be shared with the crew (property gallery on the crew Job): on by default for a site visit
    const crewDef = v.kind === 'SiteVisit';
    const addPhoto = () => { panel.hidden = false; officePhotoPanel(panel, refs, afterQueue, closeBtn(), { crewVisible: crewDef }); };
    const addVideo = () => { panel.hidden = false; U.videoPanel(panel, refs, afterQueue, closeBtn(), { crewVisible: crewDef, idp: 'vv' }); };
    const addNote = () => {
      panel.hidden = false;
      // crew-visible -> addMediaNote (a Note in the property gallery); off -> the office note on this visit's timeline (queued note event)
      crewNotePanel(panel, refs, () => { panel.hidden = true; A.forceFresh(); reload(); }, closeBtn(), { crewVisible: crewDef, label: 'Note on this visit', idp: 'vn',
        queueNote: async text => { await U.tap('note', Object.assign({}, refs, { payload: { text } })); toast('Note saved'); afterQueue(); } });
    };
    const tl = d.timeline || [];
    const title = cleanTitle(v.title), ruleT = d.rule ? cleanTitle(d.rule.title) : '';
    if (U.setBack && v.date) U.setBack('#/schedule/day/' + v.date);   // pass 28: the back arrow, opened cold, lands on the visit's day
    screen(title || (task ? 'Task' : 'Visit'),
      el('div', { class: 'row between' }, el('span', { class: 'row' }, pill(v), U.testChip(d.is_test ? d : v, 'visit-test')), el('span', { class: 'muted' }, (task ? 'Task' : v.kind) + ' · ' + v.visit_id)),
      el('div', { class: 'card' },
        task ? kv('Client', 'None (task)') : kv('Client', v.client_id ? link(d.client_name || v.client_id, '#/client/' + encodeURIComponent(v.client_id)) : '—'),
        p ? kv('Property', link(addr(p) || p.property_id, '#/property/' + encodeURIComponent(p.property_id))) : null,
        kv('Date', nice(v.date) + (v.original_date && v.original_date !== v.date ? ' (was ' + v.original_date + ')' : '')),
        kv('Crew', [v.crew, v.assigned_ids].filter(Boolean).join(' · ')),
        d.who ? kv('Who', d.who) : null,
        v.est_minutes ? kv('Planned', v.est_minutes + ' min') : null,
        d.budget && d.budget.text ? kv('Budget', el('span', { id: 'visit-budget', class: d.budget.over ? 'over-budget' : '' }, d.budget.text)) : null,   // pass 13
        v.skip_reason ? kv('Skip reason', v.skip_reason) : null,
        v.started_at ? kv('Started', fmtWhen(v.started_at)) : null, v.done_at ? kv('Done', fmtWhen(v.done_at)) : null,
        // pass 11: how far from the property the crew's phone was when they tapped Start / Done (blank = no position or no lat/lng)
        checkIn(v) ? kv('Check-in', checkIn(v)) : null,
        v.review_reason ? kv('Review', v.review_reason) : null,
        isOwner() && !task && v.price_cents !== '' && v.price_cents !== undefined ? kv('Price', money(v.price_cents)) : null,
        // UI nit 2026-11-30: the rule row repeated the visit's own title ("Bed care" twice); it names the rule only when it differs.
        d.rule ? kv('Rule', (ruleT && ruleT !== title ? ruleT + ' · ' : '') + d.rule.frequency + ' · ' + d.rule.rule_id) : null,
        kv('Agreement', d.agreement ? link(estLabel(d.agreement.agreement_id) + ' · ' + (KIND_LABEL[d.agreement.kind] || d.agreement.kind) + ' · ' + d.agreement.status, '#/estimate/' + encodeURIComponent(d.agreement.agreement_id)) : (task ? '—' : 'None')),
        v.invoice_id ? kv('Invoice', link('Invoice #' + v.invoice_id, '#/invoice/' + encodeURIComponent(v.invoice_id))) : null),
      v.notes ? el('div', { class: 'note' }, v.notes) : null,
      // pass 16: the office can finish a visit (Mark done…, Clock out) and add a photo or note from a PC
      el('div', { class: 'grid2', id: 'visit-acts' },
        finished ? null : btn('Mark done…', markDone, 'btn-primary', { id: 'visit-done' }),
        // pass 25 (recap.js): a Done visit's client recap (photos + what was done), tap to send; once sent the row says when
        !task && v.status === 'Done' && U.recapShortcut ? (v.recap_sent_at ? el('p', { class: 'muted small', id: 'visit-recap-sent' }, 'Recap sent ' + fmtWhen(v.recap_sent_at))
          : el('a', { href: '#/recaps/visit/' + encodeURIComponent(v.visit_id), class: 'btn btn-sage', id: 'visit-recap' }, 'Send recap…')) : null,
        v.status === 'InProgress' && !paused ? btn('Clock out (not finished)', clockOutV, 'btn-ghost', { id: 'visit-clockout' }) : null,
        btn('Add photo…', addPhoto, 'btn-ghost', { id: 'visit-photo' }), U.videoPanel ? btn('Add video…', addVideo, 'btn-ghost', { id: 'visit-video' }) : null,
        btn('Add note…', addNote, 'btn-ghost', { id: 'visit-note' })),
      U.uploadBar ? U.uploadBar({ visit_id: v.visit_id }) : null,   // pass 17: a video on its way
      // pass 25 (checklist.js): the visit checklist (getVisit.checklist; asked once when an older server does not send it); a photo item = Add photo
      task || !U.checklistCard ? null : U.checklistCard({ visit_id: v.visit_id, data: d.checklist, office: true,
        photo: (item, onSaved) => { panel.hidden = false; officePhotoPanel(panel, refs, afterQueue, closeBtn(), { crewVisible: crewDef, onSaved, title: 'Photo: ' + item.label }); } }),
      el('div', { class: 'grid2' },
        btn('Move…', move, 'btn-ghost', { disabled: !canMove }), btn('Skip…', skip, 'btn-amber', { disabled: !canSkip }),
        ASSIGNABLE.indexOf(v.status) >= 0 && d.team ? U.tip(btn('Reassign…', reassign, 'btn-ghost', { id: 'visit-reassign' }), 'Give this visit to another person') : null,
        task ? null : btn('Link to agreement…', linkAg, 'btn-ghost'),
        d.maps_url ? ext('Open in Maps', d.maps_url, 'btn btn-ghost') : null),
      panel,
      U.visitQualityBlock ? U.visitQualityBlock(d, panel, () => { A.forceFresh(); reload(); }) : null,   // pass 14 (quality.js): first-visit review, callbacks
      task ? null : [el('h2', {}, d.lines_are === 'done' ? 'Lines (as done)' : 'Lines (planned)'),
        d.lines.length ? el('ul', { class: 'plain' }, d.lines.map(l => el('li', { class: 'row between' }, el('span', {}, l.name + (Number(l.qty) !== 1 ? ' × ' + l.qty : '')),
          isOwner() && l.unit_cents !== undefined ? el('span', {}, money(l.amount_cents !== undefined ? l.amount_cents : Math.round(l.unit_cents * (l.qty || 1)))) : null)))
          : el('p', { class: 'muted' }, 'No lines yet.')],
      // pass 10: chemical applications on this visit (a Done treatment visit with none logged asks for one)
      task || !d.chem || !U.chemList ? null : [el('h2', {}, 'Chemical applications'),
        d.chem.needs_log ? el('p', { class: 'note', id: 'chem-needs' }, 'Treatment done but no application logged yet.') : null,
        U.chemList(d.chem.applications), btn('Log application', () => U.chemForm(panel, { visit_id: v.visit_id }, () => { A.forceFresh(); reload(); }), d.chem.needs_log ? 'btn-sage' : 'btn-ghost', { id: 'visit-chem' })],
      el('h2', {}, 'Photos and notes'),
      d.media.length ? el('ul', { class: 'plain' }, d.media.map(m => el('li', {}, el('strong', {}, m.kind), ' · ', fmtWhen(m.taken_at), m.text ? ' · ' + m.text : '',
        m.drive_url ? [' · ', ext('Open photo', m.drive_url)] : null))) : el('p', { class: 'muted' }, 'None yet.'),
      // pass 17 (contract 1): everything the crew sees for this property (this visit's and earlier site visits' photos, videos, notes)
      !task && p && U.mediaGallery ? U.mediaGallery(d.property_media || [], { id: 'visit-gallery', total: d.property_media_total, propertyId: p.property_id,
        empty: 'Nothing shared with the crew for this property yet.' }) : null,
      el('h2', {}, 'Timeline'),
      tl.length ? el('ul', { class: 'plain' }, tl.map(e => el('li', {}, el('strong', {}, EVENT_LABEL[e.type] || e.type), ' · ', fmtWhen(e.at), e.by ? ' · ' + e.by : '',
        e.reason ? ' · ' + e.reason : '', e.text ? ' · ' + e.text : ''))) : el('p', { class: 'muted' }, 'No crew activity yet.'),
      (d.timeline_total || 0) > tl.length || (d.media_total || 0) > d.media.length
        ? btn('Show all (' + (d.timeline_total || tl.length) + ' timeline, ' + (d.media_total || d.media.length) + ' photos/notes)', () => visitFull(id), 'btn-ghost btn-sm', { id: 'visit-full' }) : null,
      link('‹ Schedule', '#/schedule/day/' + v.date, 'btn btn-ghost'));
  }

  /* ======================= Clients ======================= */

  // pass 29 (§1): the Clients list (tabs, filters, Add client) lives in clientlist.js (U.officeScreens.clients)

  const ruleLine = r => [r.frequency + (r.interval_days ? ' (' + r.interval_days + ' d)' : ''), r.weekday, r.crew].filter(Boolean).join(' · ');
  const visitList = vs => (vs && vs.length ? el('ul', { class: 'plain' }, vs.map(v => el('li', { 'data-visit': v.visit_id, 'data-svc': v.service_class || '' }, el('a', { href: '#/visit/' + encodeURIComponent(v.visit_id), class: 'row between' },
    el('span', {}, nice(v.date) + ' · ' + (cleanTitle(v.title) || v.kind)), chip(v.status))))) : el('p', { class: 'muted' }, 'None.'));
  const agList = ags => (ags && ags.length ? el('ul', { class: 'plain' }, ags.map(g => el('li', {}, el('a', { href: '#/estimate/' + encodeURIComponent(g.agreement_id), class: 'row between' },
    el('span', {}, estLabel(g.agreement_id) + ' · ' + (KIND_LABEL[g.kind] || g.kind) + (g.address ? ' · ' + g.address : '') + ' · ' + money(g.subtotal_cents)), chip(g.status))))) : el('p', { class: 'muted' }, 'None yet.'));

  /* pass 29 (owner ask, Builder S §10): the client's service history (open invoices, payments, upcoming and recent visits) with All · Maintenance ·
   * Other services. The page opens with the plain getClient (fast, no split); a tap on the switch asks getClient {client_id, service} (one call;
   * All sends service: 'all') and redraws this block only: rows carry service_class, a mixed invoice shows in both views with its two parts, and
   * payments come with it. */
  function historyBlock(data0, id) {
    const box = el('div', { id: 'client-svc-history' });
    let v = 'all', data = data0, busy = false;
    const pickView = async k => {
      if (busy) return;
      busy = true; box.setAttribute('aria-busy', 'true');
      // live fix 12-09: on a cold server this can take ~20 s: say it is working (the rows stay until the new ones come)
      const sw = box.querySelector('.svc-seg'), wait = el('p', { class: 'muted small', id: 'client-svc-loading', role: 'status' }, 'Loading ' + (U.SVC_LABEL ? U.SVC_LABEL[k] : k).toLowerCase() + '…');
      if (sw) sw.after(wait); else box.prepend(wait);
      const r = await A.fetchFor('getClient', { client_id: id, service: k });
      busy = false; box.removeAttribute('aria-busy'); wait.remove();
      if (!r.ok) return toast(errMsg(r.error));
      v = k; data = r.data || {}; draw();
    };
    const draw = () => {
      const show = x => !U.svcShows || U.svcShows(x, v);
      const inv = (data.open_invoices || []).filter(show), pays = Array.isArray(data.payments) ? data.payments.filter(show) : null;
      const vis = l => (l || []).filter(show);
      const word = v === 'all' ? '' : ' (' + U.SVC_LABEL[v].toLowerCase() + ')';
      fill(box, U.serviceSwitch ? U.serviceSwitch(v, pickView, 'client') : null,
        el('h2', {}, 'Open invoices' + word), inv.length ? el('ul', { class: 'plain', id: 'client-open-inv' }, inv.map(i => el('li', { 'data-invoice': i.invoice_id, 'data-svc': i.service_class || '' }, el('div', { class: 'row between' },
          el('strong', {}, i.invoice_num ? 'Invoice #' + i.invoice_num : (i.yb_invoice_num ? 'Yardbook #' + i.yb_invoice_num : 'Invoice #' + i.invoice_id)), el('span', {}, money(i.amount_due_cents !== '' ? i.amount_due_cents : i.total_cents))),
          el('div', { class: 'muted small' }, i.status + (i.due_date ? ' · due ' + i.due_date : '') + (i.hold_reason ? ' · ' + i.hold_reason : '')),
          U.svcSplit && U.svcSplit(i) ? el('div', { class: 'small svc-split' }, U.svcSplit(i)) : null)))
          : el('p', { class: 'muted' }, 'None open.'),
        pays ? [el('h2', {}, 'Payments' + word), pays.length ? el('ul', { class: 'plain', id: 'client-pays' }, pays.map(p => el('li', { 'data-payment': p.payment_id, 'data-svc': p.service_class || '' }, el('div', { class: 'row between' },
          el('span', {}, nice(String(p.date || '').slice(0, 10)) + ' · ' + (p.refund ? 'Refund · ' : '') + (p.method || '') + (p.paid_for ? ' · ' + p.paid_for : '')),
          el('span', {}, money(v !== 'all' && p.view_cents !== undefined ? p.view_cents : p.amount_cents))))))
          : el('p', { class: 'muted' }, 'None.')] : null,
        el('h2', {}, 'Upcoming visits' + word), el('div', { id: 'client-up' }, visitList(vis(data.visits_upcoming))),
        el('h2', {}, 'Recent visits' + word), el('div', { id: 'client-recent' }, visitList(vis(data.visits_recent))));
    };
    draw();
    return box;
  }

  async function clientPage(args) {
    const id = args[0] || '';
    screen('Client', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getClient', { client_id: id }], ['listRules', { client_id: id }]], ([r, rr]) => drawClient(r, rr, id));   // both at once
  }
  function drawClient(r, rr, id) {
    if (!r.ok) return screen('Client', errBox(r.error), link('‹ Clients', '#/clients', 'btn btn-ghost'));
    const c = r.data.client || {}, owner = isOwner(), rules = rr.ok ? rr.data.rules : [], inv = r.data.open_invoices || [], props = r.data.properties || [];
    const propName = pid => { const p = props.find(x => x.property_id === pid); return p ? addr(p) : pid; };
    if (U.setBack) U.setBack(c.status === 'Lead' || c.status === 'Prospect' ? '#/pipeline' : '#/clients');   // pass 28: a lead's back arrow goes to Pipeline
    screen(c.display_name || id, el('span', { class: 'row', id: 'client-chips' }, chip(c.status), U.testChip(c, 'client-test')),
      el('div', { class: 'card' }, c.phone ? el('a', { href: 'tel:' + String(c.phone).replace(/[^\d+]/g, ''), class: 'btn btn-ghost' }, 'Call ' + c.phone) : null,
        kv('Email', c.billing_email), kv('Billing address', [c.billing_address1, c.billing_city].filter(Boolean).join(', ')), kv('Payment terms', c.payment_terms),
        kv('Invoices by', c.delivery), c.tax_exempt ? kv('Tax', 'Exempt') : null,
        owner ? kv('Usual invoice', money(c.usual_invoice_cents)) : null, owner ? kv('Private note', c.private_note) : null,
        portalRow(c)),
      // pass 26 (booking.js): Book site visit = the estimator's next open times; one more tap books (two taps from here)
      U.bookVisitSheet ? el('div', { class: 'grid2', id: 'client-top-acts' }, (U.can('edit_prices') ? link('New estimate', '#/estimate/new/' + encodeURIComponent(id), 'btn btn-primary') : null),
        btn('Book site visit', () => U.bookVisitSheet({ client_id: id, client_name: c.display_name, properties: props, onBooked: () => { A.forceFresh(); clientPage([id]); } }), 'btn-sage', { id: 'client-book' }))
        : (U.can('edit_prices') ? link('New estimate', '#/estimate/new/' + encodeURIComponent(id), 'btn btn-primary') : null),
      sourceBlock(c),
      el('h2', {}, 'Contacts'), el('ul', { class: 'plain' }, (r.data.contacts || []).map(k => el('li', {}, (k.name || '') + (k.role ? ' (' + k.role + ')' : '') + (k.phone ? ' · ' + k.phone : '') + (k.email ? ' · ' + k.email : '')))),
      el('h2', {}, 'Properties'), props.length ? el('ul', { class: 'stops' }, props.map(p => el('li', {}, el('a', { class: 'stop', href: '#/property/' + encodeURIComponent(p.property_id) },
        el('span', { class: 'stop-main' }, el('strong', {}, (p.label ? p.label + ' · ' : '') + addr(p)), el('span', { class: 'muted' }, [p.crew, p.route_day].filter(Boolean).join(' · '))), el('span', { 'aria-hidden': 'true' }, '›')))))
        : el('p', { class: 'muted' }, 'No properties.'),
      // pass 25 (waitlist.js): this client's waiting jobs (getClient.waitlist) and "Add waiting job"
      U.clientWaitBlock ? U.clientWaitBlock({ items: r.data.waitlist, client_id: id, client_name: c.display_name, properties: props, reload: () => clientPage([id]) }) : null,
      el('h2', {}, 'Estimates and agreements'), agList(r.data.agreements),
      billingBlock(c, r.data, () => clientPage([id])),
      U.statementLink ? U.statementLink(id) : null,   // pass 29 (§6, clientlist.js): the client statement (print / email draft)
      U.clientNotesBlock ? U.clientNotesBlock({ client_id: id }) : null,   // pass 29 (§5, notes.js): loads when opened (the page stays at 2 calls)
      U.clientNoticeBlock ? U.clientNoticeBlock(c, r.data, () => { A.forceFresh(); clientPage([id]); }) : null,   // pass 14 (notices.js): reminder opt-in
      U.clientQualityBlock ? U.clientQualityBlock(r.data) : null,   // pass 14 (quality.js): callbacks
      historyBlock(r.data, id),
      U.clientHubBlocks ? U.clientHubBlocks(r.data, () => { A.forceFresh(); clientPage([id]); }) : null,
      U.chemList && r.data.chem_applications ? [el('h2', {}, 'Chemical applications'), U.chemList(r.data.chem_applications)] : null,   // pass 10   // hub merge: follow-ups, tasks, site visits, messages
      U.clientRobotBlock ? U.clientRobotBlock(r.data, () => { A.forceFresh(); clientPage([id]); }) : null,   // pass 11: robots (uptime, blades, last 20 events) + irrigation
      // pass 22 (season.js): each Active rule has "Dates" (setRuleDates); "Add recurring job" (createRule); "Season…" for this client
      U.ruleBlock ? U.ruleBlock({ rules, error: rr.ok ? null : rr.error, properties: props, client_id: id, reload: () => clientPage([id]) })
        : [el('h2', {}, 'Recurring rules'), !rr.ok ? errBox(rr.error) : rules.length ? el('ul', { class: 'plain' }, rules.map(x => el('li', {},
          el('div', { class: 'row between' }, el('strong', {}, x.title), chip(x.status === 'Active' ? 'Active' : 'Ended')),
          el('div', { class: 'muted' }, ruleLine(x)), el('div', { class: 'muted small' }, propName(x.property_id) + ' · from ' + x.effective_from + (x.effective_to ? ' to ' + x.effective_to : '') +
            (x.superseded_by ? ' · then ' + x.superseded_by : '')))))
          : el('p', { class: 'muted' }, 'No rules.')],
      // Pass 15: lists come trimmed to 10 (more = {list: total}); "Show everything" asks getClient {full:true} once and redraws in place
      Object.keys(r.data.more || {}).length ? btn('Show everything (' + Object.keys(r.data.more).map(k => r.data.more[k] + ' ' + k.replace(/_/g, ' ')).join(', ') + ')', async () => {
        const f = await A.fetchFor('getClient', { client_id: id, full: true });
        if (!f.ok) return toast(errMsg(f.error));
        if (location.hash.indexOf('#/client/') === 0) drawClient(f, rr, id);
      }, 'btn-ghost btn-sm', { id: 'client-full' }) : null,
      clientMore(c, () => { A.forceFresh(); clientPage([id]); }),
      link('‹ Clients', '#/clients', 'btn btn-ghost'));
  }

  /* Pass 28 (Part 4): the client's "More" section (collapsed): the Test account switch, Owner only (setClientTest {client_id, is_test});
   * Office sees the TEST chip but no switch. A test account is left out of every business number as soon as it is on. */
  function clientMore(c, reload) {
    if (!isOwner() || !c.client_id) return null;
    const box = el('input', { id: 'client-test-sw', type: 'checkbox', checked: c.is_test === true || false, role: 'switch', 'aria-checked': String(c.is_test === true) });
    const out = el('p', { class: 'muted small', id: 'client-test-msg', 'aria-live': 'polite' });
    box.addEventListener('change', async () => {
      const on = box.checked;
      box.disabled = true;
      const r = await A.call('setClientTest', { client_id: c.client_id, is_test: on });
      box.disabled = false;
      if (!r.ok) { box.checked = !on; out.textContent = errMsg(r.error); return; }
      toast((c.display_name || 'Client') + (on ? ' is a test account now' : ' is a real client again'));
      reload();
    });
    return el('details', { class: 'card perm-adv', id: 'client-more' }, el('summary', {}, 'More'),
      el('label', { class: 'check', for: 'client-test-sw' }, box, el('span', {}, el('strong', {}, 'Test account'))),
      el('p', { class: 'muted small' }, 'Works as usual (schedule, visits, invoices) but is left out of revenue, money owed, KPIs, P4P and the other business numbers as soon as it is on, in test mode or live. Its emails and texts only go to the test list.'),
      out);
  }

  // Pass 23: the client's account page link (Owner / Office). With no link: "Create link"; with one: Copy and "New link" (after a confirm,
  // because the old link stops working at once: property sold, client asks). Never sends anything to the client.
  // Pass 23b (CODEX-REVIEW-2026-12-08c P1): the link is the client's credential, so it is never part of a saved reply. getClient no longer
  // carries it; the row asks getPortalLink {client_id} -> {url} ('' = none yet) only when "Show link" is tapped, with A.call (never fetchFor /
  // swr, so never IndexedDB or the read cache), and holds the answer in memory for this visit to this client's page only (a redraw of the same
  // page keeps it; leaving the page, or another person signing in, forgets it). rotatePortalLink {client_id} -> {url}; a replayed rotation
  // answers url '' (the server never memoizes the link) and the row then asks getPortalLink.
  let portalMem = null;   // {cid, url} — memory only
  window.addEventListener('hashchange', () => { if (portalMem && location.hash !== '#/client/' + encodeURIComponent(portalMem.cid)) portalMem = null; });
  window.addEventListener('wwh:principal', () => { portalMem = null; });
  function portalRow(c) {
    if (U.me().role === 'Crew' || U.crewUi() || !c.client_id) return null;
    const cid = c.client_id, known = () => !!portalMem && portalMem.cid === cid;
    const urlNow = () => (known() ? portalMem.url : '');
    const short = u => u.replace(/^https?:\/\//, '').replace(/#.*$/, '#…' + u.slice(-6));
    const show = el('span', { id: 'portal-url', class: 'muted small' });
    const reveal = btn('Show link', async () => {
      reveal.disabled = true;
      const r = await A.call('getPortalLink', { client_id: cid });
      reveal.disabled = false;
      if (!r.ok) return toast(errMsg(r.error));
      portalMem = { cid, url: String(r.data.url || '') }; draw();
    }, 'btn-ghost btn-sm', { id: 'portal-show' });
    const copy = btn('Copy', async () => { const url = urlNow(); try { await navigator.clipboard.writeText(url); toast('Client page link copied'); } catch (e) { toast(url); } }, 'btn-ghost btn-sm', { id: 'portal-copy' });
    const rot = btn('New link', async () => {
      const had = !!urlNow();
      if (had && !confirm('Make a new client page link for ' + (c.display_name || 'this client') + '?\n\nThe old link stops working right away, including in emails already sent. Nothing is sent to the client; copy the new link and give it to them.')) return;
      rot.disabled = true;
      const r = await A.call('rotatePortalLink', { client_id: cid });
      if (!r.ok) { rot.disabled = false; return toast(errMsg(r.error)); }
      let url = String((r.data && r.data.url) || '');
      if (!url) {   // a replayed rotation (or a server that never returns the link): ask for the current one
        const g = await A.call('getPortalLink', { client_id: cid });
        if (!g.ok) { rot.disabled = false; portalMem = null; draw(); return toast('New link made. ' + errMsg(g.error) + ' Tap Show link.'); }
        url = String(g.data.url || '');
      }
      rot.disabled = false;
      portalMem = { cid, url }; draw();
      toast(had ? 'New link made. The old one no longer works.' : 'Client page link made. Copy it to send.');
    }, 'btn-ghost btn-sm', { id: 'portal-rotate' });
    // Pass 24 (CODEX-REVIEW-2026-12-08e R1): one tap emails the client's own address a short "Your account page" email (the server picks
    // the address, is test-mode guarded and never returns the link). emailPortalLink {client_id} -> {sent, to_masked, blocked_reason?};
    // {code:'no_address'} when the client has no address on file. The outcome stays on the row in plain words.
    const MAIL_WHY = { test_mode: 'Not sent: test mode (only test addresses receive mail)', quota: 'Not sent: today\'s mail limit is used up. Try tomorrow.',
      busy: 'Not sent: the server is busy. Try again in a minute.', just_sent: 'Just sent — wait a minute', failed: 'Not sent: the email failed. Try again.',
      do_not_contact: 'Not sent: the client is marked do not contact' };   // pass 25 (S follow-up): emailPortalLink refuses a do-not-contact client
    const said = el('span', { id: 'portal-email-msg', class: 'small', role: 'status', 'aria-live': 'polite' });
    const mail = btn('Email link to client', async () => {
      mail.disabled = true; said.className = 'small muted'; said.textContent = 'Sending…';
      const r = await A.call('emailPortalLink', { client_id: cid });
      mail.disabled = false;
      if (!r.ok) {
        said.className = 'small error';
        said.textContent = r.error && r.error.code === 'no_address' ? 'No email address on file for this client. Add one, then tap again.' : errMsg(r.error);
        return;
      }
      const d = r.data || {};
      said.className = 'small' + (d.sent ? ' ok' : ' error');
      said.dataset.state = d.sent ? 'sent' : String(d.blocked_reason || 'not_sent');
      said.textContent = d.sent ? 'Sent to ' + (d.to_masked || 'the client') : (MAIL_WHY[d.blocked_reason] || 'Not sent' + (d.blocked_reason ? ': ' + String(d.blocked_reason).replace(/_/g, ' ') : '')) + (d.to_masked && d.blocked_reason !== 'just_sent' ? ' · ' + d.to_masked : '');
    }, 'btn-ghost btn-sm', { id: 'portal-email' });
    function draw() {
      const url = urlNow();
      reveal.hidden = known(); copy.hidden = !url; rot.hidden = !known();
      show.textContent = !known() ? 'hidden' : url ? short(url) : 'none yet';
      rot.textContent = url ? 'New link' : 'Create link';
    }
    draw();
    return el('div', { class: 'kv', id: 'portal-row' }, el('span', { class: 'muted' }, 'Client page link'),
      el('span', { class: 'row', style: 'flex-wrap: wrap; gap: 6px; justify-content: flex-end' }, show, reveal, copy, rot, mail, said));
  }

  // Lead source (for CPL/CAC) and day preference (for the recommended day) on the client page (dashboard pass).
  const CHANNELS = ['EDDM', 'GoogleAds', 'YardSigns', 'Referral', 'Website', 'Social', 'Other'];
  function sourceBlock(c) {
    const src = sel('lead-source', [['', 'Unknown']].concat(CHANNELS.map(x => [x, x === 'GoogleAds' ? 'Google Ads' : x === 'YardSigns' ? 'Yard signs' : x])), c.lead_source || '');
    const day = sel('pref-day', [['', 'Any day']].concat(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map(x => [x, x])), c.preferred_day || '');
    const fixed = el('input', { id: 'fixed-day', type: 'checkbox', checked: c.fixed_day === true || false });
    const save = btn('Save', async () => {
      save.disabled = true;
      const r = await A.call('setClientLeadSource', { client_id: c.client_id, lead_source: src.value, preferred_day: day.value, fixed_day: fixed.checked });
      save.disabled = false;
      if (!r.ok) return toast(errMsg(r.error));
      toast('Saved');
    }, 'btn-ghost btn-sm', { id: 'lead-save' });
    return [el('h2', {}, 'Source and schedule'), el('div', { class: 'card', id: 'source-block' }, field('Lead source (how they found us)', src),
      el('div', { class: 'grid2 tight' }, el('div', {}, field('Preferred day', day)), el('label', { class: 'check-mini', for: 'fixed-day' }, fixed, el('span', {}, 'Fixed day (never move)'))), save)];
  }

  async function propertyPage(args) {
    const id = args[0] || '';
    screen('Property', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getProperty', { property_id: id }]], ([r]) => drawProperty(r, id));
  }
  function drawProperty(r, id) {
    if (!r.ok) return screen('Property', errBox(r.error), link('‹ Clients', '#/clients', 'btn btn-ghost'));
    const p = r.data.property, c = r.data.client;
    if (U.setBack && c) U.setBack('#/client/' + encodeURIComponent(c.client_id));   // pass 28
    // property intelligence (1.9.0, property.js): measurement card, AI analysis, calculators
    const intelBox = el('div', { id: 'prop-intel' }), chemPanel = el('div', { class: 'panel', hidden: true });   // pass 10: Log application
    if (U.propIntel) U.propIntel.section(intelBox, p.property_id);
    // pass 17: share with the crew from the office (contracts 1, 3, 9): the gallery the crew sees on their Job screen, a note for the crew,
    // a photo or a video (crew-visible by default here: this page is about the property), and the property's own Drive folder (office only)
    const mPanel = el('div', { class: 'panel', hidden: true, id: 'prop-media-panel' }), mClose = () => btn('Cancel', () => { mPanel.hidden = true; }, 'btn-ghost');
    const refs = { property_id: p.property_id }, again = () => { mPanel.hidden = true; A.forceFresh(); propertyPage([p.property_id]); };
    const queued = () => { mPanel.hidden = true; A.forceFresh(); setTimeout(() => { if (location.hash.indexOf('#/property/') === 0) propertyPage([p.property_id]); }, 1500); };
    const mediaBlock = U.mediaGallery ? [U.mediaGallery(r.data.property_media || [], { id: 'prop-gallery', total: r.data.property_media_total, propertyId: p.property_id,
      empty: 'Nothing shared with the crew yet. Add a photo, a video or a note: the crew sees it on the Job screen at this property.' }),
      el('div', { class: 'grid3 media-acts', id: 'prop-media-acts' },
        btn('Add note for crew…', () => { mPanel.hidden = false; crewNotePanel(mPanel, refs, again, mClose(), { crewVisible: true, title: 'Note for the crew', label: 'What the crew should know here', idp: 'pn' }); }, 'btn-ghost', { id: 'prop-note' }),
        btn('Add photo…', () => { mPanel.hidden = false; officePhotoPanel(mPanel, refs, queued, mClose(), { crewVisible: true }); }, 'btn-ghost', { id: 'prop-photo' }),
        U.videoPanel ? btn('Add video…', () => { mPanel.hidden = false; U.videoPanel(mPanel, refs, queued, mClose(), { crewVisible: true, idp: 'pv' }); }, 'btn-ghost', { id: 'prop-video' }) : null),
      U.uploadBar ? U.uploadBar({ property_id: p.property_id }) : null, mPanel] : null;
    screen(addr(p) || id, c ? el('p', {}, 'Client: ', link(c.display_name, '#/client/' + encodeURIComponent(c.client_id))) : null,
      el('p', { class: 'muted' }, fullAddr(p)),
      el('div', { class: 'grid2' }, r.data.maps_url ? ext('Open in Maps', r.data.maps_url, 'btn btn-ghost') : null,
        // contract 3: the property's Drive folder (agreements, PDFs, every photo). Never shown to the crew; they get per-file links only.
        // Builder S: drive_folder_url is '' until a folder exists; openPropertyFolder makes it on demand and answers {url, made}
        r.data.drive_folder_url ? el('a', { href: r.data.drive_folder_url, class: 'btn btn-ghost', target: '_blank', rel: 'noopener', id: 'prop-folder', 'aria-label': 'Open client folder in Google Drive (new tab)' }, 'Open client folder')
          : btn('Open client folder', async e => {
            const b = e.currentTarget, w = window.open('about:blank', '_blank');   // opened inside the tap so no pop-up blocker stops it
            b.disabled = true;
            const res = await A.call('openPropertyFolder', { property_id: p.property_id });
            b.disabled = false;
            if (!res.ok || !res.data.url) { if (w) w.close(); return toast(res.ok ? 'No folder link came back' : errMsg(res.error)); }
            if (w) w.location.href = res.data.url; else window.open(res.data.url, '_blank', 'noopener');
            b.dataset.url = res.data.url;
            if (res.data.made) toast('Made the client folder in Drive');
          }, 'btn-ghost', { id: 'prop-folder', 'aria-label': 'Open client folder in Google Drive (new tab; made on first use)' })),
      el('div', { class: 'card' }, kv('Access notes', p.access_notes), kv('Bed notes', p.bed_notes || '—'),
        kv('Crew', p.crew), kv('Route day', p.route_day), kv('Status', p.status)),
      U.positionCard ? U.positionCard(p, { suspect: r.data.geo_suspect || '', has: r.data.has_position }) : null,   // pass 24 (geo.js): Map position, from this reply (no extra call)
      el('div', { class: 'grid2' }, link('Measure', '#/measure/' + encodeURIComponent(p.property_id), 'btn btn-ghost', ),
        U.can('edit_prices') ? link('New estimate', '#/estimate/new/' + encodeURIComponent(p.client_id) + '/' + encodeURIComponent(p.property_id), 'btn btn-primary') : null),
      mediaBlock,
      intelBox,
      r.data.budget ? [el('h2', {}, 'Budget vs actual'), el('div', { class: 'card', id: 'prop-budget' }, el('p', { class: 'small' }, r.data.budget.text),   // pass 13 (Budget.gs)
        r.data.budget.visits.filter(x => x.text).map(x => el('div', { class: 'kv' + (x.over ? ' over-budget' : '') }, el('span', { class: 'muted' }, nice(x.date)), el('span', {}, x.text))))] : null,
      // pass 22 (season.js): Dates on each Active rule, Add recurring job for this property
      U.ruleBlock ? U.ruleBlock({ rules: r.data.rules || [], heading: 'Rules', properties: [p], property_id: p.property_id, client_id: c ? c.client_id : '', reload: () => propertyPage([p.property_id]) })
        : [el('h2', {}, 'Rules'), r.data.rules.length ? el('ul', { class: 'plain' }, r.data.rules.map(x => el('li', {}, el('div', { class: 'row between' }, el('strong', {}, x.title), chip(x.status === 'Active' ? 'Active' : 'Ended')),
          el('div', { class: 'muted' }, ruleLine(x) + ' · from ' + x.effective_from + (x.effective_to ? ' to ' + x.effective_to : ''))))) : el('p', { class: 'muted' }, 'No rules.')],
      el('h2', {}, 'Upcoming visits'), visitList(r.data.visits_upcoming),
      el('h2', {}, 'Estimates and agreements'), agList(r.data.agreements),
      // the older "Recent photos" list (every photo, crew-visible or not) stays under the gallery when the server still sends it
      (r.data.photos || []).length ? [el('h2', {}, 'Recent photos (all)'), el('ul', { class: 'plain' }, r.data.photos.map(m => el('li', {}, fmtWhen(m.taken_at) + (m.text ? ' · ' + m.text : '') + ' · ',
        m.drive_url ? ext('Open photo', m.drive_url) : 'no file')))] : U.mediaGallery ? null : el('p', { class: 'muted' }, 'No photos yet.'),
      U.chemList && r.data.chem_applications ? [el('h2', {}, 'Chemical applications'), U.chemList(r.data.chem_applications), chemPanel,
        btn('Log application', () => U.chemForm(chemPanel, { property_id: p.property_id }, () => { A.forceFresh(); propertyPage([p.property_id]); }), 'btn-ghost', { id: 'prop-chem' })] : null,   // pass 10
      c ? link('‹ ' + c.display_name, '#/client/' + encodeURIComponent(c.client_id), 'btn btn-ghost') : null);
  }

  /* ======================= Estimates ======================= */

  async function estimates(args) {
    const status = AG_STATUSES.indexOf(args[0]) >= 0 ? args[0] : '';
    screen('Estimates', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listAgreements', status ? { status } : {}]], ([r]) => drawEstimates(r, status));
  }
  function drawEstimates(r, status) {
    const filters = el('div', { class: 'filters', role: 'group', 'aria-label': 'Status' }, [['', 'All']].concat(AG_STATUSES.map(s => [s, AG_LABEL[s] || s])).map(([s, t]) =>
      U.tip(el('a', { href: '#/estimates' + (s ? '/' + s : ''), id: 'est-tab-' + (s || 'all'), class: 'btn btn-sm btn-toggle' + (s === status ? ' on' : ''), 'aria-current': s === status ? 'true' : false },
        t + (r.ok && s && r.data.counts[s] ? ' ' + r.data.counts[s] : '')), AG_TIPS[s])));
    if (!r.ok) return screen('Estimates', U.can('edit_prices') ? link('New estimate', '#/estimate/new', 'btn btn-primary') : null, filters, errBox(r.error));
    screen('Estimates', U.can('edit_prices') ? link('New estimate', '#/estimate/new', 'btn btn-primary') : null, filters,
      el('p', { class: 'muted' }, r.data.total + (status ? ' ' + status.toLowerCase() : '') + ' estimate(s)'),
      el('ul', { class: 'stops' }, r.data.agreements.map(g => el('li', {}, el('a', { class: 'stop', href: '#/estimate/' + encodeURIComponent(g.agreement_id) },
        el('span', { class: 'stop-main' }, el('strong', {}, g.client_name), el('span', { class: 'muted' }, (KIND_LABEL[g.kind] || g.kind) + ' · ' + g.address),
          el('span', { class: 'muted small' }, estLabel(g.agreement_id) + ' · ' + money(g.subtotal_cents) + ' · updated ' + fmtWhen(g.updated_at))), chip(g.status))))));
  }

  // New estimate: client (search or preset) -> property -> kind -> tier -> Create draft.
  async function newEstimate(args) {
    const [clientId, propertyId] = args;
    const oP = options();   // catalog/tiers load while the client loads (perf pass: in parallel, not one after the other)
    const box = el('div', {}), out = el('div', {});
    screen('New estimate', box);
    async function step2(cid) {
      fill(box, el('p', { class: 'muted' }, 'Loading…'));
      const [r, o] = await Promise.all([A.call('getClient', { client_id: cid }), oP]);
      if (!r.ok) return fill(box, errBox(r.error));
      const props = r.data.properties || [];
      if (!props.length) return fill(box, el('p', { class: 'error' }, 'This client has no property yet. Add one in the sheet first.'));
      const p = sel('ne-prop', props.map(x => [x.property_id, (x.label ? x.label + ' · ' : '') + addr(x)]), propertyId || props[0].property_id);
      const k = sel('ne-kind', KINDS.map(x => [x, KIND_LABEL[x]]), 'Recurring');
      const t = el('select', { id: 'ne-tier' });
      const fillTiers = () => { const want = k.value === 'Robot' ? 'Robot' : 'Standard', ts = (o ? o.tiers : []).filter(x => x.variant === want);
        fill(t, el('option', { value: '' }, 'Custom (no tier)'), ...ts.map(x => el('option', { value: x.tier_id }, x.tier_name))); };
      k.addEventListener('change', fillTiers); fillTiers();
      const go = btn('Create draft', async () => {
        go.disabled = true;
        const res = await A.call('createAgreement', { client_id: cid, property_id: p.value, kind: k.value, tier_id: t.value });
        go.disabled = false;
        if (!res.ok) return fill(out, errBox(res.error));
        if (res.data.warnings && res.data.warnings.length) toast(res.data.warnings.join('; '));
        location.hash = '#/estimate/' + encodeURIComponent(res.data.agreement.agreement_id);
      }, 'btn-primary');
      fill(box, el('p', {}, el('strong', {}, r.data.client.display_name)), field('Property', p), field('Kind', k), field('Tier (loads its lines)', t), out, go,
        link('‹ Estimates', '#/estimates', 'btn btn-ghost'));
    }
    if (clientId) step2(clientId);
    else fill(box, ...clientPicker(c => step2(c.client_id), 'Client'), link('‹ Estimates', '#/estimates', 'btn btn-ghost'));
  }

  // pass 13 (Budget.gs budgetFactors_): "≈ 1.2 budget h per visit · 5.2 h / month" from the lines (minutes per $100 of a line by client type)
  function budgetHours(lines, f, com) {
    if (!f) return '';
    const k = com ? 'com' : 'res', vpm = f.visits_per_month || {};
    let visit = 0, month = 0;
    lines.filter(l => l.inclusion !== 'AddOn').forEach(l => {
      const per = ((f.items[l.item_id] || f.custom)[k]) || 0, m = (Number(l.price_cents) || 0) * (Number(l.qty) || 1) / 10000 * per;
      visit += m; month += m * (vpm[String(l.cadence || '').toLowerCase()] || 0);
    });
    if (!(visit > 0)) return '';
    const h = x => (Math.round(x / 6) / 10).toString();
    return '≈ ' + h(visit) + ' budget h per visit' + (month > 0 ? ' · ' + h(month) + ' h / month' : '') + (com ? ' (commercial rate)' : '');
  }
  /* Pass 17 (contract 4, owner 12-03: the old line summed every line as one visit): the server's budgetSummary_ from getAgreement, per line
   * (repeats, visits a year, budget minutes a visit) and "≈ X h / month · typical visit ≈ Y min" (typical = the most frequent cadence).
   * It is the saved estimate's; after an edit the summary says "as last saved" until Save. */
  const CAD_WORD = { weekly: 'Weekly', biweekly: 'Every 2 weeks', monthly: 'Monthly', once: 'Once', '': 'Once' };
  function budgetSummaryText(bs) {
    const h = m => (Math.round(Number(m || 0) / 6) / 10).toString(), rows = bs.per_line || [];
    if (Number(bs.per_month_minutes) > 0) return '≈ ' + h(bs.per_month_minutes) + ' h / month · typical visit ≈ ' + Math.round(Number(bs.per_visit_minutes_typical) || 0) + ' min';
    const job = rows.reduce((t, x) => t + (Number(x.budget_minutes_per_visit) || 0), 0);
    return job > 0 ? '≈ ' + h(job) + ' h for the job' : '';
  }
  function budgetTable(bs) {
    const rows = bs.per_line || [];
    if (!rows.length) return null;
    return [el('h2', {}, 'Budget per line'), table('ag-budget-table', [['Line', x => x.name + (x.add_on ? ' (add-on)' : '')], ['Repeats', x => CAD_WORD[String(x.cadence || '').toLowerCase()] || x.cadence],
      ['Visits / yr', x => String(x.visits_per_year), 1], ['Budget min / visit', x => String(Math.round(Number(x.budget_minutes_per_visit) || 0)), 1]], rows)];
  }
  function totalsOf(lines, rateBp, exempt) {
    const amt = l => Math.round((Number(l.price_cents) || 0) * (Number(l.qty) || 0));
    const sub = lines.reduce((t, l) => t + amt(l), 0), tb = lines.filter(l => l.taxable).reduce((t, l) => t + amt(l), 0);
    const tax = exempt ? 0 : Math.round(tb * rateBp / 10000);
    return { sub, tax, total: sub + tax };
  }

  /* The line editor of the estimate editor, also used by the new-invoice form: one row per line (name, qty, each $, repeats when
   * opts.cadence, tax, delete), catalog search, Add custom line. lines ([{item_id, name, qty, price_cents, taxable, cadence?, inclusion?}])
   * is edited in place; opts.onEdit runs after every change, opts.onDraw after every redraw. */
  function lineEditor(lines, o, opts) {
    const linesBox = el('div', {}), edit = () => { if (opts.onEdit) opts.onEdit(); };
    const drawLines = () => {
      fill(linesBox, ...lines.map((l, i) => {
        const name = el('input', { type: 'text', value: l.name, 'aria-label': 'Line ' + (i + 1) + ' name', maxlength: '200', oninput: e => { l.name = e.target.value; edit(); } });
        const qty = el('input', { type: 'number', value: String(l.qty), min: '0', step: 'any', inputmode: 'decimal', 'aria-label': 'Line ' + (i + 1) + ' quantity', oninput: e => { l.qty = Number(e.target.value); edit(); } });
        const price = el('input', { type: 'text', value: dollars(l.price_cents), inputmode: 'decimal', 'aria-label': 'Line ' + (i + 1) + ' unit price in dollars', oninput: e => { const c = cents(e.target.value); l.price_cents = isNaN(c) || c === '' ? 0 : c; edit(); } });
        const tax = el('input', { type: 'checkbox', checked: l.taxable || false, 'aria-label': 'Line ' + (i + 1) + ' taxable', onchange: e => { l.taxable = e.target.checked; edit(); } });
        let cad = null;
        if (opts.cadence) {
          cad = sel('', CADENCES.map(c => [c, c || 'no repeat']).concat(CADENCES.indexOf(l.cadence) < 0 ? [[l.cadence, l.cadence]] : []), l.cadence, { 'aria-label': 'Line ' + (i + 1) + ' repeats', onchange: e => { l.cadence = e.target.value; edit(); } });
          cad.removeAttribute('id');
        }
        return el('div', { class: 'qline' }, name,
          el('div', { class: 'qline-grid' }, el('label', { class: 'mini' }, 'Qty', qty), el('label', { class: 'mini' }, 'Each $', price),
            cad ? el('label', { class: 'mini' }, 'Repeats', cad) : null, el('label', { class: 'mini check-mini' }, tax, 'Tax'),
            btn('Delete', () => { lines.splice(i, 1); edit(); drawLines(); }, 'btn-ghost btn-sm btn-del', { 'aria-label': 'Delete line ' + (i + 1) })));
      }), lines.length ? '' : el('p', { class: 'muted' }, opts.empty || 'No lines yet.'));
      if (opts.onDraw) opts.onDraw();
    };
    const catQ = el('input', { id: 'cat-q', type: 'search', placeholder: 'Search the catalog', autocomplete: 'off' }), catOut = el('div', {});
    catQ.addEventListener('input', () => {
      const v = catQ.value.trim().toLowerCase();
      if (!v) return fill(catOut);
      const hits = (o ? o.catalog : []).filter(c => (c.name + ' ' + c.item_id + ' ' + (c.category || '')).toLowerCase().indexOf(v) >= 0).slice(0, 8);
      fill(catOut, el('ul', { class: 'plain picks' }, hits.map(c => el('li', {}, btn(c.name + ' · ' + (c.default_price_cents !== '' ? money(c.default_price_cents) : (c.price_rule || 'no price')), () => {
        lines.push({ item_id: c.item_id, name: c.name, qty: 1, price_cents: c.default_price_cents === '' ? 0 : c.default_price_cents, taxable: c.taxable === true, cadence: c.cadence || '', inclusion: 'Included' });
        catQ.value = ''; fill(catOut); edit(); drawLines();
      }, 'btn-ghost btn-pick')))), hits.length ? '' : el('p', { class: 'muted small' }, 'No match.'));
    });
    const addCustom = btn('Add custom line', () => { lines.push({ item_id: '', name: '', qty: 1, price_cents: 0, taxable: false, cadence: '', inclusion: 'Included' }); edit(); drawLines();
      const ins = linesBox.querySelectorAll('.qline input[type=text]'); if (ins.length) ins[ins.length - 2].focus(); }, 'btn-ghost', { id: 'add-custom-line' });
    return { draw: drawLines, nodes: [linesBox, field('Add from catalog', catQ), catOut, addCustom] };
  }

  /* Recommended day (dashboard pass): chips for the best weekdays (recommendDay: nearest route + room that day); a tap sets the start
   * date (the rule's anchor) to the next such weekday. Shown for recurring kinds in the estimate editor. */
  const recurringKind = k => k === 'Recurring' || k === 'Commercial';
  const FREQ_OF = { weekly: 'Weekly', biweekly: 'Biweekly', monthly: 'Monthly' };
  const freqOfLines = ls => { const c = ls.map(l => String(l.cadence || '').toLowerCase()).find(x => FREQ_OF[x]); return FREQ_OF[c] || 'Weekly'; };
  function recommendChips(propertyId, frequency, apply) {
    const box = el('div', { class: 'recbox', id: 'rec-day', 'aria-live': 'polite' }, el('p', { class: 'muted small' }, 'Finding the best day…'));
    if (!propertyId) { fill(box); return box; }
    A.call('recommendDay', { property_id: propertyId, frequency }).then(r => {
      if (!r.ok) return fill(box, el('p', { class: 'muted small' }, 'Recommended day: ' + (r.error && r.error.code === 'no_position' ? 'this property has no map position yet.' : errMsg(r.error))));
      const top3 = r.data.ranked.slice(0, 3);
      fill(box, el('p', { class: 'reclabel' }, 'Recommended day (' + frequency.toLowerCase() + ')'),
        top3.length ? el('div', { class: 'chips', role: 'group', 'aria-label': 'Recommended days' }, top3.map((d, i) => btn((i === 0 ? '★ ' : '') + d.weekday + ' · +' + d.detour_minutes + ' min', e => {
          const me = e.currentTarget;
          apply(d.next_date); [...box.querySelectorAll('.recchip')].forEach(x => x.setAttribute('aria-pressed', String(x === me)));
          toast('Start date set to ' + nice(d.next_date));
        }, 'btn-sm btn-toggle recchip', { 'aria-pressed': 'false', title: d.reason, 'data-date': d.next_date }))) : null,
        el('ul', { class: 'plain recwhy' }, top3.map(d => el('li', { class: 'muted small' }, d.reason))),
        r.data.notes.map(x => el('p', { class: 'muted small' }, x)));
    });
    return box;
  }

  async function estimateEditor(args) {
    const id = args[0] || '';
    if (id === 'new') return newEstimate(args.slice(1));
    screen('Estimate', el('p', { class: 'muted' }, 'Loading…'));
    const [r, o] = await Promise.all([A.call('getAgreement', { agreement_id: id }), options()]);
    if (!r.ok) return screen('Estimate', errBox(r.error), link('‹ Estimates', '#/estimates', 'btn btn-ghost'));
    const d = r.data, g = d.agreement, can = d.can || {}, rate = (d.totals && d.totals.tax_rate_bp) || (o && o.tax_rate_bp) || 825, exempt = !!(d.totals && d.totals.tax_exempt);
    const reload = () => estimateEditor([id]);
    const msg = el('div', { 'aria-live': 'polite' }), panel = el('div', { class: 'panel', hidden: true });
    let dirty = false;
    const lines = d.lines.map(l => ({ item_id: l.item_id, name: l.name, qty: l.qty === '' ? 1 : l.qty, price_cents: l.price_cents, taxable: l.taxable === true, cadence: l.cadence || '', inclusion: l.inclusion || 'Included' }));
    const totBox = el('div', { class: 'card totals' });
    const com = g.kind === 'Commercial' || (d.client && d.client.client_type === 'Commercial');
    // pass 17: budget from the server's summary (contract 4); an older server without it falls back to the per-visit estimate from the lines
    const bs = d.budget_summary || null, bsText = bs ? budgetSummaryText(bs) : '';
    const drawTotals = () => { const t = totalsOf(lines, rate, exempt), bh = bs ? bsText : budgetHours(lines, o && o.budget, com);
      fill(totBox, kv('Subtotal', money(t.sub)), kv(exempt ? 'Tax (exempt)' : 'Estimated tax (' + (rate / 100) + '%)', money(t.tax)), kv(g.kind === 'OneOff' || g.kind === 'Robot' ? 'Total' : 'Total per visit', money(t.total)),
        bh ? kv('Budget hours', el('span', {}, el('span', { id: 'ag-budget' }, bh), bs && dirty ? el('span', { class: 'muted small', id: 'ag-budget-stale' }, ' (as last saved; Save to update)') : null)) : null); };
    const mark = () => { dirty = true; drawTotals(); };
    const head = [el('div', { class: 'row between' }, chip(g.status), el('span', { class: 'muted' }, estLabel(g.agreement_id) + ' · ' + (KIND_LABEL[g.kind] || g.kind))),
      el('div', { class: 'card' }, kv('Client', d.client ? link(d.client.display_name, '#/client/' + encodeURIComponent(d.client.client_id)) : g.client_id),
        kv('Property', d.property ? link(addr(d.property), '#/property/' + encodeURIComponent(d.property.property_id)) : g.property_id),
        d.client && d.client.billing_email ? kv('Email', d.client.billing_email) : null,
        g.sent_at ? kv('Sent', fmtWhen(g.sent_at)) : null, g.last_viewed_at ? kv('Last viewed', fmtWhen(g.last_viewed_at)) : null,
        g.accepted_at ? kv('Accepted', fmtWhen(g.accepted_at) + (g.accepter_name ? ' by ' + g.accepter_name : '')) : null,
        g.signed_at ? kv('Signed', fmtWhen(g.signed_at) + ' by ' + g.signer_name) : null,
        g.decline_reason ? kv('Declined because', g.decline_reason) : null,
        d.link_active ? kv('Link', 'active until ' + fmtWhen(g.expires_at)) : null)];

    let body, pp = null;
    const fields = {}, ppBox = el('div', { id: 'pp-box', hidden: g.billing_mode !== 'Prepay' || undefined });
    if (can.edit) {
      const kinds = KINDS.map(x => [x, KIND_LABEL[x]]);
      fields.kind = sel('ag-kind', kinds, g.kind, { onchange: () => { dirty = true; } });
      const want = g.kind === 'Robot' ? 'Robot' : 'Standard';
      fields.tier = sel('ag-tier', [['', 'Custom (no tier)']].concat((o ? o.tiers : []).filter(x => x.variant === want || x.tier_id === g.tier_id).map(x => [x.tier_id, x.tier_name])), g.tier_id);
      fields.billing = sel('ag-billing', (o ? o.billing_modes : [g.billing_mode]), g.billing_mode, { onchange: () => { dirty = true; ppBox.hidden = fields.billing.value !== 'Prepay'; if (pp && !ppBox.hidden) pp.load(); } });
      fields.template = sel('ag-template', (o ? o.templates : []).map(t => [t.template_id, t.title + ' (v' + t.version + ')']).concat(o && o.templates.some(t => t.template_id === g.template_id) ? [] : [[g.template_id, g.template_id]]), g.template_id, { onchange: () => { dirty = true; } });
      fields.start = el('input', { id: 'ag-start', type: 'date', value: g.start_date || '', onchange: () => { dirty = true; } });
      fields.valid = el('input', { id: 'ag-valid', type: 'date', value: g.valid_until || '', onchange: () => { dirty = true; } });
      fields.note = el('textarea', { id: 'ag-note', rows: '3', maxlength: '2000', oninput: () => { dirty = true; } }, g.quote_note || '');
      const loadTier = btn('Load tier lines', async () => {
        if (!fields.tier.value) return toast('Pick a tier first');
        if (lines.length && !confirm('Replace all lines with the ' + fields.tier.options[fields.tier.selectedIndex].text + ' tier?')) return;
        const res = await A.call('updateAgreement', { agreement_id: id, patch: { tier_id: fields.tier.value }, load_tier: true });
        if (!res.ok) return fill(msg, errBox(res.error));
        if (res.data.warnings && res.data.warnings.length) toast(res.data.warnings.join('; '));
        reload();
      }, 'btn-ghost btn-sm');
      const ed = lineEditor(lines, o, { cadence: true, onEdit: () => { mark(); if (pp) pp.redraw(); }, onDraw: () => { drawTotals(); if (pp) pp.redraw(); }, empty: 'No lines yet. Load a tier or add lines.' });
      if (U.prepayHelper) { pp = U.prepayHelper(o, () => totalsOf(lines, rate, exempt).total, Object.assign({ frequency: freqOfLines(lines) }, g), () => { dirty = true; }); ppBox.append(pp.node); }
      ed.draw();
      // 1.9.0: "Suggested from measurements" chips (property.js); a tap adds the line like a catalog pick
      const sugg = U.propIntel ? U.propIntel.chips(g.property_id, l => { lines.push(l); mark(); ed.draw(); }) : null;
      body = [el('h2', {}, 'Quote'), field('Kind', fields.kind), el('label', { for: 'ag-tier' }, 'Tier'), el('div', { class: 'row' }, fields.tier, loadTier),
        el('h2', {}, 'Lines'), sugg, ed.nodes, totBox, bs ? budgetTable(bs) : null,
        el('h2', {}, 'Terms'), field('Billing', fields.billing), ppBox, field('Terms template', fields.template), field('Start date', fields.start),
        recurringKind(g.kind) ? recommendChips(g.property_id, freqOfLines(lines), d => { fields.start.value = d; dirty = true; }) : null, field('Valid until', fields.valid),
        field('Note to the client (shown on the quote)', fields.note)];
    } else {
      drawTotals();
      body = [el('h2', {}, 'Lines'), el('ul', { class: 'plain' }, lines.map(l => el('li', { class: 'row between' }, el('span', {}, l.name + (Number(l.qty) !== 1 ? ' × ' + l.qty : '') + (l.cadence ? ' · ' + l.cadence : '') + (l.taxable ? ' · tax' : '')),
        el('span', {}, money(Math.round(l.price_cents * l.qty)))))), totBox, bs ? budgetTable(bs) : null,
        g.quote_note ? el('div', { class: 'note' }, g.quote_note) : null,
        el('div', { class: 'card' }, kv('Billing', g.billing_mode), kv('Terms', d.terms ? d.terms.title + ' (v' + d.terms.version + ')' : g.template_id), kv('Start', g.start_date), kv('Valid until', g.valid_until))];
    }

    async function save(quiet) {
      if (!can.edit) return true;
      const bad = lines.findIndex(l => !String(l.name || '').trim());
      if (bad >= 0) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Line ' + (bad + 1) + ' needs a name.')); return false; }
      const patch = { kind: fields.kind.value, tier_id: fields.tier.value, billing_mode: fields.billing.value, template_id: fields.template.value,
        start_date: fields.start.value, valid_until: fields.valid.value, quote_note: fields.note.value };
      // pass 29 (§7): a prepaid season: the season value from the plan's visits x the price per visit (est_annual_cents, what the prepay invoice uses)
      if (pp && fields.billing.value === 'Prepay' && pp.value() > 0) Object.assign(patch, { est_annual_cents: pp.value(), prepay_plan: pp.plan(), prepay_visits: pp.visits() });
      const res = await A.call('updateAgreement', { agreement_id: id, patch, lines: lines.map(l => ({ item_id: l.item_id, name: String(l.name).trim(), qty: l.qty, price_cents: l.price_cents,
        taxable: l.taxable, cadence: l.cadence, inclusion: l.inclusion })) });
      if (!res.ok) { fill(msg, errBox(res.error)); return false; }
      dirty = false;
      if (!quiet) { toast('Saved'); reload(); }
      return true;
    }
    const sendPanel = () => {
      const email = d.client && d.client.billing_email;
      const go = async via => {
        if (dirty && !(await save(true))) return;
        const res = await A.call('sendAgreement', { agreement_id: id, via });
        if (!res.ok) return fill(panel, el('h2', {}, 'Send'), errBox(res.error), btn('Close', () => { panel.hidden = true; }, 'btn-ghost'));
        const urlIn = el('input', { id: 'send-url', type: 'text', readonly: true, value: res.data.url });
        fill(panel, el('h2', {}, res.data.emailed ? 'Emailed to ' + res.data.to : res.data.email_error ? 'Email failed: ' + res.data.email_error : 'Link ready'),
          el('p', { class: 'muted small' }, 'Anyone with this link can see and accept this quote until ' + fmtWhen(res.data.expires_at) + '. Sending again makes a new link and turns this one off.'),
          field('Quote link', urlIn),
          el('div', { class: 'grid2' }, btn('Copy link', async () => { try { await navigator.clipboard.writeText(res.data.url); toast('Link copied'); } catch (e) { urlIn.select(); toast('Select and copy the link'); } }, 'btn-primary'),
            ext('Open', res.data.url, 'btn btn-ghost')),
          btn('Done', reload, 'btn-ghost'));
        urlIn.focus(); urlIn.select();
      };
      panel.hidden = false;
      fill(panel, el('h2', {}, g.status === 'Draft' ? 'Send this quote' : 'Send again (new link)'),
        email ? btn('Email to ' + email, () => go('email'), 'btn-primary') : el('p', { class: 'muted' }, 'No billing email on this client; use a link.'),
        btn('Get a link to copy', () => go('link'), email ? 'btn-ghost' : 'btn-primary'), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost'));
    };
    const oneOffVisit = () => {
      visitPanel(panel, today(), null, { client_id: g.client_id, property_id: g.property_id, agreement_id: id, title: lines.map(l => l.name).join(' + ').slice(0, 120) });
    };
    const actions = el('div', { class: 'grid2 actions' },
      can.edit ? btn('Save', () => save(false), 'btn-primary', { id: 'ag-save' }) : null,
      can.send ? btn(g.status === 'Draft' ? 'Send…' : 'Send again…', sendPanel, 'btn-sage', { id: 'ag-send' }) : null,
      can.activate ? btn('Activate', async () => {
        if (!confirm(g.kind === 'OneOff' ? 'Activate this one-off job? You then add its visit(s).' : 'Activate? This creates the recurring rule(s) and puts visits on the schedule.')) return;
        const res = await A.call('activateAgreement', { agreement_id: id });
        if (!res.ok) return fill(msg, errBox(res.error));
        toast(res.data.rule_ids.length ? res.data.rule_ids.length + ' rule(s) · ' + res.data.visits_created + ' visit(s) scheduled' : 'Active' + (res.data.robot_id ? ' · robot ' + res.data.robot_id + ' added' : ''));
        reload();
      }, 'btn-primary', { id: 'ag-activate' }) : null,
      (g.status === 'Active' || g.status === 'Accepted') && g.kind === 'OneOff' ? btn('Schedule visit…', oneOffVisit, 'btn-sage', { id: 'ag-visit' }) : null,
      // pass 26 (booking.js): a site visit for this estimate's property in the estimator's next open time
      U.bookVisitSheet && g.client_id && ['Draft', 'Sent', 'Viewed'].indexOf(g.status) >= 0 ? btn('Book site visit', () => U.bookVisitSheet({ client_id: g.client_id, client_name: d.client ? d.client.display_name : '',
        property_id: g.property_id, onBooked: () => { A.forceFresh(); reload(); } }), 'btn-ghost', { id: 'ag-book' }) : null,
      can.cancel ? btn('Cancel estimate', async () => {
        if (!confirm('Cancel this draft? It stays in the list as Cancelled.')) return;
        const res = await A.call('deleteAgreement', { agreement_id: id });
        if (!res.ok) return fill(msg, errBox(res.error));
        toast('Cancelled'); location.hash = '#/estimates';
      }, 'btn-ghost', { id: 'ag-cancel' }) : null,
      // pass 14 (notices.js): cancelling a live agreement asks why (Andes: ask churn reasons); price-wave churn counts these
      ['Accepted', 'Signed', 'Active'].indexOf(g.status) >= 0 && U.cancelAgreementPanel ? btn('Cancel agreement…', () => U.cancelAgreementPanel(g, panel, reload), 'btn-amber', { id: 'ag-cancel-live' }) : null);
    screen((d.client ? d.client.display_name : 'Estimate') + ' · ' + (g.kind === 'Robot' ? 'agreement' : 'estimate'), head, body, msg, actions, panel,
      d.rules.length ? [el('h2', {}, 'Rules'), el('ul', { class: 'plain' }, d.rules.map(x => el('li', {}, el('strong', {}, x.title), el('div', { class: 'muted' }, ruleLine(x) + ' · from ' + x.anchor_date))))] : null,
      d.visits.length ? [el('h2', {}, 'Linked visits'), visitList(d.visits.slice(0, 12))] : null,
      el('h2', {}, 'Timeline'), el('ul', { class: 'plain' }, (d.timeline || []).map(t => el('li', {}, el('strong', {}, t.what), ' · ', fmtWhen(t.at), t.by ? ' · ' + t.by : '', t.detail ? el('div', { class: 'muted small' }, t.detail) : null))),
      link('‹ Estimates', '#/estimates', 'btn btn-ghost'));
  }

  /* ======================= Dashboard (Home) + Analysis (dashboard pass, 2026-11-30) ======================= */

  // Charts are tiny inline SVG (no library): bars scale to the viewBox width, labels are <text>, each bar has a <title>.
  const SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, ...kids) {
    const n = document.createElementNS(SVGNS, tag);
    Object.entries(attrs || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v); });
    kids.flat().forEach(c => { if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return n;
  }
  const hrs = m => (Math.round(Number(m || 0) / 6) / 10).toString();
  const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthShort = m => MONTHS[Number(m.slice(5, 7)) - 1] + (m.slice(5, 7) === '01' ? ' ' + m.slice(2, 4) : '');
  const pct = (a, b) => (b ? Math.round((a - b) / b * 100) : null);
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

  const dashTabs = cur => (U.me() && (U.me().role === 'Owner' || U.me().role === 'Office') ? el('div', { class: 'seg', role: 'group', 'aria-label': 'Dashboard view', id: 'dash-tabs' },
    [['', 'Dashboard'], ['analysis', 'Analysis']].map(([k, t]) => el('a', { href: '#/dashboard' + (k ? '/' + k : ''), class: 'btn btn-toggle' + (k === cur ? ' on' : ''), 'aria-current': k === cur ? 'true' : false }, t))) : null);

  async function dashboard(args) {
    if (args[0] === 'analysis') return analysis(args.slice(1));
    screen('Dashboard', dashTabs(''), el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getDashboard', {}]], ([r]) => drawDashboard(r));
  }

  // A flag card: big number, what it is, a line under it; the whole card opens the screen that deals with it.
  const fcard = (n, label, sub, href, tone, id) => el('a', { class: 'fcard' + (tone ? ' fcard-' + tone : ''), href, id: id || false },
    el('strong', { class: 'fcard-n' }, String(n)), el('span', { class: 'fcard-l' }, label), sub ? el('span', { class: 'fcard-s' }, sub) : null);

  function jobCard(hbs, status, word, tone, id, owner) {
    const jobs = (hbs || []).filter(h => h.status === status);
    if (!jobs.length) return null;
    return fcard(jobs.length, word + ': ' + jobs.map(h => h.job).join(', '), status === 'NotRun' ? 'since the triggers were installed; informational' : status === 'Failed' ? 'last run threw: ' + (jobs[0].last_error || 'see the editor log') : 'no success in twice its interval',
      owner ? '#/settings' : '#/schedule', tone, id);
  }
  function capChart(c, dayMin) {
    const W = 300, top = 16, base = 66, full = base - top, col = W / 5, bw = 36;
    const label = c.crew + ' this week: ' + c.days.map((d, i) => WEEK[i] + ' ' + hrs(d.used_minutes) + ' of ' + hrs(d.avail_minutes || dayMin) + ' h').join(', ');
    return svg('svg', { viewBox: '0 0 ' + W + ' 84', class: 'capchart', role: 'img', 'aria-label': label, preserveAspectRatio: 'xMidYMid meet' },
      c.days.map((d, i) => {
        const avail = d.avail_minutes || dayMin, h = Math.round(Math.min(1, d.used_minutes / avail) * full), x = i * col + (col - bw) / 2;
        return svg('g', {}, svg('title', {}, WEEK[i] + ': ' + hrs(d.used_minutes) + ' h of ' + hrs(avail) + ' h (' + d.stops + ' stops, ' + d.drive_minutes + ' min driving)'),
          svg('rect', { x, y: top, width: bw, height: full, rx: 4, class: 'bar-bg' }),
          h ? svg('rect', { x, y: base - h, width: bw, height: h, rx: 4, class: d.over ? 'bar-over' : 'bar' }) : null,
          svg('text', { x: x + bw / 2, y: 12, class: 'bar-val', 'text-anchor': 'middle' }, hrs(d.used_minutes)),
          svg('text', { x: x + bw / 2, y: 81, class: 'bar-lab', 'text-anchor': 'middle' }, WEEK[i]));
      }));
  }

  function capacityBlock(cap) {
    const crews = (cap.crews || []).filter(c => c.week.stops || c.crew === cap.headline_crew);
    return el('section', { id: 'dash-capacity' }, el('h2', {}, 'This week'),
      el('p', { class: 'headline', id: 'dash-room' }, 'Room for ~' + cap.room_weekly_mows + ' more weekly mows', el('span', { class: 'muted small' }, ' · ' + cap.headline_crew + ', before another hire')),
      crews.map(c => el('div', { class: 'capcrew' }, el('div', { class: 'row between' }, el('strong', {}, c.crew),
        el('span', { class: 'muted small' }, hrs(c.week.used_minutes) + ' of ' + hrs(c.week.avail_minutes) + ' h · ' + c.week.stops + ' stops')), capChart(c, cap.day_minutes),
        // pass 14: hours past 40 in the week are overtime for W-2 people (1.5x): make a heavy week look dearer
        c.week.ot_minutes ? el('p', { class: 'note small cap-ot' }, '+' + hrs(c.week.ot_minutes) + ' h over 40 this week: overtime costs time and a half for W-2 people.') : null)),
      cap.unassigned && cap.unassigned.stops ? el('p', { class: 'muted small' }, cap.unassigned.stops + ' unassigned stop(s) this week (' + hrs(cap.unassigned.minutes) + ' h) are not in any crew\'s hours.') : null,
      link('Week schedule ›', '#/schedule/week/' + cap.week_start, 'btn btn-ghost'));
  }

  function drawDashboard(r) {
    if (!r.ok) return screen('Dashboard', dashTabs(''), errBox(r.error), btn('Try again', () => dashboard([]), 'btn-primary'));
    const d = r.data, f = d.flags || {}, owner = isOwner(), day = d.date || today();
    const flags = [
      f.approvals_waiting ? fcard(f.approvals_waiting, 'Approvals waiting', (owner && f.approvals_total_cents !== undefined ? money(f.approvals_total_cents) + ' · ' : '') + (f.held || 0) + ' held', '#/approvals', '', 'flag-approvals') : null,
      f.push_failures ? fcard(f.push_failures, 'Push failures', 'Stripe did not take them', '#/approvals', 'bad') : null,
      f.call_list ? fcard(f.call_list, 'Call list', '7+ days past due', '#/invoices/open', 'warn') : null,
      f.on_hold ? fcard(f.on_hold, 'Clients on hold', 'unpaid: off the route', '#/invoices/open', 'warn') : null,
      owner && f.ar_over_30 ? fcard(f.ar_over_30, 'Owed over 30 days', money(f.ar_over_30_cents), '#/invoices/open', 'warn', 'flag-ar30') : null,
      f.not_done_by_eod ? fcard(f.not_done_by_eod, 'Not done by 5 pm', 'still open today', '#/schedule/day/' + day, 'bad', 'flag-eod') : null,
      f.rain_makeups ? fcard(f.rain_makeups, 'Rain makeups', 'waiting to be done', '#/schedule/week/' + day, 'warn', 'flag-rain') : null,
      // pass 12: open stops today in the Day columns' Unassigned column (amber from 2, red from 4, like the column header)
      f.unassigned_today >= UNASSIGNED_WARN ? fcard(f.unassigned_today, 'Unassigned today: ' + f.unassigned_today, 'nobody is on these stops yet', '#/schedule/day/' + day,
        f.unassigned_today >= UNASSIGNED_BAD ? 'bad' : 'warn', 'flag-unassigned') : null,
      // pass 13 (Budget.gs): properties over 130% of budget on their last 3 visits -> Analysis
      f.over_budget ? fcard(f.over_budget, 'Over budget: ' + f.over_budget + ' propert' + (f.over_budget === 1 ? 'y' : 'ies'), 'underpriced or overworked', '#/dashboard/analysis/jobs', 'warn', 'flag-overbudget') : null,
      // pass 11: robots with an open problem / due a blade change (Robots.gs robotFlags_) -> #/robots
      f.robots && (f.robots.errors || f.robots.blade_due) ? fcard(f.robots.errors + f.robots.blade_due, 'Robots', f.robots.errors + ' error' + (f.robots.errors === 1 ? '' : 's') + ' / ' + f.robots.blade_due + ' blade-change due', '#/robots', f.robots.errors ? 'bad' : 'warn', 'flag-robots') : null,
      // pass 12: three job states, same words as the Schedule banner. Not yet run = amber and informational; Failed / Late = red.
      jobCard(f.heartbeats, 'Failed', 'Failed', 'bad', 'flag-jobs-failed', owner), jobCard(f.heartbeats, 'Late', 'Late', 'bad', 'flag-jobs-late', owner),
      jobCard(f.heartbeats, 'NotRun', 'Not yet run', 'warn', 'flag-jobs-notrun', owner),
      // pass 14: reminders ready to send (notices.js), callbacks / close rate / quote nudges (quality.js)
      f.reminders_ready ? fcard(f.reminders_ready, 'Reminders ready: ' + f.reminders_ready, 'review and tap Send batch', '#/reminders', 'warn', 'flag-reminders') : null
    ].concat(U.extraFlags ? U.extraFlags(d, fcard, owner) : []).filter(Boolean);
    const today_ = d.today || { crews: [] }, est = d.estimates || {}, leads = d.leads || {};
    const rev = owner && d.revenue ? d.revenue : null, ch = rev ? pct(rev.mtd.total_cents, rev.ly.total_cents) : null;
    // pass 16: the badges follow what the Dashboard just read (no extra call)
    U.setNavCounts(Object.assign({ approvals: f.approvals_waiting || 0 }, d.inbox_new !== undefined ? { inbox_unread: d.inbox_new } : {},
      Array.isArray(f.heartbeats) ? { late_jobs: f.heartbeats.filter(h => h.status === 'Failed' || h.status === 'Late').length } : {}));
    // pass 16 (owner, 2026-12-03): Dashboard is the first tab; what is urgent (late / failed jobs, holds, overdue money, review flags) comes first
    screen('Dashboard', dashTabs(''),
      el('section', { id: 'dash-flags', 'aria-label': 'Needs attention' }, flags.length ? el('div', { class: 'fcards' }, flags)
        : el('p', { class: 'allclear', id: 'dash-clear' }, 'All clear: nothing needs you right now.')),
      U.workNav ? U.workNav('', d.inbox_new) : null,
      U.doNextBlock ? U.doNextBlock(d.do_next) : null,   // hub merge: Do-next (top 5 + show more)
      el('h2', {}, 'Today'),
      today_.crews.length ? el('ul', { class: 'plain', id: 'dash-today' }, today_.crews.map(c => {
        const left = c.planned + c.started, w = c.total ? Math.round(c.done / c.total * 100) : 0;
        return el('li', {}, el('a', { href: '#/schedule/day/' + day, class: 'crewrow' },
          el('span', { class: 'row between' }, el('strong', {}, c.crew), el('span', { class: 'muted small' }, c.done + ' of ' + c.total + ' done' + (c.started ? ' · ' + c.started + ' started' : '') + (c.skipped ? ' · ' + c.skipped + ' skipped' : '') + (c.hold ? ' · ' + c.hold + ' on hold' : ''))),
          el('span', { class: 'progress', role: 'img', 'aria-label': c.crew + ': ' + c.done + ' of ' + c.total + ' done, ' + left + ' to go' }, el('span', { style: 'width:' + w + '%' }))));
      })) : el('p', { class: 'muted' }, 'No stops today.'),
      el('div', { class: 'fcards fcards-count', id: 'dash-pipeline' },
        fcard(leads.total || 0, 'New leads', 'last ' + (leads.days || 14) + ' days', '#/clients', 'calm', 'count-leads'),
        fcard(est.open || 0, 'Open estimates', 'draft or sent', '#/estimates', 'calm', 'count-estimates'),
        fcard(est.to_activate || 0, 'To activate', 'accepted / signed', '#/estimates/Accepted', 'calm', 'count-activate')),
      U.kpiBlock ? U.kpiBlock(d) : null,   // pass 14 (quality.js): close rate, speed to estimate, completeness, quotes to nudge
      d.capacity ? capacityBlock(d.capacity) : null,
      rev ? [el('h2', {}, 'Money'), el('div', { class: 'card', id: 'dash-money' },
        kv('Revenue this month', money(rev.mtd.total_cents)), kv('Same days last year', money(rev.ly.total_cents) + (ch === null ? '' : ' (' + (ch >= 0 ? '+' : '') + ch + '%)')),
        kv('Owed to us', money(d.ar.total_cents))), agingStrip(d.ar.aging)] : null,
      el('p', { class: 'muted small' }, 'As of ' + fmtWhen(d.generated_at) + (d.cached ? ' (refreshes every 2 minutes)' : '') + '.'));
  }

  // A plain table; cols = [[header, cell(row), numeric?]]. Wide tables scroll inside their box, never the page.
  const table = (id, cols, rows, foot) => el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id },
    el('thead', {}, el('tr', {}, cols.map(c => el('th', { scope: 'col', class: c[2] ? 'num' : false }, c[0])))),
    el('tbody', {}, rows.map(r => el('tr', {}, cols.map(c => el('td', { class: c[2] ? 'num' : false }, c[1](r)))))),
    foot ? el('tfoot', {}, el('tr', {}, cols.map(c => el('td', { class: c[2] ? 'num' : false }, c[1](foot))))) : null));

  /* Pass 28 (owner walk-through 2026-12-09): Analysis is four sub-tabs, one page each, one call each (getAnalysis {page, from, to}; the saved copy
   * draws first): Overview (revenue by month this year vs last, revenue by year, one "Owed" line), Jobs (job profitability + budget hours as one
   * sortable list), Sales (KPIs, cost per lead, marketing spend), Visits (done / skipped / still open, why visits were skipped). No bubble, circle
   * or scatter charts: horizontal bars with the label left and the $ amount right, readable at 390 and 1280; an empty-state sentence everywhere.
   * Owner and Office (pay_visible false: the labour / $-per-hour columns are left out entirely, not shown blank). Crew never. */
  const AN_PAGES = [['overview', 'Overview'], ['jobs', 'Jobs'], ['sales', 'Sales'], ['visits', 'Visits']];
  const dollars0 = c => (c === null || c === undefined || c === '' || !isFinite(Number(c)) ? '—' : '$' + Math.round(Number(c) / 100).toLocaleString('en-US'));
  const pctTxt = p => (p === null || p === undefined ? '—' : (Math.round(Number(p) * 10) / 10) + '%');
  // one horizontal bar row: label | bar (share of max) | amount; o.cls colours the bar, o.sub a second thin bar (last year)
  function hbar(label, val, max, o) {
    o = o || {};
    const w = v => (v && max > 0 ? Math.max(1, Math.round(Number(v) / max * 1000) / 10) : 0);
    return el('div', Object.assign({ class: 'hbar' + (o.rowCls ? ' ' + o.rowCls : ''), role: 'listitem' }, o.attrs || {}),
      el('span', { class: 'hbar-l' }, label, o.tag ? el('span', { class: 'hbar-tag' }, o.tag) : null),
      el('span', { class: 'hbar-track', 'aria-hidden': 'true' }, val ? el('span', { class: 'hbar-fill ' + (o.cls || ''), style: 'width:' + w(val) + '%' }) : null,
        o.sub !== undefined && o.sub !== null && o.sub > 0 ? el('span', { class: 'hbar-fill hbar-ly', style: 'width:' + w(o.sub) + '%' }) : null),
      el('span', { class: 'hbar-v' }, o.text !== undefined ? o.text : dollars0(val), o.subText ? el('span', { class: 'hbar-vs' }, o.subText) : null));
  }
  async function analysis(args) {
    const me = U.me();
    if (me.role !== 'Owner' && me.role !== 'Office') return screen('Analysis', el('p', { class: 'muted' }, 'Analysis is for the office.'), link('‹ Dashboard', '#/dashboard', 'btn btn-ghost'));
    const page = AN_PAGES.some(x => x[0] === args[0]) ? args[0] : 'overview', rest = AN_PAGES.some(x => x[0] === args[0]) ? args.slice(1) : args;
    const t = today(), y0 = t.slice(0, 4) + '-01-01';
    const from = isYmd(rest[0]) ? rest[0] : y0, to = isYmd(rest[1]) && rest[1] >= from ? rest[1] : t;
    const go = (pg, a, b) => '#/dashboard/analysis/' + pg + (a === y0 && b === t ? '' : '/' + a + '/' + b);
    const fi = el('input', { id: 'an-from', type: 'date', value: from }), ti = el('input', { id: 'an-to', type: 'date', value: to });
    const subTabs = el('div', { class: 'seg seg4 an-tabs', role: 'group', 'aria-label': 'Analysis page', id: 'an-tabs' },
      AN_PAGES.map(([k, l]) => el('a', { href: go(k, from, to), class: 'btn btn-toggle' + (k === page ? ' on' : ''), 'aria-current': k === page ? 'page' : false, 'data-page': k }, l)));
    const range = el('details', { class: 'an-range', id: 'an-range' }, el('summary', {}, 'Dates: ' + niceRange(from, to)),
      el('div', { class: 'grid2 tight' }, el('div', {}, ...field('From', fi)), el('div', {}, ...field('To', ti))),
      el('div', { class: 'grid3' }, link('This year', go(page, y0, t), 'btn btn-ghost btn-sm'), link('12 months', go(page, ymdAdd(t, -364), t), 'btn btn-ghost btn-sm'), link('90 days', go(page, ymdAdd(t, -89), t), 'btn btn-ghost btn-sm')),
      btn('Show', () => { if (isYmd(fi.value) && isYmd(ti.value)) location.hash = go(page, fi.value, ti.value); }, 'btn-primary btn-sm', { id: 'an-go' }));
    const top = [dashTabs('analysis'), subTabs, range];
    screen('Analysis', top, el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getAnalysis', { page, from, to }]], ([r]) => drawAnalysis(r, top, page), ADMIN);
  }
  const niceRange = (a, b) => a + ' to ' + b;
  function drawAnalysis(r, top, page) {
    if (r.loading) return screen('Analysis', top, el('p', { class: 'muted' }, 'Loading…'));
    if (!r.ok) return screen('Analysis', top, errBox(r.error));
    const a = r.data, body = (page === 'jobs' ? anJobs(a) : page === 'sales' ? anSales(a) : page === 'visits' ? anVisits(a) : anOverview(a)).flat(4);
    screen('Analysis', top, el('div', { id: 'an-page', 'data-page': page }, body), el('p', { class: 'muted small' }, 'As of ' + fmtWhen(a.generated_at) + '.'));
  }
  function anOverview(a) {
    const rv = a.revenue || {}, months = rv.months || [], years = (rv.years || []).slice().sort((x, y) => String(y.year).localeCompare(String(x.year)));
    const max = Math.max(0, ...months.map(m => Math.max(Number(m.this_year_cents) || 0, Number(m.last_year_cents) || 0)));
    const ch = rv.ly_total_cents ? pct(rv.total_cents, rv.ly_total_cents) : null;
    const ymax = Math.max(0, ...years.map(x => Number(x.revenue_cents) || 0));
    const ar = a.ar || {}, owed = (ar.aging || []).reduce((t, b) => t + (Number(b.cents) || 0), 0), owedN = (ar.aging || []).reduce((t, b) => t + (Number(b.count) || 0), 0);
    const SRC = { yardbook: 'Yardbook', hub: 'Hub', mixed: 'Yardbook + Hub' };
    return [el('h2', {}, 'Revenue by month'),
      el('p', { class: 'small', id: 'an-rev-total' }, el('strong', {}, dollars0(rv.total_cents)), ' this period' + (rv.ly_total_cents !== null && rv.ly_total_cents !== undefined ? ' · last year ' + dollars0(rv.ly_total_cents) + (ch === null ? '' : ' (' + (ch >= 0 ? '+' : '') + ch + '%)') : '')),
      max > 0 ? [el('div', { class: 'hbars', role: 'list', id: 'an-months', 'aria-label': 'Revenue by month, this year and last year' }, months.map(m => hbar(monthShort(m.month), m.this_year_cents, max,
        { sub: m.last_year_cents, cls: 'hbar-cur', text: m.this_year_cents === null ? 'to come' : dollars0(m.this_year_cents), subText: m.last_year_cents !== null && m.last_year_cents !== undefined ? 'last yr ' + dollars0(m.last_year_cents) : '', attrs: { 'data-month': m.month } }))),
        el('p', { class: 'legend muted small' }, el('span', { class: 'key key-cur' }), ' this year ', el('span', { class: 'key key-ly' }), ' last year')]
        : el('p', { class: 'muted', id: 'an-months-none' }, 'No revenue recorded in this period yet.'),
      el('h2', {}, 'Revenue by year'),
      years.length && ymax > 0 ? el('div', { class: 'hbars', role: 'list', id: 'an-years', 'aria-label': 'Revenue by year' }, years.map(x => hbar(String(x.year), x.revenue_cents, ymax,
        { cls: x.source === 'hub' ? 'hbar-hub' : 'hbar-yb', tag: SRC[x.source] || '', subText: x.invoices ? Number(x.invoices).toLocaleString('en-US') + ' invoices' : '', attrs: { 'data-year': x.year } })))
        : el('p', { class: 'muted', id: 'an-years-none' }, 'No earlier years imported yet.'),
      el('p', { class: 'an-owed' }, owedN ? link('Owed: ' + money(owed) + ' across ' + owedN + ' invoice' + (owedN === 1 ? '' : 's') + ' ›', '#/invoices/open', 'an-owed-link') : el('span', { class: 'muted' }, 'Nothing owed right now.'))];
  }
  function anJobs(a) {
    const pay = a.pay_visible !== false, all = (a.jobs || []).slice(), over = a.budget_over_pct || 130, run = a.run || 3;
    const box = el('div', { id: 'an-jobs-box' });
    let key = 'flag', dir = -1;
    const hrsTxt = m => (m === null || m === undefined ? '—' : (Math.round(Number(m) / 6) / 10) + ' h');
    const val = (j, k) => (k === 'flag' ? (j.flags || []).length * 1000 + (Number(j.pct_of_budget) || 0) : k === 'client' ? String(j.client_name || '').toLowerCase() : k === 'pct' ? Number(j.pct_of_budget) || 0 : k === 'dph' ? (j.dollars_per_hour_cents === null ? Infinity : Number(j.dollars_per_hour_cents)) : 0);
    const COLS = [['Client · property', 'client'], ['Service', ''], ['Budget', ''], ['Last ' + run + ' visits', ''], ['% of budget', 'pct']].concat(pay ? [['$/hour', 'dph']] : []).concat([['Flag', 'flag']]);
    const draw = () => {
      const rows = all.slice().sort((x, y) => { const p = val(x, key), q = val(y, key); return (p < q ? -1 : p > q ? 1 : 0) * dir; });
      fill(box, el('div', { class: 'tablewrap' }, el('table', { class: 'tbl an-jobs', id: 'an-jobs' },
        el('thead', {}, el('tr', {}, COLS.map(([h, k]) => el('th', { scope: 'col', 'aria-sort': k && k === key ? (dir > 0 ? 'ascending' : 'descending') : false },
          k ? btn(h + (k === key ? (dir > 0 ? ' ▲' : ' ▼') : ''), () => { if (key === k) dir = -dir; else { key = k; dir = k === 'client' ? 1 : -1; } draw(); }, 'sortbtn', { 'data-key': k }) : h)))),
        el('tbody', {}, rows.map(j => el('tr', { class: (j.flags || []).length ? 'flagged' : false, 'data-job': j.rule_id || j.visit_id },
          el('td', {}, link(j.client_name || j.client_id, '#/client/' + encodeURIComponent(j.client_id)), el('div', { class: 'muted small' }, j.property_id ? link(j.address || j.property_id, '#/property/' + encodeURIComponent(j.property_id)) : (j.address || ''))),
          el('td', {}, j.service || ''),
          el('td', { class: 'num' }, hrsTxt(j.budget_minutes)),
          el('td', { class: 'an-recent' }, (j.recent || []).length ? (j.recent || []).map(v => link(String(v.date).slice(5) + ' ' + hrsTxt(v.actual_minutes), '#/visit/' + encodeURIComponent(v.visit_id), 'an-visit' + (v.pct_of_budget > over ? ' over-budget' : ''))) : el('span', { class: 'muted' }, 'none yet')),
          el('td', { class: 'num' + (j.pct_of_budget > over ? ' over-budget' : '') }, pctTxt(j.pct_of_budget)),
          pay ? el('td', { class: 'num' }, j.dollars_per_hour_cents === null || j.dollars_per_hour_cents === undefined ? '—' : money(j.dollars_per_hour_cents)) : null,
          el('td', {}, (j.flags || []).map(f => el('span', { class: 'chip chip-skipped an-flag', title: j.flag_reason || '' }, f)))))))));
    };
    if (all.length) draw();
    return [el('h2', {}, 'Jobs'), el('p', { class: 'small', id: 'an-jobs-what' }, 'Jobs where the last ' + run + ' visits ran over ' + over + '% of budget are flagged.' +
      (pay && a.floor_cents_per_hour ? ' Also flagged: under ' + money(a.floor_cents_per_hour) + ' an hour.' : '') + ' Tap a column to sort; tap a visit to open it.'),
      all.length ? box : el('p', { class: 'muted', id: 'an-jobs-none' }, 'No finished visits in this period yet.')];
  }
  function anSales(a) {
    const rows = a.cost_per_lead || [], tot = a.cost_totals || {}, ms = a.marketing_spend || {}, LBL = { GoogleAds: 'Google Ads', YardSigns: 'Yard signs' }, nm = c => LBL[c] || c;
    const cplCell = x => (x.cpl_cents !== null && x.cpl_cents !== undefined ? money(x.cpl_cents) : x.leads ? 'no spend' : '—');
    return [U.kpiBlock && a.kpis ? U.kpiBlock({ kpis: a.kpis }) : [el('h2', {}, 'Sales'), el('p', { class: 'muted', id: 'an-kpi-none' }, 'No estimates sent in this period yet.')],
      U.kpiAnalysis && a.kpi_trend ? U.kpiAnalysis(a) : null,
      el('h2', {}, 'Cost per lead'),
      rows.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id: 'an-cpl' },
        el('thead', {}, el('tr', {}, ['Source', 'Spend', 'Leads', 'Per lead', 'Won', 'Per customer'].map((h, i) => el('th', { scope: 'col', class: i ? 'num' : false }, h)))),
        el('tbody', {}, rows.map(x => el('tr', { 'data-channel': x.channel }, el('td', {}, nm(x.channel), !x.leads ? el('div', { class: 'muted small' }, 'No leads from ' + nm(x.channel) + ' recorded yet') : null),
          el('td', { class: 'num' }, dollars0(x.spend_cents)), el('td', { class: 'num' }, String(x.leads)), el('td', { class: 'num' }, cplCell(x)), el('td', { class: 'num' }, String(x.customers)),
          el('td', { class: 'num' }, x.cac_cents !== null && x.cac_cents !== undefined ? money(x.cac_cents) : '—')))),
        el('tfoot', {}, el('tr', {}, el('td', {}, 'All'), el('td', { class: 'num' }, dollars0(tot.spend_cents)), el('td', { class: 'num' }, String(tot.leads || 0)), el('td', { class: 'num' }, cplCell(tot)),
          el('td', { class: 'num' }, String(tot.customers || 0)), el('td', { class: 'num' }, tot.cac_cents !== null && tot.cac_cents !== undefined ? money(tot.cac_cents) : '—')))))
        : el('p', { class: 'muted', id: 'an-cpl-none' }, 'No leads or marketing spend recorded in this period yet.'),
      el('p', { class: 'muted small', id: 'an-calls' }, 'Calls by source: coming with the phone system (Quo) counts.'),
      el('h2', {}, 'Marketing spend'),
      (ms.rows || []).length ? el('ul', { class: 'plain', id: 'an-spend' }, ms.rows.slice().sort((x, y) => String(y.date).localeCompare(String(x.date))).slice(0, 20).map(x => el('li', { class: 'row between' },
        el('span', {}, nice(x.date) + ' · ' + nm(x.channel) + (x.note ? ' · ' + x.note : '')), el('span', {}, money(x.amount_cents)))))
        : el('p', { class: 'muted', id: 'an-spend-none' }, 'No marketing spend recorded. Add it under Settings → Marketing spend.'),
      ms.total_cents ? el('p', { class: 'small' }, 'Total ' + money(ms.total_cents)) : null];
  }
  function anVisits(a) {
    const o = a.visit_outcomes || {}, planned = Number(o.planned) || 0, rs = o.by_reason || [], rmax = Math.max(0, ...rs.map(x => Number(x.count) || 0));
    const line = (label, n, p, cls, id) => hbar(label, n, planned, { cls, text: (Number(n) || 0).toLocaleString('en-US'), subText: p !== null && p !== undefined ? pctTxt(p) + ' of planned' : '', attrs: { id } });
    return [el('h2', {}, 'Visits'), el('p', { class: 'small' }, 'What happened to the visits planned in this period, and why visits were skipped.'),
      planned ? el('div', { class: 'hbars', role: 'list', id: 'an-outcomes' },
        line('Done', o.done, o.done_pct, 'hbar-done', 'an-done'), line('Skipped', o.skipped, o.skipped_pct, 'hbar-skip', 'an-skipped'),
        line('Still open', o.open, o.open_pct, 'hbar-open', 'an-open'), o.upcoming ? line('Still to come', o.upcoming, o.upcoming_pct, 'hbar-cur', 'an-upcoming') : null)
        : el('p', { class: 'muted', id: 'an-outcomes-none' }, 'No visits planned in this period.'),
      planned ? el('p', { class: 'muted small' }, (planned).toLocaleString('en-US') + ' planned' + (o.cancelled ? ' · ' + o.cancelled + ' cancelled (not counted)' : '') + '. Still open = the day has passed and it is neither done nor skipped.') : null,
      el('h2', {}, 'Why visits were skipped'),
      rs.length ? el('div', { class: 'hbars', role: 'list', id: 'an-reasons' }, rs.map(x => hbar(x.label || x.reason, x.count, rmax, { cls: 'hbar-skip', text: (Number(x.count) || 0).toLocaleString('en-US'), subText: pctTxt(x.pct_of_planned) + ' of planned', attrs: { 'data-reason': x.reason } })))
        : el('p', { class: 'muted', id: 'an-reasons-none' }, 'No visits skipped in this period.'),
      U.slowGrowthMonths && a.slow_growth !== undefined ? U.slowGrowthMonths(a.slow_growth) : null];   // pass 29 (§4)
  }

  /* ======================= Billing: flags, Approvals, Invoices, invoice detail (session 4) ======================= */

  // pass 9: 'yardbook' = the imported Yardbook history (closed invoices), listed by Yardbook invoice date; never in the other tabs
  const INV_TABS = [['draft', 'Draft/Held'], ['approved', 'Approved/Sending'], ['pending_payment', 'Pending payment'], ['processing', 'Processing'], ['paid', 'Paid'], ['other', 'Other'], ['yardbook', 'Yardbook']];
  const invLabel = i => (i.invoice_num !== '' && i.invoice_num !== undefined ? 'Invoice #' + i.invoice_num : i.yb_invoice_num ? 'Yardbook #' + i.yb_invoice_num : 'Invoice #' + i.invoice_id);
  // pass 16: the server's label ("#9500", "INV-0002", "Yardbook #8120") as a heading: "Invoice #9500", "Invoice #INV-0002"
  const invTitle = l => (/^#/.test(l || '') ? 'Invoice ' + l : /^(Yardbook|YB)/.test(l || '') ? l : 'Invoice #' + (l || ''));
  const reasonsOf = r => (Array.isArray(r) ? r : String(r || '').split('; ').filter(Boolean));

  // Badges on top of Schedule/Today: approvals waiting, call list, on hold, push failures, late jobs. Filled after the screen draws.
  /* Pass 16 (perf findings 2026-12-03): the Schedule banner costs no call of its own. It draws from the saved getBillingFlags copy (the
   * bootstrap call fills it when the app opens on Schedule or the Dashboard) and, without one, from nav_counts (bootstrap / getNavCounts). */
  function flagsBar() {
    const box = el('div', { class: 'flags', id: 'flags', 'aria-live': 'polite' });
    const onCounts = () => { if (!box.isConnected && box.dataset.drawn) { window.removeEventListener('wwh:navcounts', onCounts); return; } draw(); };
    window.addEventListener('wwh:navcounts', onCounts);
    // Sync now / Refresh (A.forced) is a person asking for fresh numbers: then, and only then, the banner asks the server
    const src = () => (A.forced() ? A.fetchFor('getBillingFlags', {}, { quiet: true }).then(r => (r && r.ok ? r.data : A.peek('getBillingFlags', {}))) : A.peek('getBillingFlags', {}));
    const draw = () => src().catch(() => null).then(data => {
      box.dataset.drawn = '1';
      const hit = data ? { data } : null, nc = U.navCounts() || {};
      const f = hit ? hit.data : { approvals_waiting: Number(nc.approvals) || 0, on_hold: Number(nc.holds) || 0, late_jobs: Array.isArray(nc.late_jobs) ? nc.late_jobs : [] };
      const late = !hit && !Array.isArray(nc.late_jobs) && Number(nc.late_jobs) > 0 ? Number(nc.late_jobs) : 0;
      const items = [[f.approvals_waiting, 'Approvals waiting', '#/approvals'], [f.call_list, 'Call list', '#/invoices/open'],
        [f.on_hold, 'On hold', '#/invoices/open'], [f.push_failures, 'Push failures', '#/approvals']].filter(x => x[0] > 0)
        .map(x => link(x[1] + ' ' + x[0], x[2], 'badge' + (x[1] === 'Approvals waiting' ? '' : ' badge-warn')));
      if (late) items.push(link('Late or failed jobs: ' + late, isOwner() ? '#/settings' : '#/dashboard', 'badge badge-bad job-late'));
      // pass 12: job banner — red "Failed: …" and "Late: …", amber "Not yet run: …" (informational: no turn yet since installTriggers)
      const to = isOwner() ? '#/settings' : '#/schedule';
      if ((f.failed_jobs || []).length) items.push(link('Failed: ' + f.failed_jobs.join(', '), to, 'badge badge-bad job-failed'));
      if ((f.late_jobs || []).length) items.push(link('Late: ' + f.late_jobs.join(', '), to, 'badge badge-bad job-late'));
      if ((f.not_run_jobs || []).length) items.push(link('Not yet run: ' + f.not_run_jobs.join(', '), to, 'badge badge-info job-notrun'));
      fill(box, items);
    });
    draw();
    return box;
  }

  function approvalRowEl(r) {
    return el('li', {}, el('a', { class: 'stop', href: '#/invoice/' + encodeURIComponent(r.invoice_id) },
      el('span', { class: 'stop-main' }, el('strong', {}, r.client_name),
        el('span', { class: 'muted' }, money(r.total_cents) + (r.usual_cents ? ' · usual ' + money(r.usual_cents) : '') + ' · ' + r.line_count + ' line(s) · ' + r.kind),
        r.reasons.length ? el('span', { class: 'reasons' }, r.reasons.join(' · ')) : null, r.note ? el('span', { class: 'muted small' }, 'Note: ' + r.note) : null), chip(r.status)));
  }

  async function approvals() {
    screen('Approvals', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listApprovals', {}]], ([r]) => drawApprovals(r), ADMIN);
  }
  function drawApprovals(r) {
    if (!r.ok) return screen('Approvals', errBox(r.error));
    const d = r.data, g = d.groups, clean = g.Clean;
    // pass 19: the collections drafts (listApprovals.collections {batch_id, count}; null = none waiting) count on the Approvals badge too
    const coll = d.collections && Number(d.collections.count) > 0 ? d.collections : null;
    if (U.setNavCounts) U.setNavCounts(Object.assign({ approvals: (g.Clean || []).length + (g.Held || []).length + (g.NeedsInfo || []).length },   // pass 16: badge follows the list
      d.collections !== undefined ? { collections_waiting: coll ? Number(coll.count) : 0 } : {}));
    const all = btn('Approve all clean (' + clean.length + ')', async () => {
      if (!confirm('Approve ' + clean.length + ' clean invoice(s), ' + money(d.clean_total_cents) + ' in all?\n\nThey go to Stripe on the next send run (every 10 minutes) if billing is on.')) return;
      all.disabled = true;
      const res = await A.call('approveAllClean', {});
      if (!res.ok) { all.disabled = false; return toast(errMsg(res.error)); }
      toast(res.data.approved + ' approved' + (res.data.skipped.length ? ' · ' + res.data.skipped.length + ' skipped' : '')); approvals();
    }, 'btn-primary', { id: 'approve-all', disabled: !clean.length, hidden: !U.can('send_invoices') });   // pass 28: Send invoices switch
    const section = (title, rows, note) => [el('h2', {}, title + ' (' + rows.length + ')'), note ? el('p', { class: 'muted small' }, note) : null,
      rows.length ? el('ul', { class: 'stops', id: 'grp-' + title.replace(/\s/g, '') }, rows.map(approvalRowEl)) : el('p', { class: 'muted' }, 'None.')];
    // pass 18 (C1): invoices the autopilot approved are NOT emailed by themselves; they wait here until someone taps Send
    const ready = d.ready_to_send || [];
    const readyBlock = ready.length ? [el('h2', { id: 'rts-h' }, 'Ready to send (' + ready.length + ')'),
      el('p', { class: 'muted small' }, 'Approved by the autopilot (AUTO_SEND). Nothing is emailed until you tap Send.'),
      el('ul', { class: 'stops', id: 'grp-ReadyToSend', 'aria-labelledby': 'rts-h' }, ready.map(readyRowEl)),
      U.can('send_invoices') ? btn('Send ' + ready.length + ' approved…', () => readySheet(ready, d.ready_total_cents, approvals), 'btn-primary', { id: 'rts-open' }) : null] : null;
    /* Pass 19 (Codex Critical): overdue-payment reminders and service-paused notices are drafts now; they wait in a Collections batch
     * (Reminders) until someone ticks and taps Send there. */
    const collBlock = coll ? [el('h2', { id: 'coll-h' }, 'Collections to send (' + coll.count + ')'),
      el('p', { class: 'muted small' }, 'Overdue-payment reminders and service-paused notices the collections run drafted. Nothing goes out until you review them and tap Send.'),
      el('a', { href: '#/reminders/' + encodeURIComponent(coll.batch_id), class: 'btn btn-primary', id: 'coll-open', 'aria-describedby': 'coll-h' }, 'Review and send ' + coll.count + '…')] : null;
    screen('Approvals', all, d.role === 'Office' ? el('p', { class: 'muted small' }, 'Office approves clean drafts up to ' + money(d.office_max_cents) + '. Held ones wait for Justin.') : null,
      collBlock, readyBlock,
      section('Clean', clean), section('Held', g.Held, 'Over a limit, custom pricing, first invoice, or held by hand. Owner approves.'),
      section('Needs info', g.NeedsInfo, 'Missing billing email or address: fix the client, then open the invoice.'),
      el('h2', {}, 'Estimates to activate'), el('p', { class: 'muted small' }, 'Accepted and signed estimates wait under Estimates → Accepted / Signed.'),
      link('Estimates to activate', '#/estimates/Accepted', 'btn btn-ghost'));
  }

  /* Pass 18 (C1): the auto-approved invoices, and the tap-to-send sheet for them (the pass-14 Send batch pattern: every message listed,
   * each can be left out, one tap with a confirm; the server refuses a second send of the same invoice). sendApprovedInvoices {invoice_ids}
   * -> {sent, failed, skipped, results:[{invoice_id, delivery_state, error}]}. */
  const WAITING_TEXT = 'Approved · waiting to send';
  function readyRowEl(r) {
    const ch = chStates(r), blocked = ch.email === 'Blocked' || ch.text === 'Blocked';
    return el('li', { 'data-invoice': r.invoice_id, 'data-email-state': ch.email, 'data-text-state': ch.text }, el('a', { class: 'stop', href: '#/invoice/' + encodeURIComponent(r.invoice_id) },
      el('span', { class: 'stop-main' }, el('strong', {}, r.client_name || r.client_id),
        el('span', { class: 'muted' }, (r.invoice_num ? '#' + r.invoice_num + ' · ' : '') + money(r.total_cents) + (r.send_to_email ? ' · to ' + r.send_to_email : ' · no email address')),
        chLines(ch, 'rts')),
      blocked ? el('span', { class: 'chip chip-skipped blocked-tap' }, BLOCKED_TAP) : el('span', { class: 'chip chip-planned waiting-send' }, WAITING_TEXT)));
  }
  /* Pass 20 (Codex Medium, invoice delivery): the email and the pay-link text are recorded apart on the invoice: email_state / text_state
   * ('' | Pending | Sending | Sent | Failed | Blocked | Uncertain) with email_reason / text_reason; sent_by_hub_at / texted_at only on success.
   * A Blocked one is never picked up by the scheduled sweeps: a person's tap (Send in Ready to send, Send again on the invoice, Resend) sends it
   * once the recipient is allowed. An older reply without them: the email follows delivery_state, the text follows texted_at. */
  const BLOCKED_TAP = 'Blocked — tap again when allowed';
  function chStates(i, dv) {
    dv = dv || {};
    const email = i.email_state ? i.email_state : (dv.state || i.delivery_state || (i.sent_by_hub_at ? 'Sent' : ''));
    const text = i.text_state ? i.text_state : (i.texted_at ? 'Sent' : '');
    return { email, text, email_reason: i.email_reason || dv.reason || i.delivery_reason || '', text_reason: i.text_reason || dv.text_reason || '' };
  }
  // the problem lines of a row (list, Ready to send): one per channel, only when it needs a person
  function chLines(ch, pre) {
    const line = (c, st, why) => st === 'Blocked' ? el('span', { class: 'error small ' + pre + '-blocked' + (c === 'text' ? '-text' : ''), 'data-ch': c }, (c === 'email' ? 'Email' : 'Text') + ' blocked: ' + (why || BLOCKED_WHY))
      : st === 'Failed' ? el('span', { class: 'error small ' + pre + '-failed', 'data-ch': c }, (c === 'email' ? 'Email' : 'Text') + ' failed' + (why ? ': ' + why : ''))
        : st === 'Uncertain' && c === 'email' ? el('span', { class: 'error small' }, 'Email uncertain: check before resending') : null;
    return [line('email', ch.email, ch.email_reason), line('text', ch.text, ch.text_reason)];
  }
  function readySheet(rows, totalCents, done) {
    const opener = document.activeElement, pick = {};
    const close = () => { back.remove(); document.removeEventListener('keydown', esc); if (opener && opener.focus) opener.focus(); };
    const esc = e => { if (e.key === 'Escape') close(); };
    const msg = el('div', { 'aria-live': 'polite', id: 'rts-msg' });
    const chosen = () => rows.filter(r => pick[r.invoice_id].checked);
    const go = btn('', async () => {
      const ids = chosen().map(r => r.invoice_id);
      if (!ids.length) return fill(msg, el('p', { class: 'error', role: 'alert' }, 'Tick at least one invoice to send.'));
      if (!confirm('Email ' + ids.length + ' invoice(s) now? Each client gets one email with the PDF.')) return;
      go.disabled = true;
      const res = await A.call('sendApprovedInvoices', { invoice_ids: ids });
      go.disabled = false;
      if (!res.ok) return fill(msg, errBox(res.error));
      const x = res.data;
      toast('Sent ' + (x.sent || 0) + (x.blocked ? ', ' + x.blocked + ' blocked (test mode)' : '') + (x.failed ? ', ' + x.failed + ' failed' : '') + (x.skipped ? ', ' + x.skipped + ' skipped' : ''));
      close(); A.forceFresh(); done();
    }, 'btn-primary', { id: 'rts-go' });
    const label = () => { const n = chosen().length; go.textContent = 'Send ' + n + ' approved'; go.disabled = !n; };
    const list = el('ul', { class: 'plain', id: 'rts-list' }, rows.map(r => {
      const cb = pick[r.invoice_id] = el('input', { type: 'checkbox', id: 'rts-' + r.invoice_id, checked: !!r.send_to_email, disabled: !r.send_to_email, onchange: label });
      return el('li', {}, el('label', { class: 'check-mini', for: 'rts-' + r.invoice_id }, cb,
        el('span', {}, (r.client_name || r.client_id) + ' · ' + money(r.total_cents) + ' · ' + (r.send_to_email || 'no email address: fix the client first'))));
    }));
    const box = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rts-title', id: 'rts-sheet' },
      el('h2', { id: 'rts-title' }, 'Send approved invoices'),
      el('p', { class: 'muted small' }, rows.length + ' waiting · ' + money(totalCents) + ' in all. Untick any to leave it waiting.'),
      list, msg, el('div', { class: 'grid2' }, go, btn('Cancel', close, 'btn-ghost', { id: 'rts-cancel' })));
    const back = el('div', { class: 'modal-back', onclick: e => { if (e.target === back) close(); } }, box);
    label();
    document.body.appendChild(back);
    document.addEventListener('keydown', esc);
    go.focus();
  }

  /* Pass 18 (H5): the invoice email's delivery state. Uncertain = a send started but never confirmed (the server never resends it by itself):
   * check the Sent folder, then Resend or leave it; the reconcile job made a task for it. */
  const DELIVERY_TEXT = { Pending: 'Not sent yet', Sending: 'Sending now…', Sent: 'Sent', Failed: 'Send failed', Uncertain: 'Uncertain: check the Sent folder before resending',
    Blocked: 'Blocked' };   // pass 19: the outbound guard (test mode) held it back
  const BLOCKED_WHY = 'test mode — recipient not on the test list';
  function deliveryBlock(d, reload) {
    const i = d.invoice, dv = d.delivery || {}, ch = chStates(i, dv), state = ch.email, tstate = ch.text;
    if (!state && !tstate) return null;
    const task = dv.task_id || i.delivery_task_id || '';
    const waiting = state !== 'Blocked' && (dv.waiting_tap || (i.status === 'Approved' && i.approved_by === 'auto' && state !== 'Sent'));
    // pass 20: an auto-approved invoice that was blocked is sent again by a person's tap here (the server re-checks the test list)
    const again = state === 'Blocked' && i.status === 'Approved' && !i.sent_by_hub_at ? btn('Send again', async () => {
      if (!confirm('Email this invoice now? If the recipient is still not allowed it stays Blocked.')) return;
      again.disabled = true;
      const res = await A.call('sendApprovedInvoices', { invoice_ids: [i.invoice_id] });
      again.disabled = false;
      if (!res.ok) return toast(errMsg(res.error));
      toast(res.data.blocked ? 'Still blocked (test mode)' : res.data.sent ? 'Sent' : 'Not sent' + (res.data.results && res.data.results[0] && res.data.results[0].error ? ': ' + res.data.results[0].error : ''));
      A.forceFresh(); if (reload) reload();
    }, 'btn-primary', { id: 'inv-send-again', 'aria-describedby': 'inv-blocked' }) : null;
    return el('div', { class: 'card', id: 'inv-delivery', 'data-state': state, 'data-text-state': tstate },
      state ? el('div', { id: 'inv-email-state', 'data-state': state }, kv('Email', (waiting && state !== 'Uncertain' ? WAITING_TEXT : DELIVERY_TEXT[state] || state) +
        (state === 'Sent' && i.sent_by_hub_at ? ' · ' + fmtWhen(i.sent_by_hub_at) : dv.claimed_at && state !== 'Pending' ? ' · ' + fmtWhen(dv.claimed_at) : ''))) : null,
      tstate ? el('div', { id: 'inv-text-state', 'data-state': tstate }, kv('Text', (DELIVERY_TEXT[tstate] || tstate) + (tstate === 'Sent' && i.texted_at ? ' · ' + fmtWhen(i.texted_at) : ''))) : null,
      waiting && state !== 'Uncertain' ? el('p', { class: 'muted small' }, 'The autopilot approved it; it goes out when someone taps Send in Approvals.') : null,
      state === 'Blocked' ? el('p', { class: 'note small', id: 'inv-blocked' }, 'Not emailed: ' + (ch.email_reason || BLOCKED_WHY) + '. ' + BLOCKED_TAP + '.') : null,
      tstate === 'Blocked' ? el('p', { class: 'note small', id: 'inv-blocked-text' }, 'Not texted: ' + (ch.text_reason || BLOCKED_WHY) + '. ' + BLOCKED_TAP + (i.status === 'Approved' ? '.' : ' (Resend).')) : null,
      tstate === 'Failed' ? el('p', { class: 'note small', id: 'inv-text-failed' }, 'The text did not go: ' + (ch.text_reason || 'see the timeline') + '.') : null,
      again,
      state === 'Uncertain' ? el('p', { class: 'note small', id: 'inv-uncertain' }, 'The Hub started this email but never heard back. It is not sent again by itself. Look in the business Gmail Sent folder: if it is not there, tap Resend.') : null,
      state === 'Uncertain' && task ? el('a', { href: '#/tasks/all', class: 'btn btn-ghost', id: 'inv-delivery-task', 'data-task': task }, 'Task: verify the email went out (' + task + ') ›') : null);
  }

  function agingStrip(aging) {
    // pass 28: each age bucket opens the unpaid invoices of that age (listInvoices {status:'open', age_bucket})
    return el('div', { class: 'aging', id: 'aging', role: 'list', 'aria-label': 'Money owed by age' }, (aging || []).map(b => el('a', { class: 'aging-cell', role: 'listitem', href: '#/invoices/open/' + encodeURIComponent(b.bucket), 'data-bucket': b.bucket, 'aria-label': money(b.cents) + ' owed ' + b.bucket + ' days, ' + b.count + ' invoices: open the list' },
      el('span', { class: 'muted small' }, b.bucket + ' days'), el('strong', {}, money(b.cents)), el('span', { class: 'muted small' }, b.count + ' inv.'))));
  }

  function invoiceRow(i) {
    return el('li', {}, el('a', { class: 'stop', href: '#/invoice/' + encodeURIComponent(i.invoice_id) },
      el('span', { class: 'stop-main' }, el('strong', {}, i.client_name || i.client_id),
        el('span', { class: 'muted' }, invLabel(i) + ' · ' + money(i.amount_due_cents !== '' && UNPAID.indexOf(i.status) >= 0 ? i.amount_due_cents : i.total_cents) +
          (i.source === 'yardbook_history' ? (i.yb_invoice_date ? ' · ' + i.yb_invoice_date : '') : (i.due_date ? ' · due ' + i.due_date : '')) + (i.days_past_due ? ' · ' + i.days_past_due + ' d late' : '')),
        i.hold_reason ? el('span', { class: 'reasons' }, i.hold_reason) : null, i.last_error ? el('span', { class: 'error small' }, i.last_error) : null,
        i.status === 'Approved' && i.approved_by === 'auto' && !i.sent_by_hub_at && ['Sent', 'Blocked'].indexOf(chStates(i).email) < 0 ? el('span', { class: 'muted small waiting-send' }, WAITING_TEXT) : null,   // pass 18 (C1)
        chLines(chStates(i), 'inv')), el('span', { class: 'row' }, U.testChip(i), chip(i.status))));   // pass 20: email and text apart; pass 28: TEST
  }
  const UNPAID = ['Open', 'Processing', 'Returned'];
  // pass 29 (2): "Pending payment" = Open + Processing (Processing keeps its own chip and tab); hover tips on the unclear tabs
  const INV_TIPS = { pending_payment: 'Sent and not paid yet, including bank payments still processing', processing: 'A bank payment is on its way (it can take a few days)',
    other: 'Cancelled, written off, or returned by the bank' };

  /* Pass 28 (Part 3): Invoices → Deleted invoices (Owner): the last 90 days (listDeletedInvoices). Each row opens the invoice (read-only, chip
   * Deleted). No restore in this pass. */
  async function deletedInvoices() {
    const back = link('‹ Invoices', '#/invoices', 'btn btn-ghost');
    if (!isOwner()) return screen('Deleted invoices', el('p', { class: 'muted' }, 'Owner only.'), back);
    screen('Deleted invoices', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listDeletedInvoices', { days: 90 }]], ([r]) => {
      if (!r.ok) return screen('Deleted invoices', errBox(r.error), back);
      const rows = r.data.invoices || [];
      screen('Deleted invoices', el('p', { class: 'muted small' }, 'Deleted in the last ' + (r.data.days || 90) + ' days. They are left out of every list, total and client page. Numbers are never used again.'),
        rows.length ? el('ul', { class: 'stops', id: 'del-list' }, rows.map(x => el('li', { 'data-invoice': x.invoice_id }, el('a', { class: 'stop', href: '#/invoice/' + encodeURIComponent(x.invoice_id) + '/deleted' },
          el('span', { class: 'stop-main' }, el('strong', {}, x.client_name || x.client_id), el('span', { class: 'muted' }, invTitle(x.label) + ' · ' + money(x.total_cents) + (x.status_before ? ' · was ' + x.status_before : '')),
            el('span', { class: 'muted small' }, 'Deleted ' + fmtWhen(x.deleted_at) + (x.deleted_by ? ' by ' + x.deleted_by : '') + (x.reason ? ' · ' + x.reason : ''))), chip('Deleted')))))
          : el('p', { class: 'muted', id: 'del-none' }, 'No invoice deleted in the last 90 days.'), back);
    }, ADMIN);
  }

  async function invoices(args) {
    if (args[0] === 'deleted') return deletedInvoices();
    // pass 29 (§2): 'open' stays a route (the aging links: Open only, by age) and highlights the Pending payment tab
    const tab = INV_TABS.some(x => x[0] === args[0]) || args[0] === 'open' ? args[0] : 'draft', bucket = tab === 'open' && ['0-30', '31-60', '61-90', '90+'].indexOf(args[1]) >= 0 ? args[1] : '', q = el('input', { id: 'inv-q', type: 'search', placeholder: 'Client or invoice #', autocomplete: 'off', value: store.get('invQ') });
    const out = el('div', {});
    const head = r => [U.can('edit_prices') ? el('a', { href: '#/invoice/new', class: 'btn btn-primary', id: 'inv-new' }, 'New invoice') : null,
      isOwner() ? el('a', { href: '#/recon', class: 'btn btn-ghost', id: 'inv-recon' }, 'Compare with Yardbook') : null,
      isOwner() ? el('a', { href: '#/invoices/deleted', class: 'btn btn-ghost btn-sm', id: 'inv-deleted' }, 'Deleted invoices') : null,
      el('div', { class: 'filters', role: 'group', 'aria-label': 'Status' }, INV_TABS.map(([k, t]) => U.tip(el('a', { href: '#/invoices/' + k, id: 'inv-tab-' + k,
      class: 'btn btn-sm btn-toggle' + (k === tab || (tab === 'open' && k === 'pending_payment') ? ' on' : ''), 'aria-current': k === tab || (tab === 'open' && k === 'pending_payment') ? 'true' : false },
      t + (r && r.counts[k] ? ' ' + r.counts[k] : '')), INV_TIPS[k]))),
      r ? agingStrip(r.aging) : null, bucket ? el('p', { class: 'small', id: 'inv-bucket' }, 'Owed ' + bucket + ' days only · ', link('Show all open', '#/invoices/open')) : null,
      el('label', { for: 'inv-q', class: 'visually-hidden' }, 'Search'), q];
    let t = null;
    const run = () => U.swr([['listInvoices', Object.assign({ status: tab, q: q.value.trim() }, bucket ? { age_bucket: bucket } : {})]], ([r]) => {
      if (!r.ok) return screen('Invoices', head(null), errBox(r.error));
      // pass 16: the search box keeps focus only while someone is typing in it (it never takes focus when the screen opens: the phone keyboard jumped up)
      const typing = document.activeElement === q;
      fill(out, r.data.invoices.length ? el('ul', { class: 'stops', id: 'inv-list' }, r.data.invoices.map(invoiceRow)) : el('p', { class: 'muted' }, 'No invoices here.'));
      screen('Invoices', head(r.data), out);
      if (typing) q.focus({ preventScroll: true });
    }, ADMIN);
    q.addEventListener('input', () => { store.set('invQ', q.value); clearTimeout(t); t = setTimeout(run, 300); });
    screen('Invoices', head(null), el('p', { class: 'muted' }, 'Loading…'));
    run();
  }

  function editLinesPanel(panel, d, reload) {
    const rows = d.lines.map(l => ({ line_id: l.line_id, name: l.name, description: l.description || '', qty: l.qty, unit_price_cents: l.unit_price_cents, taxable: l.taxable === true, source: l.source }));
    const box = el('div', {}), msg = el('div', {});
    const draw = () => fill(box, rows.map((l, i) => el('div', { class: 'qline' },
      el('input', { type: 'text', value: l.name, maxlength: '200', 'aria-label': 'Line ' + (i + 1) + ' name', oninput: e => { l.name = e.target.value; } }),
      el('div', { class: 'qline-grid' },
        el('label', { class: 'mini' }, 'Qty', el('input', { type: 'number', value: String(l.qty), min: '0', step: '0.01', inputmode: 'decimal', oninput: e => { l.qty = Number(e.target.value); } })),
        el('label', { class: 'mini' }, 'Each $', el('input', { type: 'text', value: dollars(l.unit_price_cents), inputmode: 'decimal', oninput: e => { const c = cents(e.target.value); l.unit_price_cents = isNaN(c) || c === '' ? 0 : c; } })),
        el('label', { class: 'mini check-mini' }, el('input', { type: 'checkbox', checked: l.taxable || false, onchange: e => { l.taxable = e.target.checked; } }), 'Tax'),
        btn('Delete', () => { rows.splice(i, 1); draw(); }, 'btn-ghost btn-sm btn-del', { 'aria-label': 'Delete line ' + (i + 1) })))));
    draw();
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Edit lines'), el('p', { class: 'muted small' }, 'A deleted visit line is not charged. Changed prices make the invoice custom (Owner approves).'), box,
      btn('Add line', () => { rows.push({ name: '', qty: 1, unit_price_cents: 0, taxable: false }); draw(); }, 'btn-ghost'), msg,
      el('div', { class: 'grid2' }, btn('Save lines', async () => {
        if (rows.some(l => !String(l.name).trim())) return fill(msg, el('p', { class: 'error' }, 'Every line needs a name.'));
        const r = await A.call('editInvoiceLines', { invoice_id: d.invoice.invoice_id, lines: rows });
        if (!r.ok) return fill(msg, errBox(r.error));
        toast('Lines saved'); reload();
      }, 'btn-primary', { id: 'save-lines' }), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
  }

  function paymentPanel(panel, d, reload) {
    const amt = el('input', { id: 'pay-amt', type: 'text', inputmode: 'decimal', value: dollars(d.invoice.amount_due_cents !== '' ? d.invoice.amount_due_cents : d.invoice.total_cents) });
    const m = sel('pay-method', ['Check', 'Cash', 'Zelle', 'Other'], 'Check'), dt = el('input', { id: 'pay-date', type: 'date', value: today() });
    const no = el('input', { id: 'pay-no', type: 'text', maxlength: '40', inputmode: 'numeric' }), note = el('input', { id: 'pay-note', type: 'text', maxlength: '300' }), msg = el('div', { 'aria-live': 'polite' });
    let save = null;
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Record a payment'), field('Amount ($)', amt), field('Method', m), U.prepayPayNote ? U.prepayPayNote(d, m, amt) : null, field('Date', dt), field('Check number', no), field('Note', note), msg,
      el('div', { class: 'grid2' }, save = btn('Record', () => record(false), 'btn-primary', { id: 'pay-save' }), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    // Pass 23b (P6): the server refuses the same payment twice (same invoice, amount, method, check no. / reference, same day) with code
    // 'duplicate'; the message names the one already recorded. "Record anyway" asks once more, then resends with allow_duplicate:true (a new
    // call, so a new opId: the op memo never answers it with the refusal). Changing any field drops the question.
    async function record(anyway) {
      const c = cents(amt.value);
      if (!(c > 0)) return fill(msg, el('p', { class: 'error' }, 'Enter the amount received.'));
      save.disabled = true;
      const r = await A.call('recordPayment', Object.assign({ invoice_id: d.invoice.invoice_id, amount_cents: c, method: m.value, date: dt.value, check_no: no.value.trim(), note: note.value.trim() },
        anyway ? { allow_duplicate: true } : {}));
      save.disabled = false;
      if (!r.ok && r.error && r.error.code === 'duplicate' && !anyway) {
        const again = btn('Record anyway', () => {
          if (!confirm('Record ' + money(c) + ' (' + m.value + (no.value.trim() ? ' #' + no.value.trim() : '') + ') a second time?\n\nOnly do this if the client really paid twice, e.g. two separate checks for the same amount.')) return;
          again.disabled = true; record(true);
        }, 'btn-amber', { id: 'pay-anyway' });
        return fill(msg, el('p', { class: 'error', role: 'alert', id: 'pay-dup' }, errMsg(r.error)), again);
      }
      if (!r.ok) return fill(msg, errBox(r.error));
      toast(r.data.invoice.status === 'Paid' ? 'Paid in full' : 'Payment recorded'); reload();
    }
    [amt, m, dt, no].forEach(x => x.addEventListener(x.tagName === 'SELECT' ? 'change' : 'input', () => { if (document.getElementById('pay-dup')) fill(msg); }));
    amt.focus();
  }

  // New invoice by hand (owner 2026-11-30: an invoice must not need a visit): client (search or preset) -> property (optional),
  // kind, lines (the estimate editor's line editor), note -> createInvoice. It is always Held "custom pricing" until the Owner approves.
  const INV_KINDS = [['OneOff', 'One-off job'], ['Project', 'Project'], ['Maintenance', 'Maintenance']];
  async function newInvoice(args) {
    const oP = options(), box = el('div', {});
    const back = link('‹ Invoices', '#/invoices', 'btn btn-ghost');
    screen('New invoice', box);
    async function withClient(cid) {
      fill(box, el('p', { class: 'muted' }, 'Loading…'));
      const [r, o] = await Promise.all([A.call('getClient', { client_id: cid }), oP]);
      if (!r.ok) return fill(box, errBox(r.error), back);
      const c = r.data.client || {}, props = r.data.properties || [], rate = (o && o.tax_rate_bp) || 825, exempt = c.tax_exempt === true;
      const p = sel('ni-prop', [['', 'No property']].concat(props.map(x => [x.property_id, (x.label ? x.label + ' · ' : '') + addr(x)])), props.length === 1 ? props[0].property_id : '');
      const k = sel('ni-kind', INV_KINDS, 'OneOff');
      const note = el('textarea', { id: 'ni-note', rows: '2', maxlength: '200', placeholder: 'Printed on the invoice (the client sees it)' });
      const lines = [], totBox = el('div', { class: 'card totals', id: 'ni-totals' }), msg = el('div', { 'aria-live': 'polite' });
      const drawTotals = () => { const t = totalsOf(lines, rate, exempt);
        fill(totBox, kv('Subtotal', money(t.sub)), kv(exempt ? 'Tax (exempt)' : 'Estimated tax (' + (rate / 100) + '%)', money(t.tax)), kv('Total', money(t.total))); };
      const ed = lineEditor(lines, o, { onEdit: drawTotals, onDraw: drawTotals, empty: 'No lines yet. Search the catalog or add a custom line.' });
      const save = btn('Save', async () => {
        if (!lines.length) return fill(msg, el('p', { class: 'error', role: 'alert' }, 'Add at least one line.'));
        const bad = lines.findIndex(l => !String(l.name || '').trim());
        if (bad >= 0) return fill(msg, el('p', { class: 'error', role: 'alert' }, 'Line ' + (bad + 1) + ' needs a name.'));
        save.disabled = true;
        const res = await A.call('createInvoice', { client_id: cid, property_id: p.value, kind: k.value, note: note.value.trim(),
          lines: lines.map(l => ({ item_id: l.item_id || '', name: String(l.name).trim(), qty: l.qty, unit_price_cents: l.price_cents, taxable: l.taxable === true })) });
        save.disabled = false;
        if (!res.ok) return fill(msg, errBox(res.error));
        toast('Saved · Held for approval');
        location.hash = '#/invoice/' + encodeURIComponent(res.data.invoice.invoice_id);
      }, 'btn-primary', { id: 'ni-save' });
      ed.draw();
      fill(box, el('div', { class: 'card' }, kv('Client', link(c.display_name || cid, '#/client/' + encodeURIComponent(cid))), c.billing_email ? kv('Email', c.billing_email) : null),
        field('Property (optional)', p), field('Kind', k), el('h2', {}, 'Lines'), ed.nodes, totBox, field('Note', note),
        el('p', { class: 'muted small' }, 'A hand-made invoice is always held (custom pricing) until Justin approves it in Approvals.'), msg,
        el('div', { class: 'grid2 actions' }, save, back));
    }
    if (args[0]) withClient(args[0]);
    else fill(box, ...clientPicker(c => withClient(c.client_id), 'Client'), back);
  }

  /* Send sheet (invoice send pass, Justin 2026-11-30): Approve and Resend open it. Email (prefilled: this invoice's, else the
   * client's invoice email, else billing email; "save to client"), phone + "Text the pay link too" (pass 9: Quo, enabled when Settings >
   * Texting is ready), the invoice note, then Approve & send / Resend. Approve: the Hub emails (and texts) it when it reaches Stripe
   * (next send run); Resend: now. With the text on, the email may be left blank (text only). */
  const okPhone = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 || (d.length === 11 && d[0] === '1'); };
  const okEmail = e => /^[^@\s,;<>"']+@[^@\s,;<>"']+\.[^@\s,;<>"']{2,}$/.test(e);
  function sendSheet(d, mode, done) {
    const i = d.invoice, s = d.send || { defaults: {} }, resend = mode === 'resend', c = d.client || {};
    const close = () => { back.remove(); document.removeEventListener('keydown', esc); opener && opener.focus && opener.focus(); };
    const esc = e => { if (e.key === 'Escape') close(); };
    const opener = document.activeElement;
    const email = el('input', { id: 'send-email', type: 'email', autocomplete: 'off', inputmode: 'email', value: s.defaults.email || '' });
    const save = el('input', { id: 'send-save', type: 'checkbox' });
    const phone = el('input', { id: 'send-phone', type: 'tel', autocomplete: 'off', inputmode: 'tel', value: s.defaults.phone || '' });
    const text = el('input', { id: 'send-text', type: 'checkbox', checked: !!s.text && !!s.text_enabled, disabled: !s.text_enabled });
    const note = el('textarea', { id: 'send-note', rows: '3', maxlength: '500', placeholder: 'Printed on the invoice and in the email (optional)' });
    note.value = i.note || '';
    const msg = el('div', { 'aria-live': 'polite' });
    const go = btn(resend ? 'Resend' : 'Approve & send', async () => {
      const em = email.value.trim();
      if ((!text.checked || em) && !okEmail(em)) { fill(msg, el('p', { class: 'error', role: 'alert' }, em ? 'That is not an email address.' : 'Enter the email address to send it to (or text it).')); return email.focus(); }
      if (text.checked && !okPhone(phone.value)) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Enter a 10-digit phone number to text it to.')); return phone.focus(); }
      go.disabled = true;
      const res = await A.call(resend ? 'resendInvoice' : 'approveInvoice', { invoice_id: i.invoice_id, send_to_email: em, send_to_phone: phone.value.trim(), send_text: text.checked,
        note: note.value.trim(), save_to_client: save.checked });
      go.disabled = false;
      if (!res.ok) return fill(msg, errBox(res.error));
      close();
      const how = [em ? 'emails ' + em : '', text.checked ? 'texts ' + phone.value.trim() : ''].filter(Boolean).join(' and ');
      toast(resend ? 'Sent' + (res.data.to ? ' to ' + res.data.to : '') + (res.data.texted_to ? (res.data.to ? ' and texted ' : ' by text to ') + res.data.texted_to : '') +
        (res.data.text_error ? ' · text not sent: ' + res.data.text_error : '') + (res.data.email_error ? ' · email not sent: ' + res.data.email_error : '')
        : 'Approved · ' + how + ' when it goes to Stripe');
      done();
    }, 'btn-primary', { id: 'send-go' });
    const box = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'send-title', id: 'send-sheet' },
      el('h2', { id: 'send-title' }, (resend ? 'Resend ' : 'Send ') + invTitle(d.label)),
      el('p', { class: 'muted small' }, (c.display_name || '') + ' · ' + money(i.amount_due_cents !== '' && i.amount_due_cents !== undefined && i.stripe_invoice_id ? i.amount_due_cents : i.total_cents)),
      field('Send to (email)', email),
      el('label', { class: 'check-mini', for: 'send-save' }, save, el('span', {}, 'Save as this client\'s invoice email')),
      field('Text to (phone)', phone),
      el('label', { class: 'check-mini', for: 'send-text' }, text, el('span', {}, 'Text the pay link too')),
      s.text_enabled ? null : el('p', { class: 'muted small', id: 'send-text-note' }, (s.text_problem || 'Texting is off') + '. Owner: Settings → Texting (Quo).'),
      field('Note on the invoice', note), msg,
      el('p', { class: 'muted small' }, resend ? 'The client gets the invoice again now: the email with the PDF, and the pay-link text when it is on.'
        : 'It goes to Stripe on the next send run (every 10 minutes, when billing is on); the Hub emails it then, with the PDF, and texts the pay link when it is on.'),
      el('div', { class: 'grid2' }, go, btn('Cancel', close, 'btn-ghost', { id: 'send-cancel' })));
    const back = el('div', { class: 'modal-back', onclick: e => { if (e.target === back) close(); } }, box);
    document.body.appendChild(back);
    document.addEventListener('keydown', esc);
    email.focus();
  }

  // The branded invoice as the client gets it (InvoiceSend.gs), in a sandboxed frame (no scripts).
  async function previewPanel(panel, d) {
    panel.hidden = false;
    fill(panel, el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('previewInvoiceHtml', { invoice_id: d.invoice.invoice_id });
    if (!r.ok) return fill(panel, errBox(r.error));
    const frame = el('iframe', { id: 'inv-frame', class: 'inv-frame', title: 'Invoice preview', sandbox: 'allow-same-origin' });
    // pass 16: fit the phone's width (no sideways scroll). The invoice HTML stacks its header under 600 px by its own media query (contract 7);
    // this guard keeps any wide table or image inside the frame, and the frame grows to the invoice's height instead of scrolling inside.
    const fit = '<meta name="viewport" content="width=device-width, initial-scale=1"><style id="wwh-fit">html,body{max-width:100%;overflow-x:hidden;margin:0}' +
      'body{padding:8px;box-sizing:border-box;overflow-wrap:anywhere}table{max-width:100%!important;width:100%!important;table-layout:fixed}td,th{overflow-wrap:anywhere;word-break:break-word}' +
      'img{max-width:100%!important;height:auto!important}div,section{max-width:100%!important}</style>';
    const html = String(r.data.html || '');
    frame.srcdoc = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => m + fit) : fit + html;
    frame.addEventListener('load', () => { try { const b = frame.contentDocument.documentElement; frame.style.height = Math.min(Math.max(b.scrollHeight + 4, 240), 4000) + 'px'; } catch (e) { /* keep 70vh */ } });
    fill(panel, el('h2', {}, 'Invoice as the client sees it'), el('div', { class: 'inv-frame-box' }, frame), btn('Close preview', () => { panel.hidden = true; }, 'btn-ghost', { id: 'inv-preview-close' }));
  }

  async function invoiceDetail(args) {
    const id = args[0] || '';
    if (id === 'new') return newInvoice(args.slice(1));
    screen('Invoice', el('p', { class: 'muted' }, 'Loading…'));
    // pass 29 (28b): a Deleted invoice is not found by id; the Owner's Deleted invoices list opens it read-only with include_deleted
    if (args[1] === 'deleted' && isOwner()) return U.swr([['getInvoice', { invoice_id: id, include_deleted: true }]], ([r]) => { drawInvoice(r, id); if (U.setBack) U.setBack('#/invoices/deleted'); }, ADMIN);
    return U.swr([['getInvoice', { invoice_id: id }]], async ([r]) => {
      // a direct link to a deleted invoice: the Owner is told so (one more call, only on not_found) with the way to the Deleted list; others see not found
      if (!r.ok && r.error && r.error.code === 'not_found' && isOwner()) {
        const d = await A.fetchFor('getInvoice', { invoice_id: id, include_deleted: true });
        if (!location.hash.startsWith('#/invoice/' + encodeURIComponent(id)) && !location.hash.startsWith('#/invoice/' + id)) return;
        if (d.ok && d.data && ((d.data.invoice || {}).status === 'Deleted' || d.data.display_status === 'Deleted'))
          return screen('Invoice', el('p', { class: 'note', id: 'inv-deleted-note', role: 'status' }, 'This invoice was deleted' + (d.data.label ? ' (' + invTitle(d.data.label) + ')' : '') + '. It is left out of every list and total.'),
            el('a', { href: '#/invoices/deleted', class: 'btn btn-ghost', id: 'inv-deleted-link' }, 'Deleted invoices'), link('‹ Invoices', '#/invoices', 'btn btn-ghost'));
      }
      return drawInvoice(r, id);
    }, ADMIN);
  }
  /* Pass 28 (Part 3): the Owner's three invoice actions, apart from the everyday ones. Each opens a panel with what it does in one line and a
   * two-tap confirm that names the client, the invoice number and the amount ("Yes, …"). Office never sees them (the server refuses too).
   *   Cancel invoice  = voidInvoice (the client can no longer pay it; kept in history) + "Bill these visits again later" (release_visits).
   *   Delete          = deleteInvoice {invoice_id, confirm:true, reason?}: only with no payment of any kind; else greyed with can.delete_why.
   *   Refund          = refundPayment {payment_id, amount_cents?, reason, confirm:true, op_id} for a Stripe card / bank payment (full or part,
   *                     never more than what is left); a check / cash / Zelle payment -> recordManualRefund {payment_id, amount_cents, method,
   *                     note, confirm:true} (only writes the refund row). op_id is made once per panel, so a double tap refunds once. */
  const REFUND_METHODS = ['Check', 'Cash', 'Zelle', 'Other'];
  function ownerInvoiceActs(d, panel, reload) {
    const i = d.invoice, can = d.can || {}, cname = (d.client && d.client.display_name) || i.client_id, num = invTitle(d.label);
    const amt = money(i.total_cents), what = cname + ' · ' + num + ' · ' + amt;
    const close = () => btn('Keep it', () => { panel.hidden = true; }, 'btn-ghost', { id: 'oa-close' });
    // the second tap: a box that says exactly what will happen, then "Yes, …"
    const twoTap = (host, line, yesLabel, run, cls) => {
      const yes = btn(yesLabel, async () => { yes.disabled = true; no.disabled = true; const ok = await run(); if (!ok) { yes.disabled = false; no.disabled = false; } }, cls || 'btn-amber', { id: 'oa-yes' });
      const no = btn('No, go back', () => fill(host), 'btn-ghost', { id: 'oa-no' });
      fill(host, el('div', { class: 'confirm-box', role: 'alertdialog', 'aria-labelledby': 'oa-what', id: 'oa-confirm' }, el('p', { class: 'confirm-what', id: 'oa-what' }, line), el('div', { class: 'grid2' }, yes, no)));
      yes.focus();
    };
    const out = () => el('div', { 'aria-live': 'polite', id: 'oa-out' });
    const cancelP = () => {
      const rb = el('input', { id: 'void-rebill', type: 'checkbox' }), o = out(), conf = el('div', {});
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Cancel ' + num + '?'), el('p', { class: 'small', id: 'cancel-what' }, 'Client can no longer pay it. Kept in history.'),
        i.stripe_invoice_id ? el('p', { class: 'muted small' }, 'Stripe is told too (the pay link stops working).') : null,
        el('label', { class: 'check', for: 'void-rebill' }, rb, el('span', {}, 'Bill these visits again later')), conf, o,
        el('div', { class: 'grid2' }, btn('Cancel invoice…', () => twoTap(conf, 'Cancel ' + what + '?', 'Yes, cancel ' + amt, async () => {
          const res = await A.call('voidInvoice', { invoice_id: i.invoice_id, reason: 'cancelled in the app', release_visits: rb.checked });
          if (!res.ok) { fill(o, errBox(res.error)); return false; }
          toast('Cancelled ' + num + (rb.checked ? ' · its visits will be billed again' : '')); reload(); return true;
        }), 'btn-amber', { id: 'void-go' }), close()));
    };
    const deleteP = () => {
      const why = el('input', { id: 'del-why', type: 'text', maxlength: '200', placeholder: 'Why (optional, kept with it)' }), o = out(), conf = el('div', {});
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Delete ' + num + '?'),
        el('p', { class: 'small', id: 'del-what' }, 'It disappears from every list, total and the client\'s page. Its visits go back to be billed. ' +
          (i.invoice_num ? 'Number ' + i.invoice_num + ' is never used again. ' : '') + 'You can still look it up under Invoices → Deleted invoices for 90 days.'),
        i.stripe_invoice_id && i.source !== 'yardbook_open' ? el('p', { class: 'muted small' }, 'Stripe is told first (the pay link stops working).') : null,
        field('Why', why), conf, o,
        el('div', { class: 'grid2' }, btn('Delete…', () => twoTap(conf, 'Delete ' + what + '?', 'Yes, delete it', async () => {
          const res = await A.call('deleteInvoice', Object.assign({ invoice_id: i.invoice_id, confirm: true }, why.value.trim() ? { reason: why.value.trim() } : {}));
          // pass 28c: Stripe had too many payment attempts to check them all
          if (!res.ok && res.error && res.error.code === 'delete_blocked' && res.error.reason === 'stripe_unknown') { fill(o, el('p', { class: 'error', role: 'alert', id: 'del-unknown' }, 'Couldn\'t read all payment attempts from Stripe. Try again.')); return false; }
          if (!res.ok) { fill(o, errBox(res.error)); return false; }
          const n = Number(res.data.visits_released) || 0;
          toast('Deleted ' + num + (n ? ' · ' + n + ' visit' + (n === 1 ? '' : 's') + ' back to be billed' : ''));
          A.forceFresh(); location.replace(location.href.split('#')[0] + '#/client/' + encodeURIComponent(i.client_id)); return true;
        }, 'btn-danger'), 'btn-amber', { id: 'del-go' }), close()));
    };
    const refundP = notIssued => {
      const rows = (d.refundable || []).filter(x => x.remaining_cents > 0), op = 'rf-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);   // a new op_id per panel
      const o = out(), conf = el('div', {}), body = el('div', {});
      panel.hidden = false;
      const pickP = el('select', { id: 'rf-pay' }, rows.map(x => el('option', { value: x.payment_id }, x.date + ' · ' + x.method + ' · ' + money(x.amount_cents) + (x.refunded_cents ? ' (' + money(x.remaining_cents) + ' left)' : ''))));
      const drawFor = () => {
        const p = rows.find(x => x.payment_id === pickP.value) || rows[0];
        const amtIn = el('input', { id: 'rf-amt', type: 'text', inputmode: 'decimal', value: dollars(p.remaining_cents) });
        const note = el('input', { id: 'rf-why', type: 'text', maxlength: '200', placeholder: p.stripe ? 'Why (kept with the refund)' : 'Note (e.g. check #1050 mailed back)' });
        const meth = p.stripe ? null : sel('rf-method', REFUND_METHODS, REFUND_METHODS.indexOf(p.method) >= 0 ? p.method : 'Check');
        fill(conf); fill(o);
        const go = () => {
          const c = cents(amtIn.value);
          if (!(c > 0)) { fill(o, el('p', { class: 'error', role: 'alert' }, 'Enter the amount to give back.')); return amtIn.focus(); }
          if (c > p.remaining_cents) { fill(o, el('p', { class: 'error', role: 'alert' }, 'Only ' + money(p.remaining_cents) + ' of this payment is left to refund.')); return amtIn.focus(); }
          if (p.stripe && !note.value.trim()) { fill(o, el('p', { class: 'error', role: 'alert' }, 'Say why (it is kept with the refund).')); return note.focus(); }
          fill(o);
          const line = p.stripe ? 'Refund ' + money(c) + ' to ' + cname + '\'s ' + (p.method === 'ACH' ? 'bank account' : 'card') + '? ' + num + ' · paid ' + money(p.amount_cents) + ' on ' + p.date + '.'
            : 'Record ' + money(c) + ' given back to ' + cname + ' by ' + meth.value + '? ' + num + '. This only writes it down: no money moves from here.';
          twoTap(conf, line, p.stripe ? 'Yes, refund ' + money(c) : 'Yes, record it', async () => {
            const full = c === p.remaining_cents;
            const res = p.stripe ? await A.call('refundPayment', Object.assign({ payment_id: p.payment_id, reason: note.value.trim(), confirm: true, op_id: op }, full ? {} : { amount_cents: c }))
              : await A.call('recordManualRefund', { payment_id: p.payment_id, amount_cents: c, method: meth.value, note: note.value.trim(), confirm: true });
            // pass 28c: the earlier tap's request expired without reaching Stripe: nothing was sent; reopen the confirm with a fresh op_id
            // pass 28d: Stripe refused it straight away (nothing given back): the same, with its own line
            if (!res.ok && res.error && (res.error.code === 'refund_not_issued' || res.error.code === 'refund_failed')) { refundP(res.error.code); return false; }
            if (!res.ok && res.error && res.error.code === 'use_manual_refund') { p.stripe = false; drawFor(); fill(o, el('p', { class: 'error', role: 'alert' }, 'Record a manual refund instead.')); return false; }
            if (!res.ok) { fill(o, errBox(res.error)); return false; }
            toast((p.stripe ? (res.data.refund && res.data.refund.label === 'Refund pending' ? 'Refund pending: ' : 'Refunded ') : 'Refund recorded: ') + money(-Number(res.data.refund.amount_cents)) + (res.data.replayed ? ' (already done)' : '') + (p.stripe ? ' · Stripe sends its own receipt if it is set to' : ''));
            reload(); return true;
          }, 'btn-amber');
        };
        fill(body, p.stripe ? el('p', { class: 'small', id: 'rf-what' }, 'Gives the money back to the client\'s ' + (p.method === 'ACH' ? 'bank account' : 'card') + ' through Stripe (5–10 days). The invoice stays in history; nothing is billed again.')
          : el('p', { class: 'small', id: 'rf-what' }, 'This was paid by ' + p.method + ', so Stripe cannot send it back. Give the money back yourself, then record it here.'),
          field('Amount ($)', amtIn), meth ? field('Given back by', meth) : null, field(p.stripe ? 'Why' : 'Note', note), conf, o,
          el('div', { class: 'grid2' }, btn(p.stripe ? 'Refund…' : 'Record refund…', go, 'btn-amber', { id: 'rf-go' }), close()));
        amtIn.focus();
      };
      pickP.addEventListener('change', drawFor);
      fill(panel, el('h2', {}, 'Refund · ' + num), notIssued ? el('p', { class: 'note', id: 'rf-not-issued', role: 'alert' }, notIssued === 'refund_failed' ? 'The earlier refund failed at Stripe. Confirm to try again.' : 'The earlier refund was not issued. Confirm to refund now.') : null,
        rows.length > 1 ? field('Which payment', pickP) : null, body);
      drawFor();
    };
    const greyed = (label, why, id) => [btn(label, () => {}, 'btn-ghost', { id, 'aria-disabled': 'true', disabled: true, 'aria-describedby': id + '-why' }), el('p', { class: 'muted small why-not', id: id + '-why' }, why)];
    const acts = [
      can.cancel || can.void ? btn('Cancel invoice…', cancelP, 'btn-ghost', { id: 'inv-void' }) : null,
      can.delete ? btn('Delete…', deleteP, 'btn-ghost', { id: 'inv-delete' }) : can.delete_why ? greyed('Delete', can.delete_why, 'inv-delete') : null,
      can.refund ? btn('Refund…', refundP, 'btn-ghost', { id: 'inv-refund' }) : null];
    if (!acts.some(Boolean)) return null;
    return el('div', { class: 'inv-danger', id: 'inv-owner-acts' }, el('div', { class: 'grid2' }, acts.flat().filter(x => x && x.tagName === 'BUTTON')), acts.flat().filter(x => x && x.tagName === 'P'));
  }

  function drawInvoice(r, id) {
    if (!r.ok) return screen('Invoice', errBox(r.error), link('‹ Invoices', '#/invoices', 'btn btn-ghost'));
    const d = r.data, i = d.invoice, can = d.can || {}, panel = el('div', { class: 'panel', hidden: true }), msg = el('div', { 'aria-live': 'polite' }), reload = () => invoiceDetail([id]);
    if (U.setBack && i.client_id) U.setBack('#/client/' + encodeURIComponent(i.client_id));   // pass 28: a client's invoice -> the client
    const act = async (fn, extra, done) => { const res = await A.call(fn, Object.assign({ invoice_id: i.invoice_id }, extra || {})); if (!res.ok) return fill(msg, errBox(res.error)); toast(done); reload(); };
    const officeOver = U.me().role === 'Office' && d.office_max_cents !== undefined && Number(i.total_cents) > d.office_max_cents;
    const holdP = () => { const t = el('input', { id: 'hold-why', type: 'text', maxlength: '200' }); panel.hidden = false;
      fill(panel, el('h2', {}, 'Hold — why?'), field('Reason', t), el('div', { class: 'grid2' }, btn('Hold', () => (t.value.trim() ? act('holdInvoice', { reason: t.value.trim() }, 'Held') : t.focus()), 'btn-amber'),
        btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost'))); t.focus(); };
    const copyLink = async () => { try { await navigator.clipboard.writeText(i.hosted_url); toast('Pay link copied'); } catch (e) { toast(i.hosted_url); } };
    const actions = el('div', { class: 'grid2 actions', id: 'inv-actions' },
      can.approve && U.can('send_invoices') ? btn('Approve…', () => sendSheet(d, 'approve', reload), 'btn-primary', { id: 'inv-approve', disabled: officeOver, title: officeOver ? 'Over the Office approval limit' : false }) : null,
      can.edit && U.can('edit_prices') ? btn('Edit lines…', () => editLinesPanel(panel, d, reload), 'btn-ghost', { id: 'inv-edit' }) : null,
      can.hold ? btn('Hold…', holdP, 'btn-amber', { id: 'inv-hold' }) : null,
      can.record ? btn('Record check/cash…', () => paymentPanel(panel, d, reload), 'btn-sage', { id: 'inv-record' }) : null,
      can.resend && U.can('send_invoices') ? btn('Resend…', () => sendSheet(d, 'resend', reload), 'btn-ghost', { id: 'inv-resend' }) : null,
      can.preview ? btn('Preview invoice', () => previewPanel(panel, d), 'btn-ghost', { id: 'inv-preview' }) : null,
      i.hosted_url ? U.tip(btn('Copy pay link', copyLink, 'btn-ghost', { id: 'inv-copy' }), 'Copies the Stripe page where the client pays this invoice') : null,
      can.release ? btn('Release hold', async () => { const res = await A.call('releaseHold', { client_id: d.client.client_id }); if (!res.ok) return fill(msg, errBox(res.error)); toast(res.data.visits_released + ' visit(s) back on the schedule'); reload(); }, 'btn-primary', { id: 'inv-release' }) : null,
      null);
    const danger = isOwner() ? ownerInvoiceActs(d, panel, reload) : null;   // pass 28 (Part 3): Cancel invoice / Delete / Refund, Owner only
    const lineList = el('ul', { class: 'plain', id: 'inv-lines' }, d.lines.map(l => el('li', { class: 'row between' },
      el('span', {}, (l.description || l.name) + (Number(l.qty) !== 1 ? ' × ' + l.qty : '') + (l.source === 'BankCredit' ? ' · credit' : '')), el('span', {}, money(l.amount_cents)))));
    screen(invTitle(d.label) + ' · ' + (d.client.display_name || ''),
      el('div', { class: 'row between' }, el('span', { class: 'row', id: 'inv-chips' }, chip(d.display_status || i.status), d.refund_state === 'PartRefunded' ? chip('PartRefunded') : null, U.testChip(d.is_test ? d : i, 'inv-test')), el('span', { class: 'muted' }, i.kind + ' · ' + i.invoice_id + (i.source === 'yardbook_open' ? ' · from Yardbook' : i.source === 'yardbook_history' ? ' · Yardbook history' + (i.yb_invoice_date ? ' (' + i.yb_invoice_date + ')' : '') : ''))),
      el('div', { class: 'card' }, kv('Client', link(d.client.display_name || i.client_id, '#/client/' + encodeURIComponent(i.client_id))),
        d.client.collections_status && d.client.collections_status !== 'OK' ? kv('Collections', chip(d.client.collections_status)) : null,
        kv('Period', i.period_from && i.period_to ? (i.period_from === i.period_to ? i.period_from : i.period_from + ' – ' + i.period_to) : ''), kv('Due', i.due_date),
        i.note ? kv('Note', i.note) : null, i.hold_reason ? kv('Held because', i.hold_reason) : null, i.last_error ? kv('Last problem', i.last_error) : null,
        i.approved_by ? kv('Approved', fmtWhen(i.approved_at) + ' by ' + i.approved_by) : null,
        d.send && d.send.sent_at ? kv('Sent to', (d.send.to || '') + ' at ' + fmtWhen(d.send.sent_at) + (d.send.count ? ' · ' + (d.send.count + 1) + ' emails' : ''))
          : (d.send && d.send.to && i.status === 'Approved' ? kv('Sends to', d.send.to + ' (when it goes to Stripe)') : null),
        d.send && d.send.texted_at ? kv('Texted to', d.send.phone + ' at ' + fmtWhen(d.send.texted_at) + (d.send.text_count > 1 ? ' · ' + d.send.text_count + ' texts' : '')) : (d.send && d.send.text && i.status === 'Approved' ? kv('Texts', d.send.phone + ' (when it goes to Stripe)') : null),
        i.collection === 'ChargeAutomatically' ? kv('Autopay', 'charged to the saved method') : null),
      // pass 28e: Stripe shows it paid but the Hub has not confirmed the charges yet (nothing marked paid until it does; retried hourly)
      d.settle_pending && typeof d.settle_pending === 'object' ? el('div', { class: 'note', id: 'inv-settle-pending', role: 'status' },
        el('p', {}, 'Stripe shows this paid — confirming with Stripe (try ' + (Number(d.settle_pending.count) || 1) + ')'),
        d.settle_pending.why ? el('p', { class: 'muted small', id: 'inv-settle-why' }, String(d.settle_pending.why)) : null) : null,
      d.payable_online === false ? el('p', { class: 'note', id: 'inv-not-online', role: 'status' }, /^Not payable online/.test(String(d.not_payable_online_why || '')) ? String(d.not_payable_online_why) : 'Not payable online' + (d.not_payable_online_why ? ': ' + d.not_payable_online_why : '.')) : null,   // pass 28c
      Number(d.refund_pending_cents) > 0 ? el('p', { class: 'note small', id: 'inv-refund-pending' }, 'Refund pending: ' + money(d.refund_pending_cents) + ' (not counted until Stripe confirms it).') : null,
      deliveryBlock(d, reload),   // pass 18 (H5, C1); pass 20: email and text apart
      el('div', { class: 'card totals', id: 'inv-totals' }, kv('Subtotal', money(i.subtotal_cents)), Number(i.discount_cents) ? kv('Credits', '-' + money(i.discount_cents)) : null,
        kv(i.stripe_invoice_id ? 'Tax (Stripe)' : 'Tax (estimate)', money(i.tax_cents)), kv('Total', money(i.total_cents)), kv('Paid', money(i.amount_paid_cents || 0)), kv('Balance due', money(i.amount_due_cents))),
      d.links.hosted_url || d.links.pdf_url ? el('div', { class: 'grid2' }, d.links.hosted_url ? ext('Open Stripe invoice', d.links.hosted_url, 'btn btn-ghost') : null,
        d.links.pdf_url ? ext('PDF', d.links.pdf_url, 'btn btn-ghost') : null) : null,
      d.history ? el('p', { class: 'muted small', id: 'inv-history-note' }, 'Yardbook history (read-only): kept for records, Analysis and Compare with Yardbook. Nothing here is billed, sent or chased.') : null,
      msg, actions, danger, panel,
      el('h2', {}, 'Lines'), d.lines.length ? lineList : el('p', { class: 'muted' }, 'No lines.'),
      el('h2', {}, 'Visits'), visitList(d.visits),
      el('h2', {}, 'Payments'), d.payments.length ? el('ul', { class: 'plain', id: 'inv-payments' }, d.payments.map(p => el('li', { class: 'row between' },
        el('span', {}, p.date + ' · ' + (p.reverses_payment_id ? 'Refund (' + p.method + ')' : p.method) + (p.check_no ? ' #' + p.check_no : '') + ' · ' + payWord(p) + (p.note && p.reverses_payment_id ? ' · ' + p.note : '')),
        el('span', { class: Number(p.amount_cents) < 0 ? 'refund-amt' + (refundSt(p) !== 'succeeded' && refundSt(p) ? ' refund-off' : '') : false, 'data-refund': refundSt(p) || false }, money(p.amount_cents))))) : el('p', { class: 'muted' }, 'None yet.'),
      el('h2', {}, 'Timeline'), el('ul', { class: 'plain' }, (d.timeline || []).map(t => el('li', {}, el('strong', {}, t.what), ' · ', fmtWhen(t.at), t.by ? ' · ' + t.by : '', t.detail ? el('div', { class: 'muted small' }, t.detail) : null))),
      link('‹ Invoices', '#/invoices', 'btn btn-ghost'));
  }

  // pass 28c: a Stripe refund row's lifecycle (refund_status): pending / requires_action -> "Refund pending" (counts nowhere), succeeded ->
  // "Refunded", failed / canceled -> "Refund failed" (reversed in place). A blank refund_status = a manual or older refund (settled).
  const refundSt = p => String((p && p.refund_status) || '');
  const payWord = p => (p.label ? p.label : !p.reverses_payment_id ? p.status : refundSt(p) === 'pending' || refundSt(p) === 'requires_action' ? 'Refund pending'
    : refundSt(p) === 'failed' || refundSt(p) === 'canceled' ? 'Refund failed' : refundSt(p) === 'succeeded' ? 'Refunded' : p.status);
  // Client page billing block: mode (save), autopay, terms, collections badge, prepay balance, invoices, Build invoice now.
  function billingBlock(c, d, reload) {
    const owner = isOwner(), mode = sel('bill-mode', [['PerVisit', 'Per visit (invoice when done)'], ['Monthly', 'Monthly (one invoice on the 1st)']], c.billing_mode || 'PerVisit');
    const save = btn('Save', async () => { const r = await A.call('setClientBilling', { client_id: c.client_id, billing_mode: mode.value }); if (!r.ok) return toast(errMsg(r.error)); toast('Billing mode saved'); }, 'btn-ghost btn-sm', { id: 'bill-save' });
    const build = owner ? btn('Build invoice now', async () => {
      if (!confirm('Make a draft invoice now from every unbilled finished visit of this client?')) return;
      const r = await A.call('buildDrafts', { client_id: c.client_id });
      if (!r.ok) return toast(errMsg(r.error));
      toast(r.data.drafts.length ? 'Draft ' + r.data.drafts.join(', ') + ' ready in Approvals' : 'Nothing unbilled'); reload();
    }, 'btn-sage', { id: 'bill-build' }) : null;
    const inv = d.invoices || [];
    return [el('h2', {}, 'Billing'), el('div', { class: 'card', id: 'billing-block' },
      el('label', { for: 'bill-mode' }, 'Billing mode'), el('div', { class: 'row' }, mode, save),
      kv('Collections', chip(c.collections_status || 'OK')), kv('Autopay', c.autopay === true ? (c.pm_default_id ? 'On (saved method)' : 'On, but no saved method yet') : 'Off'),
      kv('Payment terms', c.payment_terms), d.prepay_balance_cents !== '' && d.prepay_balance_cents !== undefined ? kv('Prepay balance', money(d.prepay_balance_cents)) : null),
      el('div', { class: 'grid2' }, U.can('edit_prices') ? el('a', { href: '#/invoice/new/' + encodeURIComponent(c.client_id), class: 'btn btn-primary', id: 'bill-new-inv' }, 'New invoice') : null, build),
      el('h3', {}, 'Invoices'), inv.length ? el('ul', { class: 'stops' }, inv.slice(0, 12).map(invoiceRow)) : el('p', { class: 'muted' }, 'None yet.')];
  }

  // Perf pass: the last 20 API calls from this phone (server ms vs total ms) and, on demand, the server's own last 200.
  function perfBox() {
    const calls = A.calls().slice(-20).reverse(), out = el('div', { id: 'perf-server' });
    const row = (k, v) => el('div', { class: 'kv' }, el('span', { class: 'muted' }, k), el('span', {}, v));
    const server = btn('Server timings', async () => {
      const r = await A.call('apiStats', {});
      if (!r.ok) return fill(out, errBox(r.error));
      fill(out, r.data.summary.length ? r.data.summary.slice(0, 15).map(s => row(s.fn, s.count + '× · avg ' + s.avg_ms + ' ms · max ' + s.max_ms + ' ms · ' + s.avg_reads + ' reads' + (s.slow ? ' · ' + s.slow + ' slow' : '')))
        : el('p', { class: 'muted small' }, 'No timings yet.'));
    }, 'btn-ghost btn-sm', { id: 'perf-load' });
    const kb = b => (b >= 1024 ? Math.round(b / 102.4) / 10 + ' KB' : b + ' B');
    const scr = A.byScreen ? A.byScreen() : [];   // pass 15: per screen, all calls this session (up to the last 100)
    return [el('h2', {}, 'Performance'), el('div', { class: 'card', id: 'perf-box' },
      scr.length ? [el('p', { class: 'muted small' }, 'By screen (this session): calls · data received · total ms.'),
        el('div', { id: 'perf-screens' }, scr.map(x => row('#/' + x.screen, x.calls + ' call' + (x.calls === 1 ? '' : 's') + ' · ' + kb(x.bytes) + ' · ' + x.total_ms + ' ms · ' +
          Object.keys(x.fns).map(f => f + (x.fns[f] > 1 ? ' ×' + x.fns[f] : '')).join(', '))))] : null,
      el('p', { class: 'muted small' }, 'Last ' + calls.length + ' calls from this device: server ms / total ms.'),
      calls.map(c => row(c.fn, (c.server === null ? '—' : c.server + ' ms') + ' / ' + c.total + ' ms' + (c.reads ? ' · ' + c.reads + ' reads' : '') + (c.bytes ? ' · ' + kb(c.bytes) : '') + (c.ok ? '' : ' · failed'))),
      server, out)];
  }

  // Settings → Shop (routing follow-ups): pick the shop as a property (client search -> its properties); writes SHOP_PROPERTY_ID.
  function shopBlock(shop) {
    const box = el('div', {}), msg = el('div', { 'aria-live': 'polite' });
    const current = () => el('p', { id: 'shop-current' }, shop.property_id ? [el('strong', {}, shop.address || shop.property_id), shop.client_name ? ' · ' + shop.client_name : '',
      shop.has_position ? '' : el('span', { class: 'error small' }, ' · no map position yet (the nightly geocoder adds it)')] : el('span', { class: 'muted' }, 'Not set: routes start at SHOP_LAT/SHOP_LNG or the first stop.'));
    const pickProps = async c => {
      fill(box, el('p', { class: 'muted' }, 'Loading…'));
      const r = await A.call('getClient', { client_id: c.client_id });
      if (!r.ok) return fill(box, errBox(r.error));
      fill(box, el('p', {}, el('strong', {}, r.data.client.display_name)), el('ul', { class: 'plain picks', id: 'shop-props' }, (r.data.properties || []).map(p => el('li', {}, btn((p.label ? p.label + ' · ' : '') + addr(p), async () => {
        const res = await A.call('setShopProperty', { property_id: p.property_id });
        if (!res.ok) return fill(msg, errBox(res.error));
        shop = res.data; toast('Shop set: ' + (shop.address || shop.property_id)); fill(box); fill(cur, current());
      }, 'btn-ghost btn-pick')))), btn('Cancel', () => fill(box), 'btn-ghost'));
    };
    const cur = el('div', {}, current());
    return [el('h2', {}, 'Shop'), el('div', { class: 'card', id: 'shop-block' }, cur, el('p', { class: 'muted small' }, '"Order by distance" and the capacity numbers start here.'),
      btn('Pick the shop…', () => fill(box, ...clientPicker(pickProps, 'Find the shop (client name or address)')), 'btn-ghost', { id: 'shop-pick' }), box, msg)];
  }

  // Settings → Marketing spend: quick add (date, channel, amount, note) and the latest rows. Feeds CPL/CAC on Analysis.
  function marketingBlock() {
    const d = el('input', { id: 'ms-date', type: 'date', value: today() }), chn = sel('ms-channel', CHANNELS, 'EDDM');
    const amt = el('input', { id: 'ms-amt', type: 'text', inputmode: 'decimal', placeholder: '0.00' }), note = el('input', { id: 'ms-note', type: 'text', maxlength: '300' });
    const list = el('div', { id: 'ms-list' }, el('p', { class: 'muted small' }, 'Loading…')), msg = el('div', { 'aria-live': 'polite' });
    const load = async () => {
      const r = await A.call('listMarketingSpend', { limit: 12 });
      if (!r.ok) return fill(list, errBox(r.error));
      fill(list, r.data.rows.length ? el('ul', { class: 'plain', id: 'ms-rows' }, r.data.rows.map(x => el('li', { class: 'row between' }, el('span', {}, x.date + ' · ' + x.channel + (x.note ? ' · ' + x.note : '')), el('span', {}, money(x.amount_cents)))))
        : el('p', { class: 'muted small' }, 'No spend entered yet.'), r.data.total_cents ? el('p', { class: 'muted small' }, 'All entered: ' + money(r.data.total_cents)) : null);
    };
    const add = btn('Add spend', async () => {
      const c = cents(amt.value);
      if (!c || isNaN(c)) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Enter the amount (a minus sign corrects an earlier entry).')); return amt.focus(); }
      add.disabled = true;
      const r = await A.call('addMarketingSpend', { date: d.value, channel: chn.value, amount_cents: c, note: note.value.trim() });
      add.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      fill(msg); amt.value = ''; note.value = ''; toast('Added ' + money(c) + ' · ' + chn.value); load();
    }, 'btn-primary', { id: 'ms-add' });
    // pass 16 (one call per screen open): the latest rows load when "Recent spend" is opened (or after an add), not with Settings
    const more = el('details', { id: 'ms-details', class: 'lazy', ontoggle: () => { if (more.open) load(); } }, el('summary', { id: 'ms-summary' }, 'Recent spend'), list);
    add.addEventListener('click', () => { more.open = true; });
    return [el('h2', {}, 'Marketing spend'), el('div', { class: 'card', id: 'ms-block' },
      el('div', { class: 'grid2 tight' }, el('div', {}, field('Date', d)), el('div', {}, field('Channel', chn))),
      el('div', { class: 'grid2 tight' }, el('div', {}, field('Amount ($)', amt)), el('div', {}, field('Note', note))), msg, add, more)];
  }

  /* Pass 28: Settings → Test data (Owner). "Add test items" (seedTestData {confirm:true}: inbox items, leads at each pipeline stage, follow-ups,
   * a waiting job, a crew-made job, a skipped visit, all on the test account(s) and marked [TEST …]); "Remove test items" (removeTestData
   * {confirm:true}) deletes only those rows (an edited or billed one stays, and is listed). Nothing is ever sent. */
  function testDataBlock() {
    const out = el('div', { id: 'td-out', 'aria-live': 'polite' });
    const counts = o => Object.keys(o || {}).filter(k => o[k]).map(k => o[k] + ' ' + ({ Inbox: 'inbox items', Clients: 'test leads', FollowUps: 'follow-ups', Waitlist: 'waiting job(s)', Visits: 'visits', Properties: 'properties' }[k] || k)).join(', ') || 'nothing';
    const add = btn('Add test items…', async () => {
      if (!confirm('Add a set of test items?\n\n6 inbox messages, 5 test leads (one per pipeline stage) with follow-ups, 2 later follow-ups, a waiting job, a crew-made job and a skipped visit, all on test accounts and marked TEST.\n\nNothing is sent to anyone.')) return;
      add.disabled = true;
      const r = await A.call('seedTestData', { confirm: true });
      add.disabled = false;
      if (!r.ok) return fill(out, el('p', { class: 'error', role: 'alert' }, r.error.code === 'no_test_client' ? 'Mark a client as a test account first (the client\'s page → More → Test account).' : errMsg(r.error)));
      A.forceFresh();
      fill(out, el('p', { class: 'small pos-ok', id: 'td-made' }, 'Added ' + counts(r.data.created) + ' (' + r.data.batch_id + ').'));
    }, 'btn-ghost', { id: 'td-add' });
    const rem = btn('Remove test items…', async () => {
      if (!confirm('Remove the test items the "Add test items" button made?\n\nOnly those rows go; anything edited since or billed stays and is listed.')) return;
      rem.disabled = true;
      const r = await A.call('removeTestData', { confirm: true });
      rem.disabled = false;
      if (!r.ok) return fill(out, el('p', { class: r.error.code === 'nothing_to_remove' ? 'muted small' : 'error', role: 'alert' }, r.error.code === 'nothing_to_remove' ? 'There are no test items to remove.' : errMsg(r.error)));
      A.forceFresh();
      const kept = r.data.kept || [];
      fill(out, el('p', { class: 'small pos-ok', id: 'td-removed' }, 'Removed ' + counts(r.data.removed) + '.'),
        kept.length ? el('ul', { class: 'plain small', id: 'td-kept' }, kept.map(k => el('li', {}, 'Kept ' + k.tab + ' ' + k.id + ': ' + k.why))) : null);
    }, 'btn-ghost', { id: 'td-remove' });
    return [el('h2', {}, 'Test data'), el('div', { class: 'card', id: 'td-card' },
      el('p', { class: 'small' }, 'Sample items to try the Hub with, on your test accounts (they show the TEST chip and stay out of every business number). Nothing is emailed, texted or charged.'),
      el('div', { class: 'grid2' }, add, rem), out)];
  }

  async function settings() {
    if (!isOwner()) return screen('Settings', el('p', { class: 'muted' }, 'Owner only.'));
    screen('Settings', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getSettings', {}]], ([r]) => drawSettings(r), ADMIN);
  }
  /* Pass 9: Compare with Yardbook (parallel run; Reconcile.gs). Owner only. The owner drops the Yardbook invoice export into the WWH
   * Migration folder as yardbook_compare.csv (backup Invoice table + yardbook_compare_lines.csv, or the emailed invoice report), picks a
   * period and taps Compare. One row per client: Yardbook invoiced vs Hub Done visits and Hub invoices; problems first; sortable. */
  async function recon(args) {
    if (!isOwner()) return screen('Compare with Yardbook', el('p', { class: 'muted' }, 'Owner only.'), link('‹ Invoices', '#/invoices', 'btn btn-ghost'));
    screen('Compare with Yardbook', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['getReconReport', args[0] ? { run_id: args[0] } : {}]], ([r]) => drawRecon(r), ADMIN);
  }
  function lastMonth() {
    const t = U.me().today, first = t.slice(0, 8) + '01', to = ymdAdd(first, -1);
    return [to.slice(0, 8) + '01', to];
  }
  const RCOLS = [['Client', r => r.client_name || r.yb_name || '—', 'name'], ['Yardbook', r => money(r.yb_cents) + (r.yb_invoices ? ' · ' + r.yb_invoices + ' inv' : ''), 'yb_cents'],
    ['Hub visits', r => money(r.hub_visit_cents) + ' · ' + r.hub_visits, 'hub_visit_cents'], ['Hub invoices', r => money(r.hub_invoice_cents), 'hub_invoice_cents'],
    ['Diff', r => (r.diff_cents > 0 ? '+' : '') + money(r.diff_cents), 'diff_cents']];
  function reconTable(rows, onlyProblems) {
    const box = el('div', {});
    let key = 'status', dir = 1;
    const rank = { Unmatched: 0, Mismatch: 1, OK: 2 };
    const val = (r, k) => (k === 'name' ? String(r.client_name || r.yb_name).toLowerCase() : k === 'status' ? rank[r.status] * 1e12 - Math.abs(r.diff_cents) : k === 'diff_cents' ? Math.abs(r.diff_cents) : Number(r[k]));
    const draw = () => {
      const list = rows.filter(r => !onlyProblems() || r.status !== 'OK').sort((a, b) => { const x = val(a, key), y = val(b, key); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
      fill(box, list.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id: 'recon-table' },
        el('thead', {}, el('tr', {}, RCOLS.map(c => el('th', { scope: 'col', class: c[2] !== 'name' ? 'num' : false, 'aria-sort': c[2] === key ? (dir > 0 ? 'ascending' : 'descending') : false },
          btn(c[0] + (c[2] === key ? (dir > 0 ? ' ▲' : ' ▼') : ''), () => { if (key === c[2]) dir = -dir; else { key = c[2]; dir = c[2] === 'name' ? 1 : -1; } draw(); }, 'sortbtn', { 'data-key': c[2] })))
          .concat([el('th', { scope: 'col' }, btn('Status' + (key === 'status' ? ' ▲' : ''), () => { key = 'status'; dir = 1; draw(); }, 'sortbtn', { 'data-key': 'status' }))]))),
        el('tbody', {}, list.map(r => el('tr', { class: r.status === 'OK' ? false : 'low', 'data-client': r.client_id || r.yb_name },
          el('td', {}, r.client_id ? link(r.client_name || r.client_id, '#/client/' + encodeURIComponent(r.client_id)) : el('span', {}, r.yb_name),
            r.reasons ? el('div', { class: 'muted small' }, r.reasons) : null,
            (r.hub_invoice_ids || []).length ? el('div', { class: 'small' }, r.hub_invoice_ids.map(id => link(id, '#/invoice/' + encodeURIComponent(id))).reduce((a, x, i) => a.concat(i ? [' ', x] : [x]), [])) : null),
          RCOLS.slice(1).map(c => el('td', { class: 'num' }, c[1](r))), el('td', {}, chip(r.status))))))) : el('p', { class: 'muted', id: 'recon-none' }, onlyProblems() ? 'Nothing to look at: every client is within the tolerance.' : 'No rows.'));
    };
    draw();
    return { box, draw };
  }
  function drawRecon(r) {
    if (!r.ok) return screen('Compare with Yardbook', errBox(r.error), link('‹ Invoices', '#/invoices', 'btn btn-ghost'));
    const d = r.data, [lf, lt] = lastMonth();
    const from = el('input', { id: 'rc-from', type: 'date', value: d.period_from || lf }), to = el('input', { id: 'rc-to', type: 'date', value: d.period_to || lt });
    const imp = el('input', { id: 'rc-imported', type: 'checkbox' }), only = el('input', { id: 'rc-only', type: 'checkbox', checked: true });
    // Pass 10: compare against the export file, or against the Yardbook history already imported (InvoicesHistory; no file needed)
    const srcSel = sel('rc-source', [['file', 'The Yardbook export file'], ['history', 'The imported Yardbook history']], 'file');
    const msg = el('div', { 'aria-live': 'polite' });
    const go = btn('Compare', async () => {
      if (!from.value || !to.value || to.value < from.value) { fill(msg, el('p', { class: 'error', role: 'alert' }, 'Pick a period (from on or before to).')); return from.focus(); }
      const hist = srcSel.value === 'history';
      go.disabled = true; fill(msg, el('p', { class: 'muted' }, 'Reading ' + (hist ? 'the imported Yardbook history' : d.file || 'yardbook_compare.csv') + '…'));
      const res = await A.call('reconcileYardbook', Object.assign({ period_from: from.value, period_to: to.value, include_imported: imp.checked }, hist ? { source: 'history' } : {}));
      go.disabled = false;
      if (!res.ok) return fill(msg, errBox(res.error));
      toast('Compared: ' + res.data.counts.Mismatch + ' mismatch(es), ' + res.data.counts.Unmatched + ' unmatched'); recon([res.data.run_id]);
    }, 'btn-primary', { id: 'rc-go' });
    const runs = (d.runs || []).length > 1 ? sel('rc-run', d.runs.map(x => [x.run_id, x.period_from + ' – ' + x.period_to + ' · ' + fmtWhen(x.run_at) + ' · ' + x.off + ' to look at']), d.run_id,
      { onchange: e => { location.hash = '#/recon/' + encodeURIComponent(e.target.value); } }) : null;
    const t = d.run_id ? reconTable(d.rows || [], () => only.checked) : null;
    only.addEventListener('change', () => t && t.draw());
    const c = d.counts || {}, tot = d.totals || {};
    screen('Compare with Yardbook',
      el('p', { class: 'muted small' }, 'Put the latest Yardbook invoice export in the WWH Migration Drive folder as ' + (d.file || 'yardbook_compare.csv') +
        ' (the backup\'s Invoice table needs its InvoiceLine table as ' + (d.lines_file || 'yardbook_compare_lines.csv') + '; Yardbook\'s emailed invoice report works on its own). A difference over ' +
        money(d.tolerance_cents || 500) + ' is flagged.'),
      el('div', { class: 'grid2 tight' }, el('div', {}, ...field('From', from)), el('div', {}, ...field('To', to))), field('Compare against', srcSel),
      el('label', { class: 'check-mini', for: 'rc-imported' }, imp, el('span', {}, 'Count imported Yardbook visits too')), go, msg,
      d.run_id ? [el('h2', {}, 'Result'), runs ? field('Earlier runs', runs) : null,
        el('div', { class: 'card', id: 'recon-summary' }, kv('Period', d.period_from + ' – ' + d.period_to), kv('File', d.source_file + ' (' + d.source_format + ', ' + (d.basis === 'total' ? 'totals incl. tax' : 'ex tax') + ')'),
          kv('Clients', (c.OK || 0) + ' OK · ' + (c.Mismatch || 0) + ' mismatch · ' + (c.Unmatched || 0) + ' unmatched'),
          kv('Yardbook / Hub visits', money(tot.yb_cents) + ' / ' + money(tot.hub_visit_cents)), kv('Hub invoices', money(tot.hub_invoice_cents))),
        el('label', { class: 'check-mini', for: 'rc-only' }, only, el('span', {}, 'Problems only')), t.box]
        : el('p', { class: 'muted', id: 'recon-empty' }, 'No comparison yet.'),
      link('‹ Invoices', '#/invoices', 'btn btn-ghost'));
  }

  // Pass 9: Texting (Quo): key present/absent (never the key), from number, today's count vs cap, the two switches (Owner).
  function textingBlock(q) {
    if (!q) return null;
    const sw = (key, on, label) => btn(label + ': ' + (on ? 'ON' : 'off'), async () => {
      if (!confirm('Turn ' + label + ' ' + (on ? 'off' : 'ON') + '?')) return;
      const res = await A.call('setTextingSwitch', { key, value: !on });
      if (!res.ok) return toast(errMsg(res.error));
      toast(label + ' ' + (on ? 'off' : 'on')); settings();
    }, on ? 'btn-amber' : 'btn-ghost', { id: 'sw-' + key, 'aria-pressed': String(!!on) });
    return [el('h2', {}, 'Texting (Quo)'), el('div', { class: 'card', id: 'texting-panel' },
      kv('QUO_API_KEY', el('strong', { id: 'quo-key' }, q.key_present ? 'present' : 'absent')), kv('From number', q.from || '(QUO_FROM_NUMBER blank)'),
      kv('Ready', q.ready ? 'yes' : 'no (' + q.problem + ')'), kv('Texts today', q.sent_today + ' of ' + q.daily_cap), kv('API', q.api_base)),
      el('div', { class: 'grid2' }, sw('TEXTING_ENABLED', q.enabled, 'Texting'), sw('ONTHEWAY_ENABLED', q.on_the_way, 'On the way')),
      el('p', { class: 'muted small', id: 'texting-note' }, 'A text goes out only when someone taps: the invoice send sheet or Resend (pay link), an Inbox reply, or a crew "On the way". ' +
        'Payment reminders are texted only for invoices that were sent with the text on.')];
  }

  /* ---------- pass 13: Agent access (Agents.gs). Owner only; a new key is shown once; revoke is immediate. ---------- */
  const AK_ROLE_NOTE = { ReadOnly: 'reads only (schedule, clients, visits, estimates, invoices); never writes', Office: 'what Office can do, minus money, sending and pay',
    Owner: 'what the Owner can do, minus money, sending, pay and keys' };
  const copyText = async (txt, input, what) => { try { await navigator.clipboard.writeText(txt); toast(what + ' copied'); } catch (e) { if (input) input.select(); toast('Select it and copy'); } };
  /* Pass 29 (Codex 12-09c X7, Builder R updateAgentKey {key_id, can_book_on_instruction}): per key, Owner only, off by default. On: when a person
   * (you or the office) told the AI to book, it books inside the approval window; off: such a booking waits for a person's Approve. */
  function instrSwitch(k) {
    const id = 'ak-instr-' + k.key_id, on = k.can_book_on_instruction === true;
    const inp = el('input', { type: 'checkbox', role: 'switch', id, checked: on || false, 'data-instr': k.key_id });
    const msg = el('span', { class: 'small', role: 'status', 'aria-live': 'polite', id: id + '-msg' });
    inp.addEventListener('change', async () => {
      const want = inp.checked;
      if (!confirm(want ? 'Let ' + k.label + ' book site visits on its own when you or the office tell it to?\n\nWithout this, those bookings wait for a person to approve them.'
        : 'Stop ' + k.label + ' from booking on a person\'s instruction?\n\nIts bookings inside the approval window will wait for a person to approve them.')) { inp.checked = !want; return; }
      inp.disabled = true; msg.className = 'small muted'; msg.textContent = 'Saving…';
      const r = await A.call('updateAgentKey', { key_id: k.key_id, can_book_on_instruction: want });
      inp.disabled = false;
      if (!r.ok) { inp.checked = !want; msg.className = 'small error'; msg.textContent = errMsg(r.error); return; }
      k.can_book_on_instruction = r.data.can_book_on_instruction === true; inp.checked = k.can_book_on_instruction;
      msg.className = 'small pos-ok'; msg.textContent = k.can_book_on_instruction ? 'On' : 'Off';
    });
    return el('div', { class: 'ak-instr' }, U.tip(el('label', { class: 'check', for: id }, inp, el('span', {}, 'May book on a person\'s instruction')),
      'When you or the office tell this AI to book a site visit, it books it straight away. Off: it asks for a person\'s Approve first.'),
      el('p', { class: 'muted small ak-instr-why' }, 'On: a site visit you or the office told it to book is booked at once. Off: it waits for a person to approve it.'),
      // pass 26e (Builder R's wording for this switch)
      el('p', { class: 'muted small ak-instr-help' }, 'This key\'s word is taken that a person asked. The Hub does not check it. Each booking it makes this way tells the estimator \'booked on instruction: <note>\', and at most AGENT_INSTRUCTED_DAILY_MAX (3) a day; the rest wait for your Approve.'), msg);
  }
  function agentBlock() {
    const box = el('div', { class: 'card', id: 'agent-panel' }, el('p', { class: 'muted' }, 'Loading…'));
    const apiUrl = CFG.API_URL || '(mock mode: no API URL)';
    const draw = async (fresh) => {
      const r = await A.call('listAgentKeys', {});
      if (!r.ok) { fill(box, errBox(r.error)); return; }
      const label = el('input', { id: 'ak-label', type: 'text', maxlength: '60', placeholder: 'e.g. Claude Desktop (Justin\'s laptop)' });
      const roleSel = sel('ak-role', r.data.roles.map(x => [x, x]), 'ReadOnly');
      const note = el('p', { class: 'muted small', id: 'ak-role-note' }, AK_ROLE_NOTE.ReadOnly);
      roleSel.onchange = () => { note.textContent = AK_ROLE_NOTE[roleSel.value] || ''; };
      const cap = el('input', { id: 'ak-cap', type: 'number', min: '1', max: '20000', value: String(r.data.default_cap || 2000), inputmode: 'numeric' });
      const exp = el('input', { id: 'ak-exp', type: 'date' });
      const urlIn = el('input', { id: 'ak-url', type: 'text', readonly: true, value: apiUrl });
      const create = btn('Create key', async () => {
        if (!label.value.trim()) { toast('Give the key a name first'); label.focus(); return; }
        const res = await A.call('createAgentKey', { label: label.value.trim(), role: roleSel.value, daily_cap: Number(cap.value) || undefined, expires_at: exp.value || undefined });
        if (!res.ok) { toast(errMsg(res.error)); return; }
        draw(res.data);
      }, 'btn-primary', { id: 'ak-create' });
      const keyIn = fresh ? el('input', { id: 'ak-key', type: 'text', readonly: true, value: fresh.key }) : null;
      fill(box,
        el('p', { class: 'small' }, 'Agent keys let an AI agent (Claude Desktop through the Wright Way Hub MCP bridge) read the Hub and make drafts. ' +
          'An agent never approves, sends, bills, pays, voids or texts anything: a person still taps those. Every agent call is in the AuditLog under its key.'),
        el('label', { for: 'ak-url' }, 'API URL (WWH_API_URL)'), el('div', { class: 'row-inline' }, urlIn, btn('Copy', () => copyText(apiUrl, urlIn, 'API URL'), 'btn-ghost', { id: 'ak-url-copy' })),
        fresh ? el('div', { class: 'card ak-new', id: 'ak-new', role: 'status' },
          el('strong', {}, 'New key for ' + fresh.label + ' (' + fresh.role + ')'),
          el('p', { class: 'small' }, 'Copy it now: it is shown this once and never again. Paste it as WWH_AGENT_KEY in the Claude Desktop config.'),
          el('div', { class: 'row-inline' }, keyIn, btn('Copy key', () => copyText(fresh.key, keyIn, 'Key'), 'btn-primary', { id: 'ak-copy' }))) : null,
        el('h3', {}, 'New key'), field('Name', label), field('Role', roleSel), note,
        el('div', { class: 'grid2' }, el('div', {}, field('Calls per day', cap)), el('div', {}, field('Expires (optional)', exp))), create,
        el('h3', {}, 'Keys'),
        el('ul', { class: 'ak-list', id: 'ak-list' }, r.data.keys.length ? r.data.keys.map(k => el('li', { class: 'ak-row', 'data-key': k.key_id },
          el('div', {}, el('strong', {}, k.label), ' ', el('span', { class: 'chip' + (k.status === 'Revoked' ? ' chip-off' : '') }, k.role + ' · ' + k.status),
            el('div', { class: 'muted small' }, k.key_id + ' · ' + (k.last_used_at ? 'last used ' + fmtWhen(k.last_used_at) + ' · ' + k.calls_today + ' calls today' : 'never used') +
              ' · cap ' + k.daily_cap + '/day' + (k.expires_at ? ' · expires ' + k.expires_at : '')),
            k.status === 'Active' ? instrSwitch(k) : null),
          k.status === 'Active' ? btn('Revoke', async () => {
            if (!confirm('Revoke ' + k.label + ' (' + k.key_id + ')? Anything using it stops working right away.')) return;
            const res = await A.call('revokeAgentKey', { key_id: k.key_id });
            if (!res.ok) { toast(errMsg(res.error)); return; }
            toast('Revoked ' + k.label); draw();
          }, 'btn-ghost', { 'aria-label': 'Revoke ' + k.label }) : null)) : el('li', { class: 'muted small' }, 'No keys yet.')),
        el('p', { class: 'muted small' }, 'Limits: ' + r.data.per_minute + ' calls a minute per key, and the daily cap. Never allowed to an agent: ' + (r.data.deny || []).slice(0, 8).join(', ') + '…'));
      if (keyIn) keyIn.focus();
    };
    // pass 16 (one call per screen open): the keys load when the section is opened
    const wrap = el('details', { id: 'ak-details', class: 'lazy', ontoggle: () => { if (wrap.open && !box.dataset.loaded) { box.dataset.loaded = '1'; draw(); } } },
      el('summary', { id: 'ak-summary' }, 'Agent keys (Claude Desktop)'), box);
    return [el('h2', {}, 'Agent access'), wrap];
  }

  /* Pass 16 (contract 6): Hub sign-in sessions (30 days per device). The Owner sees everyone's, anyone their own; Revoke signs that device out. */
  function sessionsBlock() {
    const box = el('div', { id: 'sess-list' }, el('p', { class: 'muted small' }, 'Loading…'));
    const draw = async () => {
      const r = await A.call('listSessions', {});
      if (!r.ok) return fill(box, errBox(r.error));
      // pass 17 (contract 6): the server marks the caller's own row current:true; the session id kept from createSession is the fallback
      const mine = (A.session() || {}).session_id || '', live = (r.data.sessions || []).filter(x => !x.revoked_at);
      const here = x => x.current === true || (!!mine && x.session_id === mine);
      live.sort((a, b) => (here(b) ? 1 : 0) - (here(a) ? 1 : 0));   // this device first
      fill(box, live.length ? el('ul', { class: 'ak-list', id: 'sess-rows' }, live.map(x => el('li', { class: 'ak-row' + (here(x) ? ' sess-here' : ''), 'data-session': x.session_id, 'data-current': here(x) ? 'true' : false },
        el('div', {}, el('strong', {}, x.email || x.employee_id), here(x) ? [' ', el('span', { class: 'chip chip-started', id: 'sess-this' }, 'This device')] : '',
          el('div', { class: 'muted small' }, [x.device_label, 'since ' + fmtWhen(x.created_at), x.last_used_at ? 'last used ' + fmtWhen(x.last_used_at) : '', 'until ' + fmtWhen(x.expires_at)].filter(Boolean).join(' · '))),
        btn('Revoke', async () => {
          if (!confirm('Sign ' + (x.email || 'this device') + ' out on that device (' + (x.device_label || x.session_id) + ')?')) return;
          const res = await A.call('revokeSession', { session_id: x.session_id });
          if (!res.ok) return toast(errMsg(res.error));
          toast('Signed out: ' + (x.device_label || x.session_id)); draw();
        }, 'btn-ghost', { 'aria-label': 'Revoke the session of ' + (x.email || '') + ' on ' + (x.device_label || x.session_id) }))))
        : el('p', { class: 'muted small', id: 'sess-none' }, 'No open sessions (this app still signs in with Google each hour).'));
    };
    const wrap = el('details', { id: 'sess-details', class: 'lazy', ontoggle: () => { if (wrap.open) draw(); } }, el('summary', { id: 'sess-summary' }, 'Signed-in devices'), box);
    return [el('h2', {}, 'Sign-in sessions'), el('p', { class: 'muted small' }, 'Each phone or computer stays signed in for 30 days. Revoke one to sign it out.'), wrap];
  }

  /* Pass 23b (architect add, owner 12-08): AI assistant card, Owner only (Settings is Owner only; Office and Crew never reach it).
   * getAiSettings {} -> {enabled, key_present, monthly_cap_cents, spend_cents, spend_month:'YYYY-MM', model}; setAiSettings {enabled?,
   * monthly_cap_cents? (0..50000)} -> the same shape. The key itself is never in the app: with key_present false the switch is off and disabled
   * ("Add the API key in the script editor first"). One call on open (the Settings screen stays at 2). */
  function aiBlock() {
    const box = el('div', { class: 'card', id: 'ai-panel' }, el('p', { class: 'muted' }, 'Loading…'));
    const draw = d => {
      const on = el('input', { type: 'checkbox', role: 'switch', id: 'ai-enabled', checked: !!d.enabled && !!d.key_present, disabled: !d.key_present });
      const cap = el('input', { id: 'ai-cap', type: 'text', inputmode: 'decimal', value: (Number(d.monthly_cap_cents || 0) / 100).toFixed(2), 'aria-label': 'Monthly cap ($)' });
      const msg = el('div', { id: 'ai-msg', 'aria-live': 'polite' });
      const save = async (args, said) => {
        on.disabled = true; capBtn.disabled = true;
        const r = await A.call('setAiSettings', args);
        if (!r.ok) { fill(msg, errBox(r.error)); on.disabled = !d.key_present; pa.disabled = !d.maps_key_present; capBtn.disabled = false;
          if ('enabled' in args) on.checked = !args.enabled; if ('property_analysis' in args) pa.checked = !args.property_analysis; return; }
        draw(r.data); toast(said(r.data));
      };
      on.addEventListener('change', () => save({ enabled: on.checked }, x => 'AI assistant ' + (x.enabled ? 'on' : 'off')));
      // pass 24 (BUILD_BRIEF_PASS24 Part 3): the second switch, Property analysis (satellite image -> AI). It needs the second Maps key
      // (MAPS_SERVER_KEY): with maps_key_present false it is off and disabled, with the reason under it.
      const pa = el('input', { type: 'checkbox', role: 'switch', id: 'ai-property', checked: !!d.property_analysis && !!d.maps_key_present, disabled: !d.maps_key_present, 'aria-describedby': 'ai-property-note' });
      pa.addEventListener('change', () => save({ property_analysis: pa.checked }, x => 'Property analysis ' + (x.property_analysis ? 'on' : 'off')));
      const capBtn = btn('Save', () => {
        const t = cap.value.replace(/[$,\s]/g, ''), n = Number(t);
        if (t === '' || !isFinite(n) || n < 0 || n > 500) return fill(msg, el('p', { class: 'error', role: 'alert' }, 'Enter a monthly cap from $0 to $500.'));
        save({ monthly_cap_cents: Math.round(n * 100) }, x => 'Monthly cap ' + money(x.monthly_cap_cents));
      }, 'btn-ghost btn-sm', { id: 'ai-cap-save' });
      fill(box,
        el('label', { class: 'row between', for: 'ai-enabled' }, el('strong', {}, 'AI assistant'), on),
        !d.key_present ? el('p', { class: 'note small', id: 'ai-nokey' }, 'Add the API key in the script editor first.') : null,
        el('label', { class: 'row between', for: 'ai-property' }, el('strong', {}, 'Property analysis'), pa),
        el('p', { class: d.maps_key_present ? 'muted small' : 'note small', id: 'ai-property-note' }, d.maps_key_present ? 'Reads the satellite image of a property for the measurements card.' : 'Add the second Maps key first.'),
        el('div', { class: 'fld' }, el('label', { for: 'ai-cap' }, 'Monthly cap ($)'), el('div', { class: 'row', style: 'gap: 8px' }, cap, capBtn)),
        el('p', { id: 'ai-spend' }, 'Spent this month: ' + money(d.spend_cents || 0) + ' of ' + money(d.monthly_cap_cents || 0)),
        kv('Model', el('span', { id: 'ai-model' }, String(d.model || '—'))), msg);
    };
    A.call('getAiSettings', {}).then(r => { if (!r.ok) return fill(box, errBox(r.error)); draw(r.data); });
    return [el('h2', {}, 'AI assistant'), box];
  }

  /* Pass 24 (BUILD_BRIEF_PASS24 Part 2): Settings → Map positions. getGeoStatus {} -> {total, with_position, missing, suspect, failed, provider,
   * key_present, google_used_today}; "Find missing positions" = regeocode {scope:'missing', dry_run:true} -> {counts:{missing, suspect, failed,
   * will_try}, preview_id} -> one confirm naming the number -> regeocode {scope:'missing', dry_run:false, preview_id} (pass 25b T5) -> {counts, started:true}. Suspect positions get the
   * same with scope 'suspect'. Positions set on site or picked on the map are never overwritten (server rule). The counts load when the card
   * is opened (the Settings screen stays at 2 calls). */
  function geoBlock() {
    const box = el('div', { id: 'geo-box' }, el('p', { class: 'muted small' }, 'Loading…')), msg = el('div', { id: 'geo-msg', role: 'status', 'aria-live': 'polite' });
    const PROV = { google: 'Google (second Maps key)', nominatim: 'Free lookup (no Google key)' };
    const run = (scope, label, b) => async () => {
      b.disabled = true; fill(msg, el('p', { class: 'muted small' }, 'Counting…'));
      const dry = await A.call('regeocode', { scope, dry_run: true });
      if (!dry.ok) { b.disabled = false; return fill(msg, errBox(dry.error)); }
      const n = Number(dry.data.counts && dry.data.counts.will_try) || 0;
      if (!n) { b.disabled = false; return fill(msg, el('p', { class: 'small', id: 'geo-none' }, 'Nothing to look up: ' + (scope === 'suspect' ? 'no suspect positions.' : 'every property has a map position.'))); }
      if (!confirm(label + ': look up ' + n + ' propert' + (n === 1 ? 'y' : 'ies') + ' now?\n\nPositions set on site or picked on the map are kept.')) { b.disabled = false; return fill(msg); }
      // pass 25b (Codex 12-08g T5): the apply names the preview the person just confirmed (a newer preview, one over an hour old or one already
      // used -> dry_run_needed: say so, and count again on the next tap)
      const go = await A.call('regeocode', Object.assign({ scope, dry_run: false }, dry.data.preview_id ? { preview_id: dry.data.preview_id } : {}));
      b.disabled = false;
      if (!go.ok && go.error && go.error.code === 'dry_run_needed') return fill(msg, el('p', { class: 'note small', id: 'geo-recount', role: 'alert' }, 'The count changed or is too old (' + A.errText(go.error) + '). Tap again to count again; nothing was started.'));
      if (!go.ok) return fill(msg, errBox(go.error));
      // pass 24b (T5): the apply takes exactly the dry run's properties when it follows it within an hour; its own will_try is what started
      const m = go.data.counts && go.data.counts.will_try !== undefined ? Number(go.data.counts.will_try) || 0 : n;
      fill(msg, el('p', { class: 'small pos-ok', id: 'geo-started' }, 'Started: looking up ' + m + ' propert' + (m === 1 ? 'y' : 'ies') + '. The counts update as it finishes.'));
      load();
    };
    const load = async () => {
      const r = await A.call('getGeoStatus', {});
      if (!r.ok) return fill(box, errBox(r.error));
      const d = r.data, find = btn('Find missing positions', () => {}, 'btn-primary', { id: 'geo-find', disabled: !d.missing || undefined });
      find.addEventListener('click', run('missing', 'Find missing positions', find));
      const sus = d.suspect ? btn('Re-check ' + d.suspect + ' suspect position' + (d.suspect === 1 ? '' : 's'), () => {}, 'btn-ghost', { id: 'geo-suspect' }) : null;
      if (sus) sus.addEventListener('click', run('suspect', 'Re-check suspect positions', sus));
      fill(box, el('div', { id: 'geo-counts' },
        kv('On the map', el('strong', { id: 'geo-with' }, d.with_position + ' of ' + d.total)),
        kv('Missing', el('span', { id: 'geo-missing', class: d.missing ? 'error' : '' }, String(d.missing) + (d.failed ? ' (' + d.failed + ' not found last time)' : ''))),
        kv('Suspect', el('span', { id: 'geo-sus' }, String(d.suspect))),
        kv('Lookup', el('span', { id: 'geo-provider' }, (PROV[d.provider] || d.provider || '—') + (d.key_present ? ' · ' + (Number(d.google_used_today) || 0) + (d.google_daily_cap ? ' of ' + d.google_daily_cap : '') + ' Google lookups today' : ''))),
        !d.key_present ? el('p', { class: 'note small', id: 'geo-nokey' }, 'Add the second Maps key (MAPS_SERVER_KEY) for Google lookups; the free lookup misses most addresses.') : null),
        el('p', { class: 'muted small' }, 'Without a map position a stop gets no arrival prompt. On site, the property page or the crew\'s Route row sets it in one tap.'),
        el('div', { class: sus ? 'grid2' : '' }, find, sus));
    };
    const wrap = el('details', { id: 'geo-details', class: 'lazy', ontoggle: () => { if (wrap.open && !box.dataset.loaded) { box.dataset.loaded = '1'; load(); } } },
      el('summary', { id: 'geo-summary' }, 'Map positions (arrival prompt)'), box, msg);
    return [el('h2', {}, 'Map positions'), el('div', { class: 'card', id: 'geo-card' }, wrap)];
  }

  function drawSettings(r) {
    if (!r.ok) return screen('Settings', errBox(r.error));
    const props = r.data.script_properties || {}, b = r.data.billing || {}, test = b.stripe_mode === 'test';
    const toggle = (key, on, label) => btn(label + ': ' + (on ? 'ON' : 'off'), async () => {
      if (!confirm('Turn ' + key + ' ' + (on ? 'off' : 'ON') + ' (Stripe test mode)?')) return;
      const res = await A.call('setBillingSwitch', { key, value: !on });
      if (!res.ok) return toast(errMsg(res.error));
      toast(key + ' ' + (res.data[key === 'AUTO_SEND' ? 'auto_send' : 'billing_enabled'] ? 'on' : 'off')); settings();
    }, on ? 'btn-amber' : 'btn-ghost', { id: 'sw-' + key, 'aria-pressed': String(!!on) });
    const caps = b.caps || {}, poll = b.poll_stripe || {};
    if (U.setOutbound) U.setOutbound(r.data);   // pass 19
    // pass 19 (owner addition): the outbound guard, read-only here: only the owner flips it to live, on the server (no switch in the app)
    const om = r.data.outbound_mode, orc = Array.isArray(r.data.outbound_test_recipients) ? r.data.outbound_test_recipients : [];
    const outboundBlock = om === undefined ? null : [el('h2', { id: 'outbound-h' }, 'Client messages: test or live'),
      el('div', { class: 'card', id: 'outbound-mode', 'data-mode': String(om), 'aria-labelledby': 'outbound-h' },
        kv('Mode', om === 'test' ? 'Test: client emails and texts are blocked' : om === 'live' ? 'Live: client emails and texts go out' : String(om)),
        om === 'test' ? kv('Still delivered to', orc.length ? orc.join(', ') : 'nobody') : null,
        el('p', { class: 'muted small', id: 'outbound-note' }, 'Only the owner switches this to live, in the server settings. There is no switch in the app.'))];
    screen('Settings', el('p', { class: 'muted' }, 'Schema ' + r.data.schema_version + '.'), outboundBlock,
      // P4P pass: the Team section (team.js) lives here for the Owner (Office has a Team tab).
      el('h2', {}, 'Team'), el('div', { class: 'card', id: 'team-links' }, el('div', { class: 'grid2' },
        link('People', '#/team/people', 'btn btn-ghost'), link('Timesheets', '#/team/timesheets', 'btn btn-ghost'),
        link('P4P pay runs', '#/team/p4p', 'btn btn-ghost'), link('Equipment', '#/team/equipment', 'btn btn-ghost'), link('Activity (undo)', '#/activity', 'btn btn-ghost'))),
      el('h2', {}, 'Billing'), el('div', { class: 'card', id: 'billing-panel' },
        kv('Stripe mode', el('strong', { id: 'stripe-mode' }, test ? 'TEST' : 'LIVE')), kv('Key for this mode', b.key_present ? 'present' : 'not set'),
        kv('Ready', b.ready ? 'yes' : 'no (' + (b.ready_why || '?') + ')'), kv('BILLING_ENABLED', b.billing_enabled ? 'true' : 'false'), kv('AUTO_SEND', b.auto_send ? 'true' : 'false'),
        kv('Caps per send run', caps.max_invoices_per_run + ' invoices / ' + money(caps.max_cents_per_run)), kv('Hold over', money(caps.hold_over_cents) + ' or ' + caps.hold_usual_pct + '% of usual'),
        kv('Office approves up to', money(caps.office_approve_max_cents)), kv('CUTOVER_DATE', b.cutover_date || '(blank: live refused)'),
        kv('Last Stripe check', poll.last_ok ? fmtWhen(poll.last_ok) + ' · ' + poll.status : poll.status || 'never')),
      test ? el('div', { class: 'grid2' }, toggle('BILLING_ENABLED', b.billing_enabled, 'Billing'), toggle('AUTO_SEND', b.auto_send, 'Auto-send')) : null,
      el('p', { class: 'muted small', id: 'live-note' }, test ? 'These two switches work here in test mode only. In live mode they are changed in the WWH Data → Settings sheet (or the editor), never from the app.'
        : 'Live mode: billing switches are changed in the WWH Data → Settings sheet only.'),
      textingBlock(r.data.texting),
      U.noticeSettingsBlock ? U.noticeSettingsBlock() : null,   // pass 14 (notices.js): reminders, message templates, pricing
      isOwner() ? aiBlock() : null,   // pass 23b (architect add)
      isOwner() ? agentBlock() : null,   // pass 13
      sessionsBlock(),   // pass 16
      geoBlock(),   // pass 24
      // pass 29 (2): Season (lengthen / shorten recurring work) moved here from the Schedule header and the avatar menu; same screen, same tools
      U.officeScreens.season ? [el('h2', {}, 'Season'), el('div', { class: 'card', id: 'season-card' },
        el('p', { class: 'small' }, 'Lengthen or shorten recurring work (mowing, leaf cleanups) for a service, a crew or one client.'),
        el('a', { href: '#/season', class: 'btn btn-ghost', id: 'set-season' }, 'Open Season'))] : null,
      U.estBookingBlock ? U.estBookingBlock() : null,   // pass 26 (booking.js): loads when opened
      U.planSettingsBlock ? U.planSettingsBlock() : null,   // pass 29 (§4, §7, fieldops.js): plan counts, prepay discount, hybrid review date; loads when opened
      U.ybRefreshBlock ? U.ybRefreshBlock() : null,   // pass 26 (booking.js): Owner; no call until Dry run
      U.checklistSettingsBlock ? U.checklistSettingsBlock() : null,   // pass 25 (checklist.js): loads when opened
      shopBlock(r.data.shop || {}), marketingBlock(),
      isOwner() ? testDataBlock() : null,   // pass 28: Test data (seed / remove)
      U.propIntel ? U.propIntel.settingsBlock(r.data.property_intel) : null,
      U.chemExportBlock ? U.chemExportBlock() : null,   // pass 10
      perfBox(),
      el('h2', {}, 'Script properties'), el('div', { class: 'card' }, Object.keys(props).map(k => el('div', { class: 'kv' }, el('span', { class: 'muted' }, k), el('span', {}, props[k])))),
      el('h2', {}, 'Settings tab'), el('div', { class: 'card' }, (r.data.settings || []).map(s => el('div', { class: 'kv' }, el('span', { class: 'muted' }, s.key), el('span', {}, String(s.value)),
        s.note ? el('small', { class: 'muted' }, s.note) : null))));
  }

  Object.assign(U.officeScreens, {
    dashboard, schedule, today: args => schedule(['day'].concat(args)), visit: visitDetail, client: clientPage, property: propertyPage,
    estimates, estimate: estimateEditor, invoices, invoice: invoiceDetail, approvals, settings, recon
  });
})();

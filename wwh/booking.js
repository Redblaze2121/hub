/* booking.js — pass 26 (BUILD_BRIEF_PASS26 Part 2 + Part 1, Builder A): booking the estimator for a site visit in an open slot, the Settings
 * card for the booking rules, and the Settings card for the one final Yardbook refresh. Owner + Office only (the crew app never loads these).
 *   U.bookVisitSheet(o)   "Book site visit" on the client page, the inbox item and the estimate editor (and "Show open times" in the hand-entry
 *                         sheet). o = {client_id, client_name, property_id?, properties?, onBooked?}. The sheet opens straight on the next open times
 *                         (SPEC Pass 26 contracts 2): findOpenTimes {property_id, from, to (+6), limit: 12, duration_min?} -> {employee_id, employee_name,
 *                         duration_min, property_id, has_position, from, to, slots:[{start, end, date, time, drive_before_min, drive_after_min,
 *                         added_drive_min, before:{title, ends}|null, after:{title, starts}|null, day_count}], more, notes}. Big buttons grouped by
 *                         slot.date, labelled from slot.time (the ISO text as a fallback; never the browser's zone): "≈12 min drive after <previous
 *                         stop>"; the reply's first slot (least added driving) carries "Best fit". has_position false -> "No map position: drive time
 *                         is a rough guess". Duration and note fields (a duration change asks again); "More days" asks the window after the
 *                         reply's `to` and adds it below; pass 26b (Codex 12-09a V9): it stays until the 21-day limit (the next window would start
 *                         after today + 21, or the server says more_days: false), whatever `more` (more slots in this window) says. One tap books: bookSiteVisit {client_id, property_id, start,
 *                         duration_min, note?, slot_check: true} -> {visit, calendar_event, calendar, slot}. Error slot_taken -> "That time was just
 *                         taken. Here are the open times now." and the slots load again. Reply notes show quietly. Two taps from a client page.
 *                         Nothing is sent to the client (the confirmation stays a person's tap in Reminders).
 *   U.estBookingBlock()   Settings → Estimate booking (a details that loads when opened, so Settings stays at 2 calls): getEstimateBooking {} ->
 *                         {estimator_employee_id ('' = the Owner), estimator, hours, default_min, buffer_min, lead_hours, max_per_day, calendar_ids,
 *                         flat_drive_min, hours_error, calendars, employees}; hours_error shows under the hours; each calendar with readable / cannot
 *                         be read. Save sends the changed fields only: setEstimateBooking {...} -> the same shape (Owner).
 *   U.ybRefreshBlock()    Settings → Yardbook refresh (Owner only; no call until a tap): Dry run = importRefresh {dry_run: true} -> totals first, then
 *                         one collapsible row per tab (changed columns, sample ids, kept_list "Hub: X · Yardbook: Y · why", removed_list,
 *                         conflict_list, notes), client page links replaced, planned visits regenerated, warnings, the keep-list -> Apply (one confirm
 *                         with the numbers) = importRefresh {dry_run: false} -> "Done" with the backup id, or a paused run {done: false, started: true,
 *                         step} -> "Working… step <step>" and importRefresh {report: true} every 20 s until done.
 *                         Pass 26b (Codex 12-09a V3/V6): Apply sends the dry run's run_id ({dry_run: false, run_id}); the server applies exactly that
 *                         plan or refuses plan_stale ("run the dry run again"). The poll asks {report: true, run_id: <the apply's run_id>} and shows
 *                         Done ONLY on status apply_done (apply_failed -> the error + "Resume"; anything else -> still working). The dry report also
 *                         lists the Planned visits the apply will delete (tabs[Visits].will_delete, totals.visits_deleted) and the confirm says how many.
 * textContent only, never innerHTML with data. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, toast, errMsg, kv, openSheet, closeSheet, ymdAdd, dow } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const sel = (id, opts, value) => el('select', { id }, opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const today = () => U.me().today;
  const isOwner = () => !!U.me() && U.me().role === 'Owner';
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const WINDOW_DAYS = 7, LIMIT = 12, DURS = [30, 45, 60, 90, 120], AHEAD_DAYS = 21;   // pass 26b (V9): More days until today + 21

  /* ---------- times: the server sends its own wall clock with the offset (2026-12-09T09:00:00-06:00); show that wall time as is ---------- */
  const hm = iso => { const m = /T(\d{2}):(\d{2})/.exec(String(iso || '')); if (!m) return ''; const h = Number(m[1]); return (h % 12 || 12) + ':' + m[2] + ' ' + (h >= 12 ? 'PM' : 'AM'); };
  const ymdOf = iso => String(iso || '').slice(0, 10);
  const hm24 = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); if (!m) return ''; const h = Number(m[1]); return (h % 12 || 12) + ':' + m[2] + ' ' + (h >= 12 ? 'PM' : 'AM'); };
  const slotDay = s => (/^\d{4}-\d{2}-\d{2}$/.test(String(s.date || '')) ? s.date : ymdOf(s.start));   // Builder S: slot.date / slot.time (HH:mm) beside the ISO start
  const slotTime = s => hm24(s.time) || hm(s.start);
  const slotTime24 = s => (/^\d{1,2}:\d{2}$/.test(String(s.time || '')) ? String(s.time).padStart(5, '0') : ((/T(\d{2}:\d{2})/.exec(String(s.start || '')) || [])[1] || ''));
  const short = d => new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const dayName = d => (d === today() ? 'Today' : d === ymdAdd(today(), 1) ? 'Tomorrow · ' + dow(d) + ' ' + short(d) : dow(d) + ' ' + short(d));
  const minsOf = s => { const a = Date.parse(s.start), b = Date.parse(s.end); return isFinite(a) && isFinite(b) && b > a ? Math.round((b - a) / 60000) : 0; };
  function driveLine(s) {
    const b = Number(s.drive_before_min) || 0, a = Number(s.drive_after_min) || 0;
    const first = s.before && s.before.title ? '≈' + b + ' min drive after ' + s.before.title : b ? '≈' + b + ' min drive · first of the day' : 'First of the day';
    return first + (s.after && s.after.title ? ' · then ' + s.after.title + (s.after.starts ? ' at ' + hm(s.after.starts) : '') + (a ? ' (≈' + a + ' min)' : '') : '');
  }

  /* ======================= Book site visit (open slots) ======================= */
  async function bookVisitSheet(o) {
    o = Object.assign({}, o || {});
    await new Promise(r => setTimeout(r, 0));   // after the tap that opened it has passed the page's click-outside-closes-the-sheet handler
    const who = o.client_name ? ': ' + o.client_name : '';
    const manual = () => { if (U.siteVisitSheet) U.siteVisitSheet({ client_id: o.client_id, client_name: o.client_name, property_id: o.property_id, properties: o.properties }, o.onBooked); };
    const handBtn = () => (U.siteVisitSheet ? btn('Pick a time myself', manual, 'btn-ghost', { id: 'bk-manual' }) : null);
    if (!o.properties && !o.property_id) {   // the inbox item knows only the client: its properties first (usually from the saved getClient)
      openSheet('booking', 'form-sheet book-sheet', el('h2', {}, 'Book site visit' + who), el('p', { class: 'muted', id: 'bk-loading' }, 'Loading…'));
      const g = await A.fetchFor('getClient', { client_id: o.client_id });
      if (document.getElementById('sheet').dataset.kind !== 'booking') return;
      if (!g.ok) return openSheet('booking', 'form-sheet book-sheet', el('h2', {}, 'Book site visit' + who), errBox(g.error), btn('Close', closeSheet, 'btn-ghost', { id: 'bk-close' }));
      o.properties = g.data.properties || [];
      if (!o.client_name && g.data.client) o.client_name = g.data.client.display_name;
    }
    const props = o.properties || [];
    if (!o.property_id && !props.length) {
      return openSheet('booking', 'form-sheet book-sheet', el('h2', {}, 'Book site visit' + who),
        el('p', { class: 'note', id: 'bk-noprop' }, 'This client has no property yet, so there is no place to drive to. Add the property on the client page, or pick a time yourself.'),
        handBtn(), btn('Close', closeSheet, 'btn-ghost', { id: 'bk-close' }));
    }
    const prop = props.length > 1 ? sel('bk-prop', props.map(p => [p.property_id, (p.label ? p.label + ' · ' : '') + U.addr(p)]), o.property_id || props[0].property_id) : null;
    const pid = () => (prop ? prop.value : o.property_id || props[0].property_id);
    const dur = sel('bk-dur', [['', 'Usual']].concat(DURS.map(m => [String(m), m + ' min'])), o.duration_min ? String(o.duration_min) : '');
    const note = el('input', { id: 'bk-note', type: 'text', maxlength: '300', placeholder: 'e.g. back beds', autocomplete: 'off' });
    const who2 = el('p', { class: 'small bk-who', id: 'bk-who' });
    const status = el('div', { id: 'bk-status', 'aria-live': 'polite' }), days = el('div', { id: 'bk-days' }), notes = el('div', { id: 'bk-notes' });
    const more = btn('More days', () => load(false), 'btn-ghost', { id: 'bk-more', hidden: true });
    let win = null, seq = 0, got = [], noteSet = [], busy = false, first = '', hasMore = true, noPos = false, calBad = false;
    const lockAll = on => { busy = on; days.querySelectorAll('.slot-btn').forEach(b => { b.disabled = on; }); more.disabled = on; };

    // pass 29 (§8): "Pick another" from a web-form request: only the times inside the client's own windows (o.windows [{date, parts}])
    const inWin = s => !o.windows || U.inClientWindows(o.windows, slotDay(s), slotTime24(s));
    function draw() {
      const byDay = {};
      got.filter(inWin).forEach(s => { (byDay[slotDay(s)] = byDay[slotDay(s)] || []).push(s); });
      const ds = Object.keys(byDay).sort();
      fill(days, ds.length ? ds.map(d => {
        const list = byDay[d].sort((x, y) => String(x.start).localeCompare(String(y.start))), n = Number(list[0].day_count) || 0;
        return el('section', { class: 'slot-day', 'data-day': d },
          el('h3', { class: 'slot-dh' }, dayName(d), n ? el('span', { class: 'muted small' }, ' · ' + n + ' already booked') : null),
          el('div', { class: 'slot-grid' }, list.map(s => btn([el('span', { class: 'slot-t' }, slotTime(s), s.start === first ? el('span', { class: 'chip chip-started slot-best' }, 'Best fit') : null),
            el('span', { class: 'slot-d' }, driveLine(s))], () => book(s), 'btn-ghost slot-btn',
            { 'data-start': s.start, 'aria-label': 'Book ' + dayName(d) + ' at ' + slotTime(s) + '. ' + driveLine(s) }))));
      }) : el('p', { class: 'muted', id: 'bk-none' }, 'No open times ' + (o.windows ? 'inside the client\'s times ' : '') + (win ? 'through ' + dow(win.to) + ' ' + short(win.to) : 'yet') + '. Try More days or a shorter visit.'));
      fill(notes, noPos ? el('p', { class: 'note small', id: 'bk-nopos' }, 'No map position: drive time is a rough guess.') : null,
        noteSet.length ? el('ul', { class: 'plain muted small', id: 'bk-note-list' }, noteSet.map(t => el('li', {}, t))) : null);
      more.hidden = !win || !hasMore;
    }
    async function load(reset, said) {
      if (busy && !reset) return;
      const my = ++seq;
      if (reset) { win = null; got = []; noteSet = []; first = ''; hasMore = true; noPos = false; fill(days, el('p', { class: 'muted', id: 'bk-loading' }, 'Finding open times…')); more.hidden = true; }
      const from = win ? ymdAdd(win.to, 1) : today(), to = ymdAdd(from, WINDOW_DAYS - 1);
      const args = Object.assign({ property_id: pid(), from, to, limit: LIMIT }, dur.value ? { duration_min: Number(dur.value) } : {},
        o.windows ? { availability: { days: (Array.isArray(o.windows) ? o.windows : o.windows.days || []).map(w => ({ date: w.date, parts: w.parts })) } } : {});   // pass 29: only the client's windows
      more.disabled = true;
      fill(status, said ? el('p', { class: 'note small', id: 'bk-said', role: 'status' }, said) : null);
      const r = await A.call('findOpenTimes', args);
      if (my !== seq || !days.isConnected) return;
      more.disabled = false;
      if (!r.ok) { if (reset) fill(days); fill(status, isCalErr(r.error) ? calendarRefusal({ what: 'times', retry: () => load(true) }) : errBox(r.error), handBtn()); more.hidden = !win; return; }
      const d = r.data || {}, slots = Array.isArray(d.slots) ? d.slots : [];
      if (!got.length && slots.length) first = slots[0].start;   // the server lists the best fit first
      got = got.concat(slots.filter(s => !got.some(x => x.start === s.start)));
      (Array.isArray(d.notes) ? d.notes : []).forEach(t => { if (t && noteSet.indexOf(String(t)) < 0) noteSet.push(String(t)); });
      win = { from, to: /^\d{4}-\d{2}-\d{2}$/.test(String(d.to || '')) && d.to >= from ? d.to : to };   // the server may cut the window: the next one starts after its own to
      // pass 26b (V9): "More days" until the 21-day limit; `more` only says this window had more slots than the limit (a full week said false)
      hasMore = d.more_days !== false && ymdAdd(win.to, 1) <= ymdAdd(today(), AHEAD_DAYS);
      noPos = d.has_position === false;
      if (d.employee_name) fill(who2, 'Open times for ' + d.employee_name + '.');
      const used = Number(d.duration_min) || (slots.length ? minsOf(slots[0]) : 0);
      if (!dur.value && used) {   // show the length the server used (the estimate booking default)
        const m = String(used);
        if (![...dur.options].some(x => x.value === m)) dur.insertBefore(el('option', { value: m }, m + ' min'), dur.options[1] || null);
        dur.options[0].textContent = 'Usual (' + m + ' min)';
      }
      calBad = Array.isArray(d.calendar_unavailable) && d.calendar_unavailable.length > 0;   // pass 29 (26d): slots offered, but a calendar was not read
      draw();
      if (calBad) fill(status, el('p', { class: 'note small', id: 'bk-calbad', role: 'status' }, 'Couldn\'t read the calendar, so I can\'t be sure these times are free. ',
        btn('Retry', () => load(true), 'linkbtn', { id: 'bk-cal-retry' })));
      else if (reset && !said) fill(status);
    }
    async function book(s, anyway) {
      if (busy) return;
      // pass 29 (§8): "Pick another" on a web-form "Site visit to approve": the pick approves that item (acceptSuggestion overrides.start) instead
      if (o.onPick) { lockAll(true); const done = await o.onPick(s); lockAll(false); if (done) closeSheet(); return; }
      lockAll(true);
      fill(status, el('p', { class: 'muted small', id: 'bk-booking' }, 'Booking ' + dayName(slotDay(s)) + ' at ' + slotTime(s) + '…'));
      const m = Number(dur.value) || minsOf(s) || undefined;
      const r = await A.call('bookSiteVisit', Object.assign({ client_id: o.client_id, property_id: pid(), start: s.start, slot_check: true }, m ? { duration_min: m } : {},
        note.value.trim() ? { note: note.value.trim() } : {}, anyway ? { ignore_calendar: true } : {}));
      lockAll(false);
      if (!r.ok) {
        if (r.error && r.error.code === 'slot_taken') return load(true, 'That time was just taken. Here are the open times now.');
        if (isCalErr(r.error)) return fill(status, calendarRefusal({ retry: () => book(s), anyway: () => book(s, true) }));
        return fill(status, errBox(r.error));
      }
      closeSheet();
      const cal = r.data && (r.data.calendar_event === true || r.data.calendar === 'ok') ? ' · on the calendar' : r.data && r.data.calendar === 'calendar failed' ? ' · the calendar copy failed' : '';
      toast('Site visit booked: ' + dayName(slotDay(s)) + ' at ' + slotTime(s) + cal);
      if (o.onBooked) o.onBooked(r.data);
    }
    dur.addEventListener('change', () => load(true));
    if (prop) prop.addEventListener('change', () => load(true));
    openSheet('booking', 'form-sheet book-sheet', el('div', { class: 'row between bk-head' }, el('h2', {}, 'Book site visit' + who), btn('Close', closeSheet, 'btn-ghost btn-sm', { id: 'bk-close' })),
      prop ? field('Property', prop) : null,
      el('div', { class: 'grid2 bk-fields' }, field('How long', dur), field('Note (optional)', note)),
      who2, el('p', { class: 'muted small', id: 'bk-hint' }, 'Tap a time to book it. Drive times are from the stop before. Nothing is sent to the client.'),
      o.windows ? el('p', { class: 'note small', id: 'bk-windows' }, 'Only times when the client said they are free: ' + U.windowsText(o.windows)) : null,
      status, days, notes, more, handBtn());
    load(true);
  }

  /* ======================= Settings → Estimate booking ======================= */
  // Builder S (SPEC Pass 26 contracts 4): ranges as Booking.gs checks them
  const EB_NUM = [['default_min', 'Usual visit length (min)', 15, 480], ['buffer_min', 'Buffer between stops (min)', 0, 120],
    ['lead_hours', 'Earliest booking (hours from now)', 0, 336], ['max_per_day', 'Most site visits a day', 1, 20],
    ['flat_drive_min', 'Drive minutes when a property has no map position', 0, 180],
    // pass 29 (2): ESTIMATE_PREP_MIN / ESTIMATE_AGENT_APPROVAL_HOURS (the AI booking rules, pass 26c) on the same card
    ['prep_min', 'Getting-ready time before an AI-booked visit (min)', 0, 240], ['agent_approval_hours', 'AI bookings this close need a person\'s OK (hours)', 0, 336]];
  const EB_TIPS = { prep_min: 'An AI assistant books a site visit no sooner than this many minutes plus the drive there from now.',
    agent_approval_hours: 'An AI booking that starts within this many hours waits for a person to approve it, unless you or the office told it to book.' };
  const HOURS_RE = /^\s*(Sun|Mon|Tue|Wed|Thu|Fri|Sat)(-(Sun|Mon|Tue|Wed|Thu|Fri|Sat))?\s+([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d\s*$/;
  // calendars: [{id | calendar_id, name?, readable | ok, error?}] or plain ids; readable unknown -> no word
  const calRow = c => { const o = c && typeof c === 'object' ? c : { id: String(c) }, id = o.id || o.calendar_id || '', rd = o.readable !== undefined ? o.readable : o.ok;
    return el('li', { class: 'small', 'data-cal': id, 'data-readable': rd === undefined ? false : String(!!rd) }, (o.name && o.name !== id ? o.name + ' · ' : '') + id,
      rd === true ? el('span', { class: 'pos-ok' }, ' · readable') : rd === false ? el('span', { class: 'error' }, ' · cannot be read' + (o.error ? ' (' + o.error + ')' : '') + '; its events are not counted') : null); };
  function estBookingBlock() {
    const box = el('div', { id: 'eb-box' }, el('p', { class: 'muted small' }, 'Loading…'));
    const draw = d => {
      const emps = Array.isArray(d.employees) ? d.employees.filter(e => e.active !== false) : [], cur = d.estimator_employee_id || '';
      const est = sel('eb-est', [['', 'The Owner (default)']].concat(emps.map(e => [e.employee_id, e.name + (e.role ? ' (' + e.role + ')' : '')]),
        cur && !emps.some(e => e.employee_id === cur) ? [[cur, (d.estimator && d.estimator.name) || cur]] : []), cur);
      const hours = el('input', { id: 'eb-hours', type: 'text', value: d.hours || '', placeholder: 'Mon-Fri 08:00-17:00', autocomplete: 'off', 'aria-describedby': 'eb-hours-hint' });
      const cals = el('input', { id: 'eb-cals', type: 'text', value: Array.isArray(d.calendar_ids) ? d.calendar_ids.join(', ') : d.calendar_ids || '', placeholder: 'name@gmail.com, …', autocomplete: 'off' });
      const nums = EB_NUM.map(([k, , lo, hi]) => el('input', { id: 'eb-' + k.replace(/_/g, '-'), type: 'number', inputmode: 'numeric', min: String(lo), max: String(hi), step: '1', value: d[k] === undefined || d[k] === null ? '' : String(d[k]) }));
      const msg = el('div', { id: 'eb-msg', 'aria-live': 'polite' }), calList = Array.isArray(d.calendars) ? d.calendars : [];
      const calStr = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean).join(', ');
      const save = btn('Save', async () => {
        const bad = (m, f) => { if (f) f.focus(); fill(msg, el('p', { class: 'error', role: 'alert' }, m)); };
        const h = hours.value.trim();
        if (!h || !h.split(',').every(x => HOURS_RE.test(x))) return bad('Hours: like "Mon-Fri 08:00-17:00" (more groups separated by commas).', hours);
        const args = {};
        if (String(est.value) !== String(cur)) args.estimator_employee_id = est.value;
        if (h !== String(d.hours || '')) args.hours = h;
        if (calStr(cals.value) !== calStr(Array.isArray(d.calendar_ids) ? d.calendar_ids.join(',') : d.calendar_ids)) args.calendar_ids = calStr(cals.value);
        for (let i = 0; i < EB_NUM.length; i++) {
          const [k, label, lo, hi] = EB_NUM[i], v = nums[i].value.trim(), n = Number(v);
          if (v === '' && (d[k] === undefined || d[k] === null || d[k] === '')) continue;   // a field this server does not have
          if (v === '' || !Number.isInteger(n) || n < lo || n > hi) return bad(label + ': a whole number from ' + lo + ' to ' + hi + '.', nums[i]);
          if (n !== Number(d[k])) args[k] = n;
        }
        if (!Object.keys(args).length) return fill(msg, el('p', { class: 'muted small', id: 'eb-same' }, 'Nothing changed.'));
        save.disabled = true;
        const r = await A.call('setEstimateBooking', args);
        save.disabled = false;
        if (!r.ok) return fill(msg, errBox(r.error));
        draw(r.data); toast('Estimate booking saved');
      }, 'btn-primary', { id: 'eb-save', hidden: !isOwner() || undefined });
      fill(box, field('Who does estimates', est), field('Hours for site visits', hours),
        d.hours_error ? el('p', { class: 'error small', id: 'eb-hours-error', role: 'alert' }, String(d.hours_error)) : null,
        el('p', { class: 'muted small', id: 'eb-hours-hint' }, 'Days and hours, e.g. Mon-Fri 08:00-17:00 or Mon-Fri 08:00-17:00, Sat 09:00-12:00.'),
        el('div', { class: 'grid2 eb-nums' }, EB_NUM.slice(0, 4).map(([, label], i) => field(label, nums[i]))), field(EB_NUM[4][1], nums[4]),
        el('h3', { class: 'eb-ai-h' }, 'AI bookings'),
        el('div', { class: 'grid2 eb-nums', id: 'eb-ai' }, EB_NUM.slice(5).map(([k, label], j) => { const f = field(label, nums[5 + j]); U.tip(f.querySelector('label'), EB_TIPS[k]); U.tip(nums[5 + j], EB_TIPS[k]); return f; })),
        field('Calendars to check (besides the business calendar)', cals),
        calList.length ? el('ul', { class: 'plain', id: 'eb-cal-list' }, calList.map(calRow)) : null,
        el('p', { class: 'muted small' }, 'Open times skip that person\'s visits, site visits and calendar events, and leave room to drive between stops.'), msg, save);
    };
    const wrap = el('details', { id: 'eb-details', class: 'lazy', ontoggle: async () => {
      if (!wrap.open || box.dataset.loaded) return;
      box.dataset.loaded = '1';
      const r = await A.call('getEstimateBooking', {});
      if (!r.ok) { delete box.dataset.loaded; return fill(box, errBox(r.error)); }
      draw(r.data);
    } }, el('summary', { id: 'eb-summary' }, 'Hours, length, buffer, calendars'), box);
    return [el('h2', {}, 'Estimate booking'), el('div', { class: 'card', id: 'eb-card' }, wrap)];
  }

  /* ======================= Settings → Yardbook refresh (Owner) ======================= */
  // Builder S (SPEC Pass 26 contracts 1): totals {new, changed, unchanged, removed, conflicts, kept_hub_edits}; per tab the same + top_columns,
  // samples, removed_list, conflict_list, kept_list [{id, column, hub, yardbook, why}], notes. A paused apply {done:false, started:true, step} is
  // followed with importRefresh {report: true} every 20 s until done.
  const num = x => Number(x) || 0;
  const pick = (o, ...ks) => { for (const k of ks) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return num(o[k]); return 0; };
  const tabT = x => ({ new: pick(x, 'new'), changed: pick(x, 'changed'), unchanged: pick(x, 'unchanged'), removed: pick(x, 'removed', 'gone'), conflicts: pick(x, 'conflicts'), kept: pick(x, 'kept_hub_edits', 'kept') });
  function totals(d) {
    const t = d && d.totals;
    if (t && typeof t === 'object') return { new: pick(t, 'new'), changed: pick(t, 'changed'), unchanged: pick(t, 'unchanged'), removed: pick(t, 'removed', 'gone'), conflicts: pick(t, 'conflicts'), kept: pick(t, 'kept_hub_edits', 'kept') };
    return ((d && d.tabs) || []).reduce((a, x) => { const y = tabT(x); Object.keys(y).forEach(k => { a[k] = (a[k] || 0) + y[k]; }); return a; }, { new: 0, changed: 0, unchanged: 0, removed: 0, conflicts: 0, kept: 0 });
  }
  const sumText = t => [t.new + ' new', t.changed + ' changed', t.removed + ' no longer in Yardbook', t.kept + ' Hub edits kept'].concat(t.conflicts ? [t.conflicts + ' to check'] : []).join(' · ');
  const show = v => (v === undefined || v === null || v === '' ? '(blank)' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const keepText = k => (k && typeof k === 'object' ? [k.tab, k.column || k.name || k.field].filter(Boolean).join('.') + (k.why ? ' (' + k.why + ')' : '') : String(k));
  function tabRow(x, id) {
    const y = tabT(x), cols = x.top_columns || [], samples = x.samples || [], kept = x.kept_list || [], rem = x.removed_list || [], con = x.conflict_list || [], notes = x.notes || [];
    const line = [y.new + ' new', y.changed + ' changed', y.removed + ' gone', y.kept + ' kept'].concat(y.conflicts ? [y.conflicts + ' to check'] : []).join(' · ') + ' · ' + y.unchanged + ' same';
    const busy = y.new + y.changed + y.removed + y.kept + y.conflicts > 0;
    return el('details', { class: 'yb-tab' + (busy ? ' yb-busy' : ''), 'data-tab': x.tab, id: id + '-tab-' + x.tab },
      el('summary', {}, el('strong', {}, x.tab), el('span', { class: 'small yb-tab-line' }, ' ' + line)),
      el('div', { class: 'yb-tab-body small' },
        cols.length ? el('p', { class: 'yb-cols' }, 'Changed columns: ' + cols.map(c => (c.name || c.column) + ' (' + num(c.count) + ')').join(', ')) : null,
        samples.length ? el('p', { class: 'muted yb-samples' }, 'e.g. ' + samples.slice(0, 10).join(', ')) : null,
        kept.length ? [el('p', {}, el('strong', {}, 'Hub edits kept')), el('ul', { class: 'plain yb-kept' }, kept.map(k => el('li', { 'data-id': k.id },
          el('strong', {}, (k.id || '') + (k.column ? ' · ' + k.column : '')), el('div', {}, 'Hub: ' + show(k.hub) + ' · Yardbook: ' + show(k.yardbook) + (k.why ? ' · ' + k.why : '')))))] : null,
        rem.length ? [el('p', {}, el('strong', {}, 'No longer in Yardbook (listed, not deleted)')), el('ul', { class: 'plain yb-removed' }, rem.map(r => el('li', {}, [r.id, r.label || r.title, r.action].filter(Boolean).join(' · '))))] : null,
        con.length ? [el('p', {}, el('strong', {}, 'To check')), el('ul', { class: 'plain yb-conflicts' }, con.map(r => el('li', {}, [r.id || r.key, r.why].filter(Boolean).join(' · '))))] : null,
        num(x.emails_changed) ? el('p', {}, num(x.emails_changed) + ' email' + (num(x.emails_changed) === 1 ? '' : 's') + ' changed') : null,
        num(x.rules_ended) ? el('p', {}, num(x.rules_ended) + ' recurring rule' + (num(x.rules_ended) === 1 ? '' : 's') + ' ended') : null,
        notes.length ? el('ul', { class: 'plain muted' }, notes.map(n => el('li', {}, String(n)))) : null,
        !busy && !cols.length ? el('p', { class: 'muted' }, 'Nothing changes here.') : null));
  }
  const willDelete = d => { const v = (Array.isArray(d && d.tabs) ? d.tabs : []).find(x => x && x.tab === 'Visits'); return v && Array.isArray(v.will_delete) ? v.will_delete : []; };
  const delCount = d => (d && d.will_delete_total !== undefined ? num(d.will_delete_total) : d && d.totals && d.totals.visits_deleted !== undefined ? num(d.totals.visits_deleted) : willDelete(d).length);
  const delRow = v => el('li', { 'data-id': v.visit_id }, [v.date, v.client, v.title, v.visit_id].filter(Boolean).join(' · '));
  /* pass 26c: the complete delete list. The dry run carries the first page (100); "Show all N" pages importRefresh {report: true, run_id, list:
   * 'will_delete', offset, limit: 500} until next_offset is null, so every visit that will be deleted can be read before Apply. */
  function delPager(d, ul, id) {
    const total = delCount(d), have = () => ul.children.length;
    if (!d.run_id || have() >= total) return null;
    const b = btn('Show all ' + total, async () => {
      b.disabled = true;
      let off = have();
      while (off !== null && off < total) {
        b.textContent = 'Loading… ' + have() + ' of ' + total;
        const r = await A.call('importRefresh', { report: true, run_id: d.run_id, list: 'will_delete', offset: off, limit: 500 });
        if (!r.ok) { b.disabled = false; b.textContent = 'Show all ' + total; return toast(errMsg(r.error)); }
        (r.data.items || []).forEach(v => ul.append(delRow(v)));
        off = r.data.next_offset === null || r.data.next_offset === undefined ? null : Number(r.data.next_offset);
      }
      b.remove();
      const said = document.getElementById(id + '-del-count'); if (said) said.textContent = 'All ' + have() + ' listed.';
    }, 'btn-ghost btn-sm', { id: id + '-del-more' });
    return b;
  }
  // pass 26c: "2026 visits by month: in the file / in the plan" (year_check), months the plan has fewer than the file marked
  function yearTable(yc, id) {
    if (!yc || !Array.isArray(yc.months) || !yc.months.length) return null;
    const short = {}; (yc.short || []).forEach(x => { short[x.month] = 1; });
    const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], mm = m => M[Number(String(m).slice(5, 7)) - 1] || m;
    return el('div', { id: id + '-year' }, el('h3', {}, (yc.year || '') + ' visits by month: in the file / in the plan / in the Hub now'),
      el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id: id + '-year-tbl' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Month'), el('th', { scope: 'col', class: 'num' }, 'In the file'), el('th', { scope: 'col', class: 'num' }, 'In the plan'),
          el('th', { scope: 'col', class: 'num' }, 'In the Hub now'))),
        el('tbody', {}, yc.months.map(x => el('tr', { class: short[x.month] ? 'low' : false, 'data-month': x.month }, el('td', {}, mm(x.month)), el('td', { class: 'num' }, String(num(x.file))),
          el('td', { class: 'num' }, String(num(x.plan_yardbook !== undefined ? x.plan_yardbook : x.plan_all)) + (short[x.month] ? ' ⚠' : '')), el('td', { class: 'num' }, x.hub_now === undefined ? '' : String(num(x.hub_now)))))),
        el('tfoot', {}, el('tr', {}, el('td', {}, 'Total'), el('td', { class: 'num' }, String(num(yc.file_total))), el('td', { class: 'num' }, String(num(yc.plan_yardbook_total !== undefined ? yc.plan_yardbook_total : yc.plan_all_total))),
          el('td', { class: 'num' }, yc.hub_now_total === undefined ? '' : String(num(yc.hub_now_total))))))),
      yc.note ? el('p', { class: 'small' + (yc.complete === false ? ' note' : ' muted'), id: id + '-year-note' }, String(yc.note)) : null);
  }
  // live fix 12-09: the plan's operations per tab (plan.by_tab {Tab: {insert, update, delete, rotate, sort}}) and the rules that end (rules_ending,
  // the first page; the full list pages with importRefresh {report: true, run_id, list: 'rules_ending'})
  const OPS = [['insert', 'Add'], ['update', 'Change'], ['delete', 'Delete'], ['rotate', 'New page link'], ['sort', 'Re-sort']];
  function opsTable(d, id) {
    const bt = (d.plan && d.plan.by_tab) || (d.counts && d.counts.by_tab) || null;
    if (!bt || typeof bt !== 'object' || !Object.keys(bt).length) return null;
    const cols = OPS.filter(([k]) => Object.keys(bt).some(tb => num((bt[tb] || {})[k])));
    return el('div', { id: id + '-ops' }, el('h3', {}, 'Planned changes per tab'), el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id: id + '-ops-tbl' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Tab'), cols.map(([, w]) => el('th', { scope: 'col', class: 'num' }, w)))),
      el('tbody', {}, Object.keys(bt).map(tb => el('tr', { 'data-tab': tb }, el('td', {}, tb), cols.map(([k]) => el('td', { class: 'num' }, String(num((bt[tb] || {})[k]))))))))));
  }
  function rulesEnding(d, id) {
    const re = Array.isArray(d.rules_ending) ? d.rules_ending : [], n = num(d.rules_ending_total) || re.length;
    if (!re.length) return null;
    const row = x => el('li', { 'data-rule': x.rule_id || '' }, [x.title, x.client || x.client_name || x.client_id, x.from ? 'ends from ' + x.from : '', x.why].filter(Boolean).join(' · '));
    const ul = el('ul', { class: 'plain small', id: id + '-re-list' }, re.map(row));
    let off = re.length;
    const more = n > re.length && d.run_id ? btn('Show more', async () => {
      more.disabled = true;
      const r = await A.call('importRefresh', { report: true, run_id: d.run_id, list: 'rules_ending', offset: off, limit: 500 });
      more.disabled = false;
      if (!r.ok) return toast(errMsg(r.error));
      (r.data.items || []).forEach(x => ul.append(row(x))); off += (r.data.items || []).length;
      if (r.data.next_offset === null || r.data.next_offset === undefined) more.remove();
    }, 'btn-ghost btn-sm', { id: id + '-re-more' }) : null;
    return el('details', { id: id + '-re' }, el('summary', {}, el('strong', {}, plural(n, 'recurring rule') + ' end'), ' (Yardbook no longer has them)'), ul, more);
  }
  function report(d, id) {
    const tabs = Array.isArray(d.tabs) ? d.tabs : [], t = totals(d), keep = Array.isArray(d.keep_list) ? d.keep_list : [], warns = Array.isArray(d.warnings) ? d.warnings : [];
    const wd = willDelete(d), nDel = delCount(d);
    const links = pick(d, 'portal_links_replaced', 'links_replaced'), backup = d.backup_file_id || (d.header && d.header.backup) || '', rg = d.regenerate || null;
    const delUl = el('ul', { class: 'plain small', id: id + '-del-list' }, wd.map(delRow));
    return el('div', { id, class: 'yb-report' },
      // pass 26c: the plain promise first
      el('p', { class: 'note', id: id + '-notice' }, /^Nothing will be emailed, texted or charged/.test(String(d.notice || '')) ? String(d.notice) : 'Nothing will be emailed, texted or charged.'),
      el('p', { id: id + '-sum' }, el('strong', {}, sumText(t)), ' · ' + t.unchanged + ' the same'),
      backup ? kv('Backup of the data sheet', el('span', { id: id + '-backup' }, String(backup))) : el('p', { class: 'muted small' }, 'A full backup of the data sheet is taken before anything is applied.'),
      d.header && d.header.last_import_stamp ? kv('Last import', isFinite(Date.parse(d.header.last_import_stamp)) ? U.fmtWhen(d.header.last_import_stamp) : String(d.header.last_import_stamp)) : null,
      el('div', { id: id + '-tabs' }, tabs.map(x => tabRow(x, id))),
      // pass 29 (26d): what the apply leaves for a person afterwards (address changed -> map check; new properties -> geocoding)
      Array.isArray(d.after_refresh) && d.after_refresh.some(x => x && x.text) ? el('div', { class: 'note small', id: id + '-after' }, el('strong', {}, 'After the refresh:'),
        el('ul', { class: 'plain' }, d.after_refresh.filter(x => x && x.text).map(x => el('li', { 'data-after': x.kind || '' }, String(x.text))))) : null,
      links ? el('p', { class: 'small', id: id + '-links' }, plural(links, 'client page link') + ' replaced: the email changed in Yardbook (the new link goes with the next invoice email).') : null,
      nDel || wd.length ? el('details', { id: id + '-del', class: 'yb-del' }, el('summary', {}, el('strong', {}, plural(nDel, 'planned visit') + (d.dry_run === false ? ' deleted' : ' will be deleted')),
        ' (they no longer fit their rule)'), el('p', { class: 'muted small', id: id + '-del-count' }, wd.length < nDel ? 'Showing ' + wd.length + ' of ' + nDel + '.' : 'All ' + nDel + ' listed.'), delUl, delPager(d, delUl, id)) : null,
      yearTable(d.year_check, id),
      opsTable(d, id), rulesEnding(d, id),
      t.kept ? el('p', { class: 'small', id: id + '-kept-n' }, plural(t.kept, 'Hub edit') + ' kept (the Hub value stays).') : null,
      rg && typeof rg === 'object' && (num(rg.rules) || num(rg.inserted) || num(rg.updated)) ? el('p', { class: 'small', id: id + '-regen' }, 'Planned visits: ' + num(rg.inserted) + ' added, ' + num(rg.updated) + ' changed, ' + num(rg.removed_planned) + ' removed for ' + plural(num(rg.rules), 'changed rule') + '; ' + num(rg.held_protected) + ' done or hand-edited kept.') : null,
      warns.length ? el('ul', { class: 'plain', id: id + '-warn' }, warns.map(w => el('li', { class: 'note small' }, String(w)))) : null,
      el('p', { class: 'muted small' }, 'Rows no longer in Yardbook are listed, never deleted. Hub edits kept: changed in the Hub by a person after the first import; the Hub value stays.'),
      keep.length ? el('details', { id: id + '-keep' }, el('summary', {}, 'Never overwritten (' + keep.length + ' Hub-only fields)'), el('ul', { class: 'plain small' }, keep.map(k => el('li', {}, keepText(k))))) : null);
  }
  const ybPollMs = () => Number(window.WWH_YB_POLL_MS) || 20000;   // a test shortens it
  const ybReportPollMs = () => Number(window.WWH_YB_REPORT_POLL_MS) || 15000;   // live fix 12-09: after a lost dry-run reply (a test shortens it)
  function ybRefreshBlock() {
    if (!isOwner()) return null;
    const out = el('div', { id: 'yb-out', 'aria-live': 'polite' }), res = el('div', { id: 'yb-result', 'aria-live': 'polite' });
    let last = null, timer = null;
    /* Live fix 12-09: a dry run takes ~2 minutes on live data. While it runs: an elapsed-seconds counter (and api.js's "Still working…" when the
     * server answers busy). If the call still ends in a timeout / network error, the run usually finished on the server anyway: ask
     * importRefresh {report:true} every 15 s for up to 5 minutes and show the first dry run newer than the tap. */
    let tick = null;
    const stopTick = () => { clearInterval(tick); tick = null; };
    const waitLine = (what, t0) => {
      const p = el('p', { class: 'muted small', id: 'yb-reading', role: 'status' }, what, ' ', el('span', { id: 'yb-elapsed' }, '0 s'), el('span', { id: 'yb-still' }));
      stopTick(); tick = setInterval(() => { const n = document.getElementById('yb-elapsed'); if (!n || !n.isConnected) return stopTick(); n.textContent = Math.round((Date.now() - t0) / 1000) + ' s'; }, 1000);
      return p;
    };
    window.addEventListener('wwh:longwait', e => { const d = (e && e.detail) || {}, n = document.getElementById('yb-still'); if (n && d.fn === 'importRefresh') n.textContent = d.done ? '' : ' · Still working… (this can take a few minutes)'; });
    /** A dry report on screen: whose, from when, valid until when; Apply only for the person who ran it and before it expires. */
    function showDry(d, fresh) {
      last = d || {};
      const t = totals(last), any = t.new + t.changed + t.removed > 0 || pick(last, 'portal_links_replaced', 'links_replaced') > 0;
      const meE = String((U.me() && U.me().email) || '').toLowerCase(), mine = !last.actor || String(last.actor).toLowerCase() === meE;
      const exp = Date.parse(last.expires_at || ''), live = !isFinite(exp) || exp > Date.now();
      const when = x => (isFinite(Date.parse(x || '')) ? U.fmtWhen(x) : '');
      const head = last.finished || last.expires_at ? el('p', { class: 'small', id: 'yb-dry-when' }, 'Dry run from ' + (when(last.finished || last.started_at) || '—') + ' — valid until ' + (when(last.expires_at) || '—') +
        (!mine && last.actor ? ' · run by ' + last.actor : '')) : null;
      const canApply = mine && live;
      fill(out, head, report(last, 'yb-dry'),
        !canApply ? el('p', { class: 'note small', id: 'yb-readonly' }, (live ? 'This dry run was made by someone else. ' : 'This dry run has expired. ') + 'Run a new dry run to apply.')
          : any ? btn('Apply the refresh…', apply, 'btn-amber', { id: 'yb-apply' }) : el('p', { class: 'small', id: 'yb-nothing' }, 'Nothing to apply: the Hub matches the Yardbook files.'));
      if (fresh === false && !canApply) last = null;
    }
    async function pollReport(t0) {
      const until = Date.now() + 5 * 60e3;
      fill(out, waitLine('The dry run is taking long; checking for its report…', t0));
      while (Date.now() < until) {
        await new Promise(r => setTimeout(r, ybReportPollMs()));
        if (!out.isConnected) return stopTick();
        const r = await A.call('importRefresh', { report: true });
        const d = r.ok ? r.data || {} : null;
        if (d && d.status === 'dry_done' && Date.parse(d.finished || '') >= t0 - 5000) { stopTick(); return showDry(d, true); }
      }
      stopTick();
      fill(out, el('p', { class: 'error', role: 'alert', id: 'yb-lost' }, 'No report came back in 5 minutes. Open "Last dry run" in a minute, or run the dry run again.'));
    }
    const dry = btn('Dry run (changes nothing)', async () => {
      clearTimeout(timer);
      const t0 = Date.now();
      dry.disabled = true; fill(res); fill(out, waitLine('Reading the Yardbook files… (this can take a few minutes)', t0));
      const r = await A.call('importRefresh', { dry_run: true });
      dry.disabled = false;
      if (!r.ok) {
        if (r.error && (r.error.code === 'network' || r.error.code === 'busy' || /timed out/.test(String(r.error.message || '')))) return pollReport(t0);
        stopTick(); return fill(out, errBox(r.error));
      }
      stopTick();
      showDry(r.data || {}, true);
    }, 'btn-primary', { id: 'yb-dry' });
    // the last dry run (one call, only when opened): its report with its validity; Apply when it is still valid and yours
    const lastBox = el('div', { id: 'yb-last-box' });
    const lastWrap = el('details', { id: 'yb-last', class: 'lazy', ontoggle: async () => {
      if (!lastWrap.open || lastWrap.dataset.loaded) return;
      lastWrap.dataset.loaded = '1';
      fill(lastBox, el('p', { class: 'muted small' }, 'Loading…'));
      const r = await A.call('importRefresh', { report: true });
      delete lastWrap.dataset.loaded;
      if (!r.ok) return fill(lastBox, errBox(r.error));
      const d = r.data || {};
      fill(lastBox);
      if (d.status === 'dry_done') { lastWrap.open = false; return showDry(d, false); }
      if (d.status === 'none' || d.none) return fill(lastBox, el('p', { class: 'muted small', id: 'yb-last-none' }, 'No dry run yet.'));
      fill(lastBox, el('p', { class: 'muted small', id: 'yb-last-other' }, 'The newest run is an apply (' + (d.status || '') + '). Its result shows below.'));
      settle(d, d.backup_file_id || '');
    } }, el('summary', { id: 'yb-last-sum' }, 'Last dry run'), lastBox);
    function drawDone(d) {
      const at = (d.applied && d.applied.totals) || null;   // pass 29 (26d): what was written comes from this run's receipts
      fill(res, el('p', { class: 'small pos-ok', id: 'yb-state', 'data-state': 'done' }, 'Done: the Hub now has Yardbook\'s rows. Double entry from here on.'),
        at ? el('p', { class: 'small', id: 'yb-receipts' }, (Number(at.receipts) || 0).toLocaleString('en-US') + ' changes written and checked off one by one (' +
          [[at.inserted, 'added'], [at.updated, 'updated'], [at.deleted, 'removed'], [at.rotated, 'client page links replaced']].filter(x => Number(x[0])).map(x => x[0] + ' ' + x[1]).join(', ') + ')' +
          (Number(at.recovered) ? '. ' + at.recovered + ' were written by an earlier try that was cut off, and are counted once.' : '.')) : null,
        d.backup_file_id || (d.header && d.header.backup) ? kv('Backup of the data sheet', el('span', { id: 'yb-backup' }, String(d.backup_file_id || d.header.backup))) : null,
        Array.isArray(d.tabs) ? report(d, 'yb-done') : null,
        btn('Check again (dry run)', () => dry.click(), 'btn-ghost', { id: 'yb-again' }));
    }
    // pass 29 (26d): progress = this run's receipts (one per finished operation) out of the plan's operations; the cursor is only a hint
    function progressOf(d) {
      const ops = Number(d.ops) || 0, done = Math.min(ops, Number(d.receipts) || 0);
      if (!ops) return null;
      return el('div', { class: 'yb-prog', id: 'yb-progress' }, el('progress', { max: String(ops), value: String(done), 'aria-labelledby': 'yb-prog-l' }),
        el('span', { class: 'small', id: 'yb-prog-l' }, done.toLocaleString('en-US') + ' of ' + ops.toLocaleString('en-US') + ' changes done (' + Math.floor(done * 100 / ops) + '%)'));
    }
    function drawRunning(d, backup) {
      fill(res, el('p', { class: 'note', id: 'yb-state', 'data-state': 'running', role: 'status' }, 'Working… step ' + (d.step || '—') + '. It goes on by itself in chunks; this updates every 20 seconds.'),
        progressOf(d),
        backup ? kv('Backup of the data sheet', el('span', { id: 'yb-backup' }, String(backup))) : null,
        d.note ? el('p', { class: 'muted small', id: 'yb-note' }, String(d.note)) : null);
    }
    // pass 26b (V3): the apply stopped (a failed backup, a changed file, a crash): its error, and Resume = apply the same dry run again (its saved plan)
    function drawFailed(d, backup) {
      fill(res, el('p', { class: 'error', id: 'yb-state', 'data-state': 'failed', role: 'alert' }, 'The refresh stopped at step ' + (d.step || '—') + ': ' + String(d.error || 'unknown error')),
        progressOf(d),
        backup ? kv('Backup of the data sheet', el('span', { id: 'yb-backup' }, String(backup))) : null,
        el('p', { class: 'muted small' }, String(d.note || 'Resume continues from the saved plan; nothing is done twice.')),
        d.dry_run_id ? btn('Resume', () => apply(null, d.dry_run_id), 'btn-amber', { id: 'yb-resume' }) : null);
    }
    // pass 29 (26d drift why texts, prefix "<tab> <id>: " dropped): plain words for the cases a person would not guess
    function driftWords(dr) {
      const pre = /^(\w+) (\S+): /.exec(String(dr.why || '')), tab = dr.tab || (pre ? pre[1] : '');
      const w = String(dr.why || '').replace(/^\S+ \S+: /, ''), row = tab ? ({ Clients: 'client', Properties: 'property', Visits: 'visit', Invoices: 'invoice', RecurringRules: 'recurring rule' }[tab] || 'row') : 'row';
      if (/to the planned values, but not by this run/.test(w)) return 'someone already changed this ' + row + ' to the same value the refresh was going to write, by hand. The refresh does not guess that it was the same change';
      if (/disappeared during the refresh/.test(w)) return 'this ' + row + ' disappeared while the refresh was running, and not because of the refresh';
      if (/already gone, not by this run/.test(w)) return 'this ' + row + ' was going to be removed, but it is already gone (someone removed it after the dry run)';
      if (/^the row is gone/.test(w)) return 'this ' + row + ' was going to be updated, but it was removed after the dry run';
      if (/exists now .*not written by this run/.test(w)) return 'a ' + row + ' the refresh was going to add is already there (added after the dry run)';
      if (/client page link was replaced/.test(w)) return 'the client page link was replaced after the dry run';
      if (/the client is gone/.test(w)) return 'the client was removed after the dry run';
      return dr.why || '';
    }
    // pass 26c: the apply stopped because the Hub changed after the dry run (status 'drift'): what changed, in plain words; no Resume
    function drawDrift(x) {
      // the apply's own reply is an error envelope (plan_stale, changed ['drift']) whose message carries the why; a status / report reply has drift {…}
      const m0 = /changed since the dry run: (.+?)\.? Run a new dry run/.exec(String((x && x.message) || ''));
      const dr = (x && x.drift) || (m0 ? { why: m0[1] } : {}), cols = (dr.columns || []).map(c => (c.column || '') + ': was "' + show(c.planned_on) + '", now "' + show(c.now) + '"').join('; ');
      const why = driftWords(dr), what = [why, why === dr.why ? cols : '', dr.tab && dr.id ? '(' + dr.tab + ' ' + dr.id + ')' : ''].filter(Boolean).join(' ') || String((x && x.message) || 'a row the plan changes');
      const more = Number(dr.drifted_ops) > 1 ? ' ' + (Number(dr.drifted_ops) - 1) + ' more planned change' + (Number(dr.drifted_ops) === 2 ? '' : 's') + ' also no longer match.' : '';
      const review = dr.review === true || /needs review|already gone, not by this run/.test(String(dr.why || ''));   // pass 26e: a person checks what removed it first
      fill(res, el('p', { class: 'error', id: 'yb-state', 'data-state': 'drift', role: 'alert' }, review ? el('span', { class: 'chip chip-skipped', id: 'yb-review' }, 'Needs review') : null, review ? ' ' : null,
        'Something changed in the Hub after the dry run: ' + what + '. Nothing else was changed.' + more + (review ? ' Check what removed it, then run a new dry run.' : ' Run a new dry run.')),
        progressOf(x || {}),
        btn('Dry run again', () => dry.click(), 'btn-primary', { id: 'yb-redry' }));
      const a = document.getElementById('yb-apply'); if (a) a.remove();
    }
    // Done ONLY on status apply_done (a dry report, or an older reply without a status, is never shown as the applied result)
    function settle(d, backup) {
      const st = d && d.status;
      if (st === 'apply_done') { drawDone(Object.assign({ backup_file_id: backup }, d)); toast('Yardbook refresh applied'); return; }
      if (st === 'apply_failed') { drawFailed(d, d.backup_file_id || backup); return; }
      if (st === 'drift') { drawDrift(d); return; }
      drawRunning(d || {}, (d && d.backup_file_id) || backup); follow(d && d.run_id && st !== 'dry_done' ? d.run_id : runId, (d && d.backup_file_id) || backup);
    }
    let runId = '';
    function follow(id, backup) {
      runId = id || runId;
      timer = setTimeout(async () => {
        if (!res.isConnected) return;
        const r = await A.call('importRefresh', { report: true, run_id: runId });
        if (!res.isConnected) return;
        if (!r.ok) { fill(res, errBox(r.error), btn('Check again', () => follow(runId, backup), 'btn-ghost', { id: 'yb-poll-again' })); return; }
        settle(r.data || {}, backup);
      }, ybPollMs());
    }
    async function apply(e, resumeId) {
      const t = totals(last || {}), b = e && e.currentTarget, nDel = delCount(last || {}), dryId = resumeId || (last && last.run_id) || '';
      if (!resumeId && !confirm('Apply the Yardbook refresh?\n\n' + t.new + ' new rows, ' + t.changed + ' changed, ' + t.removed + ' no longer in Yardbook (listed, not deleted), ' + t.kept +
        ' Hub edits kept, ' + plural(nDel, 'planned visit') + ' deleted (listed in the report).\n\nA full backup of the data sheet is taken first. Nothing is billed, sent or pushed to clients.')) return;
      if (b) b.disabled = true;
      dry.disabled = true;
      fill(res, el('p', { class: 'muted small', id: 'yb-applying' }, resumeId ? 'Resuming…' : 'Backing up, then applying…'));
      const r = await A.call('importRefresh', { dry_run: false, run_id: dryId });   // pass 26b: exactly the plan of the dry run read above
      dry.disabled = false;
      if (!r.ok) {
        if (b) b.disabled = false;
        if (r.error && (r.error.status === 'drift' || r.error.drift || (Array.isArray(r.error.changed) && r.error.changed.indexOf('drift') >= 0))) { if (b) b.remove(); return drawDrift(r.error); }
        if (r.error && r.error.code === 'plan_stale') {
          if (b) b.remove();
          return fill(res, el('p', { class: 'error', id: 'yb-stale', role: 'alert' }, 'Not applied: ' + errMsg(r.error)), btn('Dry run again', () => dry.click(), 'btn-primary', { id: 'yb-redry' }));
        }
        return fill(res, errBox(r.error));
      }
      const d = r.data || {}, backup = d.backup_file_id || d.backup || '';
      if (b) b.remove();
      if (d.status !== 'apply_done' && d.status !== 'apply_failed') toast(resumeId ? 'Yardbook refresh resumed' : 'Yardbook refresh started');
      settle(d, backup);
    }
    return [el('h2', {}, 'Yardbook refresh'), el('div', { class: 'card', id: 'yb-card' },
      el('p', { class: 'small' }, 'The one final re-import from the full Yardbook backup in the WWH Migration folder. Yardbook wins on what it supplies; map positions, portal, newsletter, billing choices and other Hub-only fields are kept.'),
      dry, lastWrap, out, res)];
  }

  /* Pass 29 (Codex 12-09c X7, Builder R calendar_unavailable): a calendar the booking depends on could not be read. Plain words, Retry, and for
   * Owner / Office a "Book anyway" tick that repeats the booking with ignore_calendar: true (never for agents; the server refuses it there).
   * o = {retry: () => void, anyway?: () => void, what?: 'time' | 'times'} -> the node to put where the error goes. */
  const CAL_LINE = 'Couldn\'t read the calendar, so I can\'t be sure this time is free.';
  function calendarRefusal(o) {
    o = o || {};
    const seqId = 'cal-' + (++calSeq), office = !!U.me() && (U.me().role === 'Owner' || U.me().role === 'Office');
    const tick = o.anyway && office ? el('input', { type: 'checkbox', id: seqId + '-tick', 'data-cal-anyway': '1' }) : null;
    const go = tick ? btn('Book this time', () => { if (!tick.checked) return; go.disabled = true; o.anyway(); }, 'btn-amber btn-sm', { id: seqId + '-book', disabled: true, 'data-cal-book': '1' }) : null;
    if (tick) tick.addEventListener('change', () => { go.disabled = !tick.checked; });
    return el('div', { class: 'note cal-refusal', role: 'alert', id: seqId, 'data-cal': '1' },
      el('p', { class: 'cal-line' }, o.what === 'times' ? 'Couldn\'t read the calendar, so I can\'t be sure these times are free.' : CAL_LINE),
      el('div', { class: 'row cal-acts' }, btn('Retry', () => o.retry && o.retry(), 'btn-ghost btn-sm', { id: seqId + '-retry', 'data-cal-retry': '1' }),
        tick ? U.tip(el('label', { class: 'check', for: tick.id }, tick, el('span', {}, 'Book anyway')), 'Books it without checking that calendar. Only if you know the time is free.') : null, go));
  }
  let calSeq = 0;
  const isCalErr = e => !!e && e.code === 'calendar_unavailable';

  Object.assign(U, { bookVisitSheet, estBookingBlock, ybRefreshBlock, calendarRefusal, isCalErr, CAL_LINE });
})();

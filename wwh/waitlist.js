/* waitlist.js — pass 25 (BUILD_BRIEF_PASS25 §1, Builder A): work that is owed but has no date yet (aerate when it cools, a sprinkler head,
 * a callback, a portal request). Owner + Office schedule it; the crew only see what is waiting for their crew.
 *   U.waitButton(panel, ctx)  Schedule (in the More group; on a phone More ▾ shows the overdue + due-soon number): "Waiting (N)" with a red "N overdue" / amber "N due soon" badge. The number comes from nav_counts.waitlist
 *                             (bootstrap / getNavCounts), so the button costs no call. The tap opens the panel: listWaitlist {status:'Open', crew?, q?}
 *                             (filter by crew, search), Add (addWaitItem), Edit (updateWaitItem), Schedule… (date + crew, the Schedule button is the
 *                             one confirm -> scheduleWaitItem) and Cancel (one confirm -> cancelWaitItem).
 *   U.waitDayLine(ctx)        Day view: a quiet line "3 waiting jobs fit today — show" (the number is getSchedule.wait_fill_count when the server sends
 *                             it). The fit list loads only on the tap (suggestWaitFill {date, crew?}), so the Day view stays at its own calls; each
 *                             row has one button "Add to <day>" (scheduleWaitItem with the item's crew).
 *   U.waitFillToast(date, n)  after Rain day / Push day: "N waiting jobs fit <day> — Show" (rainDay / pushDay reply wait_fill_count).
 *   U.clientWaitBlock(o)      client page: that client's waiting jobs (getClient.waitlist; else a "Show" tap -> listWaitlist {client_id}) and
 *                             "Add waiting job".
 *   U.crewWaitBlock()         crew Route: "Waiting for our crew", read-only, loaded when opened (listWaitlist {}: the server keeps it to their crew).
 * Pass 25b (Codex 12-08g U5): two fields on the form, labelled apart: "Note for the crew" (crew_note: the crew see it, and it goes on the visit) and
 *   "Office notes" (notes: the crew never see them; the server drops them from every Crew reply). The office rows show both, marked; the crew
 *   list shows crew_note only (and the server lists a scheduled job for the crew of its visit, not the job's old crew).
 * Nothing here sends anything to a client. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, toast, errMsg, CREWS, ymdAdd, dow } = U;
  const today = () => U.me().today;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const inp = (id, value, type, extra) => el('input', Object.assign({ id, type: type || 'text', value: value === undefined || value === null ? '' : String(value) }, extra || {}));
  const sel = (id, opts, value, extra) => el('select', Object.assign({ id }, extra || {}), opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const nice = d => (isYmd(d) ? dow(d) + ' ' + new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
  const short = d => (isYmd(d) ? new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
  const dayWord = d => (d === today() ? 'today' : d === ymdAdd(today(), 1) ? 'tomorrow' : nice(d));
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const isOffice = () => !!U.me() && U.me().role !== 'Crew' && !U.crewUi();
  const PRI = ['Low', 'Normal', 'High'];

  /* ---------- one item: due chip, window, the row ---------- */
  function dueChip(it) {
    const n = Number(it.days_left), s = it.due_state;
    const [t, c] = s === 'overdue' ? ['Overdue ' + Math.abs(n) + ' d', 'wchip-bad'] : s === 'due_soon' ? [n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : 'Due in ' + n + ' d', 'wchip-warn']
      : s === 'ok' ? ['By ' + short(it.latest), 'wchip-ok'] : ['No deadline', 'wchip-ok'];
    return el('span', { class: 'chip wchip ' + c, 'data-due': s || 'none' }, t);
  }
  function windowText(it) {
    const e = isYmd(it.earliest) ? it.earliest : '', l = isYmd(it.latest) ? it.latest : '';
    if (e && e > today()) return 'not before ' + short(e) + (l ? ' · by ' + short(l) : '');
    return l ? 'from ' + (e ? short(e) : 'now') + ' · by ' + short(l) : '';
  }
  const subLine = it => [it.crew || 'Any crew', it.est_minutes ? it.est_minutes + ' min' : '', windowText(it)].filter(Boolean).join(' · ');
  // a date to suggest: the day on screen if the window allows it, else the first day it allows
  function defaultDate(it, d0) {
    const first = isYmd(it.earliest) && it.earliest > today() ? it.earliest : today();
    return isYmd(d0) && d0 >= first ? d0 : first;
  }

  /* ---------- Schedule… (date + crew; the button is the one confirm) ---------- */
  function schedForm(host, it, ctx) {
    const d = inp('ws-date-' + it.wait_id, defaultDate(it, ctx.date), 'date', { min: today() });
    const c = sel('ws-crew-' + it.wait_id, CREWS, it.crew || 'Maintenance');
    const msg = el('div', { 'aria-live': 'polite' });
    const go = btn('', async () => {
      if (!isYmd(d.value)) { d.focus(); return fill(msg, el('p', { class: 'error', role: 'alert' }, 'Pick the date.')); }
      go.disabled = true;
      const r = await A.call('scheduleWaitItem', { wait_id: it.wait_id, date: d.value, crew: c.value });
      go.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Scheduled: ' + it.title + ' · ' + nice(d.value));
      A.forceFresh(); ctx.after(r.data, d.value);
    }, 'btn-primary', { id: 'ws-go-' + it.wait_id });
    const label = () => { go.textContent = 'Schedule ' + (d.value ? dayWord(d.value) : ''); };
    d.addEventListener('input', label); label();
    fill(host, el('div', { class: 'grid2 ws-pair' }, field('Date', d), field('Crew', c)),
      isYmd(it.earliest) && it.earliest > today() ? el('p', { class: 'muted small' }, 'Not before ' + nice(it.earliest) + '.') : null,
      msg, el('div', { class: 'grid2' }, go, btn('Cancel', () => fill(host), 'btn-ghost', { id: 'ws-cancel-' + it.wait_id })));
    go.focus();
  }

  function itemRow(it, ctx) {
    const box = el('div', { class: 'wait-act', id: 'wait-act-' + it.wait_id });
    const office = isOffice() && it.status === 'Open';
    const acts = office ? el('div', { class: 'wait-btns' },
      btn('Schedule…', () => { if (box.firstChild && box.dataset.kind === 'sched') { fill(box); box.dataset.kind = ''; return; } box.dataset.kind = 'sched'; schedForm(box, it, ctx); },
        'btn-primary btn-sm wait-sched', { 'data-wait': it.wait_id, 'aria-label': 'Schedule ' + it.title }),
      btn('Edit', () => { if (box.firstChild && box.dataset.kind === 'edit') { fill(box); box.dataset.kind = ''; return; } box.dataset.kind = 'edit';
        waitForm(box, { item: it, onSaved: () => ctx.after() }); }, 'btn-ghost btn-sm wait-edit', { 'data-wait': it.wait_id, 'aria-label': 'Edit ' + it.title }),
      btn('Cancel job', async e => {
        if (!confirm('Cancel the waiting job "' + it.title + '"' + (it.client_name ? ' for ' + it.client_name : '') + '?\n\nIt leaves the waiting list. Nothing is sent to the client.')) return;
        const b = e.currentTarget; b.disabled = true;
        const r = await A.call('cancelWaitItem', { wait_id: it.wait_id });
        b.disabled = false;
        if (!r.ok) return toast(errMsg(r.error));
        toast('Cancelled: ' + it.title); A.forceFresh(); ctx.after();
      }, 'btn-ghost btn-sm wait-cancel', { 'data-wait': it.wait_id, 'aria-label': 'Cancel ' + it.title })) : null;
    const where = ctx.noClient ? it.property_label : [it.client_name, it.property_label].filter(Boolean).join(' · ');
    return el('li', { class: 'wait-row', 'data-wait': it.wait_id, 'data-due': it.due_state || 'none' },
      el('div', { class: 'row between wait-top' }, el('strong', { class: 'wait-t' }, it.title),
        el('span', { class: 'row wait-chips' }, it.priority === 'High' ? el('span', { class: 'chip wchip-hi' }, 'High') : null,
          it.status === 'Scheduled' ? el('span', { class: 'chip chip-started' }, 'Scheduled') : dueChip(it))),
      where ? el('div', { class: 'muted small' }, where) : null,
      el('div', { class: 'muted small wait-sub' }, subLine(it) + (it.status === 'Scheduled' && it.visit_id ? ' · ' : ''),
        it.status === 'Scheduled' && it.visit_id && isOffice() ? link('open visit', '#/visit/' + encodeURIComponent(it.visit_id)) : null),
      it.crew_note ? el('div', { class: 'small wait-crewnote' }, el('span', { class: 'muted' }, isOffice() ? 'For the crew: ' : 'Note: '), it.crew_note) : null,
      it.notes && isOffice() ? el('div', { class: 'small wait-notes' }, el('span', { class: 'muted' }, 'Office: '), it.notes) : null,
      acts, box);
  }

  /* ---------- Add / Edit form (client -> property -> title, minutes, crew, window, priority, notes) ---------- */
  async function waitForm(host, o) {
    const it = o.item || null, msg = el('div', { 'aria-live': 'polite', id: 'wf-msg' });
    const close = btn('Cancel', () => { fill(host); host.dataset.kind = ''; if (o.onClose) o.onClose(); }, 'btn-ghost', { id: 'wf-cancel' });
    if (!it && !o.client_id) {   // pick the client first
      const q = inp('wf-q', '', 'search', { placeholder: 'Client name, phone or address', autocomplete: 'off' }), list = el('div', { id: 'wf-picks' });
      let t = null, seq = 0;
      q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
        const my = ++seq, v = q.value.trim();
        if (!v) return fill(list);
        const r = await A.call('listClients', { q: v, limit: 8 });
        if (my !== seq) return;
        if (!r.ok) return fill(list, errBox(r.error));
        fill(list, el('ul', { class: 'plain picks' }, (r.data.clients || []).map(c => el('li', {}, btn(c.display_name + (c.address ? ' · ' + c.address : ''), async () => {
          fill(host, el('p', { class: 'muted' }, 'Loading ' + c.display_name + '…'));
          const g = await A.fetchFor('getClient', { client_id: c.client_id });
          if (!g.ok) return fill(host, errBox(g.error), close);
          waitForm(host, Object.assign({}, o, { client_id: c.client_id, client_name: c.display_name, properties: g.data.properties || [] }));
        }, 'btn-ghost btn-pick', { 'data-client': c.client_id })))));
      }, 250); });
      fill(host, el('h2', {}, 'Add waiting job'), field('Client', q), list, close);
      q.focus();
      return;
    }
    const props = o.properties || [], p0 = it ? props.find(p => p.property_id === it.property_id) : props[0];
    const prop = !it && props.length > 1 ? sel('wf-prop', props.map(p => [p.property_id, [p.label, p.address1].filter(Boolean).join(' · ') || p.property_id]), (p0 || {}).property_id) : null;
    if (!it && !props.length) return fill(host, el('p', { class: 'error' }, 'This client has no property yet.'), close);
    const title = inp('wf-title', it ? it.title : '', 'text', { maxlength: '200', placeholder: 'e.g. Aerate front lawn' });
    const mins = inp('wf-min', it ? it.est_minutes : '', 'number', { min: '1', max: '720', step: '5', inputmode: 'numeric', placeholder: 'e.g. 60' });
    const crew = sel('wf-crew', CREWS, it ? it.crew || 'Maintenance' : (p0 && p0.crew) || 'Maintenance');
    const early = inp('wf-early', it ? it.earliest : '', 'date'), late = inp('wf-late', it ? it.latest : '', 'date');
    // pass 25b (U5): the crew line and the office notes are two fields; only the first ever reaches the crew
    const crewNote = el('textarea', { id: 'wf-crewnote', rows: '2', maxlength: '500', placeholder: 'e.g. Gate on the left side; bring the long shovel' }, it ? it.crew_note || '' : '');
    const notes = el('textarea', { id: 'wf-notes', rows: '2', maxlength: '1000', placeholder: 'e.g. Quoted on the phone; call before going' }, it ? it.notes || '' : '');
    let pri = it ? it.priority || 'Normal' : 'Normal';
    const priBtns = PRI.map(k => btn(k, () => { pri = k; priBtns.forEach(b => b.setAttribute('aria-pressed', String(b.textContent === k))); }, 'btn-toggle btn-sm', { id: 'wf-pri-' + k.toLowerCase(), 'aria-pressed': String(pri === k) }));
    if (prop) prop.addEventListener('change', () => { const p = props.find(x => x.property_id === prop.value); if (p && p.crew) crew.value = p.crew; });
    const save = btn(it ? 'Save changes' : 'Add to waiting list', async () => {
      const bad = (m, f) => { if (f) f.focus(); fill(msg, el('p', { class: 'error', role: 'alert' }, m)); };
      if (!title.value.trim()) return bad('Say what the job is.', title);
      if (mins.value !== '' && !(Number.isInteger(Number(mins.value)) && Number(mins.value) >= 1 && Number(mins.value) <= 720)) return bad('Minutes: a whole number from 1 to 720 (or leave it blank).', mins);
      if (early.value && late.value && early.value > late.value) return bad('"Not before" is after "Done by".', late);
      const vals = { title: title.value.trim(), est_minutes: mins.value === '' ? '' : Math.round(Number(mins.value)), crew: crew.value, earliest: early.value, latest: late.value, priority: pri,
        crew_note: crewNote.value.trim(), notes: notes.value.trim() };
      let args;
      if (it) { args = { wait_id: it.wait_id }; Object.keys(vals).forEach(k => { if (String(vals[k]) !== String(it[k] === undefined || it[k] === null ? '' : it[k])) args[k] = vals[k]; });
        if (Object.keys(args).length === 1) { fill(host); host.dataset.kind = ''; return; } }
      else { args = Object.assign({ client_id: o.client_id, property_id: prop ? prop.value : (p0 || {}).property_id }, vals);
        ['est_minutes', 'earliest', 'latest', 'notes', 'crew_note'].forEach(k => { if (args[k] === '') delete args[k]; }); }
      save.disabled = true;
      const r = await A.call(it ? 'updateWaitItem' : 'addWaitItem', args);
      save.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast(it ? 'Saved: ' + vals.title : 'Added to the waiting list: ' + vals.title);
      A.forceFresh(); fill(host); host.dataset.kind = '';
      if (o.onSaved) o.onSaved(r.data.item);
    }, 'btn-primary', { id: 'wf-save' });
    fill(host, el('h2', {}, it ? 'Edit waiting job' : 'Add waiting job' + (o.client_name ? ' · ' + o.client_name : '')),
      prop ? field('Property', prop) : null, field('What needs doing', title),
      el('div', { class: 'grid2 ws-pair' }, field('Minutes (about)', mins), field('Crew', crew)),
      el('div', { class: 'grid2 ws-pair' }, field('Not before (optional)', early), field('Done by (optional)', late)),
      el('p', { class: 'small wf-pri-l', id: 'wf-pri-label' }, 'Priority'), el('div', { class: 'seg', role: 'group', 'aria-labelledby': 'wf-pri-label' }, priBtns),
      field('Note for the crew (optional — the crew see this)', crewNote),
      field('Office notes (optional — the crew never see these)', notes), msg, el('div', { class: 'grid2' }, save, close));
    title.focus();
  }

  /* ---------- Schedule: the Waiting (N) button and its panel ---------- */
  let reopen = null;   // {kind: 'panel' | 'fit', date} — a reload after a change brings the same list back open
  const navWait = () => { const c = (U.navCounts() || {}).waitlist; return c && typeof c === 'object' ? c : null; };
  function badgeOf(c) {
    if (!c) return null;
    if (Number(c.overdue) > 0) return el('span', { class: 'wait-badge wait-badge-bad', id: 'wait-badge' }, c.overdue + ' overdue');
    if (Number(c.due_soon) > 0) return el('span', { class: 'wait-badge wait-badge-warn', id: 'wait-badge' }, c.due_soon + ' due soon');
    return null;
  }
  function drawBtn(b) {
    const c = navWait(), n = c ? Number(c.open) || 0 : null;
    fill(b, el('span', {}, 'Waitlist' + (n === null ? '' : ' (' + n + ')')), badgeOf(c));   // pass 28: "Waitlist (N)" (was Waiting)
    b.setAttribute('aria-label', 'Waiting jobs' + (n === null ? '' : ': ' + n + ' open') + (c && c.overdue ? ', ' + c.overdue + ' overdue' : '') + (c && c.due_soon ? ', ' + c.due_soon + ' due soon' : ''));
  }
  /** The phone's More ▾ button carries the overdue + due-soon number (the Waiting button is inside More there). */
  function waitMoreBadge(mb) {
    const draw = () => { if (!mb.isConnected && mb.dataset.drawn) { window.removeEventListener('wwh:navcounts', draw); return; } mb.dataset.drawn = '1';
      const c = navWait(), n = c ? (Number(c.overdue) || 0) + (Number(c.due_soon) || 0) : 0, old = mb.querySelector('.wait-dot');
      if (old) old.remove();
      if (n > 0) mb.append(el('span', { class: 'wait-dot' + (Number(c.overdue) > 0 ? ' wait-badge-bad' : ' wait-badge-warn'), id: 'wait-dot', 'aria-label': n + ' waiting job' + (n === 1 ? '' : 's') + ' overdue or due soon' }, String(n))); };
    window.addEventListener('wwh:navcounts', draw);
    draw();
  }
  /** ctx = {date, crew, reload}. */
  function waitButton(panel, ctx) {
    const b = btn('Waitlist', () => {
      if (!panel.hidden && panel.dataset.kind === 'wait') { panel.hidden = true; panel.dataset.kind = ''; b.setAttribute('aria-expanded', 'false'); return; }
      openPanel(panel, ctx, b);
    }, 'btn-ghost wait-btn', { id: 'wait-btn', 'aria-expanded': 'false', 'aria-controls': 'wait-box' });
    drawBtn(b);
    const onCounts = () => { if (!b.isConnected) { window.removeEventListener('wwh:navcounts', onCounts); return; } drawBtn(b); };
    window.addEventListener('wwh:navcounts', onCounts);
    if (reopen && reopen.kind === 'panel') { const r0 = reopen; reopen = null; setTimeout(() => { if (b.isConnected) openPanel(panel, ctx, b, r0); }, 0); }
    return b;
  }
  function openPanel(panel, ctx, b, keep) {
    panel.hidden = false; panel.dataset.kind = 'wait'; b.setAttribute('aria-expanded', 'true');
    const crew = sel('wait-crew', [['', 'All crews']].concat(CREWS), keep ? keep.crew || '' : ctx.crew || '');
    const q = inp('wait-q', keep ? keep.q || '' : '', 'search', { placeholder: 'Search title, client, address', autocomplete: 'off', 'aria-label': 'Search waiting jobs' });
    const counts = el('p', { class: 'small', id: 'wait-counts', role: 'status' }), list = el('div', { id: 'wait-list-box' }), form = el('div', { id: 'wait-form' });
    const after = () => { reopen = { kind: 'panel', crew: crew.value, q: q.value }; ctx.reload(); };
    const add = btn('Add waiting job', () => { if (form.firstChild) { fill(form); return; } waitForm(form, { onSaved: after }); }, 'btn-sage', { id: 'wait-add' });
    let seq = 0, t = null;
    const load = async () => {
      const my = ++seq, args = Object.assign({ status: 'Open' }, crew.value ? { crew: crew.value } : {}, q.value.trim() ? { q: q.value.trim() } : {});
      fill(list, el('p', { class: 'muted' }, 'Loading…'));
      const r = await A.fetchFor('listWaitlist', args);
      if (my !== seq) return;
      if (!r.ok) return fill(list, errBox(r.error));
      const k = r.data.counts || {}, items = r.data.items || [];
      if (!crew.value && !q.value.trim()) U.setNavCounts({ waitlist: k });   // the button's number follows what was just read
      fill(counts, el('strong', {}, plural(Number(k.open) || 0, 'waiting job')), k.overdue ? [' · ', el('span', { class: 'wait-c-bad' }, k.overdue + ' overdue')] : null,
        k.due_soon ? ' · ' + k.due_soon + ' due soon' : '');
      fill(list, items.length ? el('ul', { class: 'plain wait-list', id: 'wait-list' }, items.map(it => itemRow(it, { date: ctx.date, after })))
        : el('p', { class: 'muted', id: 'wait-empty' }, crew.value || q.value.trim() ? 'Nothing waiting matches.' : 'Nothing is waiting. Add work that is owed but has no date yet.'));
    };
    crew.addEventListener('change', load);
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 300); });
    fill(panel, el('div', { id: 'wait-box', role: 'region', 'aria-label': 'Waiting jobs' },
      el('div', { class: 'row between' }, el('h2', {}, 'Waiting jobs'), btn('Close', () => { panel.hidden = true; panel.dataset.kind = ''; b.setAttribute('aria-expanded', 'false'); }, 'btn-ghost btn-sm', { id: 'wait-close' })),
      el('p', { class: 'muted small' }, 'Work that is owed but has no date yet. Schedule… puts it on a day; it leaves this list when that visit is done.'),
      el('div', { class: 'grid2 wait-filter' }, el('div', {}, el('label', { for: 'wait-crew', class: 'visually-hidden' }, 'Crew'), crew), el('div', {}, q)),
      counts, add, form, list));
    load();
  }

  /* ---------- Day view: "3 waiting jobs fit today — show" (loaded on the tap) ---------- */
  /** ctx = {date, crew, count (getSchedule.wait_fill_count, may be undefined), reload}. */
  function waitDayLine(ctx) {
    if (!isYmd(ctx.date) || ctx.date < today()) return null;
    const c = navWait(), n = typeof ctx.count === 'number' ? ctx.count : null, open = c ? Number(c.open) || 0 : null;
    if (n === 0 || (n === null && open === 0)) return null;   // nothing known either way (an older server): the plain line still offers the check
    const box = el('div', { class: 'wait-fit', id: 'wait-fit' });
    const text = n === null ? 'Waiting jobs: see what fits ' + dayWord(ctx.date) + ' — show' : plural(n, 'waiting job') + ' fit' + (n === 1 ? 's ' : ' ') + dayWord(ctx.date) + ' — show';
    const line = btn(text, () => { if (box.firstChild) { fill(box); line.setAttribute('aria-expanded', 'false'); return; } showFit(box, ctx, line); },
      'btn-ghost wait-fit-line', { id: 'wait-fit-line', 'aria-expanded': 'false', 'aria-controls': 'wait-fit' });
    if (reopen && reopen.kind === 'fit' && reopen.date === ctx.date) { reopen = null; setTimeout(() => { if (line.isConnected) showFit(box, ctx, line); }, 0); }
    return el('div', { class: 'wait-fit-wrap' }, line, box);
  }
  async function showFit(box, ctx, line) {
    line.setAttribute('aria-expanded', 'true');
    fill(box, el('p', { class: 'muted' }, 'Checking what fits…'));
    const r = await A.fetchFor('suggestWaitFill', Object.assign({ date: ctx.date }, ctx.crew ? { crew: ctx.crew } : {}));
    if (!box.isConnected) return;
    if (!r.ok) return fill(box, errBox(r.error));
    const d = r.data, items = d.items || [], h = m => (Math.round((Number(m) || 0) / 6) / 10).toString();
    line.firstChild.textContent = plural(items.length, 'waiting job') + ' fit' + (items.length === 1 ? 's ' : ' ') + dayWord(ctx.date) + ' — hide';
    const after = () => { reopen = { kind: 'fit', date: ctx.date }; ctx.reload(); };
    fill(box, el('p', { class: 'muted small', id: 'wait-fit-cap' }, 'About ' + h(d.capacity_minutes_left) + ' h of crew time left ' + dayWord(ctx.date) + '. Overdue and due-soon first, then closest to the day\'s stops.'),
      items.length ? el('ul', { class: 'plain wait-list', id: 'wait-fit-list' }, items.map(it => el('li', { class: 'wait-row', 'data-wait': it.wait_id, 'data-due': it.due_state || 'none' },
        el('div', { class: 'row between wait-top' }, el('strong', { class: 'wait-t' }, it.title), dueChip(it)),
        el('div', { class: 'muted small' }, [it.client_name, it.property_label].filter(Boolean).join(' · ')),
        el('div', { class: 'muted small' }, [it.crew || 'Any crew', (it.fit_minutes || it.est_minutes) + ' min', typeof it.near_stop_m === 'number' && U.fmtDist ? U.fmtDist(it.near_stop_m) + ' from a stop' : ''].filter(Boolean).join(' · ')),
        btn('Add to ' + (ctx.date === today() ? 'today' : dow(ctx.date)), async e => {
          const b = e.currentTarget; b.disabled = true;
          const res = await A.call('scheduleWaitItem', Object.assign({ wait_id: it.wait_id, date: ctx.date }, it.crew ? { crew: it.crew } : {}));
          b.disabled = false;
          if (!res.ok) return toast(errMsg(res.error));
          toast('Scheduled: ' + it.title + ' · ' + nice(ctx.date)); A.forceFresh(); after();
        }, 'btn-sage wait-fit-add', { 'data-wait': it.wait_id, 'aria-label': 'Add ' + it.title + ' to ' + nice(ctx.date) }))))
        : el('p', { class: 'muted', id: 'wait-fit-none' }, 'Nothing waiting fits ' + dayWord(ctx.date) + '.'));
  }
  /** After Rain day / Push day: the reply's wait_fill_count for the freed day -> a toast with Show (opens the fit list on that Day view). */
  function waitFillToast(date, n) {
    if (!(Number(n) > 0) || !isYmd(date)) return;
    document.querySelectorAll('#wait-fill-toast').forEach(x => x.remove());
    const t = el('div', { class: 'toast toast-act', role: 'status', id: 'wait-fill-toast' }, el('span', {}, plural(Number(n), 'waiting job') + ' fit' + (Number(n) === 1 ? 's ' : ' ') + nice(date) + ' now.'),
      btn('Show', () => { t.remove(); reopen = { kind: 'fit', date }; const h = '#/schedule/day/' + date; if (location.hash === h) U.render(); else location.hash = h; }, 'btn-sm toast-btn', { id: 'wait-fill-show' }));
    document.body.append(t); setTimeout(() => t.remove(), 12000);
  }

  /* ---------- client page ---------- */
  /** o = {items (getClient.waitlist; undefined = the server did not send it), client_id, client_name, properties, reload}. */
  function clientWaitBlock(o) {
    if (!isOffice()) return null;
    const list = el('div', { id: 'cw-list' }), form = el('div', { id: 'cw-form' });
    const after = () => { A.forceFresh(); o.reload(); };
    const draw = items => fill(list, items.length ? el('ul', { class: 'plain wait-list', id: 'client-wait-list' }, items.map(it => itemRow(it, { date: today(), after, noClient: true })))
      : el('p', { class: 'muted', id: 'cw-empty' }, 'Nothing waiting.'));
    if (Array.isArray(o.items)) draw(o.items);
    else fill(list, btn('Show waiting jobs', async e => {
      e.currentTarget.disabled = true;
      const r = await A.fetchFor('listWaitlist', { status: 'Open', client_id: o.client_id });
      if (!r.ok) return fill(list, errBox(r.error));
      draw((r.data.items || []).filter(it => it.client_id === o.client_id));
    }, 'btn-ghost btn-sm', { id: 'cw-show' }));
    return el('section', { id: 'client-wait' }, el('h2', {}, 'Waiting jobs'), list,
      btn('Add waiting job', () => { if (form.firstChild) { fill(form); return; } waitForm(form, { client_id: o.client_id, client_name: o.client_name, properties: o.properties || [], onSaved: after }); },
        'btn-sage', { id: 'cw-add' }), form);
  }

  /* ---------- crew Route: read-only "Waiting for our crew" ---------- */
  function crewWaitBlock() {
    const box = el('div', { id: 'crew-wait-box' });
    const wrap = el('details', { id: 'crew-wait', class: 'lazy', ontoggle: async () => {
      if (!wrap.open || box.dataset.loaded) return;
      box.dataset.loaded = '1';
      fill(box, el('p', { class: 'muted small' }, 'Loading…'));
      const r = await A.fetchFor('listWaitlist', {});
      if (!r.ok) { delete box.dataset.loaded; return fill(box, el('p', { class: 'error' }, r.error && r.error.code === 'network' ? 'This list needs a connection.' : errMsg(r.error))); }
      const items = r.data.items || [];
      fill(box, items.length ? el('ul', { class: 'plain wait-list', id: 'crew-wait-list' }, items.map(it => el('li', { class: 'wait-row', 'data-wait': it.wait_id, 'data-due': it.due_state || 'none' },
        el('div', { class: 'row between wait-top' }, el('strong', { class: 'wait-t' }, it.title), dueChip(it)),
        el('div', { class: 'muted small' }, [it.client_name, it.property_label].filter(Boolean).join(' · ')),
        el('div', { class: 'muted small' }, [it.est_minutes ? 'About ' + it.est_minutes + ' min' : '', windowText(it)].filter(Boolean).join(' · ')),
        it.crew_note ? el('div', { class: 'small wait-crewnote' }, it.crew_note) : null)))   // pass 25b (U5): the crew line only (the server never sends the office notes)
        : el('p', { class: 'muted', id: 'crew-wait-empty' }, 'Nothing is waiting for your crew.'),
        el('p', { class: 'muted small' }, 'The office puts these on a day. Tell them if you have time for one.'));
    } }, el('summary', { id: 'crew-wait-sum' }, 'Waiting for our crew'), box);
    return wrap;
  }

  Object.assign(U, { waitButton, waitMoreBadge, waitDayLine, waitFillToast, clientWaitBlock, crewWaitBlock, waitDueChip: dueChip });
})();

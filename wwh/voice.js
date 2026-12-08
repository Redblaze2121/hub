/* voice.js — pass 10: voice commands, draft-and-confirm (UI_NOTES "AI top layer": hold-to-talk -> draft -> confirmation sheet).
 * A round mic button sits bottom-right on every screen once signed in. Hold it to talk (webkitSpeechRecognition / SpeechRecognition
 * where the browser has it); a short tap, or a browser without speech recognition, opens a text box instead. The words go to
 * voiceIntent, which only PROPOSES (Voice.gs: nothing is written). The proposal opens in a sheet with editable fields; Create calls the
 * ordinary function (addVisit, addTask, addOfficeTask, createAgreement -> Draft, createInvoice -> Held, addFollowUp, moveVisit,
 * skipVisit, onTheWay) or queues the ordinary event (note, clock); Cancel drops it. Nothing is sent to a client except the crew's own
 * "On the way" text, and only after Create. Crew: clock, note on the open stop, on the way.
 * Pass 22 (Owner / Office): "extend mowing two weeks", "end leaf cleanups December 20th" -> seasonAdjust: the sheet ALWAYS runs the dry run
 * first (season.js U.seasonPreview: the table of rules, end dates and visits) and only its Apply button writes, after a confirm; "Preview
 * again" re-runs it with the edited fields. "add weekly mowing for <client> starting March 1" -> createRule (an editable card; Create writes). */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, toast, errMsg, openSheet, closeSheet, CREWS } = U;
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const HOLD_MS = 350;
  let fab = null, rec = null, heard = '', holdTimer = null, listening = false;

  const sel = (id, opts, value) => el('select', { id }, opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const inp = (id, value, type, extra) => el('input', Object.assign({ id, type: type || 'text', value: value === undefined || value === null ? '' : String(value) }, extra || {}));
  const dollars = c => (c === '' || c === undefined || c === null ? '' : (Number(c) / 100).toFixed(2));
  const cents = v => { const n = Number(String(v).replace(/[$,\s]/g, '')); return String(v).trim() === '' || !isFinite(n) ? '' : Math.round(n * 100); };

  /* ---------- the mic button ---------- */
  function ensureFab() {
    if (fab) return;
    fab = el('button', { type: 'button', class: 'voice-fab', id: 'voice-fab', 'aria-label': Rec ? 'Voice: hold to talk, tap to type' : 'Voice command: type it' }, el('span', { 'aria-hidden': 'true' }, '🎤'));
    fab.addEventListener('pointerdown', e => { if (!Rec) return; e.preventDefault(); holdTimer = setTimeout(startListening, HOLD_MS); });
    const up = () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } if (listening) stopListening(); };
    fab.addEventListener('pointerup', up); fab.addEventListener('pointerleave', up); fab.addEventListener('pointercancel', up);
    fab.addEventListener('click', e => { e.stopPropagation(); if (!U.me()) return; if (listening || fab.dataset.held === '1') { fab.dataset.held = ''; return; } typeSheet(''); });
    fab.addEventListener('contextmenu', e => e.preventDefault());
    document.body.append(fab);
  }
  U.onEnter(() => { ensureFab(); fab.hidden = false; });
  if (U.me()) { ensureFab(); fab.hidden = false; }   // pass 15 (Gemini f): this file loads after the first screen, often after enter() ran
  window.addEventListener('hashchange', () => { if (fab) fab.hidden = !U.me(); });

  function startListening() {
    holdTimer = null;
    try {
      rec = new Rec(); rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = true; heard = '';
      rec.onresult = ev => { heard = Array.from(ev.results).map(r => r[0].transcript).join(' ').trim(); const p = document.getElementById('voice-live'); if (p) p.textContent = heard || '…'; };
      rec.onerror = ev => { listening = false; fab.classList.remove('voice-on'); if (ev.error !== 'aborted') { toast('Voice did not work (' + ev.error + '). Type it instead.'); typeSheet(heard); } };
      rec.onend = () => { if (!listening) return; listening = false; fab.classList.remove('voice-on'); heard ? propose(heard) : typeSheet(''); };
      rec.start(); listening = true; fab.dataset.held = '1'; fab.classList.add('voice-on');
      openSheet('voice', 'form-sheet voice-sheet', el('h2', {}, 'Listening…'), el('p', { id: 'voice-live', class: 'voice-live', 'aria-live': 'polite' }, '…'), el('p', { class: 'muted small' }, 'Let go when you are done.'));
    } catch (e) { listening = false; typeSheet(''); }
  }
  function stopListening() { try { rec && rec.stop(); } catch (e) { /* already stopped */ } }

  /* ---------- typed command ---------- */
  function typeSheet(text) {
    const ta = el('textarea', { id: 'voice-text', rows: '3', maxlength: '1000', placeholder: U.isCrew() ? 'clock in · note gate code 4512 · on the way' : 'add task call Freeman Friday · follow up with Bob next Tuesday' }, text || '');
    const go = btn('Make draft', () => { if (ta.value.trim()) propose(ta.value.trim()); else ta.focus(); }, 'btn-primary', { id: 'voice-go' });
    openSheet('voice', 'form-sheet voice-sheet', el('h2', {}, 'Voice command'), field(Rec ? 'Say it (hold the mic) or type it' : 'Type the command', ta),
      el('div', { class: 'grid2' }, go, btn('Cancel', closeSheet, 'btn-ghost')));
    ta.focus();
  }

  async function currentVisit() {
    if (!U.isCrew()) return '';
    const parts = location.hash.split('/');
    if (parts[1] === 'job' && parts[2]) return decodeURIComponent(parts[2]);
    if (parts[1] === 'job') return (await U.Q.kvGet('job')) || '';
    return '';
  }

  async function propose(text) {
    openSheet('voice', 'form-sheet voice-sheet', el('h2', {}, 'Working it out…'), el('p', { class: 'muted' }, '“' + text + '”'));
    const vid = await currentVisit();
    const r = await A.call('voiceIntent', Object.assign({ transcript: text }, vid ? { visit_id: vid } : {}));
    if (!r.ok) { typeSheet(text); toast(errMsg(r.error)); return; }
    confirmSheet(r.data);
  }

  /* ---------- confirmation sheet ---------- */
  function confirmSheet(p) {
    if (p.intent === 'unknown') {
      openSheet('voice', 'form-sheet voice-sheet', el('h2', {}, 'Not understood'), el('p', { class: 'muted' }, '“' + p.transcript + '”'), el('p', {}, p.summary),
        ...(p.warnings || []).map(w => el('p', { class: 'note small' }, w)), el('div', { class: 'grid2' }, btn('Edit the words', () => typeSheet(p.transcript), 'btn-primary', { id: 'voice-edit' }), btn('Cancel', closeSheet, 'btn-ghost', { id: 'voice-cancel' })));
      return;
    }
    const f = Object.assign({}, p.fields), c = p.candidates || {}, owner = U.me() && U.me().role === 'Owner', kids = [];
    const clientSel = () => {
      const opts = (c.clients || []).map(x => [x.client_id, x.display_name + (x.address ? ' · ' + x.address : '')]);
      const s = sel('vf-client', [['', opts.length ? '— pick —' : '— search below —']].concat(opts), f.client_id || '');
      const q = inp('vf-client-q', '', 'search', { placeholder: 'Search clients', 'aria-label': 'Search clients' });
      q.addEventListener('change', async () => {
        const r = await A.call('listClients', { q: q.value.trim(), limit: 10 });
        if (!r.ok) return toast(errMsg(r.error));
        c.clients = r.data.clients.map(x => ({ client_id: x.client_id, display_name: x.display_name, address: x.address, property_id: x.property_id }));
        s.replaceChildren(...[el('option', { value: '' }, '— pick —')].concat(c.clients.map(x => el('option', { value: x.client_id }, x.display_name + (x.address ? ' · ' + x.address : '')))));
        if (c.clients[0]) { s.value = c.clients[0].client_id; s.dispatchEvent(new Event('change')); }
      });
      s.addEventListener('change', () => { const hit = (c.clients || []).find(x => x.client_id === s.value); const ps = document.getElementById('vf-property'); if (hit && ps && hit.property_id) { if (![...ps.options].some(o => o.value === hit.property_id)) ps.append(el('option', { value: hit.property_id }, hit.address || hit.property_id)); ps.value = hit.property_id; } });
      return [field('Client', s), q];
    };
    const propSel = () => field('Property', sel('vf-property', (c.properties && c.properties.length ? c.properties.map(x => [x.property_id, x.address || x.property_id]) : [[f.property_id || '', f.property_id ? f.property_id : '—']]), f.property_id || ''));
    const visitSel = () => field('Visit', sel('vf-visit', [['', (c.visits || []).length ? '— pick —' : 'No visit found']].concat((c.visits || []).map(v => [v.visit_id, v.date + ' · ' + (v.title || v.visit_id) + ' (' + v.status + ')'])), f.visit_id || ''));
    switch (p.intent) {
      case 'addVisit': kids.push(clientSel(), propSel(), field('Day', inp('vf-date', f.date, 'date')), field('Title', inp('vf-title', f.title)), field('Crew', sel('vf-crew', CREWS, f.crew)),
        owner ? field('Price ($, blank = catalog)', inp('vf-price', dollars(f.price_cents), 'text', { inputmode: 'decimal' })) : null); break;
      case 'addTask': kids.push(field('Title', inp('vf-title', f.title)), field('Day', inp('vf-date', f.date, 'date')), field('Crew', sel('vf-crew', CREWS, f.crew)), field('Notes', inp('vf-notes', f.notes))); break;
      case 'addOfficeTask': kids.push(field('Title', inp('vf-title', f.title)), field('Due (optional)', inp('vf-due', f.due, 'date')), clientSel(), field('Next step', inp('vf-next', f.next_step))); break;
      case 'createEstimate': kids.push(clientSel(), propSel(), field('Kind', sel('vf-kind', [['OneOff', 'One-off quote'], ['Recurring', 'Recurring service']], f.kind)), linesBox(f.lines, false), field('Note on the quote', inp('vf-qnote', f.quote_note))); break;
      case 'createInvoice': kids.push(clientSel(), propSel(), linesBox(f.lines, true), field('Note on the invoice', inp('vf-note', f.note))); break;
      case 'addFollowUp': kids.push(clientSel(), field('Type', sel('vf-futype', ['Lead', 'Estimate', 'Seasonal', 'WinBack', 'Client', 'Payment', 'Other'], f.type)), field('Due', inp('vf-due', f.due, 'date')),
        field('Notes', inp('vf-notes', f.notes)), field('Next step', inp('vf-next', f.next_step))); break;
      case 'moveVisit': kids.push(visitSel(), field('Move to', inp('vf-date', f.date, 'date'))); break;
      case 'skipVisit': kids.push(visitSel(), field('Reason', sel('vf-reason', [['Rain', 'Rain'], ['ClientRequest', 'Client asked'], ['NoAccess', 'No access'], ['Holiday', 'Holiday'], ['Other', 'Other']], f.reason))); break;
      case 'note': kids.push(c.visits ? visitSel() : null, field('Note', el('textarea', { id: 'vf-text', rows: '3', maxlength: '1000' }, f.text || ''))); break;
      case 'clock': kids.push(field('Do', sel('vf-clock', [['clock_in', 'Clock in'], ['clock_out', 'Clock out'], ['break_start', 'Start break'], ['break_end', 'End break']], f.type))); break;
      case 'onTheWay': kids.push(c.visits ? visitSel() : null, el('p', { class: 'muted small' }, 'Create texts the client once that we are on the way.')); break;
      case 'createRule': kids.push(clientSel(), propSel(), field('Title', inp('vf-title', f.title)),
        el('div', { class: 'grid2' }, field('Frequency', sel('vf-freq', [['Weekly', 'Weekly'], ['Biweekly', 'Every 2 weeks'], ['Every4Weeks', 'Every 4 weeks'], ['Monthly', 'Monthly']], f.frequency || 'Weekly')),
          field('Price per visit ($)', inp('vf-price', dollars(f.price_cents), 'text', { inputmode: 'decimal' }))),
        el('div', { class: 'grid2' }, field('Start', inp('vf-from', f.effective_from, 'date')), field('End (optional)', inp('vf-to', f.effective_to, 'date'))),
        el('div', { class: 'grid2' }, field('Weekday', sel('vf-weekday', [['', 'Any'], 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], f.weekday || '')), field('Crew', sel('vf-crew', CREWS, f.crew || 'Maintenance')))); break;
    }
    // pass 22: a season change is never applied from the words alone: the dry run shows first and only its own Apply writes
    if (p.intent === 'seasonAdjust') return seasonSheet(p, f);
    const msg = el('div', { 'aria-live': 'polite' });
    const create = btn(p.intent === 'createInvoice' ? 'Create (held for approval)' : p.intent === 'createEstimate' ? 'Create draft' : p.intent === 'onTheWay' ? 'Send on the way' : 'Create', async () => {
      create.disabled = true;
      const go = async extra => {
        const res = await execute(p, Object.assign(read(p, f), extra || {}));
        create.disabled = false;
        // pass 22b (S3): createRule refused as a duplicate -> the message names the existing job; "Add anyway" resends with allow_duplicate
        // pass 23b (P8): a route render while the call was out (an earlier Create's navigation, Sync now) closes the sheet. An answer that
        // needs the person (an error, the duplicate question) puts THIS sheet back when nothing else is open; when another sheet is open now
        // (they moved on), it says so in a toast and leaves that sheet alone. Success closes only this sheet, and navigates only from it.
        const mine = create.isConnected, free = () => { const s = document.getElementById('sheet'); return !s || s.hidden; };
        const showMsg = (...kids) => { msg.replaceChildren(...kids); if (!mine && free()) openSheet('voice', 'form-sheet voice-sheet', ...parts); return mine || create.isConnected; };
        if (!res.ok && res.error && res.error.code === 'duplicate' && p.intent === 'createRule') {
          const again = btn('Add anyway', async () => { again.disabled = true; create.disabled = true; await go({ allow_duplicate: true }); }, 'btn-amber', { id: 'voice-anyway' });
          if (!showMsg(el('p', { class: 'error', role: 'alert', id: 'voice-dup' }, errMsg(res.error)), again)) toast(errMsg(res.error));
          return;
        }
        if (!res.ok) { if (!showMsg(el('p', { class: 'error', role: 'alert' }, errMsg(res.error)))) toast(errMsg(res.error)); return; }
        if (mine) closeSheet();
        toast(res.toast || 'Done');
        if (!mine && !free()) return;   // another sheet is open now: no navigation under it
        if (res.go && location.hash !== res.go) location.hash = res.go; else U.render();
      };
      await go();
    }, 'btn-primary', { id: 'voice-create' });
    const parts = [el('h2', {}, p.label), el('p', { class: 'muted small', id: 'voice-heard' }, '“' + p.transcript + '” · ' + (p.source === 'ai' ? 'AI draft' : 'simple parser')),
      el('p', { id: 'voice-summary' }, p.summary), ...(p.warnings || []).map(w => el('p', { class: 'note small voice-warn' }, w)), el('div', { class: 'voice-fields' }, kids.flat(Infinity)), msg,
      el('div', { class: 'grid2' }, create, btn('Cancel', closeSheet, 'btn-ghost', { id: 'voice-cancel' }))];
    openSheet('voice', 'form-sheet voice-sheet', ...parts);
  }

  function linesBox(lines, priced) {
    const box = el('div', { class: 'voice-lines', id: 'vf-lines' });
    const row = l => el('div', { class: 'voice-line', 'data-item': l.item_id || '', 'data-taxable': String(!!l.taxable) },
      el('input', { type: 'text', class: 'vl-name', value: l.name || '', 'aria-label': 'Item' }), el('input', { type: 'number', class: 'vl-qty', value: String(l.qty || 1), min: '0', step: 'any', 'aria-label': 'Qty' }),
      priced ? el('input', { type: 'text', class: 'vl-price', inputmode: 'decimal', value: dollars(l.unit_price_cents), 'aria-label': 'Unit price ($)' }) : null,
      btn('✕', e => e.currentTarget.parentNode.remove(), 'btn-ghost btn-sm', { 'aria-label': 'Remove line' }));
    (lines || []).forEach(l => box.append(row(l)));
    return el('div', {}, el('label', {}, 'Lines' + (priced ? ' (item · qty · $ each)' : ' (item · qty)')), box,
      btn('+ Line', () => box.append(row({ name: '', qty: 1, unit_price_cents: '' })), 'btn-ghost btn-sm', { id: 'vf-addline' }));
  }

  /** The edited fields back out of the sheet. */
  function read(p, f) {
    const v = id => { const n = document.getElementById(id); return n ? n.value.trim() : undefined; };
    const o = Object.assign({}, f), set = (k, id) => { const x = v(id); if (x !== undefined) o[k] = x; };
    set('client_id', 'vf-client'); set('property_id', 'vf-property'); set('visit_id', 'vf-visit'); set('date', 'vf-date'); set('due', 'vf-due'); set('title', 'vf-title'); set('crew', 'vf-crew');
    set('notes', 'vf-notes'); set('next_step', 'vf-next'); set('kind', 'vf-kind'); set('quote_note', 'vf-qnote'); set('note', 'vf-note'); set('type', 'vf-futype'); set('reason', 'vf-reason'); set('text', 'vf-text');
    if (p.intent === 'clock') set('type', 'vf-clock');
    if (document.getElementById('vf-price')) o.price_cents = cents(v('vf-price'));
    set('frequency', 'vf-freq'); set('effective_from', 'vf-from'); set('effective_to', 'vf-to'); set('weekday', 'vf-weekday');   // pass 22: createRule
    const box = document.getElementById('vf-lines');
    if (box) o.lines = [...box.querySelectorAll('.voice-line')].map(r => ({ item_id: r.dataset.item || '', name: r.querySelector('.vl-name').value.trim(), qty: Number(r.querySelector('.vl-qty').value) || 1,
      unit_price_cents: r.querySelector('.vl-price') ? cents(r.querySelector('.vl-price').value) : undefined, taxable: r.dataset.taxable === 'true' })).filter(l => l.name);
    return o;
  }

  /** Create: the ordinary API call or event for the intent. -> {ok, toast, go} | {ok:false, error}. */
  async function execute(p, o) {
    const need = (cond, m) => (cond ? null : { ok: false, error: { code: 'validation', message: m } });
    const call = async (fn, args, done) => { const r = await A.call(fn, args); return r.ok ? Object.assign({ ok: true }, done(r.data)) : r; };
    switch (p.intent) {
      case 'addVisit': return need(o.property_id, 'Pick the client and property.') || need(o.date, 'Pick the day.') ||
        call('addVisit', Object.assign({ property_id: o.property_id, date: o.date, title: o.title || 'Visit', crew: o.crew }, o.price_cents !== '' && o.price_cents !== undefined ? { price_cents: o.price_cents } : {}),
          d => ({ toast: 'Visit added (Planned) on ' + o.date, go: d.visit ? '#/visit/' + encodeURIComponent(d.visit.visit_id) : '' }));
      case 'addTask': return need(o.title, 'Give the task a title.') || call('addTask', { date: o.date, title: o.title, crew: o.crew, notes: o.notes || '' }, () => ({ toast: 'Crew task added on ' + o.date }));
      case 'addOfficeTask': return need(o.title, 'Give the task a title.') || call('addOfficeTask', { title: o.title, due: o.due || '', client_id: o.client_id || '', next_step: o.next_step || '', source: 'voice' },
        d => ({ toast: d.duplicate ? 'Already on the list (noted on the existing task)' : 'Office task added', go: '#/tasks' }));
      case 'createEstimate': return need(o.client_id && o.property_id, 'Pick the client and property.') ||
        call('createAgreement', { client_id: o.client_id, property_id: o.property_id, kind: o.kind || 'OneOff', quote_note: o.quote_note || '',
          lines: (o.lines || []).map(l => Object.assign({ item_id: l.item_id || '', name: l.name, qty: l.qty }, l.item_id ? {} : { price_cents: 0 })) },
          d => ({ toast: 'Estimate draft made (not sent)', go: d.agreement ? '#/estimate/' + encodeURIComponent(d.agreement.agreement_id) : '' }));
      case 'createInvoice': return need(o.client_id, 'Pick the client.') || need((o.lines || []).length, 'Add at least one line.') ||
        need((o.lines || []).every(l => Number.isInteger(l.unit_price_cents)), 'Every line needs a price.') ||
        call('createInvoice', { client_id: o.client_id, property_id: o.property_id || '', kind: 'OneOff', note: o.note || '',
          lines: o.lines.map(l => ({ item_id: l.item_id || '', name: l.name, qty: l.qty, unit_price_cents: l.unit_price_cents, taxable: !!l.taxable })) },
          d => ({ toast: 'Invoice made and held for approval (not sent)', go: d.invoice ? '#/invoice/' + encodeURIComponent(d.invoice.invoice_id) : '' }));
      case 'addFollowUp': return need(o.client_id, 'Pick the client.') || call('addFollowUp', { client_id: o.client_id, type: o.type, due: o.due, notes: o.notes || '', next_step: o.next_step || '', source: 'voice' },
        () => ({ toast: 'Follow-up added for ' + o.due, go: '#/pipeline' }));
      case 'moveVisit': return need(o.visit_id, 'Pick the visit.') || need(o.date, 'Pick the new day.') || call('moveVisit', { visit_id: o.visit_id, date: o.date }, () => ({ toast: 'Visit moved to ' + o.date }));
      case 'skipVisit': return need(o.visit_id, 'Pick the visit.') || call('skipVisit', { visit_id: o.visit_id, reason: o.reason }, () => ({ toast: 'Visit skipped' }));
      case 'note': {
        const bad = need(o.text, 'The note is empty.'); if (bad) return bad;
        await U.tap('note', { visit_id: o.visit_id || '', property_id: o.property_id || '', payload: { text: o.text } });
        return { ok: true, toast: 'Note saved' };
      }
      case 'clock': await U.clockDo(o.type, f2kind(p)); return { ok: true, toast: { clock_in: 'Clocked in', clock_out: 'Clocked out', break_start: 'Break started', break_end: 'Break ended' }[o.type] };
      case 'onTheWay': return need(o.visit_id, 'Open the stop first.') || call('onTheWay', { visit_id: o.visit_id }, d => ({ toast: 'Texted: on the way' + (d.to ? ' (' + d.to + ')' : '') }));
      case 'createRule': return need(o.property_id, 'Pick the client and property.') || need(o.title, 'Give the job a title.') || need(Number.isInteger(o.price_cents), 'Enter the price per visit.') ||
        need(/^\d{4}-\d{2}-\d{2}$/.test(o.effective_from || ''), 'Pick the start date.') ||
        call('createRule', Object.assign({ property_id: o.property_id, title: o.title, price_cents: o.price_cents, frequency: o.frequency || 'Weekly', effective_from: o.effective_from, crew: o.crew },
          o.item_id ? { item_id: o.item_id } : {}, o.effective_to ? { effective_to: o.effective_to } : {}, o.weekday ? { weekday: o.weekday } : {}, o.allow_duplicate ? { allow_duplicate: true } : {}),
          d => ({ toast: 'Recurring job added · ' + (Number(d.visits_created) || 0) + ' visit(s) on the schedule', go: o.client_id ? '#/client/' + encodeURIComponent(o.client_id) : '' }));
    }
    return { ok: false, error: { code: 'validation', message: 'Nothing to create.' } };
  }
  const f2kind = p => (p.fields && p.fields.kind) || '';

  /* ---------- pass 22: season change by voice: dry run first, Apply is a separate tap ---------- */
  function seasonSheet(p, f0) {
    if (U.isCrew() || !U.seasonPreview) { toast('Season changes are for the office.'); closeSheet(); return; }
    const flt = Object.assign({}, f0.filter || {}), byDate = !!f0.effective_to;
    const tc = inp('vf-sea-title', flt.title_contains || '', 'text'), crew = sel('vf-sea-crew', [['', 'All crews']].concat(CREWS), flt.crew || '');
    const wk = inp('vf-sea-weeks', byDate ? '' : String(f0.weeks || ''), 'number', { min: '-12', max: '12', step: '1', inputmode: 'numeric' }), dt = inp('vf-sea-date', f0.effective_to || '', 'date');
    const host = el('div', { id: 'vsea-host', 'aria-live': 'polite' });
    const args = () => {
      const f = Object.assign({}, flt); delete f.title_contains; delete f.crew;
      if (tc.value.trim()) f.title_contains = tc.value.trim();
      if (crew.value) f.crew = crew.value;
      return Object.assign({ filter: f }, dt.value ? { effective_to: dt.value } : { weeks: Math.round(Number(wk.value) || 0) });
    };
    const run = () => {
      const a = args();
      if (!a.effective_to && !a.weeks) { host.replaceChildren(el('p', { class: 'error', role: 'alert' }, 'Give the weeks (+ longer, − shorter) or an end date.')); return; }
      U.seasonPreview(host, a, { idp: 'vsea', afterUndo: () => U.render(), onApplied: data => { closeSheet(); U.seasonApplied(data, () => U.render()); U.render(); } });
    };
    openSheet('voice', 'form-sheet voice-sheet', el('h2', {}, p.label), el('p', { class: 'muted small', id: 'voice-heard' }, '“' + p.transcript + '” · ' + (p.source === 'ai' ? 'AI draft' : 'simple parser')),
      el('p', { id: 'voice-summary' }, p.summary), ...(p.warnings || []).map(w => el('p', { class: 'note small voice-warn' }, w)),
      el('div', { class: 'voice-fields' }, el('div', { class: 'grid2' }, field('Name contains', tc), field('Crew', crew)),
        el('div', { class: 'grid2' }, field('Weeks (+/−)', wk), field('Or end on', dt))),
      host, el('div', { class: 'grid2' }, btn('Preview again', run, 'btn-ghost', { id: 'voice-preview' }), btn('Cancel', closeSheet, 'btn-ghost', { id: 'voice-cancel' })));
    run();   // the dry run, at once: nothing is written until its Apply is tapped
  }
})();

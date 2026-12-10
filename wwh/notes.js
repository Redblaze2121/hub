/* notes.js — pass 29 (BUILD_BRIEF_PASS29 §5, Builder A): account notes, internal and client-visible, plus the shared message sheet.
 *   U.clientNotesBlock({client_id})   client page (Owner / Office): "Account notes", a closed section that loads when opened (listClientNotes
 *                       {client_id}; the page stays at 2 calls): body, author's first name + when, "Internal" or "Client sees this", Pending /
 *                       Hidden, "Crew see it". Pending client notes (written by crew) get Approve / Hide; a shown client note gets Hide; an internal
 *                       note gets Show to crew / Hide from crew; Edit while can_edit (author within 15 min, or Owner / Office). Composer: Internal by
 *                       default; choosing Client shows "The client will see this on their account page."; office notes are NOT shown to crew unless
 *                       "Show to crew" is ticked.
 *   U.crewNotesBlock(stop, again)   crew Job screen: listClientNotes {visit_id} (one call; saved for offline) = the notes the server lets crew see
 *                       (crew-written, office notes marked crew_visible; never Hidden, never emails) + the composer (needs a connection). A
 *                       client-visible note from crew starts Pending unless the person has post_client_notes.
 *   U.messageSheet(o)   one sheet to write a message to a client: Text or Email (o.bodies {text, email}: a draft per channel), subject (email),
 *                       the body (a DRAFT the person edits), Copy and Send. Send asks once in plain words, then o.send(subject, body) or
 *                       sendClientMessage {client_id, channel, subject?, body, context?} -> {sent, to_masked, blocked_reason?} (ASSUMED: not in
 *                       Builder S's shapes). Nothing is ever sent without that tap.
 * Calls (Builder S): addClientNote {client_id? | visit_id?, visibility, body, crew_visible?} -> {note, pending, client_sees}; listClientNotes
 *        {client_id? | visit_id?} -> {notes, counts {total, pending}}; setClientNoteStatus {note_id, status?, crew_visible?} -> {note};
 *        editClientNote {note_id, body} -> {note}. note = {note_id, client_id, visibility, body, status, crew_visible, author_name (first name),
 *        author_role, created_at, can_edit}.
 * textContent only, never innerHTML with data. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, chip, toast, screen, errMsg, fmtWhen, openSheet, closeSheet } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const office = () => !!U.me() && (U.me().role === 'Owner' || U.me().role === 'Office');
  const isNet = e => !!e && (e.code === 'network' || /^network/.test(A.errText(e)));
  const MAX = 1000, CLIENT_LINE = 'The client will see this on their account page.';
  const firstName = s => String(s || '').trim().split(/\s+/)[0] || '';
  let seq = 0;

  /* ---------- the composer (office and crew) ---------- */
  function composer(o) {
    const id = 'cn-' + (++seq), crew = !!o.crew;
    const ta = el('textarea', { id: id + '-body', rows: '3', maxlength: String(MAX), placeholder: crew ? 'e.g. Back gate sticks; lift it to open' : 'Note about this account' });
    const count = el('span', { class: 'muted small cn-count', id: id + '-count' }, '0 / ' + MAX);
    // a two-way finger-sized switch (role radio): Internal (default) | Client
    let visV = 'Internal';
    const vis = v => btn(v, () => { visV = v; sync(); }, 'btn-toggle btn-sm cn-vis-btn', { role: 'radio', id: id + '-vis-' + v.toLowerCase(), 'data-vis': v, 'aria-checked': String(v === 'Internal') });
    const vi = vis('Internal'), vc = vis('Client');
    Object.defineProperty(vc, 'checked', { get: () => visV === 'Client', set: on => { visV = on ? 'Client' : 'Internal'; } });
    Object.defineProperty(vi, 'checked', { get: () => visV === 'Internal', set: on => { visV = on ? 'Internal' : 'Client'; } });
    const line = el('p', { class: 'note small cn-client-line', id: id + '-line', hidden: true }, CLIENT_LINE + (crew && !U.can('post_client_notes') ? ' The office checks it first.' : ''));
    const crewBox = !crew ? el('input', { type: 'checkbox', id: id + '-crew' }) : null;
    const crewLbl = crewBox ? U.tip(el('label', { class: 'check', for: id + '-crew', id: id + '-crew-l' }, crewBox, el('span', {}, 'Show to crew')), 'Crew see this note on the Job screen at this client. Off: office only.') : null;
    const sync = () => { line.hidden = !vc.checked; if (crewLbl) crewLbl.hidden = vc.checked; count.textContent = ta.value.length + ' / ' + MAX;
      [vi, vc].forEach(b => b.setAttribute('aria-checked', String(b.dataset.vis === visV))); };
    ta.addEventListener('input', sync);
    const out = el('div', { id: id + '-out', 'aria-live': 'polite' });
    const save = btn('Add note', async () => {
      const body = ta.value.trim();
      if (!body) { fill(out, el('p', { class: 'error', role: 'alert' }, 'Write the note first.')); ta.focus(); return; }
      const visibility = vc.checked ? 'Client' : 'Internal';
      if (visibility === 'Client' && !confirm('The client will see this note on their account page' + (crew && !U.can('post_client_notes') ? ' once the office approves it' : '') + ':\n\n"' + body.slice(0, 200) + (body.length > 200 ? '…' : '') + '"\n\nAdd it?')) return;
      save.disabled = true; fill(out, el('p', { class: 'muted small' }, 'Saving…'));
      const args = Object.assign({ visibility, body }, o.client_id ? { client_id: o.client_id } : {}, o.property_id ? { property_id: o.property_id } : {}, o.visit_id ? { visit_id: o.visit_id } : {},
        crewBox && visibility === 'Internal' && crewBox.checked ? { crew_visible: true } : {});
      const r = await A.call('addClientNote', args);
      save.disabled = false;
      if (!r.ok) return fill(out, el('p', { class: 'error', role: 'alert' }, isNet(r.error) ? 'Saving a note needs a connection. Try again when you have signal.' : errMsg(r.error)));
      const n = (r.data && r.data.note) || {}, pend = r.data && (r.data.pending === true || n.status === 'Pending');
      ta.value = ''; vi.checked = true; if (crewBox) crewBox.checked = false; sync(); fill(out);
      toast(pend ? 'Note saved. The office checks it before the client sees it.' : visibility === 'Client' ? 'Note saved. The client sees it on their account page.' : 'Note saved (internal)');
      if (o.done) o.done(n);
    }, 'btn-primary btn-sm', { id: id + '-save' });
    return el('div', { class: 'cn-compose', id: id, 'data-compose': crew ? 'crew' : 'office' },
      el('label', { for: ta.id }, crew ? 'Note for this account' : 'Add a note'), ta, count,
      el('div', { class: 'row cn-vis', role: 'radiogroup', 'aria-label': 'Who sees it' },
        U.tip(vi, 'Only Wright Way sees it' + (crew ? ' (office, and crew if shown to crew)' : '')), U.tip(vc, 'Shown to the client on their account page')),
      line, crewLbl, el('div', { class: 'row' }, save), out);
  }

  /* ---------- one note row ---------- */
  function noteRow(n, reload, opts) {
    opts = opts || {};
    const out = el('div', { 'aria-live': 'polite' }), pending = n.status === 'Pending', hidden = n.status === 'Hidden', client = n.visibility === 'Client';
    const set = async (args, b, said) => {
      b.disabled = true;
      // pass 29b: approving names the version the person read (rev); a note edited meanwhile answers note_changed -> say so and reload
      const r = await A.call('setClientNoteStatus', Object.assign({ note_id: n.note_id }, args, n.rev !== undefined && n.rev !== '' ? { rev: n.rev } : {}));
      b.disabled = false;
      if (!r.ok && r.error && r.error.code === 'note_changed') { toast('This note was changed — reload it'); fill(out, el('p', { class: 'error', role: 'alert', 'data-note-changed': n.note_id }, 'This note was changed — reload it')); setTimeout(reload, 1200); return; }
      if (!r.ok) return fill(out, errBox(r.error));
      toast(said); reload();
    };
    const acts = [];
    if (opts.office) {
      if (pending) acts.push(btn('Approve', e => set({ status: 'Shown' }, e.currentTarget, 'Approved: the client sees it now'), 'btn-primary btn-sm', { 'data-approve': n.note_id, 'aria-label': 'Approve: the client will see this note' }),
        btn('Hide', e => { if (confirm('Hide this note? The client will not see it. It stays in the Hub as hidden.')) set({ status: 'Hidden' }, e.currentTarget, 'Hidden'); }, 'btn-ghost btn-sm', { 'data-hide': n.note_id }));
      else if (!hidden && client) acts.push(btn('Hide', e => { if (confirm('Hide this note from the client\'s account page? It stays in the Hub as hidden.')) set({ status: 'Hidden' }, e.currentTarget, 'Hidden from the client'); }, 'btn-ghost btn-sm', { 'data-hide': n.note_id }));
      else if (hidden) acts.push(btn('Show again', e => set({ status: 'Shown' }, e.currentTarget, client ? 'Shown: the client sees it again' : 'Shown again'), 'btn-ghost btn-sm', { 'data-show': n.note_id }));
      if (!client && !hidden) acts.push(U.tip(btn(n.crew_visible ? 'Hide from crew' : 'Show to crew', e => set({ crew_visible: !n.crew_visible }, e.currentTarget, n.crew_visible ? 'Crew no longer see it' : 'Crew see it now'),
        'btn-ghost btn-sm', { 'data-crew': n.note_id, 'aria-pressed': String(!!n.crew_visible) }), n.crew_visible ? 'Crew see this on the Job screen; tap to make it office only' : 'Office only now; tap so crew see it on the Job screen'));
    }
    if (n.can_edit && !hidden) acts.push(btn('Edit', () => editPanel(n, row, reload), 'btn-ghost btn-sm', { 'data-edit': n.note_id }));
    const who = firstName(n.author_name || n.created_by_name);   // Builder S: author_name is a first name (never an email)
    const row = el('li', { class: 'cn-note' + (pending ? ' cn-pending' : '') + (hidden ? ' cn-hidden' : ''), 'data-note': n.note_id, 'data-vis': n.visibility, 'data-status': n.status || '' },
      el('div', { class: 'row between' }, el('span', { class: 'row cn-tags' },
        client ? el('span', { class: 'chip chip-started', title: 'Shown on the client\'s account page' }, 'Client sees this') : el('span', { class: 'chip chip-planned', title: 'Only Wright Way sees it' }, 'Internal'),
        pending ? el('span', { class: 'chip chip-skipped', title: 'Waits for the office before the client sees it' }, 'Pending') : null,
        hidden ? el('span', { class: 'chip chip-planned' }, 'Hidden') : null,
        !client && n.crew_visible && !opts.crew ? el('span', { class: 'chip chip-crew', title: 'Crew see this on the Job screen' }, 'Crew see it') : null,
        opts.withClient && n.client_name ? el('a', { href: '#/client/' + encodeURIComponent(n.client_id), class: 'small' }, n.client_name) : null),
        el('span', { class: 'muted small' }, [who, fmtWhen(n.created_at)].filter(Boolean).join(' · '))),
      el('p', { class: 'cn-body' }, n.body || ''), acts.length ? el('div', { class: 'row cn-acts' }, acts) : null, out);
    return row;
  }
  function editPanel(n, row, reload) {
    const ta = el('textarea', { id: 'cn-edit-' + n.note_id, rows: '3', maxlength: String(MAX) }, n.body || ''), out = el('div', { 'aria-live': 'polite' });
    const save = btn('Save', async () => {
      const body = ta.value.trim();
      if (!body) return fill(out, el('p', { class: 'error' }, 'A note cannot be empty. Hide it instead.'));
      save.disabled = true;
      const r = await A.call('editClientNote', Object.assign({ note_id: n.note_id, body }, n.rev !== undefined && n.rev !== '' ? { rev: n.rev } : {}));
      save.disabled = false;
      if (!r.ok && r.error && r.error.code === 'note_changed') { fill(out, el('p', { class: 'error', role: 'alert' }, 'This note was changed — reload it')); setTimeout(reload, 1200); return; }
      if (!r.ok) return fill(out, errBox(r.error));
      toast('Note changed'); reload();
    }, 'btn-primary btn-sm', { id: 'cn-edit-save-' + n.note_id });
    const box = el('div', { class: 'panel cn-editbox' }, el('label', { for: ta.id }, 'Change the note'), ta, n.visibility === 'Client' ? el('p', { class: 'note small' }, CLIENT_LINE) : null,
      el('div', { class: 'row' }, save, btn('Cancel', () => box.remove(), 'btn-ghost btn-sm')), out);
    row.append(box); ta.focus();
  }

  /* ---------- client page (Owner / Office): a closed section that loads when opened (the client page stays at 2 calls) ---------- */
  const noteOpen = {};
  function clientNotesBlock(o) {
    if (!office() || !o.client_id) return null;
    const cid = o.client_id, box = el('div', { id: 'cn-box' }, el('p', { class: 'muted small' }, 'Loading…'));
    const load = async () => {
      const r = await A.fetchFor('listClientNotes', { client_id: cid });
      if (!box.isConnected && wrap.dataset.drawn) return;
      if (!r.ok) { delete wrap.dataset.loaded; return fill(box, errBox(r.error)); }
      const notes = (r.data.notes || []).slice().sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
      const pend = Number(r.data.counts && r.data.counts.pending) || notes.filter(n => n.status === 'Pending').length;
      sumN.textContent = notes.length ? ' · ' + notes.length + (pend ? ', ' + pend + ' to check' : '') : '';
      wrap.dataset.drawn = '1';
      fill(box, notes.length ? el('ul', { class: 'plain cn-list', id: 'cn-list' }, notes.map(n => noteRow(n, reload, { office: true }))) : el('p', { class: 'muted', id: 'cn-none' }, 'No notes yet.'),
        composer({ client_id: cid, done: reload }));
    };
    const reload = () => { A.forceFresh(); load(); };
    const sumN = el('span', { class: 'muted cn-sum-n' });
    const wrap = el('details', { class: 'card lazy', id: 'client-notes', open: !!noteOpen[cid], ontoggle: () => { noteOpen[cid] = wrap.open; if (wrap.open && !wrap.dataset.loaded) { wrap.dataset.loaded = '1'; load(); } } },
      el('summary', { id: 'cn-sum' }, 'Account notes', sumN), box);
    U.tip(wrap.querySelector('summary'), 'Internal notes and notes the client sees on their account page');
    return wrap;
  }

  /* ---------- crew Job screen: listClientNotes {visit_id} (one call, saved per person for offline) ---------- */
  const crewOpen = {};
  function crewNotesBlock(s, again) {
    if (!s || !s.visit || !s.visit.visit_id) return null;
    const vid = s.visit.visit_id, list = el('div', { id: 'job-notes-body' }, el('p', { class: 'muted small' }, 'Loading notes…'));
    const draw = r => {
      if (!r.ok) return fill(list, el('p', { class: 'muted small', id: 'job-notes-off' }, isNet(r.error) ? 'Account notes need a connection.' : errMsg(r.error)));
      const notes = (r.data.notes || []).slice().sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
      fill(list, notes.length ? el('ul', { class: 'plain cn-list', id: 'job-notes-list' }, notes.map(n => noteRow(n, again, { crew: true }))) : el('p', { class: 'muted small', id: 'job-notes-none' }, 'No notes for this account.'));
    };
    // closed until tapped: opening the Job costs no call (property_media and the rest ride on getToday); one listClientNotes when opened
    const load = () => { if (wrap.dataset.loaded) return; wrap.dataset.loaded = '1'; A.fetchFor('listClientNotes', { visit_id: vid }).then(r => { if (list.isConnected) draw(r); }); };
    const wrap = el('details', { class: 'card lazy', id: 'job-acct-notes', open: !!crewOpen[vid], ontoggle: () => { crewOpen[vid] = wrap.open; if (wrap.open) load(); } },
      el('summary', { id: 'job-notes-sum' }, 'Account notes'), list,
      U.can('add_photos_notes') ? composer({ crew: true, visit_id: vid, done: () => { A.forceFresh(); again(); } }) : null);
    if (crewOpen[vid]) load();
    return wrap;
  }

  /* ---------- the message sheet (a DRAFT a person sends) ---------- */
  async function messageSheet(o) {
    o = o || {};
    await new Promise(r => setTimeout(r, 0));   // after the tap that opened it has passed the page's click-outside handler
    const id = 'ms';
    let channel = o.channel === 'text' ? 'text' : 'email';
    const subj = el('input', { id: id + '-subject', type: 'text', maxlength: '150', value: o.subject || '' });
    const body = el('textarea', { id: id + '-body', rows: '7', maxlength: '1600' }, o.body || '');
    const out = el('div', { id: id + '-out', 'aria-live': 'polite' });
    const subjF = el('div', { class: 'fld', id: id + '-subj-f' }, el('label', { for: subj.id }, 'Subject'), subj);
    const chan = o.email_only ? null : el('div', { class: 'seg', role: 'group', 'aria-label': 'Send as' },
      ['email', 'text'].map(c => btn(c === 'email' ? 'Email' : 'Text', () => {
        // a draft per channel (o.bodies {text, email}): switching swaps it while the person has not changed it
        if (o.bodies && c !== channel && body.value === String(o.bodies[channel] || '') && o.bodies[c] !== undefined) body.value = o.bodies[c];
        channel = c; drawChan(); }, 'btn-toggle btn-sm', { id: id + '-ch-' + c, 'aria-pressed': String(channel === c) })));
    const drawChan = () => { subjF.hidden = channel !== 'email'; if (chan) chan.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.id === id + '-ch-' + channel))); };
    const copy = btn('Copy', async () => { try { await navigator.clipboard.writeText(body.value); toast('Copied'); } catch (e) { toast('Select the text and copy it'); } }, 'btn-ghost', { id: id + '-copy' });
    const send = btn('Send', async () => {
      const text = body.value.trim();
      if (!text) return fill(out, el('p', { class: 'error', role: 'alert' }, 'The message is empty.'));
      if (channel === 'email' && !subj.value.trim()) return fill(out, el('p', { class: 'error', role: 'alert' }, 'Add a subject.'));
      if (!confirm('Send this ' + (channel === 'email' ? 'email' : 'text') + ' to ' + (o.client_name || 'the client') + ' now?')) return;
      send.disabled = true; fill(out, el('p', { class: 'muted small' }, 'Sending…'));
      const r = o.send ? await o.send(subj.value.trim(), text, channel) : await A.call('sendClientMessage', Object.assign({ client_id: o.client_id, channel, body: text },
        channel === 'email' ? { subject: subj.value.trim() } : {}, o.context ? { context: o.context } : {}));
      send.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      const d = r.data || {};
      if (!d.sent) return fill(out, el('p', { class: 'error', id: id + '-blocked' }, 'Not sent' + (d.blocked_reason === 'test_mode' ? ': test mode (only test addresses receive messages)' : d.blocked_reason ? ': ' + String(d.blocked_reason).replace(/_/g, ' ') : '') + (d.to_masked ? ' · ' + d.to_masked : '')));
      closeSheet(); toast('Sent to ' + (d.to_masked || o.client_name || 'the client'));
      if (o.done) o.done(d);
    }, 'btn-primary', { id: id + '-send' });
    openSheet('message', 'form-sheet message-sheet', el('h2', {}, o.title || 'Message' + (o.client_name ? ': ' + o.client_name : '')),
      o.client_name && o.title ? el('p', { class: 'muted small' }, 'To ' + o.client_name + (o.to_masked ? ' · ' + o.to_masked : '')) : null,
      chan, subjF, el('div', { class: 'fld' }, el('label', { for: body.id }, 'Message (a draft: change anything)'), body),
      el('p', { class: 'muted small', id: id + '-note' }, o.note || 'Nothing is sent until you tap Send.'), out,
      el('div', { class: 'grid3 ms-acts' }, send, copy, btn('Close', closeSheet, 'btn-ghost', { id: id + '-close' })));
    drawChan();
    body.focus();
  }

  Object.assign(U, { clientNotesBlock, crewNotesBlock, messageSheet, noteComposer: composer });
})();

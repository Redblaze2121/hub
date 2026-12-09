/* recap.js — pass 25 (BUILD_BRIEF_PASS25 §3, Builder A): the post-visit recap to the client (photos + what was done), tap to send. Owner + Office
 * only: the crew app never loads these screens and the server refuses Crew.
 *   Dashboard   a "Recaps ready (N)" card (getDashboard flags.recaps_ready, no call of its own; a server without that field: listRecapReady's
 *               ready_count, asked quietly 3.5 s after the screen) -> #/recaps. Rows that cannot go (why_not) show greyed with the reason.
 *   #/recaps    listRecapReady {date} (one call): one row per Done visit with photos or a crew note, recap not sent, client with an own address.
 *               Each row: Preview (buildVisitRecap on the tap: subject, the text the client gets with the [account page link] placeholder as a
 *               chip, the photos — tap one to leave it out, 4 at most — and an optional line), Send (sendVisitRecap {visit_id, note?, media_ids?}).
 *               "Send N recaps" (one confirm): rows changed in their preview go one by one (sendVisitRecap with their photos / line), the rest in one
 *               sendVisitRecaps {visit_ids}. Every row keeps its outcome on screen: "Sent to j…@domain" or "Not sent: <why>" (test mode, …).
 *   Pass 25b (Codex 12-08g U6 / U2 / U3): a row counts as REVIEWED once its preview has been opened (built and shown). "Send N recaps" counts and
 *               sends only reviewed rows — sendVisitRecaps {items: [{visit_id, media_ids (the photos left in), note?, to_ref, reviewed: true}]}, in chunks of
 *               25 — and with none reviewed it says "Open a recap to review it before sending". Every send carries the preview's to_ref; the server
 *               answers recipient_changed / photos_changed when something changed since (the row then asks to open it again: its preview is
 *               dropped), and uncertain when an earlier send was interrupted (held: "check the Sent folder").
 *   #/recaps/visit/<id>  one visit's recap (the "Send recap" shortcut after an Owner / Office Mark done, and "Send recap…" on a Done visit page).
 *   U.recapShortcut(visit_id, text)  the toast after Mark done with a "Send recap" button.
 * Every send goes through the server's sendMailOut_ (test mode blocks every address not on the test list); nothing is sent without a tap. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, toast, errMsg, screen, fmtTime, fmtWhen, ymdAdd, dow } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const today = () => U.me().today;
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const nice = d => (isYmd(d) ? dow(d) + ' ' + new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const MAX_PHOTOS = 4;
  const office = () => !!U.me() && U.me().role !== 'Crew' && !U.crewUi();
  const WHY = {
    test_mode: 'Not sent: test mode (only test addresses receive mail)', already_sent: 'Already sent', just_sent: 'Already sent', no_address: 'Not sent: no email address on file',
    do_not_contact: 'Not sent: the client is marked do not contact', quota: 'Not sent: today\'s mail limit is used up. Try tomorrow.', busy: 'Not sent: the server is busy. Try again in a minute.',
    failed: 'Not sent: the email failed. Try again.', too_large: 'Not sent: the photos are too big together. Leave one out.', no_content: 'Not sent: no photos or crew note to send',
    not_done: 'Not sent: the visit is not Done yet',
    // pass 25b (Codex 12-08g)
    recipient_changed: 'Not sent: the client\'s email address changed. Open the recap again to check who it goes to',
    photos_changed: 'Not sent: the photos changed. Open the recap again to check them',
    uncertain: 'Held: an earlier send of this recap was interrupted and may have gone out. Check the Sent folder (a task was made)',
    review_required: 'Not sent: open the recap to review it first', duplicate: 'Not sent: listed twice',
    // pass 26c (Codex W5): every send carries the server's preview_ref from buildVisitRecap; a stale / unknown one -> the preview is built again
    preview_changed: 'Not sent: the recap changed since you looked. Here it is again: check it, then send'
  };
  const AGAIN = ['recipient_changed', 'photos_changed', 'preview_changed', 'review_required'];
  const REBUILD = ['preview_changed'];   // pass 26c: the row builds its preview again at once and shows it   // the row builds its preview again at once and shows it   // the row's preview is out of date: dropped, so the person looks again before sending
  const whyText = (r, to) => (WHY[r] || 'Not sent: ' + String(r || 'unknown reason').replace(/_/g, ' ')) + (to ? ' · ' + to : '');

  /* ---------- Dashboard card ---------- */
  const baseFlags = U.extraFlags;
  const recapCard = (fcard, n) => fcard(n, 'Recaps ready (' + n + ')', 'photos + what was done · review, tap to send', '#/recaps', '', 'flag-recaps');
  U.extraFlags = (d, fcard, owner) => {
    const out = baseFlags ? baseFlags(d, fcard, owner) : [], f = (d && d.flags) || {};
    if (f.recaps_ready !== undefined) { const n = Number(f.recaps_ready) || 0; if (n > 0) out.push(recapCard(fcard, n)); return out; }
    // a server whose getDashboard has no flags.recaps_ready: the count (listRecapReady ready_count) comes a few seconds after the screen, quietly
    const seq = U.navSeq();
    setTimeout(async () => {
      if (seq !== U.navSeq() || !office()) return;
      const r = await A.fetchFor('listRecapReady', { date: today() }, { quiet: true }).catch(() => null);
      const n = r && r.ok ? Number(r.data.ready_count !== undefined ? r.data.ready_count : (r.data.visits || []).filter(v => v.can_send !== false).length) || 0 : 0;
      const box = document.querySelector('#dash-flags');
      if (!n || seq !== U.navSeq() || !box || document.getElementById('flag-recaps')) return;
      let cards = box.querySelector('.fcards');
      if (!cards) { cards = el('div', { class: 'fcards' }); box.replaceChildren(cards); }
      cards.append(recapCard((n0, l, sub, href, tone, id) => el('a', { class: 'fcard', href, id }, el('strong', { class: 'fcard-n' }, String(n0)), el('span', { class: 'fcard-l' }, l), el('span', { class: 'fcard-s' }, sub)), n));
    }, 3500);
    return out;
  };

  /* ---------- the toast after Mark done ---------- */
  function recapShortcut(visitId, text) {
    document.querySelectorAll('.toast-act').forEach(t => t.remove());
    const t = el('div', { class: 'toast toast-act', role: 'status', id: 'recap-toast' }, el('span', {}, text || 'Done'),
      btn('Send recap', () => { t.remove(); location.hash = '#/recaps/visit/' + encodeURIComponent(visitId); }, 'btn-sm toast-btn', { id: 'recap-toast-go' }));
    document.body.append(t); setTimeout(() => t.remove(), 10000);
  }

  /* ---------- one row ---------- */
  // st = {preview, sel:[media_id], def:[media_id], note, outcome, reviewed}; kept per visit while the page is open
  // pass 25b (U6): reviewed = the preview was opened (built and shown) since the last change the server reported
  function outcomeSeen(st, r) {
    st.outcome = r;
    if (r && AGAIN.indexOf(r.blocked_reason) >= 0) { st.preview = null; st.reviewed = false; }
  }
  function sayOutcome(out, r) {
    out.dataset.state = r.sent ? 'sent' : r.blocked_reason || (r.error ? 'error' : 'not_sent');
    out.className = 'small recap-out' + (r.sent ? ' ok' : ' error');
    out.textContent = r.sent ? 'Sent to ' + (r.to_masked || 'the client') + (Number(r.photos_attached) ? ' · ' + plural(Number(r.photos_attached), 'photo') : '')
      : r.error ? 'Not sent: ' + r.error : whyText(r.blocked_reason, r.to_masked);
  }
  function rowEl(v, st, opts) {
    const id = v.visit_id, prevBox = el('div', { class: 'recap-preview', id: 'rp-' + id, hidden: true });
    const out = el('p', { class: 'small recap-out', id: 'ro-' + id, role: 'status', 'aria-live': 'polite' });
    if (st.outcome) sayOutcome(out, st.outcome);
    const sent = () => !!(st.outcome && (st.outcome.sent || st.outcome.blocked_reason === 'already_sent'));
    // pass 26c (W5): Send stays off until this row's preview was built and shown (the server's preview_ref goes with the send)
    const sync = () => { send.disabled = v.can_send === false || sent() || !st.reviewed || !st.preview || !st.preview.preview_ref || !!st.dirty; send.title = !st.reviewed && !sent() ? 'Open Preview first' : ''; };
    const send = btn('Send', async () => {
      if (!st.reviewed || !st.preview) return sync();
      send.disabled = true; out.className = 'small recap-out muted'; out.textContent = 'Sending…'; out.dataset.state = 'sending';
      const r = await sendOne(v, st);
      outcomeSeen(st, r); sayOutcome(out, r);
      if (r && AGAIN.indexOf(r.blocked_reason) >= 0 && !prevBox.hidden) { prevBox.hidden = true; prev.setAttribute('aria-expanded', 'false'); }
      if (r && REBUILD.indexOf(r.blocked_reason) >= 0) { prevBox.hidden = false; prev.setAttribute('aria-expanded', 'true'); await drawPreview(prevBox, v, st, reviewed); }
      li.dataset.reviewed = String(!!st.reviewed); sync();
      if (opts.onSent) opts.onSent();
    }, 'btn-primary recap-send', { 'data-visit': id, 'aria-label': 'Send the recap to ' + v.client_name });
    const reviewed = () => { sync(); if (opts.onReviewed) opts.onReviewed(); };
    const prev = btn('Preview', () => {
      if (!prevBox.hidden) { prevBox.hidden = true; prev.setAttribute('aria-expanded', 'false'); return; }
      prevBox.hidden = false; prev.setAttribute('aria-expanded', 'true'); drawPreview(prevBox, v, st, reviewed);
    }, 'btn-ghost recap-prev', { 'data-visit': id, 'aria-expanded': 'false', 'aria-controls': prevBox.id });
    const li = el('li', { class: 'recap-row card' + (v.can_send === false && !st.outcome ? ' recap-off' : ''), 'data-visit': id, id: 'rr-' + id, 'data-reviewed': String(!!st.reviewed) },
      el('div', { class: 'row between' }, el('strong', {}, v.client_name || '', ' ', U.testChip(v)), el('span', { class: 'muted small' }, v.done_at ? 'Done ' + fmtTime(v.done_at) : '')),   // pass 28: TEST
      el('div', { class: 'muted small' }, [U.cleanTitle ? U.cleanTitle(v.title) : v.title, v.property_label].filter(Boolean).join(' · ')),
      el('div', { class: 'small recap-meta' }, (Number(v.photo_count) ? plural(Number(v.photo_count), 'photo') : 'No photos · crew note') + (v.to_masked ? ' · to ' + v.to_masked : '')),
      v.can_send === false ? el('p', { class: 'note small recap-why' }, whyText(v.why_not)) : null,
      el('div', { class: 'grid2 recap-acts' }, prev, send), prevBox, out);
    sync();
    if (opts.open) { prevBox.hidden = false; prev.setAttribute('aria-expanded', 'true'); drawPreview(prevBox, v, st, reviewed); }
    return li;
  }
  async function drawPreview(box, v, st, onReviewed) {
    if (!st.preview) {
      fill(box, el('p', { class: 'muted small' }, 'Building the recap…'));
      // pass 25b: always the server's current preview (address, photos) — never a saved copy of an older one
      const r = await A.call('buildVisitRecap', Object.assign({ visit_id: v.visit_id }, st.built ? { media_ids: st.sel.slice() } : {}, st.note.trim() ? { note: st.note.trim() } : {}));   // pass 26c: the choice already made
      if (!r.ok) return fill(box, errBox(r.error));
      setPreview(st, r.data);
    }
    /* pass 26c (W5): the preview_ref covers exactly the photos chosen and the line; a change asks buildVisitRecap {visit_id, media_ids, note} again
     * (after a short pause), and Send waits for the new preview_ref (st.dirty) */
    let tmr = null, seqB = 0;
    const rebuild = () => {
      st.dirty = true; if (onReviewed) onReviewed();
      clearTimeout(tmr);
      tmr = setTimeout(async () => {
        const my = ++seqB, r = await A.call('buildVisitRecap', Object.assign({ visit_id: v.visit_id, media_ids: st.sel.slice() }, st.note.trim() ? { note: st.note.trim() } : {}));
        if (my !== seqB) return;
        if (!r.ok) { toast(errMsg(r.error)); return; }
        Object.assign(st.preview, { preview_ref: r.data.preview_ref, body_text: r.data.body_text, to_ref: r.data.to_ref || st.preview.to_ref, preview_expires_at: r.data.preview_expires_at });
        st.dirty = false;
        const bt = box.querySelector('.msg-preview'); if (bt && U.msgPreview) bt.replaceWith(U.msgPreview(r.data.body_text)); else if (bt) bt.textContent = r.data.body_text || '';
        if (onReviewed) onReviewed();
      }, 500);
    };
    const p = st.preview, photos = p.photos || [];
    const count = el('p', { class: 'small', id: 'rpc-' + v.visit_id });
    const max = st.max || MAX_PHOTOS;
    const sayCount = () => { count.textContent = photos.length ? st.sel.length + ' of ' + photos.length + ' photo' + (photos.length === 1 ? '' : 's') + ' go · tap a photo to leave it out' + (photos.length > max ? ' (' + max + ' at most)' : '') : 'No photos: the text goes alone.'; };
    const ph = photos.map((m, k) => {
      const b = btn('', () => {
        const i = st.sel.indexOf(m.media_id);
        if (i >= 0) st.sel.splice(i, 1);
        else if (st.sel.length >= (st.max || MAX_PHOTOS)) return toast((st.max || MAX_PHOTOS) + ' photos at most: leave one out first');
        else st.sel = photos.map(x => x.media_id).filter(x => x === m.media_id || st.sel.indexOf(x) >= 0);
        b.setAttribute('aria-pressed', String(st.sel.indexOf(m.media_id) >= 0)); sayCount(); rebuild();
      }, 'recap-ph', { 'data-media': m.media_id, 'aria-pressed': String(st.sel.indexOf(m.media_id) >= 0), 'aria-label': 'Photo ' + (k + 1) + ' of ' + photos.length });
      b.append(m.thumb ? el('img', { src: m.thumb, alt: '', loading: 'lazy', width: '160', height: '120', referrerpolicy: 'no-referrer', onerror: e => { e.currentTarget.remove(); } }) : el('span', { class: 'recap-ph-n' }, 'Photo ' + (k + 1)),
        el('span', { class: 'recap-ph-mark', 'aria-hidden': 'true' }, '✓'));
      return el('li', {}, b);
    });
    const note = el('textarea', { id: 'rn-' + v.visit_id, rows: '2', maxlength: '500', placeholder: 'e.g. We also cleared the gutters by the gate.' }, st.note || '');
    note.addEventListener('input', () => { st.note = note.value; rebuild(); });
    sayCount();
    fill(box, el('p', { class: 'small recap-subj' }, el('span', { class: 'muted' }, 'Subject: '), el('strong', {}, p.subject || '')),
      U.msgPreview ? U.msgPreview(p.body_text) : el('pre', { class: 'msg-preview' }, p.body_text || ''),
      photos.length ? el('ul', { class: 'plain recap-photos', id: 'rph-' + v.visit_id }, ph) : null, count,
      el('div', { class: 'fld' }, el('label', { for: note.id }, 'Add a line (optional, goes above the sign-off)'), note));
    // pass 25b (U6): shown = reviewed; the row may now go in "Send N recaps"
    st.reviewed = true;
    const li = box.closest ? box.closest('li.recap-row') : null;
    if (li) li.dataset.reviewed = 'true';
    if (onReviewed) onReviewed();
  }
  // the server marks its default choice (photos[].chosen, the first max_photos); an older reply without it: the first 4
  function setPreview(st, d) {
    const ph = d.photos || [], max = Number(d.max_photos) || MAX_PHOTOS, marked = ph.some(p => typeof p.chosen === 'boolean');
    st.preview = d; st.max = max; st.dirty = false; st.built = true; st.def = (Array.isArray(d.media_ids) ? d.media_ids : (marked ? ph.filter(p => p.chosen) : ph).map(p => p.media_id)).slice(0, max); st.sel = st.def.slice();
    if (typeof d.note === 'string' && d.note && !st.note) st.note = d.note;
  }
  async function sendOne(v, st) {
    const args = { visit_id: v.visit_id, media_ids: st.sel.slice() };
    if (st.note.trim()) args.note = st.note.trim();
    args.to_ref = st.preview.to_ref || '';   // pass 25b (U2): the address the person saw
    args.preview_ref = st.preview.preview_ref || '';   // pass 26c (W5): the server's reference to the preview shown (no client-set "reviewed")
    const r = await A.call('sendVisitRecap', args);
    return r.ok ? r.data : { sent: false, error: errMsg(r.error) };
  }

  /* ---------- #/recaps ---------- */
  const states = {};   // visit_id -> st, for this page load
  const stOf = id => (states[id] = states[id] || { preview: null, sel: [], def: [], max: MAX_PHOTOS, note: '', outcome: null, reviewed: false });
  const BATCH = 25;   // pass 25b (U6): the server takes 25 rows per call
  window.addEventListener('wwh:principal', () => { Object.keys(states).forEach(k => delete states[k]); });

  async function recaps(args) {
    if (!office()) return screen('Recaps', el('p', { class: 'muted' }, 'Recaps are sent by the office.'));
    if (args[0] === 'visit') return oneRecap(args[1] || '');
    const date = isYmd(args[0]) ? args[0] : today();
    screen('Recaps ready', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listRecapReady', { date }]], ([r]) => draw(r, date), { revalidate: true });
  }
  function draw(r, date) {
    const nav = el('div', { class: 'row sched-date', id: 'recap-nav' },
      el('a', { href: '#/recaps/' + ymdAdd(date, -1), class: 'btn btn-ghost btn-sm', 'aria-label': 'Day before', id: 'recap-prev-day' }, '‹'),
      el('strong', { class: 'sched-title' }, date === today() ? 'Today' : nice(date)),
      date < today() ? el('a', { href: '#/recaps/' + ymdAdd(date, 1), class: 'btn btn-ghost btn-sm', 'aria-label': 'Day after', id: 'recap-next-day' }, '›') : el('span', { class: 'recap-nav-pad' }));
    if (!r.ok) return screen('Recaps ready', nav, errBox(r.error), btn('Try again', () => recaps([date]), 'btn-primary'));
    const rows = r.data.visits || [], sum = el('p', { class: 'small', id: 'recap-sum', role: 'status', 'aria-live': 'polite' });
    const open = () => rows.filter(v => v.can_send !== false && !(stOf(v.visit_id).outcome && (stOf(v.visit_id).outcome.sent || stOf(v.visit_id).outcome.blocked_reason === 'already_sent')));
    // pass 25b (U6): only REVIEWED rows (their preview was opened) go; in chunks of 25, each with the photos left in, its line and its to_ref
    const reviewedRows = () => open().filter(v => stOf(v.visit_id).reviewed && stOf(v.visit_id).preview && stOf(v.visit_id).preview.preview_ref && !stOf(v.visit_id).dirty);
    const hint = el('p', { class: 'small muted', id: 'recap-hint', role: 'status', 'aria-live': 'polite' });
    const all = btn('', async () => {
      const go = reviewedRows();
      if (!go.length) return;
      if (!confirm('Send ' + plural(go.length, 'reviewed recap email') + ' now?\n\nEach goes to that client\'s own address with the photos you left in.')) return;
      all.disabled = true; fill(sum, 'Sending ' + plural(go.length, 'recap') + '…');
      for (let i = 0; i < go.length; i += BATCH) {
        const part = go.slice(i, i + BATCH);
        const items = part.map(v => { const st = stOf(v.visit_id), it = { visit_id: v.visit_id, media_ids: st.sel.slice() };
          if (st.note.trim()) it.note = st.note.trim(); it.to_ref = st.preview.to_ref || ''; it.preview_ref = st.preview.preview_ref || ''; return it; });   // pass 26c (W5)
        const res = await A.call('sendVisitRecaps', { items });
        if (!res.ok) part.forEach(v => { outcomeSeen(stOf(v.visit_id), { sent: false, error: errMsg(res.error) }); });
        else (res.data.results || []).forEach(x => { if (states[x.visit_id]) outcomeSeen(stOf(x.visit_id), x.error && !x.blocked_reason ? { sent: false, error: x.error } : x); });
      }
      go.forEach(v => { const out = document.getElementById('ro-' + v.visit_id), s = document.querySelector('.recap-send[data-visit="' + v.visit_id + '"]'), o = stOf(v.visit_id).outcome;
        if (out && o) sayOutcome(out, o); if (s) s.disabled = !!(o && (o.sent || o.blocked_reason === 'already_sent'));
        const li = document.getElementById('rr-' + v.visit_id); if (li) li.dataset.reviewed = String(!!stOf(v.visit_id).reviewed);
        if (!stOf(v.visit_id).preview) { const pb = document.getElementById('rp-' + v.visit_id), pr = document.querySelector('.recap-prev[data-visit="' + v.visit_id + '"]'); if (pb) pb.hidden = true; if (pr) pr.setAttribute('aria-expanded', 'false');
          // pass 26c (W5): a stale preview is built again and shown, so the person looks again before sending
          if (o && REBUILD.indexOf(o.blocked_reason) >= 0 && pr) pr.click(); } });
      summary(go);
    }, 'btn-primary', { id: 'recap-all' });
    const label = () => {
      const n = reviewedRows().length, left = open().length - n;
      all.textContent = n ? 'Send ' + plural(n, 'recap') : left ? 'Open a recap to review it before sending' : 'All recaps sent';
      all.disabled = !n;
      hint.textContent = n && left ? plural(left, 'recap') + ' not reviewed yet: open ' + (left === 1 ? 'it' : 'each') + ' to include ' + (left === 1 ? 'it' : 'them') + '.' : '';
    };
    const summary = list => { const s = list.filter(v => (stOf(v.visit_id).outcome || {}).sent).length, n = list.length - s;
      const why = [...new Set(list.map(v => stOf(v.visit_id).outcome).filter(o => o && !o.sent).map(o => (o.blocked_reason || 'error').replace(/_/g, ' ')))];
      fill(sum, el('strong', {}, s + ' sent'), n ? ' · ' + n + ' not sent (' + why.join(', ') + ')' : ''); label(); };
    label();
    screen('Recaps ready', nav,
      el('p', { class: 'muted small' }, 'Done visits with photos or a crew note. Open each recap to check it (leave out a photo with a tap), then send. Only recaps you opened go in "Send N recaps"; nothing goes until you tap Send.'),
      rows.length ? [el('ul', { class: 'plain recap-list', id: 'recap-list' }, rows.map(v => rowEl(v, stOf(v.visit_id), { onSent: label, onReviewed: label }))), all, hint, sum]
        : el('p', { class: 'muted', id: 'recap-none' }, 'No recaps waiting for ' + (date === today() ? 'today' : nice(date)) + '.'),
      link('‹ Dashboard', '#/dashboard', 'btn btn-ghost'));
  }
  async function oneRecap(id) {
    screen('Send recap', el('p', { class: 'muted' }, 'Building the recap…'));
    const st = stOf(id);
    const r = await A.call('buildVisitRecap', { visit_id: id });   // pass 26c (W5): always the server's current preview and its preview_ref
    if (!r.ok) return screen('Send recap', errBox(r.error), link('‹ Visit', '#/visit/' + encodeURIComponent(id), 'btn btn-ghost'));
    const d = r.data;
    if (!st.preview) setPreview(st, d);
    if (d.recap_sent_at && !st.outcome) st.outcome = { sent: false, blocked_reason: 'already_sent', to_masked: d.to_masked };
    // the client / job names come from the visit page the shortcut was tapped on (its saved copy; no extra call)
    const gv = (await A.peek('getVisit', { visit_id: id }).catch(() => null)) || {}, vv = gv.visit || {}, pp = gv.property || {};
    const can = typeof d.can_send === 'boolean' ? d.can_send || d.why_not === 'already_sent' : !!d.to_masked;
    const v = { visit_id: id, client_name: d.client_name || gv.client_name || '', title: d.title || vv.title || '', property_label: d.property_label || [pp.address1, pp.city].filter(Boolean).join(', '),
      done_at: d.done_at || vv.done_at || '', photo_count: (d.photos || []).length, to_masked: d.to_masked, can_send: can, why_not: can ? '' : d.why_not || 'no_address' };
    screen('Send recap', el('ul', { class: 'plain recap-list', id: 'recap-list' }, rowEl(v, st, { open: true })),
      d.recap_sent_at ? el('p', { class: 'muted small' }, 'A recap went out ' + fmtWhen(d.recap_sent_at) + '.') : null,
      link('‹ Visit', '#/visit/' + encodeURIComponent(id), 'btn btn-ghost'));
  }

  Object.assign(U, { recapShortcut });
  Object.assign(U.officeScreens, { recaps });
})();

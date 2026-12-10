/* hub.js — the Wright Hub screens merged into the app (hub merge, 1.8.0):
 *   Inbox      New / Needs next step / Handled / Not needed; each item: Handled, Not needed, Make follow-up, Make task, Link client,
 *              Book site visit; suggestion cards inline (Accept / Dismiss; a reply draft has Copy). Pass 9: an item with a phone number
 *              gets a "Text a reply" box when texting is ready (replyText, Quo): the person types it or taps "Use draft", then Send text.
 *              Nothing is sent without that tap; emails are still answered in Gmail.
 *   Pipeline   follow-ups by stage (columns on a laptop, stacked on a phone); card: due, owner, next step; Done / No answer /
 *              Book it (site visit sheet) / stage.
 *   Tasks      office tasks, Mine / All / Done; add with the duplicate guard; Waiting needs a recheck date.
 *   Activity   recent app changes with Undo (Owner from Settings, Office from Team).
 *   U.doNextBlock (Dashboard top: top 5 + show more), U.workNav, U.siteVisitSheet, U.clientHubBlocks (client page sections).
 * textContent only, never innerHTML with data. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, chip, toast, screen, kv, errMsg, fmtWhen, openSheet, closeSheet } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const sel = (id, opts, value) => el('select', { id }, opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const today = () => U.me().today;
  const isOwner = () => U.me().role === 'Owner';
  const STAGES = [['NewLead', 'New lead'], ['EstimateOut', 'Estimate out'], ['ReadyToBook', 'Ready to book'], ['ClientFollowUp', 'Client follow-ups'], ['LastTry', 'Last tries'], ['Later', 'Later']];
  const STAGE_LABEL = STAGES.reduce((m, s) => { m[s[0]] = s[1]; return m; }, {});
  const TYPES = ['Lead', 'Estimate', 'Seasonal', 'WinBack', 'Client', 'Payment', 'Other'];
  const INBOX_TABS = [['New', 'New'], ['NeedsNextStep', 'Next step'], ['Handled', 'Handled'], ['NotNeeded', 'Not needed']];
  const when = iso => (iso ? fmtWhen(iso) : '');
  let empCache = null;
  async function employees() {
    if (empCache) return empCache;
    const r = await A.call('listEmployees', {});
    empCache = r.ok ? (r.data.employees || []).filter(e => e.active !== false) : [];
    return empCache;
  }
  const empSel = (id, list, value) => sel(id, [['', 'Nobody yet']].concat(list.map(e => [e.employee_id, e.name + ' (' + e.role + ')'])), value);

  /* ---------- work nav (Dashboard, Inbox, Pipeline, Tasks) ---------- */
  function workNav(cur, inboxNew) {
    const items = [['inbox', 'Inbox' + (inboxNew ? ' (' + inboxNew + ')' : '')], ['pipeline', 'Pipeline'], ['tasks', 'Tasks']];
    return el('nav', { class: 'seg seg3 worknav', 'aria-label': 'Work', id: 'worknav' },
      items.map(([k, t]) => link(t, '#/' + k, 'btn btn-toggle' + (k === cur ? ' on' : ''))));
  }

  /* ---------- Do-next (Dashboard top; crew get theirs on Route) ---------- */
  const KIND_TAG = { inbox: 'Inbox', visit: 'Visit', followup: 'Follow-up', task: 'Task', suggestion: 'Suggestion', quote: 'Quote' };   // pass 14: quote nudges (Kpis.gs)
  function doNextItem(x) {
    return el('li', {}, el('a', { class: 'stop donext-item' + (x.overdue ? ' overdue' : ''), href: x.href || '#/dashboard' },
      el('span', { class: 'stop-main' }, el('strong', {}, x.title), x.sub ? el('span', { class: 'stop-sub' }, x.sub) : null),
      el('span', { class: 'chip chip-' + (x.overdue ? 'skipped' : x.group === 1 ? 'started' : 'planned') }, KIND_TAG[x.kind] || x.kind)));
  }
  function doNextBlock(d) {
    if (!d) return null;
    const rest = d.rest || [], more = el('ol', { class: 'stops donext', id: 'donext-more', hidden: true }, rest.map(doNextItem));
    const show = rest.length ? btn('Show ' + rest.length + ' more', () => { more.hidden = !more.hidden; show.textContent = more.hidden ? 'Show ' + rest.length + ' more' : 'Show fewer'; }, 'btn-ghost btn-sm', { id: 'donext-show' }) : null;
    return el('section', { id: 'dash-donext', 'aria-label': 'Do next' }, el('h2', {}, 'Do next' + (d.total ? ' (' + d.total + ')' : '')),
      (d.top || []).length ? el('ol', { class: 'stops donext', id: 'donext-top' }, d.top.map(doNextItem)) : el('p', { class: 'muted', id: 'donext-none' }, 'Nothing waiting. Nice.'),
      more, show);
  }

  /* ---------- small client search (Link client, Add follow-up) ---------- */
  function picker(onPick, label) {
    const q = el('input', { id: 'hub-pick-q', type: 'search', placeholder: 'Name, phone, email or address', autocomplete: 'off' }), list = el('div', {});
    let t = null, seq = 0;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
      const my = ++seq, v = q.value.trim();
      if (!v) return fill(list);
      const r = await A.call('listClients', { q: v, limit: 8 });
      if (my !== seq) return;
      if (!r.ok) return fill(list, errBox(r.error));
      fill(list, el('ul', { class: 'plain picks' }, r.data.clients.map(c => el('li', {}, btn(c.display_name + (c.address ? ' · ' + c.address : ''), () => onPick(c), 'btn-ghost btn-pick')))));
    }, 250); });
    return [el('label', { for: 'hub-pick-q' }, label || 'Client'), q, list];
  }

  /* ---------- site visit sheet (Book it) ---------- */
  /* Pass 17 (contract 7): also opened from the Schedule's Add buttons with {pick: true, date}: client (search) -> property -> date / time ->
   * purpose -> who. Who goes is sent as assigned_ids (the server defaults it to the caller) and, as before, owner_employee_id. */
  async function siteVisitSheet(preset, done) {
    preset = preset || {};
    if (preset.pick && !preset.client_id) {
      const cancel = btn('Cancel', closeSheet, 'btn-ghost', { id: 'sv-cancel' });
      openSheet('sitevisit', 'form-sheet', el('h2', {}, 'Add site visit'), el('p', { class: 'muted small' }, 'Who is it for?'),
        ...picker(async c => {
          const box = document.getElementById('sv-pick-out');
          if (box) fill(box, el('p', { class: 'muted' }, 'Loading ' + c.display_name + '…'));
          const r = await A.call('getClient', { client_id: c.client_id });
          if (!r.ok) { if (box) fill(box, errBox(r.error)); return; }
          siteVisitSheet(Object.assign({}, preset, { pick: false, client_id: c.client_id, client_name: c.display_name, properties: r.data.properties || [] }), done);
        }, 'Client'), el('div', { id: 'sv-pick-out' }), cancel);
      const q = document.getElementById('hub-pick-q'); if (q) q.focus();
      return;
    }
    const d = el('input', { id: 'sv-date', type: 'date', value: preset.date || U.ymdAdd(today(), 1) });
    const t = el('input', { id: 'sv-time', type: 'time', value: preset.time || '' });
    const p = el('input', { id: 'sv-purpose', type: 'text', maxlength: '300', value: preset.purpose || 'Estimate / look at the property' });
    const props = preset.properties || [];
    const prop = props.length ? sel('sv-prop', props.map(x => [x.property_id, (x.label ? x.label + ' · ' : '') + U.addr(x)]), preset.property_id || props[0].property_id) : null;
    const list = await employees(), who = empSel('sv-owner', list, preset.owner_employee_id || U.me().employee_id), out = el('div', {});
    const go = btn('Book site visit', async () => {
      go.disabled = true;
      const pid = prop ? prop.value : preset.property_id || '';
      const r = await A.call('addSiteVisit', Object.assign({ client_id: preset.client_id, property_id: pid, date: d.value, time: t.value, purpose: p.value.trim(), owner_employee_id: who.value },
        who.value ? { assigned_ids: who.value } : {}));
      go.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      closeSheet();
      toast('Site visit booked' + (r.data.calendar === 'ok' ? ' (on the calendar)' : ''));
      if (done) done(r.data);
    }, 'btn-primary', { id: 'sv-go' });
    // pass 26: the open-times sheet (booking.js) from here too (Pipeline Book it, Schedule Add site visit…)
    const slots = U.bookVisitSheet && preset.client_id ? btn('Show open times', () => U.bookVisitSheet({ client_id: preset.client_id, client_name: preset.client_name, properties: props.length ? props : undefined,
      property_id: prop ? prop.value : preset.property_id, onBooked: done }), 'btn-sage', { id: 'sv-open' }) : null;
    openSheet('sitevisit', 'form-sheet', el('h2', {}, 'Site visit' + (preset.client_name ? ': ' + preset.client_name : '')), slots, prop ? field('Property', prop) : null, field('Date', d), field('Time (optional)', t),
      field('What for', p), field('Who goes', who), el('p', { class: 'muted small' }, 'A sales visit: no charge, not billed. Nothing is sent to the client.'), out,
      el('div', { class: 'grid2' }, go, btn('Cancel', closeSheet, 'btn-ghost')));
  }

  /* ======================= Inbox ======================= */
  async function inbox(args) {
    const st = INBOX_TABS.some(x => x[0] === args[0]) ? args[0] : 'New';
    screen('Inbox', workNav('inbox'), el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listInbox', { status: st }]], ([r]) => drawInbox(r, st));
  }
  const reloadInbox = st => { A.forceFresh(); return inbox([st]); };
  function inboxTabs(st, counts) {
    return el('div', { class: 'seg seg4', role: 'group', 'aria-label': 'Inbox status', id: 'inbox-tabs' },
      INBOX_TABS.map(([k, t]) => link(t + (counts && counts[k] !== undefined && (k === 'New' || k === 'NeedsNextStep') ? ' ' + counts[k] : ''), '#/inbox/' + k, 'btn btn-toggle' + (k === st ? ' on' : ''))));
  }
  function drawInbox(r, st) {
    if (!r.ok) return screen('Inbox', workNav('inbox'), inboxTabs(st), errBox(r.error), btn('Try again', () => reloadInbox(st), 'btn-primary'));
    const d = r.data, items = d.items || [];
    if (d.counts && U.setNavCounts) U.setNavCounts({ inbox_unread: d.counts.New || 0 });   // pass 16: badge follows the list
    screen('Inbox', workNav('inbox', d.counts && d.counts.New), inboxTabs(st, d.counts),
      U.newLeadButton ? U.newLeadButton(() => reloadInbox(st)) : null,   // pass 27 (leads.js)
      items.length ? el('ul', { class: 'plain inbox-list', id: 'inbox-list' }, items.map(it => inboxCard(it, st, d.ai, d.texting))) : el('p', { class: 'muted', id: 'inbox-empty' }, st === 'New' ? 'Nothing new.' : 'Nothing here.'),
      el('p', { class: 'muted small' }, 'Texts and calls come from Quo, emails from the business Gmail. ' + (d.texting ? 'Answer a text here (Send text) or in Quo; emails in Gmail.' : 'Replies are sent from Quo or Gmail by a person.') +
        ' The Hub never messages anyone by itself.'));
  }
  function sugCard(s, st) {
    // pass 29 (§8, fieldops.js): a "Site visit to approve" from the web form shows the client's windows and the pick (Approve / Pick another / Decline)
    if (s.kind === 'BookVisit' && s.payload && (s.payload.windows || s.payload.source === 'web_form' || s.payload.source === 'webform') && U.bookVisitSug) return U.bookVisitSug(s, () => reloadInbox(st));
    const p = s.payload || {}, out = el('div', {});
    const accept = async anyway => {
      acc.disabled = true;
      const r = await A.call('acceptSuggestion', Object.assign({ sug_id: s.sug_id }, anyway ? { ignore_calendar: true } : {}));
      acc.disabled = false;
      // pass 29 (26d): a "Site visit to approve" whose calendar could not be read: Retry, or (Owner / Office) Book anyway -> ignore_calendar
      if (!r.ok && s.kind === 'BookVisit' && U.isCalErr && U.isCalErr(r.error)) return fill(out, U.calendarRefusal({ retry: () => accept(), anyway: () => accept(true) }));
      if (!r.ok) return fill(out, errBox(r.error));
      const res = r.data.result || {};
      toast(s.kind === 'CreateRule' ? 'Estimate ' + (res.agreement_id || '') + ': check it and Activate' : s.kind === 'BookVisit' ? 'Visit booked' : 'Done');
      if (res.open) location.hash = res.open; else reloadInbox(st);
    };
    const acc = btn(s.kind === 'ReplyDraft' ? 'Copy' : 'Accept', async () => {
      if (s.kind === 'ReplyDraft') { try { await navigator.clipboard.writeText(p.text || ''); toast('Copied: paste it in Quo or Gmail'); } catch (e) { toast('Select the text and copy it'); } }
      return accept();
    }, s.kind === 'ReplyDraft' ? 'btn-ghost btn-sm' : 'btn-primary btn-sm', { 'data-sug': s.sug_id });
    const dis = btn('Dismiss', async () => { const r = await A.call('dismissSuggestion', { sug_id: s.sug_id }); if (!r.ok) return fill(out, errBox(r.error)); reloadInbox(st); }, 'btn-ghost btn-sm');
    return el('div', { class: 'sug sug-' + String(s.origin).toLowerCase(), 'data-kind': s.kind },
      el('div', { class: 'row between' }, el('strong', {}, s.summary), el('span', { class: 'chip chip-' + (s.origin === 'AI' ? 'started' : 'planned') }, s.origin === 'AI' ? 'AI' : 'Rule')),
      s.kind === 'ReplyDraft' ? el('p', { class: 'draft' }, p.text || '') : null,
      p.quote && s.kind !== 'ReplyDraft' ? el('p', { class: 'muted small' }, '“' + p.quote + '”') : null,
      el('div', { class: 'row' }, acc, dis), out);
  }
  // Pass 9: the item's 10-digit number when it came from a phone (not an email address), else ''.
  const phoneOf = s => { const d = String(s || '').replace(/\D/g, ''); return !/@/.test(String(s || '')) && d.length >= 10 ? d.slice(-10) : ''; };
  function replyBox(it, st, out) {
    const ph = phoneOf(it.from), draft = (it.suggestions || []).find(s => s.kind === 'ReplyDraft');
    const ta = el('textarea', { id: 'reply-' + it.inbox_id, rows: '3', maxlength: '1600', placeholder: 'Type the text…', class: 'reply-text' });
    let usedDraft = '';
    const use = draft ? btn('Use draft', () => { ta.value = (draft.payload && draft.payload.text) || ''; usedDraft = draft.sug_id; ta.focus(); }, 'btn-ghost btn-sm', { 'data-use-draft': draft.sug_id }) : null;
    const go = btn('Send text', async () => {
      const body = ta.value.trim();
      if (!body) { ta.focus(); return; }
      go.disabled = true;
      const r = await A.call('replyText', { inbox_item_id: it.inbox_id, body, sug_id: usedDraft && body === ((draft.payload && draft.payload.text) || '').trim() ? usedDraft : '' });
      go.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      toast('Texted ' + r.data.sent.to); reloadInbox(st);
    }, 'btn-primary btn-sm', { 'data-send': it.inbox_id });
    return el('div', { class: 'reply', 'data-reply': it.inbox_id }, el('label', { for: 'reply-' + it.inbox_id }, 'Text a reply to ' + (it.from || ph)), ta, el('div', { class: 'row' }, go, use));
  }
  function inboxCard(it, st, ai, texting) {
    const open = st === 'New' || st === 'NeedsNextStep', panel = el('div', { class: 'panel', hidden: true }), out = el('div', {});
    const act = async (fn, args, msg) => { const r = await A.call(fn, Object.assign({ inbox_id: it.inbox_id }, args)); if (!r.ok) return fill(out, errBox(r.error)); toast(msg); reloadInbox(st); };
    const fuPanel = () => {
      const ty = sel('fu-type', TYPES, it.client_id ? 'Client' : 'Lead'), du = el('input', { id: 'fu-due', type: 'date', value: today() }), ns = el('input', { id: 'fu-next', type: 'text', maxlength: '300', placeholder: 'e.g. Call back about the quote' });
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Make follow-up'), it.client_id ? null : el('p', { class: 'error' }, 'Link a client first.'), field('Type', ty), field('Due', du), field('Next step', ns),
        el('div', { class: 'grid2' }, btn('Make follow-up', () => act('inboxToFollowUp', { type: ty.value, due: du.value, next_step: ns.value.trim() }, 'Follow-up made'), 'btn-primary'), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    };
    const taskPanel = async () => {
      const ti = el('input', { id: 'tk-title', type: 'text', maxlength: '200', value: 'Reply to ' + (it.name || it.from) }), du = el('input', { id: 'tk-due', type: 'date', value: today() });
      const who = empSel('tk-owner', await employees(), U.me().employee_id);
      panel.hidden = false;
      fill(panel, el('h2', {}, 'Make task'), field('Title', ti), field('Due', du), field('Who', who),
        el('div', { class: 'grid2' }, btn('Make task', () => act('inboxToTask', { title: ti.value.trim(), due: du.value, owner_employee_id: who.value }, 'Task made'), 'btn-primary'), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    };
    const linkPanel = () => { panel.hidden = false; fill(panel, el('h2', {}, 'Link to a client'), ...picker(c => act('linkInboxClient', { client_id: c.client_id }, 'Linked to ' + c.display_name)), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')); };
    const actions = open ? el('div', { class: 'grid2 inbox-actions' },
      btn('Handled', () => act('setInboxStatus', { status: 'Handled' }, 'Marked handled'), 'btn-primary'),
      btn('Not needed', () => act('setInboxStatus', { status: 'NotNeeded' }, 'Marked not needed'), 'btn-ghost'),
      btn('Make follow-up', fuPanel, 'btn-ghost'), btn('Make task', taskPanel, 'btn-ghost'),
      // pass 26: the estimator's next open times (booking.js); the hand-entry sheet stays one tap away inside it
      it.client_id ? btn('Book site visit', () => (U.bookVisitSheet ? U.bookVisitSheet({ client_id: it.client_id, client_name: it.client_name, onBooked: () => reloadInbox(st) })
        : siteVisitSheet({ client_id: it.client_id, client_name: it.client_name }, () => reloadInbox(st))), 'btn-ghost', { 'data-book': it.inbox_id }) : btn('Link client', linkPanel, 'btn-ghost'),
      ai ? btn('Draft reply (AI)', async () => { const r = await A.call('draftReply', { inbox_id: it.inbox_id }); if (!r.ok) return fill(out, errBox(r.error)); reloadInbox(st); }, 'btn-ghost') : null)
      : el('div', { class: 'row' }, btn('Reopen', () => act('setInboxStatus', { status: 'New' }, 'Back in New'), 'btn-ghost btn-sm'));
    return el('li', { class: 'card inbox-item', 'data-id': it.inbox_id },
      el('div', { class: 'row between' }, el('strong', {}, it.name || it.client_name || it.from || '(unknown)'), el('span', {}, U.testChip ? U.testChip(it) : null, chip(it.channel || it.kind))),   // pass 28: TEST
      el('div', { class: 'muted small' }, [when(it.received_at), it.from, it.subject].filter(Boolean).join(' · ')),
      it.client_id ? el('div', { class: 'small' }, 'Client: ', link(it.client_name || it.client_id, '#/client/' + encodeURIComponent(it.client_id))) : null,
      el('p', { class: 'snippet' }, it.snippet || ''),
      U.availabilityLine ? U.availabilityLine(it) : null,   // pass 29 (§8): the times the client said they are free (web form)
      // pass 29b (Y11): a web-form request whose phone / email matches a client is NOT attached: "Possible match" + Link client (then Recommend a time)
      it.possible_match && it.possible_match.client_id && !it.possible_match.linked && !it.client_id ? el('div', { class: 'note small pm-box', 'data-pm': it.inbox_id },
        el('span', {}, 'Possible match: ', link(it.possible_match.display_name || it.possible_match.client_id, '#/client/' + encodeURIComponent(it.possible_match.client_id))), ' ',
        U.tip(btn('Link client', async e => {
          if (!confirm('Link this request to ' + (it.possible_match.display_name || 'that client') + '?\n\nCheck it is really them first. Nothing is sent to anyone.')) return;
          e.currentTarget.disabled = true;
          const r = await A.call('linkInboxClient', { inbox_id: it.inbox_id, client_id: it.possible_match.client_id });
          if (!r.ok) { e.currentTarget.disabled = false; return toast(errMsg(r.error)); }
          toast('Linked to ' + (it.possible_match.display_name || 'the client') + '. You can recommend a time now.'); reloadInbox(st);
        }, 'btn-ghost btn-sm', { 'data-pm-link': it.inbox_id }), 'Same phone or email as this client. Link it only if it is them.')) : null,
      U.leadBlock ? U.leadBlock(it, { kind: 'inbox', reload: () => reloadInbox(st) }) : null,   // pass 27: AI chip + Make client / Merge into…
      it.note ? el('p', { class: 'muted small' }, it.note) : null,
      it.spam ? el('p', { class: 'muted small' }, 'Filed by the spam rule.') : null,
      (it.suggestions || []).map(s => sugCard(s, st)), texting && open && phoneOf(it.from) ? replyBox(it, st, out) : null, actions, panel, out);
  }

  /* ======================= Pipeline ======================= */
  async function pipeline() {
    screen('Pipeline', workNav('pipeline'), el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listPipeline', {}]], ([r]) => drawPipeline(r));
  }
  const reloadPipe = () => { A.forceFresh(); return pipeline(); };
  function fuCard(f, emps) {
    const out = el('div', {});
    const up = async (args, msg) => { const r = await A.call('updateFollowUp', Object.assign({ fu_id: f.fu_id }, args)); if (!r.ok) return fill(out, errBox(r.error)); toast(msg); reloadPipe(); };
    const stage = sel('st-' + f.fu_id, STAGES, f.stage);
    stage.setAttribute('aria-label', 'Stage');
    stage.addEventListener('change', () => up({ patch: { stage: stage.value } }, 'Moved to ' + STAGE_LABEL[stage.value]));
    return el('li', { class: 'card fu-card' + (f.overdue ? ' overdue' : ''), 'data-id': f.fu_id },
      el('div', { class: 'row between' }, link(f.client_name || f.client_id, '#/client/' + encodeURIComponent(f.client_id)), el('span', {}, U.testChip ? U.testChip(f) : null, chip(f.type || 'Other'))),   // pass 28: TEST
      el('div', { class: 'small' + (f.overdue ? ' late' : ' muted') }, 'Due ' + (f.due || '—') + (f.overdue ? ' (late)' : '') + (f.owner_name ? ' · ' + f.owner_name : '')),
      f.outcome === 'NoAnswer' ? el('div', { class: 'small muted' }, 'Last try sent, no answer yet: archives itself in 14 days unless they reply.') : null,
      f.next_step ? el('div', { class: 'small' }, 'Next: ' + f.next_step) : null,
      f.notes ? el('div', { class: 'muted small clamp' }, String(f.notes).slice(-160)) : null,
      U.leadBlock ? U.leadBlock(f, { kind: 'pipe', reload: reloadPipe }) : null,   // pass 27: AI chip + Make client / Book site visit / Merge into…
      el('div', { class: 'grid2 fu-actions' }, btn('Done', () => up({ outcome: 'Done' }, 'Done'), 'btn-ghost btn-sm'), btn('No answer', () => up({ outcome: 'NoAnswer' }, 'Logged no answer (auto-archives in 14 days)'), 'btn-ghost btn-sm'),
        btn('Book it', () => siteVisitSheet({ client_id: f.client_id, client_name: f.client_name, owner_employee_id: f.owner_employee_id }, () => up({ patch: { stage: 'ReadyToBook' }, note: 'site visit booked' }, 'Booked')), 'btn-primary btn-sm'), stage),
      out);
  }
  function addFuPanel(panel, emps) {
    const body = el('div', {});
    const step2 = c => {
      const ty = sel('nf-type', TYPES, 'Lead'), du = el('input', { id: 'nf-due', type: 'date', value: today() }), who = empSel('nf-owner', emps, U.me().employee_id);
      const ns = el('input', { id: 'nf-next', type: 'text', maxlength: '300' }), out = el('div', {});
      fill(body, el('p', {}, el('strong', {}, c.display_name)), field('Type', ty), field('Due', du), field('Who', who), field('Next step', ns), out,
        el('div', { class: 'grid2' }, btn('Add follow-up', async () => {
          const r = await A.call('addFollowUp', { client_id: c.client_id, type: ty.value, due: du.value, owner_employee_id: who.value, next_step: ns.value.trim() });
          if (!r.ok) return fill(out, errBox(r.error));
          toast('Follow-up added'); reloadPipe();
        }, 'btn-primary'), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    };
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Add follow-up'), body);
    fill(body, ...picker(step2), btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost'));
  }
  function drawPipeline(r) {
    if (!r.ok) return screen('Pipeline', workNav('pipeline'), errBox(r.error), btn('Try again', reloadPipe, 'btn-primary'));
    const d = r.data, panel = el('div', { class: 'panel', hidden: true }), emps = d.employees || [];
    empCache = empCache || emps;
    screen('Pipeline', workNav('pipeline'),
      el('div', { class: 'row between' }, el('p', { class: 'muted' }, (d.overdue ? d.overdue + ' late · ' : '') + d.stages.reduce((t, s) => t + s.items.length, 0) + ' open'),
        el('div', { class: 'row' }, U.newLeadButton ? U.newLeadButton(reloadPipe) : null, btn('Add follow-up', () => addFuPanel(panel, emps), 'btn-ghost btn-sm', { id: 'fu-add' }))), panel,
      el('div', { class: 'pipe', id: 'pipe' }, d.stages.map(s => el('section', { class: 'pipe-col', 'data-stage': s.stage, 'aria-label': STAGE_LABEL[s.stage] },
        el('h2', {}, STAGE_LABEL[s.stage] + ' (' + s.items.length + ')'),
        s.items.length ? el('ul', { class: 'plain' }, s.items.map(f => fuCard(f, emps))) : el('p', { class: 'muted small' }, 'None.')))));
  }

  /* ======================= Tasks ======================= */
  async function tasks(args) {
    const which = ['all', 'done'].indexOf(args[0]) >= 0 ? args[0] : 'mine';
    screen('Tasks', workNav('tasks'), el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listTasks', which === 'mine' ? { mine: true } : which === 'done' ? { status: 'done' } : {}]], ([r]) => drawTasks(r, which));
  }
  const reloadTasks = which => { A.forceFresh(); return tasks([which]); };
  function taskRow(t, which) {
    const out = el('div', {}), rc = el('input', { id: 'rc-' + t.task_id, type: 'date', value: t.recheck_date || U.ymdAdd(today(), 3), 'aria-label': 'Recheck on' });
    const up = async (patch, msg) => { const r = await A.call('updateOfficeTask', { task_id: t.task_id, patch }); if (!r.ok) return fill(out, errBox(r.error)); toast(msg); reloadTasks(which); };
    const open = ['Done', 'Archived'].indexOf(t.status) < 0;
    return el('li', { class: 'card task-card' + (t.overdue || t.recheck_due ? ' overdue' : ''), 'data-id': t.task_id },
      el('div', { class: 'row between' }, el('strong', {}, t.title), chip(t.status === 'Waiting' ? 'Waiting' : t.status)),
      el('div', { class: 'small' + (t.overdue ? ' late' : ' muted') }, [t.status === 'Waiting' ? 'recheck ' + (t.recheck_date || '?') : t.due ? 'due ' + t.due : 'no due date', t.owner_name, t.client_name].filter(Boolean).join(' · ')),
      t.next_step ? el('div', { class: 'small' }, 'Next: ' + t.next_step) : null,
      t.instructions ? el('div', { class: 'muted small clamp' }, t.instructions) : null,
      // pass 29 (28b): "Payment arrived on a deleted invoice": the money is on the client's account (no invoice); the item links to the client
      // pass 28d: "Refund not found at Stripe — …" / "Refund failed at Stripe — …" / "Couldn't finish checking Stripe for deleted invoice …" link the same way
      /^(Payment arrived on a deleted invoice|Refund not found at Stripe|Refund failed at Stripe|Couldn't finish checking Stripe for deleted invoice)/.test(String(t.title || '')) && t.client_id ? el('a', { href: '#/client/' + encodeURIComponent(t.client_id), class: 'btn btn-ghost btn-sm', 'data-del-pay': t.task_id },
        'Open ' + (t.client_name || 'the client')) : null,
      // pass 28e: "Couldn't confirm the Stripe payment of #n" links to the invoice (invoice_id on the task, else the client)
      /^Couldn't confirm the Stripe payment of/.test(String(t.title || '')) && (t.invoice_id || t.client_id) ? el('a', { href: t.invoice_id ? '#/invoice/' + encodeURIComponent(t.invoice_id) : '#/client/' + encodeURIComponent(t.client_id),
        class: 'btn btn-ghost btn-sm', 'data-settle-task': t.task_id }, t.invoice_id ? 'Open the invoice' : 'Open ' + (t.client_name || 'the client')) : null,
      t.photos_url ? U.ext('Photos', t.photos_url, 'small') : null,
      // pass 29 (§4, fieldops.js): a "Schedule check: lawn slowing down" item gets Draft message + the one-tap outcomes
      open && U.slowGrowthActs && U.isSlowGrowthTask && U.isSlowGrowthTask(t) ? U.slowGrowthActs(t, () => reloadTasks(which)) : null,
      open ? el('div', { class: 'grid2' }, btn('Done', () => up({ status: 'Done' }, 'Done'), 'btn-primary btn-sm'),
        t.status === 'Waiting' ? btn('Back to open', () => up({ status: 'Open' }, 'Open again'), 'btn-ghost btn-sm') : el('div', { class: 'row' }, rc, btn('Waiting', () => up({ status: 'Waiting', recheck_date: rc.value }, 'Waiting until ' + rc.value), 'btn-ghost btn-sm')),
        btn('Archive', () => up({ status: 'Archived' }, 'Archived'), 'btn-ghost btn-sm'))
        : btn('Reopen', () => up({ status: 'Open' }, 'Open again'), 'btn-ghost btn-sm'),
      out);
  }
  function addTaskPanel(panel, emps, which) {
    const ti = el('input', { id: 'nt-title', type: 'text', maxlength: '200' }), du = el('input', { id: 'nt-due', type: 'date', value: today() });
    const who = empSel('nt-owner', emps, U.me().employee_id), ns = el('input', { id: 'nt-next', type: 'text', maxlength: '300' }), out = el('div', { id: 'nt-out' });
    let client = null;
    const cl = el('div', {}), pickC = () => fill(cl, ...picker(c => { client = c; fill(cl, el('p', {}, 'Client: ' + c.display_name + ' '), btn('Change', pickC, 'btn-ghost btn-sm')); }, 'Client (optional)'));
    pickC();
    const go = btn('Add task', async () => {
      if (!ti.value.trim()) { fill(out, el('p', { class: 'error' }, 'Give the task a title.')); return; }
      go.disabled = true;
      const r = await A.call('addOfficeTask', { title: ti.value.trim(), due: du.value, owner_employee_id: who.value, next_step: ns.value.trim(), client_id: client ? client.client_id : '' });
      go.disabled = false;
      if (!r.ok) return fill(out, el('p', { class: 'error', role: 'alert' }, r.error.code === 'duplicate' ? r.error.message : errMsg(r.error)));
      toast('Task added'); reloadTasks(which);
    }, 'btn-primary', { id: 'nt-go' });
    panel.hidden = false;
    fill(panel, el('h2', {}, 'Add task'), field('Title', ti), field('Due', du), field('Who', who), field('Next step', ns), cl, out, el('div', { class: 'grid2' }, go, btn('Cancel', () => { panel.hidden = true; }, 'btn-ghost')));
    ti.focus();
  }
  function drawTasks(r, which) {
    const tabs = el('div', { class: 'seg seg3', role: 'group', 'aria-label': 'Tasks', id: 'task-tabs' },
      [['mine', 'Mine'], ['all', 'All open'], ['done', 'Done']].map(([k, t]) => link(t, '#/tasks/' + k, 'btn btn-toggle' + (k === which ? ' on' : ''))));
    if (!r.ok) return screen('Tasks', workNav('tasks'), tabs, errBox(r.error));
    const d = r.data, panel = el('div', { class: 'panel', hidden: true });
    screen('Tasks', workNav('tasks'), tabs, btn('Add task', () => addTaskPanel(panel, d.employees || [], which), 'btn-ghost', { id: 'task-add' }), panel,
      d.tasks.length ? el('ul', { class: 'plain', id: 'task-list' }, d.tasks.map(t => taskRow(t, which))) : el('p', { class: 'muted' }, which === 'done' ? 'Nothing done yet.' : 'No open tasks.'));
  }

  /* ======================= Activity ======================= */
  async function activity() {
    const back = isOwner() ? link('‹ Settings', '#/settings', 'btn btn-ghost') : link('‹ Team', '#/team', 'btn btn-ghost');
    screen('Activity', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listActivity', { n: 60 }]], ([r]) => {
      if (!r.ok) return screen('Activity', errBox(r.error), back);
      const show = v => (v === '' || v === null || v === undefined ? '(blank)' : typeof v === 'object' ? JSON.stringify(v) : String(v));
      screen('Activity', el('p', { class: 'muted' }, 'What people changed in the app, newest first. Undo puts the old values back while nobody has changed that row since.'),
        r.data.rows.length ? el('ul', { class: 'plain', id: 'activity-list' }, r.data.rows.map(x => {
          const out = el('div', {});
          const un = x.undoable ? btn('Undo', async () => {
            un.disabled = true;
            const u = await A.call('undo', { audit_id: x.audit_id });
            if (!u.ok) { un.disabled = false; return fill(out, errBox(u.error)); }
            toast('Undone'); A.forceFresh(); activity();
          }, 'btn-ghost btn-sm', { 'data-audit': x.audit_id }) : null;
          return el('li', { class: 'card act-row' }, el('div', { class: 'row between' }, el('strong', {}, (x.action === 'create' ? 'Added ' : 'Changed ') + x.entity + ' ' + x.entity_id), un),
            el('div', { class: 'muted small' }, when(x.time) + ' · ' + x.actor + (x.fn ? ' · ' + x.fn : '')),
            el('ul', { class: 'plain small' }, x.changes.slice(0, 8).map(c => el('li', {}, c.k + ': ' + (x.action === 'update' ? show(c.before) + ' → ' : '') + show(c.after)))),
            !x.undoable && x.action === 'update' && x.why ? el('div', { class: 'muted small' }, 'No undo: ' + x.why) : null, out);
        })) : el('p', { class: 'muted' }, 'No changes yet.'), back);
    });
  }

  /* ======================= client page sections ======================= */
  function clientHubBlocks(d, reload) {
    const c = d.client || {}, fus = d.follow_ups || [], tks = d.tasks || [], svs = d.site_visits || [], hist = d.history || [];
    return [el('h2', {}, 'Follow-ups'), fus.length ? el('ul', { class: 'plain', id: 'client-fus' }, fus.slice(0, 10).map(f => el('li', { class: 'row between' },
        el('span', {}, (STAGE_LABEL[f.stage] || f.stage || '') + ' · ' + (f.type || '') + ' · due ' + (f.due || '—') + (f.next_step ? ' · ' + f.next_step : '')), chip(f.outcome === 'Open' ? 'Open' : f.outcome))))
        : el('p', { class: 'muted' }, 'None.'),
      el('h2', {}, 'Tasks'), tks.length ? el('ul', { class: 'plain', id: 'client-tasks' }, tks.slice(0, 10).map(t => el('li', { class: 'row between' }, el('span', {}, t.title + (t.due ? ' · due ' + t.due : '')), chip(t.status))))
        : el('p', { class: 'muted' }, 'None.'),
      el('h2', {}, 'Site visits'), svs.length ? el('ul', { class: 'plain', id: 'client-svs' }, svs.map(v => el('li', {}, el('a', { class: 'row between', href: '#/visit/' + encodeURIComponent(v.visit_id) },
        el('span', {}, v.date + (v.start_time ? ' ' + v.start_time : '') + ' · ' + (v.notes || v.title || 'Site visit')), chip(v.status))))) : el('p', { class: 'muted' }, 'None.'),
      btn('Book site visit', () => (U.bookVisitSheet ? U.bookVisitSheet({ client_id: c.client_id, client_name: c.display_name, properties: d.properties, onBooked: reload })
        : siteVisitSheet({ client_id: c.client_id, client_name: c.display_name }, reload)), 'btn-ghost', { id: 'client-sv' }),
      el('h2', {}, 'Messages'), hist.length ? el('ul', { class: 'plain history', id: 'client-history' }, hist.slice(0, 25).map(h => el('li', {},
        el('div', { class: 'muted small' }, when(h.at) + ' · ' + h.type + (h.by ? ' · ' + h.by : '')), el('div', { class: 'small' }, String(h.text || '').slice(0, 300)))))
        : el('p', { class: 'muted' }, 'No texts or emails yet.')];
  }

  Object.assign(U, { workNav, doNextBlock, siteVisitSheet, clientHubBlocks });
  Object.assign(U.officeScreens, { inbox, pipeline, tasks, activity });
})();

/* notices.js — pass 14: client messages that go out only on a person's tap (Notices.gs).
 *   #/reminders                 Owner / Office: batches (Draft first), "Build now" (tomorrow's reminders), each batch with its messages
 *   #/reminders/<batch_id>      every message as it will be sent (email subject + text, text message), Skip / Include, Send batch, Cancel
 *   #/reminders/templates       the six message templates; the Owner saves a new version (placeholders listed)
 *   U.clientNoticeBlock         client page: "Visit reminders: None / Email / Text / Both"
 *   U.noticeSettingsBlock       Settings links (Reminders, Message templates, Pricing)
 * Nothing here sends by itself: Send batch is one tap with a confirm, and the server refuses a second send of the same batch. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, toast, errMsg, screen, chip, fmtWhen } = U;
  const isOwner = () => U.me().role === 'Owner';
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const CHANNELS = [['None', 'No reminders'], ['Email', 'Email'], ['Text', 'Text'], ['Both', 'Email and text']];
  const KIND = { Reminder: 'Reminder', Moved: 'Visit moved', PriceNotice: 'Price notice', Collection: 'Payment reminder', HoldNotice: 'Service paused notice' };
  const BATCH_KIND = { Reminders: 'Reminders + moved visits', PriceNotice: 'Price notice', Collections: 'Collections (overdue invoices)' };
  /* Pass 24 (CODEX-REVIEW-2026-12-08e R2): a preview never holds the client's real account page link. The server renders the placeholder
   * "[account page link]" (the link goes in only inside the final send); here it shows as a small chip. Anything that still looks like a
   * real …/portal/#<token> link is shown as the same chip, never as text. */
  const LINK_RE = /(\[account page link\]|https?:\/\/[^\s]*\/portal\/#[0-9a-fA-F]{16,})/;
  const linkChip = () => el('span', { class: 'chip link-chip', title: 'The client\'s own account page link goes in when the message is sent' }, 'account page link');
  const withChips = t => String(t || '').split(LINK_RE).map((part, i) => (i % 2 ? linkChip() : part)).filter(x => x !== '');
  const preview = t => el('pre', { class: 'msg-preview' }, withChips(t));
  U.msgPreview = preview;
  const phone = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : String(p || ''); };

  async function reminders(args) {
    if (args[0] === 'templates') return templates();
    if (args[0]) return batchPage(args[0]);
    screen('Reminders', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('listReminderBatches', {});
    if (!r.ok) return screen('Reminders', errBox(r.error));
    const msg = el('div', { 'aria-live': 'polite' });
    const build = btn('Build tomorrow\'s reminders now', async () => {
      build.disabled = true;
      const res = await A.call('buildReminderBatch', {});
      build.disabled = false;
      if (!res.ok) return fill(msg, errBox(res.error));
      toast(res.data.added ? res.data.added + ' reminder(s) added' : 'Nothing new to add');
      if (res.data.batch_id) location.hash = '#/reminders/' + encodeURIComponent(res.data.batch_id); else reminders([]);
    }, 'btn-ghost', { id: 'rem-build' });
    const rows = r.data.batches.slice().sort((x, y) => (x.status === 'Draft' ? 0 : 1) - (y.status === 'Draft' ? 0 : 1));
    screen('Reminders',
      el('p', { class: 'muted small' }, 'Every day at 4 pm the Hub lines up tomorrow\'s visit reminders for clients who opted in (client page → Visit reminders). Moved and rain-day visits add a "Visit moved" message. Nothing goes out until you tap Send batch.'),
      rows.length ? el('ul', { class: 'plain stops', id: 'rem-batches' }, rows.map(b => el('li', {}, el('a', { class: 'stop', href: '#/reminders/' + encodeURIComponent(b.batch_id) },
        el('span', { class: 'stop-main' }, el('strong', {}, b.batch_id + ' · ' + (BATCH_KIND[b.kind] || b.kind)), el('span', { class: 'muted' }, b.date + (b.status === 'Draft' ? ' · ' + (b.count || 0) + ' ready' :
          b.status === 'Sent' ? ' · ' + (b.sent_count || 0) + ' sent' + (b.failed_count ? ', ' + b.failed_count + ' failed' : '') : ''))), chip(b.status)))))
        : el('p', { class: 'muted', id: 'rem-batches' }, 'No batches yet.'),
      msg, el('div', { class: 'grid2' }, build, link('Message templates', '#/reminders/templates', 'btn btn-ghost')));
  }

  /* Pass 20 (Codex Medium): a message the outbound guard held back (status Blocked) is never sent by a scheduled run; a person's tap sends it
   * again once its recipient is allowed: "Send N blocked again" (sendReminderBatch {batch_id, retry_blocked: true}, also on a batch already
   * Sent). Still not allowed: it stays Blocked. */
  const BLOCKED_TAP = 'Blocked — tap again when allowed';
  const blockedHint = it => (it.status === 'Blocked' ? el('p', { class: 'note small rem-blocked-tap', 'data-item': it.item_id }, BLOCKED_TAP) : null);
  function itemRow(it, batch, reload) {
    const draft = batch.status === 'Draft';
    const toggle = draft && (it.status === 'Draft' || it.status === 'Skipped') ? btn(it.status === 'Draft' ? 'Skip' : 'Include', async () => {
      const r = await A.call('skipReminderItem', { item_id: it.item_id, skip: it.status === 'Draft' });
      if (!r.ok) return toast(errMsg(r.error));
      reload();
    }, 'btn-ghost btn-sm') : null;
    return el('li', { class: 'rem-item', 'data-item': it.item_id },
      el('div', { class: 'row between' }, el('strong', {}, it.client_name, ' ', U.testChip(it)), el('span', {}, chip(it.status), toggle)),   // pass 28: TEST
      el('div', { class: 'muted small' }, (KIND[it.kind] || it.kind) + ' · ' + it.channel + (it.to_email && it.channel !== 'Text' ? ' · ' + it.to_email : '') + (it.to_phone && it.channel !== 'Email' ? ' · ' + phone(it.to_phone) : '') +
        (it.result ? ' · ' + it.result : '')),
      blockedHint(it),
      el('details', {}, el('summary', {}, 'Preview'),
        it.email_subject ? [el('p', {}, el('strong', {}, withChips(it.email_subject))), preview(it.email_text)] : null,
        it.text ? [el('p', { class: 'muted small' }, 'Text message'), preview(it.text)] : null));
  }

  /* Pass 19 (Codex Critical, collections): the collections ladder no longer sends by itself. Each step (a payment reminder for an overdue
   * invoice; the service-paused notice) is a draft in a 'Collections' batch: every message is listed with its email and its text as separate
   * rows (where to, Preview), a tick to leave one out (skipReminderItem), and one Send tap with a confirm. The step counts as done on the
   * server only when its message is sent. */
  function collRow(it, batch, reload) {
    const draft = batch.status === 'Draft', on = it.status === 'Draft', can = draft && (it.status === 'Draft' || it.status === 'Skipped');
    const cid = 'coll-pick-' + it.item_id;
    const cb = el('input', { type: 'checkbox', id: cid, checked: on, disabled: !can, onchange: async e => {
      e.target.disabled = true;
      const r = await A.call('skipReminderItem', { item_id: it.item_id, skip: !e.target.checked });
      if (!r.ok) { e.target.checked = !e.target.checked; e.target.disabled = false; return toast(errMsg(r.error)); }
      reload();
    } });
    const what = (KIND[it.kind] || it.kind) + (it.invoice_num ? ' · invoice #' + it.invoice_num : '') + (it.days ? ' · ' + it.days + ' days past due' : '') +
      (it.amount_due_cents !== undefined && it.amount_due_cents !== '' ? ' · ' + U.money(it.amount_due_cents) : '');
    const email = it.channel !== 'Text' && (it.email_subject || it.email_text) ? el('li', { class: 'coll-ch', 'data-ch': 'email' }, el('span', {}, 'Email to ' + (it.to_email || 'no address')),
      el('details', {}, el('summary', { id: 'coll-prev-e-' + it.item_id }, 'Preview email'), el('p', {}, el('strong', {}, withChips(it.email_subject))), preview(it.email_text))) : null;
    const text = it.channel !== 'Email' && it.text ? el('li', { class: 'coll-ch', 'data-ch': 'text' }, el('span', {}, 'Text to ' + (phone(it.to_phone) || 'no number')),
      el('details', {}, el('summary', { id: 'coll-prev-t-' + it.item_id }, 'Preview text'), preview(it.text))) : null;
    return el('li', { class: 'rem-item coll-item', 'data-item': it.item_id },
      el('div', { class: 'row between' }, el('label', { class: 'check-mini', for: cid }, cb, el('strong', {}, it.client_name)), el('span', {}, U.testChip(it), chip(it.status))),
      el('div', { class: 'muted small' }, what + (it.result ? ' · ' + it.result : '')),
      blockedHint(it),
      el('ul', { class: 'plain coll-chs', 'aria-label': 'Messages for ' + it.client_name }, email, text));
  }

  async function batchPage(id) {
    screen('Reminders', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getReminderBatch', { batch_id: id });
    if (!r.ok) return screen('Reminders', errBox(r.error), link('‹ Reminders', '#/reminders', 'btn btn-ghost'));
    const b = r.data.batch, items = r.data.items, ready = items.filter(i => i.status === 'Draft'), msg = el('div', { 'aria-live': 'polite' });
    const reload = () => batchPage(id);
    const needText = ready.some(i => i.channel !== 'Email'), coll = b.kind === 'Collections';
    const send = b.status === 'Draft' ? btn((coll ? 'Send ' + ready.length + ' collections message' + (ready.length === 1 ? '' : 's') : 'Send batch (' + ready.length + ')'), async () => {
      if (!confirm(coll ? 'Send ' + ready.length + ' overdue-payment message(s) now? Each ticked client gets the email and / or text shown' + (needText ? ' (texts only if texting is on)' : '') + '. A reminder step counts as done only once it is sent.'
        : 'Send ' + ready.length + ' message(s) now? Each client gets one message' + (needText ? ' (texts only if texting is on)' : '') + '.')) return;
      send.disabled = true;
      const res = await A.call('sendReminderBatch', { batch_id: id });
      if (!res.ok) { send.disabled = false; return fill(msg, errBox(res.error)); }
      toast(res.data.already ? 'Already sent' : 'Sent ' + res.data.sent + (res.data.blocked ? ', ' + res.data.blocked + ' blocked (test mode)' : '') + (res.data.failed ? ', ' + res.data.failed + ' failed' : '') + (res.data.skipped ? ', ' + res.data.skipped + ' skipped' : ''));
      A.forceFresh(); reload();
    }, 'btn-primary', { id: 'rem-send', disabled: !ready.length }) : null;
    const blocked = items.filter(i => i.status === 'Blocked');
    const retry = blocked.length && b.status !== 'Cancelled' ? btn('Send ' + blocked.length + ' blocked again', async () => {
      if (!confirm('Send the ' + blocked.length + ' blocked message(s) again now? Any whose recipient is still not allowed stays Blocked.')) return;
      retry.disabled = true;
      const res = await A.call('sendReminderBatch', { batch_id: id, retry_blocked: true });
      if (!res.ok) { retry.disabled = false; return fill(msg, errBox(res.error)); }
      toast('Sent ' + (res.data.sent || 0) + (res.data.blocked ? ', ' + res.data.blocked + ' still blocked (test mode)' : '') + (res.data.failed ? ', ' + res.data.failed + ' failed' : ''));
      A.forceFresh(); reload();
    }, 'btn-primary', { id: 'rem-retry', 'aria-describedby': 'rem-blocked-note' }) : null;
    const wave = b.kind === 'PriceNotice' && blocked.length ? el('p', { class: 'note', id: 'rem-wave-wait' }, 'The price change waits on ' + blocked.length + ' blocked notice' + (blocked.length === 1 ? '' : 's') + ': it stays pending until each is sent (or waived).') : null;
    const cancel = b.status === 'Draft' ? btn('Cancel batch', async () => {
      if (!confirm('Cancel this batch? Nothing in it will be sent.')) return;
      const res = await A.call('cancelReminderBatch', { batch_id: id });
      if (!res.ok) return fill(msg, errBox(res.error));
      toast('Batch cancelled'); A.forceFresh(); reload();
    }, 'btn-amber', { id: 'rem-cancel' }) : null;
    screen('Reminders', el('div', { class: 'card', id: 'rem-head' },
      el('div', { class: 'row between' }, el('strong', {}, b.batch_id + ' · ' + (BATCH_KIND[b.kind] || b.kind)), chip(b.status)),
      el('p', { class: 'muted small' }, 'Built ' + b.date + (b.sent_at ? ' · sent ' + fmtWhen(b.sent_at) + ' by ' + (b.sent_by || '') : '') + ' · ' + ready.length + ' ready of ' + items.length)),
      needText && !r.data.texting_ready ? el('p', { class: 'note', id: 'rem-text-off' }, 'Texts will not go out: ' + (r.data.texting_why || 'texting is off') + '. Email messages still send.') : null,
      coll ? el('p', { class: 'muted small', id: 'coll-help' }, 'The collections run drafted these; nothing has gone out. Untick a client to leave them out, then tap Send. A reminder step is recorded only when its message is sent.') : null,
      blocked.length ? el('p', { class: 'note small', id: 'rem-blocked-note', role: 'status' }, blocked.length + ' blocked by test mode. ' + BLOCKED_TAP + '.') : null, wave,
      items.length ? el('ul', { class: 'plain', id: 'rem-items' }, items.map(it => (coll ? collRow : itemRow)(it, b, reload))) : el('p', { class: 'muted' }, 'No messages.'),
      msg, el('div', { class: 'grid2' }, send, retry, cancel), link('‹ Reminders', '#/reminders', 'btn btn-ghost'));
  }

  async function templates() {
    screen('Message templates', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('listMessageTemplates', {});
    if (!r.ok) return screen('Message templates', errBox(r.error));
    const owner = isOwner();
    screen('Message templates', el('p', { class: 'muted small', id: 'tpl-help' }, 'Placeholders: ' + r.data.placeholders.map(p => '{' + p + '}').join(' ') + '. Saving makes a new version; batches not yet sent use it.'),
      r.data.templates.map(t => {
        const subj = t.channel === 'Email' ? el('input', { id: 'tpl-s-' + t.template_id, type: 'text', value: t.subject, maxlength: '200', disabled: !owner }) : null;
        const body = el('textarea', { id: 'tpl-b-' + t.template_id, rows: t.channel === 'Email' ? '8' : '3', maxlength: '4000', disabled: !owner }, t.body);
        const save = owner ? btn('Save new version', async () => {
          const res = await A.call('saveMessageTemplate', { template_id: t.template_id, subject: subj ? subj.value : '', body: body.value });
          if (!res.ok) return toast(errMsg(res.error));
          toast(t.template_id + ' saved'); templates();
        }, 'btn-ghost btn-sm') : null;
        return el('div', { class: 'card tpl', id: 'tpl-' + t.template_id }, el('div', { class: 'row between' }, el('strong', {}, t.template_id), el('span', { class: 'muted small' }, t.channel + (t.version ? ' · v' + t.version : ''))),
          subj ? [el('label', { for: subj.id }, 'Subject'), subj] : null, el('label', { for: body.id }, 'Message'), body, save);
      }), link('‹ Reminders', '#/reminders', 'btn btn-ghost'));
  }

  function clientNoticeBlock(c, d, reload) {
    const s = el('select', { id: 'rem-channel' }, CHANNELS.map(([v, t]) => el('option', { value: v, selected: (c.reminder_channel || 'None') === v || false }, t)));
    const save = btn('Save', async () => {
      const r = await A.call('setClientReminders', { client_id: c.client_id, reminder_channel: s.value });
      if (!r.ok) return toast(errMsg(r.error));
      toast('Visit reminders: ' + s.options[s.selectedIndex].textContent + (r.data.warning ? ' (' + r.data.warning + ')' : '')); reload();
    }, 'btn-ghost btn-sm', { id: 'rem-channel-save' });
    return [el('h2', {}, 'Visit reminders'), el('div', { class: 'card', id: 'rem-client' },
      el('label', { for: 'rem-channel' }, 'Day-before reminders and moved-visit notices'), el('div', { class: 'row' }, s, save),
      c.do_not_contact ? el('p', { class: 'note small' }, 'Do not contact is on: no reminders go out whatever this says.') : null,
      el('p', { class: 'muted small' }, 'They wait in Reminders until someone taps Send batch.'))];
  }

  function noticeSettingsBlock() {
    return [el('h2', {}, 'Client messages'), el('div', { class: 'card', id: 'notice-links' }, el('div', { class: 'grid2' },
      link('Reminders', '#/reminders', 'btn btn-ghost'), link('Message templates', '#/reminders/templates', 'btn btn-ghost'),
      isOwner() ? link('Pricing (price changes)', '#/pricing', 'btn btn-ghost') : null))];
  }

  /* ======================= Pricing: price-increase waves + bulk catalog change (PriceWaves.gs, Owner) ======================= */

  const KINDS = ['Recurring', 'Commercial', 'OneOff', 'Robot'];
  const REASONS = ['Price', 'Moving', 'Service quality', 'Doing it themselves', 'Switched company', 'Budget / season', 'Other'];
  const ENT = { AgreementLines: 'Agreement line', RecurringRules: 'Imported rule', PropertyOverrides: 'Property price', Catalog: 'Catalog default', Visits: 'Planned visit' };
  const cents = s => { const t = String(s || '').replace(/[$,\s]/g, ''); if (t === '') return ''; const x = Number(t); return isFinite(x) ? Math.round(x * 100) : NaN; };
  const today = () => U.me().today;
  const field = (lab, input) => el('div', {}, el('label', { for: input.id }, lab), input);
  const inp = (id, value, extra) => el('input', Object.assign({ id, type: 'text', value: value === undefined || value === null ? '' : String(value) }, extra || {}));

  function changeTable(rows, id) {
    return el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id },
      el('thead', {}, el('tr', {}, ['Client', 'What', 'Old', 'New'].map((h, i) => el('th', { scope: 'col', class: i > 1 ? 'num' : false }, h)))),
      el('tbody', {}, rows.map(t => el('tr', {}, el('td', {}, t.client_name || '—'), el('td', {}, t.name || t.item_id || '', el('div', { class: 'muted small' }, ENT[t.entity] || t.entity)),
        el('td', { class: 'num' }, money(t.old_cents)), el('td', { class: 'num' }, el('span', { class: 'wave-up' }, money(t.new_cents))))))));
  }
  const money = c => U.money(c);
  const churn = w => (w.notice_date ? 'Cancelled after notice: ' + (w.cancellations_30d === '' || w.cancellations_30d === undefined ? 0 : w.cancellations_30d) + ' in 30 days · ' +
    (w.cancellations_90d === '' || w.cancellations_90d === undefined ? 0 : w.cancellations_90d) + ' in 90 days' + (w.churn_pct_90d !== null && w.churn_pct_90d !== undefined ? ' (' + w.churn_pct_90d + '% of ' + w.clients + ' clients)' : '') : '');

  async function pricing(args) {
    if (!isOwner()) return screen('Pricing', el('p', { class: 'muted' }, 'Pricing is Owner only.'));
    if (args[0] === 'catalog') return catalogChange();
    if (args[0]) return wavePage(args[0]);
    screen('Pricing', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('listPriceWaves', {});
    if (!r.ok) return screen('Pricing', errBox(r.error));
    const out = el('div', { id: 'pw-out', 'aria-live': 'polite' });
    const f = { name: inp('pw-name', today().slice(0, 4) === '2026' ? '2027 price increase' : 'Price increase', { maxlength: '120' }), how: el('select', { id: 'pw-how' }, [['pct', '% increase'], ['flat', '$ per visit']].map(([v, t]) => el('option', { value: v }, t))),
      amt: inp('pw-amt', '5', { inputmode: 'decimal' }), round: el('input', { id: 'pw-round', type: 'checkbox', checked: true }),
      kinds: KINDS.map(k => el('input', { id: 'pw-k-' + k, type: 'checkbox', checked: k === 'Recurring' || k === 'Commercial' })),
      ctype: el('select', { id: 'pw-ctype' }, [['', 'All clients'], ['Residential', 'Residential'], ['Commercial', 'Commercial']].map(([v, t]) => el('option', { value: v }, t))),
      min: inp('pw-min', '', { inputmode: 'decimal', placeholder: 'no minimum' }), excl: inp('pw-excl', '', { placeholder: 'C-0012, C-0040' }),
      eff: el('input', { id: 'pw-eff', type: 'date', value: today().slice(0, 4) + '-' + (today() < today().slice(0, 4) + '-12-01' ? '12-01' : '12-31') }), notice: el('input', { id: 'pw-notice', type: 'date', value: today() }) };
    const want = () => {
      const amt = String(f.amt.value).trim(), o = { name: f.name.value.trim(), effective_date: f.eff.value, notice_date: f.notice.value, round_cents: f.round.checked ? 100 : '',
        scope: { kinds: KINDS.filter((k, i) => f.kinds[i].checked), client_type: f.ctype.value || undefined, min_price: f.min.value.trim() ? cents(f.min.value) : undefined,
          exclude_client_ids: f.excl.value.split(',').map(x => x.trim().toUpperCase()).filter(Boolean) } };
      if (f.how.value === 'pct') o.pct_bp = Math.round(Number(amt) * 100); else o.flat_cents = cents(amt);
      return o;
    };
    const preview = btn('Preview', async () => {
      const res = await A.call('previewPriceWave', want());
      if (!res.ok) return fill(out, errBox(res.error));
      const d = res.data, c = d.counts;
      fill(out, el('p', { class: 'note', id: 'pw-summary' }, c.clients + ' client(s): ' + c.lines + ' agreement line(s), ' + c.overrides + ' property price(s), ' + c.rules + ' imported rule(s), ' + c.visits + ' planned visit(s). ' +
        (d.change_per_visit_cents >= 0 ? '+' : '') + money(d.change_per_visit_cents) + ' per round of visits.'), d.targets.length ? changeTable(d.targets, 'pw-preview') : el('p', { class: 'muted' }, 'Nothing would change.'),
        d.targets.length ? btn('Create wave (Draft)', async () => {
          const cr = await A.call('createPriceWave', want());
          if (!cr.ok) return fill(out, errBox(cr.error));
          toast('Wave ' + cr.data.wave.wave_id + ' saved as Draft'); location.hash = '#/pricing/' + encodeURIComponent(cr.data.wave.wave_id);
        }, 'btn-primary', { id: 'pw-create' }) : null);
    }, 'btn-sage', { id: 'pw-preview-btn' });
    screen('Pricing',
      el('p', { class: 'muted small' }, 'A price wave raises agreement prices from one date. Preview, create, build the notice letters (they wait in Reminders until you tap Send batch), then it applies on its effective date. Revert works until a visit is done at the new price.'),
      r.data.waves.length ? el('ul', { class: 'plain stops', id: 'pw-list' }, r.data.waves.map(w => el('li', {}, el('a', { class: 'stop', href: '#/pricing/' + encodeURIComponent(w.wave_id) },
        el('span', { class: 'stop-main' }, el('strong', {}, w.wave_id + ' · ' + w.name), el('span', { class: 'muted' }, (w.kind === 'Catalog' ? 'Catalog · ' : '') + (w.pct_bp ? (w.pct_bp / 100) + '%' : money(w.flat_cents)) + ' from ' + w.effective_date),
          churn(w) ? el('span', { class: 'muted small' }, churn(w)) : null,
          Number(w.notices_blocked) > 0 && ['Draft', 'Pending'].indexOf(w.status) >= 0 ? el('span', { class: 'error small pw-row-blocked' }, 'Waiting on ' + w.notices_blocked + ' blocked notice' + (Number(w.notices_blocked) === 1 ? '' : 's')) : null), chip(w.status))))) : el('p', { class: 'muted', id: 'pw-list' }, 'No price waves yet.'),
      el('h2', {}, 'New price wave'), el('div', { class: 'card', id: 'pw-form' }, field('Name', f.name), el('div', { class: 'grid2 tight' }, field('Change', f.how), field('Amount', f.amt)),
        el('label', { class: 'check' }, f.round, ' Round new prices to whole dollars'),
        el('fieldset', { class: 'plain' }, el('legend', {}, 'Agreement kinds'), KINDS.map((k, i) => el('label', { class: 'check' }, f.kinds[i], ' ' + k))),
        el('div', { class: 'grid2 tight' }, field('Clients', f.ctype), field('Only lines from ($)', f.min)), field('Leave out clients (ids)', f.excl),
        el('div', { class: 'grid2 tight' }, field('Notice date', f.notice), field('Effective date', f.eff)), preview),
      out, link('Bulk change by catalog item ›', '#/pricing/catalog', 'btn btn-ghost', { id: 'pw-catalog-link' }));
  }

  /* Pass 20 (Codex Medium): a wave becomes Noticed only when every required notice is Sent or waived; a blocked notice keeps it pending.
   * getPriceWave.notices = {required, sent, waived, blocked, failed, waiting}; listPriceWaves rows carry notices_blocked. */
  function waveWait(w, d) {
    const n = Number((d.notices && d.notices.blocked) || 0);
    if (!n || ['Draft', 'Pending'].indexOf(w.status) < 0) return null;
    return el('p', { class: 'note', id: 'pw-blocked', role: 'status' }, 'Waiting on ' + n + ' blocked notice' + (n === 1 ? '' : 's') + ': the wave stays pending until ' + (n === 1 ? 'it is' : 'they are') + ' sent. ' + BLOCKED_TAP + ', in the notice letters.');
  }
  async function wavePage(id) {
    screen('Pricing', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getPriceWave', { wave_id: id });
    if (!r.ok) return screen('Pricing', errBox(r.error), link('‹ Pricing', '#/pricing', 'btn btn-ghost'));
    const d = r.data, w = d.wave, msg = el('div', { 'aria-live': 'polite' }), reload = () => wavePage(id);
    const act = (label, fn, ask, cls, after) => btn(label, async () => {
      if (ask && !confirm(ask)) return;
      const res = await A.call(fn, { wave_id: id });
      if (!res.ok) return fill(msg, errBox(res.error));
      if (after) return after(res.data);
      toast(label + ': done'); reload();
    }, cls || 'btn-primary', { id: 'pw-' + fn });
    const acts = [];
    if (w.status === 'Draft' && w.kind === 'Wave') acts.push(d.batch && d.batch.status !== 'Cancelled' ? link('Notice letters: ' + d.batch.batch_id + ' (' + d.batch.status + ') ›', '#/reminders/' + encodeURIComponent(d.batch.batch_id), 'btn btn-sage', { id: 'pw-batch' })
      : act('Build notice letters', 'noticePriceWave', '', 'btn-sage', x => { toast(x.items + ' letter(s) ready: review and tap Send batch'); location.hash = '#/reminders/' + encodeURIComponent(x.batch.batch_id); }));
    /* Pass 22 (Codex 12-08 N7): a Noticed wave whose scope gained a client after the notice (a new agreement) can make the missing letters:
     * noticeWaveMissing {wave_id} -> {created, batch_id}; they wait in a new PriceNotice batch for the Send tap like the first ones.
     * getPriceWave.missing_notices (when the server sends it) says how many; 0 hides the button. */
    const missN = d.missing_notices === undefined || d.missing_notices === null ? null : Number(d.missing_notices) || 0;
    if (w.kind === 'Wave' && w.status === 'Noticed' && missN !== 0) acts.push(act('Generate missing letters' + (missN ? ' (' + missN + ')' : ''), 'noticeWaveMissing', '', 'btn-sage', x => {
      if (!x.created) { toast('No letters missing: every client in this wave has one'); return reload(); }
      toast(x.created + ' letter(s) ready: review and tap Send batch'); location.hash = '#/reminders/' + encodeURIComponent(x.batch_id);
    }));
    if (['Draft', 'Noticed'].indexOf(w.status) >= 0 && w.effective_date <= d.today) acts.push(act('Apply now', 'applyPriceWave', 'Apply ' + w.name + ' now?' + (w.status === 'Draft' ? ' No notice letters were sent.' : '')));
    if (w.status === 'Applied') acts.push(d.revert_problem ? el('p', { class: 'muted small', id: 'pw-norevert' }, 'Revert is no longer possible: ' + d.revert_problem) : act('Revert', 'revertPriceWave', 'Put every price back as it was?', 'btn-amber'));
    if (['Draft', 'Noticed'].indexOf(w.status) >= 0) acts.push(act('Cancel wave', 'cancelPriceWave', 'Cancel this wave? Nothing changes.', 'btn-ghost'));
    const rows = d.changes.length ? d.changes : (d.preview ? d.preview.targets : []);
    screen('Pricing', el('div', { class: 'card', id: 'pw-head' }, el('div', { class: 'row between' }, el('strong', {}, w.wave_id + ' · ' + w.name), chip(w.status)),
        el('p', { class: 'muted small' }, (w.pct_bp ? (w.pct_bp / 100) + '%' : money(w.flat_cents)) + ' · effective ' + w.effective_date + (w.notice_date ? ' · notice ' + w.notice_date : '') +
          (w.applied_at ? ' · applied ' + String(w.applied_at).slice(0, 10) : '') + (w.reverted_at ? ' · reverted ' + String(w.reverted_at).slice(0, 10) : '')),
        churn(w) ? el('p', { id: 'pw-churn' }, churn(w)) : null,
        (w.cancel_reasons || []).length ? el('ul', { class: 'plain small', id: 'pw-reasons' }, w.cancel_reasons.map(x => el('li', {}, x.date + ' · ' + x.agreement_id + ' · ' + (x.reason || 'no reason')))) : null),
      waveWait(w, d),
      missN ? el('p', { class: 'note', id: 'pw-missing', role: 'status' }, missN + ' client' + (missN === 1 ? '' : 's') + ' came into this wave after the notice and ' + (missN === 1 ? 'has' : 'have') + ' no letter yet: tap Generate missing letters.') : null,
      w.status === 'Draft' && w.kind === 'Wave' && w.effective_date > d.today ? el('p', { class: 'note small' }, 'Applies by itself on ' + w.effective_date + ' once the notice letters are sent.') : null,
      el('h2', {}, d.changes.length ? 'Changes' : 'Would change'), rows.length ? changeTable(rows, 'pw-changes') : el('p', { class: 'muted' }, 'Nothing.'),
      msg, acts.length ? el('div', { class: 'grid2' }, acts) : null, link('‹ Pricing', '#/pricing', 'btn btn-ghost'));
  }

  async function catalogChange() {
    screen('Pricing', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('quoteOptions', {});
    if (!r.ok) return screen('Pricing', errBox(r.error));
    const items = (r.data.catalog || []).filter(i => i.default_price_cents !== '' && i.default_price_cents !== undefined);
    const boxes = items.map(i => el('input', { type: 'checkbox', id: 'pc-' + i.item_id, value: i.item_id })), out = el('div', { 'aria-live': 'polite', id: 'pc-out' });
    const how = el('select', { id: 'pc-how' }, [['pct', '% change'], ['flat', '$ change']].map(([v, t]) => el('option', { value: v }, t))), amt = inp('pc-amt', '5', { inputmode: 'decimal' });
    const want = () => { const o = { name: 'Catalog change ' + today(), kind: 'Catalog', round_cents: '', scope: { item_ids: boxes.filter(b => b.checked).map(b => b.value) } };
      if (how.value === 'pct') o.pct_bp = Math.round(Number(amt.value) * 100); else o.flat_cents = cents(amt.value); return o; };
    const prev = btn('Preview', async () => {
      const res = await A.call('previewPriceWave', want());
      if (!res.ok) return fill(out, errBox(res.error));
      fill(out, res.data.targets.length ? changeTable(res.data.targets, 'pc-preview') : el('p', { class: 'muted' }, 'Nothing would change.'),
        res.data.targets.length ? btn('Apply to the catalog now', async () => {
          if (!confirm('Change ' + res.data.targets.length + ' catalog default price(s) now? New quotes and catalog-priced lines use them; agreements keep their prices.')) return;
          const cr = await A.call('createPriceWave', want());
          if (!cr.ok) return fill(out, errBox(cr.error));
          toast('Catalog updated (' + cr.data.changed + ')'); location.hash = '#/pricing/' + encodeURIComponent(cr.data.wave.wave_id);
        }, 'btn-primary', { id: 'pc-apply' }) : null);
    }, 'btn-sage', { id: 'pc-preview-btn' });
    screen('Pricing', el('p', { class: 'muted small' }, 'Bulk change of catalog default prices (the same engine as a wave, no notice letters). Agreements keep their own prices; use a price wave for those.'),
      el('div', { class: 'card', id: 'pc-form' }, el('fieldset', { class: 'plain' }, el('legend', {}, 'Catalog items'),
        items.map((i, k) => el('label', { class: 'check' }, boxes[k], ' ' + i.name + ' · ' + money(i.default_price_cents)))),
        el('div', { class: 'grid2 tight' }, field('Change', how), field('Amount', amt)), prev), out, link('‹ Pricing', '#/pricing', 'btn btn-ghost'));
  }

  /** Estimate editor: cancel an Accepted / Signed / Active agreement — always asks why. */
  function cancelAgreementPanel(g, panel, done) {
    panel.hidden = false;
    const reason = el('select', { id: 'cx-reason' }, [el('option', { value: '' }, 'Pick a reason…')].concat(REASONS.map(x => el('option', { value: x }, x))));
    const note = el('input', { id: 'cx-note', type: 'text', maxlength: '300', placeholder: 'What did they say? (optional)' }), end = el('input', { id: 'cx-end', type: 'date', value: today() });
    const msg = el('div', { 'aria-live': 'polite' });
    const go = btn('Cancel agreement', async () => {
      if (!reason.value) return fill(msg, el('p', { class: 'error', role: 'alert' }, 'Ask why, and pick the reason.'));
      if (!confirm('Cancel ' + g.agreement_id + '? Its rules end on ' + end.value + ' and later planned visits come off the schedule.')) return;
      const r = await A.call('cancelAgreement', { agreement_id: g.agreement_id, reason: reason.value, note: note.value.trim(), end_date: end.value });
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Agreement cancelled' + (r.data.removed_visits ? ' · ' + r.data.removed_visits + ' visit(s) removed' : '')); done();
    }, 'btn-amber', { id: 'cx-go' });
    fill(panel, el('h2', {}, 'Cancel agreement'), el('p', { class: 'muted small' }, 'Why are they leaving? (Every cancellation records a reason; price waves show the cancellations that followed their notice.)'),
      field('Reason', reason), field('Note', note), field('Last service day', end), msg, el('div', { class: 'grid2' }, go, btn('Keep it', () => { panel.hidden = true; }, 'btn-ghost')));
  }

  Object.assign(U, { clientNoticeBlock, noticeSettingsBlock, cancelAgreementPanel });
  Object.assign(U.officeScreens, { reminders, pricing });
})();

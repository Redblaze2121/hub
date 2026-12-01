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
  const KIND = { Reminder: 'Reminder', Moved: 'Visit moved', PriceNotice: 'Price notice' };
  const BATCH_KIND = { Reminders: 'Reminders + moved visits', PriceNotice: 'Price notice' };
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

  function itemRow(it, batch, reload) {
    const draft = batch.status === 'Draft';
    const toggle = draft && (it.status === 'Draft' || it.status === 'Skipped') ? btn(it.status === 'Draft' ? 'Skip' : 'Include', async () => {
      const r = await A.call('skipReminderItem', { item_id: it.item_id, skip: it.status === 'Draft' });
      if (!r.ok) return toast(errMsg(r.error));
      reload();
    }, 'btn-ghost btn-sm') : null;
    return el('li', { class: 'rem-item', 'data-item': it.item_id },
      el('div', { class: 'row between' }, el('strong', {}, it.client_name), el('span', {}, chip(it.status), toggle)),
      el('div', { class: 'muted small' }, (KIND[it.kind] || it.kind) + ' · ' + it.channel + (it.to_email && it.channel !== 'Text' ? ' · ' + it.to_email : '') + (it.to_phone && it.channel !== 'Email' ? ' · ' + phone(it.to_phone) : '') +
        (it.result ? ' · ' + it.result : '')),
      el('details', {}, el('summary', {}, 'Preview'),
        it.email_subject ? [el('p', {}, el('strong', {}, it.email_subject)), el('pre', { class: 'msg-preview' }, it.email_text)] : null,
        it.text ? [el('p', { class: 'muted small' }, 'Text message'), el('pre', { class: 'msg-preview' }, it.text)] : null));
  }

  async function batchPage(id) {
    screen('Reminders', el('p', { class: 'muted' }, 'Loading…'));
    const r = await A.call('getReminderBatch', { batch_id: id });
    if (!r.ok) return screen('Reminders', errBox(r.error), link('‹ Reminders', '#/reminders', 'btn btn-ghost'));
    const b = r.data.batch, items = r.data.items, ready = items.filter(i => i.status === 'Draft'), msg = el('div', { 'aria-live': 'polite' });
    const reload = () => batchPage(id);
    const needText = ready.some(i => i.channel !== 'Email');
    const send = b.status === 'Draft' ? btn('Send batch (' + ready.length + ')', async () => {
      if (!confirm('Send ' + ready.length + ' message(s) now? Each client gets one message' + (needText ? ' (texts only if texting is on)' : '') + '.')) return;
      send.disabled = true;
      const res = await A.call('sendReminderBatch', { batch_id: id });
      if (!res.ok) { send.disabled = false; return fill(msg, errBox(res.error)); }
      toast(res.data.already ? 'Already sent' : 'Sent ' + res.data.sent + (res.data.failed ? ', ' + res.data.failed + ' failed' : '') + (res.data.skipped ? ', ' + res.data.skipped + ' skipped' : ''));
      A.forceFresh(); reload();
    }, 'btn-primary', { id: 'rem-send', disabled: !ready.length }) : null;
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
      items.length ? el('ul', { class: 'plain', id: 'rem-items' }, items.map(it => itemRow(it, b, reload))) : el('p', { class: 'muted' }, 'No messages.'),
      msg, el('div', { class: 'grid2' }, send, cancel), link('‹ Reminders', '#/reminders', 'btn btn-ghost'));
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

  Object.assign(U, { clientNoticeBlock, noticeSettingsBlock });
  Object.assign(U.officeScreens, { reminders });
})();

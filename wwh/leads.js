/* leads.js — pass 27 (BUILD_BRIEF_PASS27 Part 2, Builder A): leads a person or an AI agent adds, on top of the existing lead model (a Prospect
 * client + an Inbox item + a NewLead follow-up in the Pipeline; no separate lead store). Owner + Office only.
 *   U.leadBlock(item, {kind, reload})   inside an Inbox item (kind 'inbox') or a Pipeline card (kind 'pipe') whose client is a Prospect
 *                          (item.client_status): an "Added by AI — review" chip while item.ai_review (an agent added it and no person has confirmed it;
 *                          an agent's note on a New inbox item shows the chip too), and the lead's actions: **Make client** (one tap: confirmLead
 *                          {client_id} → Active), **Looks right** (AI-added only: confirmLead {client_id, keep_prospect: true} = stays a Prospect,
 *                          chip cleared), **Book site visit** (Pipeline; the Inbox item has its own: the open-times sheet, booking.js) and
 *                          **Merge into…** (a client search, then one confirm: mergeLead {client_id, into_client_id}; nothing is deleted).
 *   U.newLeadSheet(done)   "New lead" (Pipeline and Inbox): name, phone, email, address, city, zip, what they want (≤ 500), how they found us →
 *                          addLead {name, phone?, email?, address1?, city?, zip?, wants, source?} → {client, property?, inbox_item | pipeline_item,
 *                          duplicate_of?}. A duplicate (same phone, email or address) is not a new client: "Looks like <name> is already a client —
 *                          added your note there" with a link to that client. No message is ever sent to the lead.
 * textContent only, never innerHTML with data. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, link, toast, errMsg, openSheet, closeSheet } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const office = () => !!U.me() && (U.me().role === 'Owner' || U.me().role === 'Office');
  const SOURCES = ['', 'Phone call', 'Text', 'Walk-in', 'Referral', 'Website', 'Yard sign', 'Facebook', 'Other'];
  const byAgent = it => /^agent:/.test(String(it.created_by || ''));
  const aiChip = () => el('span', { class: 'chip chip-ai', title: 'An AI assistant added this. Check it, then Make client, Looks right or Merge.' }, 'Added by AI — review');

  /* ---------- the lead's chip + actions on an Inbox item / Pipeline card ---------- */
  function leadBlock(it, o) {
    if (!office() || !it) return null;
    const kind = (o && o.kind) || 'inbox', reload = (o && o.reload) || (() => U.render());
    // a lead = its client is a Lead / Prospect (client_status); a server without that field: an AI-added item still to review
    const lead = !!it.client_id && (it.client_status !== undefined && it.client_status !== '' ? it.client_status === 'Prospect' || it.client_status === 'Lead' : it.ai_review === true);
    const chipOn = it.ai_review === true || (kind === 'inbox' && byAgent(it) && it.status === 'New');
    if (!lead) return chipOn ? el('div', { class: 'lead-box', 'data-lead': it.client_id || '' }, aiChip()) : null;
    const cid = it.client_id, name = it.client_name || it.name || cid, out = el('div', { 'aria-live': 'polite' }), panel = el('div', { class: 'panel lead-merge', hidden: true });
    const make = btn('Make client', async () => {
      make.disabled = true;
      const r = await A.call('confirmLead', { client_id: cid });
      make.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      const nm = (r.data.client && r.data.client.display_name) || name;
      toast(r.data.made_client === false ? 'Checked: ' + nm : nm + ' is a client now'); reload();
    }, 'btn-primary btn-sm', { 'data-make': cid, 'aria-label': 'Make ' + name + ' a client' });
    const keep = it.ai_review === true ? btn('Looks right', async e => {
      const b = e.currentTarget; b.disabled = true;
      const r = await A.call('confirmLead', { client_id: cid, keep_prospect: true });
      b.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      toast('Checked: ' + name + ' stays a lead'); reload();
    }, 'btn-ghost btn-sm', { 'data-keep': cid, 'aria-label': name + ' looks right: keep as a lead' }) : null;
    const book = kind === 'pipe' ? btn('Book site visit', () => (U.bookVisitSheet ? U.bookVisitSheet({ client_id: cid, client_name: name, onBooked: reload })
      : U.siteVisitSheet && U.siteVisitSheet({ client_id: cid, client_name: name }, reload)), 'btn-ghost btn-sm', { 'data-lead-book': cid }) : null;
    if (!U.can('manage_leads')) return el('div', { class: 'lead-box', 'data-lead': cid }, el('div', { class: 'row lead-head' }, chipOn ? aiChip() : null, el('span', { class: 'muted small' }, 'Lead')));   // pass 28: Leads switch off
    const merge = btn('Merge into…', () => mergePanel(panel, cid, name, out, reload), 'btn-ghost btn-sm', { 'data-merge': cid, 'aria-label': 'Merge ' + name + ' into another client' });
    // pass 29 (§8, fieldops.js): the best open time inside the client's own windows -> the "Site visit to approve" item
    const rec = U.recommendButton ? U.recommendButton(it, reload) : null;
    return el('div', { class: 'lead-box', 'data-lead': cid },
      el('div', { class: 'row lead-head' }, chipOn ? aiChip() : null, el('span', { class: 'muted small' }, 'Lead' + (byAgent(it) ? ' · added by ' + String(it.created_by).replace(/^agent:/, 'AI key ') : ''))),
      kind === 'pipe' && U.availabilityLine ? U.availabilityLine(it) : null,
      el('div', { class: 'grid2 lead-acts' }, make, keep, book, rec, merge), panel, out);
  }
  function mergePanel(panel, cid, name, out, reload) {
    if (!panel.hidden) { panel.hidden = true; fill(panel); return; }
    const q = el('input', { id: 'merge-q-' + cid, type: 'search', placeholder: 'Name, phone, email or address', autocomplete: 'off' }), list = el('div', { class: 'merge-hits' });
    let t = null, seq = 0;
    const pick = async c => {
      if (!confirm('Merge "' + name + '" into "' + c.display_name + '"? Its visits, inbox items and notes move to ' + c.display_name + '. Nothing is deleted: the lead is kept, marked Merged.')) return;
      fill(list, el('p', { class: 'muted small' }, 'Merging…'));
      const r = await A.call('mergeLead', { client_id: cid, into_client_id: c.client_id });
      if (!r.ok) return fill(list, errBox(r.error));
      toast('Merged into ' + ((r.data.client && r.data.client.display_name) || c.display_name)); reload();
    };
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
      const my = ++seq, v = q.value.trim();
      if (!v) return fill(list);
      const r = await A.call('listClients', { q: v, limit: 8 });
      if (my !== seq || !list.isConnected) return;
      if (!r.ok) return fill(list, errBox(r.error));
      const rows = (r.data.clients || []).filter(c => c.client_id !== cid && c.status !== 'Merged');
      fill(list, rows.length ? el('ul', { class: 'plain picks' }, rows.map(c => el('li', {}, btn(c.display_name + (c.address ? ' · ' + c.address : ''), () => pick(c), 'btn-ghost btn-pick', { 'data-into': c.client_id }))))
        : el('p', { class: 'muted small' }, 'No other client matches.'));
    }, 250); });
    panel.hidden = false;
    fill(panel, el('label', { for: q.id }, 'Merge ' + name + ' into…'), q, list, btn('Cancel', () => { panel.hidden = true; fill(panel); }, 'btn-ghost btn-sm'));
    q.focus();
  }

  /* ---------- New lead (the office) ---------- */
  async function newLeadSheet(done) {
    await new Promise(r => setTimeout(r, 0));   // after the tap that opened it has passed the page's click-outside handler
    const inp = (id, extra) => el('input', Object.assign({ id, type: 'text', autocomplete: 'off' }, extra || {}));
    const f = { name: inp('nl-name', { maxlength: '80', autocapitalize: 'words' }), phone: inp('nl-phone', { type: 'tel', inputmode: 'tel', maxlength: '20' }),
      email: inp('nl-email', { type: 'email', maxlength: '120' }), addr: inp('nl-addr', { maxlength: '120', placeholder: 'Street' }), city: inp('nl-city', { maxlength: '60', value: 'Denton' }),
      zip: inp('nl-zip', { inputmode: 'numeric', maxlength: '5' }), wants: el('textarea', { id: 'nl-wants', rows: '3', maxlength: '500', placeholder: 'e.g. weekly mowing, front and back' }),
      source: el('select', { id: 'nl-source' }, SOURCES.map(s => el('option', { value: s }, s || '—'))) };
    const out = el('div', { id: 'nl-out', 'aria-live': 'polite' });
    const bad = (t, focus) => { fill(out, el('p', { class: 'error', role: 'alert' }, t)); if (focus) focus.focus(); };
    let force = false;
    const save = btn('Add lead', async () => {
      const v = { name: f.name.value.trim(), phone: f.phone.value.trim(), email: f.email.value.trim(), address1: f.addr.value.trim(), city: f.city.value.trim(), zip: f.zip.value.trim(), wants: f.wants.value.trim(), source: f.source.value };
      if (!v.name) return bad('A name is needed.', f.name);
      if (!v.phone && !v.email && !v.address1) return bad('Add a phone, an email or an address.', f.phone);
      if (v.phone && v.phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '').length !== 10) return bad('The phone number needs 10 digits.', f.phone);
      if (v.zip && !/^\d{5}$/.test(v.zip)) return bad('The zip is 5 digits.', f.zip);
      if (!v.wants) return bad('Say what they want.', f.wants);
      const args = { name: v.name, wants: v.wants };
      ['phone', 'email', 'address1', 'source'].forEach(k => { if (v[k]) args[k] = v[k]; });
      if (v.address1) { if (v.city) args.city = v.city; if (v.zip) args.zip = v.zip; }
      if (force) args.force_new = true;
      save.disabled = true; fill(out, el('p', { class: 'muted small' }, 'Saving…'));
      const r = await A.call('addLead', args);
      save.disabled = false;
      if (!r.ok) return fill(out, errBox(r.error));
      const d = r.data || {};
      if (d.duplicate_of && d.duplicate_of.client_id) {
        const nm = d.duplicate_of.display_name || (d.client && d.client.display_name) || d.duplicate_of.client_id;
        fill(out, el('div', { class: 'note', id: 'nl-dup', role: 'status' }, el('p', {}, 'Looks like ' + nm + ' is already a client — added your note there'),
          d.duplicate_of.why ? el('p', { class: 'muted small' }, '(' + d.duplicate_of.why + ')') : null,
          el('div', { class: 'grid2' }, link('Open ' + nm, '#/client/' + encodeURIComponent(d.duplicate_of.client_id), 'btn btn-ghost btn-sm'),
            btn('Add as new anyway', () => { force = true; save.click(); }, 'btn-ghost btn-sm', { id: 'nl-force' }))));
        save.hidden = true;
        if (done) done(d);
        return;
      }
      force = false;
      closeSheet();
      toast('Lead added: ' + ((d.client && d.client.display_name) || v.name));
      if (done) done(d);
    }, 'btn-primary', { id: 'nl-save' });
    openSheet('newlead', 'form-sheet newlead-sheet', el('h2', {}, 'New lead'),
      field('Name', f.name), el('div', { class: 'grid2 tight' }, field('Phone', f.phone), field('Email', f.email)),
      field('Address', f.addr), el('div', { class: 'grid2 tight' }, field('City', f.city), field('Zip', f.zip)),
      field('What they want', f.wants), field('How they found us', f.source),
      el('p', { class: 'muted small' }, 'A new Prospect client with an inbox item and a follow-up. Same phone, email or address as a client: the note goes to that client instead. Nothing is sent to them.'),
      out, el('div', { class: 'grid2' }, save, btn('Close', closeSheet, 'btn-ghost', { id: 'nl-close' })));
    f.name.focus();
  }
  const newLeadButton = done => (office() && U.can('manage_leads') ? btn('New lead', () => newLeadSheet(done), 'btn-ghost btn-sm', { id: 'lead-new' }) : null);

  Object.assign(U, { leadBlock, newLeadSheet, newLeadButton });
})();

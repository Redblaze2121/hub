/* checklist.js — pass 25 (BUILD_BRIEF_PASS25 §2, Builder A): visit checklists (first visit, robot install, irrigation check, cleanup).
 *   U.checklistCard(o)   the checklist inline on the crew Job screen and the office visit page. o.data = the stop's / visit's `checklist`
 *                        ({template, answers, done_at} or null = no checklist for this visit; undefined = an older server: getVisitChecklist is asked
 *                        once). Big tap targets: a check item is one full-width toggle, a number has − / +, a photo item opens the existing camera /
 *                        photo flow (the item counts as answered on this phone at once; its answer — the photo's Media id — is sent when the upload
 *                        lands: queue.js 'wwh:photo'). Every change autosaves (saveVisitChecklist {visit_id, answers: the changed items (null clears
 *                        one), done: true once nothing required is missing}); answers not yet sent are kept on the phone (kv 'ckl') and go when the
 *                        connection is back.
 *   U.checklistGate(o)   before Done: required items still empty -> a sheet "2 checklist items not done" with Finish anyway / Go back. Never blocks
 *                        (owner principle: essential work is never blocked); with no checklist (or none loaded) Done goes straight through.
 *   U.checklistMissing   the labels still missing (server answers + this phone's unsent ones).
 *   Pass 25b (Codex 12-08g U7): the drafts / pending saves on this phone are kept PER SIGNED-IN PERSON (kv 'ckl' = {v: 2, people: {<principal>:
 *                        {date, map}}}; principal = WWHApi.principal()). After a sign-in change another person's drafts are neither shown nor sent
 *                        (they stay for their owner, who gets them back on sign-in); a save timer of the last person never fires for the next one.
 *   Settings → Checklists (Owner, a details that loads when opened) and #/checklists (Owner + Office, avatar menu): the template editor
 *   (listChecklistTemplates; saveChecklistTemplate {template_id?, name, applies_item_ids, applies_kind, applies_crew, items, active}). */
(function () {
  'use strict';
  const U = window.WWHApp, { A, Q, el, btn, link, toast, errMsg, screen, CREWS } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const isNet = e => !!e && (e.code === 'network' || /^network/.test(A.errText(e)));
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  /* ---------- this phone's answers not yet saved on the server (kv 'ckl': per signed-in person, per day) ---------- */
  // pass 25b (U7): {v: 2, people: {principal: {date, map}}}; store = the signed-in person's own {who, date, map}, never anyone else's
  let store = null, all = null;
  const sending = {}, timers = {}, cards = {};   // cards[visit_id] = {data, say()} for the card on screen
  const day = () => (U.me() && U.me().today) || '';
  const who = () => String((A.principal && A.principal()) || (U.me() && U.me().email) || '').toLowerCase();
  const OLD_DAYS = 7;
  async function loadStore() {
    const me = who();
    if (store && store.date === day() && store.who === me) return store;
    let s = null; try { s = await Q.kvGet('ckl'); } catch (e) { s = null; }
    // an older copy ({date, map}: nobody's name on it) is kept aside under 'unknown' and never loaded or sent
    all = s && s.v === 2 && s.people ? s : { v: 2, people: s && s.map ? { unknown: { date: s.date || '', map: s.map } } : {} };
    const cut = new Date(Date.now() - OLD_DAYS * 864e5).toISOString().slice(0, 10);
    Object.keys(all.people).forEach(k => { if (k !== me && String(all.people[k].date || '') < cut) delete all.people[k]; });
    const mine = me ? all.people[me] : null;
    store = { who: me, date: day(), map: mine && mine.date === day() && mine.map ? mine.map : {} };
    return store;
  }
  const persist = () => {
    if (!store || !all || !store.who || store.who !== who()) return Promise.resolve();   // never write one person's drafts while another is signed in
    all.people[store.who] = { date: store.date, map: store.map };
    return Q.kvSet('ckl', all).catch(() => {});
  };
  const rec = id => (store.map[id] = store.map[id] || { answers: {}, pending: {} });
  const forget = cardsToo => { store = null; all = null; Object.keys(timers).forEach(k => { clearTimeout(timers[k]); delete timers[k]; }); if (cardsToo) Object.keys(cards).forEach(k => delete cards[k]); };
  U.onEnter(() => forget(false));   // a sign-in (another person) starts from what this person saved
  window.addEventListener('wwh:principal', () => forget(true));   // pass 25b (U7): the moment the person changes, nothing of the last one is sent

  const PENDING = 'pending:';   // a photo taken on this phone whose upload has not landed yet (its event_id follows)
  const isPendingPhoto = x => typeof x === 'string' && x.indexOf(PENDING) === 0;
  const isEmpty = (type, x) => x === undefined || x === null || x === '' || (Array.isArray(x) && !x.length) || (type === 'check' && x !== true) ||
    (type === 'number' && !(x !== '' && isFinite(Number(x))));
  const merged = (id, data) => Object.assign({}, (data && data.answers) || {}, store && store.map[id] ? store.map[id].answers : {});
  function missingOf(id, data) {
    const t = data && data.template;
    if (!t) return [];
    const ans = merged(id, data);
    return (t.items || []).filter(i => i.required && isEmpty(i.type, ans[i.id])).map(i => i.label);
  }
  const doneCount = (id, data) => { const t = data.template, ans = merged(id, data); return (t.items || []).filter(i => !isEmpty(i.type, ans[i.id])).length; };

  /* ---------- autosave ---------- */
  // (sending / timers / cards are declared above with the store: forget() clears them)
  function setAnswer(id, data, itemId, value) {
    if (!store || store.who !== who()) return;   // pass 25b (U7): a card of the last person still on screen
    const r = rec(id); r.answers[itemId] = value; r.pending[itemId] = true;
    persist(); clearTimeout(timers[id]); timers[id] = setTimeout(() => send(id, data), 350);
  }
  async function send(id, data) {
    if (sending[id]) { sending[id].again = true; return; }
    if (!store || !store.who || store.who !== who()) return;   // pass 25b (U7): only the signed-in person's own drafts are ever sent
    const mine = store, r = store.map[id];
    if (!r || !Object.keys(r.pending).length) return;
    const keys = Object.keys(r.pending).filter(k => !isPendingPhoto(r.answers[k])), patch = {};   // a photo still uploading waits for its Media id
    if (!keys.length) return;
    keys.forEach(k => { patch[k] = r.answers[k] === '' || r.answers[k] === undefined ? null : r.answers[k]; });
    const done = !!(data && data.template) && !missingOf(id, data).length;   // only when the checklist itself is known
    const say = (t, k) => { const c = cards[id]; if (c && c.say) c.say(t, k); };
    say('Saving…', 'muted');
    sending[id] = { again: false };
    const res = await A.call('saveVisitChecklist', Object.assign({ visit_id: id, answers: patch }, done ? { done: true } : {}));
    const again = sending[id].again; delete sending[id];
    if (mine !== store) return;   // the person changed while this save was out: nothing more for the last person (their copy stays on the phone)
    if (!res.ok) {
      if (isNet(res.error)) say('Saved on this phone. It goes to the office when you have signal.', 'muted');
      else say('Not saved: ' + errMsg(res.error), 'error');
      return;
    }
    keys.forEach(k => { if (r.answers[k] === patch[k] || (patch[k] === null && (r.answers[k] === '' || r.answers[k] === undefined))) delete r.pending[k]; });
    // what the server now holds becomes the visit's own copy (a later Job redraw starts from it)
    if (data) { data.answers = Object.assign({}, res.data.answers || {}); data.done_at = res.data.done_at || ''; }   // the reply holds every stored answer
    if (data) Object.keys(res.data.answers || {}).forEach(k => { if (!r.pending[k]) delete r.answers[k]; });
    persist();
    const miss = Array.isArray(res.data.missing) ? res.data.missing : missingOf(id, data);
    say(miss.length ? 'Saved · ' + plural(miss.length, 'required item') + ' to go' : 'Saved · checklist complete ✓', miss.length ? 'muted' : 'ok');
    if (again || Object.keys(r.pending).some(k => !isPendingPhoto(r.answers[k]))) send(id, data);
  }
  // back online: send what waited on this phone
  window.addEventListener('online', () => { if (!store || store.who !== who()) return; Object.keys(store.map).forEach(id => { const c = cards[id]; send(id, c ? c.data : null); }); });
  // a checklist photo that was waiting for its upload: its event_id becomes the Media id the server stored
  window.addEventListener('wwh:photo', async e => {
    const d = e.detail || {};
    if (!d.event_id || !d.media_id) return;
    await loadStore();
    Object.keys(store.map).forEach(id => { const r = store.map[id]; let hit = false;
      Object.keys(r.answers).forEach(k => { if (r.answers[k] === PENDING + d.event_id) { r.answers[k] = d.media_id; r.pending[k] = true; hit = true; } });
      if (hit) { const c = cards[id]; send(id, c ? c.data : null); }
    });
    persist();
  });

  /* ---------- the card ---------- */
  let focusFirstMissing = '';
  /**
   * o = {visit_id, data, photo(item, onSaved(ev)), office?: bool}. Returns the card (filled now, or after getVisitChecklist when o.data is undefined).
   * Returns null when the visit has no checklist (o.data === null).
   */
  function checklistCard(o) {
    if (o.data === null) return null;
    const card = el('section', { class: 'card ckl', id: 'ckl-card', 'data-visit': o.visit_id, 'aria-labelledby': 'ckl-h' }, el('p', { class: 'muted small' }, 'Loading the checklist…'));
    (async () => {
      await loadStore();
      let data = o.data;
      if (data === undefined) {
        const r = await A.fetchFor('getVisitChecklist', { visit_id: o.visit_id });
        if (!r.ok) return fill(card, el('h2', { id: 'ckl-h' }, 'Checklist'), el('p', { class: 'muted small' }, 'Could not load the checklist: ' + errMsg(r.error)));
        data = r.data && r.data.template ? r.data : null;
        if (!data) { card.remove(); return; }
      }
      drawCard(card, o, data);
      if (store.map[o.visit_id] && Object.keys(store.map[o.visit_id].pending).length) send(o.visit_id, data);   // left over from offline
    })();
    return card;
  }
  function drawCard(card, o, data) {
    const id = o.visit_id, t = data.template, ans = merged(id, data);
    const status = el('p', { class: 'small ckl-status', id: 'ckl-status', role: 'status', 'aria-live': 'polite' });
    const say = (txt, k) => { status.textContent = txt; status.className = 'small ckl-status' + (k === 'error' ? ' error' : k === 'ok' ? ' pos-ok' : ' muted'); };
    const prog = el('span', { class: 'muted small', id: 'ckl-progress' });
    const progress = () => { const n = doneCount(id, data), tot = (t.items || []).length, miss = missingOf(id, data).length;
      prog.textContent = n + ' of ' + tot + ' done'; card.dataset.missing = String(miss); };
    cards[id] = { data, say };
    const change = (item, v) => { setAnswer(id, data, item.id, v); progress(); };
    const items = (t.items || []).map(item => {
      const v = ans[item.id], req = item.required ? el('span', { class: 'ckl-req' }, ' required') : null, li = el('li', { class: 'ckl-item', 'data-item': item.id, 'data-type': item.type });
      const mark = () => { li.dataset.done = String(!isEmpty(item.type, merged(id, data)[item.id])); };
      if (item.type === 'check') {
        const b = btn('', () => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); b.querySelector('.ckl-box').textContent = on ? '✓' : ''; change(item, on); mark(); },
          'btn-ghost ckl-check', { 'aria-pressed': String(v === true), id: 'ckl-' + item.id });
        b.append(el('span', { class: 'ckl-box', 'aria-hidden': 'true' }, v === true ? '✓' : ''), el('span', { class: 'ckl-l' }, item.label), req);
        li.append(b);
      } else if (item.type === 'text') {
        const ta = el('textarea', { id: 'ckl-' + item.id, rows: '2', maxlength: '1000' }, v || '');
        let tt = null;
        ta.addEventListener('input', () => { clearTimeout(tt); tt = setTimeout(() => { change(item, ta.value.trim()); mark(); }, 1200); });
        ta.addEventListener('change', () => { clearTimeout(tt); change(item, ta.value.trim()); mark(); });   // '' goes as null (clears the answer)
        li.append(el('label', { for: ta.id, class: 'ckl-l' }, item.label, req), ta);
      } else if (item.type === 'number') {
        const n = el('input', { id: 'ckl-' + item.id, type: 'number', inputmode: 'decimal', step: 'any', value: v === undefined || v === null ? '' : String(v) });
        const put = () => { change(item, n.value === '' ? '' : Number(n.value)); mark(); };
        const step = k => { const x = (Number(n.value) || 0) + k; n.value = String(Math.max(0, x)); put(); };
        n.addEventListener('change', put);
        li.append(el('label', { for: n.id, class: 'ckl-l' }, item.label, req),
          el('div', { class: 'row ckl-num' }, btn('−', () => step(-1), 'btn-ghost ckl-step', { 'aria-label': 'One less: ' + item.label }), n, btn('+', () => step(1), 'btn-ghost ckl-step', { 'aria-label': 'One more: ' + item.label })));
      } else if (item.type === 'photo') {
        const has = !isEmpty('photo', v), up = isPendingPhoto(v);
        li.append(el('div', { class: 'ckl-l' }, item.label, req),
          !o.photo ? el('p', { class: 'muted small' }, has ? '✓ Photo added' : 'Photos are off for you (ask the owner).') : btn(up ? '✓ Photo taken (uploading) · take another' : has ? '✓ Photo added · take another' : 'Take photo', () => o.photo(item, async ev => { if (ev && ev.event_id) { change(item, PENDING + ev.event_id); mark(); } }),
            has ? 'btn-ghost ckl-photo' : 'btn-sage ckl-photo', { id: 'ckl-' + item.id, 'data-has': String(has), 'data-uploading': String(up) }));
      }
      mark();
      return li;
    });
    const miss0 = missingOf(id, data);
    fill(card, el('div', { class: 'row between' }, el('h2', { id: 'ckl-h' }, 'Checklist'), prog),
      el('p', { class: 'muted small ckl-name' }, t.name || ''),
      el('ul', { class: 'plain ckl-items', id: 'ckl-items' }, items), status);
    progress();
    say(data.done_at && !miss0.length ? 'Checklist complete ✓' : miss0.length ? plural(miss0.length, 'required item') + ' to go · saves as you tap' : 'Saves as you tap', data.done_at && !miss0.length ? 'ok' : 'muted');
    if (focusFirstMissing === id) {
      focusFirstMissing = '';
      setTimeout(() => { const first = [...card.querySelectorAll('.ckl-item')].find(li => li.dataset.done !== 'true' && (t.items.find(i => i.id === li.dataset.item) || {}).required);
        const f = first && first.querySelector('button, input, textarea'); if (first && first.scrollIntoView) first.scrollIntoView({ block: 'center' }); if (f) f.focus(); }, 60);
    }
  }

  /* ---------- the reminder before Done ---------- */
  /** o = {visit_id, data, proceed(), back()}. */
  async function checklistGate(o) {
    await loadStore();
    const miss = o.data ? missingOf(o.visit_id, o.data) : [];
    if (!miss.length) return o.proceed();
    const n = miss.length;
    U.openSheet('ckl', 'form-sheet', el('h2', { id: 'ckl-gate-h' }, plural(n, 'checklist item') + ' not done'),
      el('ul', { class: 'plain ckl-gate-list', id: 'ckl-gate-list' }, miss.map(l => el('li', {}, l))),
      el('p', { class: 'muted small' }, 'You can still finish. The office sees what was left.'),
      el('div', { class: 'grid2', id: 'ckl-gate' },
        btn('Go back', () => { U.closeSheet(); focusFirstMissing = o.visit_id; o.back(); }, 'btn-sage', { id: 'ckl-back' }),
        btn('Finish anyway', () => { U.closeSheet(); o.proceed(); }, 'btn-ghost', { id: 'ckl-finish' })));
  }
  /** Labels still missing for a visit; [] when there is no checklist (or none loaded). */
  async function checklistMissing(visitId, data) { await loadStore(); return data ? missingOf(visitId, data) : []; }

  /* ======================= Settings → Checklists / #/checklists: the template editor ======================= */
  // Visits.kind (schema) + 'First' = the first visit at a property (Quality.gs rule); Task gets no checklist
  const KINDS = [['First', 'First visit'], ['Recurring', 'Recurring'], ['OneOff', 'One-off'], ['Makeup', 'Rain makeup'], ['Callback', 'Callback'], ['SiteVisit', 'Site visit'],
    ['Robot', 'Robot'], ['Warranty', 'Warranty']];
  const listOf = v => (Array.isArray(v) ? v.map(String) : String(v === undefined || v === null ? '' : v).split(',')).map(x => x.trim()).filter(Boolean);
  const TYPES = [['check', 'Check'], ['text', 'Text'], ['number', 'Number'], ['photo', 'Photo']];
  const kindName = k => (KINDS.find(x => x[0] === k) || [k, k])[1];
  const isDraft = t => t.draft === true || /draft/i.test(t.name || '');
  const newId = () => 'i' + Math.random().toString(36).slice(2, 8);
  const appliesText = (t, cat) => {
    const names = listOf(t.applies_item_ids).map(i => ((cat || []).find(c => c.item_id === i) || {}).name || i), kinds = listOf(t.applies_kind), crews = listOf(t.applies_crew);
    const out = [names.length ? 'Service: ' + names.join(', ') : '', kinds.length ? 'Kind: ' + kinds.map(kindName).join(', ') : '', crews.length ? 'Crew: ' + crews.join(', ') : ''].filter(Boolean);
    return out.length ? out.join(' · ') : 'Not matched to any visit yet';
  };
  const checks = (id, label, opts, on) => el('div', { class: 'ct-svc', id, role: 'group', 'aria-label': label }, opts.map(([v, l]) => el('label', { class: 'check ct-svc-i' },
    el('input', { type: 'checkbox', value: v, checked: on.indexOf(v) >= 0 || false }), ' ' + l)));
  const picked = box => [...box.querySelectorAll('input:checked')].map(i => i.value);

  /** The editor into host (loads listChecklistTemplates; the catalog loads when a form opens). */
  async function editor(host) {
    fill(host, el('p', { class: 'muted small' }, 'Loading…'));
    const r = await A.fetchFor('listChecklistTemplates', {});
    if (!r.ok) return fill(host, errBox(r.error));
    const list = r.data.templates || [], form = el('div', { id: 'ckl-form' }), reload = () => { A.forceFresh(); editor(host); };
    const draftN = list.filter(isDraft).length;
    fill(host, el('p', { class: 'muted small' }, 'A visit gets the first active checklist that matches its service, else its kind, else its crew. The crew fills it on the Job screen; nothing is blocked when an item is left.'),
      draftN ? el('p', { class: 'note small', id: 'ckl-drafts' }, plural(draftN, 'checklist') + ' still say DRAFT: check the items, take DRAFT out of the name, switch it on, Save.') : null,
      list.length ? el('ul', { class: 'plain ckl-tpls', id: 'ckl-tpls' }, list.map(t => el('li', { 'data-tpl': t.template_id },
        el('div', { class: 'row between' }, el('strong', {}, t.name),
          el('span', { class: 'row wait-chips' }, isDraft(t) ? el('span', { class: 'chip chip-skipped' }, 'DRAFT') : null, t.active === false ? el('span', { class: 'chip chip-planned' }, 'Off') : null)),
        el('div', { class: 'muted small' }, appliesText(t) + ' · ' + plural((t.items || []).length, 'item')),
        el('div', { class: 'grid2 ckl-row-acts' },
          btn('Edit', () => tplForm(form, t, reload), 'btn-ghost ckl-edit', { 'data-tpl': t.template_id, 'aria-label': 'Edit ' + t.name }),
          // the seeded templates arrive switched off: one tap switches a checklist on (or off) without opening it
          btn(t.active === false ? 'Switch on' : 'Switch off', async e => {
            const b = e.currentTarget; b.disabled = true;
            const r = await A.call('saveChecklistTemplate', { template_id: t.template_id, name: t.name, applies_item_ids: listOf(t.applies_item_ids), applies_kind: listOf(t.applies_kind),
              applies_crew: listOf(t.applies_crew), items: t.items || [], active: t.active === false });
            b.disabled = false;
            if (!r.ok) return toast(errMsg(r.error));
            toast(r.data.template.name + (r.data.template.active ? ' is on: the crew sees it on matching visits' : ' is off')); reload();
          }, t.active === false ? 'btn-sage ckl-toggle' : 'btn-ghost ckl-toggle', { 'data-tpl': t.template_id, 'aria-label': (t.active === false ? 'Switch on ' : 'Switch off ') + t.name })))))
        : el('p', { class: 'muted' }, 'No checklists yet.'),
      btn('New checklist', () => tplForm(form, null, reload), 'btn-sage', { id: 'ckl-new' }), form);
  }

  async function tplForm(host, t, done) {
    fill(host, el('p', { class: 'muted small' }, 'Loading the catalog…'));
    const q = await A.fetchFor('quoteOptions', {});
    const cat = q.ok ? q.data.catalog || [] : [];
    const msg = el('div', { 'aria-live': 'polite', id: 'ct-msg' });
    const name = el('input', { id: 'ct-name', type: 'text', maxlength: '120', value: t ? t.name : '', placeholder: 'e.g. Cleanup' });
    const kind = checks('ct-kind', 'Visit kinds', KINDS, t ? listOf(t.applies_kind) : []);
    const crew = checks('ct-crew', 'Crews', CREWS.map(c => [c, c]), t ? listOf(t.applies_crew) : []);
    const svc = checks('ct-svc', 'Services', cat.map(c => [c.item_id, c.name]), t ? listOf(t.applies_item_ids) : []);
    let on = !t || t.active !== false;
    const active = btn('', () => { on = !on; drawOn(); }, 'btn-toggle ct-active', { id: 'ct-active' });
    const drawOn = () => { active.setAttribute('aria-pressed', String(on)); active.textContent = on ? 'On: the crew sees it on matching visits' : 'Off: not used yet (tap to switch on)'; };
    drawOn();
    let rows = (t ? t.items || [] : [{ id: newId(), label: '', type: 'check', required: true }]).map(i => Object.assign({}, i));
    const itemsBox = el('ol', { class: 'plain ct-items', id: 'ct-items' });
    const drawItems = () => fill(itemsBox, rows.map((it, k) => {
      const lab = el('input', { type: 'text', class: 'ct-label', maxlength: '200', value: it.label, placeholder: 'What to check', 'aria-label': 'Item ' + (k + 1) });
      lab.addEventListener('input', () => { it.label = lab.value; });
      const ty = el('select', { class: 'ct-type', 'aria-label': 'Type of item ' + (k + 1) }, TYPES.map(([v, l]) => el('option', { value: v, selected: it.type === v }, l)));
      ty.addEventListener('change', () => { it.type = ty.value; });
      const rq = el('input', { type: 'checkbox', class: 'ct-req', checked: !!it.required });
      rq.addEventListener('change', () => { it.required = rq.checked; });
      const mv = d => { const j = k + d; if (j < 0 || j >= rows.length) return; const x = rows[k]; rows[k] = rows[j]; rows[j] = x; drawItems(); };
      return el('li', { class: 'ct-row', 'data-item': it.id }, lab,
        el('div', { class: 'row ct-row-b' }, ty, el('label', { class: 'check ct-req-l' }, rq, ' Required'),
          btn('↑', () => mv(-1), 'btn-ghost ct-mv', { 'aria-label': 'Move item ' + (k + 1) + ' up', disabled: k === 0 }),
          btn('↓', () => mv(1), 'btn-ghost ct-mv', { 'aria-label': 'Move item ' + (k + 1) + ' down', disabled: k === rows.length - 1 }),
          btn('✕', () => { rows.splice(k, 1); drawItems(); }, 'btn-ghost ct-mv ct-del', { 'aria-label': 'Remove item ' + (k + 1) })));
    }));
    drawItems();
    const save = btn('Save checklist', async () => {
      const bad = (m, f) => { if (f) f.focus(); fill(msg, el('p', { class: 'error', role: 'alert' }, m)); };
      if (!name.value.trim()) return bad('Give the checklist a name.', name);
      const items = rows.map(x => ({ id: x.id, label: String(x.label || '').trim(), type: x.type, required: !!x.required })).filter(x => x.label);
      if (!items.length) return bad('Add at least one item.');
      const args = { name: name.value.trim(), applies_item_ids: picked(svc), applies_kind: picked(kind), applies_crew: picked(crew), items, active: on };
      if (t) args.template_id = t.template_id;
      save.disabled = true;
      const r = await A.call('saveChecklistTemplate', args);
      save.disabled = false;
      if (!r.ok) return fill(msg, errBox(r.error));
      toast('Checklist saved: ' + r.data.template.name); fill(host); done();
    }, 'btn-primary', { id: 'ct-save' });
    fill(host, el('div', { class: 'panel', id: 'ct-panel' }, el('h2', {}, t ? 'Edit checklist' : 'New checklist'),
      el('div', { class: 'fld' }, el('label', { for: 'ct-name' }, 'Name'), name),
      t && isDraft(t) ? el('p', { class: 'muted small' }, 'Take DRAFT out of the name and switch it on once the items are right.') : null,
      el('p', { class: 'small ct-sub' }, 'Used on visits with this service'),
      cat.length ? svc : el('p', { class: 'muted small' }, q.ok ? 'No services in the catalog.' : 'Catalog not loaded (' + errMsg(q.error) + ').'),
      el('p', { class: 'small ct-sub' }, 'or of this kind'), kind, el('p', { class: 'small ct-sub' }, 'or for this crew'), crew,
      el('p', { class: 'small ct-sub' }, 'Items'), itemsBox,
      btn('Add item', () => { rows.push({ id: newId(), label: '', type: 'check', required: false }); drawItems(); const l = itemsBox.querySelectorAll('.ct-label'); if (l.length) l[l.length - 1].focus(); }, 'btn-ghost', { id: 'ct-add-item' }),
      el('p', { class: 'small ct-sub' }, 'Switched on?'), active,
      msg, el('div', { class: 'grid2' }, save, btn('Cancel', () => fill(host), 'btn-ghost', { id: 'ct-cancel' }))));
    name.focus();
  }

  /** Settings card (Owner): loads when opened, so Settings stays at its own calls. */
  function checklistSettingsBlock() {
    const box = el('div', { id: 'ckl-box' });
    const wrap = el('details', { id: 'ckl-details', class: 'lazy', ontoggle: () => { if (wrap.open && !box.dataset.loaded) { box.dataset.loaded = '1'; editor(box); } } },
      el('summary', { id: 'ckl-summary' }, 'Visit checklists'), box);
    return [el('h2', {}, 'Checklists'), el('div', { class: 'card', id: 'ckl-settings' }, wrap)];
  }
  async function checklistsScreen() {
    if (U.isCrew() || U.crewUi()) return screen('Checklists', el('p', { class: 'muted' }, 'Checklists are set up by the office.'));
    const host = el('div', { id: 'ckl-screen' });
    screen('Checklists', host, link('‹ Back', U.me().role === 'Owner' ? '#/settings' : '#/dashboard', 'btn btn-ghost'));
    editor(host);
  }

  Object.assign(U, { checklistCard, checklistGate, checklistMissing, checklistSettingsBlock });
  Object.assign(U.officeScreens, { checklists: checklistsScreen });
})();

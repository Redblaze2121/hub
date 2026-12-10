/* fieldops.js — pass 29 (BUILD_BRIEF_PASS29 §3, §4, §7, §8, Builder A).
 *   §3 U.crewDayButton(snap, refresh)   crew Route: "Push / rain day…" when the Owner turned push_day or rain_day on for this person (preset off).
 *        Today or tomorrow, the person's OWN crew only: a dry run first (pushDay / rainDay {date, crew, dry: true}), then one confirm in plain
 *        words with how many stops move and to which day, then the same call without dry. The server tells Owner + Office (a Do-next task
 *        naming who did it). No client message. Needs a connection.
 *   §4 U.slowGrowthButton(stop, panel, again, closeBtn)   crew Job: "Lawn is slowing down" (optional note, optional photo). The visit is NOT
 *        skipped or changed: it is done and billed as normal. The tap goes through the event queue like Done (type slow_growth, payload {direction:
 *        'slowing' | 'picking_up', note}), so it works offline. A Hybrid rule that is every other week now shows "Lawn is picking up" instead.
 *      U.isSlowGrowthTask(t) / U.slowGrowthActs(t, reload)   the office item ("Schedule check: <client> — lawn slowing down (Nth visit in a row)",
 *        one per client) in Tasks: Draft message (the message sheet with template slow_growth_offer, a DRAFT a person sends), Skip next visit
 *        (skipVisit reason NoGrowth), Switch to every other week / Switch back to weekly (changeRuleFrequency), Keep as is (closes the item).
 *      U.rulePlanCtl(rule, o)   the rule's plan (Weekly | Hybrid | Biweekly | Other) on the client page rules list; setRulePlan {rule_id, plan}.
 *      Dashboard flag flags.hybrid_weekly (after HYBRID_REVIEW_DATE) -> the Clients list filtered "Hybrid, still weekly".
 *      U.slowGrowthMonths(rows)   Analysis → Visits: slow-growth flags by month (getAnalysis visits.slow_growth_by_month [{month, count}]).
 *   §7 U.planSettingsBlock()   Settings → Plans and prepay (loads when opened): HYBRID_REVIEW_DATE, PREPAY_DISCOUNT_BP, PREPAY_DISCOUNT_METHODS,
 *        PLAN_COUNT_WEEKLY / HYBRID / BIWEEKLY: getPlanSettings {} / setPlanSettings {...changed} (Owner).
 *      U.prepayHelper(o, lines, totalOf)   estimate editor (billing Prepay): plan -> visits (default from the plan counts, editable per quote) x the
 *        price per visit = season value; the bank / cash price with the discount, the card price at full. Save sends est_annual_cents.
 *      U.prepayPayNote(d, methodSel)   record a payment on a Prepay invoice: which methods get the discount, said before Record.
 *   §8 U.inClientWindows / U.windowsText / U.availabilityLine(it)   the client's own windows from the web form (availability {days: [{date, parts}],
 *        note}); U.recommendButton(it, reload) "Recommend a time" on a lead card -> recommendSiteVisit {client_id, inbox_id?} -> the same "Site visit
 *        to approve" item (Suggestions kind BookVisit); U.bookVisitSug(s, reload) draws that item with the client's windows, the pick (or "nothing
 *        fits" + the nearest openings), Approve (acceptSuggestion) / Pick another (the open-times sheet filtered to their windows) / Decline
 *        (dismissSuggestion), then the confirmation DRAFT in the message sheet.
 * textContent only, never innerHTML with data. */
(function () {
  'use strict';
  const U = window.WWHApp, { A, el, btn, toast, errMsg, money, ymdAdd, dow, openSheet, closeSheet } = U;
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  const errBox = e => el('p', { class: 'error', role: 'alert' }, errMsg(e));
  const field = (label, input) => el('div', { class: 'fld' }, el('label', { for: input.id }, label), input);
  const sel = (id, opts, value, extra) => el('select', Object.assign({ id }, extra || {}), opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === String(value) || false }, t); }));
  const me = () => U.me() || {};
  const office = () => me().role === 'Owner' || me().role === 'Office';
  const isNet = e => !!e && (e.code === 'network' || /^network/.test(A.errText(e)));
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const nice = d => (isYmd(d) ? dow(d) + ' ' + new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }) : String(d || ''));
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  /* ======================= §3 crew Push day / Rain day ======================= */
  function crewDayButton(snap, refresh) {
    if (!U.isCrew() || !(U.can('push_day') || U.can('rain_day'))) return null;
    const words = [U.can('push_day') ? 'Push' : '', U.can('rain_day') ? 'rain' : ''].filter(Boolean).join(' / ');
    return U.tip(btn((words.charAt(0).toUpperCase() + words.slice(1)) + ' day…', e => { e.stopPropagation(); daySheet(snap, refresh); }, 'btn-ghost', { id: 'crew-day' }),
      'Move your crew\'s open stops to the next work day, or mark them rained out (today or tomorrow). The office is told.');
  }
  async function daySheet(snap, refresh) {
    const t = me().today, days = [[t, 'Today · ' + nice(t)], [ymdAdd(t, 1), 'Tomorrow · ' + nice(ymdAdd(t, 1))]];
    let date = t;
    const out = el('div', { id: 'cd-out', 'aria-live': 'polite' });
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Which day' }, days.map(([d, label]) => btn(label, () => { date = d; seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.day === d))); fill(out); },
      'btn-toggle btn-sm', { 'data-day': d, 'aria-pressed': String(d === date), id: 'cd-day-' + (d === t ? 'today' : 'tomorrow') })));
    const lock = on => document.querySelectorAll('#cd-acts button').forEach(b => { b.disabled = on; });
    const run = async kind => {
      const fn = kind === 'push' ? 'crewPushDay' : 'crewRainDay', to = U.nextWorkDay(date);
      lock(true); fill(out, el('p', { class: 'muted small' }, 'Checking…'));
      // Builder S: crewPushDay {date, to_date?, dry?} -> {moved, to_date, …}; crewRainDay {date, dry?} -> dry {stops, makeup_dates, held} / real {skipped, makeups, …}
      const dryArgs = { date, dry: true };   // pass 29b: the crew's push always goes to the next work day (the dry reply's to_date is shown)
      const d0 = await A.call(fn, dryArgs);
      lock(false);
      if (!d0.ok) return fill(out, el('p', { class: 'error', role: 'alert' }, isNet(d0.error) ? 'This needs a connection. Try again when you have signal.' : errMsg(d0.error)));
      const d = d0.data || {}, n = kind === 'push' ? Number(d.moved) || 0 : Number(d.stops) || 0;
      const md = (d.makeup_dates || []).filter(isYmd), target = kind === 'push' ? d.to_date || to : md.length ? md.map(nice).join(', ') : nice(to);
      if (!n) return fill(out, el('p', { class: 'muted', id: 'cd-none' }, 'Nothing to move: every stop of your crew on ' + nice(date) + ' is done, skipped or started.'));
      const ask = kind === 'push'
        ? 'Push ' + plural(n, 'stop') + ' of your crew from ' + nice(date) + ' to ' + nice(target) + '?\n\nThe office is told. Nothing is sent to clients.'
        : 'Rain day for your crew on ' + nice(date) + '?\n\n' + plural(n, 'stop') + ' will be marked Skipped (rain) and each gets a makeup visit on ' + target + '. The office is told. Nothing is sent to clients.';
      if (!confirm(ask)) return fill(out);
      lock(true); fill(out, el('p', { class: 'muted small' }, 'Saving…'));
      const args = { date };
      const r = await A.call(fn, args);
      lock(false);
      if (!r.ok) return fill(out, el('p', { class: 'error', role: 'alert' }, isNet(r.error) ? 'This needs a connection. Try again when you have signal.' : errMsg(r.error)));
      const x = r.data || {}, m = kind === 'push' ? Number(x.moved) || 0 : Number(x.skipped) || 0;
      closeSheet();
      const left = kind === 'push' ? (x.refused_list || []).length : (x.moved_away || []).length;   // pass 29b: stops that changed meanwhile were left alone
      toast((kind === 'push' ? plural(m, 'stop') + ' moved to ' + nice(x.to_date || target) + '.' : 'Rain day: ' + plural(m, 'stop') + ' skipped, makeups on ' + target + '.') +
        (left ? ' ' + plural(left, 'stop') + ' changed meanwhile and ' + (left === 1 ? 'was' : 'were') + ' left alone.' : '') + ' The office was told.');
      A.forceFresh(); refresh();
    };
    openSheet('crewday', 'form-sheet crewday-sheet', el('h2', {}, 'Push or rain day'), el('p', { class: 'muted small' }, 'Your crew only (' + (me().crew || 'your crew') + '). You see what moves before anything changes.'), seg,
      el('div', { class: 'grid2', id: 'cd-acts' },
        U.can('push_day') ? U.tip(btn('Push day →', () => run('push'), 'btn-primary', { id: 'cd-push' }), 'Move every open stop of your crew to the next work day') : null,
        U.can('rain_day') ? U.tip(btn('Rain day', () => run('rain'), 'btn-amber', { id: 'cd-rain' }), 'Mark every open stop of your crew Skipped (rain); each gets a makeup visit on the next work day') : null),
      out, btn('Cancel', closeSheet, 'btn-ghost', { id: 'cd-cancel' }));
  }

  /* ======================= §4 Lawn is slowing down ======================= */
  // Builder S: getToday stops carry growth_button 'slowing' | 'picking_up' | null; reportLawnGrowth {visit_id, signal, note?, media_id?} ->
  // {visit_id, signal, streak, task_id, created}; the visit keeps its status, date, price and invoice (slow_growth / lawn_picking_up set on it)
  function slowGrowthButton(s, panel, again, closeBtn) {
    const v = s.visit || {}, sig = s.growth_button;
    if (sig !== 'slowing' && sig !== 'picking_up') return null;   // null = not a recurring mow stop
    const up = sig === 'picking_up', label = up ? 'Lawn is picking up' : 'Lawn is slowing down';
    const done = up ? v.lawn_picking_up === true : v.slow_growth === true;
    if (done) return el('p', { class: 'small pos-ok sg-done', id: 'job-sg-done' }, (up ? 'Marked: lawn picking up ✓' : 'Marked: lawn slowing down ✓') + ' The office will ask the client.');
    return U.tip(btn(label, () => sgPanel(s, panel, again, closeBtn, label, sig), 'btn-ghost', { id: 'job-slow', 'data-signal': sig }),
      up ? 'Tell the office the lawn is growing faster again, so they can offer weekly mowing. This visit is still done as normal.'
        : 'Tell the office the lawn is slowing down. This visit is still mowed and billed; the office asks the client about skipping or every other week.');
  }
  function sgPanel(s, panel, again, closeBtn, label, sig) {
    const v = s.visit, pid = v.property_id || (s.property && s.property.property_id) || '';
    const note = el('input', { id: 'sg-note', type: 'text', maxlength: '300', placeholder: 'Optional, e.g. front yard brown, back still growing' });
    const msg = el('p', { class: 'small', id: 'sg-msg', role: 'status', 'aria-live': 'polite' });
    let blob = null;
    const prev = el('div', { class: 'preview', id: 'sg-prev' });
    const cam = el('input', { id: 'sg-cam', type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden', onchange: async e => {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      fill(prev, el('p', { class: 'muted' }, 'Preparing…'));
      try { blob = U.downscale ? await U.downscale(f) : f; fill(prev, el('img', { src: URL.createObjectURL(blob), alt: 'Photo of the lawn' })); } catch (err) { blob = null; fill(prev, el('p', { class: 'error' }, err.message)); }
    } });
    const send = btn('Send to the office', async () => {
      send.disabled = true; msg.className = 'small muted'; msg.textContent = 'Sending…';
      const n = note.value.trim();
      const r = await A.call('reportLawnGrowth', Object.assign({ visit_id: v.visit_id, signal: sig }, n ? { note: n } : {}));
      send.disabled = false;
      if (!r.ok) { msg.className = 'small error'; msg.textContent = isNet(r.error) ? 'This needs a connection. Try again when you have signal; your visit is not affected.' : errMsg(r.error); return; }
      // the photo goes like any job photo (the queue uploads it when there is signal), captioned so the office sees why
      if (blob) await U.tap('photo', { visit_id: v.visit_id, property_id: pid, payload: { caption: label + (n ? ': ' + n : '') } }, { blob });
      if (sig === 'picking_up') v.lawn_picking_up = true; else v.slow_growth = true;
      panel.hidden = true;
      toast('Sent to the office. Finish this visit as normal.');
      again();
    }, 'btn-primary', { id: 'sg-send' });
    panel.hidden = false;
    fill(panel, el('h2', {}, label), el('p', { class: 'muted small' }, 'This visit is not skipped: mow and finish it as normal. The office gets a note to ask the client.'),
      el('label', { for: 'sg-note' }, 'Note (optional)'), note, cam,
      el('label', { for: 'sg-cam', class: 'btn btn-ghost', tabindex: '0', id: 'sg-photo', onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cam.click(); } } }, 'Add a photo (optional)'),
      prev, msg, el('div', { class: 'grid2' }, send, closeBtn()));
    note.focus();
  }

  // the office item (Builder S: a Tasks row, source 'growth:<client_id>', listTasks rows carry growth {client_id, rule_id, signal, streak, plan,
  // frequency, outcomes, draft_template}); getGrowthDraft {task_id} -> the DRAFT; resolveGrowthCheck {task_id, outcome} does the rule change
  const isSlowGrowthTask = t => !!t && (!!t.growth || /^growth:/.test(String(t.source || '')));
  const OUTCOME = { skip_next: ['Skip next visit', 'btn-primary', 'Skip the client\'s next mowing (reason: no growth). No message goes to the client.'],
    biweekly: ['Switch to every other week', 'btn-sage', 'Change the mowing to every other week from the next planned visit. The price per visit does not change.'],
    weekly: ['Switch back to weekly', 'btn-primary', 'Change the mowing back to every week from the next planned visit. The price per visit does not change.'],
    keep: ['Keep as is', 'btn-ghost', 'Close this item; the schedule stays the same.'] };
  async function sgDraft(t, out) {
    const r = await A.call('getGrowthDraft', { task_id: t.task_id });
    if (!r.ok) return fill(out, errBox(r.error));
    const d = r.data || {}, g = t.growth || {}, email = d.email || {};
    const useText = d.has_phone !== false;
    U.messageSheet({ client_id: d.client_id || g.client_id || t.client_id, client_name: t.client_name, title: 'Message: ' + (t.client_name || 'client'), channel: useText ? 'text' : 'email',
      email_only: d.has_phone === false, body: useText ? d.text || '' : email.body || d.text || '', subject: email.subject || '', context: 'growth:' + t.task_id,
      bodies: { text: d.text || '', email: email.body || d.text || '' },
      note: 'A draft: change it as you like. If you offer a property check, say the fee here; it is never added by itself. Nothing is sent until you tap Send.' });
  }
  function slowGrowthActs(t, reload) {
    const g = t.growth || {}, out = el('div', { 'aria-live': 'polite' }), who = t.client_name || 'the client';
    const outs = (Array.isArray(g.outcomes) && g.outcomes.length ? g.outcomes : g.signal === 'picking_up' ? ['weekly', 'keep'] : ['skip_next', 'biweekly', 'keep']).filter(k => OUTCOME[k]);
    const ASK = { skip_next: 'Skip ' + who + '\'s next mowing?\n\nIt is marked Skipped (no growth). No message goes to the client.',
      biweekly: 'Change ' + who + '\'s mowing to every other week, from the next planned visit?\n\nLater visits are re-planned. The price per visit does not change. No message goes to the client.',
      weekly: 'Change ' + who + '\'s mowing back to every week, from the next planned visit?\n\nLater visits are re-planned. The price per visit does not change. No message goes to the client.',
      keep: '' };
    const DONE = { skip_next: 'Next visit skipped', biweekly: 'Now every other week', weekly: 'Back to weekly', keep: 'Kept as is' };
    const lockAll = on => box.querySelectorAll('button').forEach(b => { b.disabled = on; });
    const go = async k => {
      if (ASK[k] && !confirm(ASK[k])) return;
      lockAll(true);
      const r = await A.call('resolveGrowthCheck', { task_id: t.task_id, outcome: k });
      lockAll(false);
      if (!r.ok) return fill(out, errBox(r.error));
      toast(DONE[k] + ' · item closed'); reload();
    };
    const draft = U.tip(btn('Draft message', () => sgDraft(t, out), 'btn-ghost btn-sm', { 'data-sg': 'draft', id: 'sg-draft-' + t.task_id }), 'Opens a message to the client you can change, then send. Nothing goes out by itself.');
    const box = el('div', { class: 'sg-acts', 'data-task': t.task_id },
      el('p', { class: 'small sg-count' }, [g.signal === 'picking_up' ? 'Crew: lawn picking up' : 'Crew: lawn slowing down' + (g.streak ? ', ' + plural(Number(g.streak), 'visit') + ' in a row' : ''),
        g.plan ? 'plan ' + g.plan + (g.frequency ? ' (now ' + String(g.frequency).toLowerCase() + ')' : '') : ''].filter(Boolean).join(' · ')),
      el('div', { class: 'grid2' }, draft, outs.map(k => U.tip(btn(OUTCOME[k][0], () => go(k), OUTCOME[k][1] + ' btn-sm', { 'data-sg': k, id: 'sg-' + k + '-' + t.task_id }), OUTCOME[k][2]))), out);
    return box;
  }

  // the rule's plan
  const PLANS = [['Weekly', 'Weekly'], ['Hybrid', 'Hybrid'], ['Biweekly', 'Every other week'], ['Other', 'Other']];
  const PLAN_TIP = 'Hybrid: weekly while the lawn grows fast, every other week when it slows (switched by judgment, any time). Priced per visit like every other week.';
  function rulePlanCtl(x, o) {
    if (!office() || !x || !x.rule_id) return null;
    const live = x.status === 'Active' && !x.superseded_by, cur = x.plan || '';
    const show = el('span', { class: 'small rule-plan', id: 'plan-' + x.rule_id }, 'Plan: ' + ((PLANS.find(p => p[0] === cur) || [0, cur || 'not set'])[1]));
    if (!live) return el('div', { class: 'row' }, U.tip(show, PLAN_TIP));
    const s = sel('plan-sel-' + x.rule_id, [['', 'Not set']].concat(PLANS), cur, { 'aria-label': 'Plan for ' + (x.title || 'this rule'), class: 'plan-sel' });
    s.addEventListener('change', async () => {
      if (!s.value) { s.value = cur; return; }
      s.disabled = true;
      const r = await A.call('setRulePlan', { rule_id: x.rule_id, plan: s.value });
      s.disabled = false;
      if (!r.ok) { s.value = cur; return toast(errMsg(r.error)); }
      x.plan = s.value; show.textContent = 'Plan: ' + PLANS.find(p => p[0] === s.value)[1];
      toast('Plan saved: ' + PLANS.find(p => p[0] === s.value)[1]);
      A.forceFresh();
    });
    return el('div', { class: 'row rule-plan-row' }, U.tip(el('label', { for: s.id, class: 'small rule-plan-l' }, 'Plan'), PLAN_TIP), s);
  }

  // Dashboard: hybrid clients still weekly after HYBRID_REVIEW_DATE (flags.hybrid_still_weekly; 0 before the date) -> #/hybrid (listHybridWeekly)
  const baseFlags = U.extraFlags;
  U.extraFlags = (d, fcard, owner) => {
    const out = baseFlags ? baseFlags(d, fcard, owner) : [], f = (d && d.flags) || {}, n = Number(f.hybrid_still_weekly) || 0;
    if (n > 0) out.push(fcard(n, 'Hybrid clients still on weekly (' + n + ')', 'past ' + (f.hybrid_review_date || 'the review date') + ' · switch to every other week?', '#/hybrid', 'warn', 'flag-hybrid'));
    return out;
  };
  async function hybridScreen() {
    if (!office()) return U.screen('Hybrid clients', el('p', { class: 'muted' }, 'Owner and office only.'));
    U.screen('Hybrid clients still on weekly', el('p', { class: 'muted' }, 'Loading…'));
    return U.swr([['listHybridWeekly', {}]], ([r]) => {
      if (!r.ok) return U.screen('Hybrid clients still on weekly', errBox(r.error));
      const d = r.data || {}, list = d.clients || [];
      U.screen('Hybrid clients still on weekly', el('p', { class: 'muted small' }, (d.after_review ? 'Past the review date (' + nice(d.review_date) + '). ' : 'The review date is ' + nice(d.review_date) + '. ') +
        'Hybrid clients whose mowing is still every week. Open a client to change the rule, or wait for the crew\'s "lawn slowing down".'),
        list.length ? el('ul', { class: 'stops', id: 'hy-list' }, list.map(c => el('li', { 'data-client': c.client_id }, el('a', { class: 'stop', href: '#/client/' + encodeURIComponent(c.client_id) },
          el('span', { class: 'stop-main' }, el('strong', {}, c.display_name), el('span', { class: 'muted small' }, [c.title, c.weekday, c.since ? 'weekly since ' + nice(c.since) : ''].filter(Boolean).join(' · ')))))))
          : el('p', { class: 'muted', id: 'hy-none' }, 'None. Every hybrid client is on every other week.'));
    }, { revalidate: true });
  }
  // Analysis → Visits (getAnalysis visits.slow_growth {months: [{month, flags, clients}], total})
  function slowGrowthMonths(sg) {
    const rows = sg && Array.isArray(sg.months) ? sg.months : [], total = sg && sg.total !== undefined ? Number(sg.total) || 0 : rows.reduce((t, r) => t + (Number(r.flags) || 0), 0);
    const max = Math.max(1, ...rows.map(r => Number(r.flags) || 0));
    return [el('h2', { id: 'an-sg-h' }, 'Lawn slowing down (crew flags)'),
      rows.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'tbl', id: 'an-sg' }, el('caption', { class: 'visually-hidden' }, 'Slow-growth flags by month'),
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Month'), el('th', { class: 'num', scope: 'col' }, 'Flags'), el('th', { class: 'num', scope: 'col' }, 'Clients'), el('th', { scope: 'col' }, el('span', { class: 'visually-hidden' }, 'Bar')))),
        el('tbody', {}, rows.map(r => el('tr', { 'data-month': r.month }, el('td', {}, monthName(r.month)), el('td', { class: 'num' }, String(Number(r.flags) || 0)), el('td', { class: 'num' }, String(Number(r.clients) || 0)),
          el('td', { class: 'an-bar-cell' }, el('span', { class: 'an-sgbar', style: 'width:' + Math.round((Number(r.flags) || 0) / max * 100) + '%' }))))),
        el('tfoot', {}, el('tr', {}, el('td', {}, 'Total'), el('td', { class: 'num' }, String(total)), el('td', {}), el('td', {})))))
        : el('p', { class: 'muted', id: 'an-sg-none' }, 'No slow-growth flags in this period.')];
  }
  const monthName = m => (/^\d{4}-\d{2}$/.test(String(m)) ? new Date(m + '-15T12:00:00Z').toLocaleDateString([], { month: 'long', year: 'numeric', timeZone: 'UTC' }) : String(m || ''));

  /* ======================= §7 Prepay ======================= */
  // Builder S: getPrepaySettings {} -> {discount_bp, discount_methods, plan_counts {Weekly, Hybrid, Biweekly}, season}; setPrepaySettings (Owner)
  // {discount_bp?, discount_methods?, plan_counts?} -> the same. HYBRID_REVIEW_DATE has no call: it is a Settings-tab row (shown, not edited here).
  const PS_TIPS = { Weekly: 'Default number of visits on a prepaid weekly season (mid-March to mid-November)', Hybrid: 'Default visits for a prepaid hybrid season',
    Biweekly: 'Default visits for a prepaid every-other-week season', bp: 'Discount for paying the season ahead, only with the methods ticked below (300 = 3%)',
    methods: 'Only these payment methods get the prepay discount. A card payment never does: a card prepayment is at full price.' };
  const ALL_METHODS = ['Cash', 'Check', 'ACH', 'Zelle'];   // pass 28c: the discount is never for Card or Other (the server refuses them)
  let ppCache = null;
  async function prepaySettings() {
    if (ppCache) return ppCache;
    const r = await A.call('getPrepaySettings', {});
    if (r.ok) ppCache = r.data;
    return r.ok ? r.data : null;
  }
  window.addEventListener('wwh:principal', () => { ppCache = null; });
  function planSettingsBlock() {
    const box = el('div', { id: 'ps-box' }, el('p', { class: 'muted small' }, 'Loading…'));
    const draw = d => {
      ppCache = d;
      const owner = me().role === 'Owner', pc = d.plan_counts || {};
      const num = (id, v, lo, hi) => el('input', { id, type: 'number', inputmode: 'numeric', min: String(lo), max: String(hi), step: '1', value: v === undefined || v === null ? '' : String(v), disabled: !owner || undefined });
      const counts = [['Weekly', 'Weekly: visits a season'], ['Hybrid', 'Hybrid: visits a season'], ['Biweekly', 'Every other week: visits a season']].map(([k, label]) => [k, label, num('ps-count-' + k.toLowerCase(), pc[k], 1, 60)]);
      const bp = num('ps-bp', d.discount_bp, 0, 1000);
      const have = (Array.isArray(d.discount_methods) ? d.discount_methods : String(d.discount_methods || '').split(',')).map(x => String(x).trim()).filter(Boolean);
      const meth = ALL_METHODS.map(m => { const c = el('input', { type: 'checkbox', id: 'ps-m-' + m.toLowerCase(), value: m, checked: have.indexOf(m) >= 0 || false, disabled: !owner || undefined });
        return el('label', { class: 'check', for: c.id }, c, el('span', {}, m)); });
      const msg = el('div', { id: 'ps-msg', 'aria-live': 'polite' });
      const save = btn('Save', async () => {
        const bad = (t, f) => { fill(msg, el('p', { class: 'error', role: 'alert' }, t)); if (f) f.focus(); };
        const args = {}, nc = {};
        for (const [k, label, i] of counts) { const n = Number(i.value); if (!Number.isInteger(n) || n < 1 || n > 60) return bad(label + ': a whole number from 1 to 60.', i); if (n !== Number(pc[k])) nc[k] = n; }
        if (Object.keys(nc).length) args.plan_counts = nc;
        const b = Number(bp.value);
        if (!Number.isInteger(b) || b < 0 || b > 1000) return bad('Prepay discount: a whole number from 0 to 1000 (300 = 3%).', bp);
        if (b !== Number(d.discount_bp)) args.discount_bp = b;
        const ms = meth.map(l => l.querySelector('input')).filter(c => c.checked).map(c => c.value);
        if (ms.join(',') !== have.join(',')) {
          args.discount_methods = ms;
        }
        if (!Object.keys(args).length) return fill(msg, el('p', { class: 'muted small', id: 'ps-same' }, 'Nothing changed.'));
        save.disabled = true;
        const r = await A.call('setPrepaySettings', args);
        save.disabled = false;
        if (!r.ok) return fill(msg, errBox(r.error));
        draw(r.data); toast('Prepay settings saved');
      }, 'btn-primary', { id: 'ps-save', hidden: !owner || undefined });
      const f = (label, input, tip) => { const x = field(label, input); U.tip(x.querySelector('label'), tip); return x; };
      fill(box, el('div', { class: 'grid2 eb-nums' }, counts.map(([k, label, i]) => f(label, i, PS_TIPS[k]))),
        el('p', { class: 'muted small' }, 'Season: ' + (d.season || 'mid-March to mid-November') + '. These are the defaults on a prepay quote; each quote can change them.'),
        f('Prepay discount (300 = 3%)', bp, PS_TIPS.bp),
        U.tip(el('p', { class: 'small ps-ml', id: 'ps-ml' }, 'Methods that get the prepay discount'), PS_TIPS.methods), el('div', { class: 'row ps-methods', id: 'ps-methods', role: 'group', 'aria-labelledby': 'ps-ml' }, meth),
        el('p', { class: 'muted small', id: 'ps-hybrid' }, 'Hybrid review date: the HYBRID_REVIEW_DATE row in the Settings tab (default 07-01). After it, the Dashboard lists hybrid clients still on weekly.'),
        msg, save);
    };
    const wrap = el('details', { id: 'ps-details', class: 'lazy', ontoggle: async () => {
      if (!wrap.open || box.dataset.loaded) return;
      box.dataset.loaded = '1';
      const r = await A.call('getPrepaySettings', {});
      if (!r.ok) { delete box.dataset.loaded; return fill(box, errBox(r.error)); }
      draw(r.data);
    } }, el('summary', { id: 'ps-summary' }, 'Visits a season per plan, prepay discount and its methods'), box);
    return [el('h2', {}, 'Prepay'), el('div', { class: 'card', id: 'ps-card' }, wrap)];
  }
  const methodWords = ms => (ms.length > 1 ? ms.slice(0, -1).join(', ') + ' or ' + ms[ms.length - 1] : ms[0] || 'none');
  /** Estimate editor, billing Prepay: plan -> visits (the plan count, editable per quote) x the price per visit = the season value; the bank /
   * cash price with the discount, the card price at full. The settings load on the first draw of the card (a tap: billing switched to Prepay,
   * or "Work out the season price" on a quote opened as Prepay), never on the screen open. -> {node, redraw, value(), plan(), visits()} */
  function prepayHelper(o, perVisit, g, onEdit) {
    let c = null, touched = !!g.prepay_visits;
    const plan0 = ['Weekly', 'Hybrid', 'Biweekly'].indexOf(g.prepay_plan) >= 0 ? g.prepay_plan : /bi/i.test(String(g.frequency || '')) ? 'Biweekly' : 'Weekly';
    const plan = sel('pp-plan', [['Weekly', 'Weekly'], ['Hybrid', 'Hybrid'], ['Biweekly', 'Every other week']], plan0);
    const visits = el('input', { id: 'pp-visits', type: 'number', inputmode: 'numeric', min: '1', max: '60', step: '1', value: g.prepay_visits ? String(g.prepay_visits) : '' });
    const out = el('div', { class: 'pp-out', id: 'pp-out', 'aria-live': 'polite' });
    const draw = () => {
      if (!c) return fill(out, btn('Work out the season price', load, 'btn-ghost btn-sm', { id: 'pp-load' }));
      if (!touched && !visits.value) visits.value = String((c.plan_counts || {})[plan.value] || '');
      const n = Number(visits.value), pv = Number(perVisit()) || 0, bp = Number(c.discount_bp) || 0, ms = c.discount_methods || [];
      if (!Number.isInteger(n) || n < 1) return fill(out, el('p', { class: 'error small' }, 'Visits: a whole number, 1 or more.'));
      const value = n * pv, bank = Math.round(value * (10000 - bp) / 10000);
      fill(out, U.kv('Season value (' + n + ' × ' + money(pv) + ')', el('strong', { id: 'pp-value' }, money(value))),
        U.kv('Paid by ' + methodWords(ms) + ' (' + (bp / 100) + '% off)', el('strong', { id: 'pp-bank' }, money(bank))),
        U.kv('Paid by card', el('span', { id: 'pp-card' }, money(value) + ' (full price)')),
        el('p', { class: 'muted small' }, 'Prepay is a credit balance: each visit draws from it; what is left rolls over.'));
    };
    async function load() { const d = await prepaySettings(); if (!d) return fill(out, el('p', { class: 'error small' }, 'Could not load the prepay settings. Try again.'), btn('Try again', load, 'btn-ghost btn-sm')); c = d; draw(); }
    plan.addEventListener('change', () => { if (!touched && c) visits.value = String((c.plan_counts || {})[plan.value] || ''); draw(); if (onEdit) onEdit(); });
    visits.addEventListener('input', () => { touched = true; draw(); if (onEdit) onEdit(); });
    draw();
    const node = el('div', { class: 'card pp-card', id: 'pp-card' }, el('h3', {}, 'Prepaid season'),
      el('div', { class: 'grid2 tight' }, U.tip(field('Plan', plan), 'Sets the usual number of visits; change the visits for this quote if needed'),
        U.tip(field('Visits this season', visits), 'Default from Settings → Prepay (visits a season per plan)')), out);
    return { node, redraw: () => { if (!c && ppCache) c = ppCache; draw(); }, load, value: () => { const n = Number(visits.value); return c && Number.isInteger(n) && n > 0 ? n * (Number(perVisit()) || 0) : undefined; },
      plan: () => plan.value, visits: () => Number(visits.value) };
  }
  /** Record a payment on a Prepay invoice: which methods get the discount (the server refuses a non-listed method on a discounted invoice). */
  function prepayPayNote(d, m) {
    const inv = (d && d.invoice) || {};
    if (inv.kind !== 'Prepay') return null;
    const box = el('p', { class: 'note small', id: 'pay-prepay-note', role: 'status' });
    const draw = c => {
      const ms = (c && c.discount_methods) || ['Cash', 'Check', 'ACH', 'Zelle'], bp = c && c.discount_bp !== undefined ? Number(c.discount_bp) : 300, ok = ms.indexOf(m.value) >= 0;
      box.textContent = inv.prepay_method && ms.indexOf(inv.prepay_method) < 0 ? 'This prepay invoice is at full price (' + inv.prepay_method + '): no discount.'
        : ok ? 'Prepay discount (' + (bp / 100) + '%) is for ' + methodWords(ms) + ': ' + m.value + ' is fine.'
          : 'No prepay discount for ' + m.value + ': the ' + (bp / 100) + '% is only for ' + methodWords(ms) + '. The client gets credit for what they paid, and the owner is told the discount was not earned.';
    };
    m.addEventListener('change', () => draw(ppCache));
    draw(ppCache);
    if (!ppCache) prepaySettings().then(c => { if (box.isConnected) draw(c); });
    return box;
  }

  /* ======================= §8 the client's own times (web form) ======================= */
  // Builder S: parts Morning 08:00-11:00, Midday 11:00-14:00, Afternoon 14:00-17:00, Evening 17:00-20:00
  const PARTS = { morning: ['Morning', '08:00', '11:00'], midday: ['Midday', '11:00', '14:00'], afternoon: ['Afternoon', '14:00', '17:00'], evening: ['Evening', '17:00', '20:00'] };
  const partOf = hhmm => Object.keys(PARTS).find(k => hhmm >= PARTS[k][1] && hhmm < PARTS[k][2]) || '';
  const winList = w => (Array.isArray(w) ? w : w && Array.isArray(w.days) ? w.days : []);
  function inClientWindows(w, ymd, hhmm) {
    const d = winList(w).find(x => x && x.date === ymd);
    if (!d) return false;
    const p = partOf(String(hhmm || '').padStart(5, '0'));
    return !!p && (d.parts || []).map(x => String(x).toLowerCase()).indexOf(p) >= 0;
  }
  function windowsText(w) {
    const list = winList(w).filter(x => x && (x.parts || []).length);
    return list.length ? list.map(x => x.label || nice(x.date) + ' ' + x.parts.map(p => (PARTS[String(p).toLowerCase()] || [p])[0].toLowerCase()).join(', ')).join(' · ') : 'any time';
  }
  const parseAv = it => { if (!it) return null; if (it.availability && typeof it.availability === 'object') return it.availability;
    if (typeof it.availability_json === 'string' && it.availability_json) { try { return JSON.parse(it.availability_json); } catch (e) { return null; } } return null; };
  function availabilityLine(it) {
    const a = parseAv(it);
    if (!a || (!winList(a).length && !a.note)) return null;
    return el('p', { class: 'small avail-line', 'data-avail': it.inbox_id || it.fu_id || '' }, el('strong', {}, 'Client is free: '), windowsText(a), a.note ? ' · "' + a.note + '"' : '');
  }
  function recommendButton(it, reload) {
    if (!office() || !it || !it.client_id) return null;
    const b = U.tip(btn('Recommend a time', async () => {
      b.disabled = true;
      const r = await A.call('recommendSiteVisit', it.inbox_id ? { inbox_id: it.inbox_id } : { client_id: it.client_id });
      b.disabled = false;
      if (!r.ok) return toast(errMsg(r.error));
      const d = r.data || {};
      toast(d.pick ? 'Suggested ' + slotWhen(d.pick) + '. Approve it under "Site visit to approve".' : 'Nothing open in the client\'s times. The item shows the nearest openings.');
      A.forceFresh(); if (reload) reload();
    }, 'btn-ghost btn-sm', { 'data-recommend': it.client_id }), 'Finds the best open time inside the times the client gave (never double-books). A person approves it.');
    return b;
  }
  const slotYmd = x => (x && (isYmd(x.date) ? x.date : String(x.start || '').slice(0, 10))) || '';
  const slotHm = x => { const t = (x && (x.time || (/T(\d{2}:\d{2})/.exec(String(x.start || '')) || [])[1])) || ''; const m = /^(\d{1,2}):(\d{2})/.exec(t); if (!m) return ''; const h = Number(m[1]); return (h % 12 || 12) + ':' + m[2] + ' ' + (h >= 12 ? 'PM' : 'AM'); };
  const slotWhen = x => (x ? (nice(slotYmd(x)) + ' ' + slotHm(x)).trim() : '');
  /** A "Site visit to approve" from the web form (payload {source: 'web_form', args, windows, windows_text, pick, nearest {before, after}, note}). */
  function bookVisitSug(s, reload) {
    const p = s.payload || {}, args = p.args || {}, out = el('div', { 'aria-live': 'polite' }), pick = p.pick || null, nb = p.nearest || {};
    const cid = args.client_id || s.client_id || p.client_id, cname = s.client_name || p.client_name || '';
    const calWhy = /^calendar_unavailable/.test(String(p.why || '')) || /^calendar_unavailable/.test(String(s.summary || '').replace(/^Site visit to approve: /, ''));
    const approveWith = async (start, label, anyway) => {
      const r = await A.call('acceptSuggestion', Object.assign({ sug_id: s.sug_id }, start ? { overrides: { start } } : {}, anyway ? { ignore_calendar: true } : {}));
      if (!r.ok) {
        // pass 29 (26d): the calendar could not be read: plain words, Retry, and (Owner / Office) Book anyway -> ignore_calendar: true
        if (U.isCalErr && U.isCalErr(r.error)) { closeSheet(); fill(out, U.calendarRefusal({ retry: () => approveWith(start, label), anyway: () => approveWith(start, label, true) })); return false; }
        fill(out, errBox(r.error)); return false;
      }
      toast('Site visit booked: ' + label);
      const cd = (r.data && r.data.result && r.data.result.confirmation_draft) || (r.data && r.data.confirmation_draft) || null;
      if (cd && U.messageSheet) U.messageSheet({ client_id: cid, client_name: cname, title: 'Confirm with ' + (cname || 'the client'), channel: 'text', body: cd.text || '',
        subject: cd.email && cd.email.subject, bodies: { text: cd.text || '', email: (cd.email && cd.email.body) || cd.text || '' }, context: 'site_visit_confirm',
        note: 'A draft confirmation for the client. Change it as you like; nothing is sent until you tap Send.' });
      A.forceFresh(); reload();
      return true;
    };
    const approve = pick ? btn('Approve', async () => {
      if (!confirm('Book the site visit with ' + (cname || 'the client') + ' on ' + slotWhen(pick) + '?\n\nNothing is sent to the client. You get a draft confirmation to send next.')) return;
      approve.disabled = true; await approveWith('', slotWhen(pick)); approve.disabled = false;
    }, 'btn-primary btn-sm', { 'data-sug-approve': s.sug_id }) : null;
    const other = U.tip(btn('Pick another', () => U.bookVisitSheet && U.bookVisitSheet({ client_id: cid, client_name: cname, property_id: args.property_id, windows: p.windows,
      onPick: async slot => { if (!confirm('Book the site visit with ' + (cname || 'the client') + ' on ' + slotWhen(slot) + '?\n\nNothing is sent to the client.')) return false; return approveWith(slot.start, slotWhen(slot)); } }),
      'btn-ghost btn-sm', { 'data-sug-other': s.sug_id }), 'Open times inside the client\'s windows only');
    const decline = btn('Decline', async () => {
      if (!confirm('Decline this suggested time? Nothing is booked and nothing is sent to the client.')) return;
      const r = await A.call('dismissSuggestion', { sug_id: s.sug_id });
      if (!r.ok) return fill(out, errBox(r.error));
      toast('Declined'); reload();
    }, 'btn-ghost btn-sm', { 'data-sug-decline': s.sug_id });
    return el('div', { class: 'sug sug-ai sug-sv', 'data-kind': 'BookVisit', 'data-sug': s.sug_id },
      el('div', { class: 'row between' }, el('strong', {}, s.summary || 'Site visit to approve'), el('span', { class: 'chip chip-started' }, 'Web form')),
      p.windows || p.windows_text ? el('p', { class: 'small sv-windows' }, el('strong', {}, 'Client is free: '), p.windows_text || windowsText(p.windows), p.note ? ' · "' + p.note + '"' : '') : null,
      calWhy ? el('div', { class: 'note small sv-calbad', id: 'sv-calbad-' + s.sug_id, role: 'status' }, el('p', {}, 'Couldn\'t read the calendar, so I can\'t be sure any time is free. Nothing was picked.'),
        btn('Retry', async e => { e.currentTarget.disabled = true; const r = await A.call('recommendSiteVisit', { client_id: cid }); if (!r.ok) return fill(out, errBox(r.error)); A.forceFresh(); reload(); }, 'btn-ghost btn-sm', { 'data-sug-retry': s.sug_id }))
      : pick ? el('p', { class: 'sv-pick', id: 'sv-pick-' + s.sug_id }, el('strong', {}, 'Best fit: '), slotWhen(pick) + (pick.employee_name ? ' · ' + pick.employee_name : '') + (pick.drive_before_min ? ' · ≈' + pick.drive_before_min + ' min drive' : ''))
        : el('div', { class: 'note small sv-nofit', id: 'sv-nofit-' + s.sug_id }, el('p', {}, 'Nothing open inside the client\'s times.'),
          nb.before || nb.after ? el('p', {}, 'Nearest openings: ' + [nb.before ? slotWhen(nb.before) + ' (before)' : '', nb.after ? slotWhen(nb.after) + ' (after)' : ''].filter(Boolean).join(' · ')) : null),
      el('div', { class: 'row' }, approve, other, decline), out);
  }

  Object.assign(U, { crewDayButton, slowGrowthButton, isSlowGrowthTask, slowGrowthActs, rulePlanCtl, slowGrowthMonths, planSettingsBlock, prepayHelper, prepayPayNote,
    inClientWindows, windowsText, availabilityLine, recommendButton, bookVisitSug, CLIENT_PARTS: PARTS });
  Object.assign(U.officeScreens, { hybrid: hybridScreen });
})();

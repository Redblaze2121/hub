/* api.js — one door to the Apps Script API (spec 2). Plain text/plain POST, no credentials, so no
 * CORS preflight. Body {fn, args, idToken, opId}; reply {ok, data|error, opId}. call() never throws.
 * Errors always come back to callers as error = {code, message}: branch on code (stable server codes, plus
 * the local ones network / server / signin_required / bad_response); message is for people.
 * network = the request never got an answer (offline, DNS, CORS, fetch threw). server = an answer came back but it
 * was HTTP >= 400 or not JSON (e.g. a 403 page from Google when the deployment is wrong): message "Server error (HTTP n)". */
(function () {
  'use strict';
  // Retried on network failure with the same opId. uploadPhoto is safe to repeat (server dedupes on event_id).
  const MUTATING = { postEvents: 1, uploadPhoto: 1, approveInvoice: 1, approveAllClean: 1, holdInvoice: 1, editInvoiceLines: 1, voidInvoice: 1,
    recordPayment: 1, resendInvoice: 1, buildDrafts: 1, createPrepayInvoice: 1, releaseHold: 1, setClientBilling: 1, setBillingSwitch: 1, adminImport: 1, rainDay: 1,
    changeRuleFrequency: 1, moveVisit: 1, addVisit: 1, setRouteOrder: 1, claimVisit: 1, skipVisit: 1, addTask: 1, createAgreement: 1, updateAgreement: 1,
    deleteAgreement: 1, sendAgreement: 1, activateAgreement: 1, setVisitAgreement: 1, setVisitPinned: 1, setShopProperty: 1, addMarketingSpend: 1, setClientLeadSource: 1,
    createP4PRun: 1, approveP4PRun: 1, markP4PPaid: 1, voidP4PRun: 1, adjustTimesheet: 1, updateEmployee: 1, addEmployee: 1, saveEquipment: 1, logEquipment: 1, saveServiceInterval: 1,
    // hub merge (1.8.0)
    setInboxStatus: 1, inboxToFollowUp: 1, inboxToTask: 1, linkInboxClient: 1, addFollowUp: 1, updateFollowUp: 1, addOfficeTask: 1, updateOfficeTask: 1,
    taskPhotosFolder: 1, undo: 1, addSiteVisit: 1, acceptSuggestion: 1, dismissSuggestion: 1, draftReply: 1,
    // pass 9 (Quo texting): retried on a dead network with the same opId, so the server's op memo never sends a text twice
    onTheWay: 1, replyText: 1, setTextingSwitch: 1, reconcileYardbook: 1,
    // pass 14 E / F (Quality.gs)
    addCallback: 1, confirmFirstVisit: 1,
    // pass 16 (BUILD_BRIEF_PASS16 contracts 1-4, 6)
    moveVisits: 1, pushDay: 1, completeVisit: 1, clockOut: 1, setPropertyFlags: 1, revokeSession: 1,
    // pass 17 (BUILD_BRIEF_PASS17 contracts 2, 9): parts are idempotent per (upload_id, index); Finish and uploadMedia dedupe on event_id
    uploadMedia: 1, uploadMediaChunk: 1, uploadMediaFinish: 1, addMediaNote: 1, openPropertyFolder: 1, setMediaCrewVisible: 1,
    // pass 18 (BUILD_BRIEF_PASS18 H1, C1): the durable upload manifest (dedupes on event_id); the tap that emails the auto-approved invoices
    beginMediaUpload: 1, sendApprovedInvoices: 1,
    // pass 22 (BUILD_BRIEF_PASS22 Part 1 N7 + Part 2): recurring jobs with entered dates, season changes, missing price-notice letters
    createRule: 1, setRuleDates: 1, seasonAdjust: 1, noticeWaveMissing: 1,
    // pass 24: map positions (a set is audited + undoable; regeocode {dry_run:false} starts the job once) and the account page email (claim-protected)
    setPropertyPosition: 1, regeocode: 1, emailPortalLink: 1,
    // pass 25: waitlist (a person schedules / cancels), visit checklists (autosave), post-visit recaps (claim-protected sends: the same opId never mails twice)
    addWaitItem: 1, updateWaitItem: 1, cancelWaitItem: 1, scheduleWaitItem: 1, saveChecklistTemplate: 1, saveVisitChecklist: 1, sendVisitRecap: 1, sendVisitRecaps: 1,
    // pass 26: booking the estimator in an open slot (slot_check under the server lock), the Estimate booking settings, the Yardbook refresh
    // (its dry run and {report: true} change nothing and keep the cache; the apply clears every saved reply: it is not in INVALIDATES)
    bookSiteVisit: 1, setEstimateBooking: 1, importRefresh: 1,
    // pass 27: Tech+ jobs and start / end places (need a connection; never queued), the office's Confirm, leads (add / make client / merge)
    crewAddVisit: 1, setMyRoutePlaces: 1, confirmCrewVisit: 1, addLead: 1, confirmLead: 1, mergeLead: 1,
    // pass 28: delete an invoice, refunds (a Stripe one carries its own op_id, so a double tap refunds once), test accounts
    deleteInvoice: 1, refundPayment: 1, recordManualRefund: 1, setClientTest: 1, seedTestData: 1, removeTestData: 1,
    // pass 29: Add client, crew Push / Rain day, lawn growth + its office outcome, rule plan, account notes, prepay settings, recommended site
    // visit, the person-sent messages (statement / draft; the same opId never sends twice)
    addClient: 1, crewPushDay: 1, crewRainDay: 1, reportLawnGrowth: 1, resolveGrowthCheck: 1, setRulePlan: 1, addClientNote: 1, setClientNoteStatus: 1, editClientNote: 1,
    setPrepaySettings: 1, recommendSiteVisit: 1, sendClientStatement: 1, sendClientMessage: 1,
    // pass 29 (26d X7): an agent key's "May book on a person's instruction"
    updateAgentKey: 1 };
  // Pass 18 (M17): no call waits forever. A read gives up after 20 s, an upload (a photo, a video part, Finish) after 60 s; a mutation that
  // timed out goes again with the same opId (the server's op memo answers the first one's result). Tests shorten these.
  // live fix 12-09 (Builder S's cold live timings: getClient {service} 15–25 s, a statement 10–20 s, an Analysis page 5–12 s, a filtered client list
  // 4–8 s): an ordinary call now waits 60 s (was 20 s). Saved copies still draw first, so a warm screen stays instant.
  const TIMEOUTS = { read: 60000, upload: 60000, long: 330000, longTotal: 360000, busyRetry: 10000 };
  /* Live fix (12-09 night): calls that can legitimately run for minutes on live data (the Yardbook refresh dry run took ~115 s; a season or
   * map-position apply, an import, a long statement). They get TIMEOUTS.long; a timeout or `busy` (the server's op memo: "this request is
   * still running") asks again with the SAME opId every TIMEOUTS.busyRetry until the reply comes, up to TIMEOUTS.longTotal in all, and says
   * so on screen ('wwh:longwait' {fn, opId, elapsed_s}: "Still working… (this can take a few minutes)") instead of showing the error. */
  const LONG = { importRefresh: 1, seasonAdjust: 1, regeocode: 1, adminImport: 1, getClientStatement: 1 };
  const UPLOADS = { uploadPhoto: 1, uploadMedia: 1, uploadMediaChunk: 1, uploadMediaFinish: 1, beginMediaUpload: 1 };
  const REFRESH_CODES = { unauthorized_token: 1, unauthorized_missing: 1 };
  const NET_RETRY_MS = [1000, 3000, 8000];
  const TOKEN_KEY = 'wwh.idToken', SESSION_KEY = 'wwh.session';
  const isMock = !window.WWH || !window.WWH.API_URL;
  let token = '', exp = 0, waiters = [], gisReady = null;
  /* Pass 16 (contract 6): Hub sessions. A Google ID token lives an hour; after the first good call with one the app trades it once
   * (createSession) for a 30-day Hub session token, kept in localStorage, and every later call carries {sessionToken} instead of
   * {idToken}. The server answering unauthorized_session (expired, revoked, person no longer Active) drops it and the call goes again
   * through the Google flow. Sign out revokes it. The mock runs without sessions unless the page has ?mocksessions=1 (pwa-smoke). */
  const useSessions = !isMock || /[?&]mocksessions=1/.test(location.search);
  const SESSION_DEAD = { unauthorized_session: 1, session_expired: 1, session_revoked: 1 };
  let sess = null, exchanging = null;
  function setSession(s) {
    sess = s && s.token ? s : null;
    try { sess ? localStorage.setItem(SESSION_KEY, JSON.stringify(sess)) : localStorage.removeItem(SESSION_KEY); } catch (e) { /* private mode */ }
  }
  try { const s0 = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); if (s0 && s0.token) sess = s0; } catch (e) { /* ignore */ }
  const sessionValid = () => useSessions && !!sess && Date.parse(sess.expires_at) - 60e3 > Date.now();
  /* Pass 18 (H8 / H9): ONE principal per page. principal() is the verified email the calls go out as: the Hub session's email while the
   * session is good, else the Google token's email (the mock without either: 'mock:<role>'). authGen counts identity changes: sign-out, a
   * Google token for another person than the session's or the last token's (that session is dropped and the new token traded for its own).
   * Every call, the session exchange and every cache write remember the authGen they started under; a reply that comes back under another
   * one is thrown away (error code auth_changed) and never cached, so an answer for the last person can't land on the next person's screen.
   * The read cache is keyed by principal(); an identity change also empties it (the next person on this phone sees nothing of the last). */
  let authGen = 0, ready = false;   // ready: the whole file has run (the start-up token restore changes no generation)
  const lc = x => String(x || '').toLowerCase();
  const tokenEmail = () => lc(claims(token).email);
  function principal() {
    if (sessionValid() && sess.email) return lc(sess.email);
    return tokenEmail() || (isMock ? 'mock:' + (window.WWHMock ? window.WWHMock.getRole() : '') : '');
  }
  function bumpAuth(why, remote) {
    authGen++;
    exchanging = null;
    clearCache();
    if (!remote) publishGen(why);   // pass 20 (H8): every other open tab of this browser follows
    emit('wwh:principal', Object.assign({ email: principal(), gen: authGen, why }, remote ? { remote: true } : {}));
  }
  /* Pass 20 (H8, Codex 2026-12-06b: "generations page-local; another open tab keeps credentials"): the identity generation is shared by every
   * tab of this browser. bumpAuth writes wwh.authGen = {g, why, at} to localStorage; the other tabs get a 'storage' event, and a tab that sees
   * a generation it did not make drops the Google token and the Hub session it holds IN MEMORY, reads them again from localStorage (after a
   * sign-out: none; after another account signed in: that person's token) and starts a generation of its own (caches emptied, replies still
   * in flight thrown away, the queue stops: the same clean-up as a change made in this tab). wwh:principal says why: 'signed_out_elsewhere'
   * or 'account_changed', with remote: true. localStorage.clear() (key null) counts as a sign-out. */
  const AUTHGEN_KEY = 'wwh.authGen';
  const readShared = () => { try { const v = JSON.parse(localStorage.getItem(AUTHGEN_KEY) || 'null'); return v && v.g ? v : null; } catch (e) { return null; } };
  let sharedGen = (readShared() || {}).g || '';
  function publishGen(why) {
    sharedGen = uuid();
    try { localStorage.setItem(AUTHGEN_KEY, JSON.stringify({ g: sharedGen, why: String(why || ''), at: Date.now() })); } catch (e) { /* private mode: this tab only */ }
  }
  function adoptStored(why) {
    token = ''; exp = 0; sess = null; exchanging = null;   // nothing this tab held in memory survives
    try { const s0 = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); if (s0 && s0.token) sess = s0; } catch (e) { /* ignore */ }
    let t = ''; try { t = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { /* ignore */ }
    if (t) { token = t; exp = isMock ? Date.now() + 3600e3 : (claims(t).exp || 0) * 1000; }
    if (sess && (!sess.email || (tokenEmail() && lc(sess.email) !== tokenEmail()))) sess = null;
    const out = why === 'signed_out' || (!token && !sess);
    bumpAuth(out ? 'signed_out_elsewhere' : 'account_changed', true);
    if (!out && hasValidToken()) emit('wwh:token', { email: tokenEmail() || (sess ? lc(sess.email) : ''), remote: true });
  }
  window.addEventListener('storage', e => {
    if (!ready || (e.storageArea && e.storageArea !== localStorage) || (e.key !== AUTHGEN_KEY && e.key !== null)) return;
    const v = readShared(), g = v ? v.g : '';
    if (g === sharedGen) return;
    sharedGen = g;
    adoptStored(v ? v.why : 'signed_out');
  });
  // Perf pass: every call's wall time (total) next to the server's own ms and reads; Settings shows the last 20.
  const CALL_LOG_MAX = 100, callLog = [];
  // Pass 15: + bytes (reply size) and screen (the hash's first part when the call was made), for the per-screen Performance summary.
  function noteCall(fn, t0, res) {
    const rec = { fn, total: Math.round(performance.now() - t0), server: res && typeof res.ms === 'number' ? res.ms : null,
      reads: res && res.reads ? res.reads.n : null, rows: res && res.reads ? res.reads.rows : null, ok: !!(res && res.ok), at: Date.now(),
      bytes: res && typeof res.__bytes === 'number' ? res.__bytes : null, screen: (location.hash.split('/')[1] || 'home').replace(/[^a-z]/gi, '') || 'home' };
    callLog.push(rec);
    if (callLog.length > CALL_LOG_MAX) callLog.shift();
    emit('wwh:apicall', rec);
  }

  /** Pass 15: the logged calls summed per screen: [{screen, calls, bytes, total_ms, fns: {fn: n}}], busiest first. */
  function byScreen() {
    const m = {};
    callLog.forEach(c => { const x = m[c.screen] = m[c.screen] || { screen: c.screen, calls: 0, bytes: 0, total_ms: 0, fns: {} };
      x.calls++; x.bytes += c.bytes || 0; x.total_ms += c.total; x.fns[c.fn] = (x.fns[c.fn] || 0) + 1; });
    return Object.keys(m).map(k => m[k]).sort((a, b) => b.calls - a.calls || b.bytes - a.bytes);
  }

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Server replies carry {code, message}. Fallback for an older backend that sent "code: message" text.
  function legacyCode(code, msg) {
    if (code === 'unauthorized') return /missing|malformed/.test(msg) ? 'unauthorized_missing'
      : /no Employees row/.test(msg) ? 'unknown_employee' : /employee inactive/.test(msg) ? 'inactive_employee' : 'unauthorized_token';
    return code;
  }
  function normErr(e) {
    if (e && typeof e === 'object') return Object.assign({}, e, { code: String(e.code || 'unknown_error'), message: String(e.message || e.code || 'unknown error') });   // pass 17: keeps error.missing[]
    const s = String(e || 'unknown_error'), m = /^([a-z][A-Za-z_]*): ?([\s\S]*)$/.exec(s);
    if (m) return { code: legacyCode(m[1], m[2]), message: m[2] || m[1] };
    return { code: /^[a-z][A-Za-z_]*$/.test(s) ? s : 'unknown_error', message: s };
  }
  const fail = (code, message, extra) => Object.assign({ ok: false, error: { code, message } }, extra || {});
  /** Human text for an error object (or a legacy string). */
  const errText = e => (e && typeof e === 'object' ? e.message || e.code : String(e || ''));
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

  function claims(jwt) {
    try { return JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { return {}; }
  }

  function setToken(t) {
    const before = tokenEmail();
    token = t || ''; exp = token ? (isMock ? Date.now() + 3600e3 : (claims(token).exp || 0) * 1000) : 0;
    try { token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY); } catch (e) { /* private mode */ }
    // pass 18 (H8): a Google token for someone else than the session (or the last token) is a new person: drop that session, empty the
    // caches, start a new identity generation. The next good call trades the new token for the new person's own session.
    const now = tokenEmail(), sessEmail = sess ? lc(sess.email) : '';
    if (now && ((sessEmail && sessEmail !== now) || (before && before !== now))) { if (sessEmail && sessEmail !== now) setSession(null); if (ready) bumpAuth('account_changed'); }
    if (token) { const w = waiters; waiters = []; w.forEach(f => f.ok(token)); emit('wwh:token', { email: claims(token).email || '' }); }
  }
  try {
    const saved = localStorage.getItem(TOKEN_KEY); if (saved) setToken(saved);
    // a session kept for another person than the saved Google token is never used (pass 18, H8)
    if (sess && sess.email && tokenEmail() && lc(sess.email) !== tokenEmail()) setSession(null);
  } catch (e) { /* ignore */ }

  const hasValidToken = () => sessionValid() || (!!token && exp - 60e3 > Date.now());

  function loadGis() {
    if (gisReady) return gisReady;
    gisReady = new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = () => {
        google.accounts.id.initialize({ client_id: window.WWH.OAUTH_CLIENT_ID, callback: r => setToken(r.credential),
          auto_select: true, itp_support: true, use_fedcm_for_prompt: true });
        ok();
      };
      s.onerror = () => { gisReady = null; fail(new Error('Google sign-in did not load (offline?)')); };
      document.head.appendChild(s);
    });
    return gisReady;
  }

  /** Draws the Google button into el (or a mock note). */
  async function renderButton(el) {
    if (isMock) return;
    await loadGis();
    google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', width: 260 });
  }

  // Expired or missing token: ask GIS (One Tap) and wait; the app also shows a sign-in banner.
  function getToken() {
    if (hasValidToken()) return Promise.resolve(token);
    if (isMock) { setToken('mock'); return Promise.resolve(token); }
    if (!navigator.onLine) return Promise.reject(new Error('network: offline'));
    emit('wwh:needsignin', {});
    return new Promise((ok, fail) => {
      const w = { ok, fail }; waiters.push(w);
      setTimeout(() => { if (waiters.indexOf(w) >= 0) { waiters = waiters.filter(x => x !== w); fail(new Error('signin_required')); } }, 45000);
      if (navigator.onLine) loadGis().then(() => google.accounts.id.prompt()).catch(() => {});
    });
  }

  // Resolves to the parsed reply, or {__http: status} when the server answered with an error page or non-JSON.
  // Throws only when no answer came back at all (that is a network failure).
  // pass 18 (L11): the reply's size in UTF-8 bytes (the Performance box), not its JSON character count
  const enc = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const utf8 = t => (enc ? enc.encode(t).length : unescape(encodeURIComponent(t)).length);
  async function post(body) {
    const sized = (o, n) => { if (o && typeof o === 'object') Object.defineProperty(o, '__bytes', { value: n, enumerable: false }); return o; };
    // pass 18 (M17): a timer per request. The real fetch is aborted; the mock's late answer is ignored the same way.
    const ms = UPLOADS[body.fn] ? TIMEOUTS.upload : LONG[body.fn] ? TIMEOUTS.long : TIMEOUTS.read, ctl = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const late = new Promise((ok, no) => { timer = setTimeout(() => { if (ctl) ctl.abort(); no(new Error('timed out after ' + Math.round(ms / 1000) + ' s')); }, ms); });
    late.catch(() => {});
    try {
      if (isMock) { const o = await Promise.race([window.WWHMock.handle(JSON.parse(JSON.stringify(body))), late]); return sized(o, utf8(JSON.stringify(o || null))); }
      const r = await Promise.race([fetch(window.WWH.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body), redirect: 'follow', credentials: 'omit', cache: 'no-store', signal: ctl ? ctl.signal : undefined }), late]);
      const text = await Promise.race([r.text(), late]);
      if (r.status >= 400) return { __http: r.status };
      try { return sized(JSON.parse(text), utf8(text)); } catch (e) { return { __http: r.status, __notJson: true }; }
    } catch (e) {
      throw new Error(e && e.name === 'AbortError' ? 'timed out after ' + Math.round(ms / 1000) + ' s' : (e && e.message) || 'fetch failed');
    } finally { clearTimeout(timer); }
  }

  /** call(fn, args) -> {ok, data} | {ok:false, error:{code, message}, network?, auth?}. Mutating calls retry with the same opId. */
  let inflight = 0;
  async function call(fn, args, opts) {
    const t0 = performance.now();
    inflight++;
    let res;
    try { res = await call1(fn, args, opts); } finally { inflight--; }
    noteCall(fn, t0, res);
    // pass 24b: a write that changed a client's own address replaced that client's page link (data.portal_link_replaced: true, never the link):
    // one generic event for every call; app.js says so once (Owner / Office only)
    if (res && res.ok && res.data && typeof res.data === 'object' && res.data.portal_link_replaced === true) emit('wwh:portallinkreplaced', { fn });
    // a pushDay / seasonAdjust dry run, and a mutation that changes no read (a video part, pass 17), keep the cache as it is
    if (res && res.ok && MUTATING[fn] && !(fn === 'pushDay' && args && args.dry === true) && !(fn === 'seasonAdjust' && args && args.dry_run === true) && !(fn === 'regeocode' && args && args.dry_run === true) && !(fn === 'importRefresh' && args && (args.dry_run === true || args.report === true)) && !(INVALIDATES[fn] && !INVALIDATES[fn].length)) await invalidate(fn);
    return res;
  }
  /** Pass 16: trade the Google token for a Hub session once (after a good call made with it). Never throws. */
  function exchange() {
    if (exchanging || sessionValid() || !useSessions) return exchanging;
    // pass 18 (H8): the session is kept only if nobody signed out or in meanwhile (same authGen, same Google token)
    const tok = token, email = tokenEmail(), g0 = authGen;
    const p = call('createSession', { idToken: tok }, { quiet: true, authGen: g0 }).then(r => {
      if (r && r.ok && r.data && r.data.session_token && g0 === authGen && tok && token === tok) setSession({ token: r.data.session_token, expires_at: r.data.expires_at, session_id: r.data.session_id || '', email });
      return r;
    }).catch(() => null).then(r => { if (exchanging === p) exchanging = null; return r; });
    exchanging = p;
    return p;
  }
  const changed = opId => fail('auth_changed', 'The signed-in account changed; this reply was for the one before.', { opId, auth: true });
  // pass 18 (M22): an answer that says this person may no longer see what the cache holds empties that person's saved copies
  const PURGE_CODES = { unauthorized_session: 1, inactive_employee: 1, unknown_employee: 1, session_revoked: 1, session_expired: 1 };
  async function call1(fn, args, opts) {
    const opId = (opts && opts.opId) || uuid();
    const g0 = opts && typeof opts.authGen === 'number' ? opts.authGen : authGen;   // pass 18 (H9): the queue pins its flush's generation
    if (g0 !== authGen) return changed(opId);
    let tries = 0, refreshed = false, sessDropped = false;
    const tLong = Date.now(), longOk = () => LONG[fn] && Date.now() - tLong < TIMEOUTS.longTotal;
    const longWait = async () => { emit('wwh:longwait', { fn, opId, elapsed_s: Math.round((Date.now() - tLong) / 1000) }); await sleep(TIMEOUTS.busyRetry); };
    for (;;) {
      let idToken = '', sessionToken = '';
      if (fn !== 'ping') {
        if (fn !== 'createSession' && sessionValid()) sessionToken = sess.token;
        else {
          try { idToken = await getToken(); } catch (e) {
            const net = /^network/.test(e.message);
            return fail(net ? 'network' : 'signin_required', e.message, { opId, auth: true, network: net });
          }
        }
      }
      if (g0 !== authGen) return changed(opId);
      let res;
      try { res = await post(Object.assign({ fn, args: args || {}, idToken, opId }, sessionToken ? { sessionToken } : {})); } catch (e) {
        if (g0 !== authGen) return changed(opId);
        if (/timed out/.test(String(e && e.message)) && longOk() && navigator.onLine) { await longWait(); continue; }   // the server may still be working: same opId
        if (MUTATING[fn] && tries < NET_RETRY_MS.length && navigator.onLine) { await sleep(NET_RETRY_MS[tries++]); continue; }
        return fail('network', 'network: ' + e.message, { opId, network: true });
      }
      if (g0 !== authGen) return changed(opId);   // pass 18 (H8): asked as someone else: never shown, never cached
      if (!res || typeof res !== 'object') return fail('bad_response', 'empty reply', { opId });
      if (res.__http) {
        // A busy or failing server (429/5xx) may answer next time; the same opId keeps a retry from running twice.
        if (MUTATING[fn] && (res.__http === 429 || res.__http >= 500) && tries < NET_RETRY_MS.length) { await sleep(NET_RETRY_MS[tries++]); continue; }
        return fail('server', 'Server error (HTTP ' + res.__http + (res.__notJson ? ', not JSON' : '') + ')', { opId, http: res.__http });
      }
      if (LONG[fn] && Date.now() - tLong > TIMEOUTS.busyRetry) emit('wwh:longwait', { fn, opId, done: true });
      if (res.ok && !(opts && opts.quiet)) emit('wwh:apiok', { fn });
      if (!res.ok) {
        res.error = normErr(res.error);
        if (res.error.code === 'busy' && longOk()) { await longWait(); continue; }   // still running on the server (same opId): wait, do not show it
        // pass 16: a dead session goes back to Google; pass 18 (M22): and what this person had saved goes (revoked remotely, role changed)
        if (sessionToken && SESSION_DEAD[res.error.code] && !sessDropped) { sessDropped = true; setSession(null); await purge(); continue; }
        if (REFRESH_CODES[res.error.code] && !refreshed) { refreshed = true; setTokenExpired(); continue; }
        if (PURGE_CODES[res.error.code] || (res.error.code === 'forbidden' && !MUTATING[fn])) { markDenied(); await purge(); }
      }
      if (res.ok && res.no_store) noStoreFns[fn] = 1;   // pass 23b: the server says never save this function's replies
      if (res.ok && fn === 'bootstrap') clearDenied();   // pass 19 (M22): the server confirmed who this is again
      if (res.ok && idToken && fn !== 'createSession' && useSessions && !sessionValid()) exchange();   // pass 16
      return res;
    }
  }

  /* ---------- read cache: stale-while-revalidate (perf pass) ----------
   * The last good reply per (user, fn, args) lives in IndexedDB 'wwh-cache'. Screens draw it at once, then refresh in the
   * background (skipped when it is under FRESH_MS old). A successful mutation deletes the related keys (INVALIDATES), so
   * the screen it reloads asks the server. prime() lets the bootstrap call stand in for the calls it answers. */
  const FRESH_MS = 60e3, CACHE_DB = 'wwh-cache';
  // pass 25: a visit change moves the waitlist (a scheduled item's visit done / cancelled), what fits a day, and the recaps ready to send
  const VISITS = ['bootstrap', 'getToday', 'getSchedule', 'getVisit', 'getClient', 'getProperty', 'listRules', 'myTimesheet', 'getDashboard', 'getCapacity', 'recommendDay',
    'myScorecard', 'getScorecard', 'listTimesheets', 'listEquipment', 'listWaitlist', 'suggestWaitFill', 'listRecapReady', 'getVisitChecklist'];
  const P4P = ['listP4PRuns', 'getP4PRun', 'previewP4P'], TEAM = ['listEmployees', 'listTimesheets', 'bootstrap', 'getCapacity', 'getDashboard', 'myScorecard', 'getScorecard', 'previewP4P'];
  const INVOICES = ['bootstrap', 'getNavCounts', 'listApprovals', 'listInvoices', 'getInvoice', 'getBillingFlags', 'getClient', 'getSchedule', 'getToday', 'getVisit', 'getDashboard', 'getAnalysis'];
  const AGREEMENTS = ['listAgreements', 'getAgreement', 'getClient', 'getProperty', 'getVisit', 'listRules', 'getSchedule', 'getToday', 'bootstrap', 'getDashboard', 'getCapacity', 'recommendDay'];
  const WAITLIST = ['listWaitlist', 'suggestWaitFill', 'getClient', 'getNavCounts', 'bootstrap', 'getSchedule'], RECAPS = ['listRecapReady', 'getDashboard', 'getVisit', 'buildVisitRecap'];
  const HUB = ['getNavCounts', 'listInbox', 'listPipeline', 'listTasks', 'listMyTasks', 'getDoNext', 'getDashboard', 'getClient', 'listSuggestions', 'listActivity', 'getToday', 'bootstrap'];
  const INVALIDATES = {
    postEvents: VISITS.concat(['getBillingFlags', 'listApprovals']), uploadPhoto: ['getVisit', 'getProperty', 'getToday', 'getPropertyMedia'],
    // pass 17: a new photo / video / note shows in the property gallery (property page, visit page, crew Job via getToday); a part changes nothing yet
    uploadMedia: ['getVisit', 'getProperty', 'getToday', 'getPropertyMedia'], uploadMediaFinish: ['getVisit', 'getProperty', 'getToday', 'getPropertyMedia'],
    addMediaNote: ['getVisit', 'getProperty', 'getToday', 'getPropertyMedia'], uploadMediaChunk: [], openPropertyFolder: ['getProperty', 'getClient'],
    setMediaCrewVisible: ['getVisit', 'getProperty', 'getToday', 'getPropertyMedia'],
    beginMediaUpload: [], sendApprovedInvoices: INVOICES,   // pass 18
    rainDay: VISITS, moveVisit: VISITS, moveVisits: VISITS, pushDay: VISITS, clockOut: VISITS,   // pass 16
    completeVisit: VISITS.concat(['getBillingFlags', 'listApprovals', 'listTimesheets', 'myTimesheet', 'getNavCounts']),
    setPropertyFlags: ['getProperty', 'getVisit', 'getToday', 'bootstrap'], revokeSession: ['listSessions'], addVisit: VISITS, setRouteOrder: VISITS, claimVisit: VISITS, skipVisit: VISITS, addTask: VISITS, setVisitAgreement: VISITS.concat(['getAgreement']),
    changeRuleFrequency: VISITS,
    // pass 22: a new rule brings an Active agreement + visits; dates / season changes move visits; missing letters make a PriceNotice batch
    createRule: VISITS.concat(AGREEMENTS), setRuleDates: VISITS, seasonAdjust: VISITS, noticeWaveMissing: ['listReminderBatches', 'getReminderBatch', 'getPriceWave', 'listPriceWaves'],
    approveInvoice: INVOICES, approveAllClean: INVOICES, holdInvoice: INVOICES, editInvoiceLines: INVOICES, voidInvoice: INVOICES, recordPayment: INVOICES,
    resendInvoice: INVOICES, buildDrafts: INVOICES, createPrepayInvoice: INVOICES, releaseHold: INVOICES,
    setClientBilling: ['getClient', 'listClients', 'listInvoices', 'getInvoice'],
    createAgreement: AGREEMENTS, updateAgreement: AGREEMENTS, deleteAgreement: AGREEMENTS, sendAgreement: AGREEMENTS, activateAgreement: AGREEMENTS,
    setBillingSwitch: ['getSettings', 'bootstrap', 'getBillingStatus'],
    // dashboard pass
    setVisitPinned: ['getSchedule', 'getVisit'], setShopProperty: ['getSettings', 'getDashboard', 'getCapacity', 'recommendDay'],
    addMarketingSpend: ['listMarketingSpend', 'getAnalysis'], setClientLeadSource: ['getClient', 'listClients', 'getAnalysis', 'getDashboard', 'recommendDay'],
    // P4P pass
    createP4PRun: P4P, approveP4PRun: P4P, markP4PPaid: P4P, voidP4PRun: P4P, updateEmployee: TEAM, addEmployee: TEAM,
    adjustTimesheet: ['listTimesheets', 'myTimesheet', 'myScorecard', 'getScorecard', 'previewP4P', 'bootstrap'],
    saveEquipment: ['listEquipment'], logEquipment: ['listEquipment'], saveServiceInterval: ['listEquipment'],
    // hub merge: inbox, pipeline, tasks, suggestions, activity all feed Do-next and the client page
    setInboxStatus: HUB, inboxToFollowUp: HUB, inboxToTask: HUB, linkInboxClient: HUB, addFollowUp: HUB, updateFollowUp: HUB, addOfficeTask: HUB,
    updateOfficeTask: HUB, taskPhotosFolder: HUB, undo: HUB.concat(VISITS), addSiteVisit: HUB.concat(VISITS), acceptSuggestion: HUB.concat(VISITS, AGREEMENTS),
    dismissSuggestion: HUB, draftReply: HUB,
    // pass 9
    onTheWay: ['getToday', 'bootstrap', 'getVisit', 'getSchedule'], replyText: HUB, setTextingSwitch: ['getSettings', 'getInvoice', 'listInbox', 'getToday', 'bootstrap'], reconcileYardbook: ['getReconReport'],
    // pass 14 E: a callback is a visit (Schedule, Today, client / visit pages) and a slip (scorecard, Team list, dashboard flag)
    addCallback: VISITS.concat(['listEmployees', 'myScorecard', 'getScorecard']),
    confirmFirstVisit: VISITS.concat(INVOICES),   // pass 14 F: releases a draft's hold (and may re-price it)
    // pass 24: a map position changes the property, every stop's has_position and the Settings counts; the account page email changes no read
    setPropertyPosition: VISITS.concat(['getProperty', 'getPropertyIntel', 'getGeoStatus', 'getSettings']), regeocode: VISITS.concat(['getProperty', 'getPropertyIntel', 'getGeoStatus', 'getSettings']),
    emailPortalLink: [],
    // pass 25: a waiting job shows on Schedule (Waiting button via nav_counts), the client page and the crew list; scheduling one makes a visit.
    // A checklist answer changes the visit's checklist (the crew route copy is updated in place, no route reload); a sent recap leaves the list.
    addWaitItem: WAITLIST, updateWaitItem: WAITLIST, cancelWaitItem: WAITLIST, scheduleWaitItem: VISITS.concat(WAITLIST),
    saveChecklistTemplate: ['listChecklistTemplates', 'getVisitChecklist', 'getVisit', 'getToday'], saveVisitChecklist: ['getVisitChecklist', 'getVisit', 'listRecapReady'],
    sendVisitRecap: RECAPS, sendVisitRecaps: RECAPS,
    // pass 26: a booked site visit is a visit (Schedule, Today, client page site visits, Do-next); the booking settings change only their own read
    bookSiteVisit: HUB.concat(VISITS), setEstimateBooking: ['getEstimateBooking'],
    // pass 27: a crew-made job is a visit (Route, Schedule, the office's Crew-created list); a start / end place changes the person (bootstrap) and
    // the Team list; a lead is a client + an inbox item + a follow-up (Make client / Merge move the client's rows: the client reads too)
    crewAddVisit: VISITS.concat(['listCrewCreated']), confirmCrewVisit: VISITS.concat(['listCrewCreated']), setMyRoutePlaces: ['bootstrap', 'getToday', 'listEmployees'],
    addLead: HUB.concat(['listClients']), confirmLead: HUB.concat(['listClients']), mergeLead: HUB.concat(VISITS, ['listClients']),
    // pass 28: a deleted invoice leaves every list, total and client page (its visits are billable again); a refund changes the invoice, the
    // client balance and the revenue; a test flag changes the client rows, its invoices / visits (TEST chip) and the money numbers
    deleteInvoice: INVOICES.concat(VISITS, ['listDeletedInvoices', 'getAnalysis']), refundPayment: INVOICES.concat(['listDeletedInvoices']), recordManualRefund: INVOICES,
    setClientTest: INVOICES.concat(VISITS, ['listClients', 'getAnalysis', 'listReminderBatches', 'getReminderBatch', 'listRecapReady']),
    // pass 29
    addClient: HUB.concat(['listClients']), crewPushDay: VISITS.concat(HUB), crewRainDay: VISITS.concat(HUB), reportLawnGrowth: HUB.concat(VISITS, ['getAnalysis']),
    resolveGrowthCheck: HUB.concat(VISITS, ['listHybridWeekly']), setRulePlan: ['listRules', 'getClient', 'listHybridWeekly', 'getDashboard', 'listClients'],
    addClientNote: ['listClientNotes', 'getClient', 'getToday'], setClientNoteStatus: ['listClientNotes', 'getClient', 'getToday'], editClientNote: ['listClientNotes', 'getClient', 'getToday'],
    setPrepaySettings: ['getPrepaySettings', 'getSettings'], recommendSiteVisit: HUB, sendClientStatement: [], sendClientMessage: HUB,
    updateAgentKey: ['listAgentKeys']
  };   // a mutation not listed here (adminImport) clears everything
  let cdbp = null, forceUntil = 0;
  const pending = {};
  /* Pass 15 (perf review #3):
   *   mem       an in-memory Map above IndexedDB: a tab switch reads the copy from memory (cloned, so a screen that edits what it drew
   *             never edits the cache), IndexedDB only on the first read of a key in this page load.
   *   reading   every read in flight, by key: two screens (or a screen and a prefetch) asking for the same thing share one call.
   *   gen       the cache generation. A successful mutation (invalidate) and sign-out bump it, drop the in-flight reads and the primed
   *             bootstrap parts, and a reply that was asked for under an older generation is returned but never cached, so a request
   *             that started before a change can't put the old answer back. */
  const mem = new Map(), reading = {};
  let gen = 0;
  const clone = v => (v === undefined || v === null ? v : typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
  function bumpGen() {
    gen++; primed.clear();
    Object.keys(reading).forEach(k => { delete reading[k]; });
    Object.keys(pending).forEach(k => { delete pending[k]; });
  }
  /* Pass 23b (CODEX-REVIEW-2026-12-08c P1): a client's account-page link is a credential and is never saved on this device.
   *   NO_STORE  replies that carry it (getPortalLink, rotatePortalLink) never go into the read cache, memory or IndexedDB (cachePut / fetchFor
   *             refuse them; the client page calls them with call() only).
   *   scrub     any other reply is saved without a portal_url field and without a …/portal/#<token> link anywhere in it (a server that has not
   *             been updated yet still sent getClient.portal_url).
   *   v2        CACHE_DB version 2: opening it the first time after this update deletes every saved getClient reply and any saved reply that
   *             holds a portal link (written by the version before). */
  const NO_STORE = { getPortalLink: 1, rotatePortalLink: 1 };
  const noStoreFns = {};   // functions whose reply came back no_store:true in this page load: their saved copies are never read or written
  const PORTAL_RE = /portal\/#[0-9a-fA-F]{16,}/;
  const hasPortal = v => { try { const t = JSON.stringify(v) || ''; return PORTAL_RE.test(t) || t.indexOf('"portal_url"') >= 0; } catch (e) { return false; } };
  function scrub(v) {
    if (Array.isArray(v)) return v.map(scrub);
    if (typeof v === 'string') return PORTAL_RE.test(v) ? v.replace(/portal\/#[0-9a-fA-F]{16,}/g, 'portal/#…') : v;
    if (!v || typeof v !== 'object') return v;
    const o = {}; Object.keys(v).forEach(k => { if (k !== 'portal_url') o[k] = scrub(v[k]); }); return o;
  }
  const fnOfKey = k => String(k).split('|')[1] || '';
  function cdb() {
    if (cdbp) return cdbp;
    cdbp = new Promise((ok, fail) => {
      const r = indexedDB.open(CACHE_DB, 2);
      r.onupgradeneeded = e => {
        if (!r.result.objectStoreNames.contains('r')) { r.result.createObjectStore('r'); return; }
        if ((e.oldVersion || 0) < 2) {   // pass 23b purge: saved getClient replies (they carried portal_url) and anything else holding a link
          const c = r.transaction.objectStore('r').openCursor();
          c.onsuccess = () => { const x = c.result; if (!x) return; if (fnOfKey(x.key) === 'getClient' || NO_STORE[fnOfKey(x.key)] || hasPortal(x.value)) x.delete(); x.continue(); };
        }
      };
      // pass 23b: another tab still on the old version holds the DB open -> this page runs uncached rather than waiting; a later upgrade
      // asked by a newer tab closes this connection (the next read opens it again)
      r.onblocked = () => ok(null);
      r.onsuccess = () => { const db = r.result; db.onversionchange = () => { db.close(); if (cdbp && cdbp.__db === db) cdbp = null; }; if (cdbp) cdbp.__db = db; ok(db); };
      r.onerror = () => fail(r.error);
    }).catch(() => null);   // no IndexedDB (private mode): the app still works, uncached
    return cdbp;
  }
  async function ctx(mode, fn) {
    const d = await cdb();
    if (!d) return undefined;
    return new Promise(ok => {
      let out, t, s, r;
      try { t = d.transaction('r', mode); s = t.objectStore('r'); r = fn(s); } catch (e) { ok(undefined); return; }   // pass 23b: a connection closed by an upgrade
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => ok(out); t.onerror = t.onabort = () => ok(undefined);
    });
  }
  const who = () => principal();   // pass 18 (H8): the same identity the calls go out as
  function sortKeys(o) { if (!o || typeof o !== 'object' || Array.isArray(o)) return o; const r = {}; Object.keys(o).sort().forEach(k => { r[k] = sortKeys(o[k]); }); return r; }
  const keyOf = (fn, args) => who() + '|' + fn + '|' + JSON.stringify(sortKeys(args || {}));
  async function cacheGet(key) {
    if (NO_STORE[fnOfKey(key)] || noStoreFns[fnOfKey(key)]) return undefined;   // pass 23b
    if (mem.has(key)) return clone(mem.get(key));
    const g0 = gen, hit = await ctx('readonly', s => s.get(key));
    if (hit && g0 === gen && !mem.has(key)) mem.set(key, hit);
    return hit;
  }
  function cachePut(key, data) {
    if (NO_STORE[fnOfKey(key)] || noStoreFns[fnOfKey(key)]) return Promise.resolve(undefined);   // pass 23b: never saved
    const d0 = clone(data), rec = { data: hasPortal(d0) ? scrub(d0) : d0, at: Date.now() };
    mem.set(key, rec);
    return ctx('readwrite', s => s.put(rec, key));
  }
  async function invalidate(fn) {
    const fns = INVALIDATES[fn], me = who() + '|', hit = k => k.indexOf(me) === 0 && (!fns || fns.indexOf(k.slice(me.length).split('|')[0]) >= 0);
    bumpGen();
    [...mem.keys()].forEach(k => { if (hit(k)) mem.delete(k); });
    await ctx('readwrite', s => { const r = s.openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return;
      if (hit(String(c.key))) c.delete();
      c.continue(); }; return null; });
  }
  const clearCache = () => { bumpGen(); mem.clear(); return ctx('readwrite', s => s.clear()); };
  /* Pass 19 (M22): after a denial (forbidden on a read, a revoked / inactive / unknown person) the saved copies of THAT principal are never
   * drawn again in this browser (swr goes to the network first) until a bootstrap call succeeds for them. Kept in sessionStorage so a reload
   * of the tab does not bring the copies back either (the purge already deleted them; this also covers a copy written by a read in flight). */
  const DENIED_KEY = 'wwh.denied';
  const deniedList = () => { try { return JSON.parse(sessionStorage.getItem(DENIED_KEY) || '[]') || []; } catch (e) { return []; } };
  function markDenied() { const p = principal(), l = deniedList(); if (p && l.indexOf(p) < 0) { l.push(p); try { sessionStorage.setItem(DENIED_KEY, JSON.stringify(l)); } catch (e) { /* private mode */ } } }
  function clearDenied() { const p = principal(), l = deniedList().filter(x => x !== p); try { sessionStorage.setItem(DENIED_KEY, JSON.stringify(l)); } catch (e) { /* private mode */ } }
  const denied = () => deniedList().indexOf(principal()) >= 0;
  /** Pass 18 (M22): drop every saved reply of the current principal (memory and IndexedDB). */
  async function purge() {
    const me = who() + '|';
    bumpGen();
    [...mem.keys()].forEach(k => { if (k.indexOf(me) === 0) mem.delete(k); });
    await ctx('readwrite', s => { const r = s.openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return; if (String(c.key).indexOf(me) === 0) c.delete(); c.continue(); }; return null; });
  }
  /** Background-refresh even fresh entries for the next ms (Sync now, Refresh buttons). */
  const forceFresh = ms => { forceUntil = Date.now() + (ms || 3000); };
  const forced = () => Date.now() <= forceUntil;
  const isFresh = hit => !!hit && Date.now() - hit.at < FRESH_MS && !forced();

  /**
   * The server reply for (fn, args): a primed bootstrap part if one is on the way (prime caches it), else the same read already in
   * flight, else a call. A good reply is cached once, and only if no mutation / sign-out happened since it was asked for.
   */
  async function fetchFor(fn, args, opts) {
    const key = keyOf(fn, args);
    if (pending[key]) { const r = await pending[key]; if (r) return r; }
    if (reading[key]) return reading[key];
    if (NO_STORE[fn]) return call(fn, args, opts);   // pass 23b: no sharing, no saving
    const g0 = gen, a0 = authGen;
    // pass 23b: a reply whose envelope says no_store:true is never saved, whatever the function (the server marks getPortalLink so)
    const p = call(fn, args, opts).then(async r => { if (r && r.ok && !r.no_store && g0 === gen && a0 === authGen) await cachePut(key, r.data); else if (r && r.no_store) noStoreFns[fn] = 1; return r; });
    reading[key] = p;
    try { return await p; } finally { if (reading[key] === p) delete reading[key]; }
  }
  /** Pass 16: the data for (fn, args) from a bootstrap part on its way or the saved copy; never a network call (null when neither). */
  async function peek(fn, args) {
    const key = keyOf(fn, args);
    if (pending[key]) { const r = await pending[key]; if (r && r.ok) return r.data; }
    const hit = await cacheGet(key);
    return hit ? hit.data : null;
  }
  /* Pass 19 (M22): keys this page load's bootstrap just answered. A screen that always revalidates on open (admin screens) takes such a copy
   * as already revalidated once (it IS the server's answer from seconds ago), so opening the app on Approvals stays one call. */
  const primed = new Set();
  const takePrimed = key => primed.delete(key);
  /** parts: {key: [fn, args, fits?]} answered by one promise that resolves to a reply whose data has those parts by key. fits(data) (pass 19)
   * says whether the part has the shape the screen's own call answers; a part that does not fit is not used (the screen asks for itself). */
  function prime(parts, promise) {
    const g0 = gen, a0 = authGen;
    Object.keys(parts).forEach(name => {
      const [fn, args, fits] = parts[name], key = keyOf(fn, args);
      const p = promise.then(r => (r && r.ok ? (r.data[name] === undefined || r.data[name] === null || (fits && !fits(r.data[name])) ? null : { ok: true, data: r.data[name] }) : r || null), () => null);
      pending[key] = p;
      p.then(x => { if (x && x.ok && g0 === gen && a0 === authGen) { cachePut(key, x.data); primed.add(key); } if (pending[key] === p) delete pending[key]; });
    });
  }
  /** Rev of a reply for "did it change?": its JSON without the fields that differ on every call (when, cached, timings). */
  const VOLATILE = { generated_at: 1, cached: 1, ms: 1, reads: 1, section_ages: 1 };
  const rev = data => JSON.stringify(data, (k, v) => (VOLATILE[k] ? undefined : v));

  function setTokenExpired() { exp = 0; }

  /* Pass 16: Sign out revokes this device's Hub session first (best effort, at most 4 s), then forgets every token.
   * Pass 18 (M16): it says whether the server confirmed: {revoked: true} | {revoked: false, local_only: true} (the call failed or took too
   * long, e.g. offline) and the app then says "Signed out on this device only". The dead session's token is kept aside (wwh.revokePending,
   * never used for a call) and revoked the next time this browser is online, so the server session stops then (or at its 30-day expiry). */
  const REVOKE_KEY = 'wwh.revokePending';
  async function signOut() {
    const s = sess;
    let out = { revoked: true };
    if (s && sessionValid()) {
      const r = await Promise.race([call('revokeSession', { current: true }, { quiet: true }), sleep(4000).then(() => null)]).catch(() => null);
      out = r && (r.ok || (r.error && SESSION_DEAD[r.error.code])) ? { revoked: true } : { revoked: false, local_only: true };
      if (out.local_only) addPendingRevoke({ token: s.token, session_id: s.session_id || '', at: new Date().toISOString() });
    }
    setSession(null);
    token = ''; exp = 0;
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* private mode */ }
    bumpAuth('signed_out');   // pass 18 (H8): calls and a session exchange still in flight are thrown away when they answer
    if (!isMock && window.google && google.accounts) google.accounts.id.disableAutoSelect();
    return out;
  }
  /* Pass 19 (M16): a LIST of sessions to revoke (before: one slot, so a second offline sign-out overwrote the first and that session was
   * never ended). An entry leaves the list only when the server says it is gone; the old single-object value is read as a list of one. */
  function pendingRevokes() {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(REVOKE_KEY) || 'null'); } catch (e) { v = null; }
    return (Array.isArray(v) ? v : v ? [v] : []).filter(x => x && x.token);
  }
  function savePendingRevokes(l) { try { l.length ? localStorage.setItem(REVOKE_KEY, JSON.stringify(l)) : localStorage.removeItem(REVOKE_KEY); } catch (e) { /* private mode */ } }
  function addPendingRevoke(x) { const l = pendingRevokes().filter(y => y.token !== x.token); l.push(x); savePendingRevokes(l.slice(-20)); }
  /** Pass 18 (M16): revoke the sessions a sign-out could not reach. Quiet, never throws; resolves true when nothing is pending any more. */
  let revoking = null;
  function revokePending() {
    if (revoking) return revoking;
    if (!pendingRevokes().length) return Promise.resolve(true);
    if (!navigator.onLine) return Promise.resolve(false);
    revoking = (async () => {
      for (const p0 of pendingRevokes()) {
        const res = await post({ fn: 'revokeSession', args: { current: true }, idToken: '', opId: uuid(), sessionToken: p0.token }).catch(() => null);
        const code = res && !res.ok ? normErr(res.error).code : '';
        const done = !!res && !res.__http && (res.ok || !!SESSION_DEAD[code] || code === 'not_found');   // gone either way
        if (done) savePendingRevokes(pendingRevokes().filter(y => y.token !== p0.token));
      }
      return !pendingRevokes().length;
    })().catch(() => false).then(x => { revoking = null; return x; });
    return revoking;
  }
  const revokeIsPending = () => pendingRevokes().length > 0;
  window.addEventListener('online', () => { revokePending(); });
  ready = true;

  window.WWHApi = { call, uuid, isMock, setToken, hasValidToken, renderButton, signOut, errText, normErr, calls: () => callLog.slice(), byScreen, inflight: () => inflight,
    keyOf, cacheGet, cachePut, fetchFor, noStore: fn => !!(NO_STORE[fn] || noStoreFns[fn]), prime, peek, invalidate, clearCache, purge, forceFresh, forced, isFresh, FRESH_MS, rev, gen: () => gen,
    principal, takePrimed, authGen: () => authGen, sharedGen: () => sharedGen, TIMEOUTS, revokePending, revokeIsPending, pendingRevokes, utf8, denied,
    email: () => (isMock ? '' : String(claims(token).email || (sess && sess.email) || '').toLowerCase()),
    session: () => (sess ? { session_id: sess.session_id, expires_at: sess.expires_at, valid: sessionValid() } : null), useSessions };
})();

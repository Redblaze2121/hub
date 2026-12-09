/* queue.js — IndexedDB event queue (spec 6). Every tap is written here first; a sender posts the queue
 * in order via postEvents, 25 per batch, and clears only ids the server accepted. A photo item goes alone
 * through uploadPhoto (server saves it to Drive and writes the photo event itself; dedupes on event_id).
 * Pass 17 (contract 2): a video item (event type 'video') also travels alone, in parts: the clip stays in IndexedDB as one Blob and is
 * sent slice by slice (CHUNK_BYTES = exactly 4,194,304 bytes each, the last shorter).
 * Pass 18 (BUILD_BRIEF_PASS18, Builder A):
 *   H1   a video starts with beginMediaUpload {kind, mime, bytes, total, visit_id, property_id, event_id} -> {upload_id} (the server writes a
 *        durable manifest and checks the target and the per-person limits NOW); the upload_id, the begin opId and how far it got live in the
 *        kv store ('up:<event_id>'), so a closed app resumes. Every part carries sha256 (SubtleCrypto, hex) next to its data; Finish
 *        carries total. upload_expired (or an upload the server no longer knows) -> begin again under a new upload_id (at most 3 times).
 *   M20  each part's reply {received, missing} is the truth: the next part sent is the first one the server says is missing, so a part
 *        that reached the server before a lost reply is never sent again, and one the server dropped is.
 *   M18  media (photos, videos) is a second, lower-priority line: waiting events always go first, between every video part, and a paused
 *        upload never holds an event back. An event that names media (payload.media_event_ids / media_event_id) waits for that media only.
 *   M19  answers that will not change on a resend (FINAL_CODES) park the item as "couldn't send" (state rejected, shown on Sync) at once.
 *   H9   a flush is pinned to the person and the identity generation it started under (WWHApi.principal / authGen): it stops at the first
 *        mismatch (another account signed in, signed out) and never sends one person's queue as another; items stay with their owner.
 *   L7   enqueue refuses a video whose type the server does not take (VIDEO_MIMES) and reports an IndexedDB failure to the caller (throws).
 * Progress goes out as window event 'wwh:upload' {seq, event_id, visit_id, property_id, sent, total, bytes, state: 'sending' | 'done' |
 * 'retry' | 'rejected', error}. Status goes out as window event 'wwh:sync' with {waiting, rejected, other, sending, online, lastError, lastOk,
 * nextRetryAt}. Pass 25: a stored photo goes out as window event 'wwh:photo' {event_id, visit_id, media_id} (checklist.js links a photo answer to it). */
(function () {
  'use strict';
  const BATCH = 25, BACKOFF = [5e3, 30e3, 120e3, 600e3], PHOTO_MAX_BYTES = 2 * 1024 * 1024;   // server cap, after decode
  // pass 17 (Builder S): pieces of exactly 4,194,304 bytes (every piece but the last a multiple of 256 KiB), at most 15 = 60 MB a clip
  const CHUNK_BYTES = 4194304, VIDEO_MAX_BYTES = 60 * 1024 * 1024;
  // pass 18 (L7): the server's video list (Media.gs VIDEO_MIMES_)
  const VIDEO_MIMES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp', 'video/x-m4v'];
  // the server lost the upload (parts expired after 1 h, or no manifest under that id): begin again under a new upload_id
  const RESTART_CODES = { upload_expired: 1, upload_unknown: 1 }, MAX_RESTARTS = 3;
  // Server answers that will not change on a resend: park the item as "couldn't send" instead of retrying forever (pass 18, M19).
  const FINAL_CODES = { validation: 1, too_large: 1, forbidden: 1, not_found: 1, use_uploadPhoto: 1, unknown_fn: 1,
    bad_request: 1, inactive_employee: 1, unknown_employee: 1, not_media: 1 };
  let dbp = null, attempt = 0, mediaAttempt = 0, timer = null, mtimer = null, user = '';
  const st = { waiting: 0, rejected: 0, other: 0, sending: false, online: navigator.onLine, lastError: '', lastOk: '', nextRetryAt: 0 };

  function db() {
    if (dbp) return dbp;
    dbp = new Promise((ok, fail) => {
      const r = indexedDB.open('wwh', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true });
        r.result.createObjectStore('kv');
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    dbp.catch(() => { dbp = null; });   // pass 18: a failed open is tried again next time (and the caller hears about it)
    return dbp;
  }

  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((ok, fail) => {
      const t = d.transaction(store, mode), s = t.objectStore(store);
      let out;
      const r = fn(s);
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => ok(out);
      t.onerror = t.onabort = () => fail(t.error);
    });
  }

  const kvGet = k => tx('kv', 'readonly', s => s.get(k));
  const kvSet = (k, v) => tx('kv', 'readwrite', s => s.put(v, k));
  const kvDel = k => tx('kv', 'readwrite', s => s.delete(k));
  const all = () => tx('queue', 'readonly', s => s.getAll());
  const put = rec => tx('queue', 'readwrite', s => s.put(rec));
  const del = seqs => tx('queue', 'readwrite', s => { seqs.forEach(q => s.delete(q)); });

  async function emit() {
    const items = await all().catch(() => []);
    const mine = items.filter(r => r.owner === user);
    Object.assign(st, { waiting: mine.filter(r => r.state !== 'rejected').length, rejected: mine.filter(r => r.state === 'rejected').length,
      other: items.length - mine.length, sending: !!(evRun || mdRun), online: navigator.onLine });
    window.dispatchEvent(new CustomEvent('wwh:sync', { detail: Object.assign({}, st) }));
  }

  /** Writes the event (and optional photo / video blob) to IndexedDB, then nudges the sender. Throws when the phone could not keep it
   * (IndexedDB blocked or full, pass 18 L7) or when the video's type is one the server refuses: the caller tells the person. */
  async function enqueue(event, blob, pin) {
    // pass 19 (H9): pin = {user, gen, who} captured when the person tapped (before any GPS wait). Another person / identity now: refuse.
    if (pin && (pin.user !== user || pin.gen !== WWHApi.authGen() || pin.who !== WWHApi.principal())) {
      const e = new Error('signed-in account changed — tap again'); e.code = 'account_changed'; throw e;
    }
    const ev = Object.assign({ event_id: WWHApi.uuid(), device_at: new Date().toISOString() }, event);
    if (ev.type === 'video' && blob) {
      const why = videoProblem(blob);
      if (why) { const e = new Error(why); e.code = 'bad_video'; throw e; }
      // pass 19 (L7): the type the server will be told is settled now (the file's own, or sniffed from its name), never guessed later
      ev.payload = Object.assign({}, ev.payload, { mime: videoMimeOf(blob) });
    }
    try {
      await put({ event: ev, blob: blob || null, owner: user, state: 'waiting', tries: 0, error: '', added_at: Date.now() });
    } catch (e) {
      const x = new Error('This phone could not save it (storage full or blocked' + (e && e.name ? ': ' + e.name : '') + '). Free some space or leave private browsing, then try again.');
      x.code = 'storage'; throw x;
    }
    emit(); setTimeout(flush, 0);
    return ev;
  }
  /** '' when the server will take this clip; else the reason in plain words (size, type). */
  function videoProblem(blob) {
    if (!blob || !blob.size) return 'The clip is empty.';
    if (blob.size > VIDEO_MAX_BYTES) return 'video over 60 MB: trim the clip';
    const t = String(blob.type || '').toLowerCase();
    if (t && VIDEO_MIMES.indexOf(t) < 0) return 'This kind of video (' + t + ') cannot be sent. Record it with the phone camera (MP4 or MOV).';
    if (!videoMimeOf(blob)) return 'This file does not say what kind of video it is' + (blob.name ? ' (' + blob.name + ')' : '') + '. Pick an MP4 or MOV clip (record it with the phone camera).';
    return '';
  }
  /* Pass 19 (L7): the video's type. The file's own when it is on the server's list; an EMPTY type (some Android pickers, files from a
   * computer) is sniffed from the name's extension; nothing to go on -> '' and the clip is refused (before: it was sent as video/mp4). */
  const EXT_MIME = { mp4: 'video/mp4', mov: 'video/quicktime', qt: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp', '3gpp': 'video/3gpp', m4v: 'video/x-m4v' };
  function videoMimeOf(blob) {
    const t = String((blob && blob.type) || '').toLowerCase();
    if (t) return VIDEO_MIMES.indexOf(t) >= 0 ? t : '';
    const m = /\.([a-z0-9]+)$/i.exec(String((blob && blob.name) || ''));
    return m ? EXT_MIME[m[1].toLowerCase()] || '' : '';
  }
  // the record's type: settled at enqueue (payload.mime); a pass-18 record without it is sniffed now
  const videoMime = r => { const p = (r.event && r.event.payload) || {}; return VIDEO_MIMES.indexOf(p.mime) >= 0 ? p.mime : videoMimeOf(r.blob); };

  function b64(blob) {
    return new Promise((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(',')[1] || '');
      r.onerror = () => fail(r.error);
      r.readAsDataURL(blob);
    });
  }
  // pass 18 (M7): the part's SHA-256 as hex; '' where the browser has no SubtleCrypto (not a secure page): the server then checks length only
  async function sha256(blob) {
    if (!(self.crypto && crypto.subtle && blob.arrayBuffer)) return '';
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    return Array.from(h, x => x.toString(16).padStart(2, '0')).join('');
  }

  async function photoArgs(rec) {
    if (rec.blob.size > PHOTO_MAX_BYTES) throw new Error('photo over 2 MB after downscale');
    const ev = rec.event, p = ev.payload || {};
    return Object.assign({ event_id: ev.event_id, visit_id: ev.visit_id || '', property_id: ev.property_id || '', image_b64: await b64(rec.blob),
      mime: rec.blob.type || 'image/jpeg', caption: p.caption || '', taken_at: ev.device_at, lat: ev.lat, lng: ev.lng, accuracy: ev.accuracy_m },
      p.crew_visible !== undefined ? { crew_visible: p.crew_visible } : {});   // pass 17: the office's crew-visible toggle (uploadPhoto = uploadMedia alias)
  }

  // "couldn't send" (pass 18, M19): the reason the server gave, kept on the item; Sync lists it with Delete / Send again
  const couldnt = e => "Couldn't send: " + WWHApi.errText(e) + (e && e.code ? ' (' + e.code + ')' : '');
  const reject = async (r, msg) => { r.tries++; r.state = 'rejected'; r.error = msg; await put(r); if (r.event.type === 'video') upEmit(r, null, 'rejected', msg); };

  /* ---------- video in parts (pass 17; pass 18: begin, sha256, the server's received / missing) ---------- */
  const upKey = r => 'up:' + r.event.event_id;
  const parts = blob => Math.max(1, Math.ceil(blob.size / CHUNK_BYTES));
  function upEmit(r, up, state, error) {
    const ev = r.event, total = up ? up.total : parts(r.blob), sent = up ? up.next : 0;
    window.dispatchEvent(new CustomEvent('wwh:upload', { detail: { seq: r.seq, event_id: ev.event_id, visit_id: ev.visit_id || '', property_id: ev.property_id || '',
      sent: state === 'done' ? total : sent, total, bytes: r.blob ? r.blob.size : 0, state, error: error || '' } }));
  }
  /** Video records still in the queue with how far they got: [{seq, event_id, visit_id, property_id, bytes, sent, total, state, error}]. */
  async function uploads() {
    const items = (await all().catch(() => [])).filter(r => r.owner === user && r.event.type === 'video');
    const out = [];
    for (const r of items) { const up = (await kvGet(upKey(r)).catch(() => null)) || null;
      out.push({ seq: r.seq, event_id: r.event.event_id, visit_id: r.event.visit_id || '', property_id: r.event.property_id || '', bytes: r.blob ? r.blob.size : 0,
        sent: up ? up.next : 0, total: up ? up.total : parts(r.blob || { size: 0 }), state: r.state === 'rejected' ? 'rejected' : 'waiting', error: r.error || '' }); }
    return out;
  }
  // The server's word on which parts it holds: next = the first missing one (all there: total). A reply without the lists moves on by one.
  function reconcile(up, data, justSent) {
    if (data && Array.isArray(data.received)) up.received = data.received.map(Number).filter(n => n >= 0 && n < up.total);
    if (data && Array.isArray(data.missing)) { const m = data.missing.map(Number).filter(n => n >= 0 && n < up.total); up.next = m.length ? Math.min.apply(null, m) : up.total; }
    else if (justSent !== undefined) up.next = Math.max(up.next, justSent + 1);
  }
  const mediaArgs = (r, up) => { const ev = r.event; return { kind: 'Video', mime: videoMime(r), bytes: r.blob.size, total: up.total, visit_id: ev.visit_id || '', property_id: ev.property_id || '', event_id: ev.event_id }; };
  /**
   * One step of a video: begin, or one part, or Finish. Resolves 'more' (call again), 'done' (cleared or parked) or 'stop' (the signed-in
   * person changed: leave it for its owner). A failure worth trying again later throws (the media line backs off; events still go).
   */
  async function videoStep(r, pin) {
    const bad = videoProblem(r.blob);
    if (bad) { await reject(r, bad); return 'done'; }
    let up = await kvGet(upKey(r));
    if (!up || up.total !== parts(r.blob) || !up.begun) {   // a pass-17 record (no begin) starts again: the server now refuses parts before begin
      up = { upload_id: '', begin_op: WWHApi.uuid(), begun: false, next: 0, total: parts(r.blob), received: [], restarts: up && up.restarts ? up.restarts : 0 };
      await kvSet(upKey(r), up);
    }
    const restart = async why => {
      if ((up.restarts || 0) + 1 > MAX_RESTARTS) { await kvDel(upKey(r)); await reject(r, couldnt({ code: 'upload_expired', message: 'the server kept losing the parts; record it again or send it from a computer' })); return 'done'; }
      await kvSet(upKey(r), { upload_id: '', begin_op: WWHApi.uuid(), begun: false, next: 0, total: up.total, received: [], restarts: (up.restarts || 0) + 1 });
      upEmit(r, null, 'retry', why);
      return 'more';
    };
    const failed = async (e, step) => {
      if (e.code === 'auth_changed') return 'stop';
      if (step !== 'begin' && (RESTART_CODES[e.code] || e.code === 'not_found')) return restart('the server lost the earlier parts; starting the video again');
      if (FINAL_CODES[e.code]) { await reject(r, couldnt(e)); await kvDel(upKey(r)); return 'done'; }
      upEmit(r, up, 'retry', WWHApi.errText(e));
      const x = new Error(WWHApi.errText(e)); x.code = e.code; throw x;
    };
    if (!up.begun) {
      const b = await WWHApi.call('beginMediaUpload', mediaArgs(r, up), { opId: up.begin_op, authGen: pin.gen });
      if (!b.ok) return failed(b.error, 'begin');
      // pass 19 (M20): a begin for a clip the server already filed (the Finish reply was lost, the app reopened) answers the finished media
      // ({media_id, url, already}) and no upload_id: that clip is done, not a bad answer
      if (b.data && !b.data.upload_id && b.data.media_id) { await del([r.seq]); await kvDel(upKey(r)); upEmit(r, up, 'done'); return 'done'; }
      if (!b.data || !b.data.upload_id) return failed({ code: 'bad_response', message: 'no upload_id from beginMediaUpload' }, 'begin');
      Object.assign(up, { upload_id: String(b.data.upload_id), begun: true, began_at: new Date().toISOString(), expires_at: b.data.expires_at || '' });
      reconcile(up, b.data);   // a begin repeated for the same event may report parts the server already has
      await kvSet(upKey(r), up);
      return 'more';
    }
    if (up.next < up.total) {
      const i = up.next, piece = r.blob.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
      upEmit(r, up, 'sending');
      const args = { upload_id: up.upload_id, index: i, total: up.total, data: await b64(piece) }, sum = await sha256(piece);
      if (sum) args.sha256 = sum;
      const res = await WWHApi.call('uploadMediaChunk', args, { authGen: pin.gen });
      if (!res.ok) return failed(res.error, 'chunk');
      reconcile(up, res.data, i);
      if (up.next === i) { up.same = (up.same || 0) + 1; if (up.same > 3) { up.same = 0; await kvSet(upKey(r), up); return failed({ code: 'chunk_refused', message: 'the server did not keep part ' + (i + 1) }, 'chunk'); } } else up.same = 0;
      await kvSet(upKey(r), up);
      return 'more';
    }
    upEmit(r, up, 'sending');
    const ev = r.event, p = ev.payload || {};
    // pass 18 (H1): total goes with Finish, so a server that lost its cached copy of the upload still knows how many parts make the clip
    const fin = await WWHApi.call('uploadMediaFinish', Object.assign({ upload_id: up.upload_id, event_id: ev.event_id, kind: 'Video', total: up.total, visit_id: ev.visit_id || '', property_id: ev.property_id || '',
      mime: videoMime(r), bytes: r.blob.size, text: p.caption || '', taken_at: ev.device_at, lat: ev.lat, lng: ev.lng, accuracy: ev.accuracy_m },
      p.duration_s ? { duration_s: p.duration_s } : {}, p.crew_visible !== undefined ? { crew_visible: p.crew_visible } : {}), { authGen: pin.gen });
    if (fin.ok) { await del([r.seq]); await kvDel(upKey(r)); upEmit(r, up, 'done'); return 'done'; }
    if (fin.error.code === 'missing_chunks' && Array.isArray(fin.error.missing) && fin.error.missing.length) {
      reconcile(up, { missing: fin.error.missing }); await kvSet(upKey(r), up);
      upEmit(r, up, 'retry', 'some parts did not arrive; sending them again'); throw new Error('missing parts ' + fin.error.missing.join(','));
    }
    return failed(fin.error, 'finish');
  }

  /** One photo item. Success (new or already stored) clears it; a final refusal parks it; anything else throws to back off. */
  async function sendPhoto(r, pin) {
    let args;
    try { args = await photoArgs(r); } catch (e) { await reject(r, e.message); return 'done'; }
    const res = await WWHApi.call('uploadPhoto', args, { authGen: pin.gen });
    // pass 25: the stored photo's Media id, for whoever waits on this event (a checklist photo answer swaps its event_id for it)
    if (res.ok) { await del([r.seq]); if (res.data && res.data.media_id) window.dispatchEvent(new CustomEvent('wwh:photo', { detail: { event_id: r.event.event_id, visit_id: r.event.visit_id || '', media_id: res.data.media_id } })); return 'done'; }
    if (res.error.code === 'auth_changed') return 'stop';
    if (FINAL_CODES[res.error.code]) { await reject(r, couldnt(res.error)); return 'done'; }
    throw new Error(WWHApi.errText(res.error));
  }

  // pass 18 (M18): an event waits for media only when it names it
  function waitsFor(r, pendingMedia) {
    const p = (r.event && r.event.payload) || {}, ids = [].concat(p.media_event_ids || [], p.media_event_id ? [p.media_event_id] : []);
    return ids.some(id => pendingMedia.has(String(id).toLowerCase()));
  }

  function schedule() {
    clearTimeout(timer);
    const ms = BACKOFF[Math.min(attempt, BACKOFF.length - 1)];
    attempt++;
    st.nextRetryAt = Date.now() + ms;
    timer = setTimeout(flush, ms);
  }
  function scheduleMedia() {
    clearTimeout(mtimer);
    const ms = BACKOFF[Math.min(mediaAttempt, BACKOFF.length - 1)];
    mediaAttempt++;
    st.nextRetryAt = st.nextRetryAt ? Math.min(st.nextRetryAt, Date.now() + ms) : Date.now() + ms;
    mtimer = setTimeout(flush, ms);
  }

  /* Pass 19 (M18): two lines that run side by side. The events line posts every waiting event at once, even while a video part or a
   * photo is in flight (before: one loop, so an event tapped during a 60 s part waited behind it). The media line sends one step at a time
   * and, between steps, lets the events go first (it waits for the events line when events are waiting). Each line is pinned to the person
   * and identity generation it started under (H9) and stops at the first change. A flush asked for while a line runs makes it go round once
   * more when it ends, so nothing enqueued in between is left until the next trigger. */
  let evRun = null, mdRun = null, evAgain = false, mdAgain = false, evFailed = false;
  const pinNow = () => ({ user, gen: WWHApi.authGen(), who: WWHApi.principal() });
  const stillFor = pin => user === pin.user && WWHApi.authGen() === pin.gen && WWHApi.principal() === pin.who;
  async function split(owner) {
    const items = (await all()).filter(r => r.owner === owner && r.state !== 'rejected').sort((a, b) => a.seq - b.seq);
    const media = items.filter(r => r.blob), pendingMedia = new Set(media.map(r => String(r.event.event_id).toLowerCase()));
    return { media, events: items.filter(r => !r.blob && !waitsFor(r, pendingMedia)) };
  }
  function flush() {
    if (!user) return Promise.resolve();
    if (!navigator.onLine) { emit(); return Promise.resolve(); }
    return Promise.all([flushEvents(), flushMedia()]).then(() => {});
  }
  function flushEvents() {
    if (evRun) { evAgain = true; return evRun; }
    if (!user || !navigator.onLine) return Promise.resolve();
    clearTimeout(timer); st.nextRetryAt = 0; evFailed = false;
    const pin = pinNow();
    evRun = (async () => {
      emit();
      let dupes = 0;
      try {
        for (;;) {
          if (!stillFor(pin)) break;
          const { events } = await split(pin.user);
          if (!events.length) { attempt = 0; break; }
          const batch = events.slice(0, BATCH);
          const res = await WWHApi.call('postEvents', { events: batch.map(r => r.event) }, { authGen: pin.gen });
          if (!res.ok) {
            if (res.error.code === 'auth_changed') break;
            // pass 18 (M19): a refusal that will not change (bad request, person inactive or unknown): park the batch, visibly, no retry loop
            if (FINAL_CODES[res.error.code]) { for (const r of batch) await reject(r, couldnt(res.error)); st.lastError = couldnt(res.error); continue; }
            throw new Error(WWHApi.errText(res.error));
          }
          // duplicate_op: the server saw this opId long ago and confirms nothing. Resend under a new opId
          // (call() makes one); event_id dedupes on the server, so nothing is stored twice.
          if (res.data && res.data.duplicate_op) { if (++dupes > 2) throw new Error('server keeps replaying an old op'); continue; }
          const acc = new Set(((res.data && res.data.accepted) || []).map(x => String(x).toLowerCase())), rej = {};
          ((res.data && res.data.rejected) || []).forEach(x => { rej[String(x.event_id).toLowerCase()] = x.error || x.code; });
          await del(batch.filter(r => acc.has(r.event.event_id.toLowerCase())).map(r => r.seq));
          for (const r of batch) {
            const id = r.event.event_id.toLowerCase();
            if (!acc.has(id)) await reject(r, rej[id] || 'not accepted by server');
          }
          attempt = 0; st.lastOk = new Date().toISOString(); st.lastError = '';
        }
      } catch (e) {
        st.lastError = e.message; evFailed = true; schedule();
      }
    })().finally(() => {
      evRun = null; emit();
      if (evAgain) { evAgain = false; if (!evFailed) flushEvents(); }
      else if (!evFailed && !mdRun) flushMedia();   // media that waited for these events (or that the events named) goes now
    });
    return evRun;
  }
  function flushMedia() {
    if (mdRun) { mdAgain = true; return mdRun; }
    if (!user || !navigator.onLine) return Promise.resolve();
    const pin = pinNow();
    mdRun = (async () => {
      emit();
      try {
        for (;;) {
          if (!stillFor(pin)) break;
          const { events, media } = await split(pin.user);
          if (events.length) {   // events go first, between every media step
            await flushEvents();
            if (evFailed) break;   // the events line backs off; media waits for the same retry (as before)
            continue;
          }
          const m = media[0];
          if (!m) break;
          try {
            const step = await (m.event.type === 'video' ? videoStep(m, pin) : sendPhoto(m, pin));
            if (step === 'stop') break;
            if (step === 'done') { mediaAttempt = 0; st.lastOk = new Date().toISOString(); st.lastError = ''; }
          } catch (e) {
            st.lastError = e.message; scheduleMedia(); break;   // this upload waits; events keep going
          }
        }
      } catch (e) {
        st.lastError = e.message; scheduleMedia();
      }
    })().finally(() => { mdRun = null; emit(); if (mdAgain) { mdAgain = false; flushMedia(); } });
    return mdRun;
  }

  /** Rejected events stay until someone taps Retry (they are not resent automatically). */
  async function retryAll() {
    const items = await all();
    for (const r of items) if (r.owner === user && r.state === 'rejected') { r.state = 'waiting'; await put(r); }
    attempt = 0; mediaAttempt = 0; return flush();
  }

  async function drop(seq) { const r = (await all()).find(x => x.seq === seq); await del([seq]); if (r && r.event.type === 'video') await kvDel(upKey(r)).catch(() => {}); emit(); }

  function setUser(email) { user = String(email || '').toLowerCase(); emit(); if (user) flush(); }

  window.addEventListener('online', () => { attempt = 0; mediaAttempt = 0; flush(); });
  window.addEventListener('offline', emit);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });

  window.WWHQueue = { enqueue, flush, retryAll, drop, list: all, kvGet, kvSet, kvDel, setUser, status: () => Object.assign({}, st), emit, uploads,
    user: () => user, videoProblem, CHUNK_BYTES, VIDEO_MAX_BYTES, VIDEO_MIMES, FINAL_CODES };
})();

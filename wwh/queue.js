/* queue.js — IndexedDB event queue (spec 6). Every tap is written here first; a sender posts the queue
 * in order via postEvents, 25 per batch, and clears only ids the server accepted. A photo item goes alone
 * through uploadPhoto (server saves it to Drive and writes the photo event itself; dedupes on event_id).
 * A failed photo upload holds the queue behind it, so later taps still reach the server in order.
 * Pass 17 (contract 2): a video item (event type 'video') also travels alone, in parts: the clip stays in IndexedDB as one Blob and is
 * sent slice by slice (CHUNK_BYTES = exactly 4,194,304 bytes each, the last shorter) through uploadMediaChunk {upload_id, index, total, data}, in order,
 * then uploadMediaFinish {upload_id, event_id, kind:'Video', ...} files it. Progress ({upload_id, next, total}) is kept in the kv store,
 * so a dead signal or a closed app resumes at the next part, never from the start; a server that lost the parts (expired after 1 h)
 * makes it start again under a new upload_id; missing_chunks (error.missing[]) goes back to the first missing piece. Progress goes out as window event 'wwh:upload' {seq, event_id, visit_id, property_id,
 * sent, total, bytes, state: 'sending' | 'done' | 'retry' | 'rejected', error}.
 * Status goes out as window event 'wwh:sync' with {waiting, rejected, other, sending, online, lastError, lastOk, nextRetryAt}. */
(function () {
  'use strict';
  const BATCH = 25, BACKOFF = [5e3, 30e3, 120e3, 600e3], PHOTO_MAX_BYTES = 2 * 1024 * 1024;   // server cap, after decode
  // pass 17 (Builder S): pieces of exactly 4,194,304 bytes (every piece but the last a multiple of 256 KiB), at most 15 = 60 MB a clip
  const CHUNK_BYTES = 4194304, VIDEO_MAX_BYTES = 60 * 1024 * 1024;
  const RESTART_CODES = { upload_expired: 1 };
  // Server answers that will not change on a resend: park the item as rejected instead of retrying forever.
  const FINAL_CODES = { validation: 1, too_large: 1, forbidden: 1, not_found: 1, use_uploadPhoto: 1, unknown_fn: 1 };
  let dbp = null, sending = false, attempt = 0, timer = null, user = '';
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
      other: items.length - mine.length, sending, online: navigator.onLine });
    window.dispatchEvent(new CustomEvent('wwh:sync', { detail: Object.assign({}, st) }));
  }

  /** Writes the event (and optional photo blob) to IndexedDB, then nudges the sender. */
  async function enqueue(event, blob) {
    const ev = Object.assign({ event_id: WWHApi.uuid(), device_at: new Date().toISOString() }, event);
    await put({ event: ev, blob: blob || null, owner: user, state: 'waiting', tries: 0, error: '', added_at: Date.now() });
    emit(); setTimeout(flush, 0);
    return ev;
  }

  function b64(blob) {
    return new Promise((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(',')[1] || '');
      r.onerror = () => fail(r.error);
      r.readAsDataURL(blob);
    });
  }

  async function photoArgs(rec) {
    if (rec.blob.size > PHOTO_MAX_BYTES) throw new Error('photo over 2 MB after downscale');
    const ev = rec.event, p = ev.payload || {};
    return Object.assign({ event_id: ev.event_id, visit_id: ev.visit_id || '', property_id: ev.property_id || '', image_b64: await b64(rec.blob),
      mime: rec.blob.type || 'image/jpeg', caption: p.caption || '', taken_at: ev.device_at, lat: ev.lat, lng: ev.lng, accuracy: ev.accuracy_m },
      p.crew_visible !== undefined ? { crew_visible: p.crew_visible } : {});   // pass 17: the office's crew-visible toggle (uploadPhoto = uploadMedia alias)
  }

  const reject = async (r, msg) => { r.tries++; r.state = 'rejected'; r.error = msg; await put(r); if (r.event.type === 'video') upEmit(r, null, 'rejected', msg); };

  /* ---------- pass 17: video in parts ---------- */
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
  /** One video item: the parts from where it stopped, then Finish. Success clears it; a final refusal parks it; anything else throws (backoff). */
  async function sendVideo(r) {
    if (!r.blob || r.blob.size > VIDEO_MAX_BYTES) { await reject(r, 'video over 60 MB: trim the clip'); return; }
    let up = await kvGet(upKey(r));
    if (!up || up.total !== parts(r.blob)) { up = { upload_id: WWHApi.uuid(), next: 0, total: parts(r.blob) }; await kvSet(upKey(r), up); }
    const restart = async why => { await kvDel(upKey(r)); upEmit(r, null, 'retry', why); throw new Error(why); };
    for (let i = up.next; i < up.total; i++) {
      upEmit(r, up, 'sending');
      const res = await WWHApi.call('uploadMediaChunk', { upload_id: up.upload_id, index: i, total: up.total, data: await b64(r.blob.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)) });
      if (!res.ok) {
        if (RESTART_CODES[res.error.code]) return restart('the server lost the earlier parts; starting the video again');
        if (FINAL_CODES[res.error.code]) { await reject(r, WWHApi.errText(res.error)); await kvDel(upKey(r)); return; }
        upEmit(r, up, 'retry', WWHApi.errText(res.error));
        throw new Error(WWHApi.errText(res.error));
      }
      up.next = i + 1; await kvSet(upKey(r), up);
    }
    upEmit(r, up, 'sending');
    const ev = r.event, p = ev.payload || {};
    const fin = await WWHApi.call('uploadMediaFinish', Object.assign({ upload_id: up.upload_id, event_id: ev.event_id, kind: 'Video', visit_id: ev.visit_id || '', property_id: ev.property_id || '',
      mime: r.blob.type || 'video/mp4', bytes: r.blob.size, text: p.caption || '', taken_at: ev.device_at, lat: ev.lat, lng: ev.lng, accuracy: ev.accuracy_m },
      p.duration_s ? { duration_s: p.duration_s } : {}, p.crew_visible !== undefined ? { crew_visible: p.crew_visible } : {}));
    if (fin.ok) { await del([r.seq]); await kvDel(upKey(r)); upEmit(r, up, 'done'); return; }
    if (RESTART_CODES[fin.error.code]) return restart('the server lost the parts; starting the video again');
    if (fin.error.code === 'missing_chunks' && Array.isArray(fin.error.missing) && fin.error.missing.length) {
      up.next = Math.min.apply(null, fin.error.missing.map(Number)); await kvSet(upKey(r), up);
      upEmit(r, up, 'retry', 'some parts did not arrive; sending them again'); throw new Error('missing parts ' + fin.error.missing.join(','));
    }
    if (FINAL_CODES[fin.error.code]) { await reject(r, WWHApi.errText(fin.error)); await kvDel(upKey(r)); return; }
    upEmit(r, up, 'retry', WWHApi.errText(fin.error));
    throw new Error(WWHApi.errText(fin.error));
  }

  /** One photo item. Success (new or already stored) clears it; a final refusal parks it; anything else throws to back off. */
  async function sendPhoto(r) {
    let args;
    try { args = await photoArgs(r); } catch (e) { await reject(r, e.message); return; }
    const res = await WWHApi.call('uploadPhoto', args);
    if (res.ok) { await del([r.seq]); return; }
    if (FINAL_CODES[res.error.code]) { await reject(r, WWHApi.errText(res.error)); return; }
    throw new Error(WWHApi.errText(res.error));
  }

  // In order; stop a batch at 25 events or before a photo; a photo travels alone (uploadPhoto).
  function pick(items) {
    if (items[0].blob) return [items[0]];
    const out = [];
    for (const r of items) { if (r.blob || out.length === BATCH) break; out.push(r); }
    return out;
  }

  function schedule() {
    clearTimeout(timer);
    const ms = BACKOFF[Math.min(attempt, BACKOFF.length - 1)];
    attempt++;
    st.nextRetryAt = Date.now() + ms;
    timer = setTimeout(flush, ms);
  }

  async function flush() {
    if (sending || !user) return;
    if (!navigator.onLine) { emit(); return; }
    sending = true; clearTimeout(timer); st.nextRetryAt = 0; emit();
    let dupes = 0;
    try {
      for (;;) {
        const items = (await all()).filter(r => r.owner === user && r.state !== 'rejected').sort((a, b) => a.seq - b.seq);
        if (!items.length) { attempt = 0; break; }
        const batch = pick(items);
        if (batch[0].blob) { await (batch[0].event.type === 'video' ? sendVideo(batch[0]) : sendPhoto(batch[0])); attempt = 0; st.lastOk = new Date().toISOString(); st.lastError = ''; continue; }
        const res = await WWHApi.call('postEvents', { events: batch.map(r => r.event) });
        if (!res.ok) throw new Error(WWHApi.errText(res.error));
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
      st.lastError = e.message; schedule();
    } finally {
      sending = false; emit();
    }
  }

  /** Rejected events stay until someone taps Retry (they are not resent automatically). */
  async function retryAll() {
    const items = await all();
    for (const r of items) if (r.owner === user && r.state === 'rejected') { r.state = 'waiting'; await put(r); }
    attempt = 0; return flush();
  }

  async function drop(seq) { const r = (await all()).find(x => x.seq === seq); await del([seq]); if (r && r.event.type === 'video') await kvDel(upKey(r)).catch(() => {}); emit(); }

  function setUser(email) { user = String(email || '').toLowerCase(); emit(); if (user) flush(); }

  window.addEventListener('online', () => { attempt = 0; flush(); });
  window.addEventListener('offline', emit);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });

  window.WWHQueue = { enqueue, flush, retryAll, drop, list: all, kvGet, kvSet, kvDel, setUser, status: () => Object.assign({}, st), emit, uploads,
    CHUNK_BYTES, VIDEO_MAX_BYTES };
})();

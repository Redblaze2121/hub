/* queue.js — IndexedDB event queue (spec 6). Every tap is written here first; a sender posts the queue
 * in order via postEvents, 25 per batch, and clears only ids the server accepted. A photo item goes alone
 * through uploadPhoto (server saves it to Drive and writes the photo event itself; dedupes on event_id).
 * A failed photo upload holds the queue behind it, so later taps still reach the server in order.
 * Status goes out as window event 'wwh:sync' with {waiting, rejected, other, sending, online, lastError, lastOk, nextRetryAt}. */
(function () {
  'use strict';
  const BATCH = 25, BACKOFF = [5e3, 30e3, 120e3, 600e3], PHOTO_MAX_BYTES = 2 * 1024 * 1024;   // server cap, after decode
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
    return { event_id: ev.event_id, visit_id: ev.visit_id || '', property_id: ev.property_id || '', image_b64: await b64(rec.blob),
      mime: rec.blob.type || 'image/jpeg', caption: p.caption || '', taken_at: ev.device_at, lat: ev.lat, lng: ev.lng, accuracy: ev.accuracy_m };
  }

  const reject = async (r, msg) => { r.tries++; r.state = 'rejected'; r.error = msg; await put(r); };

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
        if (batch[0].blob) { await sendPhoto(batch[0]); attempt = 0; st.lastOk = new Date().toISOString(); st.lastError = ''; continue; }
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

  async function drop(seq) { await del([seq]); emit(); }

  function setUser(email) { user = String(email || '').toLowerCase(); emit(); if (user) flush(); }

  window.addEventListener('online', () => { attempt = 0; flush(); });
  window.addEventListener('offline', emit);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });

  window.WWHQueue = { enqueue, flush, retryAll, drop, list: all, kvGet, kvSet, kvDel, setUser, status: () => Object.assign({}, st), emit };
})();

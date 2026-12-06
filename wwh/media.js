/* media.js — pass 17 (BUILD_BRIEF_PASS17): photos, videos and notes shared with the crew.
 *   U.mediaGallery(list, opts)   "Photos & notes for this property": thumbnails (tap = the full photo or the video in a new tab, from Drive),
 *                                videos with a ▶ badge, notes as text, each captioned "From site visit Dec 3 · Justin". list = property_media
 *                                (contract 1: getToday stops, getVisit, getProperty; crew_visible rows, newest first, 20 at most). With
 *                                opts.total above the list, "Show all N" asks getPropertyMedia once (on the tap, never on the screen open).
 *   U.mediaCount(list)           "3 photos · 1 video · 1 note" (the crew Route stop badge).
 *   U.videoPanel(panel, refs, …) pick or record a clip -> the queue (queue.js sends it in parts: uploadMediaChunk ... uploadMediaFinish);
 *                                a 60 MB guard ("trim the clip"), an optional caption, the crew-visible toggle for the office.
 *   U.uploadBar(match)           a progress bar per video still in the queue for this visit / property (waiting for signal, part 2 of 5, …).
 *   U.crewVisibleBox(id, on)     the "Crew can see this" checkbox (office photo / video / note).
 * Drive links open for the crew because the server shares crew-visible files view-only with the active employees (contract 1); a thumbnail
 * that does not load (signed out of Google, third-party cookies blocked) falls back to a plain tile that still opens the file. */
(function () {
  'use strict';
  const U = window.WWHApp, { el, btn, toast } = U;
  const fmtDay = iso => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  const mb = b => (Number(b) / 1048576).toFixed(Number(b) >= 10485760 ? 0 : 1) + ' MB';
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  /** Pass 18 (L8): "m:ss" from seconds, rounded once (59.6 s is 1:00, never 0:60); '' when unknown. */
  const fmtDur = s => { const t = Math.round(Number(s)); if (!(t >= 0) || s === '' || s === null || s === undefined) return ''; return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };

  /** "From site visit Dec 3 · Justin" for a site visit; "Dec 3 · Mow, edge, blow · Test Crew" for anything else. */
  function captionOf(m) {
    const site = m.visit_kind === 'SiteVisit' || /^site visit/i.test(m.visit_title || '');
    const title = U.cleanTitle ? U.cleanTitle(m.visit_title) : m.visit_title;
    const day = m.visit_date ? fmtDay(m.visit_date + 'T12:00:00') : fmtDay(m.taken_at);
    return (site ? ['From site visit ' + day, m.by_name] : [day, title, m.by_name]).filter(Boolean).join(' · ');
  }
  function mediaCount(list) {
    const n = k => (list || []).filter(m => m.kind === k).length, out = [];
    if (n('Photo')) out.push(plural(n('Photo'), 'photo'));
    if (n('Video')) out.push(plural(n('Video'), 'video'));
    if (n('Note')) out.push(plural(n('Note'), 'note'));
    return out.join(' · ');
  }

  function tile(m) {
    const cap = captionOf(m), what = m.kind === 'Video' ? 'video' : 'photo', label = 'Open ' + what + (m.text ? ': ' + m.text : '') + ' (' + cap + ')';
    const ph = () => el('span', { class: 'mtile-ph', 'aria-hidden': 'true' }, m.kind === 'Video' ? 'Video' : 'Photo');
    const img = m.thumb_url ? el('img', { src: m.thumb_url, alt: '', loading: 'lazy', decoding: 'async', width: '400', height: '300', referrerpolicy: 'no-referrer',
      onerror: e => { e.currentTarget.replaceWith(ph()); } }) : ph();
    const pic = m.url ? el('a', { class: 'mtile-pic', href: m.url, target: '_blank', rel: 'noopener', 'aria-label': label }, img,
      m.kind === 'Video' ? el('span', { class: 'mplay', 'aria-hidden': 'true' }, '▶') : null,
      m.kind === 'Video' && fmtDur(m.duration_s) ? el('span', { class: 'mdur', 'aria-hidden': 'true' }, fmtDur(m.duration_s)) : null)
      : el('span', { class: 'mtile-pic' }, img, el('span', { class: 'mtile-wait' }, 'Uploading…'));
    return el('li', { class: 'mtile' + (m.kind === 'Video' ? ' mtile-video' : ''), 'data-media': m.media_id || '', 'data-kind': m.kind },
      pic, m.text ? el('span', { class: 'mtile-t' }, m.text) : null, el('span', { class: 'mtile-c muted' }, cap),
      m.crew_visible === false ? el('span', { class: 'chip chip-planned' }, 'Office only') : null);
  }
  function noteRow(m) {
    return el('li', { class: 'mnote', 'data-media': m.media_id || '', 'data-kind': 'Note' }, el('p', { class: 'mnote-t' }, m.text || ''),
      el('span', { class: 'muted small' }, captionOf(m)), m.crew_visible === false ? el('span', { class: 'chip chip-planned' }, 'Office only') : null);
  }

  /**
   * opts: {id, title, total, propertyId, empty (text, or null to draw nothing when empty), crew}. Pictures first (newest first, as sent),
   * then the notes.
   */
  function mediaGallery(list, opts) {
    opts = opts || {};
    list = list || [];
    const id = opts.id || 'gallery', box = el('section', { class: 'gallery', id, 'aria-labelledby': id + '-h' });
    const draw = (rows, total) => {
      const pics = rows.filter(m => m.kind === 'Photo' || m.kind === 'Video'), notes = rows.filter(m => m.kind === 'Note');
      const more = total > rows.length && opts.propertyId ? btn('Show all ' + total, async e => {
        const b = e.currentTarget; b.disabled = true;
        // pass 18 (L6): the office galleries ask for every row (all:true keeps the office-only ones); the crew's never does
        const r = await U.A.fetchFor('getPropertyMedia', Object.assign({ property_id: opts.propertyId }, opts.crew || (U.crewUi && U.crewUi()) ? {} : { all: true }));
        b.disabled = false;
        if (!r.ok) return toast(U.errMsg(r.error));
        const all = r.data.items || r.data.media || [];   // Builder S: {items, total}
        draw(all, all.length);
      }, 'btn-ghost btn-sm', { id: id + '-all' }) : null;
      box.replaceChildren(...[el('h2', { id: id + '-h' }, opts.title || 'Photos & notes for this property'),
        rows.length ? el('p', { class: 'muted small', id: id + '-count' }, mediaCount(rows) + (total > rows.length ? ' (newest ' + rows.length + ' of ' + total + ')' : '')) : null,
        pics.length ? el('ul', { class: 'mgrid', id: id + '-grid' }, pics.map(tile)) : null,
        notes.length ? el('ul', { class: 'plain mnotes', id: id + '-notes' }, notes.map(noteRow)) : null,
        rows.length ? null : el('p', { class: 'muted', id: id + '-none' }, opts.empty || 'No photos or notes for this property yet.'), more].filter(Boolean));
    };
    if (!list.length && opts.empty === null) return null;
    draw(list, Number(opts.total) || list.length);
    return box;
  }

  /** The crew-visible checkbox (office uploads and notes). */
  function crewVisibleBox(id, on) {
    const cb = el('input', { type: 'checkbox', id, checked: on || false });
    return { input: cb, node: el('label', { class: 'check-mini crewvis', for: id }, cb, el('span', {}, 'Crew can see this (on their Job screen)')) };
  }

  /* ---------- video: pick or record -> the queue ---------- */
  // Duration from the file's own metadata (blank when the browser cannot read it within 4 s).
  function durationOf(file) {
    return new Promise(ok => {
      const v = document.createElement('video'), u = URL.createObjectURL(file), end = d => { URL.revokeObjectURL(u); ok(d); };
      const t = setTimeout(() => end(''), 4000);
      v.preload = 'metadata'; v.muted = true;
      v.onloadedmetadata = () => { clearTimeout(t); end(isFinite(v.duration) ? Math.round(v.duration) : ''); };
      v.onerror = () => { clearTimeout(t); end(''); };
      v.src = u;
    });
  }
  /**
   * opts: {crew (record with the camera; ask for GPS), crewVisible (office: show the toggle, its default), idp (id prefix)}. done() runs
   * once the clip is in the queue (it uploads in the background; U.uploadBar shows how far).
   */
  function videoPanel(panel, refs, done, cancel, opts) {
    opts = opts || {};
    const p = opts.idp || 'vid', max = U.Q.VIDEO_MAX_BYTES || 60 * 1048576;
    let file = null, dur = '';
    const prev = el('div', { class: 'preview', id: p + '-prev', 'aria-live': 'polite' });
    const cap = el('input', { id: p + '-cap', type: 'text', maxlength: '300', placeholder: 'Optional' });
    const vis = opts.crewVisible === undefined ? null : crewVisibleBox(p + '-crew', opts.crewVisible);
    const save = btn('Save video', async () => {
      if (!file) return;
      save.disabled = true;
      // pass 19 (L7): no guessed type here; the queue settles it from the file (its type, else its name's extension) or refuses the clip
      const payload = Object.assign({ caption: cap.value.trim() }, dur ? { duration_s: dur } : {}, vis ? { crew_visible: vis.input.checked } : {});
      try {
        // pass 19 (H9): null = the signed-in account changed while the GPS was read; the clip is not queued (the toast says tap again)
        if (!(await U.tap('video', Object.assign({}, refs, { payload }), { askGps: !!opts.crew, blob: file }))) { save.disabled = false; return; }
      } catch (e) {
        // pass 18 (L7): the phone could not keep the clip (IndexedDB blocked / full) or the server would refuse its type: say so, keep the sheet
        save.disabled = false;
        prev.replaceChildren(el('p', { class: 'error', role: 'alert', id: p + '-err' }, 'Video not saved: ' + e.message));
        return;
      }
      toast(navigator.onLine ? 'Video saved; it uploads in the background' : 'Video saved on this phone; it uploads when you have signal');
      done();
    }, 'btn-primary', { id: p + '-save', disabled: true });
    const input = el('input', Object.assign({ id: p + '-file', type: 'file', accept: 'video/*', class: opts.crew ? 'visually-hidden' : '', onchange: async e => {
      const f = e.target.files && e.target.files[0];
      file = null; save.disabled = true;
      if (!f) return;
      if (f.size > max) {
        prev.replaceChildren(el('p', { class: 'error', role: 'alert', id: p + '-big' }, 'This clip is ' + mb(f.size) + '. The limit is ' + mb(max) + ': trim the clip (in the phone\'s Photos app: Edit, then drag the ends) and pick it again.'));
        return;
      }
      // pass 18 (L7): only the video types the server files (MP4, MOV, WebM, 3GP, M4V); an empty file is refused here, not after the upload
      const why = U.Q.videoProblem ? U.Q.videoProblem(f) : '';
      if (why) { prev.replaceChildren(el('p', { class: 'error', role: 'alert', id: p + '-bad' }, why)); return; }
      file = f;
      prev.replaceChildren(el('p', { class: 'muted' }, 'Reading the clip…'));
      dur = await durationOf(f);
      if (file !== f) return;
      prev.replaceChildren(el('p', { class: 'muted', id: p + '-info' }, '▶ ' + (f.name || 'Video') + ' · ' + mb(f.size) + (fmtDur(dur) ? ' · ' + fmtDur(dur) : '') +
        ' · ' + Math.max(1, Math.ceil(f.size / (U.Q.CHUNK_BYTES || 4194304))) + ' part(s) to send'));
      save.disabled = false;
    } }, opts.crew ? { capture: 'environment' } : {}));
    const pickLabel = opts.crew ? el('label', { for: p + '-file', class: 'btn btn-sage', tabindex: '0', id: p + '-rec', onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } } }, 'Record video')
      : el('label', { for: p + '-file' }, 'Pick a video from this computer or phone');
    panel.replaceChildren(...[el('h2', {}, 'Video'), input, pickLabel,
      el('p', { class: 'muted small' }, 'Up to ' + mb(max) + ' (about a minute of phone video). It is sent in parts, so a weak signal only pauses it.'),
      prev, el('label', { for: p + '-cap' }, 'Caption'), cap, vis ? vis.node : null, el('div', { class: 'grid2' }, save, cancel)].filter(Boolean));
    if (!opts.crew) input.focus();
  }

  /* ---------- upload progress ---------- */
  /** match: {visit_id?, property_id?} (a video for either shows); null = every video in the queue. Redraws on 'wwh:upload' / 'wwh:sync'. */
  function uploadBar(match) {
    const box = el('div', { class: 'upbars', id: 'upload-bar', 'aria-live': 'polite' });
    const live = {};
    const fits = u => !match || (match.visit_id && u.visit_id === match.visit_id) || (match.property_id && u.property_id === match.property_id);
    const row = u => {
      const st = live[u.event_id] || {}, sent = st.sent !== undefined ? st.sent : u.sent, total = st.total || u.total, state = st.state || u.state, err = st.error || u.error;
      const words = state === 'rejected' ? 'Video not sent: ' + err + ' (see Sync)'
        : state === 'done' ? 'Video sent ✓'
          : !navigator.onLine ? 'Video waiting for signal · ' + mb(u.bytes) + ' · part ' + Math.min(sent + 1, total) + ' of ' + total + ' next'
            : state === 'retry' ? 'Video paused (' + err + ') · tries again soon · ' + sent + ' of ' + total + ' parts sent'
              : 'Uploading video · ' + mb(u.bytes) + ' · ' + sent + ' of ' + total + ' parts';
      return el('div', { class: 'upbar' + (state === 'rejected' ? ' upbar-bad' : ''), 'data-event': u.event_id },
        el('span', { class: 'small' }, words), el('progress', { max: String(total), value: String(state === 'done' ? total : sent), 'aria-label': 'Video upload: ' + sent + ' of ' + total + ' parts' }));
    };
    let lastDone = [];
    const draw = async () => {
      if (!box.isConnected && box.dataset.drawn) { window.removeEventListener('wwh:upload', onUp); window.removeEventListener('wwh:sync', onSync); return; }
      box.dataset.drawn = '1';
      const list = (await U.Q.uploads().catch(() => [])).filter(fits);
      const done = lastDone.filter(fits);
      box.replaceChildren(...list.map(row), ...done.filter(d => !list.some(u => u.event_id === d.event_id)).map(row));
    };
    const onUp = e => { const d = e.detail || {}; live[d.event_id] = d;
      if (d.state === 'done') { lastDone = lastDone.filter(x => x.event_id !== d.event_id).concat([Object.assign({}, d)]); setTimeout(() => { lastDone = lastDone.filter(x => x.event_id !== d.event_id); draw(); }, 6000); }
      draw(); };
    const onSync = () => draw();
    window.addEventListener('wwh:upload', onUp);
    window.addEventListener('wwh:sync', onSync);
    draw();
    return box;
  }

  Object.assign(U, { mediaGallery, mediaCount, mediaCaption: captionOf, videoPanel, uploadBar, crewVisibleBox, fmtDur });
})();

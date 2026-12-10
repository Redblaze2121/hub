/* sw.js — app shell cache. Cache-first for the shell (index.html included: opening the app never waits for the
 * network). config.js (pass 15): cache-first too, revalidated in the background on every launch, so a changed API_URL /
 * key applies on the NEXT launch, never mid-session, and filling it still needs no version bump; with no cached copy yet
 * (first launch, or the copy was dropped) it is network-first. Hands off everything cross-origin (the API on script.google.com, Google sign-in,
 * ipify) untouched, i.e. network-only: the service worker never caches an API reply (the app keeps its own copies in
 * IndexedDB, per signed-in person). The public quote page (accept/) and the client account page (portal/, pass 23) are their own pages: their navigations go to the network
 * first (falling back to the cached copy), never to the app's index.html.
 * Bump VERSION on every deploy that changes a shell file: install re-downloads every shell file past the browser's
 * HTTP cache (cache: 'reload') and activate deletes the old version's cache. */
const VERSION = 'wwh-shell-v48';   // live fix 12-09 (long calls: refresh dry run survives ~2 min, last dry run, report polling); before: v47 pass 29 (Clients tabs / filters / Add client, statement, account notes, crew push / rain day, slow growth, hybrid plan, prepay helper, web-form availability)
// was: 'wwh-shell-v46';   // pass 28 (back arrow, per-person switches, invoice cancel / delete / refund, test accounts, skip reasons, Analysis pages, recap preview_ref, refresh drift)
const SHELL = ['./', 'index.html', 'styles.css', 'config.js', 'api.js', 'queue.js', 'app.js', 'crew.js', 'geo.js', 'media.js', 'owner.js', 'propcalc.js', 'property.js', 'team.js', 'hub.js', 'voice.js', 'chem.js', 'robots.js', 'notices.js', 'quality.js', 'season.js', 'waitlist.js', 'checklist.js', 'recap.js', 'booking.js', 'techplus.js', 'leads.js', 'clientlist.js', 'notes.js', 'fieldops.js', 'manifest.webmanifest',
  'accept/index.html', 'accept/accept.js', 'accept/accept.css', 'portal/index.html', 'portal/portal.js', 'portal/portal.css', 'request/index.html', 'request/request.js', 'request/request.css',
  'assets/wrightway_logo_sage_transparent.png', 'assets/icon_192.png', 'assets/icon_512.png', 'assets/icon_512_maskable.png',
  'assets/icon_180_apple.png', 'assets/favicon.ico'];

// Pass 15 (Gemini f): images and icons live in a long-lived, unversioned cache: a VERSION bump re-downloads the code files only, and an
// asset is fetched again only when it is missing (a changed image needs a new file name, or ASSETS_CACHE bumped by hand).
const ASSETS_CACHE = 'wwh-assets-1';
const isAsset = u => /^assets\//.test(u);

self.addEventListener('install', e => {
  const code = SHELL.filter(u => !isAsset(u)), assets = SHELL.filter(isAsset);
  e.waitUntil(Promise.all([
    caches.open(VERSION).then(c => c.addAll(code.map(u => new Request(u, { cache: 'reload' })))),
    caches.open(ASSETS_CACHE).then(c => Promise.all(assets.map(u => c.match(u).then(hit => hit || c.add(u)))))
  ]).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('wwh-') && k !== VERSION && k !== ASSETS_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function save(req, res) {
  if (res && res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;   // API and Google: network only
  // The public pages (quote accept/, client account portal/) are their own pages: network first, the cached page only offline. Their
  // data comes from the API (cross-origin, untouched above), so no client data is ever in this cache.
  const pub = req.mode === 'navigate' && /\/(accept|portal|request)\/(index\.html)?$/.exec(url.pathname);   // pass 29: + request/ (the public quote form)
  if (pub) {
    const page = pub[1] + '/index.html';
    e.respondWith(fetch(req).then(r => save(new Request(new URL(page, self.registration.scope).href), r))
      .catch(() => caches.match(page)));
    return;
  }
  // Files people download (the MCP bridge under mcp/) are never the app: straight to the network, also on a navigation (12-09: opening
  // mcp/wwh-mcp.js in a tab showed the app shell's "Loading…" instead of the file).
  if (/\/mcp\//.test(url.pathname)) return;
  // Offline navigation: the shell loads, and app.js shows the cached Today from IndexedDB.
  if (req.mode === 'navigate') {
    e.respondWith(caches.match('index.html').then(hit => hit || fetch(req)));
    return;
  }
  if (url.pathname.endsWith('/config.js')) {
    // Answer from the cache at once (no network wait on a weak signal); the fetch still runs and stores the fresh copy for the
    // next launch. The page has already read config.js by then, so an endpoint change never switches mid-session.
    const key = new Request(url.origin + url.pathname);   // one copy, whatever the query string (a cache-buster must not pile up copies)
    const work = caches.match(key).then(hit => {
      const net = fetch(req).then(r => { if (r && r.ok && r.type === 'basic') { const copy = r.clone(); return caches.open(VERSION).then(c => c.put(key, copy)).then(() => r); } return r; });
      return { hit, net };
    });
    e.respondWith(work.then(({ hit, net }) => hit || net.catch(() => Response.error())));
    e.waitUntil(work.then(({ net }) => net.catch(() => {})));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(r => save(req, r))));
});

// Pass 17: an auto-arrive suggestion while the app is in the background shows as a system notification (geo.js, only when the person
// allowed notifications from the Me screen). A tap brings the app to the front on the stop's Job screen; it never starts or finishes
// anything by itself (the sheet in the app still asks).
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.hash) || '#/route';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const c = list.find(x => x.url.indexOf(self.registration.scope) === 0) || list[0];
    if (c) { c.postMessage({ type: 'wwh-open', hash }); return c.focus(); }
    return self.clients.openWindow(new URL('index.html' + hash, self.registration.scope).href);
  }));
});

/* sw.js — app shell cache. Cache-first for the shell, network-first for config.js (so filling it needs no
 * version bump), and hands off everything cross-origin (the API on script.google.com, Google sign-in)
 * untouched, i.e. network-only. Bump VERSION on every deploy that changes a shell file. */
const VERSION = 'wwh-shell-v6';
const SHELL = ['./', 'index.html', 'styles.css', 'config.js', 'api.js', 'queue.js', 'app.js', 'manifest.webmanifest',
  'assets/wrightway_logo_sage_transparent.png', 'assets/icon_192.png', 'assets/icon_512.png', 'assets/icon_512_maskable.png',
  'assets/icon_180_apple.png', 'assets/favicon.ico'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('wwh-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function save(req, res) {
  if (res && res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;   // API and Google: network only
  // Offline navigation: the shell loads, and app.js shows the cached Today from IndexedDB.
  if (req.mode === 'navigate') {
    e.respondWith(caches.match('index.html').then(hit => hit || fetch(req)));
    return;
  }
  if (url.pathname.endsWith('/config.js')) {
    e.respondWith(fetch(req).then(r => save(req, r)).catch(() => caches.match(req, { ignoreSearch: true })));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(r => save(req, r))));
});

/* Service Worker - offline app shell. Bump CACHE when shipping changes. */
const CACHE = 'school-wx-v10';
const SHELL = ['./', './index.html', './app.js', './manifest.json', './gis.js', './charts.js',
  './fonts/kjino.ttf', './images/logo-400.png', './icons/icon-192.png', './icons/icon-512.png'];
// Database-backed lists that are safe to show from the last copy when offline
const API_OFFLINE = ['/api/schools', '/api/flood-zones'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.hostname.includes('open-meteo.com')) return;

  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    // Weather and alerts always come live from the API; app.js keeps its own offline copy of weather.
    if (!API_OFFLINE.includes(url.pathname)) return;
    // Network first so database changes show up immediately, last copy when offline
    e.respondWith(
      fetch(e.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      }).catch(() => caches.match(e.request).then((r) => r || Response.error()))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then((cached) => {
      if (cached) return cached;
      return fetch(e.request).then((res) => {
        if (res.ok || res.type === 'opaque') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      }).catch(() => caches.match('./index.html'));
    })
  );
});

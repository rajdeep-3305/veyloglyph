// Bump CACHE when the shell files change so old copies are dropped.
const CACHE = 'veyloglyph-v17';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './src/app.js',
  './src/core.js',
  './src/renderer.js',
  './assets/portrait.png',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './assets/fonts/ibm-plex-mono-400-latin-ext.woff2',
  './assets/fonts/ibm-plex-mono-400-latin.woff2',
  './assets/fonts/ibm-plex-mono-500-latin-ext.woff2',
  './assets/fonts/ibm-plex-mono-500-latin.woff2',
  './assets/fonts/ibm-plex-sans-latin-ext.woff2',
  './assets/fonts/ibm-plex-sans-latin.woff2',
  './assets/fonts/newsreader-400-italic-latin-ext.woff2',
  './assets/fonts/newsreader-400-italic-latin.woff2',
  './assets/fonts/newsreader-400-latin-ext.woff2',
  './assets/fonts/newsreader-400-latin.woff2',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== location.origin) return;
  event.respondWith(
    fetch(request)
      .then(response => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then(cache => cache.put(request, copy)));
        }
        return response;
      })
      .catch(() => caches.match(request).then(hit => hit
        || (request.mode === 'navigate' ? caches.match('./index.html') : Response.error())))
  );
});

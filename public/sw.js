// Jarvis service worker: keeps the static app shell available when a phone or
// browser tab is offline, while every API call (chats, tokens, gateways,
// memory) stays network-only and is never written to the cache.
const VERSION = 'jarvis-shell-v4';
const SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/queue.css',
  '/review.css',
  '/themes.css',
  '/motion.css',
  '/phone.css',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => {})
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('jarvis-shell-') && key !== VERSION).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.search || url.pathname === '/sw.js') return;
  if (!SHELL.includes(url.pathname) && !/^\/[a-z-]+\.js$/.test(url.pathname)) return;
  // Fetch current code first so a new page never boots with stale modules.
  event.respondWith((async () => {
    let response;
    try {
      response = await fetch(request);
    } catch {
      return (await caches.match(request, { cacheName: VERSION })) || Response.error();
    }
    if (response.ok && response.type === 'basic' && !response.redirected) {
      const copy = response.clone();
      await caches.open(VERSION).then(cache => cache.put(request, copy)).catch(() => {});
    }
    return response;
  })());
});

/* OG Studio service worker — offline shell, fast repeat visits, never caches private data. */
'use strict';
const VERSION = 'og-v16';
const STATIC = `${VERSION}-static`,
  API = `${VERSION}-api`,
  IMG = `${VERSION}-img`;
const SHELL = [
  '/shop/',
  '/shop/shop.css',
  '/shop/core.js',
  '/assets/js/qr.js',
  '/shop/views-a.js',
  '/shop/views-b.js',
  '/shop/views-c.js',
  '/shop/main.js',
  '/assets/logo.svg',
  '/assets/fonts/anton.woff',
  '/assets/fonts/inter-Regular.woff',
  '/assets/fonts/inter-Medium.woff',
  '/assets/fonts/inter-Bold.woff',
  '/assets/icons/icon-192.png',
];
// Only these public, non-personalised GET endpoints may be cached.
const API_OK = [/^\/api\/config$/, /^\/api\/categories$/, /^\/api\/products(\/[a-z0-9-]+)?$/];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(STATIC)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});
self.addEventListener('message', (e) => {
  if (e.data === 'clear-private') caches.delete(API); // on login/logout so personalised flags never leak
  if (e.data === 'skip-waiting') self.skipWaiting();
});

async function networkFirst(req, cacheName, timeoutMs) {
  const cache = await caches.open(cacheName);
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs)),
    ]);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw err;
  }
}
async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  const net = fetch(req)
    .then((res) => {
      if (res && res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    })
    .catch(() => null);
  return hit || (await net) || Response.error();
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) {
    if (API_OK.some((r) => r.test(url.pathname)))
      e.respondWith(
        networkFirst(req, API, 4000).catch(
          () =>
            new Response(JSON.stringify({ error: 'offline', message: 'You are offline' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            })
        )
      );
    return; // everything else (account, orders, admin) goes straight to the network and is never stored
  }
  if (req.mode === 'navigate' && url.pathname.startsWith('/shop')) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(STATIC).then((c) => c.put('/shop/', res.clone()));
          return res;
        })
        .catch(() => caches.match('/shop/'))
    );
    return;
  }
  if (url.pathname.startsWith('/uploads/') || url.pathname.startsWith('/assets/products/')) {
    e.respondWith(staleWhileRevalidate(req, IMG));
    return;
  }
  // The shop's own scripts and styles always come fresh from the server (the saved copy is only for
  // when you are offline), so an update never leaves people running old code against a new server.
  if (/\.(js|css)$/.test(url.pathname) && url.pathname.startsWith('/shop/')) {
    e.respondWith(networkFirst(req, STATIC, 4000));
    return;
  }
  if (url.pathname.startsWith('/shop/') || url.pathname.startsWith('/assets/')) {
    e.respondWith(staleWhileRevalidate(req, STATIC));
  }
});

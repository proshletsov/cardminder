// Service Worker CardMinder PWA.
// Шаблон: scripts/build-pwa.mjs подставляет версию сборки и список precache.
// Все URL относительные, чтобы работать в подпапке GitHub Pages /<repo>/.

const CACHE_VERSION = '__CACHE_VERSION__';
const CACHE_PREFIX = 'cardminder-';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
const PRECACHE_URLS = __PRECACHE__;
const INDEX_URL = './index.html';

self.addEventListener('install', function (event) {
  event.waitUntil(
    (async function () {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(
        PRECACHE_URLS.map(function (url) {
          return new Request(url, { cache: 'reload' });
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    (async function () {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(function (key) {
            return key.indexOf(CACHE_PREFIX) === 0 && key !== CACHE_NAME;
          })
          .map(function (key) {
            return caches.delete(key);
          }),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Навигация: сеть → кэш index.html (офлайн-запуск в подпапке).
  if (req.mode === 'navigate') {
    event.respondWith(
      (async function () {
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) {
            const cache = await caches.open(CACHE_NAME);
            cache.put(INDEX_URL, fresh.clone());
          }
          return fresh;
        } catch (err) {
          const cached = await caches.match(INDEX_URL);
          if (cached) return cached;
          const rootCached = await caches.match('./');
          if (rootCached) return rootCached;
          return Response.error();
        }
      })(),
    );
    return;
  }

  // version.json всегда из сети, если сеть недоступна — из кэша.
  if (url.pathname.endsWith('/version.json')) {
    event.respondWith(
      fetch(req).catch(function () {
        return caches.match(req);
      }),
    );
    return;
  }

  // Статика: cache-first, затем сеть с обновлением кэша.
  event.respondWith(
    (async function () {
      const cached = await caches.match(req, { ignoreSearch: true });
      if (cached) return cached;
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const cache = await caches.open(CACHE_NAME);
          cache.put(req, fresh.clone());
        }
        return fresh;
      } catch (err) {
        return Response.error();
      }
    })(),
  );
});

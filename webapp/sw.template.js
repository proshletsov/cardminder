// Service Worker CardMinder PWA.
// Шаблон: scripts/build-pwa.mjs подставляет версию сборки и список precache.
// Все URL относительные, чтобы работать в подпапке GitHub Pages /<repo>/.
// Офлайн-запуск на iPhone: navigation и статика отдаются cache-first из полного precache.

const CACHE_VERSION = '__CACHE_VERSION__';
const CACHE_PREFIX = 'cardminder-';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
const PRECACHE_URLS = __PRECACHE__;
const INDEX_URL = './index.html';
const ROOT_URL = './';

function absUrl(url) {
  const base =
    self.registration && self.registration.scope
      ? self.registration.scope
      : self.location.href;
  return new URL(url, base).href;
}

function openCache() {
  return caches.open(CACHE_NAME);
}

function isCoreUrl(url) {
  if (url === './' || url === INDEX_URL) return true;
  return /^\.\/(?:style|app|standalone-config|pwa-register|backend)\.[0-9a-z]+\.(?:css|js)$/i.test(
    url,
  );
}

async function precacheAll() {
  const cache = await openCache();
  const failedCore = [];
  const failedOptional = [];
  // Каждый файл кэшируем отдельно: iOS Safari не любит addAll с относительными
  // Request и падает целиком из-за одного файла. Критичные файлы обязательны,
  // иконки/манифест — best-effort.
  for (let i = 0; i < PRECACHE_URLS.length; i++) {
    const rel = PRECACHE_URLS[i];
    const absolute = absUrl(rel);
    try {
      const res = await fetch(new Request(absolute, { cache: 'reload' }));
      if (!res || !res.ok) {
        throw new Error('HTTP ' + (res && res.status));
      }
      await cache.put(new Request(absolute), res.clone());
    } catch (err) {
      if (isCoreUrl(rel)) failedCore.push(rel);
      else failedOptional.push(rel);
    }
  }
  if (failedOptional.length) {
    console.warn('SW precache: необязательные файлы пропущены', failedOptional);
  }
  if (failedCore.length) {
    // Не активируем неполный SW: старый кэш остаётся рабочим.
    throw new Error('SW precache: не скачаны обязательные файлы: ' + failedCore.join(', '));
  }
}

async function matchCachedIndex() {
  const candidates = [INDEX_URL, ROOT_URL, './index.html', 'index.html'];
  try {
    const cache = await openCache();
    for (let i = 0; i < candidates.length; i++) {
      try {
        const cached = await cache.match(absUrl(candidates[i]), { ignoreSearch: true });
        if (cached) return cached;
      } catch (err) {
        /* пробуем следующий вариант */
      }
    }
  } catch (err) {
    /* пробуем глобальный кэш ниже */
  }
  for (let i = 0; i < candidates.length; i++) {
    try {
      // caches.match по относительному/абсолютному URL — на случай другого имени кэша.
      const cached =
        (await caches.match(absUrl(candidates[i]), { ignoreSearch: true })) ||
        (await caches.match(candidates[i], { ignoreSearch: true }));
      if (cached) return cached;
    } catch (err) {
      /* пробуем следующий вариант */
    }
  }
  return null;
}

async function handleNavigate(req) {
  // Навигация: пробуем сеть, но любую ошибку/редирект/не-ok всегда закрываем
  // закэшированным index.html из precache. Никогда не пробрасываем сетевую
  // ошибку наружу — иначе Chromium/Telegram Desktop WebView получает ERR_FAILED.
  let networkResponse = null;
  try {
    networkResponse = await fetch(req);
  } catch (err) {
    networkResponse = null;
  }
  if (
    networkResponse &&
    networkResponse.ok &&
    !networkResponse.redirected &&
    networkResponse.type !== 'opaque' &&
    networkResponse.type !== 'opaqueredirect'
  ) {
    return networkResponse;
  }
  const cached = await matchCachedIndex();
  if (cached) return cached;
  if (networkResponse && !networkResponse.redirected) return networkResponse;
  // Крайний случай (кэш пуст): отдаём безопасную HTML-заглушку вместо сетевой ошибки.
  return new Response(
    '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CardMinder</title></head><body><p>CardMinder: нет сети и сохранённой копии. Откройте приложение один раз с интернетом.</p></body></html>',
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    (async function () {
      await precacheAll();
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

async function handleAsset(req) {
  try {
    const cached = await caches.match(req, { ignoreSearch: true });
    if (cached) return cached;
  } catch (err) {
    /* пробуем сеть */
  }
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.ok && fresh.type !== 'opaque') {
      try {
        const cache = await openCache();
        await cache.put(req, fresh.clone());
      } catch (err) {
        /* кэширование не критично */
      }
    }
    return fresh;
  } catch (err) {
    return Response.error();
  }
}

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try {
    url = new URL(req.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  const isNavigate =
    req.mode === 'navigate' || req.destination === 'document';
  if (isNavigate) {
    event.respondWith(handleNavigate(req));
    return;
  }

  // version.json в сети — свежий, офлайн — из кэша.
  if (url.pathname.endsWith('/version.json')) {
    event.respondWith(
      (async function () {
        try {
          return await fetch(req);
        } catch (err) {
          const cached = await caches.match(req, { ignoreSearch: true });
          return cached || Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(handleAsset(req));
});

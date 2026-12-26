// Проверка сборки PWA CardMinder: относительные пути, подпапка Pages,
// версия кэша SW на каждую сборку, precache, иконки, offline-бандл.
// Запуск: node scripts/test-pwa.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = '/tmp/opencode';
fs.mkdirSync(TMP_ROOT, { recursive: true });
const outA = fs.mkdtempSync(path.join(TMP_ROOT, 'cardminder-pwa-a-'));
const outB = fs.mkdtempSync(path.join(TMP_ROOT, 'cardminder-pwa-b-'));

let checks = 0;
function ok(cond, message) {
  assert.ok(cond, message);
  checks++;
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}
function runBuild(outDir, version) {
  const res = spawnSync(
    process.execPath,
    ['scripts/build-pwa.mjs', '--out', outDir, '--version', version],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (res.status !== 0) {
    console.error(res.stdout, res.stderr);
    throw new Error(`build-pwa failed for ${version}`);
  }
  return res.stdout;
}
function read(dir, rel) {
  return fs.readFileSync(path.join(dir, rel), 'utf8');
}
// Исходники UI (app.js минифицируется и теряет имена) — для проверок фич.
function readAppSrc() {
  return [
    'webapp/src/main.js',
    'webapp/src/constants.js',
    'webapp/src/color.js',
    'webapp/src/format.js',
    'webapp/src/debug.js',
    'webapp/src/telegram.js',
    'webapp/src/reminders.js',
  ]
    .map((rel) => read(ROOT, rel))
    .join('\n');
}

try {
  runBuild(outA, 'test-build-a');
  runBuild(outB, 'test-build-b');

  function findAsset(dir, re, label) {
    const found = fs.readdirSync(dir).find((name) => re.test(name));
    assert.ok(found, `нет ${label} в dist-pwa`);
    return found;
  }
  const styleFile = findAsset(outA, /^style\.[0-9a-f]{10}\.css$/, 'style.<hash>.css');
  const appFile = findAsset(outA, /^app\.[0-9a-f]{10}\.js$/, 'app.<hash>.js');
  const backendFile = findAsset(outA, /^backend\.[0-9a-f]{10}\.js$/, 'backend.<hash>.js');
  const pwaRegisterFile = findAsset(outA, /^pwa-register\.[0-9a-f]{10}\.js$/, 'pwa-register.<hash>.js');

  /* 1. Обязательные файлы и иконки */
  for (const rel of [
    'index.html',
    'oauth-google.html',
    'manifest.webmanifest',
    'sw.js',
    'version.json',
    '.nojekyll',
    'icons/apple-touch-icon.png',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/icon-maskable-512.png',
  ]) {
    ok(fs.existsSync(path.join(outA, rel)), `нет dist-pwa/${rel}`);
  }
  for (const hashed of [styleFile, appFile, backendFile, pwaRegisterFile]) {
    ok(fs.existsSync(path.join(outA, hashed)), `нет dist-pwa/${hashed}`);
  }
  ok(
    !fs.existsSync(path.join(outA, 'style.css')) &&
      !fs.existsSync(path.join(outA, 'app.js')) &&
      !fs.existsSync(path.join(outA, 'backend.bundle.js')),
    'в dist-pwa не должно быть нехешированных дублей ассетов',
  );

  /* 2. index.html: только относительные пути, PWA-теги, offline-бэкенд */
  const html = read(outA, 'index.html');
  ok(html.includes('href="./manifest.webmanifest"'), 'нет относительного manifest');
  ok(html.includes('href="./icons/apple-touch-icon.png"'), 'нет apple-touch-icon');
  ok(html.includes('href="./icons/icon-192.png"'), 'нет favicon 192');
  ok(html.includes('name="apple-mobile-web-app-capable"'), 'нет apple-mobile-web-app-capable');
  ok(html.includes('name="apple-mobile-web-app-status-bar-style" content="black"'), 'iOS status bar style должен быть black (не black-translucent)');
  ok(html.includes(`window.CARDMINDER_BACKEND_URL = "./${backendFile}"`), 'не передан URL offline-бэкенда (lazy-загрузка)');
  ok(html.includes(`src="./${pwaRegisterFile}"`), 'не подключена регистрация SW');
  ok(html.includes(`src="./${appFile}"`) && html.includes(`href="./${styleFile}"`), 'скрипт/стиль не подключены с хешем');
  ok(!html.includes('standalone-config') && !html.includes('CARDMINDER_STANDALONE'), 'в index.html остался standalone-config/сервер');
  ok(fs.existsSync(path.join(outA, 'oauth-google.html')), 'нет oauth-google.html в dist-pwa');
  const oauthHtml = read(outA, 'oauth-google.html');
  ok(
    oauthHtml.includes('cardminder_google_oauth_callback_v1') &&
      oauthHtml.includes('postMessage') &&
      oauthHtml.includes('window.CARDMINDER_GOOGLE_CLIENT_ID') === false &&
      !oauthHtml.includes('client_secret'),
    'oauth-google.html: нет обработки callback/postMessage или есть секрет',
  );
  ok(!/(?:href|src)="\/(?!\/)/.test(html), 'в index.html есть абсолютные пути от корня');
  ok(!html.includes('__'), 'в index.html остались плейсхолдеры');
  ok(html.includes('<script>window.CARDMINDER_PWA = true;</script>'), 'нет маркера PWA в index.html');
  ok(html.includes('window.CARDMINDER_REMINDER_URL = ""'), 'не передана переменная URL уведомлений');
  ok(html.includes('http-equiv="Content-Security-Policy"'), 'в index.html нет CSP');
  ok(
    /script-src 'self' https:\/\/telegram\.org 'sha256-/.test(html),
    'CSP: inline-скрипты разрешены только по sha256-хэшам',
  );
  ok(
    !/script-src[^;]*'unsafe-inline'/.test(html) && !html.includes("'unsafe-eval'"),
    'CSP: script-src без unsafe-inline/unsafe-eval',
  );
  ok(!html.includes('__CSP_'), 'CSP: плейсхолдеры не заменены');
  const markerPos = html.indexOf('window.CARDMINDER_PWA = true');
  const telegramPos = html.indexOf('https://telegram.org/js/telegram-web-app.js');
  ok(markerPos > 0 && (telegramPos < 0 || markerPos < telegramPos), 'маркер PWA должен идти до загрузчика Telegram');
  ok(
    html.includes('hasLaunchData') &&
      html.includes('s.async = true') &&
      html.includes('CARDMINDER_TG_SCRIPT') &&
      !html.includes('document.write'),
    'Telegram-скрипт должен грузиться асинхронно и только при Telegram-контексте',
  );
  const appJs = readAppSrc();
  ok(appJs.includes("APP_MODE = 'local'") && appJs.includes('ensureLocalBackend'), 'app.js не умеет включать локальный режим PWA (lazy backend)');
  ok(appJs.includes('CARDMINDER_PWA') && appJs.includes('CARDMINDER_BACKEND_URL'), 'app.js не определяет PWA-режим/URL backend');
  ok(appJs.includes('is-tg-miniapp') && appJs.includes('applyTelegramMiniAppUi') && appJs.includes('BackButton'), 'app.js: нет Telegram Mini App окружения');
  ok(appJs.includes('text/plain') && appJs.includes('CardMinder: приближается плановая дата платежа'), 'app.js: нет обезличенной отправки уведомлений');
  ok(appJs.includes('navigator.share') && appJs.includes('navigator.canShare'), 'app.js не использует Web Share API');
  ok(appJs.includes('await deliverFile') && appJs.includes('openFileShareModal'), 'app.js не имеет fallback-доставки файлов');
  ok(
    appJs.includes('shareBackupFile') &&
      appJs.includes('new File([jsonString], filename, { type: \'application/json\' })') &&
      appJs.includes("title: 'CardMinder Backup'"),
    'app.js: нет shareBackupFile для Файлы / iCloud',
  );
  ok(
    appJs.includes('share-backup-json') &&
      appJs.includes('share-backup-encrypted') &&
      appJs.includes('Сохранить в Файлы / iCloud'),
    'app.js: нет кнопок «Сохранить в Файлы / iCloud»',
  );
  ok(
    (html.match(/data-tab="/g) || []).length === 4 &&
      ['cards', 'operations', 'accounts', 'analytics'].every((t) =>
        html.includes('data-tab="' + t + '"'),
      ),
    'index.html: нижний Tab Bar должен содержать ровно 4 вкладки Карты/Операции/Счета/Аналитика',
  );
  ok(html.includes('id="menu-btn"'), 'index.html: нет кнопки меню старых разделов в шапке');
  ok(
    appJs.includes('renderOperationsHtml') &&
      appJs.includes('renderAccountsHtml') &&
      appJs.includes('renderAnalyticsHtml') &&
      appJs.includes('openSecondaryMenuModal'),
    'app.js: нет экранов финансового трекера или меню старых разделов',
  );
  ok(
    appJs.includes('saveAccount') &&
      appJs.includes('saveTransaction') &&
      appJs.includes('deleteTransaction') &&
      appJs.includes('getTransactionsMonth') &&
      appJs.includes('is_primary_savings'),
    'app.js: нет UI/вызовов счетов, операций и основного накопительного счёта',
  );
  ok(
    appJs.includes('parseReceiptQr') &&
      appJs.includes('receipt-scan-camera') &&
      appJs.includes('receipt-parse-paste') &&
      appJs.includes('receipt-paste-clipboard') &&
      appJs.includes('Буфер обмена пуст или недоступен') &&
      appJs.includes('CARDMINDER_QR_DECODER_URL') &&
      appJs.includes('fetchReceiptDetails') &&
      appJs.includes('updateTransactionReceipt') &&
      appJs.includes('app:/receipts/'),
    'app.js: нет сканера QR чека/проверки чеков/фото на Яндекс Диске',
  );
  ok(
    html.includes('CARDMINDER_QR_DECODER_URL') &&
      /qr-decoder\.[0-9a-f]+\.js/.test(html) &&
      fs.existsSync(path.join(outA, (html.match(/qr-decoder\.[0-9a-f]+\.js/) || [''])[0])),
    'PWA: ленивый jsQR-ассет не подключён/не скопирован',
  );
  ok(appJs.includes('data:text/calendar;charset=utf-8,') && appJs.includes('window.location.href = dataUrl'), 'app.js: iOS .ics не открывается прямым data:text/calendar');
  ok(appJs.includes('iosCalendar: true') && appJs.includes('allowShare: false'), 'app.js: .ics не отключён от navigator.share');
  ok(appJs.includes('ics-export-card') && appJs.includes('Сохранить в календарь (.ics)'), 'app.js: нет кнопок сохранения .ics по областям');
  ok(appJs.includes('Восстановить забытую парольную фразу невозможно') && appJs.includes('Пароли iCloud'), 'app.js: нет предупреждения о мастер-фразе');

  /* 3. manifest: относительные пути под /<repo>/ */
  const manifest = JSON.parse(read(outA, 'manifest.webmanifest'));
  eq(manifest.start_url, './', 'start_url');
  eq(manifest.scope, './', 'scope');
  eq(manifest.display, 'standalone', 'display');
  for (const icon of manifest.icons) {
    ok(icon.src.startsWith('./icons/'), `иконка не относительная: ${icon.src}`);
    ok(fs.existsSync(path.join(outA, icon.src.slice(2))), `нет файла иконки ${icon.src}`);
  }

  /* 4. SW: версия кэша меняется от сборки к сборке, precache полный */
  const swA = read(outA, 'sw.js');
  const swB = read(outB, 'sw.js');
  ok(swA.includes("const CACHE_VERSION = 'test-build-a'"), 'SW A без версии');
  ok(swB.includes("const CACHE_VERSION = 'test-build-b'"), 'SW B без версии');
  ok(swA !== swB, 'SW одинаков для разных версий сборки');
  ok(/qr-decoder\.[0-9a-f]+\.js/.test(swA), 'SW precache: нет ленивого jsQR-ассета');
  ok(!swA.includes('__CACHE_VERSION__') && !swA.includes('__PRECACHE__'), 'в sw.js остались плейсхолдеры');
  const m = /const PRECACHE_URLS = (\[[\s\S]*?\]);/.exec(swA);
  ok(Boolean(m), 'в sw.js не найден PRECACHE_URLS');
  const precache = JSON.parse(m[1]);
  ok(precache.every((u) => u.startsWith('./')), 'в precache есть не относительный URL');
  for (const url of precache) {
    if (url === './') continue;
    ok(fs.existsSync(path.join(outA, url.slice(2))), `precache ссылается на отсутствующий ${url}`);
  }
  ok(
    precache.includes('./index.html') &&
      precache.includes(`./${appFile}`) &&
      precache.includes(`./${backendFile}`) &&
      precache.includes(`./${styleFile}`),
    'неполный precache',
  );
  const swCheck = spawnSync(process.execPath, ['--check', path.join(outA, 'sw.js')], { encoding: 'utf8' });
  eq(swCheck.status, 0, 'sw.js синтаксическая ошибка');
  ok(
    !swA.includes('cache.addAll(') &&
      swA.includes('new URL(url, base)') &&
      swA.includes('cache.put(new Request(absolute)') &&
      swA.includes("destination === 'document'") &&
      swA.includes('ignoreSearch: true'),
    'sw.js: precache/навигация не устойчивы к офлайну на iOS',
  );
  ok(
    swA.includes('matchCachedIndex') &&
      swA.includes('networkResponse.redirected') &&
      swA.includes("networkResponse.type !== 'opaqueredirect'"),
    'sw.js: navigation не проверяет redirect/падение fetch',
  );
  const navBlockStart = swA.indexOf('async function handleNavigate');
  const navBlockEnd = swA.indexOf('async function handleAsset');
  const navBlock = navBlockStart >= 0 && navBlockEnd > navBlockStart ? swA.slice(navBlockStart, navBlockEnd) : '';
  ok(navBlock && !navBlock.includes('return Response.error'), 'sw.js: handleNavigate не должен возвращать Response.error()');

  /* 4b. Симуляция Service Worker: install → activate → офлайн-запуск */
  const SW_URL = 'https://proshletsov.github.io/cardminder/sw.js';
  const SCOPE = 'https://proshletsov.github.io/cardminder/';
  function resolveUrl(input) {
    if (input && typeof input === 'object' && input.url) return input.url;
    return new URL(String(input), SW_URL).href;
  }
  class FakeRequest {
    constructor(input, init) {
      const opts = init || {};
      this.url = resolveUrl(input);
      this.method = (opts.method || (input && input.method) || 'GET').toUpperCase();
      this.mode = opts.mode || (input && input.mode) || 'cors';
      this.destination = opts.destination || (input && input.destination) || '';
      this.cache = opts.cache || (input && input.cache) || 'default';
    }
    clone() {
      return new FakeRequest(this.url, {
        method: this.method,
        mode: this.mode,
        destination: this.destination,
        cache: this.cache,
      });
    }
  }
  class FakeResponse {
    constructor(body, init) {
      const o = init || {};
      this.body = String(body == null ? '' : body);
      this.status = o.status == null ? 200 : o.status;
      this.ok = this.status >= 200 && this.status < 300;
      this.type = o.type || 'basic';
      this.url = o.url || '';
      this.redirected = Boolean(o.redirected);
    }
    async text() {
      return this.body;
    }
    clone() {
      return new FakeResponse(this.body, {
        status: this.status,
        type: this.type,
        url: this.url,
        redirected: this.redirected,
      });
    }
    static error() {
      return new FakeResponse('', { status: 0, type: 'error' });
    }
  }
  function cleanUrl(url, ignoreSearch) {
    return ignoreSearch ? String(url).split('?')[0] : String(url);
  }
  function makeSwEnv(swSource, options = {}) {
    const missing = options.missing || [];
    const fetchOverride = options.fetchOverride || null;
    const cacheStores = new Map();
    function makeCache(name) {
      const store = new Map();
      return {
        store,
        async put(req, res) {
          store.set(resolveUrl(req), res.clone());
        },
        async match(req, opts) {
          const target = cleanUrl(resolveUrl(req), opts && opts.ignoreSearch);
          for (const [k, v] of store) {
            if (cleanUrl(k, opts && opts.ignoreSearch) === target) return v.clone();
          }
          return undefined;
        },
      };
    }
    const cachesApi = {
      async open(name) {
        if (!cacheStores.has(name)) cacheStores.set(name, makeCache(name));
        return cacheStores.get(name);
      },
      async keys() {
        return [...cacheStores.keys()];
      },
      async delete(name) {
        return cacheStores.delete(name);
      },
      async match(req, opts) {
        for (const c of cacheStores.values()) {
          const r = await c.match(req, opts);
          if (r) return r;
        }
        return undefined;
      },
    };
    let online = true;
    const fetchCalls = [];
    async function swFetch(input, init) {
      const req = input instanceof FakeRequest ? input : new FakeRequest(input, init);
      fetchCalls.push(req.url);
      if (fetchOverride) {
        const overridden = await fetchOverride(req);
        if (overridden === 'throw') throw new TypeError('Failed to fetch');
        if (overridden) return overridden;
      }
      if (!online) throw new TypeError('Failed to fetch');
      const u = new URL(req.url);
      if (u.origin !== 'https://proshletsov.github.io') throw new TypeError('Failed to fetch');
      let pathname = u.pathname;
      if (pathname === '/cardminder/' || pathname === '/cardminder') pathname = '/cardminder/index.html';
      const rel = pathname.startsWith('/cardminder/') ? pathname.slice('/cardminder/'.length) : '';
      if (missing.includes(rel)) return new FakeResponse('not found', { status: 404 });
      const full = path.join(outA, rel);
      if (!rel || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        return new FakeResponse('not found', { status: 404 });
      }
      return new FakeResponse(fs.readFileSync(full, 'utf8'), { status: 200, url: req.url });
    }
    const listeners = {};
    let skipWaitingCalls = 0;
    let claimCalls = 0;
    const warnings = [];
    const selfObj = {
      location: { href: SW_URL, origin: 'https://proshletsov.github.io' },
      registration: { scope: SCOPE },
      addEventListener(type, fn) {
        if (!listeners[type]) listeners[type] = [];
        listeners[type].push(fn);
      },
      skipWaiting() {
        skipWaitingCalls++;
        return Promise.resolve();
      },
      clients: {
        claim() {
          claimCalls++;
          return Promise.resolve();
        },
      },
    };
    const sandbox = {
      self: selfObj,
      caches: cachesApi,
      fetch: swFetch,
      Request: FakeRequest,
      Response: FakeResponse,
      URL,
      console: {
        warn: (...args) => warnings.push(args.join(' ')),
        log: () => {},
      },
      Promise,
      Error,
      JSON,
      Map,
      Set,
      Array,
      Object,
      String,
      Number,
      RegExp,
    };
    vm.createContext(sandbox);
    vm.runInContext(swSource, sandbox, { filename: 'sw.js' });
    async function lifecycle(type) {
      const waits = [];
      const ev = {
        waitUntil(p) {
          waits.push(Promise.resolve(p));
        },
      };
      for (const fn of listeners[type] || []) fn(ev);
      await Promise.all(waits);
    }
    async function dispatchFetch(url, init) {
      const req = new FakeRequest(url, init);
      let responded = null;
      const waits = [];
      const ev = {
        request: req,
        respondWith(p) {
          responded = Promise.resolve(p);
        },
        waitUntil(p) {
          waits.push(Promise.resolve(p));
        },
      };
      for (const fn of listeners.fetch || []) fn(ev);
      if (!responded) return null;
      const res = await responded;
      await Promise.all(waits);
      return res;
    }
    return {
      caches: cachesApi,
      cacheStores,
      fetchCalls,
      warnings,
      install: () => lifecycle('install'),
      activate: () => lifecycle('activate'),
      fetch: dispatchFetch,
      setOnline(v) {
        online = Boolean(v);
      },
      stats: () => ({ skipWaitingCalls, claimCalls }),
    };
  }

  const env = makeSwEnv(swA);
  await env.install();
  await env.activate();
  eq(env.stats().skipWaitingCalls, 1, 'SW: install вызвал skipWaiting');
  eq(env.stats().claimCalls, 1, 'SW: activate забрал клиентов');
  ok(env.cacheStores.size === 1, 'SW: остался один кэш текущей версии');

  // Офлайн: cold-launch с экрана «Домой» и все ассеты из кэша.
  env.setOnline(false);
  const navRoot = await env.fetch(SCOPE, { mode: 'navigate', destination: 'document' });
  ok(navRoot && navRoot.status === 200 && navRoot.body.includes('CARDMINDER_PWA'), 'SW офлайн: /cardminder/ не открывается из кэша');
  const navIndex = await env.fetch(SCOPE + 'index.html', { mode: 'navigate', destination: 'document' });
  ok(navIndex && navIndex.status === 200 && navIndex.body.includes('CARDMINDER_PWA'), 'SW офлайн: /index.html не открывается из кэша');
  const navQuery = await env.fetch(SCOPE + '?source=pwa', { mode: 'navigate', destination: 'document' });
  ok(navQuery && navQuery.status === 200 && navQuery.body.includes('CARDMINDER_PWA'), 'SW офлайн: /?source=pwa не открывается из кэша');
  ok(env.fetchCalls.length >= 3, 'SW: навигация должна пытаться сходить в сеть перед fallback-кэшем');
  const callsAfterNav = env.fetchCalls.length;
  const cssOffline = await env.fetch(SCOPE + styleFile);
  eq(cssOffline.status, 200, 'SW офлайн: CSS не отдан');
  ok(cssOffline.body.includes('--toast-text'), 'SW офлайн: CSS из кэша неверный');
  const appOffline = await env.fetch(SCOPE + appFile);
  ok(appOffline.status === 200 && appOffline.body.includes('CARDMINDER_PWA'), 'SW офлайн: app.js не отдан');
  const backendOffline = await env.fetch(SCOPE + backendFile);
  ok(backendOffline.status === 200 && backendOffline.body.includes('CardMinderBackend'), 'SW офлайн: backend.js не отдан');
  const iconOffline = await env.fetch(SCOPE + 'icons/icon-192.png');
  eq(iconOffline.status, 200, 'SW офлайн: иконка не отдана');
  eq(env.fetchCalls.length, callsAfterNav, 'SW офлайн: ассеты должны браться из кэша без сети');
  const unknownOffline = await env.fetch(SCOPE + 'missing-file.js');
  eq(unknownOffline.status, 0, 'SW офлайн: неизвестный файл должен вернуть Response.error()');

  // Навигация с редиректом или упавшим fetch всё равно отдаёт cached index (без ERR_FAILED).
  const redirectEnv = makeSwEnv(swA, {
    fetchOverride: (req) =>
      req.mode === 'navigate'
        ? new FakeResponse('<html>redirect</html>', {
            status: 200,
            redirected: true,
            url: 'https://proshletsov.github.io/cardminder/login',
          })
        : undefined,
  });
  await redirectEnv.install();
  await redirectEnv.activate();
  const navRedirect = await redirectEnv.fetch(SCOPE + '?reopen=1', {
    mode: 'navigate',
    destination: 'document',
  });
  ok(
    navRedirect && navRedirect.status === 200 && navRedirect.body.includes('CARDMINDER_PWA'),
    'SW: redirected navigation должен отдавать cached index.html',
  );
  const throwEnv = makeSwEnv(swA, {
    fetchOverride: (req) => (req.mode === 'navigate' ? 'throw' : undefined),
  });
  await throwEnv.install();
  await throwEnv.activate();
  const navThrow = await throwEnv.fetch(SCOPE + '?reopen=1', {
    mode: 'navigate',
    destination: 'document',
  });
  ok(
    navThrow && navThrow.status === 200 && navThrow.body.includes('CARDMINDER_PWA'),
    'SW: упавший navigation fetch должен отдавать cached index.html',
  );

  // Онлайн: version.json идёт из сети, при офлайне — из кэша (если есть).
  env.setOnline(true);
  const versionOnline = await env.fetch(SCOPE + 'version.json');
  eq(versionOnline.status, 200, 'SW онлайн: version.json из сети');

  // Необязательный файл (иконка) не ломает install: ядро кэшируется, офлайн работает.
  const optionalEnv = makeSwEnv(swA, { missing: ['icons/icon-maskable-512.png'] });
  await optionalEnv.install();
  await optionalEnv.activate();
  ok(optionalEnv.warnings.length > 0, 'SW: пропуск необязательного файла не залогирован');
  optionalEnv.setOnline(false);
  const optNav = await optionalEnv.fetch(SCOPE, { mode: 'navigate', destination: 'document' });
  ok(optNav && optNav.status === 200, 'SW: при пропуске иконки офлайн-запуск должен работать');

  // Потеря обязательного ассета отменяет install (старый рабочий кэш не удаляется).
  const coreEnv = makeSwEnv(swA, { missing: [appFile] });
  await coreEnv.caches.open('cardminder-old-version');
  let coreInstallErr = null;
  try {
    await coreEnv.install();
  } catch (err) {
    coreInstallErr = err;
  }
  ok(coreInstallErr && /обязательные файлы/.test(coreInstallErr.message), 'SW: отсутствие core-ассета должно отклонять install');
  ok(coreEnv.cacheStores.has('cardminder-old-version'), 'SW: старый кэш должен сохраняться при неудачном install');

  /* 5. version.json и .nojekyll */
  const verA = JSON.parse(read(outA, 'version.json'));
  const verB = JSON.parse(read(outB, 'version.json'));
  eq(verA.version, 'test-build-a', 'version.json A');
  eq(verB.version, 'test-build-b', 'version.json B');
  ok(verA.built_at && !Number.isNaN(Date.parse(verA.built_at)), 'version.json без built_at');
  eq(read(outA, '.nojekyll'), '', '.nojekyll не пустой');

  /* 6. Offline-бандл: ядро на месте, секретов и реальных данных нет */
  const bundle = read(outA, backendFile);
  ok(bundle.includes('CardMinderBackend'), 'backend-бандл не регистрирует CardMinderBackend');
  ok(bundle.includes('buildNotificationSchedule'), 'в бандле нет buildNotificationSchedule');
  ok(bundle.includes('cardminder-pwa') && bundle.includes('indexedDB'), 'в бандле нет браузерного IndexedDB-хранилища');
  ok(bundle.includes('cardminder-vault-v1') && bundle.includes('vault'), 'в бандле нет шифрования сейфа');
  ok(bundle.includes('webauthn-prf') && bundle.includes('indexeddb-key') && bundle.includes('android-keystore'), 'в бандле нет быстрой разблокировки');
  ok(bundle.includes('app:/vault.enc') && bundle.includes('cardminder:owners'), 'в бандле нет sync/owners');
  ok(
    bundle.includes('cardminder:accounts') &&
      bundle.includes('cardminder:tx_months') &&
      bundle.includes('cardminder:tx:') &&
      bundle.includes('getTransactionsMonth'),
    'в бандле нет помесячных операций/счетов',
  );
  ok(
    bundle.includes('fetchReceiptDetails') &&
      bundle.includes('app:/receipts') &&
      bundle.includes('uploadReceiptPhoto') &&
      bundle.includes('downloadReceiptPhoto') &&
      bundle.includes('proverkacheka.com'),
    'в бандле нет проверки чеков/фото на Яндекс Диск',
  );
  ok(appJs.includes('openOwnersEditorModal') && appJs.includes('saveOwners'), 'app.js не умеет редактировать владельцев');
  ok(appJs.includes('YANDEX_OAUTH_CLIENT_ID_DEFAULT') && appJs.includes('yandex-sync-now'), 'app.js не умеет синхронизацию Яндекс Диска');
  ok(appJs.includes('yandex-backups') && appJs.includes('openYandexBackupsModal') && appJs.includes('sync-restore-backup'), 'app.js: нет восстановления из бэкапов Яндекса');
  ok(appJs.includes('openBackupExportModal') && appJs.includes('export-backup-encrypted') && appJs.includes('downloadEncryptedBackup'), 'app.js: нет зашифрованного экспорта/предупреждения JSON');
  ok(appJs.includes('handleEncryptedImport') && appJs.includes('vault.importEncrypted'), 'app.js: нет импорта .enc');
  ok(appJs.includes('passphraseStrength') && appJs.includes('vault-strength'), 'app.js: нет индикатора надёжности фразы');
  ok(appJs.includes('AUTO_LOCK_BG_MS') && appJs.includes('setupAutoLock') && appJs.includes('maybeAutoSync'), 'app.js: нет авто-блокировки/автосинхронизации');
  ok(appJs.includes('YANDEX_OAUTH_STATE_KEY') && appJs.includes('randomOAuthState') && appJs.includes('android-biometric'), 'app.js: нет OAuth state/Android biometric');
  ok(appJs.includes('syncBadgeInfo') && appJs.includes('sync-status'), 'app.js: нет индикатора синхронизации');
  ok(appJs.includes('openNewDeviceRestoreModal') && appJs.includes('prepareNewDevice') && appJs.includes('restoreNewDevice') && appJs.includes('maybeResumeNewDeviceRestore'), 'app.js: нет восстановления на новом устройстве');
  ok(appJs.includes('NEW_DEVICE_OAUTH_FLAG') && appJs.includes('--app-offset-top') && appJs.includes('--vv-height'), 'app.js: нет safe-area/учёта клавиатуры');
  ok(appJs.includes('role="dialog"') && appJs.includes('aria-modal="true"'), 'app.js: нет aria-атрибутов модалок');
  ok(html.includes('accept=".json,.enc'), 'index.html: импорт не принимает .enc');
  ok(appJs.includes('yandex-logout') && appJs.includes('logoutYandexFromUi') && appJs.includes('Выйти из аккаунта Яндекса'), 'app.js: нет кнопки выхода из аккаунта Яндекса');
  ok(appJs.includes('await syncLocalNotifications();'), 'app.js не пересчитывает уведомления после синхронизации');
  ok(appJs.includes('vault-forgot') && appJs.includes('showVaultRecoveryScreen') && appJs.includes('vault-reset-do'), 'app.js: нет сброса сейфа с экрана блокировки');
  ok(appJs.includes('logout-cardminder') && appJs.includes('openLogoutCardMinderModal') && appJs.includes('performLogoutCardMinder'), 'app.js: нет выхода из CardMinder для смены пользователя');
  ok(appJs.includes('changePassphraseWithCurrentKey') && appJs.includes('vault-set-new-submit'), 'app.js: нет смены фразы без старой');
  ok(
    appJs.includes('renderPaymentsViewSwitch') &&
      appJs.includes('debt-subscriptions-stats') &&
      appJs.includes('debt-subscriptions-upcoming') &&
      appJs.includes('view-switch-bar') &&
      appJs.includes('ics-export-card') &&
      appJs.includes('Сохранить в календарь (.ics)') &&
      appJs.includes('filterIcsEvents'),
    'app.js: нет общего фильтра/статистики подписок/раздельного .ics',
  );
  ok(
    appJs.includes('subscriptionStatsOf') &&
      appJs.includes('data-scope="cards"') &&
      appJs.includes('data-scope="subscriptions"') &&
      appJs.includes('icsScopeCounts'),
    'app.js: нет статистики подписок/раздельного .ics',
  );
  ok(
    appJs.includes('openPaymentPickerModal') &&
      appJs.includes('renderPaymentPickerResults') &&
      appJs.includes('rankCardsForPayment') &&
      appJs.includes('open-payment-picker') &&
      appJs.includes('Какой картой платить сегодня?') &&
      appJs.includes('Записать трату этой картой') &&
      appJs.includes('grace-penalty-note') &&
      appJs.includes('renderGracePenaltyFields') &&
      appJs.includes('Цена пропуска грейса'),
    'app.js: нет Smart Card Picker / цены пропуска грейса',
  );
  ok(
    html.includes('<span>Карты</span>') &&
      html.includes('<span>Операции</span>') &&
      html.includes('<span>Счета</span>') &&
      html.includes('<span>Аналитика</span>') &&
      !html.includes('<span>Платежи</span>') &&
      !html.includes('<span>Бэкап</span>') &&
      !html.includes('<span>Долг</span>') &&
      html.includes('id="menu-btn"'),
    'index.html: нижний Tab Bar должен содержать 4 новые вкладки, а старые разделы — быть в меню шапки',
  );
  ok(
    !appJs.includes('screen-diagnostics') &&
      !appJs.includes('openScreenDiagnosticsModal') &&
      !appJs.includes('Диагностика экрана'),
    'app.js: диагностика экрана должна быть удалена',
  );
  ok(appJs.includes('applyStandaloneViewportHeight') && !appJs.includes('target * (iw / sw)'), 'app.js: масштабирование высоты не убрано');
  const css = read(ROOT, 'webapp/style.css');
  ok(
    css.includes('safe-area-inset-top') &&
      css.includes('safe-area-inset-bottom') &&
      css.includes('safe-area-inset-left') &&
      css.includes('safe-area-inset-right'),
    'style.css: не все safe-area inset',
  );
  ok(
    css.includes('(display-mode: standalone)') && css.includes('--app-height') && !css.includes('height: 100lvh'),
    'style.css: нет standalone --app-height',
  );
  ok(
    css.includes('--tap-size') && css.includes('min-height: var(--tap-size)'),
    'style.css: нет тап-таргетов 44px',
  );
  ok(
    css.includes('--toast-text') && css.includes('color: var(--toast-text)'),
    'style.css: текст toast не привязан к --toast-text (сливается в светлой теме)',
  );
  ok(
    css.includes('focus-visible') &&
      css.includes('orientation: landscape') &&
      css.includes('--vv-height') &&
      css.includes('--app-offset-top') &&
      css.includes('font-size: 16px'),
    'style.css: нет focus-visible/ландшафта/клавиатуры/16px полей',
  );
  ok(
    appJs.includes("DONATE_URL = 'https://pay.cloudtips.ru/p/a0b85197'") &&
      appJs.includes('function openDonateLink(url = DONATE_URL)') &&
      appJs.includes('Для перехода на страницу поддержки нужен интернет') &&
      appJs.includes('try_instant_view: false') &&
      appJs.includes('openExternalUrl') &&
      appJs.includes("window.open(target, '_blank', 'noopener,noreferrer')") &&
      appJs.includes('window.location.href = target'),
    'app.js: нет openDonateLink/ссылки поддержки или fallback-веток',
  );
  ok(
    appJs.includes('Поддержать развитие CardMinder') &&
      appJs.includes('Приложение полностью бесплатное. Добровольный донат помогает развивать проект.') &&
      appJs.includes('data-action="open-donate"') &&
      appJs.includes('>Поддержать</button>'),
    'app.js: нет карточки/кнопки «Поддержать»',
  );
  ok(
    css.includes('.donate-card') &&
      css.includes('var(--accent-soft)') &&
      css.includes('.donate-btn'),
    'style.css: нет стилей карточки поддержки на CSS-переменных',
  );
  ok(appJs.includes('applyStandaloneViewportHeight') && appJs.includes('--app-height'), 'app.js: нет JS-высоты standalone');
  ok(html.includes('name="cardminder-version"'), 'index.html: нет meta версии');
  const icsBundlePart = bundle;
  ok(icsBundlePart.includes('BEGIN:VALARM') && icsBundlePart.includes('TRIGGER;VALUE=DATE-TIME:'), 'в бандле нет VALARM для .ics');
  ok(!/Банк\s*\*[0-9]{4}/.test(bundle), 'в бандле есть номера реальных карт');
  ok(!/\b\d{9,}\b/.test(bundle), 'в бандле есть 9+ значные идентификаторы');
  ok(/https?:\/\/(?!cloud-api\.yandex\.net|www\.googleapis\.com|proverkacheka\.com)/.test(bundle) === false, 'в бандле есть посторонние внешние URL');
  ok(!/token"\s*:\s*"[0-9a-f]{32,}"/.test(bundle), 'в бандле есть токен');

  console.log(`ALL PWA BUILD TESTS PASSED (${checks} assertions)`);
} finally {
  fs.rmSync(outA, { recursive: true, force: true });
  fs.rmSync(outB, { recursive: true, force: true });
}

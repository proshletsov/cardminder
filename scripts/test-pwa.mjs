// Проверка сборки PWA CardMinder: относительные пути, подпапка Pages,
// версия кэша SW на каждую сборку, precache, иконки, offline-бандл.
// Запуск: node scripts/test-pwa.mjs

import fs from 'node:fs';
import path from 'node:path';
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

try {
  runBuild(outA, 'test-build-a');
  runBuild(outB, 'test-build-b');

  /* 1. Обязательные файлы и иконки */
  for (const rel of [
    'index.html',
    'style.css',
    'app.js',
    'standalone-config.js',
    'backend.bundle.js',
    'pwa-register.js',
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

  /* 2. index.html: только относительные пути, PWA-теги, offline-бэкенд */
  const html = read(outA, 'index.html');
  ok(html.includes('href="./manifest.webmanifest"'), 'нет относительного manifest');
  ok(html.includes('href="./icons/apple-touch-icon.png"'), 'нет apple-touch-icon');
  ok(html.includes('href="./icons/icon-192.png"'), 'нет favicon 192');
  ok(html.includes('name="apple-mobile-web-app-capable"'), 'нет apple-mobile-web-app-capable');
  ok(html.includes('name="apple-mobile-web-app-status-bar-style"'), 'нет iOS status bar meta');
  ok(html.includes('src="./backend.bundle.js"'), 'не подключён offline-бэкенд');
  ok(html.includes('src="./pwa-register.js"'), 'не подключена регистрация SW');
  ok(html.includes('src="./app.js"') && html.includes('href="./style.css?v='), 'скрипт/стиль не относительные или style.css без версии');
  ok(html.includes('href="./style.css?v=test-build-a"'), 'style.css без версии сборки в query');
  ok(!/(?:href|src)="\/(?!\/)/.test(html), 'в index.html есть абсолютные пути от корня');
  ok(!html.includes('__'), 'в index.html остались плейсхолдеры');
  ok(html.includes('<script>window.CARDMINDER_PWA = true;</script>'), 'нет маркера PWA в index.html');
  const markerPos = html.indexOf('window.CARDMINDER_PWA = true');
  const telegramPos = html.indexOf('telegram-web-app.js');
  ok(markerPos > 0 && (telegramPos < 0 || markerPos < telegramPos), 'маркер PWA должен идти до Telegram-условия');
  ok(html.includes('!window.CARDMINDER_PWA'), 'условие загрузки Telegram не учитывает PWA');
  const appJs = read(outA, 'app.js');
  ok(appJs.includes('IS_PWA && HAS_LOCAL_BACKEND') && appJs.includes("APP_MODE = 'local'"), 'app.js не умеет включать локальный режим PWA');
  ok(appJs.includes('HAS_LOCAL_BACKEND') && appJs.includes('CARDMINDER_PWA'), 'app.js не определяет PWA-режим');
  ok(appJs.includes('navigator.share') && appJs.includes('navigator.canShare'), 'app.js не использует Web Share API');
  ok(appJs.includes('await deliverFile') && appJs.includes('openFileShareModal'), 'app.js не имеет fallback-доставки файлов');
  ok(appJs.includes('data:text/calendar;charset=utf-8,') && appJs.includes('window.location.href = dataUrl'), 'app.js: iOS .ics не открывается прямым data:text/calendar');
  ok(appJs.includes('iosCalendar: true') && appJs.includes('allowShare: false'), 'app.js: .ics не отключён от navigator.share');
  ok(appJs.includes('Добавить в Календарь'), 'app.js: нет кнопки «Добавить в Календарь»');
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
  ok(!swA.includes('__CACHE_VERSION__') && !swA.includes('__PRECACHE__'), 'в sw.js остались плейсхолдеры');
  const m = /const PRECACHE_URLS = (\[[\s\S]*?\]);/.exec(swA);
  ok(Boolean(m), 'в sw.js не найден PRECACHE_URLS');
  const precache = JSON.parse(m[1]);
  ok(precache.every((u) => u.startsWith('./')), 'в precache есть не относительный URL');
  for (const url of precache) {
    if (url === './') continue;
    ok(fs.existsSync(path.join(outA, url.slice(2))), `precache ссылается на отсутствующий ${url}`);
  }
  ok(precache.includes('./index.html') && precache.includes('./app.js') && precache.includes('./backend.bundle.js'), 'неполный precache');
  const swCheck = spawnSync(process.execPath, ['--check', path.join(outA, 'sw.js')], { encoding: 'utf8' });
  eq(swCheck.status, 0, 'sw.js синтаксическая ошибка');

  /* 5. version.json и .nojekyll */
  const verA = JSON.parse(read(outA, 'version.json'));
  const verB = JSON.parse(read(outB, 'version.json'));
  eq(verA.version, 'test-build-a', 'version.json A');
  eq(verB.version, 'test-build-b', 'version.json B');
  ok(verA.built_at && !Number.isNaN(Date.parse(verA.built_at)), 'version.json без built_at');
  eq(read(outA, '.nojekyll'), '', '.nojekyll не пустой');

  /* 6. Offline-бандл: ядро на месте, секретов и реальных данных нет */
  const bundle = read(outA, 'backend.bundle.js');
  ok(bundle.includes('CardMinderBackend'), 'backend.bundle.js не регистрирует CardMinderBackend');
  ok(bundle.includes('buildNotificationSchedule'), 'в бандле нет buildNotificationSchedule');
  ok(bundle.includes('cardminder-pwa') && bundle.includes('indexedDB'), 'в бандле нет браузерного IndexedDB-хранилища');
  ok(bundle.includes('cardminder-vault-v1') && bundle.includes('vault'), 'в бандле нет шифрования сейфа');
  ok(bundle.includes('webauthn-prf') && bundle.includes('indexeddb-key') && bundle.includes('android-keystore'), 'в бандле нет быстрой разблокировки');
  ok(bundle.includes('app:/vault.enc') && bundle.includes('cardminder:owners'), 'в бандле нет sync/owners');
  ok(appJs.includes('openOwnersEditorModal') && appJs.includes('saveOwners'), 'app.js не умеет редактировать владельцев');
  ok(appJs.includes('YANDEX_OAUTH_CLIENT_ID_DEFAULT') && appJs.includes('yandex-sync-now'), 'app.js не умеет синхронизацию Яндекс Диска');
  ok(appJs.includes('yandex-backups') && appJs.includes('openYandexBackupsModal') && appJs.includes('sync-restore-backup'), 'app.js: нет восстановления из бэкапов Яндекса');
  ok(appJs.includes('openBackupExportModal') && appJs.includes('export-backup-encrypted') && appJs.includes('downloadEncryptedBackup'), 'app.js: нет зашифрованного экспорта/предупреждения JSON');
  ok(appJs.includes('yandex-logout') && appJs.includes('logoutYandexFromUi') && appJs.includes('Выйти из аккаунта Яндекса'), 'app.js: нет кнопки выхода из аккаунта Яндекса');
  ok(appJs.includes('await syncLocalNotifications();'), 'app.js не пересчитывает уведомления после синхронизации');
  ok(appJs.includes('vault-forgot') && appJs.includes('showVaultRecoveryScreen') && appJs.includes('vault-reset-do'), 'app.js: нет сброса сейфа с экрана блокировки');
  ok(appJs.includes('logout-cardminder') && appJs.includes('openLogoutCardMinderModal') && appJs.includes('performLogoutCardMinder'), 'app.js: нет выхода из CardMinder для смены пользователя');
  ok(appJs.includes('changePassphraseWithCurrentKey') && appJs.includes('vault-set-new-submit'), 'app.js: нет смены фразы без старой');
  const css = read(outA, 'style.css');
  ok(
    css.includes('safe-area-inset-top') &&
      css.includes('safe-area-inset-bottom') &&
      css.includes('safe-area-inset-left') &&
      css.includes('safe-area-inset-right'),
    'style.css: не все safe-area inset',
  );
  const icsBundlePart = read(outA, 'backend.bundle.js');
  ok(icsBundlePart.includes('BEGIN:VALARM') && icsBundlePart.includes('TRIGGER;VALUE=DATE-TIME:'), 'в бандле нет VALARM для .ics');
  ok(!/Банк\s*\*[0-9]{4}/.test(bundle), 'в бандле есть номера реальных карт');
  ok(!/\b\d{9,}\b/.test(bundle), 'в бандле есть 9+ значные идентификаторы');
  ok(/https?:\/\/(?!cloud-api\.yandex\.net)/.test(bundle) === false, 'в бандле есть посторонние внешние URL');
  ok(!/token"\s*:\s*"[0-9a-f]{32,}"/.test(bundle), 'в бандле есть токен');

  console.log(`ALL PWA BUILD TESTS PASSED (${checks} assertions)`);
} finally {
  fs.rmSync(outA, { recursive: true, force: true });
  fs.rmSync(outB, { recursive: true, force: true });
}

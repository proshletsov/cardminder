// Публичная проверка исходников CardMinder (PWA + Android + общее ядро).
// Запуск: node scripts/verify-pwa.mjs (входит в npm run check:pwa).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

let failed = 0;
const checks = [];
function check(name, fn) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail: detail || 'OK' });
  } catch (err) {
    failed++;
    checks.push({ name, ok: false, detail: err && err.message ? err.message : String(err) });
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
function read(rel) {
  const full = path.join(ROOT, rel);
  assert(fs.existsSync(full), `нет файла ${rel}`);
  return fs.readFileSync(full, 'utf8');
}
// Исходники UI в собранном виде (webapp/app.js минифицируется и теряет имена) —
// проверки на наличие фич идут по читаемому исходнику.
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
    .map((rel) => read(rel))
    .join('\n');
}
function pngSize(rel) {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  assert(buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG', `${rel}: не PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const PUBLIC_FILES = [
  'package.json',
  'README.md',
  '.gitignore',
  '.github/workflows/deploy-pages.yml',
  '.github/workflows/release-apk.yml',
  'webapp/index.html',
  'webapp/style.css',
  'webapp/app.js',
  'webapp/style.min.css',
  'webapp/src/main.js',
  'webapp/src/constants.js',
  'webapp/src/color.js',
  'webapp/src/format.js',
  'webapp/src/debug.js',
  'webapp/src/telegram.js',
  'webapp/src/reminders.js',
  'webapp/oauth-google.html',
  'webapp/manifest.webmanifest',
  'webapp/pwa-register.js',
  'webapp/sw.template.js',
  'webapp/icons/apple-touch-icon.png',
  'webapp/icons/icon-192.png',
  'webapp/icons/icon-512.png',
  'webapp/icons/icon-maskable-512.png',
  'scripts/build-pwa.mjs',
  'scripts/build-app.mjs',
  'scripts/build-offline-bundle.mjs',
  'scripts/build-apk.sh',
  'scripts/serve-pwa.mjs',
  'scripts/test-device-unlock.mjs',
  'scripts/test-format.mjs',
  'scripts/test-initdata.mjs',
  'scripts/test-reminders.mjs',
  'scripts/test-templates.mjs',
  'scripts/test-subscriptions.mjs',
  'scripts/test-picker.mjs',
  'scripts/test-telegram-env.mjs',
  'scripts/mock-loader.mjs',
  'scripts/mock-sdk.mjs',
  'scripts/mock-config.mjs',
  'scripts/mock-seed.mjs',
  'scripts/test-google-oauth.mjs',
  'scripts/test-google-drive.mjs',
  'scripts/test-ics.mjs',
  'scripts/test-offline.mjs',
  'scripts/test-owners.mjs',
  'scripts/test-pwa.mjs',
  'scripts/test-sync.mjs',
  'scripts/test-security.mjs',
  'scripts/csp-finalize.mjs',
  'scripts/test-vault.mjs',
  'scripts/verify-pwa.mjs',
  'tests/e2e.spec.mjs',
  'playwright.config.mjs',
  'standalone/device-unlock.js',
  'standalone/local-backend-entry.js',
  'standalone/local-config.js',
  'standalone/local-seed.js',
  'standalone/local-sdk.js',
  'standalone/vault-crypto.js',
  'standalone/yandex-sync.js',
  'standalone/exports.js',
  'standalone/google-drive.js',
  'tgcloud/lib/access.js',
  'tgcloud/lib/cards.js',
  'tgcloud/lib/dates.js',
  'tgcloud/lib/format.js',
  'tgcloud/lib/google-oauth.js',
  'tgcloud/lib/ics.js',
  'tgcloud/lib/initdata.js',
  'tgcloud/lib/ledger.js',
  'tgcloud/lib/money.js',
  'tgcloud/lib/notify.js',
  'tgcloud/lib/owners.js',
  'tgcloud/lib/picker.js',
  'tgcloud/lib/posting.js',
  'tgcloud/lib/receipt-qr.js',
  'tgcloud/lib/receipts.js',
  'tgcloud/lib/reminders-store.js',
  'tgcloud/lib/store.js',
  'tgcloud/lib/yandex-backup.js',
  'tgcloud/endpoints/addSpending.js',
  'tgcloud/endpoints/advanceSubscription.js',
  'tgcloud/endpoints/deleteAccount.js',
  'tgcloud/endpoints/deleteCard.js',
  'tgcloud/endpoints/deleteSubscription.js',
  'tgcloud/endpoints/deleteTransaction.js',
  'tgcloud/endpoints/exportData.js',
  'tgcloud/endpoints/exportIcs.js',
  'tgcloud/endpoints/fetchReceiptDetails.js',
  'tgcloud/endpoints/getState.js',
  'tgcloud/endpoints/getTransactionsMonth.js',
  'tgcloud/endpoints/googleOAuth.js',
  'tgcloud/endpoints/importData.js',
  'tgcloud/endpoints/payCard.js',
  'tgcloud/endpoints/quickEdit.js',
  'tgcloud/endpoints/reconcileSplit.js',
  'tgcloud/endpoints/reminders.js',
  'tgcloud/endpoints/saveAccount.js',
  'tgcloud/endpoints/saveCard.js',
  'tgcloud/endpoints/saveOwners.js',
  'tgcloud/endpoints/saveSettings.js',
  'tgcloud/endpoints/saveSubscription.js',
  'tgcloud/endpoints/saveTransaction.js',
  'tgcloud/endpoints/syncBackupToYandex.js',
  'tgcloud/endpoints/testNotify.js',
  'tgcloud/endpoints/undoPayment.js',
  'tgcloud/endpoints/updateTransactionReceipt.js',
  'android/AndroidManifest.xml',
  'android/java/com/cardminder/app/BootReceiver.java',
  'android/java/com/cardminder/app/LocalNotificationReceiver.java',
  'android/java/com/cardminder/app/LocalNotificationScheduler.java',
  'android/java/com/cardminder/app/LocalStore.java',
  'android/java/com/cardminder/app/MainActivity.java',
  'android/java/com/cardminder/app/PollScheduler.java',
  'android/java/com/cardminder/app/WebBridge.java',
  'android/res/drawable/ic_launcher.xml',
  'android/res/drawable/ic_notification.xml',
  'android/res/values/strings.xml',
  'android/res/values/styles.xml',
];

check('Ключевые файлы PWA/Android/ядра', () => {
  for (const rel of PUBLIC_FILES) read(rel);
  return `${PUBLIC_FILES.length} файлов на месте`;
});

check('manifest.webmanifest: относительные пути для подпапки Pages', () => {
  const manifest = JSON.parse(read('webapp/manifest.webmanifest'));
  assert(manifest.start_url === './', 'start_url должен быть "./"');
  assert(manifest.scope === './', 'scope должен быть "./"');
  assert(manifest.id === './', 'id должен быть "./"');
  assert(manifest.display === 'standalone', 'display должен быть standalone');
  const sizes = new Set();
  for (const icon of manifest.icons || []) {
    assert(typeof icon.src === 'string' && icon.src.startsWith('./'), `иконка не относительная: ${icon.src}`);
    assert(icon.type === 'image/png', `неверный тип иконки: ${icon.src}`);
    sizes.add(icon.sizes);
  }
  assert(sizes.has('192x192') && sizes.has('512x512'), 'нет иконок 192/512');
  assert((manifest.icons || []).some((i) => i.purpose === 'maskable'), 'нет maskable-иконки');
  return `иконок: ${(manifest.icons || []).length}, start_url=./, scope=./, display=standalone`;
});

check('Иконки PNG (размеры и apple-touch-icon)', () => {
  const expected = {
    'webapp/icons/apple-touch-icon.png': 180,
    'webapp/icons/icon-192.png': 192,
    'webapp/icons/icon-512.png': 512,
    'webapp/icons/icon-maskable-512.png': 512,
  };
  for (const [rel, size] of Object.entries(expected)) {
    const s = pngSize(rel);
    assert(s.width === size && s.height === size, `${rel}: ${s.width}x${s.height}, ожидалось ${size}`);
  }
  return '180/192/512/512 OK';
});

check('SW-шаблон и PWA-регистрация', () => {
  const sw = read('webapp/sw.template.js');
  assert(sw.includes('__CACHE_VERSION__') && sw.includes('__PRECACHE__'), 'нет плейсхолдеров сборки');
  assert(sw.includes('skipWaiting') && sw.includes('clients.claim'), 'нет активации новой версии');
  assert(
    sw.includes('precacheAll') &&
      !sw.includes('cache.addAll(') &&
      sw.includes('new URL(url, base)') &&
      sw.includes('cache.put(new Request(absolute)'),
    'SW: precache должен быть по абсолютным URL и без all-or-nothing cache.addAll',
  );
  assert(
    sw.includes("req.mode === 'navigate'") &&
      sw.includes("req.destination === 'document'") &&
      sw.includes('ignoreSearch: true') &&
      sw.includes('matchCachedIndex') &&
      sw.includes('redirected') &&
      sw.includes('Response.error()'),
    'SW: нет безопасного cache-first/fallback навигации при redirect/ошибке fetch',
  );
  const navStart = sw.indexOf('async function handleNavigate');
  const navEnd = sw.indexOf('async function handleAsset');
  assert(
    navStart >= 0 && navEnd > navStart && !sw.slice(navStart, navEnd).includes('return Response.error'),
    'SW: handleNavigate не должен пробрасывать Response.error() (ERR_FAILED)',
  );
  const reg = read('webapp/pwa-register.js');
  assert(reg.includes("register('./sw.js'") && reg.includes("scope: './'"), 'SW регистрируется не относительно');
  assert(reg.includes('updateViaCache') && reg.includes('controllerchange'), 'нет авто-обновления SW');
  assert(reg.includes('startRegistration') && reg.includes('navigator.onLine'), 'SW регистрация не ранняя/без онлайн-проверки');
  assert(
    reg.includes('tgWebAppPlatform=tdesktop') &&
      reg.includes('tdesktop') &&
      reg.includes('unregister'),
    'pwa-register.js: нет отказа/снятия SW в Telegram Desktop',
  );
  const html = read('webapp/index.html');
  assert(html.includes('viewport-fit=cover'), 'index.html: нет viewport-fit=cover для iOS');
  assert(
    html.includes('hasLaunchData') &&
      html.includes('s.async = true') &&
      html.includes('CARDMINDER_TG_SCRIPT') &&
      !html.includes('document.write'),
    'index.html: telegram-web-app.js должен грузиться асинхронно и только при Telegram-контексте',
  );
  assert(
    html.includes('CARDMINDER_PWA') && html.includes('CardMinderAndroid'),
    'index.html: нет PWA/Android-исключения для офлайн-режима',
  );
  assert(
    html.includes('TelegramWebviewProxy'),
    'index.html: нет загрузки скрипта при iOS-мосте TelegramWebviewProxy',
  );
  return 'шаблон SW, регистрация, viewport-fit=cover и безопасный Telegram-загрузчик на месте';
});

check('Шаблоны карт, унифицированные типы и cash_allowance', () => {
  const constants = read('webapp/src/constants.js');
  for (const label of [
    'Альфа-Банк · 100 дней',
    'ВТБ · 110 дней',
    'Сбер · 120 дней',
    'Газпромбанк · 180 дней',
    'Райффайзенбанк · 110 дней',
    'Росбанк · 120 на ВСЁ',
    'ОТП Банк · 120 дней',
    'Почта Банк · Вездедоход',
    'МКБ · Можно больше',
    'МТС Банк · МТС Деньги',
    'Совкомбанк · Халва',
    'Ozon · Рассрочка',
    'Порублю · М.Видео / Эльдорадо',
    'WB Кошелёк / Сбер Фикс',
  ]) {
    assert(constants.includes(label), `constants.js: нет шаблона ${label}`);
  }
  for (const marker of [
    'tranche_monthly',
    'end_of_month',
    'cash_allowance',
    'first_month_limit',
    'reset_type',
    'allowed_channels',
    'CASH_ALLOWANCE_LIMIT_PRESETS',
    '50 000 ₽ (База)',
    '100 000 ₽ (Pro)',
    '200 000 ₽ (Premium)',
    'installment_rule',
    'grace_cycles',
    'grace_start_day',
  ]) {
    assert(constants.includes(marker), `constants.js: нет поля/типа ${marker}`);
  }
  const cards = read('tgcloud/lib/cards.js');
  for (const marker of [
    'tranche_monthly',
    'end_of_month',
    'fixedCycleGraceDue',
    'floatingGraceDueFrom',
    'monthlyTrancheDueDate',
    'buildInstallmentSchedule',
    'cashAllowanceView',
    'cash_allowance_remaining',
    'cash_allowance_exceeded',
    'operation_type',
    'grace_extension_days',
    'grace_extension_cost',
  ]) {
    assert(cards.includes(marker), `cards.js: нет логики ${marker}`);
  }
  const main = readAppSrc();
  for (const marker of [
    'renderCashAllowanceFields',
    'cash_monthly_limit',
    'cash_first_month_limit',
    'cash_reset_type',
    'cash_allowed_channels',
    'CASH_ALLOWANCE_LIMIT_PRESETS',
    'cash-limit-chip',
    'cash-limit-chips',
    'grace_extension_days',
    'grace_extension_cost',
    'grace-extension-note',
    'operation_type',
    'cash-allowance-note',
    'installment_interval',
  ]) {
    assert(main.includes(marker), `main.js: нет UI cash_allowance/шаблонов ${marker}`);
  }
  const css = read('webapp/style.css');
  assert(css.includes('.cash-allowance-note.danger'), 'style.css: нет стиля предупреждения лимита');
  assert(
    css.includes('.cash-limit-chip') && css.includes('.grace-extension-note'),
    'style.css: нет стилей чипов лимита/продления грейса',
  );
  return 'шаблоны (14+), новые типы, поля и UI cash_allowance на месте';
});

check('Поиск и фильтр шаблонов карт в модалке «Добавить карту»', () => {
  const constants = read('webapp/src/constants.js');
  for (const marker of [
    'normalizeTemplateSearch',
    'TEMPLATE_GROUPS',
    'filterCardTemplates',
    'Кредитки',
    'Рассрочки и BNPL',
    'тинькофф',
    'вайлдберриз',
    'мвидео',
    'эльдорадо',
    'гпб',
    'райф',
  ]) {
    assert(constants.includes(marker), `constants.js: нет поиска/фильтра шаблонов ${marker}`);
  }
  const main = readAppSrc();
  for (const marker of [
    'template-search',
    'Поиск банка или шаблона...',
    'template-chips',
    'template-chip',
    'renderTemplateList',
    'set-template-group',
    'clear-template-search',
    'reset-template-filter',
    'template-empty',
    'Ничего не найдено',
    'Сбросить фильтр',
    "state.templateQuery = ''",
    "state.templateGroup = 'all'",
    'handleModalInput',
  ]) {
    assert(main.includes(marker), `main.js: нет UI поиска/фильтра шаблонов ${marker}`);
  }
  const css = read('webapp/style.css');
  for (const marker of [
    '.template-search-input',
    '.template-search-clear',
    '.template-chips',
    '.template-chip.active',
    '.template-empty',
    '.modal-actions.single',
    'var(--accent-soft)',
    'var(--border-strong)',
  ]) {
    assert(css.includes(marker), `style.css: нет стилей поиска/фильтра шаблонов ${marker}`);
  }
  return 'поиск по label/hint/синонимам, чипы Кредитки/Рассрочки, пустое состояние и стили на месте';
});

check('Telegram Mini App окружение и уведомления', () => {
  const telegram = read('webapp/src/telegram.js');
  assert(
    telegram.includes('is-tg-miniapp') &&
      telegram.includes('applyTelegramMiniAppUi') &&
      telegram.includes('--tg-viewport-safe-area-inset-') &&
      telegram.includes('BackButton') &&
      telegram.includes('initData'),
    'telegram.js: нет is-tg-miniapp/safe-area/BackButton/initData',
  );
  assert(
    telegram.includes('hasIosTelegramBridge') &&
      telegram.includes('TelegramWebviewProxy'),
    'telegram.js: нет iOS-моста TelegramWebviewProxy',
  );
  const main = readAppSrc();
  assert(
    main.includes('waitForTelegramScript') &&
      main.includes('getInitData') &&
      main.includes('handleTelegramBack') &&
      main.includes('queueTelegramNotifications'),
    'main.js: нет интеграции Telegram-окружения/BackButton/напоминаний',
  );
  assert(
    main.includes('tgWebAppPlatform=tdesktop') &&
      main.includes('unregisterServiceWorkersForDesktop') &&
      main.includes('getRegistrations') &&
      main.includes('unregister'),
    'main.js: нет снятия Service Worker в Telegram Desktop',
  );
  assert(
    main.includes('tg-notify-toggle') &&
      main.includes('tg-notify-test') &&
      main.includes('Уведомления в Telegram') &&
      main.includes('Проверить уведомление'),
    'main.js: нет переключателя/кнопки проверки уведомлений',
  );
  assert(
    main.includes('isTelegramMiniApp(tg)') &&
      main.includes("APP_MODE = 'telegram'") &&
      main.includes("APP_MODE = 'local'") &&
      main.includes('isTelegramWebViewWithoutInitData'),
    'main.js: нет выбора облачного/локального режима по Telegram-контексту',
  );
  const reminders = read('webapp/src/reminders.js');
  assert(
    reminders.includes('text/plain') &&
      reminders.includes('CardMinder: приближается плановая дата платежа') &&
      reminders.includes('buildNeutralReminders') &&
      reminders.includes('initData'),
    'reminders.js: нет обезличенного текста/simple-request text/plain/initData',
  );
  const css = read('webapp/style.css');
  assert(
    css.includes('body.is-tg-miniapp') &&
      css.includes('--tg-viewport-safe-area-inset-top') &&
      css.includes('--tg-viewport-safe-area-inset-bottom'),
    'style.css: нет is-tg-miniapp/safe-area переменных Telegram',
  );
  const initdata = read('tgcloud/lib/initdata.js');
  assert(
    initdata.includes('WebAppData') &&
      initdata.includes('auth_date') &&
      initdata.includes('bad_signature') &&
      initdata.includes('maxAgeSec'),
    'initdata.js: нет HMAC-SHA256 проверки initData/свежести',
  );
  const store = read('tgcloud/lib/reminders-store.js');
  assert(
    store.includes('cardminder:reminders:') &&
      store.includes('NEUTRAL_REMINDER_TEXT') &&
      store.includes('replaceUserReminders') &&
      store.includes('MAX_REMINDERS_PER_USER'),
    'reminders-store.js: нет per-user replace-all хранилища',
  );
  const endpoint = read('tgcloud/endpoints/reminders.js');
  assert(
    endpoint.includes('verifyTelegramInitData') &&
      endpoint.includes('parseReminderInput') &&
      endpoint.includes('replaceUserReminders') &&
      endpoint.includes('test === true') &&
      endpoint.includes('NOTIFY_TOKEN'),
    'reminders endpoint: нет проверки initData/парсинга text/plain/replace-all',
  );
  return 'telegram.js, is-tg-miniapp, safe-area, BackButton, initData, reminders endpoint/store OK';
});

check('Google Диск: OAuth-прокси, Drive API v3 и бессерверный UI', () => {
  const constants = read('webapp/src/constants.js');
  for (const marker of [
    'GOOGLE_OAUTH_REDIRECT_URI',
    'GOOGLE_CLIENT_ID_STORAGE',
    'GOOGLE_OAUTH_STATE_KEY',
    'GOOGLE_OAUTH_CALLBACK_KEY',
    'oauth-google.html',
  ]) {
    assert(constants.includes(marker), `constants.js: нет ${marker}`);
  }
  const oauthLib = read('tgcloud/lib/google-oauth.js');
  for (const marker of [
    'accounts.google.com',
    'oauth2.googleapis.com',
    'drive.appdata',
    'authorization_code',
    'refresh_token',
    'buildGoogleImplicitAuthUrl',
    'buildGoogleCodeAuthUrl',
    'parseGoogleOAuthInput',
    'exchangeGoogleCode',
    'refreshGoogleAccessToken',
    'handleGoogleOAuthAction',
    "action === 'config'",
    "action === 'exchange'",
    "action === 'refresh'",
    'BAD_REDIRECT_URI',
  ]) {
    assert(oauthLib.includes(marker), `google-oauth.js: нет ${marker}`);
  }
  const endpoint = read('tgcloud/endpoints/googleOAuth.js');
  for (const marker of [
    'fetch as sdkFetch',
    'ctx?.initData?.user?.id',
    'UNAUTHORIZED',
    'handleGoogleOAuthAction',
    'handleGoogleOAuthRequest',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'ALLOWED_REDIRECT_URIS',
  ]) {
    assert(endpoint.includes(marker), `googleOAuth endpoint: нет ${marker}`);
  }
  assert(
    !endpoint.includes('assertOwner'),
    'googleOAuth endpoint не должен ограничивать доступ только владельцем',
  );
  const drive = read('standalone/google-drive.js');
  for (const marker of [
    'www.googleapis.com/drive/v3',
    'upload/drive/v3',
    'appDataFolder',
    'cardminder-vault.enc',
    'cardminder-backup-',
    'multipart/related',
    'validateGoogleDriveToken',
    'backupGoogleDriveVault',
    'restoreGoogleDriveVault',
  ]) {
    assert(drive.includes(marker), `google-drive.js: нет ${marker}`);
  }
  const localSdk = read('standalone/local-sdk.js');
  for (const marker of [
    'google-drive.js',
    'cardminder_google_token_v1',
    'cardminder_google_drive_v1',
    'googleDrive',
    'refreshTokens',
    'requires_reauth',
    'GOOGLE_TOKEN_KEY',
    'googleDriveConnect',
    'STATE_MISMATCH',
    'Проверка state не пройдена',
  ]) {
    assert(localSdk.includes(marker), `local-sdk.js: нет Google-интеграции ${marker}`);
  }
  const main = readAppSrc();
  for (const marker of [
    'renderGoogleDriveHtml',
    'startGoogleOAuth',
    'completeGoogleOAuthPayload',
    'google-oauth-submit-manual',
    'Требуется повторная авторизация',
    'buildGoogleImplicitAuthUrl',
    'buildGoogleCodeAuthUrl',
    'googleOAuth',
    'refreshGoogleTokensViaServer',
    'validateGoogleOAuthState',
    'isValidGoogleOAuthState',
    'connectGoogleDriveTokens',
  ]) {
    assert(main.includes(marker), `main.js: нет Google-UI/OAuth ${marker}`);
  }
  const page = read('webapp/oauth-google.html');
  for (const marker of [
    'postMessage',
    'cardminder_google_oauth_callback_v1',
    'manual-input',
    'Скопировать',
    'access_token',
    'code',
  ]) {
    assert(page.includes(marker), `oauth-google.html: нет ${marker}`);
  }
  const appHtml = read('webapp/index.html');
  assert(
    !appHtml.includes('standalone-config') &&
      !appHtml.includes('CARDMINDER_STANDALONE') &&
      !main.includes('APP_SERVER') &&
      !main.includes('setup-server-connect') &&
      !main.includes('Адрес сервера'),
    'в публичном UI/config остались поля собственного сервера',
  );
  const buildPwa = read('scripts/build-pwa.mjs');
  assert(
    buildPwa.includes("copyFile('webapp/oauth-google.html'") &&
      buildPwa.includes('CARDMINDER_GOOGLE_CLIENT_ID'),
    'build-pwa: нет копирования oauth-google.html/передачи Google Client ID',
  );
  const buildApk = read('scripts/build-apk.sh');
  assert(
    buildApk.includes('oauth-google.html') &&
      buildApk.includes('CARDMINDER_GOOGLE_CLIENT_ID'),
    'build-apk: нет oauth-google.html/Google Client ID',
  );
  return 'OAuth-прокси, Drive API v3, шифрованный токен, oauth-google.html и UI Google Диска на месте';
});

check('Подписки и регулярные платежи: каталог, backend, UI и Zero-Knowledge', () => {
  const constants = read('webapp/src/constants.js');
  for (const marker of [
    'SUBSCRIPTION_TEMPLATES',
    'filterSubscriptionTemplates',
    'addMonthsClamped',
    'Яндекс Плюс',
    'СберПрайм',
    'Кинопоиск',
    'ChatGPT Plus',
    'Claude Pro',
    'Netflix',
    'VPN / Прокси',
    'OpenCode Go',
    'Google Gemini',
    'Газпром Бонус',
    'SUBSCRIPTION_CURRENCIES',
  ]) {
    assert(constants.includes(marker), `constants.js: нет каталога подписок ${marker}`);
  }
  const cards = read('tgcloud/lib/cards.js');
  for (const marker of [
    'SUBSCRIPTION_PERIODS',
    'nextSubscriptionDate',
    'saveSubscription',
    'deleteSubscription',
    'advanceSubscription',
    'enrichSubscription',
    'computeSubscriptionSummary',
    'subscription_summary',
    'Окончание пробного периода подписки',
    'Списание за подписку',
    'INVALID_CURRENCY',
    'monthly_load_by_currency',
    'long_term_total_by_currency',
    'normalizeSubscriptionCardId',
    'INVALID_CARD_ID',
    'getUpcomingSubscriptionCharges',
    'subscriptions_need',
  ]) {
    assert(cards.includes(marker), `cards.js: нет логики подписок ${marker}`);
  }
  const store = read('tgcloud/lib/store.js');
  assert(
    store.includes('cardminder:subscriptions') && store.includes('mutateSubscriptions'),
    'store.js: нет KV-ключа/мутатора подписок',
  );
  const ics = read('tgcloud/lib/ics.js');
  assert(ics.includes('subscription:') && ics.includes('Подписка'), 'ics.js: нет событий подписок');
  for (const name of ['saveSubscription', 'deleteSubscription', 'advanceSubscription']) {
    const endpoint = read(`tgcloud/endpoints/${name}.js`);
    assert(
      endpoint.includes('assertOwner') && endpoint.includes(name),
      `endpoint ${name}: нет проверки владельца/вызова`,
    );
  }
  const entry = read('standalone/local-backend-entry.js');
  for (const marker of ['saveSubscription', 'deleteSubscription', 'advanceSubscription']) {
    assert(entry.includes(marker), `local-backend-entry: нет обработчика ${marker}`);
  }
  const main = readAppSrc();
  for (const marker of [
    'renderSubscriptionsSection',
    'openSubscriptionPickerModal',
    'openSubscriptionEditModal',
    'subscription-search',
    'subscription-form',
    'Триал до',
    'Оплачено до',
    'Оплачено надолго',
    'Расход в месяц',
    'saveSubscription',
    'deleteSubscription',
    'advanceSubscription',
    'Своя подписка',
    'sub-trial-1m',
    'sub-trial-3m',
    'sub-trial-custom',
    'set-payments-view',
    'payments-topbar',
    'payments-quick-btn',
    'cardminder_payments_view',
    'sub-currency-chip',
    'currency-chip',
    'subscription-currency',
    'formatCurrencyTotals',
    'formatCurrencyAmount',
    'subscription-card',
    'card_id: String(fd.get',
    'subscription-badge-card',
  ]) {
    assert(main.includes(marker), `main.js: нет UI подписок ${marker}`);
  }
  const css = read('webapp/style.css');
  for (const marker of [
    '.subscriptions-section',
    '.subscription-badge-trial',
    '.subscription-badge-long',
    '.subscription-search-input',
    '.subscription-trial-box',
    '.subscription-long-term',
    '.payments-topbar',
    '.payments-view-switch',
    '.payments-view-btn',
    '.payments-quick-btn',
    '.currency-chip',
    '.currency-chips',
    '.subscription-badge-card',
  ]) {
    assert(css.includes(marker), `style.css: нет стилей подписок ${marker}`);
  }
  return 'каталог/поиск, модель и endpoints подписок, UI, .ics и стили на месте';
});

check('Smart Card Picker и цена пропуска грейса', () => {
  const picker = read('tgcloud/lib/picker.js');
  for (const marker of [
    'normalizeInterestRate',
    'normalizeGraceType',
    'normalizeFrozen',
    'calculateMissedGracePenalty',
    'rankCardsForPayment',
    'DEFAULT_INTEREST_RATE',
    'risk_gap',
    'profit',
    'graceExtensionDueDate',
    'calculateCarouselProfit',
    'resolveSubscriptionRubAmount',
    'getUpcomingSubscriptionCharges',
  ]) {
    assert(picker.includes(marker), `picker.js: нет ${marker}`);
  }
  const cards = read('tgcloud/lib/cards.js');
  for (const marker of [
    'computeSpendTodayPick',
    'pick_due_date',
    'pick_free_days',
    'grace_penalty',
    'interest_rate_purchase',
    'grace_type',
    'is_frozen',
    'carousel_profit',
    'subscriptions_need',
    'getUpcomingSubscriptionCharges',
    "from './picker.js'",
  ]) {
    assert(cards.includes(marker), `cards.js: нет ${marker}`);
  }
  const notify = read('tgcloud/lib/notify.js');
  assert(
    notify.includes('Цена пропуска грейса') && notify.includes('card.grace_penalty'),
    'notify.js: нет строки «Цена пропуска грейса»',
  );
  const main = readAppSrc();
  for (const marker of [
    'openPaymentPickerModal',
    'renderPaymentPickerResults',
    'rankCardsForPayment',
    'open-payment-picker',
    'picker-amount',
    'picker-chip',
    'picker-op',
    'select-picker-card',
    'Какой картой платить сегодня?',
    'Не подходят (',
    'Записать трату этой картой',
    'Профит на НС',
    'grace-penalty-note',
    'Цена пропуска грейса: ~',
    'renderGracePenaltyFields',
    'interest_rate_purchase',
    'grace_type',
    'is_frozen',
    'grace_extension_days',
    'grace_extension_cost',
    'grace-extension-note',
    'graceExtensionDueDate',
    ' дн. при платном продлении',
    ' (до ',
    'calculateCarouselProfit',
    'carousel-profit-card',
    'Профит от карусели',
    'В грейсе: ',
    'До дат погашения набежит: ~',
    'меньше долга в грейсе',
  ]) {
    assert(main.includes(marker), `main.js: нет UI пикера/грейса ${marker}`);
  }
  const css = read('webapp/style.css');
  for (const marker of [
    '.payments-picker-btn',
    '.picker-chip',
    '.picker-segmented',
    '.picker-seg-btn',
    '.picker-card.top',
    '.picker-card-badge',
    '.picker-ineligible',
    '.grace-penalty-note',
    '.carousel-profit-card',
    '.carousel-profit-value',
    '.carousel-profit-note',
  ]) {
    assert(css.includes(marker), `style.css: нет стиля пикера/грейса ${marker}`);
  }
  return 'picker.js, cards.js, notify.js, main.js и style.css — пикер и цена пропуска грейса на месте';
});

check('Модульность UI и дедупликация хелперов', () => {
  const buildApp = read('scripts/build-app.mjs');
  assert(buildApp.includes("'webapp', 'src', 'main.js'"), 'build-app не собирает src/main.js');
  assert(buildApp.includes('format:') && buildApp.includes("'iife'"), 'build-app не делает IIFE-бандл');
  assert(buildApp.includes('minify: true'), 'build-app не минифицирует app.js');
  assert(buildApp.includes('style.min.css'), 'build-app не минифицирует style.css');
  const main = read('webapp/src/main.js');
  assert(main.includes('ensureLocalBackend') && main.includes('CARDMINDER_BACKEND_URL'), 'main.js: нет lazy-загрузки backend');
  const format = read('webapp/src/format.js');
  assert(
    format.includes("'../../tgcloud/lib/format.js'") && format.includes("'../../tgcloud/lib/dates.js'"),
    'format.js не реэкспортирует хелперы из ядра (дублирование)',
  );
  assert(format.includes('export function h(') && format.includes('export function raw('), 'format.js: нет h/raw (XSS-защита)');
  const debug = read('webapp/src/debug.js');
  assert(debug.includes('debugEnabled') && debug.includes('debugLog'), 'debug.js: нет debugEnabled/debugLog');
  const pwaBuild = read('scripts/build-pwa.mjs');
  assert(pwaBuild.includes('CARDMINDER_BACKEND_URL'), 'build-pwa не передаёт URL backend для lazy-загрузки');
  const apkBuild = read('scripts/build-apk.sh');
  assert(apkBuild.includes('CARDMINDER_BACKEND_URL') && apkBuild.includes('style.min.css'), 'build-apk не lazy-загружает backend/не берёт минифицированный CSS');
  return 'src-модули, esbuild-бандл+minify, единые хелперы ядра, debug-флаг, lazy-backend';
});

check('Скрипты сборки и публичные тесты', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const name of ['build:pwa', 'build:app', 'check:app', 'test:pwa', 'test:format', 'test:templates', 'test:subscriptions', 'test:google-oauth', 'test:google-drive', 'test:vault', 'test:device', 'test:owners', 'test:sync', 'test:ics', 'verify:pwa', 'check:pwa', 'test:offline', 'test:e2e', 'lint', 'format', 'format:check']) {
    assert(pkg.scripts && pkg.scripts[name], `package.json: нет скрипта ${name}`);
  }
  const build = read('scripts/build-pwa.mjs');
  assert(build.includes('build-offline-bundle.mjs'), 'build-pwa не собирает backend.bundle.js');
  assert(build.includes('manifest.webmanifest') && build.includes('version.json'), 'build-pwa не копирует manifest/version');
  assert(build.includes('precacheUrls') && build.includes('buildServiceWorker'), 'build-pwa не генерирует precache SW');
  const app = readAppSrc();
  for (const marker of ['vaultSupport', 'vault-create', 'vault-unlock', 'vault-device-unlock', 'changePassphrase', 'lock-vault']) {
    assert(app.includes(marker), `app.js: нет UI-хука сейфа ${marker}`);
  }
  assert(app.includes('openVaultGate(false)'), 'app.js: «Заблокировать сейчас» не отключает авто-разблокировку по устройству');
  for (const marker of [
    'navigator.share',
    'navigator.canShare',
    'openFileShareModal',
    'await deliverFile',
    'share-pending-file',
    'data:text/calendar;charset=utf-8,',
    'window.location.href = dataUrl',
    'iosCalendar: true',
    'allowShare: false',
    'ics-export-card',
    'Сохранить в календарь (.ics)',
    'Восстановить забытую парольную фразу невозможно',
    'Пароли iCloud',
    'Google Пароли',
    'ownersList',
    'openOwnersEditorModal',
    'confirmOwnerReassign',
    'saveOwners',
    'YANDEX_OAUTH_CLIENT_ID_DEFAULT',
    'fc908c9a6cb54b8bb14514c71d6025a4',
    'response_type=token',
    'yandex-oauth',
    'yandex-sync-now',
    'yandex-logout',
    'logoutYandexFromUi',
    'Выйти из аккаунта Яндекса',
    'yandex-backups',
    'openYandexBackupsModal',
    'sync-restore-backup',
    'runYandexRestore',
    'openBackupExportModal',
    'export-backup-encrypted',
    'export-backup-json',
    'share-backup-encrypted',
    'share-backup-json',
    'shareBackupFile',
    'new File([jsonString], filename, { type: \'application/json\' })',
    "title: 'CardMinder Backup'",
    'Сохранить в Файлы / iCloud',
    'downloadEncryptedBackup',
    'JSON-файл содержит все карты, суммы и историю',
    'exportEncrypted',
    'importEncrypted',
    'handleEncryptedImport',
    'passphraseStrength',
    'updatePassphraseStrength',
    'AUTO_LOCK_BG_MS',
    'setupAutoLock',
    'maybeAutoSync',
    'YANDEX_OAUTH_STATE_KEY',
    'randomOAuthState',
    'android-biometric',
    'Восстановить из JSON / .enc',
    'openSyncConflictModal',
    'sync-passphrase-submit',
    'await syncLocalNotifications();',
    'vault-forgot',
    'showVaultRecoveryScreen',
    'vault-reset-do',
    'subscriptionStatsOf',
    'debt-subscriptions-stats',
    'debt-subscriptions-upcoming',
    'renderOperationsHtml',
    'renderAccountsHtml',
    'renderAnalyticsHtml',
    'openSecondaryMenuModal',
    'open-secondary',
    'add-transaction',
    'add-account',
    'account-primary',
    'is_primary_savings',
    'saveAccount',
    'deleteAccount',
    'saveTransaction',
    'deleteTransaction',
    'getTransactionsMonth',
    'data-month-target',
    'tx-source',
    'EXPENSE_CATEGORIES',
    'INCOME_CATEGORIES',
    'parseReceiptQr',
    'receipt-scan-camera',
    'receipt-parse-paste',
    'receipt-paste-clipboard',
    'receipt-pending-preview',
    'receipt-upload-photo',
    'receipt-show-photo',
    'receipt-load-details',
    'fetchReceiptDetails',
    'updateTransactionReceipt',
    'receipt_api_token',
    'CARDMINDER_QR_DECODER_URL',
    'CardMinderDecodeQr',
    'app:/receipts/',
    'Сканировать QR чека',
    'Прикрепить фото чека (Яндекс Диск)',
    'Проверка чеков',
    'renderPaymentsViewSwitch',
    'view-switch-bar',
    'renderIcsExportCard',
    'data-scope="cards"',
    'data-scope="subscriptions"',
    'icsScopeCounts',
    'applyStandaloneViewportHeight',
    'logout-cardminder',
    'openLogoutCardMinderModal',
    'performLogoutCardMinder',
    'Выйти из CardMinder',
    'changePassphraseWithCurrentKey',
    'vault-set-new-submit',
    'Забыли парольную фразу?',
    'Сбросить локальный сейф',
    'syncBadgeInfo',
    'openNewDeviceRestoreModal',
    'maybeResumeNewDeviceRestore',
    'new-device-oauth',
    'NEW_DEVICE_OAUTH_FLAG',
    'navigator.share',
  ]) {
    assert(app.includes(marker), `app.js: нет UI-доработки ${marker}`);
  }
  const icsLib = read('tgcloud/lib/ics.js');
  assert(icsLib.includes('BEGIN:VALARM') && icsLib.includes('ACTION:DISPLAY'), 'ics.js: нет VALARM');
  assert(icsLib.includes('TRIGGER;VALUE=DATE-TIME:'), 'ics.js: нет абсолютного UTC-триггера');
  assert(
    icsLib.includes('filterIcsEvents') &&
      icsLib.includes('icsScopeCounts') &&
      icsLib.includes('normalizeIcsScope'),
    'ics.js: нет раздельного экспорта cards/subscriptions/all',
  );
  const styleCss = read('webapp/style.css');
  assert(
    app.includes("setProperty('--vv-offset-top', '0px')") &&
      app.includes("setProperty('--app-offset-top', '0px')") &&
      app.includes("modalClass: 'modal-picker'"),
    'main.js: нет фиксации шторок/visualViewport offsetTop',
  );
  assert(
    !app.includes('openScreenDiagnosticsModal') && !app.includes('screen-diagnostics'),
    'main.js: диагностика экрана не удалена',
  );
  assert(
    styleCss.includes('.modal-picker') && styleCss.includes('overscroll-behavior: contain'),
    'style.css: нет modal-picker/contain-скролла',
  );
  assert(
    styleCss.includes('.ics-export-actions') && styleCss.includes('.subs-stats-grid'),
    'style.css: нет стилей экспорта .ics/статистики подписок',
  );
  for (const inset of [
    'safe-area-inset-top',
    'safe-area-inset-bottom',
    'safe-area-inset-left',
    'safe-area-inset-right',
  ]) {
    assert(styleCss.includes('env(' + inset + ')'), `style.css: нет env(${inset})`);
  }
  assert(
    styleCss.includes('(display-mode: standalone)') &&
      styleCss.includes('--app-height') &&
      !styleCss.includes('height: 100lvh'),
    'style.css: нет standalone --app-height (или остался height:100lvh)',
  );
  assert(
    styleCss.includes('--tap-size') &&
      styleCss.includes('min-height: var(--tap-size)') &&
      styleCss.includes('focus-visible'),
    'style.css: нет тап-таргетов 44px/focus-visible',
  );
  assert(
    styleCss.includes('orientation: landscape') &&
      styleCss.includes('--app-offset-top') &&
      styleCss.includes('--vv-height'),
    'style.css: нет ландшафта/учёта клавиатуры (--vv-height)',
  );
  const crypto = read('standalone/vault-crypto.js');
  assert(crypto.includes('cardminder-vault-v1') && crypto.includes('AES-256-GCM'), 'vault-crypto: нет формата/шифра');
  assert(crypto.includes('PBKDF2-SHA256') && crypto.includes('310000'), 'vault-crypto: нет PBKDF2 310000');
  assert(crypto.includes('deriveVaultKeyRaw') && crypto.includes('importVaultKey'), 'vault-crypto: нет raw-key API для устройства');
  const localSdk = read('standalone/local-sdk.js');
  assert(localSdk.includes('vault-crypto.js') && localSdk.includes('VAULT_LOCKED'), 'local-sdk не подключён к сейфу');
  assert(localSdk.includes('device-unlock.js') && localSdk.includes('unlockWithDevice'), 'local-sdk не подключён к быстрой разблокировке');
  const device = read('standalone/device-unlock.js');
  assert(device.includes('webauthn-prf') && device.includes('indexeddb-key') && device.includes('android-keystore'), 'device-unlock: нет методов разблокировки');
  assert(device.includes('vaultKeySave') && device.includes('vaultKeyLoad'), 'device-unlock: нет Android-моста');
  const yandex = read('standalone/yandex-sync.js');
  assert(yandex.includes('cloud-api.yandex.net') && yandex.includes('app:/vault.enc'), 'yandex-sync: нет API/пути сейфа');
  assert(yandex.includes('app:/backups') && yandex.includes('backupRemoteVault'), 'yandex-sync: нет бэкапов/ротации');
  assert(yandex.includes('fetchWithRetry'), 'yandex-sync: нет retry/backoff');
  assert(localSdk.includes('yandex-sync.js') && localSdk.includes('syncNow'), 'local-sdk: нет синхронизации Яндекс Диска');
  assert(localSdk.includes('importEncryptedVault') && localSdk.includes('VAULT_COOLDOWN'), 'local-sdk: нет импорта .enc/задержки попыток');
  assert(
    localSdk.includes('prepareNewDevice') &&
      localSdk.includes('restoreNewDevice') &&
      localSdk.includes('local_changed'),
    'local-sdk: нет восстановления на новом устройстве/индикатора изменений',
  );
  const mainActivity = read('android/java/com/cardminder/app/MainActivity.java');
  assert(mainActivity.includes('https://appassets.androidplatform.net'), 'MainActivity: нет secure origin для WebView');
  assert(mainActivity.includes('shouldInterceptRequest') && mainActivity.includes('getAssets().open'), 'MainActivity: нет раздачи assets по HTTPS-origin');
  assert(mainActivity.includes('startVaultKeyAuth') && mainActivity.includes('createConfirmDeviceCredentialIntent'), 'MainActivity: нет подтверждения личности для быстрого входа');
  const webBridge = read('android/java/com/cardminder/app/WebBridge.java');
  for (const m of ['vaultKeySave', 'vaultKeyLoad', 'vaultKeyAvailable', 'vaultKeyClear', 'vaultKeyAuthRequired', 'vaultKeyRequestAuth', 'AndroidKeyStore']) {
    assert(webBridge.includes(m), `WebBridge: нет ${m}`);
  }
  return 'build:pwa, test:pwa, test:vault, test:device, test:owners, test:sync, verify:pwa, check:pwa, test:offline; UI, крипто, owners, sync и platform-хуки на месте';
});

check('GitHub Actions: деплой только dist-pwa', () => {
  const wf = read('.github/workflows/deploy-pages.yml');
  assert(wf.includes('branches: [main]'), 'workflow не на main');
  assert(wf.includes('permissions:') && wf.includes('pages: write') && wf.includes('id-token: write'), 'нет прав Pages');
  assert(wf.includes('npm run check:pwa'), 'workflow не запускает публичные проверки');
  assert(wf.includes('scripts/build-pwa.mjs'), 'workflow не собирает PWA');
  assert(wf.includes('path: dist-pwa'), 'workflow деплоит не dist-pwa');
  assert(wf.includes('actions/checkout@v7'), 'checkout не обновлён до v7 (Node 24)');
  assert(wf.includes('actions/setup-node@v7'), 'setup-node не обновлён до v7 (Node 24)');
  assert(wf.includes('actions/configure-pages@v6'), 'configure-pages не обновлён до v6 (Node 24)');
  assert(wf.includes('actions/upload-pages-artifact@v5'), 'upload-pages-artifact не обновлён до v5');
  assert(wf.includes('actions/deploy-pages@v5'), 'deploy-pages не обновлён до v5 (Node 24)');
  assert(!/@v4\b/.test(wf) && !/configure-pages@v5/.test(wf) && !/upload-pages-artifact@v3/.test(wf), 'остались старые версии действий с Node 20');
  assert(!wf.includes('secrets.'), 'workflow не должен использовать secrets');
  return 'push в main → check:pwa → build-pwa → Pages(dist-pwa); действия на Node 24';
});

check('GitHub Actions: автосборка APK по тегу', () => {
  const wf = read('.github/workflows/release-apk.yml');
  assert(wf.includes("tags:") && wf.includes("'v*'"), 'нет триггера push тега v*');
  assert(wf.includes('workflow_dispatch'), 'нет ручного запуска workflow_dispatch');
  assert(wf.includes('permissions:') && wf.includes('contents: write'), 'нет прав на публикацию Release');
  assert(wf.includes('actions/checkout@v7') && wf.includes('actions/setup-node@v7') && wf.includes('actions/setup-java@v6'), 'действия не на Node 24');
  assert(wf.includes('npm run check:pwa') && wf.includes('bash scripts/build-apk.sh'), 'workflow не проверяет и не собирает APK');
  assert(wf.includes('APK_VERSION_NAME') && wf.includes('APK_VERSION_CODE'), 'workflow не передаёт версию из тега');
  assert(wf.includes('secrets.ANDROID_KEYSTORE_BASE64') && wf.includes('secrets.ANDROID_KEYSTORE_PASS'), 'не подписывает APK ключом из секретов');
  assert(wf.includes('gh release upload') && wf.includes('dist/CardMinder.apk'), 'APK не прикрепляется к GitHub Release');
  const build = read('scripts/build-apk.sh');
  assert(
    build.includes('APK_VERSION_NAME') &&
      build.includes('APK_VERSION_CODE') &&
      build.includes('--replace-version') &&
      build.includes('CARDMINDER_KEY_DIR'),
    'build-apk.sh не умеет версию из env/каталог ключа',
  );
  return 'тег vX.Y[.Z] → check:pwa → APK с versionName/versionCode → Release (APK + sha256)';
});

check('.gitignore: секреты и legacy исключены', () => {
  const gi = read('.gitignore');
  for (const pattern of [
    'token.txt',
    '.env',
    '*.bak_*',
    'tgcloud/lib/config.js',
    'tgcloud/lib/seed.js',
    'tgcloud/handlers/',
    'tgcloud/tasks/',
    'standalone/server.js',
    'scripts/test-logic.mjs',
    'notes/',
    'dist-pwa/',
    '*.keystore',
    'android-keystore.pass',
  ]) {
    assert(gi.includes(pattern), `.gitignore: нет паттерна ${pattern}`);
  }
  return 'секреты, seed/config, legacy-бот/сервер и артефакты исключены';
});

check('Защитные meta-теги PWA (CSP и Referrer-Policy)', () => {
  for (const rel of ['webapp/index.html', 'webapp/oauth-google.html']) {
    const html = read(rel);
    assert(
      /<meta\s+name="referrer"\s+content="no-referrer"/i.test(html),
      `${rel}: нет meta referrer no-referrer`,
    );
    assert(
      /http-equiv="Content-Security-Policy"/i.test(html),
      `${rel}: нет meta Content-Security-Policy`,
    );
  }
  const mainHtml = read('webapp/index.html');
  assert(
    /script-src[^;]*__CSP_SCRIPT_HASHES__/.test(mainHtml),
    'index.html: script-src должен подставлять sha256-хэши',
  );
  assert(
    !/script-src[^;]*'unsafe-inline'/.test(mainHtml) &&
      !/script-src[^;]*'unsafe-eval'/.test(mainHtml) &&
      /object-src 'none'/.test(mainHtml),
    'index.html: CSP без unsafe-inline/eval и с object-src none',
  );
  const oauthHtml = read('webapp/oauth-google.html');
  assert(
    /default-src 'none'/.test(oauthHtml) &&
      !/script-src[^;]*'unsafe-eval'/.test(oauthHtml) &&
      /postMessage\(payload, window\.location\.origin\)/.test(oauthHtml),
    'oauth-google.html: CSP default-src none и postMessage на свой origin',
  );
  return 'referrer=no-referrer, CSP index hash-only, oauth default-src none';
});

check('Публичный приватный режим Telegram Mini App', () => {
  const src = read('webapp/src/main.js');
  const app = read('webapp/app.js');
  for (const marker of [
    'cardminder_tg_local_mode_',
    'isTelegramLocalModePreferred',
    'isOwnerAccessDeniedError',
    'enterTelegramLocalMode',
    'privateModeBannerHtml',
    'Приватный режим:',
    'Проверить облачный доступ владельца',
    'openSafeSettingsModal',
    'openHelpModal',
    'performLocalReset',
    'openLocalResetConfirmModal',
  ]) {
    assert(src.includes(marker), `main.js: нет маркера приватного режима ${marker}`);
  }
  assert(
    app.includes('Проверить облачный доступ владельца') &&
      app.includes('Приватный режим:'),
    'app.js: нет UI приватного режима/проверки облака',
  );
  const getState = read('tgcloud/endpoints/getState.js');
  const access = read('tgcloud/lib/access.js');
  assert(
    getState.includes('assertOwner(ctx)') &&
      access.includes('code: \'FORBIDDEN\''),
    'getState/access: облако владельца по-прежнему закрыто assertOwner',
  );
  const style = read('webapp/style.css');
  assert(
    style.includes('.private-mode-banner') &&
      read('webapp/style.min.css').includes('private-mode-banner'),
    'style: нет стилей плашки приватного режима',
  );
  return 'флаг локального режима, плашка, меню и защита getState на месте';
});

check('Синтаксис публичных JS-файлов', () => {
  const files = PUBLIC_FILES.filter((rel) => rel.endsWith('.js') || rel.endsWith('.mjs'));
  for (const rel of files) {
    execFileSync(process.execPath, ['--check', rel], { stdio: 'pipe' });
  }
  return `node --check OK для ${files.length} файлов`;
});

check('Скан публичных файлов на секреты и реальные данные', () => {
  const googleSecretPrefix = 'GOC' + 'SPX-';
  const patterns = [
    [new RegExp('tg' + 'cloud\\.ai', 'i'), 'внешний Telegram-адрес'],
    [new RegExp('cloud-' + 'backup', 'i'), 'путь к реальному бэкапу'],
    [/BEGIN (?:RSA |EC )?PRIVATE KEY/, 'приватный ключ'],
    [/\b192\.168\.\d{1,3}\.\d{1,3}\b/, 'внутренний IP'],
    [/\b\d{9,}\b/, '9+ значный идентификатор'],
    [new RegExp(googleSecretPrefix + '[A-Za-z0-9_-]{8,}', 'i'), 'Google OAuth client_secret'],
    [new RegExp("['\"]client" + "_secret['\"]\\s*:", 'i'), 'JSON-поле client_secret'],
    [new RegExp("client" + "_secret\\s*[:=]\\s*['\"][A-Za-z0-9._-]{12,}['\"]", 'i'), 'присваивание client_secret'],
    [new RegExp('client' + '_secret_[A-Za-z0-9._-]+\\.json', 'i'), 'файл client_secret*.json'],
  ];
  const filesToScan = [];
  for (const rel of PUBLIC_FILES) {
    if (rel.endsWith('.png')) continue;
    if (fs.existsSync(path.join(ROOT, rel))) filesToScan.push(rel);
  }
  for (const dirRel of ['dist-pwa', 'android/build/assets/www']) {
    const full = path.join(ROOT, dirRel);
    if (!fs.existsSync(full)) continue;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const child = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(child);
        else if (/\.(?:html|css|js|mjs|json|txt|webmanifest)$/i.test(entry.name)) {
          filesToScan.push(path.relative(ROOT, child));
        }
      }
    };
    walk(full);
  }
  // Если локальный google/*.json есть, дополнительно ищем его реальный секрет.
  const googleDir = path.join(ROOT, 'google');
  const realSecrets = [];
  if (fs.existsSync(googleDir)) {
    for (const name of fs.readdirSync(googleDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(googleDir, name), 'utf8'));
        const cfg = parsed.web || parsed.installed || parsed;
        const secretKey = 'client' + '_secret';
        if (cfg && typeof cfg[secretKey] === 'string' && cfg[secretKey].length >= 8) {
          realSecrets.push(cfg[secretKey]);
        }
      } catch (err) {
        /* невалидный файл не повод падать на скане */
      }
    }
  }
  const hits = [];
  for (const rel of new Set(filesToScan)) {
    const text = read(rel);
    for (const [re, label] of patterns) {
      // Публичный Google OAuth Client ID содержит числовой project-номер
      // в формате <project>-<hash>.apps.googleusercontent.com — это не секрет.
      const scanText =
        label === '9+ значный идентификатор'
          ? text
              .replace(/[0-9]{6,}-[a-z0-9]+\.apps\.googleusercontent\.com/gi, '')
              // Хеши ассетов (app/backend/style/pwa-register) могут состоять из одних цифр.
              .replace(/\b(?:app|backend|style|pwa-register|qr-decoder)\.[0-9a-f]{10}\.(?:js|css)\b/g, '')
          : text;
      if (re.test(scanText)) hits.push(`${rel}: ${label}`);
    }
    for (const secret of realSecrets) {
      if (text.includes(secret)) hits.push(`${rel}: реальный Google client_secret`);
    }
  }
  assert(hits.length === 0, `найдено: ${hits.join('; ')}`);
  return `${new Set(filesToScan).size} публичных/собранных файлов чисто`;
});

for (const c of checks) {
  console.log(`${c.ok ? '✓' : '✗'} ${c.name}: ${c.detail}`);
}
console.log(`\nИтого: ${checks.filter((c) => c.ok).length}/${checks.length} OK`);
if (failed > 0) process.exit(1);

// Unit-тесты Telegram-окружения (webapp/src/telegram.js):
// hasTelegramLaunchData, hasIosTelegramBridge, shouldLoadTelegramScript, isTelegramMiniApp.
// Проверяют, что iOS-мост (window.TelegramWebviewProxy) заставляет грузить
// telegram-web-app.js даже в PWA-сборке, когда tgWebAppData потерялся.
// Запуск: node scripts/test-telegram-env.mjs

import assert from 'node:assert/strict';

let checks = 0;
function eq(actual, expected, msg) {
  assert.equal(actual, expected, `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}

function resetWindow() {
  globalThis.window = {
    location: { hash: '', search: '' },
    CardMinderAndroid: undefined,
    CARDMINDER_PWA: undefined,
    TelegramWebviewProxy: undefined,
    Telegram: undefined,
  };
}

resetWindow();
const tgEnv = await import('../webapp/src/telegram.js');

/* hasTelegramLaunchData */
eq(tgEnv.hasTelegramLaunchData(), false, 'no launch data');
globalThis.window.location.hash = '#tgWebAppData=abc';
eq(tgEnv.hasTelegramLaunchData(), true, 'hash launch data');
globalThis.window.location.hash = '';
globalThis.window.location.search = '?tgWebAppVersion=8.0';
eq(tgEnv.hasTelegramLaunchData(), true, 'search launch data');
globalThis.window.location.search = '';

/* hasIosTelegramBridge */
eq(tgEnv.hasIosTelegramBridge(), false, 'no bridge');
globalThis.window.TelegramWebviewProxy = { postEvent() {} };
eq(tgEnv.hasIosTelegramBridge(), true, 'bridge present');

/* shouldLoadTelegramScript */
globalThis.window.CardMinderAndroid = { saveFile() {} };
eq(tgEnv.shouldLoadTelegramScript(), false, 'android skips');
globalThis.window.CardMinderAndroid = undefined;

globalThis.window.TelegramWebviewProxy = undefined;
globalThis.window.CARDMINDER_PWA = true;
eq(tgEnv.shouldLoadTelegramScript(), false, 'pwa, no tg → no load');

globalThis.window.TelegramWebviewProxy = { postEvent() {} };
eq(tgEnv.shouldLoadTelegramScript(), true, 'pwa + ios bridge → load');

globalThis.window.TelegramWebviewProxy = undefined;
globalThis.window.location.hash = '#tgWebAppData=x';
eq(tgEnv.shouldLoadTelegramScript(), true, 'pwa + launch data → load');

globalThis.window.location.hash = '';
globalThis.window.CARDMINDER_PWA = undefined;
eq(tgEnv.shouldLoadTelegramScript(), true, 'web (no pwa/android) → load');

/* isTelegramMiniApp */
eq(tgEnv.isTelegramMiniApp(null), false, 'null webapp');
eq(tgEnv.isTelegramMiniApp({}), false, 'empty webapp');
eq(tgEnv.isTelegramMiniApp({ initData: 'user=1&hash=abc' }), true, 'initData string');
eq(tgEnv.isTelegramMiniApp({ initDataUnsafe: { user: { id: 1 } } }), true, 'unsafe user');
eq(tgEnv.isTelegramMiniApp({ initDataUnsafe: { auth_date: 1 } }), true, 'unsafe auth_date');
eq(tgEnv.isTelegramMiniApp({ platform: 'ios' }), true, 'platform ios');
eq(tgEnv.isTelegramMiniApp({ platform: 'unknown' }), false, 'platform unknown');

console.log(`ALL TELEGRAM ENV TESTS PASSED (${checks} assertions)`);

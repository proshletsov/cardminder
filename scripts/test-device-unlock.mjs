// Тесты быстрой разблокировки сейфа CardMinder на устройстве:
// IndexedDB fallback (неизвлекаемый ключ), WebAuthn PRF (mock) и Android Keystore (mock моста).
// Запуск: node scripts/test-device-unlock.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DIR = '/tmp/opencode';
fs.mkdirSync(TMP_DIR, { recursive: true });
const bundlePath = path.join(TMP_DIR, `cardminder-device-test-${process.pid}.bundle.js`);

const build = spawnSync(
  process.execPath,
  ['scripts/build-offline-bundle.mjs', '--out', bundlePath],
  { cwd: ROOT, encoding: 'utf8' },
);
if (build.status !== 0) {
  console.error(build.stdout, build.stderr);
  process.exit(1);
}
const bundleSource = fs.readFileSync(bundlePath, 'utf8');

let checks = 0;
function ok(cond, message) {
  assert.ok(cond, message);
  checks++;
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}

function makeFakeIndexedDB() {
  const dbs = new Map();
  return {
    dump: () => dbs,
    open(name) {
      const req = {};
      const existing = dbs.get(name);
      if (!existing) dbs.set(name, new Map());
      const stores = dbs.get(name);
      const db = {
        objectStoreNames: { contains: (n) => stores.has(n) },
        createObjectStore(n) {
          stores.set(n, new Map());
          return {};
        },
        transaction(storeName) {
          const store = stores.get(storeName);
          if (!store) throw new Error(`fake IDB: нет store ${storeName} в ${name}`);
          const tx = {};
          Promise.resolve().then(() => {
            if (tx.oncomplete) tx.oncomplete();
          });
          tx.objectStore = () => ({
            get(key) {
              const r = {};
              Promise.resolve().then(() => {
                r.result = store.has(key) ? store.get(key) : undefined;
                if (r.onsuccess) r.onsuccess();
              });
              return r;
            },
            put(value, key) {
              const r = {};
              Promise.resolve().then(() => {
                store.set(key, value);
                if (r.onsuccess) r.onsuccess();
              });
              return r;
            },
            delete(key) {
              const r = {};
              Promise.resolve().then(() => {
                store.delete(key);
                if (r.onsuccess) r.onsuccess();
              });
              return r;
            },
            clear() {
              const r = {};
              Promise.resolve().then(() => {
                store.clear();
                if (r.onsuccess) r.onsuccess();
              });
              return r;
            },
          });
          return tx;
        },
        close() {},
      };
      req.result = db;
      Promise.resolve().then(() => {
        if (!existing && req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}

function loadBackend(options = {}) {
  const windowObj = {};
  if (options.bridge) windowObj.CardMinderAndroid = options.bridge;
  if (options.webauthn) {
    windowObj.PublicKeyCredential = function PublicKeyCredential() {};
    windowObj.isSecureContext = true;
  }
  const sandbox = {
    window: windowObj,
    console,
    JSON,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Promise,
    Error,
    Uint8Array,
    ArrayBuffer,
    DataView,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
  };
  if (options.indexedDB) sandbox.indexedDB = options.indexedDB;
  if (options.localStorage) sandbox.localStorage = options.localStorage;
  if (options.navigator) sandbox.navigator = options.navigator;
  if (options.location) sandbox.location = options.location;
  vm.createContext(sandbox);
  vm.runInContext(bundleSource, sandbox, { filename: 'backend.bundle.js' });
  const backend = sandbox.CardMinderBackend || windowObj.CardMinderBackend;
  if (!backend || !backend.vault) throw new Error('CardMinderBackend.vault не зарегистрирован');
  return { backend, windowObj };
}

async function seedVault(backend, pass = 'device-test-passphrase', cardName = 'Карта для device') {
  await backend.vault.create(pass);
  await backend.invoke('saveCard', {
    name: cardName,
    owner: 'me',
    type: 'floating_grace',
    debt: 3210,
    grace_days: 100,
    due_date: '2027-05-01',
  });
}

async function testIndexedDbFallback() {
  const PASS = 'device-test-passphrase';
  const fakeIDB = makeFakeIndexedDB();
  const app = loadBackend({ indexedDB: fakeIDB });
  await seedVault(app.backend, PASS, 'Карта IndexedDB device');
  const status0 = await app.backend.vault.deviceUnlockStatus();
  eq(status0.supported, true, 'IDB: device unlock поддерживается');
  eq(status0.enabled, false, 'IDB: по умолчанию быстрый вход выключен');
  const enabled = await app.backend.vault.enableDeviceUnlock();
  eq(enabled.ok, true, 'IDB: enableDeviceUnlock ok');
  eq(enabled.method, 'indexeddb-key', 'IDB: метод indexeddb-key');
  const status1 = await app.backend.vault.deviceUnlockStatus();
  eq(status1.enabled, true, 'IDB: status enabled');
  eq(status1.method, 'indexeddb-key', 'IDB: status method');

  const deviceStore = fakeIDB.dump().get('cardminder-device').get('keys');
  ok(deviceStore.has('meta'), 'IDB: запись meta сохранена');
  ok(deviceStore.has('wrapperKey'), 'IDB: wrapperKey сохранён в IndexedDB');
  const wrapperKey = deviceStore.get('wrapperKey');
  eq(wrapperKey.extractable, false, 'IDB: wrapperKey неизвлекаемый');
  const meta = deviceStore.get('meta');
  eq(meta.method, 'indexeddb-key', 'IDB: meta.method');
  ok(!JSON.stringify(meta).includes('3210'), 'IDB: в meta нет открытых данных');
  ok(!bundleSource.includes('3210'), 'IDB: тестовые данные не попали в бандл');

  await app.backend.vault.lock();
  eq(await app.backend.vault.status(), 'locked', 'IDB: после lock сейф заблокирован');
  const app2 = loadBackend({ indexedDB: fakeIDB });
  eq(await app2.backend.vault.status(), 'locked', 'IDB: новый запуск — locked');
  const unlocked = await app2.backend.vault.unlockWithDevice();
  eq(unlocked.ok, true, 'IDB: unlockWithDevice после перезапуска');
  eq(unlocked.method, 'indexeddb-key', 'IDB: метод при разблокировке');
  const state = await app2.backend.invoke('getState', {});
  eq(state.cards.length, 1, 'IDB: карта расшифрована без фразы');
  eq(state.cards[0].name, 'Карта IndexedDB device', 'IDB: имя карты');

  await app2.backend.vault.disableDeviceUnlock();
  const status2 = await app2.backend.vault.deviceUnlockStatus();
  eq(status2.enabled, false, 'IDB: после disable быстрый вход выключен');
  await app2.backend.vault.lock();
  const app3 = loadBackend({ indexedDB: fakeIDB });
  const failed = await app3.backend.vault.unlockWithDevice();
  eq(failed.ok, false, 'IDB: после disable unlockWithDevice отказывает');
  await app3.backend.vault.unlock(PASS);
  const state3 = await app3.backend.invoke('getState', {});
  eq(state3.cards.length, 1, 'IDB: парольная фраза по-прежнему работает');

  // Сброс сейфа из заблокированного состояния очищает и быстрый вход устройства.
  await app3.backend.vault.enableDeviceUnlock();
  eq((await app3.backend.vault.deviceUnlockStatus()).enabled, true, 'IDB reset: быстрый вход включён');
  await app3.backend.vault.lock();
  const resetRes = await app3.backend.vault.reset();
  eq(resetRes.ok, true, 'IDB reset: reset ok');
  eq(await app3.backend.vault.status(), 'empty', 'IDB reset: статус empty');
  eq((await app3.backend.vault.deviceUnlockStatus()).enabled, false, 'IDB reset: быстрый вход очищен');
  const unlockAfterReset = await app3.backend.vault.unlockWithDevice();
  eq(unlockAfterReset.ok, false, 'IDB reset: device-ключ больше не разблокирует');
}

async function testWebAuthnPrf() {
  const PASS = 'webauthn-test-passphrase';
  const fakeIDB = makeFakeIndexedDB();
  const prfOutput = new Uint8Array(32);
  for (let i = 0; i < prfOutput.length; i++) prfOutput[i] = i + 1;
  let createCalls = 0;
  let getCalls = 0;
  const navigatorMock = {
    credentials: {
      async create() {
        createCalls++;
        return {
          rawId: new Uint8Array(16).fill(7).buffer,
          getClientExtensionResults: () => ({ prf: { enabled: true } }),
        };
      },
      async get() {
        getCalls++;
        return {
          getClientExtensionResults: () => ({
            prf: { results: { first: prfOutput.buffer } },
          }),
        };
      },
    },
  };
  const opts = {
    indexedDB: fakeIDB,
    navigator: navigatorMock,
    location: { hostname: 'proshletsov.github.io' },
    webauthn: true,
  };
  const app = loadBackend(opts);
  await seedVault(app.backend, PASS, 'Карта WebAuthn');
  const enabled = await app.backend.vault.enableDeviceUnlock();
  eq(enabled.ok, true, 'WebAuthn: enable ok');
  eq(enabled.method, 'webauthn-prf', 'WebAuthn: метод webauthn-prf');
  ok(createCalls >= 1, 'WebAuthn: credentials.create вызван');
  ok(getCalls >= 1, 'WebAuthn: PRF assertion вызван');
  const deviceStore = fakeIDB.dump().get('cardminder-device').get('keys');
  const meta = deviceStore.get('meta');
  eq(meta.method, 'webauthn-prf', 'WebAuthn: meta.method');
  ok(meta.credentialId && meta.prfSalt && meta.iv && meta.wrapped, 'WebAuthn: метаданные credential/prf/iv/wrapped');
  ok(!deviceStore.has('wrapperKey'), 'WebAuthn: wrapperKey в IDB не хранится');

  await app.backend.vault.lock();
  const app2 = loadBackend(opts);
  const before = getCalls;
  const unlocked = await app2.backend.vault.unlockWithDevice();
  eq(unlocked.ok, true, 'WebAuthn: unlockWithDevice после перезапуска');
  eq(unlocked.method, 'webauthn-prf', 'WebAuthn: метод разблокировки');
  ok(getCalls > before, 'WebAuthn: при разблокировке вызван credentials.get');
  const state = await app2.backend.invoke('getState', {});
  eq(state.cards.length, 1, 'WebAuthn: карта расшифрована');
  eq(state.cards[0].name, 'Карта WebAuthn', 'WebAuthn: имя карты');

  // Смена фразы сбрасывает device-ключ (старая обёртка становится невалидной).
  await app2.backend.vault.changePassphrase(PASS, 'webauthn-new-passphrase');
  const afterChange = await app2.backend.vault.deviceUnlockStatus();
  eq(afterChange.enabled, false, 'WebAuthn: смена фразы отключила быстрый вход');
  await app2.backend.vault.lock();
  const stale = await app2.backend.vault.unlockWithDevice();
  eq(stale.ok, false, 'WebAuthn: старый device-ключ не работает');
  await app2.backend.vault.unlock('webauthn-new-passphrase');
  const reenabled = await app2.backend.vault.enableDeviceUnlock();
  eq(reenabled.method, 'webauthn-prf', 'WebAuthn: повторное включение');
  await app2.backend.vault.lock();
  const again = await app2.backend.vault.unlockWithDevice();
  eq(again.ok, true, 'WebAuthn: повторная разблокировка работает');
}

async function testAndroidKeystoreBridge() {
  const PASS = 'android-test-passphrase';
  const storage = { raw: '{}' };
  const pref = { wrapped: '' };
  let clearCalls = 0;
  const bridge = {
    kvLoad: () => storage.raw,
    kvSave: (text) => {
      storage.raw = String(text);
      return true;
    },
    notifyNow: () => true,
    scheduleLocalNotifications: () => true,
    vaultKeySave: (rawKeyBase64) => {
      if (!rawKeyBase64) return false;
      pref.wrapped = Buffer.from(rawKeyBase64, 'base64').toString('base64');
      return true;
    },
    vaultKeyLoad: () => pref.wrapped || '',
    vaultKeyAvailable: () => Boolean(pref.wrapped),
    vaultKeyClear: () => {
      clearCalls++;
      pref.wrapped = '';
      return true;
    },
  };
  const opts = { bridge };
  const app = loadBackend(opts);
  await seedVault(app.backend, PASS, 'Карта Android');
  const enabled = await app.backend.vault.enableDeviceUnlock();
  eq(enabled.ok, true, 'Android: enable ok');
  eq(enabled.method, 'android-keystore', 'Android: метод android-keystore');
  ok(pref.wrapped, 'Android: обёрнутый ключ сохранён в нативном хранилище');
  const status = await app.backend.vault.deviceUnlockStatus();
  eq(status.enabled, true, 'Android: status enabled');
  eq(status.method, 'android-keystore', 'Android: status method');
  ok(!storage.raw.includes('Карта Android'), 'Android: KV-файл зашифрован');

  await app.backend.vault.lock();
  const app2 = loadBackend(opts);
  eq(await app2.backend.vault.status(), 'locked', 'Android: после перезапуска locked');
  const unlocked = await app2.backend.vault.unlockWithDevice();
  eq(unlocked.ok, true, 'Android: unlockWithDevice без фразы');
  eq(unlocked.method, 'android-keystore', 'Android: метод разблокировки');
  const state = await app2.backend.invoke('getState', {});
  eq(state.cards.length, 1, 'Android: карта расшифрована');
  eq(state.cards[0].name, 'Карта Android', 'Android: имя карты');

  await app2.backend.vault.disableDeviceUnlock();
  ok(clearCalls >= 1, 'Android: vaultKeyClear вызван');
  eq((await app2.backend.vault.deviceUnlockStatus()).enabled, false, 'Android: после disable выключен');
  await app2.backend.vault.lock();
  const app3 = loadBackend(opts);
  const failed = await app3.backend.vault.unlockWithDevice();
  eq(failed.ok, false, 'Android: после clear быстрый вход не работает');
  await app3.backend.vault.unlock(PASS);
  eq((await app3.backend.invoke('getState', {})).cards.length, 1, 'Android: фраза работает как fallback');
}

async function testAndroidBiometricBridge() {
  const PASS = 'android-biometric-passphrase';
  const storage = { raw: '{}' };
  const pref = { wrapped: '' };
  let winRef = null;
  const bridge = {
    kvLoad: () => storage.raw,
    kvSave: (text) => {
      storage.raw = String(text);
      return true;
    },
    notifyNow: () => true,
    scheduleLocalNotifications: () => true,
    vaultKeySave: (rawKeyBase64) => {
      if (!rawKeyBase64) return false;
      pref.wrapped = Buffer.from(rawKeyBase64, 'base64').toString('base64');
      return true;
    },
    vaultKeyLoad: () => pref.wrapped || '',
    vaultKeyAvailable: () => Boolean(pref.wrapped),
    vaultKeyClear: () => {
      pref.wrapped = '';
      return true;
    },
    vaultKeyAuthRequired: () => true,
    vaultKeyRequestAuth: (id) => {
      setTimeout(() => {
        if (winRef && typeof winRef.CardMinderDeviceUnlockCallback === 'function') {
          winRef.CardMinderDeviceUnlockCallback(id, pref.wrapped);
        }
      }, 0);
    },
  };
  const app = loadBackend({ bridge });
  winRef = app.windowObj;
  await seedVault(app.backend, PASS, 'Карта Android Auth');
  const enabled = await app.backend.vault.enableDeviceUnlock();
  eq(enabled.ok, true, 'Android auth: enable ok');
  eq(enabled.method, 'android-biometric', 'Android auth: метод android-biometric');
  eq((await app.backend.vault.deviceUnlockStatus()).method, 'android-biometric', 'Android auth: status method');
  await app.backend.vault.lock();
  const app2 = loadBackend({ bridge });
  winRef = app2.windowObj;
  const unlocked = await app2.backend.vault.unlockWithDevice();
  eq(unlocked.ok, true, 'Android auth: unlockWithDevice после подтверждения');
  eq(unlocked.method, 'android-biometric', 'Android auth: метод разблокировки');
  eq((await app2.backend.invoke('getState', {})).cards.length, 1, 'Android auth: карта расшифрована');
}

try {
  await testIndexedDbFallback();
  await testWebAuthnPrf();
  await testAndroidKeystoreBridge();
  await testAndroidBiometricBridge();
  console.log(`ALL DEVICE UNLOCK TESTS PASSED (${checks} assertions)`);
} finally {
  fs.rmSync(bundlePath, { force: true });
}

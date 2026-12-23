// Тесты шифрования CardMinder: формат cardminder-vault-v1, WebCrypto,
// интеграция с офлайн-бэкендом, миграция legacy и смена парольной фразы.
// Запуск: node scripts/test-vault.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

import {
  VAULT_FORMAT,
  DEFAULT_PBKDF2_ITERATIONS,
  VaultError,
  encryptVault,
  decryptVault,
  encryptWithKey,
  decryptWithKey,
  deriveVaultKey,
  deriveVaultKeyRaw,
  importVaultKey,
  reencryptVault,
  parseVault,
  isVaultEnvelope,
  randomBytes,
  bytesToBase64,
  base64ToBytes,
} from '../standalone/vault-crypto.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DIR = '/tmp/opencode';
fs.mkdirSync(TMP_DIR, { recursive: true });
const bundlePath = path.join(TMP_DIR, `cardminder-vault-test-${process.pid}.bundle.js`);

let checks = 0;
function ok(cond, message) {
  assert.ok(cond, message);
  checks++;
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}
async function rejectsCode(promise, code, message) {
  const err = await promise.then(() => null).catch((e) => e);
  ok(err && (err.code === code || err instanceof VaultError), `${message}: получено ${err && (err.code || err.message)}`);
  return err;
}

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

function loadBackend(storage, options = {}) {
  const bridge = {
    kvLoad: () => storage.raw,
    kvSave: (text) => {
      storage.raw = String(text);
      return true;
    },
    notifyNow: () => true,
    scheduleLocalNotifications: () => true,
  };
  const windowObj = {};
  if (!options.noBridge) windowObj.CardMinderAndroid = bridge;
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
  };
  if (options.localStorage) sandbox.localStorage = options.localStorage;
  if (options.indexedDB) sandbox.indexedDB = options.indexedDB;
  vm.createContext(sandbox);
  vm.runInContext(bundleSource, sandbox, { filename: 'backend.bundle.js' });
  const backend = sandbox.CardMinderBackend || windowObj.CardMinderBackend;
  if (!backend || !backend.vault) throw new Error('CardMinderBackend.vault не зарегистрирован');
  return { backend };
}

async function testCrypto() {
  eq(VAULT_FORMAT, 'cardminder-vault-v1', 'формат сейфа');
  eq(DEFAULT_PBKDF2_ITERATIONS, 310000, 'итерации PBKDF2 по умолчанию');

  const plain = JSON.stringify({ cards: [{ name: 'Тест', debt: 1234.5 }], note: 'привет ₽' });
  const env = await encryptVault(plain, 'парольная фраза', { meta: { device_id: 'device-1' } });

  ok(isVaultEnvelope(env), 'isVaultEnvelope(env)');
  ok(isVaultEnvelope(JSON.stringify(env)), 'isVaultEnvelope(json)');
  eq(env.format, 'cardminder-vault-v1', 'env.format');
  eq(env.version, 1, 'env.version');
  eq(env.kdf.name, 'PBKDF2-SHA256', 'env.kdf.name');
  eq(env.kdf.iterations, 310000, 'env.kdf.iterations');
  eq(base64ToBytes(env.kdf.salt).length, 16, 'длина соли 16 байт');
  eq(env.cipher.name, 'AES-256-GCM', 'env.cipher.name');
  eq(base64ToBytes(env.cipher.iv).length, 12, 'длина IV 12 байт');
  eq(base64ToBytes(env.cipher.tag).length, 16, 'длина тега 16 байт');
  eq(base64ToBytes(env.ciphertext).length, new TextEncoder().encode(plain).length, 'длина ciphertext = длине plaintext');
  ok(env.meta && env.meta.app === 'cardminder' && env.meta.created_at && env.meta.updated_at, 'env.meta');
  eq(env.meta.device_id, 'device-1', 'meta.device_id');
  ok(!JSON.stringify(env).includes('1234.5'), 'в конверте нет открытых данных');
  ok(!JSON.stringify(env).includes('привет'), 'в конверте нет открытого текста');

  eq(await decryptVault(env, 'парольная фраза'), plain, 'расшифровка верной фразой');
  eq(await decryptVault(JSON.stringify(env), 'парольная фраза'), plain, 'расшифровка из JSON-строки');

  await rejectsCode(decryptVault(env, 'неверная фраза'), 'VAULT_AUTH', 'неверная фраза отклонена');

  // Уникальные соль, IV и шифртекст на каждое шифрование.
  const env2 = await encryptVault(plain, 'парольная фраза');
  ok(env.kdf.salt !== env2.kdf.salt, 'соль уникальна для каждого сейфа');
  ok(env.cipher.iv !== env2.cipher.iv, 'IV уникален для каждого шифрования');
  ok(env.ciphertext !== env2.ciphertext, 'шифртекст различается');
  eq(await decryptVault(env2, 'парольная фраза'), plain, 'второй конверт расшифрован');

  // Подмена любых полей → ошибка.
  const tamperCt = JSON.parse(JSON.stringify(env));
  const ctBytes = base64ToBytes(tamperCt.ciphertext);
  ctBytes[0] ^= 0xff;
  tamperCt.ciphertext = bytesToBase64(ctBytes);
  await rejectsCode(decryptVault(tamperCt, 'парольная фраза'), 'VAULT_AUTH', 'подмена ciphertext отклонена');

  const tamperTag = JSON.parse(JSON.stringify(env));
  const tagBytes = base64ToBytes(tamperTag.cipher.tag);
  tagBytes[0] ^= 0xff;
  tamperTag.cipher.tag = bytesToBase64(tagBytes);
  await rejectsCode(decryptVault(tamperTag, 'парольная фраза'), 'VAULT_AUTH', 'подмена tag отклонена');

  const tamperIv = JSON.parse(JSON.stringify(env));
  const ivBytes = base64ToBytes(tamperIv.cipher.iv);
  ivBytes[0] ^= 0xff;
  tamperIv.cipher.iv = bytesToBase64(ivBytes);
  await rejectsCode(decryptVault(tamperIv, 'парольная фраза'), 'VAULT_AUTH', 'подмена IV отклонена');

  const tamperIter = JSON.parse(JSON.stringify(env));
  tamperIter.kdf.iterations = 10001;
  await rejectsCode(decryptVault(tamperIter, 'парольная фраза'), 'VAULT_AUTH', 'подмена итераций (AAD) отклонена');

  const tamperFormat = JSON.parse(JSON.stringify(env));
  tamperFormat.format = 'cardminder-vault-v2';
  await rejectsCode(Promise.resolve().then(() => parseVault(tamperFormat)), 'VAULT_FORMAT', 'неизвестный формат отклонён');

  const badKdf = JSON.parse(JSON.stringify(env));
  badKdf.kdf.name = 'PBKDF2-SHA1';
  await rejectsCode(Promise.resolve().then(() => parseVault(badKdf)), 'VAULT_UNSUPPORTED', 'неподдерживаемый KDF отклонён');

  const badSalt = JSON.parse(JSON.stringify(env));
  badSalt.kdf.salt = bytesToBase64(randomBytes(8));
  await rejectsCode(Promise.resolve().then(() => parseVault(badSalt)), 'VAULT_CORRUPT', 'короткая соль отклонена');

  // 310 000 итераций по умолчанию и понижение для быстрых тестовых конвертов.
  const rawKey = await deriveVaultKeyRaw('фраза', env.kdf.salt, 10000);
  eq(rawKey instanceof Uint8Array, true, 'deriveVaultKeyRaw: Uint8Array');
  eq(rawKey.length, 32, 'deriveVaultKeyRaw: 32 байта');
  const importedKey = await importVaultKey(rawKey);
  const key = await deriveVaultKey('фраза', env.kdf.salt, 10000);
  const rawSame = await encryptWithKey('quick', importedKey, {
    salt: env.kdf.salt,
    iterations: 10000,
  });
  eq(await decryptWithKey(rawSame, key), 'quick', 'raw-key и deriveVaultKey совместимы');
  const fast = await encryptWithKey('quick', key, {
    salt: env.kdf.salt,
    iterations: 10000,
  });
  eq(fast.kdf.iterations, 10000, 'encryptWithKey: итерации');
  eq(await decryptWithKey(fast, importedKey), 'quick', 'decryptWithKey: расшифровка');

  const reenc = await reencryptVault(env, 'парольная фраза', 'новая фраза', { iterations: 10000 });
  ok(reenc.kdf.salt !== env.kdf.salt, 'reencryptVault: новая соль');
  eq(await decryptVault(reenc, 'новая фраза'), plain, 'reencryptVault: новая фраза работает');
  eq(reenc.meta.created_at, env.meta.created_at, 'reencryptVault: created_at сохранён');
  await rejectsCode(decryptVault(reenc, 'парольная фраза'), 'VAULT_AUTH', 'reencryptVault: старая фраза не работает');

  // Base64 round-trip.
  const bytes = randomBytes(37);
  eq(base64ToBytes(bytesToBase64(bytes)).length, 37, 'base64 round-trip');
  ok(bytesToBase64(bytes).endsWith('='), 'base64 padding');
}

async function testBackendVault() {
  const PASS = 'test-vault-passphrase';
  const storage = { raw: '{}' };
  const app = loadBackend(storage);
  eq(await app.backend.vault.status(), 'empty', 'backend: статус empty');
  const locked = await app.backend.invoke('getState', {}).then(() => null).catch((e) => e);
  ok(locked && locked.code === 'VAULT_LOCKED', 'backend: до создания сейфа операции отклонены');
  const created = await app.backend.vault.create(PASS);
  eq(created.ok, true, 'backend: create ok');
  eq(created.migrated, false, 'backend: пустой сейф не мигрирует');
  eq(await app.backend.vault.status(), 'unlocked', 'backend: статус unlocked');
  await app.backend.invoke('saveCard', {
    name: 'Секретная карта',
    owner: 'me',
    type: 'floating_grace',
    debt: 4242.42,
    grace_days: 100,
    due_date: '2027-03-01',
  });
  const env = JSON.parse(storage.raw);
  eq(env.format, 'cardminder-vault-v1', 'backend: в хранилище формат vault');
  ok(!storage.raw.includes('Секретная карта') && !storage.raw.includes('4242.42'), 'backend: в хранилище нет открытых данных');

  const exported = await app.backend.vault.exportEncrypted();
  eq(exported.ok, true, 'exportEncrypted: ok');
  eq(exported.mime, 'application/octet-stream', 'exportEncrypted: mime');
  ok(/\.enc$/.test(exported.filename), 'exportEncrypted: имя .enc');
  eq(JSON.parse(exported.content).format, 'cardminder-vault-v1', 'exportEncrypted: формат vault');
  ok(!exported.content.includes('Секретная карта') && !exported.content.includes('4242.42'), 'exportEncrypted: нет открытых данных');

  // Смена парольной фразы.
  const badChange = await app.backend.vault
    .changePassphrase('неверная', 'new-passphrase')
    .then(() => null)
    .catch((e) => e);
  ok(badChange && badChange.code === 'VAULT_AUTH', 'changePassphrase: неверная старая фраза отклонена');
  const changed = await app.backend.vault.changePassphrase(PASS, 'new-passphrase');
  eq(changed.ok, true, 'changePassphrase: ok');
  const env2 = JSON.parse(storage.raw);
  ok(env2.kdf.salt !== env.kdf.salt, 'changePassphrase: новая соль');
  eq(env2.kdf.iterations, 310000, 'changePassphrase: 310 000 итераций');
  ok(!storage.raw.includes('Секретная карта'), 'changePassphrase: данные остаются зашифрованными');
  await app.backend.vault.lock();
  const oldFails = await app.backend.vault
    .unlock(PASS)
    .then(() => null)
    .catch((e) => e);
  ok(oldFails && oldFails.code === 'VAULT_AUTH', 'changePassphrase: старая фраза больше не подходит');
  await app.backend.vault.unlock('new-passphrase');
  const state = await app.backend.invoke('getState', {});
  eq(state.cards.length, 1, 'changePassphrase: карта на месте');
  eq(state.cards[0].name, 'Секретная карта', 'changePassphrase: имя карты на месте');
  eq(state.cards[0].debt, 4242.42, 'changePassphrase: долг на месте');

  // Legacy-миграция из открытого KV.
  const legacyCard = {
    id: 1,
    owner: 'me',
    name: 'Старая карта',
    type: 'floating_grace',
    debt: 777,
    due_date: '2027-04-01',
    grace_days: 100,
  };
  const legacyRaw = JSON.stringify({
    'cardminder:cards': [legacyCard],
    'cardminder:settings': {
      rate: 16.5,
      savings_override: null,
      notification_hour_msk: 10,
      report_enabled: true,
    },
  });
  const lsMap = new Map([
    ['cardminder_local_kv_v1', legacyRaw],
    ['cardminder_state_cache_local_v2', JSON.stringify({ at: 1, data: { cards: [legacyCard] } })],
  ]);
  const fakeLs = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  const legacyStorage = { raw: legacyRaw };
  const legacyApp = loadBackend(legacyStorage, { localStorage: fakeLs });
  eq(await legacyApp.backend.vault.status(), 'legacy', 'legacy: статус legacy');
  const legacyLocked = await legacyApp.backend.invoke('getState', {}).then(() => null).catch((e) => e);
  ok(legacyLocked && legacyLocked.code === 'VAULT_LOCKED', 'legacy: до миграции операции отклонены');
  const migrated = await legacyApp.backend.vault.create(PASS);
  eq(migrated.migrated, true, 'legacy: migrated=true');
  eq(await legacyApp.backend.vault.status(), 'unlocked', 'legacy: после миграции unlocked');
  const legacyEnv = JSON.parse(legacyStorage.raw);
  eq(legacyEnv.format, 'cardminder-vault-v1', 'legacy: хранилище зашифровано');
  ok(!legacyStorage.raw.includes('Старая карта') && !legacyStorage.raw.includes('cardminder:cards'), 'legacy: открытых данных нет');
  const legacyState = await legacyApp.backend.invoke('getState', {});
  eq(legacyState.cards.length, 1, 'legacy: карта перенесена');
  eq(legacyState.cards[0].name, 'Старая карта', 'legacy: имя карты');
  eq(legacyState.cards[0].debt, 777, 'legacy: долг');
  ok(!lsMap.has('cardminder_local_kv_v1'), 'legacy: открытый localStorage-дубль удалён');
  ok(!lsMap.has('cardminder_state_cache_local_v2'), 'legacy: открытый кэш состояния удалён');

  // Битый сейф.
  const corruptStorage = { raw: '{broken-json' };
  const corruptApp = loadBackend(corruptStorage);
  eq(await corruptApp.backend.vault.status(), 'corrupt', 'corrupt: статус corrupt');
  const corruptCreate = await corruptApp.backend.vault
    .create(PASS)
    .then(() => null)
    .catch((e) => e);
  ok(corruptCreate && corruptCreate.code === 'VAULT_CORRUPT', 'corrupt: create отклонён');
  const corruptUnlock = await corruptApp.backend.vault
    .unlock(PASS)
    .then(() => null)
    .catch((e) => e);
  ok(corruptUnlock && corruptUnlock.code === 'VAULT_CORRUPT', 'corrupt: unlock отклонён');

  // Сейф с подменённым шифртекстом не расшифровывается.
  const tamperedStorage = { raw: storage.raw };
  const tamperedEnv = JSON.parse(tamperedStorage.raw);
  const tamperedBytes = base64ToBytes(tamperedEnv.ciphertext);
  tamperedBytes[0] ^= 0xff;
  tamperedEnv.ciphertext = bytesToBase64(tamperedBytes);
  tamperedStorage.raw = JSON.stringify(tamperedEnv);
  const tamperedApp = loadBackend(tamperedStorage);
  eq(await tamperedApp.backend.vault.status(), 'locked', 'tampered: статус locked');
  const tamperedUnlock = await tamperedApp.backend.vault
    .unlock('new-passphrase')
    .then(() => null)
    .catch((e) => e);
  ok(tamperedUnlock && tamperedUnlock.code === 'VAULT_AUTH', 'tampered: unlock отклонён');

  // Сброс локального сейфа с экрана «Забыли фразу?» (без старой фразы).
  const resetStorage = { raw: '{}' };
  const resetLs = new Map([
    ['cardminder_yandex_token_v1', '{"dummy":1}'],
    ['cardminder_yandex_sync_v1', '{"path":"app:/vault.enc"}'],
    ['cardminder_state_cache_local_v2', '{"cards":[]}'],
  ]);
  const resetApp = loadBackend(resetStorage, {
    localStorage: {
      getItem: (k) => (resetLs.has(k) ? resetLs.get(k) : null),
      setItem: (k, v) => resetLs.set(k, String(v)),
      removeItem: (k) => resetLs.delete(k),
    },
  });
  await resetApp.backend.vault.create(PASS);
  await resetApp.backend.invoke('saveCard', {
    name: 'Карта до сброса',
    owner: 'me',
    type: 'floating_grace',
    debt: 999,
    grace_days: 100,
    due_date: '2027-06-01',
  });
  await resetApp.backend.vault.lock();
  eq(await resetApp.backend.vault.status(), 'locked', 'reset: сейф заблокирован перед сбросом');
  const resetRes = await resetApp.backend.vault.reset();
  eq(resetRes.ok, true, 'reset: выполнен из заблокированного состояния');
  eq(await resetApp.backend.vault.status(), 'empty', 'reset: статус empty');
  eq(resetStorage.raw, '{}', 'reset: локальное хранилище очищено');
  ok(!resetLs.has('cardminder_yandex_token_v1'), 'reset: локальный токен Яндекса удалён');
  ok(!resetLs.has('cardminder_yandex_sync_v1'), 'reset: sync-метаданные удалены');
  ok(!resetLs.has('cardminder_state_cache_local_v2'), 'reset: кэш состояния удалён');
  const afterReset = await resetApp.backend
    .invoke('getState', {})
    .then(() => null)
    .catch((e) => e);
  ok(afterReset && afterReset.code === 'VAULT_LOCKED', 'reset: старые данные недоступны');
  await resetApp.backend.vault.create('new-passphrase-after-reset');
  const freshState = await resetApp.backend.invoke('getState', {});
  eq(freshState.cards.length, 0, 'reset: новый сейф пуст (старые карты удалены)');

  // Смена фразы без старой из разблокированного сейфа (после быстрого входа).
  const cpStorage = { raw: '{}' };
  const cpApp = loadBackend(cpStorage);
  await cpApp.backend.vault.create(PASS);
  await cpApp.backend.invoke('saveCard', {
    name: 'Карта при смене фразы',
    owner: 'me',
    type: 'floating_grace',
    debt: 1234,
    grace_days: 100,
    due_date: '2027-06-02',
  });
  const cpRes = await cpApp.backend.vault.changePassphraseWithCurrentKey('fresh-passphrase-2');
  eq(cpRes.ok, true, 'changePassphraseWithCurrentKey: ok');
  await cpApp.backend.vault.lock();
  const oldPassFails = await cpApp.backend.vault
    .unlock(PASS)
    .then(() => null)
    .catch((e) => e);
  ok(oldPassFails && oldPassFails.code === 'VAULT_AUTH', 'changePassphraseWithCurrentKey: старая фраза не подходит');
  await cpApp.backend.vault.unlock('fresh-passphrase-2');
  const cpState = await cpApp.backend.invoke('getState', {});
  eq(cpState.cards.length, 1, 'changePassphraseWithCurrentKey: карта на месте');
  eq(cpState.cards[0].name, 'Карта при смене фразы', 'changePassphraseWithCurrentKey: имя карты');

  // Импорт зашифрованного .enc из файла
  const expStorage = { raw: '{}' };
  const expApp = loadBackend(expStorage);
  await expApp.backend.vault.create(PASS);
  await expApp.backend.invoke('saveCard', {
    name: 'Карта из .enc',
    owner: 'me',
    type: 'floating_grace',
    debt: 4321,
    grace_days: 100,
    due_date: '2027-06-03',
  });
  const exportedFile = await expApp.backend.vault.exportEncrypted();
  const impStorage = { raw: '{}' };
  const impApp = loadBackend(impStorage);
  await impApp.backend.vault.create('other-pass');
  await impApp.backend.invoke('saveCard', {
    name: 'Локальная чужая',
    owner: 'me',
    type: 'floating_grace',
    debt: 1,
    grace_days: 100,
    due_date: '2027-06-04',
  });
  const impNeedPass = await impApp.backend.vault
    .importEncrypted({ content: exportedFile.content })
    .then(() => null)
    .catch((e) => e);
  ok(impNeedPass && impNeedPass.code === 'PASSPHRASE_REQUIRED', 'importEncrypted: другая соль → нужна фраза');
  const impRes = await impApp.backend.vault.importEncrypted({
    content: exportedFile.content,
    passphrase: PASS,
  });
  eq(impRes.ok, true, 'importEncrypted: ok');
  eq(impRes.key_changed, true, 'importEncrypted: ключ принят из файла');
  const impState = await impApp.backend.invoke('getState', {});
  eq(impState.cards.length, 1, 'importEncrypted: карты из файла');
  eq(impState.cards[0].name, 'Карта из .enc', 'importEncrypted: имя карты');
  await impApp.backend.vault.lock();
  await impApp.backend.vault.unlock(PASS);
  ok((await impApp.backend.invoke('getState', {})).cards.length === 1, 'importEncrypted: сейф открывается фразой из файла');

  // Задержка после нескольких неверных парольных фраз
  const cdMap = new Map();
  const cdApp = loadBackend(
    { raw: '{}' },
    {
      localStorage: {
        getItem: (k) => (cdMap.has(k) ? cdMap.get(k) : null),
        setItem: (k, v) => cdMap.set(k, String(v)),
        removeItem: (k) => cdMap.delete(k),
      },
    },
  );
  await cdApp.backend.vault.create(PASS);
  await cdApp.backend.vault.lock();
  for (let i = 0; i < 2; i++) {
    const e = await cdApp.backend.vault.unlock('wrong').then(() => null).catch((err) => err);
    ok(e && e.code === 'VAULT_AUTH', 'cooldown: ошибка ' + (i + 1));
  }
  const thirdErr = await cdApp.backend.vault.unlock('wrong').then(() => null).catch((err) => err);
  ok(thirdErr && thirdErr.code === 'VAULT_AUTH' && /Повторите через/.test(thirdErr.message), 'cooldown: после 3 ошибок задержка');
  const blocked = await cdApp.backend.vault.unlock(PASS).then(() => null).catch((err) => err);
  ok(blocked && blocked.code === 'VAULT_COOLDOWN', 'cooldown: немедленная попытка отклонена с VAULT_COOLDOWN');
}

try {
  await testCrypto();
  await testBackendVault();
  console.log(`ALL VAULT TESTS PASSED (${checks} assertions)`);
} finally {
  fs.rmSync(bundlePath, { force: true });
}

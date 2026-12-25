// Браузерный sdk-адаптер для локального бэкенда (Android WebView и PWA).
// Данные KV хранятся только в зашифрованном виде: конверт cardminder-vault-v1
// (AES-256-GCM + ключ из парольной фразы через PBKDF2-SHA256).
// Хранилище: Android-мост kvLoad/kvSave → IndexedDB → localStorage (fallback).

import {
  VAULT_FORMAT,
  DEFAULT_PBKDF2_ITERATIONS,
  SALT_BYTES,
  deriveVaultKeyRaw,
  importVaultKey,
  encryptWithKey,
  decryptWithKey,
  parseVault,
  randomBytes,
  bytesToBase64,
  base64ToBytes,
  utf8Encode,
  VaultError,
} from './vault-crypto.js';
import {
  getDeviceUnlockStatus,
  enableDeviceUnlock as enableDeviceKey,
  unlockWithDeviceKey,
  disableDeviceUnlock as disableDeviceKey,
} from './device-unlock.js';
import {
  SyncError,
  SYNC_VAULT_PATH,
  SYNC_BACKUPS_DIR,
  SYNC_BACKUP_KEEP,
  checkYandexToken,
  getResourceMeta,
  downloadResource,
  downloadResourceBytes,
  uploadResource,
  ensureFolderPath,
  SYNC_RECEIPTS_DIR,
  backupRemoteVault,
  listRemoteBackups,
} from './yandex-sync.js';
import {
  GoogleDriveError,
  GOOGLE_DRIVE_BACKUP_KEEP,
  GOOGLE_DRIVE_VAULT_NAME,
  backupGoogleDriveVault,
  listGoogleDriveBackups,
  restoreGoogleDriveVault,
  validateGoogleDriveToken,
} from './google-drive.js';

const LOCAL_STORAGE_KEY = 'cardminder_local_kv_v1';
const IDB_NAME = 'cardminder-pwa';
const IDB_STORE = 'kv';
const IDB_RECORD_KEY = 'local_kv_v1';
const LEGACY_STATE_CACHE_KEY = 'cardminder_state_cache_local_v2';
const YANDEX_TOKEN_KEY = 'cardminder_yandex_token_v1';
const YANDEX_META_KEY = 'cardminder_yandex_sync_v1';
const GOOGLE_TOKEN_KEY = 'cardminder_google_token_v1';
const GOOGLE_META_KEY = 'cardminder_google_drive_v1';
const GOOGLE_OAUTH_STATE_KEY = 'cardminder_google_oauth_state_v1';
const GOOGLE_OAUTH_STATE_RE = /^[A-Za-z0-9._~-]{1,256}$/;
const VAULT_FAIL_KEY = 'cardminder_vault_fail_v1';
const MAX_RECEIPT_PHOTO_BASE64 = 12 * 1024 * 1024;
const MAX_RECEIPT_PHOTO_BYTES = 8 * 1024 * 1024;
const RECEIPT_PHOTO_PATH_RE =
  /^app:\/receipts\/(\d{4}-(?:0[1-9]|1[0-2]))\/([A-Za-z0-9_-]{1,80})\.jpg$/;
const BACKUP_PATH_RE = /^app:\/backups\/[A-Za-z0-9._-]{1,160}\.enc$/;
let vaultFailMemory = { count: 0, until: 0 };

let mem = null;
let loadPromise = null;
let writeChain = Promise.resolve();
let vaultKey = null;
let vaultRawKey = null;
let vaultSalt = null;
let vaultIterations = DEFAULT_PBKDF2_ITERATIONS;
let vaultCreatedAt = null;
let unlocked = false;
let pendingNewDevice = null;

function bridge() {
  try {
    if (typeof window !== 'undefined' && window.CardMinderAndroid) return window.CardMinderAndroid;
  } catch (err) {
    /* noop */
  }
  return null;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function hasIndexedDB() {
  try {
    return typeof indexedDB !== 'undefined' && Boolean(indexedDB);
  } catch (err) {
    return false;
  }
}

function idbOpen() {
  return new Promise(function (resolve, reject) {
    let req;
    try {
      req = indexedDB.open(IDB_NAME, 1);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = function () {
      try {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      } catch (err) {
        /* noop */
      }
    };
    req.onsuccess = function () {
      resolve(req.result);
    };
    req.onerror = function () {
      reject(req.error || new Error('IndexedDB open failed'));
    };
    req.onblocked = function () {
      reject(new Error('IndexedDB blocked'));
    };
  });
}

function idbRead() {
  return idbOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(IDB_RECORD_KEY);
        req.onsuccess = function () {
          resolve(req.result == null ? '{}' : String(req.result));
        };
        req.onerror = function () {
          reject(req.error || new Error('IndexedDB read failed'));
        };
        tx.oncomplete = function () {
          try {
            db.close();
          } catch (err) {
            /* noop */
          }
        };
      } catch (err) {
        try {
          db.close();
        } catch (closeErr) {
          /* noop */
        }
        reject(err);
      }
    });
  });
}

function idbWrite(text) {
  return idbOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const req = store.put(text, IDB_RECORD_KEY);
        req.onsuccess = function () {
          resolve(true);
        };
        req.onerror = function () {
          reject(req.error || new Error('IndexedDB write failed'));
        };
        tx.oncomplete = function () {
          try {
            db.close();
          } catch (err) {
            /* noop */
          }
        };
      } catch (err) {
        try {
          db.close();
        } catch (closeErr) {
          /* noop */
        }
        reject(err);
      }
    });
  });
}

async function readRawAsync() {
  const b = bridge();
  if (b && typeof b.kvLoad === 'function') {
    try {
      return String(b.kvLoad() || '{}');
    } catch (err) {
      return '{}';
    }
  }
  let idbText = null;
  if (hasIndexedDB()) {
    try {
      idbText = await idbRead();
      const trimmed = String(idbText || '').trim();
      if (trimmed && trimmed !== '{}') return idbText;
    } catch (err) {
      console.warn('IndexedDB read failed, fallback localStorage', err);
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const lsText = localStorage.getItem(LOCAL_STORAGE_KEY) || '';
      const lsTrimmed = String(lsText).trim();
      if (lsTrimmed && lsTrimmed !== '{}') return lsText;
    }
  } catch (err) {
    /* noop */
  }
  if (idbText != null) return idbText;
  return '{}';
}

async function writeRawAsync(text) {
  const b = bridge();
  if (b && typeof b.kvSave === 'function') {
    const ok = b.kvSave(text);
    if (ok === false) throw new Error('Не удалось сохранить локальные данные');
    return 'bridge';
  }
  if (hasIndexedDB()) {
    try {
      await idbWrite(text);
      return 'idb';
    } catch (err) {
      console.warn('IndexedDB write failed, fallback localStorage', err);
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_STORAGE_KEY, text);
      return 'localStorage';
    }
  } catch (err) {
    /* noop */
  }
  throw new Error('Локальное хранилище недоступно');
}

function parseKv(text) {
  const map = new Map();
  try {
    const parsed = JSON.parse(text || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) map.set(key, value);
    }
  } catch (err) {
    /* повреждённый файл — начинаем с пустого KV */
  }
  // Обратная совместимость старых сейфов: новые разделы по умолчанию — пустые.
  if (!map.has('cardminder:subscriptions')) map.set('cardminder:subscriptions', []);
  if (!map.has('cardminder:accounts')) map.set('cardminder:accounts', []);
  if (!map.has('cardminder:tx_months')) map.set('cardminder:tx_months', []);
  return map;
}

function parseJsonObject(text) {
  try {
    const parsed = JSON.parse(String(text || '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    return null;
  } catch (err) {
    return null;
  }
}

function cleanupPlaintextArtifacts(mode) {
  try {
    if (typeof localStorage !== 'undefined') {
      if (mode === 'idb' || mode === 'bridge') {
        localStorage.removeItem(LOCAL_STORAGE_KEY);
      }
      localStorage.removeItem(LEGACY_STATE_CACHE_KEY);
    }
  } catch (err) {
    /* noop */
  }
}

function ensureLoaded() {
  if (!unlocked || !vaultKey) {
    return Promise.reject(new VaultError('Сейф заблокирован', 'VAULT_LOCKED'));
  }
  if (mem) return Promise.resolve(mem);
  if (!loadPromise) {
    loadPromise = (async function () {
      const raw = await readRawAsync();
      const trimmed = String(raw == null ? '' : raw).trim();
      if (!trimmed || trimmed === '{}') {
        mem = new Map();
        return mem;
      }
      const env = parseVault(trimmed);
      const plaintext = await decryptWithKey(env, vaultKey);
      mem = parseKv(plaintext);
      return mem;
    })();
    loadPromise.catch(function () {
      loadPromise = null;
    });
  }
  return loadPromise;
}

async function persist() {
  if (!unlocked || !vaultKey) {
    throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  }
  const map = await ensureLoaded();
  const plaintext = JSON.stringify(Object.fromEntries(map.entries()));
  const envelope = await encryptWithKey(plaintext, vaultKey, {
    salt: vaultSalt,
    iterations: vaultIterations,
    meta: { created_at: vaultCreatedAt || undefined },
  });
  vaultCreatedAt = envelope.meta && envelope.meta.created_at ? envelope.meta.created_at : vaultCreatedAt;
  const text = JSON.stringify(envelope);
  const run = writeChain.then(async function () {
    const mode = await writeRawAsync(text);
    cleanupPlaintextArtifacts(mode);
    return mode;
  });
  writeChain = run.catch(function () {
    /* ошибка уже вернётся вызывающему */
  });
  return run;
}

async function vaultStatus() {
  if (unlocked) return 'unlocked';
  const raw = await readRawAsync();
  const trimmed = String(raw == null ? '' : raw).trim();
  if (!trimmed || trimmed === '{}') return 'empty';
  const parsed = parseJsonObject(trimmed);
  if (!parsed) return 'corrupt';
  if (parsed.format === VAULT_FORMAT) return 'locked';
  if (Object.keys(parsed).length === 0) return 'empty';
  return 'legacy';
}

async function createVault(passphrase) {
  if (typeof passphrase !== 'string' || !passphrase) {
    throw new VaultError('Введите парольную фразу', 'VAULT_PASS');
  }
  const raw = await readRawAsync();
  const trimmed = String(raw == null ? '' : raw).trim();
  let legacyMap = new Map();
  let migrated = false;
  if (trimmed && trimmed !== '{}') {
    const parsed = parseJsonObject(trimmed);
    if (!parsed) throw new VaultError('Хранилище повреждено — создание сейфа невозможно', 'VAULT_CORRUPT');
    if (parsed.format === VAULT_FORMAT) throw new VaultError('Сейф уже создан', 'VAULT_EXISTS');
    legacyMap = parseKv(trimmed);
    migrated = legacyMap.size > 0;
  }
  const salt = bytesToBase64(randomBytes(SALT_BYTES));
  const iterations = DEFAULT_PBKDF2_ITERATIONS;
  const rawKey = await deriveVaultKeyRaw(passphrase, salt, iterations);
  const key = await importVaultKey(rawKey);
  const previous = {
    unlocked,
    vaultKey,
    vaultRawKey,
    vaultSalt,
    vaultIterations,
    vaultCreatedAt,
    mem,
    loadPromise,
    writeChain,
  };
  unlocked = true;
  vaultKey = key;
  vaultRawKey = rawKey;
  vaultSalt = salt;
  vaultIterations = iterations;
  vaultCreatedAt = new Date().toISOString();
  mem = legacyMap;
  loadPromise = Promise.resolve(mem);
  writeChain = Promise.resolve();
  try {
    await persist();
  } catch (err) {
    unlocked = previous.unlocked;
    vaultKey = previous.vaultKey;
    vaultRawKey = previous.vaultRawKey;
    vaultSalt = previous.vaultSalt;
    vaultIterations = previous.vaultIterations;
    vaultCreatedAt = previous.vaultCreatedAt;
    mem = previous.mem;
    loadPromise = previous.loadPromise;
    writeChain = previous.writeChain;
    throw err;
  }
  clearVaultFail();
  pendingNewDevice = null;
  return { ok: true, migrated };
}

async function unlockVault(passphrase) {
  if (typeof passphrase !== 'string' || !passphrase) {
    throw new VaultError('Введите парольную фразу', 'VAULT_PASS');
  }
  const failState = getVaultFailState();
  const cooldownMs = failState.until - Date.now();
  if (cooldownMs > 0) {
    throw new VaultError(
      'Слишком много неверных попыток. Повторите через ' + Math.ceil(cooldownMs / 1000) + ' с.',
      'VAULT_COOLDOWN',
    );
  }
  const raw = await readRawAsync();
  const trimmed = String(raw == null ? '' : raw).trim();
  if (!trimmed || trimmed === '{}') {
    throw new VaultError('Сейф ещё не создан', 'VAULT_NOT_CREATED');
  }
  const parsed = parseJsonObject(trimmed);
  if (!parsed || parsed.format !== VAULT_FORMAT) {
    throw new VaultError('Сейф не найден или повреждён', 'VAULT_CORRUPT');
  }
  const env = parseVault(trimmed);
  let rawKey = null;
  let key = null;
  let plaintext = null;
  try {
    rawKey = await deriveVaultKeyRaw(passphrase, env.kdf.salt, env.kdf.iterations);
    key = await importVaultKey(rawKey);
    plaintext = await decryptWithKey(env, key);
  } catch (err) {
    const info = await registerVaultFail();
    const msg =
      info.delay > 0
        ? 'Неверная парольная фраза. Повторите через ' + Math.ceil(info.delay / 1000) + ' с.'
        : 'Неверная парольная фраза или повреждённый сейф';
    throw new VaultError(msg, err && err.code === 'VAULT_AUTH' ? 'VAULT_AUTH' : err.code || 'VAULT_AUTH');
  }
  clearVaultFail();
  unlocked = true;
  vaultKey = key;
  vaultRawKey = rawKey;
  vaultSalt = env.kdf.salt;
  vaultIterations = env.kdf.iterations;
  vaultCreatedAt = env.meta && env.meta.created_at ? env.meta.created_at : null;
  mem = parseKv(plaintext);
  loadPromise = Promise.resolve(mem);
  writeChain = Promise.resolve();
  return { ok: true };
}

async function lockVault() {
  try {
    await writeChain;
  } catch (err) {
    /* noop */
  }
  unlocked = false;
  vaultKey = null;
  vaultRawKey = null;
  vaultSalt = null;
  vaultIterations = DEFAULT_PBKDF2_ITERATIONS;
  vaultCreatedAt = null;
  mem = null;
  loadPromise = null;
  writeChain = Promise.resolve();
  return { ok: true };
}

async function changePassphrase(oldPassphrase, newPassphrase) {
  if (typeof oldPassphrase !== 'string' || !oldPassphrase) {
    throw new VaultError('Введите текущую парольную фразу', 'VAULT_PASS');
  }
  if (typeof newPassphrase !== 'string' || !newPassphrase) {
    throw new VaultError('Введите новую парольную фразу', 'VAULT_PASS');
  }
  await writeChain;
  const raw = await readRawAsync();
  const trimmed = String(raw == null ? '' : raw).trim();
  if (!trimmed || trimmed === '{}') throw new VaultError('Сейф ещё не создан', 'VAULT_NOT_CREATED');
  const parsed = parseJsonObject(trimmed);
  if (!parsed || parsed.format !== VAULT_FORMAT) {
    throw new VaultError('Сейф не найден или повреждён', 'VAULT_CORRUPT');
  }
  const env = parseVault(trimmed);
  const oldRawKey = await deriveVaultKeyRaw(oldPassphrase, env.kdf.salt, env.kdf.iterations);
  const oldKey = await importVaultKey(oldRawKey);
  const plaintext = await decryptWithKey(env, oldKey);
  const newSalt = bytesToBase64(randomBytes(SALT_BYTES));
  const iterations = DEFAULT_PBKDF2_ITERATIONS;
  const newRawKey = await deriveVaultKeyRaw(newPassphrase, newSalt, iterations);
  const newKey = await importVaultKey(newRawKey);
  const newEnv = await encryptWithKey(plaintext, newKey, {
    salt: newSalt,
    iterations,
    meta: { created_at: env.meta && env.meta.created_at },
  });
  const tokenPlain = await decryptLocalTokenWithKey(oldKey);
  const googlePlain = await decryptLocalSecretWithKey(GOOGLE_TOKEN_KEY, oldKey);
  const mode = await writeRawAsync(JSON.stringify(newEnv));
  cleanupPlaintextArtifacts(mode);
  try {
    await disableDeviceKey();
  } catch (err) {
    /* noop */
  }
  await reencryptLocalToken(tokenPlain, newKey, newSalt, iterations);
  await reencryptLocalSecret(GOOGLE_TOKEN_KEY, googlePlain, newKey, newSalt, iterations);
  if (unlocked) {
    vaultKey = newKey;
    vaultRawKey = newRawKey;
    vaultSalt = newSalt;
    vaultIterations = iterations;
    vaultCreatedAt = newEnv.meta.created_at;
    mem = parseKv(plaintext);
    loadPromise = Promise.resolve(mem);
  }
  return { ok: true };
}

async function resetVault() {
  try {
    await writeChain;
  } catch (err) {
    /* noop */
  }
  try {
    await disableDeviceKey();
  } catch (err) {
    /* noop */
  }
  const mode = await writeRawAsync('{}');
  cleanupPlaintextArtifacts(mode);
  lsRemove(YANDEX_TOKEN_KEY);
  lsRemove(YANDEX_META_KEY);
  lsRemove(GOOGLE_TOKEN_KEY);
  lsRemove(GOOGLE_META_KEY);
  lsRemove(LEGACY_STATE_CACHE_KEY);
  clearVaultFail();
  pendingNewDevice = null;
  unlocked = false;
  vaultKey = null;
  vaultRawKey = null;
  vaultSalt = null;
  vaultIterations = DEFAULT_PBKDF2_ITERATIONS;
  vaultCreatedAt = null;
  mem = null;
  loadPromise = null;
  writeChain = Promise.resolve();
  return { ok: true };
}

async function exportVaultEncrypted() {
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  await writeChain;
  const raw = String((await readRawAsync()) || '').trim();
  const env = parseVault(raw);
  const date = new Date().toISOString().slice(0, 10);
  return {
    ok: true,
    filename: `cardminder-vault-${date}.enc`,
    mime: 'application/octet-stream',
    content: raw,
    format: env.format,
  };
}

function getVaultFailState() {
  const raw = lsGet(VAULT_FAIL_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return { count: Number(parsed.count) || 0, until: Number(parsed.until) || 0 };
      }
    } catch (err) {
      /* noop */
    }
  }
  return { count: vaultFailMemory.count || 0, until: vaultFailMemory.until || 0 };
}

function saveVaultFailState(state) {
  vaultFailMemory = { count: state.count || 0, until: state.until || 0 };
  const text = JSON.stringify(vaultFailMemory);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(VAULT_FAIL_KEY, text);
  } catch (err) {
    /* noop */
  }
}

function clearVaultFail() {
  vaultFailMemory = { count: 0, until: 0 };
  lsRemove(VAULT_FAIL_KEY);
}

async function registerVaultFail() {
  const prev = getVaultFailState();
  const now = Date.now();
  const count = (prev.count || 0) + 1;
  let delay = 0;
  if (count >= 5) delay = 8000;
  else if (count >= 3) delay = 2000;
  saveVaultFailState({ count, until: now + delay });
  return { count, delay };
}

async function importEncryptedVault(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const content = String(input.content || '').trim();
  if (!content) throw new VaultError('Файл пуст или повреждён', 'VAULT_CORRUPT');
  const parsed = parseJsonObject(content);
  if (!parsed || parsed.format !== VAULT_FORMAT) {
    throw new VaultError('Файл не является сейфом cardminder-vault-v1', 'VAULT_FORMAT');
  }
  if (!unlocked || !vaultKey) throw new VaultError('Сначала разблокируйте текущий сейф', 'VAULT_LOCKED');
  await writeChain;
  const prevMeta = getSyncMetaStore();
  const applied = await applyRemoteVaultText(
    content,
    { modified: null, md5: null },
    input.passphrase ? String(input.passphrase) : '',
    null,
  );
  if (Object.keys(prevMeta).length) saveSyncMetaStore(prevMeta);
  else lsRemove(YANDEX_META_KEY);
  return { ok: true, restored: true, key_changed: applied.keyChanged };
}

async function changePassphraseWithCurrentKey(newPassphrase) {
  if (!unlocked || !vaultKey) {
    throw new VaultError('Сейф должен быть разблокирован', 'VAULT_LOCKED');
  }
  if (typeof newPassphrase !== 'string' || !newPassphrase) {
    throw new VaultError('Введите новую парольную фразу', 'VAULT_PASS');
  }
  await writeChain;
  const map = await ensureLoaded();
  const plaintext = JSON.stringify(Object.fromEntries(map.entries()));
  const oldKey = vaultKey;
  const oldDeviceStatus = await getDeviceUnlockStatus().catch(function () {
    return { enabled: false };
  });
  const newSalt = bytesToBase64(randomBytes(SALT_BYTES));
  const iterations = DEFAULT_PBKDF2_ITERATIONS;
  const newRawKey = await deriveVaultKeyRaw(newPassphrase, newSalt, iterations);
  const newKey = await importVaultKey(newRawKey);
  const newEnv = await encryptWithKey(plaintext, newKey, {
    salt: newSalt,
    iterations,
    meta: { created_at: vaultCreatedAt || undefined },
  });
  const tokenPlain = await decryptLocalTokenWithKey(oldKey);
  const googlePlain = await decryptLocalSecretWithKey(GOOGLE_TOKEN_KEY, oldKey);
  const mode = await writeRawAsync(JSON.stringify(newEnv));
  cleanupPlaintextArtifacts(mode);
  try {
    await disableDeviceKey();
  } catch (err) {
    /* noop */
  }
  await reencryptLocalToken(tokenPlain, newKey, newSalt, iterations);
  await reencryptLocalSecret(GOOGLE_TOKEN_KEY, googlePlain, newKey, newSalt, iterations);
  vaultKey = newKey;
  vaultRawKey = newRawKey;
  vaultSalt = newSalt;
  vaultIterations = iterations;
  vaultCreatedAt = newEnv.meta.created_at;
  mem = parseKv(plaintext);
  loadPromise = Promise.resolve(mem);
  writeChain = Promise.resolve();
  if (oldDeviceStatus && oldDeviceStatus.enabled) {
    try {
      await enableDeviceKey(newRawKey);
    } catch (err) {
      /* быстрый вход можно включить заново вручную */
    }
  }
  return { ok: true };
}

async function unlockWithRawKey(rawKeyInput) {
  const rawKey = rawKeyInput instanceof Uint8Array ? rawKeyInput : new Uint8Array(rawKeyInput || []);
  if (rawKey.length !== 32) throw new VaultError('Некорректный ключ сейфа', 'VAULT_KEY');
  const raw = await readRawAsync();
  const trimmed = String(raw == null ? '' : raw).trim();
  if (!trimmed || trimmed === '{}') throw new VaultError('Сейф ещё не создан', 'VAULT_NOT_CREATED');
  const parsed = parseJsonObject(trimmed);
  if (!parsed || parsed.format !== VAULT_FORMAT) {
    throw new VaultError('Сейф не найден или повреждён', 'VAULT_CORRUPT');
  }
  const env = parseVault(trimmed);
  const key = await importVaultKey(rawKey);
  const plaintext = await decryptWithKey(env, key);
  unlocked = true;
  vaultKey = key;
  vaultRawKey = new Uint8Array(rawKey);
  vaultSalt = env.kdf.salt;
  vaultIterations = env.kdf.iterations;
  vaultCreatedAt = env.meta && env.meta.created_at ? env.meta.created_at : null;
  mem = parseKv(plaintext);
  loadPromise = Promise.resolve(mem);
  writeChain = Promise.resolve();
  return { ok: true };
}

async function enableDeviceUnlock() {
  if (!unlocked || !vaultRawKey) {
    throw new VaultError('Сначала разблокируйте сейф', 'VAULT_LOCKED');
  }
  return enableDeviceKey(vaultRawKey);
}

async function unlockWithDevice() {
  if (unlocked) return { ok: true, method: 'unlocked' };
  const res = await unlockWithDeviceKey();
  if (!res || !res.ok || !res.rawKey) {
    return { ok: false, method: res && res.method ? res.method : null };
  }
  try {
    await unlockWithRawKey(res.rawKey);
    return { ok: true, method: res.method };
  } catch (err) {
    try {
      await disableDeviceKey();
    } catch (disableErr) {
      /* noop */
    }
    return {
      ok: false,
      method: res.method || null,
      error: err && err.message ? err.message : 'device key invalid',
    };
  }
}

async function disableDeviceUnlock() {
  await disableDeviceKey();
  return { ok: true };
}

async function deviceUnlockStatus() {
  return getDeviceUnlockStatus();
}

/* ---------------- Яндекс Диск: токен, метаданные, синхронизация ---------------- */

function lsGet(key) {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
  } catch (err) {
    /* noop */
  }
  return null;
}

function lsSet(key, value) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
      return true;
    }
  } catch (err) {
    /* noop */
  }
  return false;
}

function lsRemove(key) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch (err) {
    /* noop */
  }
}

function getSyncMetaStore() {
  const raw = lsGet(YANDEX_META_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    return {};
  }
}

function saveSyncMetaStore(meta) {
  lsSet(YANDEX_META_KEY, JSON.stringify(meta || {}));
}

async function decryptLocalTokenWithKey(key) {
  const raw = lsGet(YANDEX_TOKEN_KEY);
  if (!raw) return null;
  try {
    const env = parseVault(raw);
    const token = await decryptWithKey(env, key);
    return token || null;
  } catch (err) {
    return null;
  }
}

async function decryptLocalSecretWithKey(storageKey, key) {
  const raw = lsGet(storageKey);
  if (!raw) return null;
  try {
    const env = parseVault(raw);
    const value = await decryptWithKey(env, key);
    return value || null;
  } catch (err) {
    return null;
  }
}

async function reencryptLocalSecret(storageKey, plaintext, newKey, newSalt, newIterations) {
  if (!plaintext) {
    if (lsGet(storageKey)) lsRemove(storageKey);
    return;
  }
  try {
    const env = await encryptWithKey(plaintext, newKey, {
      salt: newSalt,
      iterations: newIterations,
      meta: { created_at: vaultCreatedAt || undefined },
    });
    lsSet(storageKey, JSON.stringify(env));
  } catch (err) {
    lsRemove(storageKey);
  }
}

async function reencryptLocalToken(tokenPlain, newKey, newSalt, newIterations) {
  return reencryptLocalSecret(YANDEX_TOKEN_KEY, tokenPlain, newKey, newSalt, newIterations);
}

async function getYandexToken() {
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  const token = await decryptLocalTokenWithKey(vaultKey);
  return token || '';
}

async function setYandexTokenEncrypted(token) {
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  const trimmed = String(token || '').trim();
  if (!trimmed) {
    lsRemove(YANDEX_TOKEN_KEY);
    lsRemove(YANDEX_META_KEY);
    return { ok: true, hasToken: false };
  }
  const env = await encryptWithKey(trimmed, vaultKey, {
    salt: vaultSalt,
    iterations: vaultIterations,
    meta: { created_at: vaultCreatedAt || undefined },
  });
  lsSet(YANDEX_TOKEN_KEY, JSON.stringify(env));
  return { ok: true, hasToken: true };
}

function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

async function sha256Hex(text) {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (!c || !c.subtle) throw new VaultError('WebCrypto недоступен', 'NO_WEBCRYPTO');
  const digest = await c.subtle.digest('SHA-256', utf8Encode(String(text || '')));
  return toHex(new Uint8Array(digest));
}

function getFetchFn(input) {
  if (input && typeof input.fetch === 'function') return input.fetch;
  if (typeof fetch === 'function') return fetch;
  throw new SyncError('fetch недоступен', 'NO_FETCH');
}

async function waitForRemoteMeta(token, fetchFn, previousMd5) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const meta = await getResourceMeta(token, SYNC_VAULT_PATH, fetchFn);
      if (meta && (!previousMd5 || meta.md5 !== previousMd5)) return meta;
      if (meta && attempt >= 2) return meta;
    } catch (err) {
      if (attempt >= 4) throw err;
    }
    if (typeof setTimeout === 'function' && attempt < 4) {
      await new Promise(function (resolve) {
        setTimeout(resolve, 200);
      });
    }
  }
  return getResourceMeta(token, SYNC_VAULT_PATH, fetchFn);
}

async function applyRemoteVaultText(remoteText, remoteMeta, passphrase, fetchFn) {
  const trimmed = String(remoteText || '').trim();
  if (!trimmed) throw new VaultError('Облачный сейф пуст или повреждён', 'VAULT_CORRUPT');
  const parsed = parseJsonObject(trimmed);
  if (!parsed || parsed.format !== VAULT_FORMAT) {
    throw new VaultError('Облачный файл не похож на cardminder-vault-v1', 'VAULT_FORMAT');
  }
  const env = parseVault(trimmed);
  const oldKey = vaultKey;
  const oldSalt = vaultSalt;
  const oldIterations = vaultIterations;
  let newKey = oldKey;
  let newRawKey = vaultRawKey;
  let keyChanged = false;
  let plaintext = null;
  try {
    plaintext = await decryptWithKey(env, oldKey);
  } catch (err) {
    if (!passphrase) {
      const need = new VaultError(
        'Облачный сейф зашифрован другой солью — введите парольную фразу для расшифровки',
        'PASSPHRASE_REQUIRED',
      );
      throw need;
    }
    newRawKey = await deriveVaultKeyRaw(passphrase, env.kdf.salt, env.kdf.iterations);
    newKey = await importVaultKey(newRawKey);
    plaintext = await decryptWithKey(env, newKey);
    keyChanged =
      env.kdf.salt !== oldSalt || Number(env.kdf.iterations) !== Number(oldIterations);
  }
  const oldTokenPlain = await decryptLocalTokenWithKey(oldKey);
  const oldGooglePlain = await decryptLocalSecretWithKey(GOOGLE_TOKEN_KEY, oldKey);
  const mode = await writeRawAsync(trimmed);
  cleanupPlaintextArtifacts(mode);
  if (keyChanged) {
    try {
      await disableDeviceKey();
    } catch (err) {
      /* noop */
    }
    await reencryptLocalToken(oldTokenPlain, newKey, env.kdf.salt, env.kdf.iterations);
    await reencryptLocalSecret(
      GOOGLE_TOKEN_KEY,
      oldGooglePlain,
      newKey,
      env.kdf.salt,
      env.kdf.iterations,
    );
  }
  unlocked = true;
  vaultKey = newKey;
  vaultRawKey = newRawKey;
  vaultSalt = env.kdf.salt;
  vaultIterations = env.kdf.iterations;
  vaultCreatedAt = env.meta && env.meta.created_at ? env.meta.created_at : vaultCreatedAt;
  mem = parseKv(plaintext);
  loadPromise = Promise.resolve(mem);
  writeChain = Promise.resolve();
  const localHash = await sha256Hex(trimmed);
  const now = new Date().toISOString();
  saveSyncMetaStore({
    path: SYNC_VAULT_PATH,
    last_remote_md5: remoteMeta && remoteMeta.md5 ? remoteMeta.md5 : null,
    last_revision: remoteMeta && remoteMeta.revision != null ? remoteMeta.revision : null,
    last_remote_modified: remoteMeta && remoteMeta.modified ? remoteMeta.modified : null,
    last_local_hash: localHash,
    last_synced_at: now,
  });
  return { keyChanged, localHash };
}

async function syncStatus() {
  let hasToken = false;
  try {
    hasToken = Boolean(await getYandexToken());
  } catch (err) {
    hasToken = false;
  }
  const meta = getSyncMetaStore();
  let localHash = null;
  let localChanged = false;
  if (unlocked) {
    try {
      const raw = String((await readRawAsync()) || '').trim();
      if (raw && raw !== '{}') {
        localHash = await sha256Hex(raw);
        localChanged = Boolean(meta.last_local_hash && meta.last_local_hash !== localHash);
      }
    } catch (err) {
      /* не мешаем статусу */
    }
  }
  const syncedOnce = Boolean(meta.last_synced_at);
  return {
    hasToken,
    path: SYNC_VAULT_PATH,
    backupsKeep: SYNC_BACKUP_KEEP,
    meta,
    local_changed: localChanged,
    local_hash: localHash,
    synced_once: syncedOnce,
  };
}

function cleanPendingNewDevice() {
  pendingNewDevice = null;
}

// Шаг 1 нового устройства: скачать облачный сейф до создания локального сейфа.
async function syncPrepareNewDevice(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const token = String(input.token || '').trim();
  if (!token) throw new SyncError('Введите OAuth-токен Яндекс Диска', 'NO_TOKEN');
  const fetchFn = getFetchFn(input);
  await checkYandexToken(token, fetchFn);
  const meta = await getResourceMeta(token, SYNC_VAULT_PATH, fetchFn);
  if (!meta) {
    throw new SyncError('В облаке нет сейфа app:/vault.enc', 'NOT_FOUND');
  }
  const content = await downloadResource(token, SYNC_VAULT_PATH, fetchFn);
  const trimmed = String(content || '').trim();
  const parsed = parseJsonObject(trimmed);
  if (!parsed || parsed.format !== VAULT_FORMAT) {
    throw new SyncError('Облачный файл не похож на cardminder-vault-v1', 'VAULT_FORMAT');
  }
  pendingNewDevice = { content: trimmed, token, meta };
  const size = meta.size != null ? meta.size : trimmed.length;
  return {
    ok: true,
    meta: {
      md5: meta.md5 || null,
      revision: meta.revision != null ? meta.revision : null,
      modified: meta.modified || null,
      size: size,
    },
  };
}

// Шаг 2 нового устройства: расшифровать скачанный сейф фразой и сделать его локальным.
async function restoreNewDevice(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  if (!pendingNewDevice) {
    throw new VaultError('Сначала скачайте сейф из Яндекс Диска', 'NEW_DEVICE_NO_DATA');
  }
  const failState = getVaultFailState();
  const cooldownMs = failState.until - Date.now();
  if (cooldownMs > 0) {
    throw new VaultError(
      'Слишком много неверных попыток. Повторите через ' + Math.ceil(cooldownMs / 1000) + ' с.',
      'VAULT_COOLDOWN',
    );
  }
  const raw = await readRawAsync();
  const current = String(raw == null ? '' : raw).trim();
  if (current && current !== '{}' && input.overwrite !== true) {
    throw new VaultError('На устройстве уже есть локальный сейф', 'VAULT_EXISTS');
  }
  const passphrase = String(input.passphrase || '');
  if (!passphrase) throw new VaultError('Введите парольную фразу', 'VAULT_PASS');
  const content = pendingNewDevice.content;
  const env = parseVault(content);
  let rawKey = null;
  let key = null;
  let plaintext = null;
  try {
    rawKey = await deriveVaultKeyRaw(passphrase, env.kdf.salt, env.kdf.iterations);
    key = await importVaultKey(rawKey);
    plaintext = await decryptWithKey(env, key);
  } catch (err) {
    const info = await registerVaultFail();
    const msg =
      info.delay > 0
        ? 'Неверная парольная фраза. Повторите через ' + Math.ceil(info.delay / 1000) + ' с.'
        : 'Неверная парольная фраза или повреждённый сейф';
    throw new VaultError(msg, 'VAULT_AUTH');
  }
  clearVaultFail();
  const mode = await writeRawAsync(content);
  cleanupPlaintextArtifacts(mode);
  const salt = env.kdf.salt;
  const iterations = env.kdf.iterations;
  const createdAt = env.meta && env.meta.created_at ? env.meta.created_at : null;
  unlocked = true;
  vaultKey = key;
  vaultRawKey = rawKey;
  vaultSalt = salt;
  vaultIterations = iterations;
  vaultCreatedAt = createdAt;
  mem = parseKv(plaintext);
  loadPromise = Promise.resolve(mem);
  writeChain = Promise.resolve();
  try {
    await disableDeviceKey();
  } catch (err) {
    /* noop */
  }
  const token = pendingNewDevice.token;
  const tokenEnv = await encryptWithKey(token, key, {
    salt,
    iterations,
    meta: { created_at: createdAt || undefined },
  });
  lsSet(YANDEX_TOKEN_KEY, JSON.stringify(tokenEnv));
  const localHash = await sha256Hex(content);
  const rmeta = pendingNewDevice.meta || {};
  saveSyncMetaStore({
    path: SYNC_VAULT_PATH,
    last_remote_md5: rmeta.md5 || null,
    last_revision: rmeta.revision != null ? rmeta.revision : null,
    last_remote_modified: rmeta.modified || null,
    last_local_hash: localHash,
    last_synced_at: new Date().toISOString(),
  });
  pendingNewDevice = null;
  return { ok: true };
}

async function syncSetToken(rawInput) {
  const input = typeof rawInput === 'string' ? { token: rawInput } : rawInput && typeof rawInput === 'object' ? rawInput : {};
  const token = String(input.token || '').trim();
  if (!token) throw new SyncError('Введите OAuth-токен Яндекс Диска', 'NO_TOKEN');
  if (token.length > 4096 || /[\r\n\0]/.test(token)) {
    throw new SyncError('Некорректный OAuth-токен Яндекс Диска', 'INVALID_TOKEN');
  }
  if (input.validate !== false) {
    await checkYandexToken(token, getFetchFn(input));
  }
  return setYandexTokenEncrypted(token);
}

async function syncClearToken() {
  const result = await setYandexTokenEncrypted('');
  return result;
}

async function syncNow(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  const token = await getYandexToken();
  if (!token) throw new SyncError('Подключите Яндекс Диск (введите токен)', 'NO_TOKEN');
  const fetchFn = getFetchFn(input);
  await writeChain;
  const localText = String((await readRawAsync()) || '').trim();
  if (!localText || localText === '{}') throw new VaultError('Локальный сейф не создан', 'VAULT_NOT_CREATED');
  const localHash = await sha256Hex(localText);
  const meta = getSyncMetaStore();
  const passphrase = input.passphrase ? String(input.passphrase) : '';
  let conflictChoice = input.conflictChoice ? String(input.conflictChoice) : '';
  if (conflictChoice === 'local') conflictChoice = 'upload';
  if (conflictChoice === 'remote') conflictChoice = 'download';
  const remoteMeta = await getResourceMeta(token, SYNC_VAULT_PATH, fetchFn);

  if (!remoteMeta) {
    await uploadResource(token, SYNC_VAULT_PATH, localText, fetchFn);
    const after = await waitForRemoteMeta(token, fetchFn, null).catch(() => null);
    const now = new Date().toISOString();
    saveSyncMetaStore({
      path: SYNC_VAULT_PATH,
      last_remote_md5: after && after.md5 ? after.md5 : null,
      last_revision: after && after.revision != null ? after.revision : null,
      last_remote_modified: after && after.modified ? after.modified : null,
      last_local_hash: localHash,
      last_synced_at: now,
    });
    return {
      ok: true,
      status: 'uploaded',
      created: true,
      backup: null,
      last_synced_at: now,
    };
  }

  const remoteChanged = !meta.last_remote_md5 || meta.last_remote_md5 !== remoteMeta.md5;
  const localChanged = !meta.last_local_hash || meta.last_local_hash !== localHash;
  const nowIso = new Date().toISOString();

  if (!remoteChanged && !localChanged) {
    return {
      ok: true,
      status: 'up_to_date',
      last_synced_at: meta.last_synced_at || nowIso,
      backup: null,
    };
  }

  if (remoteChanged && !localChanged) {
    const remoteText = await downloadResource(token, SYNC_VAULT_PATH, fetchFn);
    const applied = await applyRemoteVaultText(remoteText, remoteMeta, passphrase, fetchFn);
    return {
      ok: true,
      status: 'downloaded',
      key_changed: applied.keyChanged,
      last_synced_at: new Date().toISOString(),
    };
  }

  if (localChanged && !remoteChanged) {
    const backup = await backupRemoteVault(token, fetchFn, { keep: input.keepBackups });
    await uploadResource(token, SYNC_VAULT_PATH, localText, fetchFn);
    const after = await waitForRemoteMeta(token, fetchFn, remoteMeta.md5).catch(() => null);
    const syncedMeta = {
      path: SYNC_VAULT_PATH,
      last_remote_md5: after && after.md5 ? after.md5 : null,
      last_revision: after && after.revision != null ? after.revision : null,
      last_remote_modified: after && after.modified ? after.modified : null,
      last_local_hash: localHash,
      last_synced_at: nowIso,
    };
    if (after && after.md5 && after.md5 === remoteMeta.md5) {
      // Если облако ещё не успело обновить метаданные, не считаем его текущим.
      syncedMeta.last_remote_md5 = null;
    }
    saveSyncMetaStore(syncedMeta);
    return {
      ok: true,
      status: 'uploaded',
      created: false,
      backup,
      last_synced_at: nowIso,
    };
  }

  // Конфликт: изменились и локальные данные, и облако.
  if (conflictChoice === 'upload') {
    const backup = await backupRemoteVault(token, fetchFn, { keep: input.keepBackups });
    await uploadResource(token, SYNC_VAULT_PATH, localText, fetchFn);
    const after = await waitForRemoteMeta(token, fetchFn, remoteMeta.md5).catch(() => null);
    const syncedMeta = {
      path: SYNC_VAULT_PATH,
      last_remote_md5: after && after.md5 ? after.md5 : null,
      last_revision: after && after.revision != null ? after.revision : null,
      last_remote_modified: after && after.modified ? after.modified : null,
      last_local_hash: localHash,
      last_synced_at: nowIso,
    };
    if (after && after.md5 && after.md5 === remoteMeta.md5) syncedMeta.last_remote_md5 = null;
    saveSyncMetaStore(syncedMeta);
    return {
      ok: true,
      status: 'conflict_resolved_upload',
      backup,
      last_synced_at: nowIso,
    };
  }
  if (conflictChoice === 'download') {
    const remoteText = await downloadResource(token, SYNC_VAULT_PATH, fetchFn);
    const applied = await applyRemoteVaultText(remoteText, remoteMeta, passphrase, fetchFn);
    return {
      ok: true,
      status: 'conflict_resolved_download',
      key_changed: applied.keyChanged,
      last_synced_at: new Date().toISOString(),
    };
  }
  let localUpdated = null;
  try {
    const lenv = JSON.parse(localText);
    localUpdated = lenv && lenv.meta && lenv.meta.updated_at ? lenv.meta.updated_at : null;
  } catch (err) {
    /* noop */
  }
  const localMap = await ensureLoaded();
  const localCardsArr = localMap.get('cardminder:cards');
  let remoteCards = null;
  let remoteUpdated = null;
  try {
    const remoteText = await downloadResource(token, SYNC_VAULT_PATH, fetchFn);
    const renv = parseJsonObject(remoteText);
    remoteUpdated = renv && renv.meta && renv.meta.updated_at ? renv.meta.updated_at : null;
    if (renv) {
      try {
        const plain = await decryptWithKey(renv, vaultKey);
        const rmap = parseKv(plain);
        const rcards = rmap.get('cardminder:cards');
        if (Array.isArray(rcards)) remoteCards = rcards.length;
      } catch (err) {
        /* облачный сейф с другой солью — число карт не показываем */
      }
    }
  } catch (err) {
    /* не критично для диалога конфликта */
  }
  return {
    ok: true,
    status: 'conflict',
    local_changed: true,
    remote_changed: true,
    remote: {
      cards: remoteCards,
      updated_at: remoteUpdated,
      md5: remoteMeta.md5 || null,
      revision: remoteMeta.revision != null ? remoteMeta.revision : null,
      modified: remoteMeta.modified || null,
      size: remoteMeta.size != null ? remoteMeta.size : null,
    },
    local: {
      cards: Array.isArray(localCardsArr) ? localCardsArr.length : null,
      updated_at: localUpdated,
      last_synced_at: meta.last_synced_at || null,
    },
    local_hash: localHash,
    last_synced_at: meta.last_synced_at || null,
  };
}

async function syncListBackups(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const token = await getYandexToken();
  if (!token) throw new SyncError('Подключите Яндекс Диск', 'NO_TOKEN');
  return listRemoteBackups(token, getFetchFn(input));
}

async function syncRestoreBackup(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const path = String(input.path || '').trim();
  if (
    !path ||
    path.length > 512 ||
    path.includes('..') ||
    !path.startsWith(SYNC_BACKUPS_DIR + '/') ||
    !BACKUP_PATH_RE.test(path)
  ) {
    throw new SyncError('Некорректный путь резервной копии', 'BAD_PATH');
  }
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  const token = await getYandexToken();
  if (!token) throw new SyncError('Подключите Яндекс Диск', 'NO_TOKEN');
  const fetchFn = getFetchFn(input);
  await writeChain;
  const prevMeta = getSyncMetaStore();
  const backupText = await downloadResource(token, path, fetchFn);
  const applied = await applyRemoteVaultText(
    backupText,
    { modified: null, md5: null },
    input.passphrase ? String(input.passphrase) : '',
    fetchFn,
  );
  // Бэкап не меняет облачный app:/vault.enc — сохраняем прежние sync-метаданные,
  // чтобы следующая синхронизация увидела локальное изменение и предложила загрузку.
  if (Object.keys(prevMeta).length) saveSyncMetaStore(prevMeta);
  else lsRemove(YANDEX_META_KEY);
  return { ok: true, restored: true, path, key_changed: applied.keyChanged };
}

function getGoogleMetaStore() {
  const raw = lsGet(GOOGLE_META_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    return {};
  }
}

function saveGoogleMetaStore(meta) {
  lsSet(GOOGLE_META_KEY, JSON.stringify(meta || {}));
}

function googleTokenExpired(expiresAt, nowMs = Date.now(), skewMs = 60000) {
  const at = Number(expiresAt);
  if (!Number.isFinite(at) || at <= 0) return false;
  return Number(nowMs) + Math.max(0, Number(skewMs) || 0) >= at;
}

function inputNowMs(input) {
  const raw =
    input && typeof input === 'object'
      ? input.now_ms != null
        ? input.now_ms
        : input.nowMs
      : null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

async function decryptGoogleTokenDataWithKey(key) {
  const plain = await decryptLocalSecretWithKey(GOOGLE_TOKEN_KEY, key);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (err) {
    return null;
  }
}

async function saveGoogleTokenData(data) {
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  if (!data || !data.access_token) {
    lsRemove(GOOGLE_TOKEN_KEY);
    return;
  }
  const env = await encryptWithKey(JSON.stringify(data), vaultKey, {
    salt: vaultSalt,
    iterations: vaultIterations,
    meta: { created_at: vaultCreatedAt || undefined },
  });
  lsSet(GOOGLE_TOKEN_KEY, JSON.stringify(env));
}

function clearGoogleReauthMeta() {
  const meta = getGoogleMetaStore();
  if (meta.reauth_required) {
    delete meta.reauth_required;
    delete meta.last_error;
    saveGoogleMetaStore(meta);
  }
}

async function markGoogleReauth(message) {
  const meta = getGoogleMetaStore();
  meta.reauth_required = true;
  meta.reauth_at = new Date().toISOString();
  if (message) meta.last_error = String(message).slice(0, 240);
  saveGoogleMetaStore(meta);
}

async function refreshGoogleTokenData(input, tokenData) {
  if (!tokenData || !tokenData.refresh_token || typeof input.refreshTokens !== 'function') {
    throw new GoogleDriveError('Требуется повторная авторизация Google Диска', 'REAUTH');
  }
  let fresh = null;
  try {
    fresh = await input.refreshTokens({ refresh_token: tokenData.refresh_token });
  } catch (err) {
    const code = err && (err.code === 'NETWORK' || err.code === 'SERVER') ? err.code : 'REAUTH';
    throw new GoogleDriveError(
      code === 'REAUTH'
        ? 'Требуется повторная авторизация Google Диска'
        : err && err.message
          ? err.message
          : 'Не удалось обновить токен Google Диска',
      code,
      err && err.status ? err.status : 0,
    );
  }
  if (!fresh || !fresh.access_token) {
    throw new GoogleDriveError('Требуется повторная авторизация Google Диска', 'REAUTH');
  }
  const expiresIn = Number(fresh.expires_in) > 0 ? Number(fresh.expires_in) : 3600;
  const updated = {
    ...tokenData,
    access_token: String(fresh.access_token),
    token_type: String(fresh.token_type || tokenData.token_type || 'Bearer'),
    scope: String(fresh.scope || tokenData.scope || ''),
    expires_at: inputNowMs(input) + Math.round(expiresIn * 1000),
    mode: tokenData.mode || 'code',
  };
  if (fresh.refresh_token) updated.refresh_token = String(fresh.refresh_token);
  await saveGoogleTokenData(updated);
  return updated;
}

async function getGoogleAccessToken(input) {
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  let data = await decryptGoogleTokenDataWithKey(vaultKey);
  if (!data || !data.access_token) {
    throw new GoogleDriveError('Подключите Google Диск', 'NO_TOKEN');
  }
  if (googleTokenExpired(data.expires_at, inputNowMs(input), 60000)) {
    if (data.refresh_token && typeof input.refreshTokens === 'function') {
      data = await refreshGoogleTokenData(input, data);
    } else {
      await markGoogleReauth('Срок действия токена Google истёк');
      throw new GoogleDriveError('Требуется повторная авторизация Google Диска', 'REAUTH');
    }
  }
  return { token: String(data.access_token), data };
}

async function withGoogleAccessToken(input, fn) {
  let current = await getGoogleAccessToken(input);
  try {
    const result = await fn(current.token);
    clearGoogleReauthMeta();
    return result;
  } catch (err) {
    if (
      err &&
      err.code === 'REAUTH' &&
      current.data &&
      current.data.refresh_token &&
      typeof input.refreshTokens === 'function'
    ) {
      let updated;
      try {
        updated = await refreshGoogleTokenData(input, current.data);
      } catch (refreshErr) {
        if (refreshErr && refreshErr.code === 'NETWORK') throw refreshErr;
        await markGoogleReauth(refreshErr && refreshErr.message);
        throw new GoogleDriveError('Требуется повторная авторизация Google Диска', 'REAUTH');
      }
      try {
        const result = await fn(updated.access_token);
        clearGoogleReauthMeta();
        return result;
      } catch (retryErr) {
        if (retryErr && retryErr.code === 'REAUTH') {
          await markGoogleReauth(retryErr.message);
          throw new GoogleDriveError('Требуется повторная авторизация Google Диска', 'REAUTH');
        }
        throw retryErr;
      }
    }
    if (err && err.code === 'REAUTH') {
      await markGoogleReauth(err.message);
      throw new GoogleDriveError('Требуется повторная авторизация Google Диска', 'REAUTH');
    }
    throw err;
  }
}

async function googleDriveStatus(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  let data = null;
  try {
    data = unlocked ? await decryptGoogleTokenDataWithKey(vaultKey) : null;
  } catch (err) {
    data = null;
  }
  const meta = getGoogleMetaStore();
  const hasToken = Boolean(data && data.access_token);
  const expiresAt = data && data.expires_at ? Number(data.expires_at) : 0;
  const hasRefresh = Boolean(data && data.refresh_token);
  const expired = Boolean(
    hasToken && expiresAt > 0 && googleTokenExpired(expiresAt, inputNowMs(input), 0),
  );
  return {
    hasToken,
    connected: hasToken,
    mode: data && data.mode ? String(data.mode) : '',
    expires_at: expiresAt > 0 ? expiresAt : null,
    expired,
    hasRefresh,
    requires_reauth: Boolean(meta.reauth_required) || Boolean(expired && !hasRefresh),
    last_backup_at: meta.last_backup_at || null,
    last_backup_name: meta.last_backup_name || null,
    last_restore_at: meta.last_restore_at || null,
    last_error: meta.last_error || null,
    backupsKeep: GOOGLE_DRIVE_BACKUP_KEEP,
    meta,
  };
}

function readGoogleOAuthStoredState() {
  const raw = lsGet(GOOGLE_OAUTH_STATE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (err) {
    return null;
  }
}

function isValidGoogleOAuthState(value) {
  return GOOGLE_OAUTH_STATE_RE.test(String(value == null ? '' : value).trim());
}

/**
 * Проверка state при подключении Google Диска.
 * - savedState есть в localStorage этого окна -> строгое совпадение (CSRF).
 * - savedState отсутствует (iPhone PWA / Telegram Mini App открывают OAuth в
 *   изолированном SFSafariViewController/внешнем браузере со своим storage) ->
 *   принимаем валидный incomingState вместе с токеном.
 * - Ручной ввод кода/токена (manual) -> state не требуется.
 */
function validateGoogleOAuthStateForConnect(input) {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const manual =
    rec.manual === true || rec.manual === 'true' || rec.manual === 1 || rec.manual === '1';
  if (manual) {
    lsRemove(GOOGLE_OAUTH_STATE_KEY);
    return { ok: true, manual: true };
  }
  const incomingState = String(rec.state == null ? '' : rec.state).trim();
  const stored = readGoogleOAuthStoredState();
  const savedState = stored && stored.state ? String(stored.state).trim() : '';
  if (savedState) {
    if (!incomingState || incomingState !== savedState) {
      throw new GoogleDriveError(
        'Проверка state не пройдена — повторите вход через Google',
        'STATE_MISMATCH',
      );
    }
    if (rec.mode && stored.mode && String(stored.mode) !== String(rec.mode)) {
      throw new GoogleDriveError(
        'Проверка state не пройдена — повторите вход через Google',
        'STATE_MISMATCH',
      );
    }
    lsRemove(GOOGLE_OAUTH_STATE_KEY);
    return { ok: true, savedState: savedState };
  }
  if (!incomingState || !isValidGoogleOAuthState(incomingState)) {
    throw new GoogleDriveError(
      'Проверка state не пройдена — повторите вход через Google',
      'STATE_MISMATCH',
    );
  }
  return { ok: true, savedState: '' };
}

async function googleDriveConnect(rawInput) {
  const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput : {};
  validateGoogleOAuthStateForConnect(input);
  return googleDriveSetTokens(
    Object.assign({}, input, { state: undefined, manual: undefined }),
  );
}

async function googleDriveSetTokens(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  const access = String(input.access_token || '').trim();
  if (!access) throw new GoogleDriveError('Google не вернул access_token', 'NO_ACCESS_TOKEN');
  const fetchFn = getFetchFn(input);
  if (input.validate !== false) {
    await validateGoogleDriveToken(access, fetchFn);
  }
  const expiresIn = Number(input.expires_in) > 0 ? Number(input.expires_in) : 3600;
  const data = {
    access_token: access,
    token_type: String(input.token_type || 'Bearer'),
    scope: String(input.scope || ''),
    expires_at: inputNowMs(input) + Math.round(expiresIn * 1000),
    refresh_token: input.refresh_token ? String(input.refresh_token) : '',
    mode: input.mode === 'code' ? 'code' : 'implicit',
  };
  await saveGoogleTokenData(data);
  const meta = getGoogleMetaStore();
  delete meta.reauth_required;
  delete meta.last_error;
  saveGoogleMetaStore(meta);
  return {
    ok: true,
    hasToken: true,
    mode: data.mode,
    expires_at: data.expires_at,
    hasRefresh: Boolean(data.refresh_token),
  };
}

async function googleDriveClearToken() {
  lsRemove(GOOGLE_TOKEN_KEY);
  lsRemove(GOOGLE_META_KEY);
  return { ok: true, hasToken: false };
}

async function googleDriveBackup(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  await writeChain;
  const raw = String((await readRawAsync()) || '').trim();
  if (!raw || raw === '{}') throw new VaultError('Локальный сейф не создан', 'VAULT_NOT_CREATED');
  const fetchFn = getFetchFn(input);
  const nowMs = inputNowMs(input);
  const result = await withGoogleAccessToken(input, function (token) {
    return backupGoogleDriveVault(token, {
      content: raw,
      keep: input.keepBackups,
      nowMs,
      fetchFn,
    });
  });
  const nowIso = new Date(nowMs).toISOString();
  const meta = getGoogleMetaStore();
  meta.last_backup_at = nowIso;
  meta.last_backup_name = result.file && result.file.name ? result.file.name : GOOGLE_DRIVE_VAULT_NAME;
  meta.last_backup_id = result.file && result.file.id ? result.file.id : null;
  meta.last_backup_size = raw.length;
  delete meta.reauth_required;
  delete meta.last_error;
  saveGoogleMetaStore(meta);
  return {
    ok: true,
    status: 'uploaded',
    file: result.file,
    backup: result.backup,
    backups: result.backups,
    created: result.created,
    last_backup_at: nowIso,
  };
}

async function googleDriveRestore(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  await writeChain;
  const prevYandexMeta = getSyncMetaStore();
  const fetchFn = getFetchFn(input);
  const downloaded = await withGoogleAccessToken(input, function (token) {
    return restoreGoogleDriveVault(token, {
      fileId: input.fileId || input.path || '',
      fetchFn,
    });
  });
  const applied = await applyRemoteVaultText(
    downloaded.content,
    { modified: null, md5: null },
    input.passphrase ? String(input.passphrase) : '',
    fetchFn,
  );
  if (Object.keys(prevYandexMeta).length) saveSyncMetaStore(prevYandexMeta);
  else lsRemove(YANDEX_META_KEY);
  const nowIso = new Date(inputNowMs(input)).toISOString();
  const meta = getGoogleMetaStore();
  meta.last_restore_at = nowIso;
  meta.last_restore_name = downloaded.file && downloaded.file.name ? downloaded.file.name : '';
  delete meta.reauth_required;
  delete meta.last_error;
  saveGoogleMetaStore(meta);
  return {
    ok: true,
    restored: true,
    key_changed: applied.keyChanged,
    source: downloaded.file || null,
    last_restore_at: nowIso,
  };
}

async function googleDriveListBackups(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  const fetchFn = getFetchFn(input);
  return withGoogleAccessToken(input, function (token) {
    return listGoogleDriveBackups(token, fetchFn);
  });
}

export const googleDrive = {
  status: googleDriveStatus,
  connect: googleDriveConnect,
  setTokens: googleDriveSetTokens,
  clearToken: googleDriveClearToken,
  backup: googleDriveBackup,
  restore: googleDriveRestore,
  listBackups: googleDriveListBackups,
};

function receiptRemotePath(month, txId) {
  const m = String(month || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) {
    throw new SyncError('Некорректный месяц чека', 'INVALID_MONTH');
  }
  const id = String(txId || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  if (!id) throw new SyncError('Не указан id операции', 'INVALID_ID');
  return SYNC_RECEIPTS_DIR + '/' + m + '/' + id + '.jpg';
}

async function syncUploadReceiptPhoto(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  const token = await getYandexToken();
  if (!token) throw new SyncError('Подключите Яндекс Диск (введите токен)', 'NO_TOKEN');
  const mime = input.mime == null ? '' : String(input.mime).trim().toLowerCase();
  if (mime && mime !== 'image/jpeg') {
    throw new SyncError('Фото чека должно быть image/jpeg', 'INVALID_MIME');
  }
  const base64 = String(input.base64 || '').trim();
  if (!base64 || base64.length > MAX_RECEIPT_PHOTO_BASE64) {
    throw new SyncError('Некорректные данные фото чека', 'INVALID_PHOTO');
  }
  let bytes;
  try {
    bytes = base64ToBytes(base64);
  } catch (err) {
    throw new SyncError('Не удалось прочитать фото чека', 'INVALID_PHOTO');
  }
  if (!bytes.length) throw new SyncError('Пустое фото чека', 'INVALID_PHOTO');
  if (bytes.length > MAX_RECEIPT_PHOTO_BYTES) {
    throw new SyncError('Фото чека слишком большое', 'INVALID_PHOTO');
  }
  if (!(bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) {
    throw new SyncError('Файл не является JPEG-изображением', 'INVALID_PHOTO');
  }
  const path = receiptRemotePath(input.month, input.tx_id);
  const fetchFn = getFetchFn(input);
  const folder = path.slice(0, path.lastIndexOf('/'));
  await ensureFolderPath(token, folder, fetchFn);
  await uploadResource(token, path, bytes, fetchFn);
  return { ok: true, path: path, yadisk_path: path, size: bytes.length };
}

async function syncDownloadReceiptPhoto(rawInput) {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  if (!unlocked || !vaultKey) throw new VaultError('Сейф заблокирован', 'VAULT_LOCKED');
  const token = await getYandexToken();
  if (!token) throw new SyncError('Подключите Яндекс Диск (введите токен)', 'NO_TOKEN');
  const path = String(input.yadisk_path || input.path || '').trim();
  if (
    !path ||
    path.length > 512 ||
    path.includes('..') ||
    !RECEIPT_PHOTO_PATH_RE.test(path)
  ) {
    throw new SyncError('Некорректный путь фото чека', 'INVALID_PATH');
  }
  const bytes = await downloadResourceBytes(token, path, getFetchFn(input), {
    maxBytes: MAX_RECEIPT_PHOTO_BYTES,
  });
  if (!(bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) {
    throw new SyncError('Файл с Яндекс Диска не является JPEG-изображением', 'INVALID_PHOTO');
  }
  return { ok: true, path: path, base64: bytesToBase64(bytes), mime: 'image/jpeg' };
}

export const sync = {
  path: SYNC_VAULT_PATH,
  backupsKeep: SYNC_BACKUP_KEEP,
  status: syncStatus,
  setToken: syncSetToken,
  clearToken: syncClearToken,
  now: syncNow,
  listBackups: syncListBackups,
  restoreBackup: syncRestoreBackup,
  prepareNewDevice: syncPrepareNewDevice,
  cancelNewDevice: cleanPendingNewDevice,
  uploadReceiptPhoto: syncUploadReceiptPhoto,
  downloadReceiptPhoto: syncDownloadReceiptPhoto,
};

export const vault = {
  format: VAULT_FORMAT,
  iterations: DEFAULT_PBKDF2_ITERATIONS,
  status: vaultStatus,
  create: createVault,
  unlock: unlockVault,
  lock: lockVault,
  changePassphrase: changePassphrase,
  changePassphraseWithCurrentKey: changePassphraseWithCurrentKey,
  exportEncrypted: exportVaultEncrypted,
  importEncrypted: importEncryptedVault,
  restoreNewDevice: restoreNewDevice,
  reset: resetVault,
  enableDeviceUnlock: enableDeviceUnlock,
  unlockWithDevice: unlockWithDevice,
  disableDeviceUnlock: disableDeviceUnlock,
  deviceUnlockStatus: deviceUnlockStatus,
  isUnlocked: function () {
    return unlocked;
  },
};

export const kv = {
  async get(key, _opts) {
    const map = await ensureLoaded();
    return map.has(key) ? clone(map.get(key)) : null;
  },
  async getMany(keys, _opts) {
    const map = await ensureLoaded();
    return (Array.isArray(keys) ? keys : []).map(function (key) {
      return map.has(key) ? clone(map.get(key)) : null;
    });
  },
  async set(key, value, _opts) {
    const map = await ensureLoaded();
    map.set(key, clone(value));
    await persist();
    return true;
  },
  async add(key, value, _opts) {
    const map = await ensureLoaded();
    if (map.has(key)) return false;
    map.set(key, clone(value));
    await persist();
    return true;
  },
  async delete(key) {
    const map = await ensureLoaded();
    const existed = map.delete(key);
    if (existed) await persist();
    return existed;
  },
  async compareAndSwap(key, expected, value, _opts) {
    const map = await ensureLoaded();
    const current = map.has(key) ? clone(map.get(key)) : null;
    if (JSON.stringify(current) === JSON.stringify(expected)) {
      map.set(key, clone(value));
      await persist();
      return { ok: true, value: clone(value) };
    }
    return { ok: false, value: current };
  },
};

export class InputFile {
  constructor(bytes, filename, opts = {}) {
    this.bytes = bytes;
    this.filename = filename;
    this.type = opts.type;
  }
}

export class EndpointError extends Error {
  constructor(description, parameters = {}) {
    super(description);
    this.description = description;
    this.parameters = parameters;
    this.type = 'ENDPOINT_ERROR';
  }
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function htmlToPlain(text) {
  return decodeEntities(
    String(text || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

let messageSeq = 0;

export const api = {
  async sendMessage(params = {}) {
    messageSeq += 1;
    const text = String(params.text || '');
    const plain = htmlToPlain(text);
    const b = bridge();
    if (b && typeof b.notifyNow === 'function') {
      try {
        b.notifyNow(plain || 'CardMinder');
      } catch (err) {
        /* noop */
      }
    }
    return { message_id: messageSeq, chat: { id: params.chat_id ?? null } };
  },
  async sendDocument(params = {}) {
    messageSeq += 1;
    return { message_id: messageSeq, chat: { id: params.chat_id ?? null } };
  },
  async answerCallbackQuery() {
    return true;
  },
  async editMessageReplyMarkup() {
    return true;
  },
  async editMessageText() {
    return true;
  },
  async setChatMenuButton() {
    return true;
  },
  async setMyCommands() {
    return true;
  },
};


// sdk/fetch для локального вызова облачных эндпоинтов (например, проверки чеков).
export function fetch(input, init) {
  const nativeFetch =
    typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
      ? globalThis.fetch
      : null;
  if (!nativeFetch) {
    return Promise.reject(new Error('fetch недоступен'));
  }
  return nativeFetch.call(globalThis, input, init);
}

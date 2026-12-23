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
  VaultError,
} from './vault-crypto.js';
import {
  getDeviceUnlockStatus,
  enableDeviceUnlock as enableDeviceKey,
  unlockWithDeviceKey,
  disableDeviceUnlock as disableDeviceKey,
} from './device-unlock.js';

const LOCAL_STORAGE_KEY = 'cardminder_local_kv_v1';
const IDB_NAME = 'cardminder-pwa';
const IDB_STORE = 'kv';
const IDB_RECORD_KEY = 'local_kv_v1';
const LEGACY_STATE_CACHE_KEY = 'cardminder_state_cache_local_v2';

let mem = null;
let loadPromise = null;
let writeChain = Promise.resolve();
let vaultKey = null;
let vaultRawKey = null;
let vaultSalt = null;
let vaultIterations = DEFAULT_PBKDF2_ITERATIONS;
let vaultCreatedAt = null;
let unlocked = false;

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
  return { ok: true, migrated };
}

async function unlockVault(passphrase) {
  if (typeof passphrase !== 'string' || !passphrase) {
    throw new VaultError('Введите парольную фразу', 'VAULT_PASS');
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
  const rawKey = await deriveVaultKeyRaw(passphrase, env.kdf.salt, env.kdf.iterations);
  const key = await importVaultKey(rawKey);
  const plaintext = await decryptWithKey(env, key);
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
  const mode = await writeRawAsync(JSON.stringify(newEnv));
  cleanupPlaintextArtifacts(mode);
  try {
    await disableDeviceKey();
  } catch (err) {
    /* noop */
  }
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

export const vault = {
  format: VAULT_FORMAT,
  iterations: DEFAULT_PBKDF2_ITERATIONS,
  status: vaultStatus,
  create: createVault,
  unlock: unlockVault,
  lock: lockVault,
  changePassphrase: changePassphrase,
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

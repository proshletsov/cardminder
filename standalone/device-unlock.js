// Быстрая разблокировка сейфа CardMinder на устройстве.
// Android: обёртка мастер-ключа в Android Keystore (через нативный мост).
// iPhone PWA: WebAuthn PRF (Face ID / Touch ID) с fallback на неизвлекаемый
// CryptoKey в IndexedDB. Если ничего не доступно — работает ввод парольной фразы.

import {
  VaultError,
  getSubtle,
  randomBytes,
  bytesToBase64,
  base64ToBytes,
  utf8Encode,
} from './vault-crypto.js';

const DEVICE_DB = 'cardminder-device';
const DEVICE_STORE = 'keys';
const DEVICE_AAD = utf8Encode('cardminder-device-key-v1');
const HKDF_INFO = utf8Encode('cardminder-device-key-v1');

function androidBridge() {
  try {
    if (typeof window !== 'undefined' && window && window.CardMinderAndroid) {
      return window.CardMinderAndroid;
    }
  } catch (err) {
    /* noop */
  }
  return null;
}

const androidAuthPending = new Map();
let androidAuthSeq = 0;

function androidAuthRequired(bridge) {
  try {
    return Boolean(
      bridge &&
        typeof bridge.vaultKeyAuthRequired === 'function' &&
        bridge.vaultKeyAuthRequired(),
    );
  } catch (err) {
    return false;
  }
}

function ensureAndroidCallback() {
  try {
    if (typeof window === 'undefined' || !window) return;
    if (!window.CardMinderDeviceUnlockCallback) {
      window.CardMinderDeviceUnlockCallback = function (id, keyBase64) {
        const item = androidAuthPending.get(id);
        if (!item) return;
        androidAuthPending.delete(id);
        try {
          clearTimeout(item.timer);
        } catch (err) {
          /* noop */
        }
        item.resolve(String(keyBase64 || ''));
      };
    }
  } catch (err) {
    /* noop */
  }
}

function requestAndroidKeyAuth(bridge) {
  return new Promise(function (resolve) {
    try {
      ensureAndroidCallback();
      androidAuthSeq += 1;
      const id = 'cm' + Date.now().toString(36) + androidAuthSeq;
      const timer = setTimeout(function () {
        if (androidAuthPending.has(id)) {
          androidAuthPending.delete(id);
          resolve('');
        }
      }, 120000);
      androidAuthPending.set(id, { resolve: resolve, timer: timer });
      bridge.vaultKeyRequestAuth(id);
    } catch (err) {
      resolve('');
    }
  });
}

function hasIndexedDB() {
  try {
    return typeof indexedDB !== 'undefined' && Boolean(indexedDB);
  } catch (err) {
    return false;
  }
}

function openDeviceDB() {
  return new Promise(function (resolve, reject) {
    let req;
    try {
      req = indexedDB.open(DEVICE_DB, 1);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = function () {
      try {
        const db = req.result;
        if (!db.objectStoreNames.contains(DEVICE_STORE)) db.createObjectStore(DEVICE_STORE);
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

function dbGet(key) {
  return openDeviceDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(DEVICE_STORE, 'readonly');
        const req = tx.objectStore(DEVICE_STORE).get(key);
        req.onsuccess = function () {
          resolve(req.result == null ? null : req.result);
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

function dbPut(key, value) {
  return openDeviceDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(DEVICE_STORE, 'readwrite');
        const req = tx.objectStore(DEVICE_STORE).put(value, key);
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

function dbDelete(key) {
  return openDeviceDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(DEVICE_STORE, 'readwrite');
        const req = tx.objectStore(DEVICE_STORE).delete(key);
        req.onsuccess = function () {
          resolve(true);
        };
        req.onerror = function () {
          reject(req.error || new Error('IndexedDB delete failed'));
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

async function resetBrowserStore() {
  if (!hasIndexedDB()) return;
  try {
    await dbDelete('meta');
    await dbDelete('wrapperKey');
  } catch (err) {
    /* noop */
  }
}

function coerceRawKey(rawKey) {
  const bytes = rawKey instanceof Uint8Array ? rawKey : new Uint8Array(rawKey || []);
  if (bytes.length !== 32) throw new VaultError('Некорректный ключ сейфа', 'VAULT_KEY');
  return bytes;
}

async function wrapRawWithKey(key, rawKey) {
  const subtle = getSubtle();
  const iv = randomBytes(12);
  const ciphertext = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: DEVICE_AAD, tagLength: 128 },
      key,
      rawKey,
    ),
  );
  return { iv: bytesToBase64(iv), wrapped: bytesToBase64(ciphertext) };
}

async function unwrapRawWithKey(key, ivB64, wrappedB64) {
  try {
    const subtle = getSubtle();
    const iv = base64ToBytes(ivB64);
    const wrapped = base64ToBytes(wrappedB64);
    if (iv.length !== 12 || wrapped.length < 16) return null;
    const plain = await subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: DEVICE_AAD, tagLength: 128 },
      key,
      wrapped,
    );
    const bytes = new Uint8Array(plain);
    return bytes.length === 32 ? bytes : null;
  } catch (err) {
    return null;
  }
}

/* ---------------- WebAuthn PRF (iPhone PWA) ---------------- */

function webAuthnAvailable() {
  try {
    return Boolean(
      typeof navigator !== 'undefined' &&
        navigator &&
        navigator.credentials &&
        typeof navigator.credentials.create === 'function' &&
        typeof navigator.credentials.get === 'function' &&
        typeof window !== 'undefined' &&
        window &&
        window.PublicKeyCredential &&
        window.isSecureContext === true &&
        typeof location !== 'undefined' &&
        location &&
        location.hostname,
    );
  } catch (err) {
    return false;
  }
}

async function prfAssertion(credentialIdBytes, prfSaltBytes) {
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      rpId: String(location.hostname),
      allowCredentials: [{ type: 'public-key', id: credentialIdBytes }],
      userVerification: 'required',
      timeout: 60000,
      extensions: { prf: { eval: { first: prfSaltBytes } } },
    },
  });
  if (!assertion) return null;
  const ext = assertion.getClientExtensionResults ? assertion.getClientExtensionResults() : null;
  const first = ext && ext.prf && ext.prf.results && ext.prf.results.first;
  if (!first) return null;
  return new Uint8Array(first);
}

async function derivePrfWrapperKey(prfBytes, prfSaltBytes) {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey('raw', prfBytes, { name: 'HKDF' }, false, ['deriveKey']);
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: prfSaltBytes,
      info: HKDF_INFO,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function enableWebAuthn(rawKey) {
  if (!webAuthnAvailable()) return null;
  try {
    const prfSalt = randomBytes(32);
    const userId = randomBytes(16);
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: randomBytes(32),
        rp: { name: 'CardMinder', id: String(location.hostname) },
        user: {
          id: userId,
          name: 'cardminder-' + bytesToBase64(userId).slice(0, 8),
          displayName: 'CardMinder',
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          residentKey: 'preferred',
          userVerification: 'required',
        },
        timeout: 60000,
        attestation: 'none',
        extensions: { prf: { eval: { first: prfSalt } } },
      },
    });
    if (!cred || !cred.rawId) return null;
    const ext = cred.getClientExtensionResults ? cred.getClientExtensionResults() : null;
    if (!ext || !ext.prf || ext.prf.enabled !== true) return null;
    const credId = new Uint8Array(cred.rawId);
    const prfBytes = await prfAssertion(credId, prfSalt);
    if (!prfBytes) return null;
    const wrapperKey = await derivePrfWrapperKey(prfBytes, prfSalt);
    const wrapped = await wrapRawWithKey(wrapperKey, rawKey);
    const meta = {
      method: 'webauthn-prf',
      credentialId: bytesToBase64(credId),
      prfSalt: bytesToBase64(prfSalt),
      iv: wrapped.iv,
      wrapped: wrapped.wrapped,
      created_at: new Date().toISOString(),
    };
    await dbPut('meta', meta);
    return meta;
  } catch (err) {
    return null;
  }
}

async function unlockWebAuthn(meta) {
  try {
    const credentialId = base64ToBytes(meta.credentialId);
    const prfSalt = base64ToBytes(meta.prfSalt);
    const prfBytes = await prfAssertion(credentialId, prfSalt);
    if (!prfBytes) return null;
    const wrapperKey = await derivePrfWrapperKey(prfBytes, prfSalt);
    return await unwrapRawWithKey(wrapperKey, meta.iv, meta.wrapped);
  } catch (err) {
    return null;
  }
}

/* ---------------- Неизвлекаемый ключ в IndexedDB (fallback) ---------------- */

async function enableIndexedDbKey(rawKey) {
  const subtle = getSubtle();
  const wrapperKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const wrapped = await wrapRawWithKey(wrapperKey, rawKey);
  await dbPut('wrapperKey', wrapperKey);
  await dbPut('meta', {
    method: 'indexeddb-key',
    iv: wrapped.iv,
    wrapped: wrapped.wrapped,
    created_at: new Date().toISOString(),
  });
  return { method: 'indexeddb-key' };
}

async function unlockIndexedDbKey(meta) {
  try {
    const wrapperKey = await dbGet('wrapperKey');
    if (!wrapperKey) return null;
    return await unwrapRawWithKey(wrapperKey, meta.iv, meta.wrapped);
  } catch (err) {
    return null;
  }
}

/* ---------------- Публичный интерфейс ---------------- */

export async function getDeviceUnlockStatus() {
  const bridge = androidBridge();
  if (bridge && typeof bridge.vaultKeyAvailable === 'function') {
    try {
      const authRequired = androidAuthRequired(bridge);
      return {
        supported: true,
        enabled: Boolean(bridge.vaultKeyAvailable()),
        method: authRequired ? 'android-biometric' : 'android-keystore',
      };
    } catch (err) {
      /* continue */
    }
  }
  if (!hasIndexedDB()) {
    return { supported: false, enabled: false, method: null };
  }
  try {
    const meta = await dbGet('meta');
    if (meta && meta.method) {
      return { supported: true, enabled: true, method: meta.method };
    }
  } catch (err) {
    /* noop */
  }
  return { supported: true, enabled: false, method: null };
}

export async function enableDeviceUnlock(rawKeyInput) {
  const rawKey = coerceRawKey(rawKeyInput);
  const bridge = androidBridge();
  if (bridge && typeof bridge.vaultKeySave === 'function') {
    let ok = false;
    try {
      ok = Boolean(bridge.vaultKeySave(bytesToBase64(rawKey)));
    } catch (err) {
      ok = false;
    }
    if (!ok) throw new VaultError('Не удалось сохранить ключ в Android Keystore', 'DEVICE_KEY');
    await resetBrowserStore();
    return {
      ok: true,
      method: androidAuthRequired(bridge) ? 'android-biometric' : 'android-keystore',
    };
  }
  if (!hasIndexedDB()) {
    throw new VaultError('Защищённое хранилище устройства недоступно', 'DEVICE_KEY');
  }
  await resetBrowserStore();
  if (webAuthnAvailable()) {
    const meta = await enableWebAuthn(rawKey);
    if (meta) return { ok: true, method: 'webauthn-prf' };
    await resetBrowserStore();
  }
  try {
    const res = await enableIndexedDbKey(rawKey);
    return { ok: true, method: res.method };
  } catch (err) {
    throw new VaultError('Защищённое хранилище устройства недоступно', 'DEVICE_KEY');
  }
}

export async function unlockWithDeviceKey() {
  const bridge = androidBridge();
  if (bridge && typeof bridge.vaultKeyLoad === 'function') {
    try {
      const authRequired = androidAuthRequired(bridge);
      let encoded = '';
      if (authRequired && typeof bridge.vaultKeyRequestAuth === 'function') {
        encoded = await requestAndroidKeyAuth(bridge);
      } else {
        encoded = String(bridge.vaultKeyLoad() || '');
      }
      if (encoded) {
        const rawKey = base64ToBytes(encoded);
        if (rawKey.length === 32) {
          return {
            ok: true,
            method: authRequired ? 'android-biometric' : 'android-keystore',
            rawKey: rawKey,
          };
        }
      }
    } catch (err) {
      /* continue */
    }
  }
  if (!hasIndexedDB()) return { ok: false, method: null };
  let meta = null;
  try {
    meta = await dbGet('meta');
  } catch (err) {
    return { ok: false, method: null };
  }
  if (!meta || !meta.method) return { ok: false, method: null };
  if (meta.method === 'webauthn-prf') {
    const rawKey = await unlockWebAuthn(meta);
    if (rawKey) return { ok: true, method: 'webauthn-prf', rawKey };
    return { ok: false, method: 'webauthn-prf' };
  }
  if (meta.method === 'indexeddb-key') {
    const rawKey = await unlockIndexedDbKey(meta);
    if (rawKey) return { ok: true, method: 'indexeddb-key', rawKey };
    return { ok: false, method: 'indexeddb-key' };
  }
  return { ok: false, method: meta.method };
}

export async function disableDeviceUnlock() {
  const bridge = androidBridge();
  if (bridge && typeof bridge.vaultKeyClear === 'function') {
    try {
      bridge.vaultKeyClear();
    } catch (err) {
      /* noop */
    }
  }
  await resetBrowserStore();
  return { ok: true };
}

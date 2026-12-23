// Криптографический формат сейфа CardMinder: cardminder-vault-v1.
// PBKDF2-SHA256 (310 000 итераций, своя соль) + AES-256-GCM.
// Чистый WebCrypto, без внешних зависимостей; работает в браузере/PWA и Node-тестах.

export const VAULT_FORMAT = 'cardminder-vault-v1';
export const VAULT_VERSION = 1;
export const DEFAULT_PBKDF2_ITERATIONS = 310000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
export const TAG_BITS = 128;

export class VaultError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'VaultError';
    this.code = code || 'VAULT_ERROR';
  }
}

export function getCrypto() {
  const c =
    (typeof globalThis !== 'undefined' && globalThis.crypto) ||
    (typeof self !== 'undefined' && self.crypto) ||
    (typeof window !== 'undefined' && window.crypto) ||
    null;
  if (!c) throw new VaultError('WebCrypto недоступен на устройстве', 'NO_WEBCRYPTO');
  return c;
}

export function getSubtle() {
  const c = getCrypto();
  if (!c.subtle) throw new VaultError('WebCrypto недоступен (нужен HTTPS-контекст)', 'NO_WEBCRYPTO');
  return c.subtle;
}

export function utf8Encode(text) {
  return new TextEncoder().encode(String(text == null ? '' : text));
}

export function utf8Decode(bytes) {
  return new TextDecoder().decode(bytes);
}

export function randomBytes(length) {
  const c = getCrypto();
  const out = new Uint8Array(length);
  c.getRandomValues(out);
  return out;
}

export function bytesToBase64(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < data.length; i += 3) {
    const b0 = data[i];
    const has1 = i + 1 < data.length;
    const has2 = i + 2 < data.length;
    const b1 = has1 ? data[i + 1] : 0;
    const b2 = has2 ? data[i + 2] : 0;
    out += chars[b0 >> 2];
    out += chars[((b0 & 3) << 4) | (b1 >> 4)];
    out += has1 ? chars[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += has2 ? chars[b2 & 63] : '=';
  }
  return out;
}

export function base64ToBytes(text) {
  const str = String(text == null ? '' : text);
  if (str.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(str)) {
    throw new VaultError('Повреждённый сейф: некорректный base64', 'VAULT_CORRUPT');
  }
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = {};
  for (let i = 0; i < chars.length; i++) lookup[chars[i]] = i;
  const clean = str.replace(/=+$/, '');
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = lookup[clean[i]];
    const c1 = lookup[clean[i + 1]];
    const c2 = clean[i + 2] != null ? lookup[clean[i + 2]] : null;
    const c3 = clean[i + 3] != null ? lookup[clean[i + 3]] : null;
    if (c0 == null || c1 == null) throw new VaultError('Повреждённый сейф: некорректный base64', 'VAULT_CORRUPT');
    out.push((c0 << 2) | (c1 >> 4));
    if (c2 != null && c2 != null && !Number.isNaN(c2)) {
      out.push(((c1 & 15) << 4) | (c2 >> 2));
      if (c3 != null && !Number.isNaN(c3)) out.push(((c2 & 3) << 6) | c3);
    }
  }
  return new Uint8Array(out);
}

function validateKdf(kdf) {
  if (!kdf || typeof kdf !== 'object') throw new VaultError('Повреждённый сейф: нет kdf', 'VAULT_CORRUPT');
  if (kdf.name !== 'PBKDF2-SHA256') throw new VaultError('Неподдерживаемый KDF', 'VAULT_UNSUPPORTED');
  const iterations = Number(kdf.iterations);
  if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 10000000) {
    throw new VaultError('Повреждённый сейф: некорректные итерации PBKDF2', 'VAULT_CORRUPT');
  }
  const salt = base64ToBytes(kdf.salt);
  if (salt.length !== SALT_BYTES) throw new VaultError('Повреждённый сейф: неверная длина соли', 'VAULT_CORRUPT');
  return { iterations, saltText: kdf.salt };
}

function validateCipher(cipher) {
  if (!cipher || typeof cipher !== 'object') throw new VaultError('Повреждённый сейф: нет cipher', 'VAULT_CORRUPT');
  if (cipher.name !== 'AES-256-GCM') throw new VaultError('Неподдерживаемый шифр', 'VAULT_UNSUPPORTED');
  if (Number(cipher.tagLength || TAG_BITS) !== TAG_BITS) {
    throw new VaultError('Повреждённый сейф: неверная длина тега', 'VAULT_CORRUPT');
  }
  const iv = base64ToBytes(cipher.iv);
  const tag = base64ToBytes(cipher.tag);
  if (iv.length !== IV_BYTES) throw new VaultError('Повреждённый сейф: неверная длина IV', 'VAULT_CORRUPT');
  if (tag.length !== TAG_BYTES) throw new VaultError('Повреждённый сейф: неверная длина тега', 'VAULT_CORRUPT');
  return { iv, tag };
}

function buildAad(version, iterations, saltB64) {
  return utf8Encode(`${VAULT_FORMAT}|v${version}|PBKDF2-SHA256|${iterations}|${saltB64}`);
}

export function isVaultEnvelope(value) {
  let obj = value;
  if (typeof value === 'string') {
    try {
      obj = JSON.parse(value);
    } catch (err) {
      return false;
    }
  }
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      obj.format === VAULT_FORMAT &&
      obj.version === VAULT_VERSION,
  );
}

export function parseVault(value) {
  let env = value;
  if (typeof value === 'string') {
    try {
      env = JSON.parse(value);
    } catch (err) {
      throw new VaultError('Повреждённый сейф: некорректный JSON', 'VAULT_CORRUPT');
    }
  }
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    throw new VaultError('Повреждённый сейф', 'VAULT_CORRUPT');
  }
  if (env.format !== VAULT_FORMAT) {
    throw new VaultError('Неизвестный формат сейфа', 'VAULT_FORMAT');
  }
  if (env.version !== VAULT_VERSION) {
    throw new VaultError('Неподдерживаемая версия сейфа', 'VAULT_UNSUPPORTED');
  }
  validateKdf(env.kdf);
  validateCipher(env.cipher);
  if (typeof env.ciphertext !== 'string') {
    throw new VaultError('Повреждённый сейф: нет ciphertext', 'VAULT_CORRUPT');
  }
  base64ToBytes(env.ciphertext);
  return env;
}

export async function deriveVaultKeyRaw(passphrase, saltB64, iterations = DEFAULT_PBKDF2_ITERATIONS) {
  const salt = base64ToBytes(saltB64);
  if (salt.length !== SALT_BYTES) throw new VaultError('Неверная длина соли', 'VAULT_CORRUPT');
  const iter = Number(iterations);
  if (!Number.isInteger(iter) || iter < 10000 || iter > 10000000) {
    throw new VaultError('Неверное число итераций PBKDF2', 'VAULT_CORRUPT');
  }
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    utf8Encode(String(passphrase == null ? '' : passphrase)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: iter,
      hash: 'SHA-256',
    },
    baseKey,
    256,
  );
  return new Uint8Array(bits);
}

export async function importVaultKey(rawKey) {
  const bytes = rawKey instanceof Uint8Array ? rawKey : new Uint8Array(rawKey);
  if (bytes.length !== 32) throw new VaultError('Неверная длина ключа сейфа', 'VAULT_KEY');
  const subtle = getSubtle();
  return subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function deriveVaultKey(passphrase, saltB64, iterations = DEFAULT_PBKDF2_ITERATIONS) {
  const raw = await deriveVaultKeyRaw(passphrase, saltB64, iterations);
  return importVaultKey(raw);
}

export async function encryptWithKey(plaintext, key, options = {}) {
  if (!key) throw new VaultError('Нет ключа шифрования', 'NO_KEY');
  const iterations = Number(options.iterations || DEFAULT_PBKDF2_ITERATIONS);
  const saltB64 =
    typeof options.salt === 'string'
      ? options.salt
      : bytesToBase64(options.salt || randomBytes(SALT_BYTES));
  const saltBytes = base64ToBytes(saltB64);
  if (saltBytes.length !== SALT_BYTES) throw new VaultError('Неверная длина соли', 'VAULT_CORRUPT');
  const iv = randomBytes(IV_BYTES);
  const subtle = getSubtle();
  const full = new Uint8Array(
    await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: buildAad(VAULT_VERSION, iterations, saltB64),
        tagLength: TAG_BITS,
      },
      key,
      utf8Encode(plaintext),
    ),
  );
  if (full.length < TAG_BYTES) throw new VaultError('Ошибка шифрования', 'VAULT_ENCRYPT');
  const ciphertext = full.slice(0, full.length - TAG_BYTES);
  const tag = full.slice(full.length - TAG_BYTES);
  const now = new Date().toISOString();
  const meta = options.meta && typeof options.meta === 'object' ? options.meta : {};
  return {
    format: VAULT_FORMAT,
    version: VAULT_VERSION,
    kdf: {
      name: 'PBKDF2-SHA256',
      iterations,
      salt: saltB64,
    },
    cipher: {
      name: 'AES-256-GCM',
      iv: bytesToBase64(iv),
      tag: bytesToBase64(tag),
      tagLength: TAG_BITS,
    },
    ciphertext: bytesToBase64(ciphertext),
    meta: {
      app: 'cardminder',
      created_at: meta.created_at || now,
      updated_at: now,
      ...(meta.device_id ? { device_id: meta.device_id } : {}),
    },
  };
}

export async function decryptWithKey(envelope, key) {
  if (!key) throw new VaultError('Нет ключа шифрования', 'NO_KEY');
  const env = parseVault(envelope);
  const kdf = validateKdf(env.kdf);
  const cipher = validateCipher(env.cipher);
  const ciphertext = base64ToBytes(env.ciphertext);
  const full = new Uint8Array(ciphertext.length + cipher.tag.length);
  full.set(ciphertext, 0);
  full.set(cipher.tag, ciphertext.length);
  const subtle = getSubtle();
  try {
    const plain = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: cipher.iv,
        additionalData: buildAad(env.version, kdf.iterations, kdf.saltText),
        tagLength: TAG_BITS,
      },
      key,
      full,
    );
    return utf8Decode(new Uint8Array(plain));
  } catch (err) {
    throw new VaultError('Неверная парольная фраза или повреждённый сейф', 'VAULT_AUTH');
  }
}

export async function encryptVault(plaintext, passphrase, options = {}) {
  const iterations = Number(options.iterations || DEFAULT_PBKDF2_ITERATIONS);
  const saltB64 = bytesToBase64(randomBytes(SALT_BYTES));
  const key = await deriveVaultKey(passphrase, saltB64, iterations);
  return encryptWithKey(plaintext, key, {
    salt: saltB64,
    iterations,
    meta: options.meta,
  });
}

export async function decryptVault(envelope, passphrase) {
  const env = parseVault(envelope);
  const key = await deriveVaultKey(passphrase, env.kdf.salt, env.kdf.iterations);
  return decryptWithKey(env, key);
}

export async function reencryptVault(envelope, oldPassphrase, newPassphrase, options = {}) {
  const env = parseVault(envelope);
  const plaintext = await decryptVault(env, oldPassphrase);
  return encryptVault(plaintext, newPassphrase, {
    iterations: options.iterations || DEFAULT_PBKDF2_ITERATIONS,
    meta: { created_at: env.meta && env.meta.created_at },
  });
}

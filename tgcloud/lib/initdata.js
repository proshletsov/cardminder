// Проверка подписи Telegram.WebApp.initData (Web Apps спецификация).
// Чистая реализация SHA-256/HMAC-SHA256 без зависимости от crypto.subtle,
// чтобы одинаково работать в V8-изоляте tgcloud и в Node-тестах.
// Секрет (bot token) никогда не хардкодится и передаётся аргументом.

import { utf8Encode } from './format.js';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(input) {
  const msg = input instanceof Uint8Array ? input : new Uint8Array(input);
  const paddedLen = ((msg.length + 9 + 63) >> 6) << 6;
  const data = new Uint8Array(paddedLen);
  data.set(msg);
  data[msg.length] = 0x80;
  const view = new DataView(data.buffer);
  const bitLen = msg.length * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((value, idx) => {
    outView.setUint32(idx * 4, value, false);
  });
  return out;
}

export function hmacSha256(keyBytes, msgBytes) {
  const key = keyBytes instanceof Uint8Array ? keyBytes : new Uint8Array(keyBytes);
  const msg = msgBytes instanceof Uint8Array ? msgBytes : new Uint8Array(msgBytes);
  let normalized = key;
  if (key.length > 64) normalized = sha256Bytes(key);
  const block = new Uint8Array(64);
  block.set(normalized);
  const inner = new Uint8Array(64 + msg.length);
  const outer = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    inner[i] = block[i] ^ 0x36;
    outer[i] = block[i] ^ 0x5c;
  }
  inner.set(msg, 64);
  const innerHash = sha256Bytes(inner);
  outer.set(innerHash, 64);
  return sha256Bytes(outer);
}

export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

export function timingSafeEqualHex(a, b) {
  const left = String(a || '').toLowerCase();
  const right = String(b || '').toLowerCase();
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

/**
 * Проверяет initData по спецификации Telegram Web Apps:
 * hash = HMAC_SHA256(HMAC_SHA256("WebAppData", bot_token), data_check_string).
 * Возвращает { ok: true, userId, user, authDate, ... } либо { ok: false, reason }.
 */
export function verifyTelegramInitData(initData, botToken, options = {}) {
  const raw = typeof initData === 'string' ? initData : '';
  if (!raw) return { ok: false, reason: 'missing_init_data' };
  if (typeof botToken !== 'string' || !botToken) return { ok: false, reason: 'no_bot_token' };
  const maxAgeSec = Number.isFinite(Number(options.maxAgeSec))
    ? Math.max(1, Number(options.maxAgeSec))
    : 24 * 60 * 60;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();

  let params;
  try {
    params = new URLSearchParams(raw);
  } catch (err) {
    return { ok: false, reason: 'bad_init_data' };
  }
  const hash = params.get('hash') || '';
  if (!/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, reason: 'bad_hash' };

  const pairs = [];
  params.forEach((value, key) => {
    if (key !== 'hash') pairs.push([key, value]);
  });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = hmacSha256(utf8Encode('WebAppData'), utf8Encode(botToken));
  const expected = bytesToHex(hmacSha256(secretKey, utf8Encode(dataCheckString)));
  if (!timingSafeEqualHex(expected, hash)) return { ok: false, reason: 'bad_signature' };

  const authDate = Number(params.get('auth_date'));
  const nowSec = Math.floor(nowMs / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0) return { ok: false, reason: 'bad_auth_date' };
  if (nowSec - authDate > maxAgeSec) return { ok: false, reason: 'expired' };
  if (authDate - nowSec > 300) return { ok: false, reason: 'future_auth_date' };

  let user = null;
  try {
    user = JSON.parse(params.get('user') || 'null');
  } catch (err) {
    user = null;
  }
  const userId = user && Number.isInteger(Number(user.id)) ? Number(user.id) : 0;
  if (!user || typeof user !== 'object' || !Number.isSafeInteger(userId) || userId <= 0) {
    return { ok: false, reason: 'bad_user' };
  }
  return {
    ok: true,
    userId,
    user: { ...user, id: userId },
    authDate,
    queryId: params.get('query_id') || null,
    startParam: params.get('start_param') || null,
  };
}

/**
 * Проверка HMAC-подписи без проверки срока (для отладочных/учебных целей не используется в проде).
 */
export function computeInitDataHash(initData, botToken) {
  const params = new URLSearchParams(String(initData || ''));
  const pairs = [];
  params.forEach((value, key) => {
    if (key !== 'hash') pairs.push([key, value]);
  });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = hmacSha256(utf8Encode('WebAppData'), utf8Encode(String(botToken || '')));
  return bytesToHex(hmacSha256(secretKey, utf8Encode(dataCheckString)));
}

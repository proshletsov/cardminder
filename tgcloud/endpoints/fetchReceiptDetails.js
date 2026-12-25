import { EndpointError, fetch } from 'sdk';
import { assertOwner } from '../lib/access.js';
import { parseReceiptQr } from '../lib/receipt-qr.js';
import {
  buildProverkachekaRequest,
  normalizeProverkachekaResponse,
  MAX_RECEIPT_QR_LENGTH,
  MAX_RECEIPT_API_TOKEN_LENGTH,
  MAX_RECEIPT_API_RESPONSE_BYTES,
} from '../lib/receipts.js';
import { getSettings } from '../lib/store.js';
import { utf8Encode } from '../lib/format.js';

async function readResponsePayload(res) {
  if (res && typeof res.text === 'function') {
    const text = await res.text();
    if (utf8Encode(String(text || '')).length > MAX_RECEIPT_API_RESPONSE_BYTES) {
      return { tooLarge: true, payload: null };
    }
    if (!text) return { tooLarge: false, payload: null };
    try {
      return { tooLarge: false, payload: JSON.parse(text) };
    } catch (err) {
      return { tooLarge: false, payload: null };
    }
  }
  if (res && typeof res.json === 'function') {
    try {
      return { tooLarge: false, payload: await res.json() };
    } catch (err) {
      return { tooLarge: false, payload: null };
    }
  }
  return { tooLarge: false, payload: null };
}

// POST /api/fetchReceiptDetails — опциональное получение товаров чека по QR
// через proverkacheka.com. Токен берётся только из сохранённых настроек,
// передаётся в теле POST, не логируется и не возвращается клиенту.
export default async function (input, ctx) {
  assertOwner(ctx);
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const qrRaw = String(rec.qr_raw || '').trim();
  if (!qrRaw || qrRaw.length > MAX_RECEIPT_QR_LENGTH) {
    throw new EndpointError('Некорректная строка QR чека', { code: 'INVALID_QR' });
  }
  const parsed = parseReceiptQr(qrRaw);
  if (!parsed.valid) {
    throw new EndpointError('Некорректная строка QR чека', { code: 'INVALID_QR' });
  }
  const settings = await getSettings();
  const token = String(settings.receipt_api_token || '').trim();
  if (!token) {
    throw new EndpointError('Не указан токен проверки чеков', { code: 'NO_TOKEN' });
  }
  if (token.length > MAX_RECEIPT_API_TOKEN_LENGTH) {
    throw new EndpointError('Токен проверки чеков слишком длинный', { code: 'INVALID_TOKEN' });
  }
  let res;
  try {
    res = await buildProverkachekaRequest(qrRaw, token, fetch);
  } catch (err) {
    if (err && (err.code === 'INVALID_QR' || err.code === 'INVALID_TOKEN')) {
      throw new EndpointError(err.message || 'Некорректный запрос проверки чека', {
        code: err.code,
      });
    }
    throw new EndpointError('Нет связи с API проверки чеков', { code: 'NETWORK' });
  }
  const contentLength = Number(
    res && res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('content-length')
      : 0,
  );
  if (Number.isFinite(contentLength) && contentLength > MAX_RECEIPT_API_RESPONSE_BYTES) {
    throw new EndpointError('Ответ API проверки чеков слишком большой', {
      code: 'RECEIPT_API_TOO_LARGE',
    });
  }
  let read = { tooLarge: false, payload: null };
  try {
    read = await readResponsePayload(res);
  } catch (err) {
    read = { tooLarge: false, payload: null };
  }
  if (read.tooLarge) {
    throw new EndpointError('Ответ API проверки чеков слишком большой', {
      code: 'RECEIPT_API_TOO_LARGE',
    });
  }
  const payload = read.payload;
  if (!res || !res.ok) {
    const desc =
      payload && (payload.description || payload.message)
        ? String(payload.description || payload.message).slice(0, 300)
        : 'API проверки чеков вернул ошибку ' + ((res && res.status) || '');
    throw new EndpointError(desc, { code: 'RECEIPT_API_ERROR' });
  }
  if (!payload) {
    throw new EndpointError('API проверки чеков вернул некорректный ответ', {
      code: 'RECEIPT_API_BAD_RESPONSE',
    });
  }
  try {
    return normalizeProverkachekaResponse(payload);
  } catch (err) {
    throw new EndpointError(
      err && err.message ? err.message : 'Не удалось разобрать ответ проверки чека',
      { code: (err && err.code) || 'RECEIPT_API_ERROR' },
    );
  }
}

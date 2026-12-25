import { EndpointError, fetch } from 'sdk';
import { assertOwner } from '../lib/access.js';
import { parseReceiptQr } from '../lib/receipt-qr.js';
import {
  buildProverkachekaRequest,
  normalizeProverkachekaResponse,
} from '../lib/receipts.js';

// POST /api/fetchReceiptDetails — опциональное получение товаров чека по QR
// через proverkacheka.com. Токен передаётся в теле и не логируется.
export default async function (input, ctx) {
  assertOwner(ctx);
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const qrRaw = String(rec.qr_raw || '').trim();
  const parsed = parseReceiptQr(qrRaw);
  if (!parsed.valid) {
    throw new EndpointError('Некорректная строка QR чека', { code: 'INVALID_QR' });
  }
  const token = String(rec.token || '').trim();
  if (!token) {
    throw new EndpointError('Не указан токен проверки чеков', { code: 'NO_TOKEN' });
  }
  let res;
  try {
    res = await buildProverkachekaRequest(qrRaw, token, fetch);
  } catch (err) {
    throw new EndpointError('Нет связи с API проверки чеков', { code: 'NETWORK' });
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch (err) {
    payload = null;
  }
  if (!res.ok) {
    const desc =
      payload && (payload.description || payload.message)
        ? String(payload.description || payload.message).slice(0, 300)
        : 'API проверки чеков вернул ошибку ' + (res.status || '');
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

// Парсер строки QR-кода кассового чека ФНС.
// Формат: t=YYYYMMDDTHHMM&s=1234.50&fn=...&i=...&fp=...&n=1
// Чистый модуль без sdk: используется и бэкендом, и UI-сканером.

import { isValidDateOnly } from './dates.js';

export const MAX_RECEIPT_QR_LENGTH = 4096;

function safeDecode(value) {
  try {
    return decodeURIComponent(String(value).replace(/\+/g, ' '));
  } catch (err) {
    return String(value);
  }
}

function parsePositiveNumber(value) {
  const raw = String(value == null ? '' : value)
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 1e12) return null;
  return Math.round(n * 100) / 100;
}

function parseDigits(value, maxLen = 32) {
  const s = String(value == null ? '' : value).trim();
  if (!/^\d+$/.test(s) || s.length > maxLen) return '';
  return s;
}

function parseQrTime(raw) {
  const m = /^(\d{4})(\d{2})(\d{2})[T ](\d{2})(\d{2})(\d{2})?$/.exec(String(raw || '').trim());
  if (!m) return { date: '', time: '' };
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = m[6] != null ? Number(m[6]) : null;
  if (!isValidDateOnly(date)) return { date: '', time: '' };
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || (ss != null && (ss < 0 || ss > 59))) {
    return { date: '', time: '' };
  }
  const time =
    String(hh).padStart(2, '0') +
    ':' +
    String(mm).padStart(2, '0') +
    (ss != null ? ':' + String(ss).padStart(2, '0') : '');
  return { date, time };
}

const EMPTY_RESULT = {
  valid: false,
  amount: null,
  date: null,
  time: null,
  fn: null,
  fd: null,
  fp: null,
  n: null,
  qr_raw: '',
};

/**
 * Разбирает строку QR чека ФНС.
 * @param {string} rawString
 * @returns {{valid:boolean,amount:number|null,date:string|null,time:string|null,fn:string|null,fd:string|null,fp:string|null,n:number|null,qr_raw:string}}
 */
export function parseReceiptQr(rawString) {
  const qrRaw = String(rawString == null ? '' : rawString).trim();
  if (!qrRaw) return { ...EMPTY_RESULT, qr_raw: '' };
  if (qrRaw.length > MAX_RECEIPT_QR_LENGTH) {
    return { ...EMPTY_RESULT, qr_raw: qrRaw.slice(0, MAX_RECEIPT_QR_LENGTH) };
  }

  let query = qrRaw;
  const qIndex = query.indexOf('?');
  if (qIndex >= 0) query = query.slice(qIndex + 1);
  if (query.startsWith('#')) query = query.slice(1);

  const params = new Map();
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const key = safeDecode(eq >= 0 ? part.slice(0, eq) : part).trim();
    const value = safeDecode(eq >= 0 ? part.slice(eq + 1) : '');
    if (key && !params.has(key)) params.set(key, value);
  }

  const { date, time } = parseQrTime(params.get('t'));
  const amount = parsePositiveNumber(params.get('s'));
  const fn = parseDigits(params.get('fn'));
  const fd = parseDigits(params.get('i'));
  const fp = parseDigits(params.get('fp'));
  const nRaw = String(params.get('n') == null ? '' : params.get('n')).trim();
  const n = /^\d{1,2}$/.test(nRaw) ? Number(nRaw) : null;

  const valid = Boolean(date && time && amount != null && fn && fd && fp && n != null);
  return {
    valid,
    amount,
    date: date || null,
    time: time || null,
    fn: fn || null,
    fd: fd || null,
    fp: fp || null,
    n,
    qr_raw: qrRaw,
  };
}

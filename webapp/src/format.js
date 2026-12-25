// Форматирование чисел, сумм, дат и HTML.
// Единый источник истины: там, где можно, реэкспорт из ядра tgcloud/lib
// (format.js / dates.js), чтобы UI и backend не расходились.

import {
  round2,
  formatNumber,
  formatMoney,
  formatCurrencyAmount,
  formatCurrencyTotals,
  normalizeCurrency,
  currencySymbol,
  SUPPORTED_CURRENCIES,
  escapeHtml,
} from '../../tgcloud/lib/format.js';

import { MSK_OFFSET_MS, DAY_MS, mskDateString, formatDateRu } from '../../tgcloud/lib/dates.js';

import { MONTHS_NOM } from './constants.js';

// Реэкспорт хелперов ядра + алиасы под имена, используемые в UI.
export {
  round2,
  formatNumber,
  formatMoney,
  formatCurrencyAmount,
  formatCurrencyTotals,
  normalizeCurrency,
  currencySymbol,
  SUPPORTED_CURRENCIES,
  escapeHtml,
  mskDateString,
  formatDateRu,
  MSK_OFFSET_MS,
  DAY_MS,
};
export const esc = escapeHtml;
export const fmtNumber = formatNumber;
export const fmtMoney = formatMoney;
export const fmtMoneyCurrency = formatCurrencyAmount;
export const fmtCurrencyTotals = formatCurrencyTotals;

// Безопасное построение HTML: h`...` — тегированный шаблон с авто-экранированием
// всех вставок (защита от XSS «по умолчанию»), raw() помечает фрагмент как уже
// безопасный HTML (не экранируется повторно).
const RAW_MARK = typeof Symbol === 'function' ? Symbol('cardminder-raw') : '__cardminder_raw__';

export function raw(html) {
  const marker = {};
  marker[RAW_MARK] = true;
  marker.html = String(html == null ? '' : html);
  return marker;
}

function isRaw(value) {
  return value != null && typeof value === 'object' && value[RAW_MARK] === true;
}

export function h(strings, ...values) {
  let out = '';
  for (let i = 0; i < strings.length; i++) {
    out += strings[i];
    if (i < values.length) {
      const v = values[i];
      out += isRaw(v) ? v.html : esc(v);
    }
  }
  return out;
}

// Парсинг десятичного числа, введённого пользователем (запятая/пробелы).
export function parseDecimal(value) {
  const s = String(value == null ? '' : value)
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!s) return NaN;
  return Number(s);
}

export function formatMonthRu(yyyyMm) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(yyyyMm || ''));
  if (!m) return String(yyyyMm || '—');
  const idx = Number(m[2]) - 1;
  return (MONTHS_NOM[idx] || m[2]) + ' ' + m[1];
}

export function formatDateTimeMsk(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t + MSK_OFFSET_MS);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return dd + '.' + mm + '.' + yyyy + ' ' + hh + ':' + min;
}

export function addDaysClient(dateStr, days) {
  const t = Date.parse(dateStr + 'T00:00:00Z');
  if (!Number.isFinite(t)) return dateStr;
  return new Date(t + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetweenClient(fromDate, toDate) {
  const a = Date.parse(fromDate + 'T00:00:00Z');
  const b = Date.parse(toDate + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / DAY_MS);
}

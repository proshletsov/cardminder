// Форматирование чисел, сумм и HTML для Telegram / Mini App.

export function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function formatNumber(value) {
  const rounded = round2(value);
  const sign = rounded < 0 ? '−' : '';
  const abs = Math.abs(rounded);
  const isInt = Math.abs(abs - Math.round(abs)) < 0.005;
  const fixed = isInt ? String(Math.round(abs)) : abs.toFixed(2);
  const parts = fixed.split('.');
  const grouped = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return sign + grouped + (parts[1] ? ',' + parts[1] : '');
}

export const SUPPORTED_CURRENCIES = ['RUB', 'USD', 'EUR'];

export function normalizeCurrency(value) {
  const code = String(value == null ? '' : value).trim().toUpperCase();
  return SUPPORTED_CURRENCIES.includes(code) ? code : 'RUB';
}

export function currencySymbol(currency) {
  const code = normalizeCurrency(currency);
  if (code === 'USD') return '$';
  if (code === 'EUR') return '€';
  return '₽';
}

/** Сумма с символом валюты: RUB — «399 ₽», USD — «$10», EUR — «€15». */
export function formatCurrencyAmount(value, currency) {
  const code = normalizeCurrency(currency);
  const num = formatNumber(value);
  if (code === 'USD') return '$' + num;
  if (code === 'EUR') return '€' + num;
  return num + ' ₽';
}

/** Итоги по валютам: { RUB: 1490, USD: 30 } → «1 490 ₽ + $30». */
export function formatCurrencyTotals(groups) {
  const map = groups && typeof groups === 'object' ? groups : {};
  const parts = [];
  for (const currency of SUPPORTED_CURRENCIES) {
    const amount = Number(map[currency]);
    if (Number.isFinite(amount) && Math.abs(amount) >= 0.005) {
      parts.push(formatCurrencyAmount(amount, currency));
    }
  }
  return parts.length ? parts.join(' + ') : formatCurrencyAmount(0, 'RUB');
}

export function formatMoney(value) {
  return formatCurrencyAmount(value, 'RUB');
}

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Очищает пользовательский текст: убирает NUL и управляющие символы (кроме \n и \t),
 * заменяет одиночные суррогаты на U+FFFD и ограничивает длину (UTF-16).
 * Валидные суррогатные пары (эмодзи) сохраняются; обрезка не рвёт пару.
 */
export function sanitizeText(value, maxLength) {
  const str = String(value == null ? '' : value);
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += str.charAt(i) + str.charAt(i + 1);
        i++;
      } else {
        out += '\uFFFD';
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\uFFFD';
    } else if (
      (code >= 0x01 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      out += ' ';
    } else {
      out += str.charAt(i);
    }
  }
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 0;
  let sliced = limit ? out.slice(0, limit) : out;
  if (sliced.length && /[\uD800-\uDBFF]$/.test(sliced)) sliced = sliced.slice(0, -1);
  return sliced;
}

export function utf8Encode(text) {
  const str = String(text ?? '');
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

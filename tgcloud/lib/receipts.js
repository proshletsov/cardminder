// Проверка чеков через API proverkacheka.com: запрос, нормализация ответа
// и эвристическое определение категории расхода по позициям/магазину.

import { sanitizeText } from './format.js';

export const PROVERKACHEKA_URL = 'https://proverkacheka.com/api/v1/check/get';
export const MAX_RECEIPT_QR_LENGTH = 4096;
export const MAX_RECEIPT_API_TOKEN_LENGTH = 512;
export const MAX_RECEIPT_API_RESPONSE_BYTES = 512 * 1024;
export const MAX_RECEIPT_ITEMS = 120;
export const MAX_RECEIPT_ITEM_NAME_LENGTH = 120;
export const MAX_RECEIPT_SERIALIZED_CHARS = 32 * 1024;

const CATEGORY_KEYWORDS = [
  [
    'Продукты',
    [
      'хлеб',
      'молок',
      'сыр',
      'мясо',
      'куриц',
      'рыб',
      'овощ',
      'фрукт',
      'яйц',
      'масло',
      'сахар',
      'соль',
      'крупа',
      'макарон',
      'йогурт',
      'творог',
      'сметан',
      'кефир',
      'сок',
      'вод',
      'чай',
      'кофе',
      'шоколад',
      'печен',
      'конфет',
      'продукт',
      'пятёрочк',
      'пятерочк',
      'магнит',
      'перекрёсток',
      'перекресток',
      'лента',
      'ашан',
      'вкусвилл',
    ],
  ],
  [
    'Кафе и рестораны',
    [
      'кафе',
      'ресторан',
      'бар',
      'пицц',
      'бургер',
      'суши',
      'ролл',
      'шаурм',
      'латте',
      'капучино',
      'эспрессо',
      'американо',
      'круассан',
      'выпечк',
      'обед',
      'ужин',
      'завтрак',
      'столовая',
      'кофейня',
      'макдоналдс',
      'вкусно и точка',
      'kfc',
      'додо',
    ],
  ],
  [
    'Транспорт',
    [
      'проезд',
      'метро',
      'автобус',
      'трамвай',
      'троллейбус',
      'такси',
      'билет',
      'каршеринг',
      'самокат',
      'электричк',
      'жд билет',
      'аэроэкспресс',
      'яндекс go',
    ],
  ],
  [
    'АЗС и авто',
    [
      'бензин',
      'дизел',
      'топлив',
      'азс',
      'заправк',
      'автомойк',
      'моторное масло',
      'шина',
      'автозапчаст',
      'парковк',
      'штраф',
      'лукойл',
      'роснефт',
      'газпромнефт',
      'татнефт',
    ],
  ],
  [
    'Дом и ЖКХ',
    [
      'жкх',
      'квартплат',
      'электроэнерг',
      'электросет',
      'водоснабж',
      'газоснабж',
      'отоплен',
      'интернет',
      'домофон',
      'управляющ',
      'капремонт',
      'тко',
      'вывоз мусора',
    ],
  ],
  [
    'Здоровье',
    [
      'аптек',
      'лекарств',
      'таблетк',
      'витамин',
      'врач',
      'клиник',
      'медицин',
      'анализ',
      'стоматолог',
      'оптик',
      'бинт',
      'пластыр',
    ],
  ],
  [
    'Маркетплейсы',
    [
      'ozon',
      'озон',
      'wildberries',
      'вайлдберриз',
      'яндекс маркет',
      'алиэкспресс',
      'aliexpress',
      'мегамаркет',
      'market',
      'маркет',
      'пункт выдачи',
    ],
  ],
  [
    'Подписки',
    [
      'подписк',
      'premium',
      'премиум',
      'яндекс плюс',
      'kinopoisk',
      'кинопоиск',
      'okko',
      'spotify',
      'youtube',
      'netflix',
      'apple',
      'google',
      'telegram',
      'icloud',
    ],
  ],
  [
    'Развлечения',
    [
      'кино',
      'театр',
      'музей',
      'концерт',
      'боулинг',
      'караоке',
      'аттракцион',
      'зоопарк',
      'игров',
      'билеты',
      'развлечен',
    ],
  ],
];

function normText(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .trim();
}

function parseNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const s = String(value).replace(/\s+/g, '').replace(',', '.');
  const n = Number(s);
  if (!Number.isFinite(n) || Math.abs(n) > 1e12) return null;
  return Math.round(n * 100) / 100;
}

function normalizeQuantity(value) {
  const n = parseNumber(value);
  if (n === null || n <= 0 || n > 1e6) return 1;
  return Math.round(n * 1000) / 1000;
}

export function normalizeReceiptItems(rawItems) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  const out = [];
  const limit = Math.min(list.length, MAX_RECEIPT_ITEMS);
  for (let i = 0; i < limit; i++) {
    const raw = list[i];
    if (!raw) continue;
    if (typeof raw === 'string') {
      const name = sanitizeText(raw.trim(), MAX_RECEIPT_ITEM_NAME_LENGTH).trim();
      if (name) out.push({ name, price: null, quantity: null, sum: null });
      continue;
    }
    if (typeof raw !== 'object') continue;
    const name = sanitizeText(
      String(raw.name || raw.item || raw.goods || raw.title || '').trim(),
      MAX_RECEIPT_ITEM_NAME_LENGTH,
    ).trim();
    if (!name) continue;
    const price = parseNumber(raw.price ?? raw.unitPrice ?? raw.priceSum);
    const quantity = normalizeQuantity(raw.quantity ?? raw.qty ?? raw.count);
    let sum = parseNumber(raw.sum ?? raw.total ?? raw.amount);
    if (sum === null && price !== null) sum = Math.round(price * quantity * 100) / 100;
    out.push({ name, price, quantity, sum });
  }
  return out;
}

/** Определяет категорию расхода по названиям позиций и магазину. */
export function suggestReceiptCategory(items, merchant) {
  const textParts = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue;
    if (typeof it === 'string') textParts.push(normText(it));
    else textParts.push(normText(it.name || it.item || it.goods || ''));
  }
  const itemText = textParts.join(' ');
  const merchantText = normText(merchant);
  let best = 'Прочее';
  let bestScore = 0;
  for (const [category, words] of CATEGORY_KEYWORDS) {
    let score = 0;
    for (const w of words) {
      const needle = normText(w);
      if (!needle) continue;
      if (itemText.includes(needle)) score += 1;
      if (merchantText.includes(needle)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = category;
    }
  }
  return best;
}

/** Тело запроса к proverkacheka.com (токен не попадает в URL/логи). */
export function buildProverkachekaRequest(qrRaw, token, fetchFn) {
  const f = fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!f) throw Object.assign(new Error('fetch недоступен'), { code: 'NO_FETCH' });
  const qr = String(qrRaw || '').trim();
  const tok = String(token || '').trim();
  if (!qr || qr.length > MAX_RECEIPT_QR_LENGTH) {
    throw Object.assign(new Error('Некорректная строка QR'), { code: 'INVALID_QR' });
  }
  if (!tok) throw Object.assign(new Error('Не указан токен проверки чеков'), { code: 'NO_TOKEN' });
  if (tok.length > MAX_RECEIPT_API_TOKEN_LENGTH) {
    throw Object.assign(new Error('Токен проверки чеков слишком длинный'), {
      code: 'INVALID_TOKEN',
    });
  }
  return f(PROVERKACHEKA_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token: tok, qrraw: qr }),
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
}

/** Нормализует ответ proverkacheka.com; бросает Error с code при ошибке API. */
export function normalizeProverkachekaResponse(payload) {
  if (!payload || typeof payload !== 'object') {
    throw Object.assign(new Error('Пустой ответ API проверки чеков'), {
      code: 'RECEIPT_API_EMPTY',
    });
  }
  if (payload.code != null && Number(payload.code) !== 1) {
    const description =
      payload.description ||
      payload.message ||
      (payload.data && (payload.data.description || payload.data.message)) ||
      'Чек не найден или отклонён API';
    throw Object.assign(new Error(String(description).slice(0, 300)), {
      code: 'RECEIPT_API_ERROR',
      apiCode: payload.code,
    });
  }
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const json = data.json && typeof data.json === 'object' ? data.json : data;
  const merchant = String(
    json.retailer ||
      json.retailPlace ||
      json.company ||
      json.user ||
      data.retailer ||
      data.user ||
      '',
  )
    .trim()
    .slice(0, 120);
  const items = normalizeReceiptItems(json.items || data.items || payload.items);
  let total = parseNumber(json.totalSum ?? data.totalSum ?? payload.totalSum);
  if (total === null && items.length) {
    const sum = items.reduce((acc, it) => acc + (Number(it.sum) || 0), 0);
    if (sum > 0) total = Math.round(sum * 100) / 100;
  }
  const dateTimeRaw = String(json.dateTime || data.dateTime || '').trim();
  let date = '';
  let time = '';
  const dm = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(dateTimeRaw);
  if (dm) {
    date = `${dm[1]}-${dm[2]}-${dm[3]}`;
    time = `${dm[4]}:${dm[5]}`;
  }
  return {
    ok: true,
    merchant,
    items,
    total,
    date,
    time,
    category_suggestion: suggestReceiptCategory(items, merchant),
  };
}

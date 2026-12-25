// Финансовый трекер CardMinder: счета, операции, категории и сводки.
// Чистые функции без обращения к хранилищу.

import { EndpointError } from 'sdk';
import { mskDateString, isValidDateOnly } from './dates.js';
import { round2, sanitizeText } from './format.js';
import { parseReceiptQr } from './receipt-qr.js';
import {
  normalizeReceiptItems,
  MAX_RECEIPT_QR_LENGTH,
  MAX_RECEIPT_SERIALIZED_CHARS,
} from './receipts.js';

export const ACCOUNT_TYPES = ['debit', 'cash', 'savings'];
export const ACCOUNT_TYPE_LABELS = {
  debit: 'Дебетовая карта',
  cash: 'Наличные',
  savings: 'Накопительный счёт',
};
export const TRANSACTION_TYPES = ['expense', 'income', 'transfer'];
export const TRANSACTION_TYPE_LABELS = {
  expense: 'Расход',
  income: 'Доход',
  transfer: 'Перевод',
};
export const EXPENSE_CATEGORIES = [
  'Продукты',
  'Кафе и рестораны',
  'Транспорт',
  'АЗС и авто',
  'Дом и ЖКХ',
  'Здоровье',
  'Маркетплейсы',
  'Подписки',
  'Развлечения',
  'Прочее',
];
export const INCOME_CATEGORIES = ['Зарплата', 'Кэшбэк и проценты', 'Переводы', 'Прочее'];
export const TRANSFER_CATEGORY = 'Перевод';
export const MAX_TX_AMOUNT = 1e12;

function bad(description, code) {
  return new EndpointError(description, { code });
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function parseSignedAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const n = Number(String(value).replace(/\s+/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || Math.abs(n) > MAX_TX_AMOUNT) return null;
  return round2(n);
}

export function parsePositiveAmount(value) {
  const n = parseSignedAmount(value);
  if (n === null || n <= 0) return null;
  return n;
}

export function normalizeMonth(value) {
  const m = String(value == null ? '' : value).trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) return '';
  return m;
}

export function monthOfDate(dateStr) {
  const s = String(dateStr || '');
  if (/^\d{4}-\d{2}/.test(s)) return normalizeMonth(s.slice(0, 7));
  return mskDateString().slice(0, 7);
}

export function prevMonth(month) {
  const m = normalizeMonth(month);
  if (!m) return '';
  let y = Number(m.slice(0, 4));
  let mo = Number(m.slice(5, 7)) - 1;
  if (mo < 1) {
    mo = 12;
    y -= 1;
  }
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}`;
}

function normalizeCurrencyRub(value) {
  const raw = String(value == null ? '' : value)
    .trim()
    .toUpperCase();
  if (!raw || raw === 'RUB' || raw === '₽' || raw === 'РУБ') return 'RUB';
  throw bad('В этапе 1 поддерживается только валюта RUB', 'INVALID_CURRENCY');
}

export function normalizeAccountRecord(rawInput, existing, opts = {}) {
  const input = asRecord(rawInput);
  const base = existing && typeof existing === 'object' ? existing : {};
  const nameRaw = hasOwn(input, 'name') ? input.name : base.name;
  const name = sanitizeText(String(nameRaw == null ? '' : nameRaw).trim(), 80).trim();
  if (!name) throw bad('Укажите название счёта', 'INVALID_NAME');

  const typeRaw = String(hasOwn(input, 'type') ? input.type : base.type || '').trim();
  if (!ACCOUNT_TYPES.includes(typeRaw)) throw bad('Неизвестный тип счёта', 'INVALID_TYPE');

  const balanceRaw = hasOwn(input, 'balance') ? input.balance : base.balance;
  const balance = parseSignedAmount(balanceRaw == null || balanceRaw === '' ? 0 : balanceRaw);
  if (balance === null) throw bad('Некорректный баланс счёта', 'INVALID_AMOUNT');

  const currency = normalizeCurrencyRub(hasOwn(input, 'currency') ? input.currency : base.currency);

  let primaryRaw = hasOwn(input, 'is_primary_savings')
    ? input.is_primary_savings
    : base.is_primary_savings;
  if (typeof primaryRaw === 'string') {
    primaryRaw = primaryRaw === 'true' || primaryRaw === '1' || primaryRaw === 'on';
  }
  const isPrimarySavings = typeRaw === 'savings' && Boolean(primaryRaw);

  const now = new Date().toISOString();
  return {
    id: existing && existing.id != null ? existing.id : opts.id != null ? opts.id : null,
    name,
    type: typeRaw,
    balance,
    currency,
    is_primary_savings: isPrimarySavings,
    created_at: base.created_at || now,
    updated_at: now,
  };
}

export function decorateAccount(account) {
  const rec = asRecord(account);
  return {
    ...rec,
    type_label: ACCOUNT_TYPE_LABELS[rec.type] || rec.type || '',
    currency: 'RUB',
  };
}

function normalizeReceipt(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  let source = raw;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch (err) {
      return null;
    }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const qrRaw =
    source.qr_raw == null
      ? ''
      : String(source.qr_raw)
          .trim()
          .slice(0, MAX_RECEIPT_QR_LENGTH);
  const yadiskPath =
    source.yadisk_path == null ? '' : String(source.yadisk_path).trim().slice(0, 512);
  const parsed = qrRaw ? parseReceiptQr(qrRaw) : null;
  const parsedValid = Boolean(parsed && parsed.valid);
  const digits = (value, max = 32) => {
    const s = String(value == null ? '' : value).trim();
    return /^\d+$/.test(s) && s.length <= max ? s : '';
  };
  const fn = digits(source.fn) || (parsedValid ? parsed.fn || '' : '');
  const fd = digits(source.fd ?? source.fiscal_drive) || (parsedValid ? parsed.fd || '' : '');
  const fp = digits(source.fp ?? source.fiscal_sign) || (parsedValid ? parsed.fp || '' : '');
  let n = null;
  const nSource = source.n;
  if (nSource !== null && nSource !== undefined && nSource !== '') {
    const num = Number(nSource);
    if (Number.isInteger(num) && num >= 0 && num <= 99) n = num;
  }
  if (n == null && parsedValid) n = parsed.n;

  let amount = null;
  if (source.amount !== null && source.amount !== undefined && source.amount !== '') {
    const num = Number(String(source.amount).replace(/\s+/g, '').replace(',', '.'));
    if (Number.isFinite(num) && num > 0 && num <= 1e12) amount = round2(num);
  }
  if (amount == null && parsedValid) amount = parsed.amount;

  let date = '';
  const rawDate = String(source.date == null ? '' : source.date).trim();
  if (isValidDateOnly(rawDate)) date = rawDate;
  else if (parsedValid) date = parsed.date || '';
  let time = '';
  const rawTime = String(source.time == null ? '' : source.time).trim();
  if (/^\d{2}:\d{2}(:\d{2})?$/.test(rawTime)) time = rawTime;
  else if (parsedValid) time = parsed.time || '';

  const merchant = sanitizeText(
    String(source.merchant == null ? '' : source.merchant).trim(),
    120,
  ).trim();
  const items = normalizeReceiptItems(source.items);
  if (
    !qrRaw &&
    !yadiskPath &&
    !items.length &&
    !merchant &&
    !date &&
    !fn &&
    !fd &&
    !fp &&
    amount == null
  ) {
    return null;
  }
  const normalized = {
    qr_raw: qrRaw,
    fn,
    fd,
    fp,
    n,
    date,
    time,
    amount,
    merchant,
    items,
    yadisk_path: yadiskPath,
  };
  if (JSON.stringify(normalized).length > MAX_RECEIPT_SERIALIZED_CHARS) {
    throw bad('Чек слишком большой для хранения (лимит 32 КБ)', 'RECEIPT_TOO_LARGE');
  }
  return normalized;
}
function normalizeCardEffect(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const effect = asRecord(raw);
  const out = {
    v: Number(effect.v) === 1 ? 1 : 1,
    amount: Number(effect.amount) >= 0 ? round2(effect.amount) : 0,
  };
  if (effect.kind === 'repayment') out.kind = 'repayment';
  if (effect.after_sig != null) out.after_sig = String(effect.after_sig).slice(0, 80);
  if (effect.card_type != null) out.card_type = String(effect.card_type).slice(0, 40);
  if (effect.cash_delta != null) out.cash_delta = round2(Number(effect.cash_delta) || 0);
  if (effect.before && typeof effect.before === 'object' && !Array.isArray(effect.before)) {
    try {
      const serialized = JSON.stringify(effect.before);
      if (typeof serialized === 'string' && serialized.length <= 16384) {
        out.before = JSON.parse(serialized);
      }
    } catch (err) {
      /* повреждённый снимок карты не сохраняем */
    }
  }
  if (effect.created_tranche && typeof effect.created_tranche === 'object') {
    const t = effect.created_tranche;
    if (isValidDateOnly(t.date) && Number.isFinite(Number(t.amount))) {
      out.created_tranche = { date: t.date, amount: round2(t.amount) };
    }
  }
  if (Array.isArray(effect.created_schedule)) {
    out.created_schedule = effect.created_schedule
      .filter((it) => it && isValidDateOnly(it.date) && Number.isFinite(Number(it.amount)))
      .slice(0, 120)
      .map((it) => ({ date: it.date, amount: round2(it.amount) }));
  }
  return out;
}

function normalizeCategory(type, value) {
  if (type === 'transfer') return TRANSFER_CATEGORY;
  const raw = String(value == null ? '' : value).trim();
  if (type === 'expense') {
    if (!raw) return 'Прочее';
    if (!EXPENSE_CATEGORIES.includes(raw))
      throw bad('Неизвестная категория расхода', 'INVALID_CATEGORY');
    return raw;
  }
  if (!raw) return 'Прочее';
  if (!INCOME_CATEGORIES.includes(raw))
    throw bad('Неизвестная категория дохода', 'INVALID_CATEGORY');
  return raw;
}

function normalizeTransactionCore(rawInput, base) {
  const input = asRecord(rawInput);
  const src = base && typeof base === 'object' ? base : {};
  const type = String(hasOwn(input, 'type') ? input.type : src.type || '').trim();
  if (!TRANSACTION_TYPES.includes(type)) throw bad('Неизвестный тип операции', 'INVALID_TYPE');

  const amountRaw = hasOwn(input, 'amount') ? input.amount : src.amount;
  const amount = parsePositiveAmount(amountRaw);
  if (amount === null) throw bad('Укажите сумму больше нуля', 'INVALID_AMOUNT');

  const currency = normalizeCurrencyRub(hasOwn(input, 'currency') ? input.currency : src.currency);
  const category = normalizeCategory(
    type,
    hasOwn(input, 'category') ? input.category : src.category,
  );

  const dateRaw = hasOwn(input, 'date') ? input.date : src.date;
  const dateStr = String(dateRaw == null || dateRaw === '' ? mskDateString() : dateRaw).trim();
  if (!isValidDateOnly(dateStr)) throw bad('Некорректная дата операции', 'INVALID_DATE');

  const merchantRaw = hasOwn(input, 'merchant') ? input.merchant : src.merchant;
  const merchant = sanitizeText(
    String(merchantRaw == null ? '' : merchantRaw).trim(),
    120,
  ).trim();
  const noteRaw = hasOwn(input, 'note') ? input.note : src.note;
  const note = sanitizeText(String(noteRaw == null ? '' : noteRaw).trim(), 500);

  const receipt = hasOwn(input, 'receipt_json')
    ? normalizeReceipt(input.receipt_json)
    : normalizeReceipt(src.receipt_json);

  const cardIdRaw = hasOwn(input, 'card_id') ? input.card_id : src.card_id;
  const cardId =
    cardIdRaw === null || cardIdRaw === undefined || cardIdRaw === '' ? null : Number(cardIdRaw);
  if (cardId !== null && (!Number.isInteger(cardId) || cardId <= 0)) {
    throw bad('Некорректная карта операции', 'INVALID_CARD');
  }

  const accountIdRaw = hasOwn(input, 'account_id') ? input.account_id : src.account_id;
  const accountId =
    accountIdRaw === null || accountIdRaw === undefined || accountIdRaw === ''
      ? null
      : Number(accountIdRaw);
  if (accountId !== null && (!Number.isInteger(accountId) || accountId <= 0)) {
    throw bad('Некорректный счёт операции', 'INVALID_ACCOUNT');
  }

  const toAccountRaw = hasOwn(input, 'to_account_id') ? input.to_account_id : src.to_account_id;
  const toAccountId =
    toAccountRaw === null || toAccountRaw === undefined || toAccountRaw === ''
      ? null
      : Number(toAccountRaw);
  if (toAccountId !== null && (!Number.isInteger(toAccountId) || toAccountId <= 0)) {
    throw bad('Некорректный счёт получателя', 'INVALID_ACCOUNT');
  }
  const toCardRaw = hasOwn(input, 'to_card_id') ? input.to_card_id : src.to_card_id;
  const toCardId =
    toCardRaw === null || toCardRaw === undefined || toCardRaw === ''
      ? null
      : Number(toCardRaw);
  if (toCardId !== null && (!Number.isInteger(toCardId) || toCardId <= 0)) {
    throw bad('Некорректная карта получателя', 'INVALID_CARD');
  }
  const fromCardRaw = hasOwn(input, 'from_card_id') ? input.from_card_id : src.from_card_id;
  const fromCardId =
    fromCardRaw === null || fromCardRaw === undefined || fromCardRaw === ''
      ? null
      : Number(fromCardRaw);
  if (fromCardId !== null && (!Number.isInteger(fromCardId) || fromCardId <= 0)) {
    throw bad('Некорректная карта списания', 'INVALID_CARD');
  }

  return {
    type,
    amount,
    currency,
    category,
    merchant,
    note,
    date: dateStr,
    account_id: accountId,
    card_id: cardId,
    to_account_id: type === 'transfer' ? toAccountId : null,
    to_card_id: type === 'transfer' ? toCardId : null,
    from_card_id: type === 'transfer' ? fromCardId : null,
    receipt_json: receipt,
  };
}

function assertReferences(tx, cards, accounts) {
  const cardList = Array.isArray(cards) ? cards : [];
  const accountList = Array.isArray(accounts) ? accounts : [];
  const hasCard = (id) => cardList.some((c) => Number(c.id) === Number(id));
  const hasAccount = (id) => accountList.some((a) => Number(a.id) === Number(id));

  if (tx.type === 'expense') {
    if (tx.card_id && tx.account_id) {
      throw bad('Выберите один источник расхода: карту или счёт', 'INVALID_SOURCE');
    }
    if (!tx.card_id && !tx.account_id) {
      throw bad('Укажите карту или счёт для расхода', 'INVALID_SOURCE');
    }
    if (tx.card_id && !hasCard(tx.card_id)) throw bad('Карта не найдена', 'CARD_NOT_FOUND');
    if (tx.account_id && !hasAccount(tx.account_id))
      throw bad('Счёт не найден', 'ACCOUNT_NOT_FOUND');
  } else if (tx.type === 'income') {
    if (Boolean(tx.account_id) === Boolean(tx.card_id)) {
      throw bad('Укажите счёт или кредитную карту для зачисления', 'INVALID_SOURCE');
    }
    if (tx.account_id && !hasAccount(tx.account_id)) {
      throw bad('Счёт не найден', 'ACCOUNT_NOT_FOUND');
    }
    if (tx.card_id && !hasCard(tx.card_id)) {
      throw bad('Карта не найдена', 'CARD_NOT_FOUND');
    }
  } else {
    if (tx.card_id) {
      throw bad('Перевод выполняется со счёта или кредитной карты', 'INVALID_SOURCE');
    }
    if (Boolean(tx.account_id) === Boolean(tx.from_card_id)) {
      throw bad('Выберите один источник перевода: счёт или кредитную карту', 'INVALID_SOURCE');
    }
    if (Boolean(tx.to_account_id) === Boolean(tx.to_card_id)) {
      throw bad('Выберите один счёт или карту получателя', 'INVALID_SOURCE');
    }
    if (tx.account_id && tx.to_account_id && tx.account_id === tx.to_account_id) {
      throw bad('Счета перевода должны различаться', 'INVALID_SOURCE');
    }
    if (tx.from_card_id && tx.to_card_id && tx.from_card_id === tx.to_card_id) {
      throw bad('Нельзя перевести средства на ту же кредитную карту', 'INVALID_SOURCE');
    }
    if (tx.account_id && !hasAccount(tx.account_id)) {
      throw bad('Счёт списания не найден', 'ACCOUNT_NOT_FOUND');
    }
    if (tx.from_card_id && !hasCard(tx.from_card_id)) {
      throw bad('Карта списания не найдена', 'CARD_NOT_FOUND');
    }
    if (tx.to_account_id && !hasAccount(tx.to_account_id)) {
      throw bad('Счёт зачисления не найден', 'ACCOUNT_NOT_FOUND');
    }
    if (tx.to_card_id && !hasCard(tx.to_card_id)) {
      throw bad('Карта получателя не найдена', 'CARD_NOT_FOUND');
    }
  }
}

export function createTransactionId(nowMs = Date.now()) {
  const time = Math.max(0, Number(nowMs) || Date.now()).toString(36);
  const rand = Math.random().toString(36).slice(2, 8) || '000000';
  return `tx-${time}-${rand}`;
}

export function normalizeTransactionInput(rawInput, ctx = {}) {
  const tx = normalizeTransactionCore(rawInput, ctx.base || null);
  assertReferences(tx, ctx.cards, ctx.accounts);
  const now = new Date().toISOString();
  return {
    id: ctx.id || createTransactionId(),
    ...tx,
    card_effect: null,
    from_card_effect: null,
    created_at: now,
    updated_at: now,
  };
}

/** Восстановление записи из бэкапа: проверяет форму, не требуя наличия карты/счёта. */
export function normalizeTransactionRecord(raw, index = 0) {
  const rec = asRecord(raw);
  const idRaw = rec.id == null ? '' : String(rec.id).trim();
  if (!idRaw || idRaw.length > 80) {
    throw bad(`transactions[${index}].id некорректен`, 'INVALID_BACKUP');
  }
  const tx = normalizeTransactionCore(rec, null);
  if (tx.type === 'transfer') {
    if (
      Boolean(tx.account_id) === Boolean(tx.from_card_id) ||
      Boolean(tx.to_account_id) === Boolean(tx.to_card_id) ||
      (tx.account_id && tx.to_account_id && tx.account_id === tx.to_account_id) ||
      (tx.from_card_id && tx.to_card_id && tx.from_card_id === tx.to_card_id)
    ) {
      throw bad(`transactions[${index}].transfer некорректен`, 'INVALID_BACKUP');
    }
  } else if (tx.type === 'income') {
    if (Boolean(tx.account_id) === Boolean(tx.card_id)) {
      throw bad(`transactions[${index}].income некорректен`, 'INVALID_BACKUP');
    }
  } else if ((tx.card_id && tx.account_id) || (!tx.card_id && !tx.account_id)) {
    throw bad(`transactions[${index}].expense некорректен`, 'INVALID_BACKUP');
  }
  return {
    id: idRaw,
    ...tx,
    card_effect: normalizeCardEffect(rec.card_effect),
    from_card_effect: normalizeCardEffect(rec.from_card_effect),
    created_at: typeof rec.created_at === 'string' ? rec.created_at : new Date().toISOString(),
    updated_at: typeof rec.updated_at === 'string' ? rec.updated_at : new Date().toISOString(),
  };
}

export function applyAccountBalanceDelta(account, delta) {
  return round2((Number(account && account.balance) || 0) + (Number(delta) || 0));
}

/** Сводка по операциям за месяц: доходы, расходы, баланс и категории. */
export function summarizeTransactions(transactions) {
  const list = Array.isArray(transactions) ? transactions : [];
  let income = 0;
  let expense = 0;
  const expenseMap = new Map();
  const incomeMap = new Map();
  let count = 0;
  for (const tx of list) {
    if (!tx || typeof tx !== 'object') continue;
    const amount = Number(tx.amount) || 0;
    if (tx.type === 'income') {
      income = round2(income + amount);
      const cat = tx.category || 'Прочее';
      const prev = incomeMap.get(cat) || { category: cat, amount: 0, count: 0 };
      prev.amount = round2(prev.amount + amount);
      prev.count += 1;
      incomeMap.set(cat, prev);
      count += 1;
    } else if (tx.type === 'expense') {
      expense = round2(expense + amount);
      const cat = tx.category || 'Прочее';
      const prev = expenseMap.get(cat) || { category: cat, amount: 0, count: 0 };
      prev.amount = round2(prev.amount + amount);
      prev.count += 1;
      expenseMap.set(cat, prev);
      count += 1;
    }
  }
  const sortCats = (map) =>
    Array.from(map.values()).sort(
      (a, b) => b.amount - a.amount || a.category.localeCompare(b.category, 'ru'),
    );
  return {
    income,
    expense,
    net: round2(income - expense),
    count,
    expense_by_category: sortCats(expenseMap),
    income_by_category: sortCats(incomeMap),
  };
}

export { normalizeCardEffect, normalizeReceipt, parseReceiptQr };

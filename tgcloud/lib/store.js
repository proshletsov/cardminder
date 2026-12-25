// Слой хранения CardMinder в Telegram Serverless KV.
// Карты: cardminder:cards
// Настройки: cardminder:settings
// Счета: cardminder:accounts
// Операции — по месяцам: cardminder:tx_months + cardminder:tx:YYYY-MM
// История платежей — по месяцам: cardminder:history_index + cardminder:history:YYYY-MM
// История доходности: cardminder:savings_history
// Журнал отправленных уведомлений: cardminder:notification_log
// Все изменения — через compareAndSwap (mutateKey/mutateCards).

import { kv, EndpointError } from 'sdk';
import { DEFAULT_SETTINGS, SEED_CARDS } from './seed.js';
import { DEFAULT_OWNERS, normalizeOwners } from './owners.js';
import { utf8Encode } from './format.js';

// Запас под лимит значения KV (64 КБ): не даём одной записи переполнить ключ.
export const MAX_KV_VALUE_BYTES = 60 * 1024;

const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

export const KEYS = {
  cards: 'cardminder:cards',
  subscriptions: 'cardminder:subscriptions',
  settings: 'cardminder:settings',
  history_legacy: 'cardminder:history',
  history_index: 'cardminder:history_index',
  history_prefix: 'cardminder:history:',
  savings_history: 'cardminder:savings_history',
  notification_log: 'cardminder:notification_log',
  owners: 'cardminder:owners',
  accounts: 'cardminder:accounts',
  transactions_legacy: 'cardminder:transactions',
  tx_months: 'cardminder:tx_months',
  tx_prefix: 'cardminder:tx:',
};

function clone(value) {
  if (value === undefined || value === null) return value;
  return JSON.parse(JSON.stringify(value));
}

function historyBucketKey(month) {
  return KEYS.history_prefix + month;
}

function normalizeTransactionMonth(value) {
  const m = String(value == null ? '' : value).trim();
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : '';
}

function normalizeTxMonths(value) {
  if (!Array.isArray(value)) return [];
  const set = new Set();
  for (const item of value) {
    const m = normalizeTransactionMonth(item);
    if (m) set.add(m);
  }
  return Array.from(set).sort().reverse();
}

function txShardKey(month) {
  return KEYS.tx_prefix + month;
}

function txMonthOf(entry) {
  if (entry && typeof entry.date === 'string' && /^\d{4}-\d{2}/.test(entry.date)) {
    const m = normalizeTransactionMonth(entry.date.slice(0, 7));
    if (m) return m;
  }
  if (entry && typeof entry.created_at === 'string') {
    const t = Date.parse(entry.created_at);
    if (Number.isFinite(t)) {
      return new Date(t + MSK_OFFSET_MS).toISOString().slice(0, 7);
    }
  }
  return new Date(Date.now() + MSK_OFFSET_MS).toISOString().slice(0, 7);
}

function sortTransactionsDesc(list) {
  return (Array.isArray(list) ? list.slice() : []).sort((a, b) => {
    const da = String((a && a.date) || '');
    const db = String((b && b.date) || '');
    if (da !== db) return da < db ? 1 : -1;
    const ca = String((a && a.created_at) || '');
    const cb = String((b && b.created_at) || '');
    if (ca !== cb) return ca < cb ? 1 : -1;
    return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
  });
}

/** Переносит старый единый ключ операций в помесячные шарды (однократно). */
async function migrateLegacyTransactions() {
  const legacy = await kv.get(KEYS.transactions_legacy);
  if (legacy === null || legacy === undefined) return;
  if (!Array.isArray(legacy)) {
    await kv.delete(KEYS.transactions_legacy);
    return;
  }
  if (legacy.length) {
    const groups = new Map();
    for (const entry of legacy) {
      if (!entry || typeof entry !== 'object') continue;
      const month = txMonthOf(entry);
      if (!groups.has(month)) groups.set(month, []);
      groups.get(month).push(entry);
    }
    for (const [month, items] of groups.entries()) {
      const key = txShardKey(month);
      await mutateKey(key, (current) => {
        const existing = Array.isArray(current) ? current : [];
        const ids = new Set(existing.map((e) => e && e.id));
        const merged = existing.concat(items.filter((e) => e && !ids.has(e.id)));
        return { next: sortTransactionsDesc(merged), result: null };
      });
    }
    const months = Array.from(groups.keys());
    await mutateKey(KEYS.tx_months, (current) => {
      const next = normalizeTxMonths([...months, ...normalizeTxMonths(current)]);
      return { next, result: null };
    });
  }
  await kv.delete(KEYS.transactions_legacy);
}

/**
 * Атомарное чтение-изменение-запись произвольного KV-ключа через compareAndSwap.
 * mutator(current) возвращает { next, result } или { result } без записи.
 */
export async function mutateKey(key, mutator, options) {
  let current = await kv.get(key);
  for (let attempt = 0; attempt < 6; attempt++) {
    const { next, result } = await mutator(clone(current));
    if (next === undefined) return result;
    const nextJson = JSON.stringify(next);
    if (nextJson === JSON.stringify(current)) return result;
    if (utf8Encode(nextJson).length > MAX_KV_VALUE_BYTES) {
      throw new EndpointError(
        'Слишком много данных для одного ключа хранилища (лимит 64 КБ). Уменьшите запись или разбейте её.',
        { code: 'KV_LIMIT' },
      );
    }
    const res = options
      ? await kv.compareAndSwap(key, current, next, options)
      : await kv.compareAndSwap(key, current, next);
    if (res.ok) return result;
    current = res.value === undefined ? null : res.value;
  }
  throw new Error('Не удалось сохранить изменения: конфликт одновременных запросов');
}

function lockKeyFor(name) {
  const str = String(name == null ? '' : name);
  let h1 = 5381;
  let h2 = 52711;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    h1 = Math.imul(h1, 33) ^ code;
    h2 = Math.imul(h2 ^ code, 65599);
  }
  return `cardminder:lock:${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`;
}

/**
 * Короткая распределённая блокировка на KV (add + TTL) для операций,
 * которые меняют несколько ключей и не должны выполняться параллельно
 * (выгрузка на Яндекс Диск, редактирование/удаление одной операции).
 * При занятой блокировке бросает EndpointError с переданным busyCode.
 */
export async function withKvLock(name, fn, options = {}) {
  if (typeof fn !== 'function') throw new Error('withKvLock: нужна функция');
  const ttlRaw = Number(options.ttl);
  const ttl = Number.isFinite(ttlRaw) && ttlRaw >= 1 ? Math.min(Math.round(ttlRaw), 600) : 60;
  const busyCode =
    typeof options.busyCode === 'string' && options.busyCode
      ? options.busyCode
      : 'OPERATION_IN_PROGRESS';
  const key = lockKeyFor(name);
  const owner = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const lockValue = { id: owner, at: Date.now() };
  let acquired = false;
  try {
    acquired = await kv.add(key, lockValue, { ttl });
    if (!acquired) {
      // Локальное KV (офлайн-режим) не истекает ключи по TTL: если вкладку
      // закрыли посреди операции, старую блокировку снимаем по возрасту.
      const existing = await kv.get(key);
      if (
        existing &&
        typeof existing === 'object' &&
        Number.isFinite(Number(existing.at)) &&
        Date.now() - Number(existing.at) > ttl * 1000
      ) {
        await kv.delete(key);
        acquired = await kv.add(key, lockValue, { ttl });
      }
    }
  } catch (err) {
    acquired = false;
  }
  if (!acquired) {
    throw new EndpointError('Операция уже выполняется, повторите позже', {
      code: busyCode,
    });
  }
  try {
    return await fn();
  } finally {
    try {
      const current = await kv.get(key);
      if (current && typeof current === 'object' && current.id === owner) {
        await kv.delete(key);
      }
    } catch (err) {
      /* блокировка истечёт по TTL */
    }
  }
}

/** Заполняет пустое KV начальными данными. Вызывается перед любой операцией. */
export async function ensureSeeded() {
  let cards = await kv.get(KEYS.cards);
  if (!Array.isArray(cards)) {
    const res = await kv.compareAndSwap(KEYS.cards, null, SEED_CARDS);
    if (res.ok) cards = SEED_CARDS;
    else cards = Array.isArray(res.value) ? res.value : SEED_CARDS;
  }

  let normalizedCards = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (!Array.isArray(cards)) cards = await kv.get(KEYS.cards);
    const candidate = clone(cards);
    let cardsChanged = false;
    // Миграция/гарантия: у каждой карты fixed_cycle есть напоминание в день выписки.
    for (const card of candidate) {
      if (!card || card.type !== 'fixed_cycle') continue;
      const statementDay = Number(card.statement_day) || 1;
      const list = Array.isArray(card.limit_reminders) ? card.limit_reminders.slice() : [];
      if (!list.some((r) => r && Number(r.day) === statementDay)) {
        list.push({ day: statementDay, amount: null });
        list.sort((a, b) => Number(a.day) - Number(b.day));
        card.limit_reminders = list;
        cardsChanged = true;
      }
    }
    if (!cardsChanged) {
      normalizedCards = candidate;
      break;
    }
    const res = await kv.compareAndSwap(KEYS.cards, cards, candidate);
    if (res.ok) {
      normalizedCards = candidate;
      break;
    }
    cards = Array.isArray(res.value) ? res.value : await kv.get(KEYS.cards);
    if (attempt === 5) normalizedCards = candidate;
  }
  if (!normalizedCards) normalizedCards = clone(cards);

  let subscriptions = await kv.get(KEYS.subscriptions);
  if (!Array.isArray(subscriptions)) {
    const res = await kv.compareAndSwap(KEYS.subscriptions, null, []);
    if (res.ok) subscriptions = [];
    else subscriptions = Array.isArray(res.value) ? res.value : [];
  }

  let accounts = await kv.get(KEYS.accounts);
  if (!Array.isArray(accounts)) {
    const res = await kv.compareAndSwap(KEYS.accounts, null, []);
    if (res.ok) accounts = [];
    else accounts = Array.isArray(res.value) ? res.value : [];
  }

  let txMonths = await kv.get(KEYS.tx_months);
  if (!Array.isArray(txMonths)) {
    const res = await kv.compareAndSwap(KEYS.tx_months, null, []);
    if (res.ok) txMonths = [];
    else txMonths = normalizeTxMonths(res.value);
  } else {
    txMonths = normalizeTxMonths(txMonths);
  }
  await migrateLegacyTransactions();
  txMonths = normalizeTxMonths(await kv.get(KEYS.tx_months));

  let settings = await kv.get(KEYS.settings);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    const res = await kv.compareAndSwap(KEYS.settings, null, DEFAULT_SETTINGS);
    if (res.ok) settings = DEFAULT_SETTINGS;
    else settings = res.value && typeof res.value === 'object' ? res.value : DEFAULT_SETTINGS;
  }

  let savingsHistory = await kv.get(KEYS.savings_history);
  if (!Array.isArray(savingsHistory)) {
    const res = await kv.compareAndSwap(KEYS.savings_history, null, []);
    if (res.ok) savingsHistory = [];
    else savingsHistory = Array.isArray(res.value) ? res.value : [];
  }

  const ownersRaw = await kv.get(KEYS.owners);
  let owners = normalizeOwners(ownersRaw);
  if (!owners) {
    const res = await kv.compareAndSwap(
      KEYS.owners,
      ownersRaw === undefined ? null : ownersRaw,
      DEFAULT_OWNERS,
    );
    owners = normalizeOwners(res.ok ? DEFAULT_OWNERS : res.value) || DEFAULT_OWNERS;
  }

  return {
    cards: normalizedCards,
    subscriptions: clone(subscriptions),
    accounts: clone(accounts),
    tx_months: txMonths,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    savings_history: clone(savingsHistory),
    owners: clone(owners),
  };
}

export async function getSubscriptions() {
  const { subscriptions } = await ensureSeeded();
  return subscriptions;
}

export async function saveSubscriptions(subscriptions) {
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  return mutateKey(KEYS.subscriptions, () => ({ next: clone(list), result: list }));
}

/** Атомарное чтение-изменение-запись массива подписок через compareAndSwap. */
export async function mutateSubscriptions(mutator) {
  await ensureSeeded();
  return mutateKey(KEYS.subscriptions, async (current) => {
    if (!Array.isArray(current)) current = await kv.get(KEYS.subscriptions);
    if (!Array.isArray(current)) current = [];
    const { nextSubscriptions, result } = await mutator(clone(current));
    if (nextSubscriptions === undefined) return { result };
    return { next: nextSubscriptions, result };
  });
}

export async function getCards() {
  const { cards } = await ensureSeeded();
  return cards;
}

export async function saveCards(cards) {
  return mutateKey(KEYS.cards, () => ({ next: clone(cards), result: cards }));
}

/**
 * Атомарное чтение-изменение-запись массива карт через compareAndSwap.
 */
export async function mutateCards(mutator) {
  await ensureSeeded();
  return mutateKey(KEYS.cards, async (current) => {
    if (!Array.isArray(current)) current = await kv.get(KEYS.cards);
    if (!Array.isArray(current)) throw new Error('Хранилище карт недоступно');
    const { nextCards, result } = await mutator(clone(current));
    if (nextCards === undefined) return { result };
    return { next: nextCards, result };
  });
}

export async function getSettings() {
  const { settings } = await ensureSeeded();
  const raw = await kv.get(KEYS.settings);
  const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : settings;
  return { ...DEFAULT_SETTINGS, ...base };
}

export async function mutateSettings(mutator) {
  return mutateKey(KEYS.settings, (current) => {
    const base =
      current && typeof current === 'object' && !Array.isArray(current)
        ? current
        : { ...DEFAULT_SETTINGS };
    return mutator({ ...DEFAULT_SETTINGS, ...base });
  });
}

export async function saveSettings(settings) {
  return mutateSettings(() => ({ next: clone(settings), result: settings }));
}

export async function getOwners() {
  const { owners } = await ensureSeeded();
  return owners;
}

export async function mutateOwners(mutator) {
  await ensureSeeded();
  return mutateKey(KEYS.owners, (current) => {
    const base = normalizeOwners(current) || DEFAULT_OWNERS;
    return mutator(clone(base));
  });
}

export async function saveOwners(owners) {
  const normalized = normalizeOwners(owners);
  if (!normalized) throw new Error('Некорректный список владельцев');
  return mutateOwners(() => ({ next: clone(normalized), result: normalized }));
}

/* ---------------- История платежей по месяцам ---------------- */

function monthOfEntry(entry) {
  if (entry && typeof entry.msk_date === 'string' && /^\d{4}-\d{2}/.test(entry.msk_date)) {
    return entry.msk_date.slice(0, 7);
  }
  if (entry && typeof entry.created_at === 'string') {
    const t = Date.parse(entry.created_at);
    if (Number.isFinite(t)) {
      return new Date(t + MSK_OFFSET_MS).toISOString().slice(0, 7);
    }
  }
  return new Date(Date.now() + MSK_OFFSET_MS).toISOString().slice(0, 7);
}

function normalizeMonthIndex(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((m) => typeof m === 'string' && /^\d{4}-\d{2}$/.test(m))
    .filter((m, i, arr) => arr.indexOf(m) === i)
    .sort()
    .reverse()
    .slice(0, 60);
}

async function migrateLegacyHistory() {
  const legacy = await kv.get(KEYS.history_legacy);
  if (!Array.isArray(legacy)) return;
  if (!legacy.length) {
    await kv.delete(KEYS.history_legacy);
    return;
  }
  const groups = new Map();
  for (const entry of legacy) {
    if (!entry || typeof entry !== 'object') continue;
    const month = monthOfEntry(entry);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(entry);
  }
  for (const [month, entries] of groups.entries()) {
    const bucket = entries
      .slice()
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, 200);
    await mutateKey(historyBucketKey(month), () => ({ next: clone(bucket), result: null }));
  }
  await mutateKey(KEYS.history_index, (current) => {
    const existingIndex = normalizeMonthIndex(current);
    return {
      next: normalizeMonthIndex([...groups.keys(), ...existingIndex]),
      result: null,
    };
  });
  await kv.delete(KEYS.history_legacy);
}

async function ensureHistoryIndex() {
  await ensureSeeded();
  await migrateLegacyHistory();
  return mutateKey(KEYS.history_index, (current) => {
    const idx = normalizeMonthIndex(current);
    if (Array.isArray(current)) return { result: idx };
    if (!idx.length) return { result: [] };
    return { next: idx, result: idx };
  });
}

async function readBuckets(index) {
  if (!index.length) return [];
  const keys = index.map(historyBucketKey);
  const buckets = [];
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100);
    const values = await kv.getMany(chunk);
    for (const value of values) {
      buckets.push(Array.isArray(value) ? value : null);
    }
  }
  return buckets;
}

export async function getRecentHistory(limit = 60) {
  const index = await ensureHistoryIndex();
  const buckets = await readBuckets(index);
  const all = [];
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const entry of bucket) {
      if (entry && typeof entry === 'object') all.push(entry);
    }
  }
  all.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return clone(all.slice(0, Math.max(0, limit)));
}

export async function getAllHistory() {
  const index = await ensureHistoryIndex();
  const buckets = await readBuckets(index);
  const all = [];
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const entry of bucket) {
      if (entry && typeof entry === 'object') all.push(entry);
    }
  }
  all.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return clone(all);
}

export async function appendHistory(entry) {
  await ensureHistoryIndex();
  const item = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    created_at: new Date().toISOString(),
    ...entry,
  };
  const month = monthOfEntry(item);
  const key = historyBucketKey(month);

  await mutateKey(key, (current) => {
    const bucket = Array.isArray(current) ? current : [];
    return { next: [item, ...bucket].slice(0, 200), result: null };
  });

  await mutateKey(KEYS.history_index, (current) => {
    const idx = normalizeMonthIndex(current);
    if (idx.includes(month)) return { result: null };
    return { next: normalizeMonthIndex([month, ...idx]), result: null };
  });
  return item;
}

export async function removeHistoryEntry(entryId) {
  if (!entryId) return false;
  const index = await ensureHistoryIndex();
  const buckets = await readBuckets(index);
  let foundMonth = null;
  let bucketSizeAfter = 0;
  for (let i = 0; i < index.length; i++) {
    const bucket = buckets[i];
    if (!Array.isArray(bucket)) continue;
    if (!bucket.some((e) => e && e.id === entryId)) continue;
    foundMonth = index[i];
    bucketSizeAfter = bucket.filter((e) => e && e.id !== entryId).length;
    break;
  }
  if (!foundMonth) return false;
  const key = historyBucketKey(foundMonth);
  await mutateKey(key, (current) => {
    const bucket = Array.isArray(current) ? current : [];
    return { next: bucket.filter((e) => e && e.id !== entryId), result: null };
  });
  if (bucketSizeAfter === 0) {
    await mutateKey(KEYS.history_index, (current) => {
      const idx = normalizeMonthIndex(current);
      return { next: idx.filter((m) => m !== foundMonth), result: null };
    });
    await kv.delete(key);
  }
  return true;
}

/** Полная замена истории (импорт/откат): раскладывает массив по месяцам. */
export async function replaceHistory(history) {
  await ensureSeeded();
  const list = Array.isArray(history) ? history : [];
  const oldIndex = normalizeMonthIndex(await kv.get(KEYS.history_index));
  for (const month of oldIndex) {
    await kv.delete(historyBucketKey(month));
  }
  await kv.delete(KEYS.history_legacy);

  const groups = new Map();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const month = monthOfEntry(entry);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(entry);
  }
  const months = normalizeMonthIndex([...groups.keys()]);
  for (const month of months) {
    const bucket = groups
      .get(month)
      .slice()
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, 200);
    await mutateKey(historyBucketKey(month), () => ({ next: clone(bucket), result: null }));
  }
  await mutateKey(KEYS.history_index, () => ({ next: months, result: null }));
  return list.length;
}

export const saveHistory = replaceHistory;

/* ---------------- История доходности ---------------- */

export async function getSavingsHistory() {
  await ensureSeeded();
  const raw = await kv.get(KEYS.savings_history);
  return Array.isArray(raw) ? clone(raw) : [];
}

export async function mutateSavingsHistory(mutator) {
  return mutateKey(KEYS.savings_history, (current) => {
    const list = Array.isArray(current) ? current : [];
    return mutator(list);
  });
}

export async function saveSavingsHistory(list) {
  const next = Array.isArray(list) ? list.slice(0, 120) : [];
  return mutateSavingsHistory(() => ({ next: clone(next), result: null }));
}

/* ---------------- Журнал отправленных уведомлений ---------------- */

export async function appendNotificationLog(entries) {
  const incoming = (Array.isArray(entries) ? entries : []).filter(Boolean);
  if (!incoming.length) return [];
  const nowIso = new Date().toISOString();
  const items = incoming.map((entry, idx) => ({
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${idx}`,
    created_at: nowIso,
    ...entry,
  }));
  return mutateKey(KEYS.notification_log, (current) => {
    const existing = Array.isArray(current) ? current : [];
    return { next: [...items, ...existing].slice(0, 300), result: items };
  });
}

export async function getNotificationLog(limit = 100) {
  await ensureSeeded();
  const raw = await kv.get(KEYS.notification_log);
  const list = Array.isArray(raw) ? clone(raw) : [];
  return list.slice(0, Math.max(0, limit));
}

/* ---------------- Snooze / карта дайджеста ---------------- */

const SNOOZE_TTL = 3 * 24 * 3600;

export async function saveSnoozeMap(token, payload) {
  await kv.set(`cardminder:snooze_map:${token}`, clone(payload), { ttl: SNOOZE_TTL });
  return true;
}

export async function getSnoozeMap(token) {
  const key = `cardminder:snooze_map:${token}`;
  try {
    const raw = await kv.get(key, { consistent: true });
    return raw && typeof raw === 'object' ? raw : null;
  } catch (err) {
    const raw = await kv.get(key);
    return raw && typeof raw === 'object' ? raw : null;
  }
}

export async function deleteSnoozeMap(token) {
  try {
    await kv.delete(`cardminder:snooze_map:${token}`);
  } catch (err) {
    /* noop */
  }
}

export async function addSnoozedEvents(date, events) {
  const list = (Array.isArray(events) ? events : []).filter(Boolean);
  if (!list.length) return [];
  return mutateKey(
    `cardminder:snoozed:${date}`,
    (current) => {
      const existing = Array.isArray(current) ? current : [];
      const next = [...existing, ...list].slice(0, 100);
      return { next, result: list };
    },
    { ttl: 2 * 24 * 3600 },
  );
}

export async function getSnoozedEvents(date) {
  const key = `cardminder:snoozed:${date}`;
  try {
    const raw = await kv.get(key, { consistent: true });
    return Array.isArray(raw) ? clone(raw) : [];
  } catch (err) {
    const raw = await kv.get(key);
    return Array.isArray(raw) ? clone(raw) : [];
  }
}

export async function saveDigestMap(messageId, payload) {
  await kv.set(`cardminder:digest_msg:${messageId}`, clone(payload), { ttl: SNOOZE_TTL });
  return true;
}

export async function getDigestMap(messageId) {
  const key = `cardminder:digest_msg:${messageId}`;
  try {
    const raw = await kv.get(key, { consistent: true });
    return raw && typeof raw === 'object' ? raw : null;
  } catch (err) {
    const raw = await kv.get(key);
    return raw && typeof raw === 'object' ? raw : null;
  }
}

export async function mutateDigestMap(messageId, mutator) {
  return mutateKey(
    `cardminder:digest_msg:${messageId}`,
    (current) => {
      if (!current || typeof current !== 'object') return { result: null };
      return mutator(current);
    },
    { ttl: SNOOZE_TTL },
  );
}


/* ---------------- Счета и операции ---------------- */

export async function getAccounts() {
  const { accounts } = await ensureSeeded();
  return clone(accounts);
}

export async function mutateAccounts(mutator) {
  await ensureSeeded();
  return mutateKey(KEYS.accounts, async (current) => {
    if (!Array.isArray(current)) current = await kv.get(KEYS.accounts);
    if (!Array.isArray(current)) current = [];
    const { nextAccounts, result } = await mutator(clone(current));
    if (nextAccounts === undefined) return { result };
    return { next: nextAccounts, result };
  });
}

export async function saveAccounts(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  return mutateKey(KEYS.accounts, () => ({ next: clone(list), result: list }));
}

export async function getTransactionMonths() {
  await ensureSeeded();
  const raw = await kv.get(KEYS.tx_months);
  return normalizeTxMonths(raw);
}

/** Возвращает операции конкретного месяца (YYYY-MM), новые сверху. */
export async function getTransactionsMonth(month) {
  const m = normalizeTransactionMonth(month);
  if (!m) return [];
  await ensureSeeded();
  const raw = await kv.get(txShardKey(m));
  return clone(sortTransactionsDesc(Array.isArray(raw) ? raw : []));
}

export async function getTransactionsForMonths(months) {
  await ensureSeeded();
  const list = Array.from(new Set((Array.isArray(months) ? months : []).map(normalizeTransactionMonth).filter(Boolean)));
  if (!list.length) return [];
  const keys = list.map(txShardKey);
  const buckets = [];
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100);
    const values = await kv.getMany(chunk);
    for (const value of values) buckets.push(value);
  }
  const all = [];
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) if (item && typeof item === 'object') all.push(item);
  }
  return clone(sortTransactionsDesc(all));
}

/** Текущий и предыдущий месяц: быстрый старт без чтения всей истории. */
export async function getRecentTransactions(todayStr) {
  const day = /^\d{4}-\d{2}-\d{2}/.test(String(todayStr || '')) ? String(todayStr) : new Date(Date.now() + MSK_OFFSET_MS).toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const prev = `${String(py).padStart(4, '0')}-${String(pm).padStart(2, '0')}`;
  return getTransactionsForMonths([month, prev]);
}

/** Все операции за все месяцы — для полного бэкапа/экспорта. */
export async function getAllTransactions() {
  const months = await getTransactionMonths();
  if (!months.length) {
    await ensureSeeded();
    return [];
  }
  return getTransactionsForMonths(months);
}

export async function getTransactionById(id, month) {
  const target = String(id == null ? '' : id);
  if (!target) return null;
  await ensureSeeded();
  const m = normalizeTransactionMonth(month);
  const months = m ? [m] : await getTransactionMonths();
  for (const mon of months) {
    const raw = await kv.get(txShardKey(mon));
    if (!Array.isArray(raw)) continue;
    const found = raw.find((t) => t && String(t.id) === target);
    if (found) return { transaction: clone(found), month: mon };
  }
  return null;
}

export async function addTransactionRecord(record) {
  if (!record || typeof record !== 'object' || !record.id) {
    throw new Error('Некорректная запись операции');
  }
  await ensureSeeded();
  const month = txMonthOf(record);
  const key = txShardKey(month);
  await mutateKey(key, (current) => {
    const existing = Array.isArray(current) ? current : [];
    if (existing.some((e) => e && String(e.id) === String(record.id))) {
      throw new Error('Операция с таким id уже существует');
    }
    return { next: sortTransactionsDesc([record, ...existing]), result: null };
  });
  const months = await getTransactionMonths();
  if (!months.includes(month)) {
    try {
      await mutateKey(KEYS.tx_months, (current) => {
        const next = normalizeTxMonths([month, ...normalizeTxMonths(current)]);
        return { next, result: null };
      });
    } catch (err) {
      // Индекс не обновился — убираем шард, чтобы операция не потерялась.
      try {
        await mutateKey(key, (current) => ({
          next: (Array.isArray(current) ? current : []).filter((e) => !e || String(e.id) !== String(record.id)),
          result: null,
        }));
      } catch (rollbackErr) {
        /* noop */
      }
      throw err;
    }
  }
  return { transaction: clone(record), month };
}

export async function removeTransactionRecord(id, month) {
  const target = String(id == null ? '' : id);
  if (!target) return null;
  await ensureSeeded();
  const found = await getTransactionById(target, month);
  if (!found) return null;
  const key = txShardKey(found.month);
  const removed = await mutateKey(key, (current) => {
    const list = Array.isArray(current) ? current : [];
    const hit = list.find((e) => e && String(e.id) === target) || null;
    if (!hit) return { result: null };
    return {
      next: list.filter((e) => !e || String(e.id) !== target),
      result: hit,
    };
  });
  if (!removed) return null;
  const rawLeft = await kv.get(key);
  if (!Array.isArray(rawLeft) || rawLeft.length === 0) {
    try {
      await mutateKey(KEYS.tx_months, (current) => ({
        next: normalizeTxMonths(current).filter((m) => m !== found.month),
        result: null,
      }));
      if (Array.isArray(rawLeft) && rawLeft.length === 0) await kv.delete(key);
    } catch (err) {
      /* индекс можно починить при следующем чтении; операция уже удалена */
    }
  }
  return { transaction: clone(removed), month: found.month };
}

/** Обновляет запись операции в её шарде (без изменения балансов/долга). */
export async function updateTransactionRecord(record, month) {
  if (!record || typeof record !== 'object' || !record.id) {
    throw new Error('Некорректная запись операции');
  }
  await ensureSeeded();
  const targetId = String(record.id);
  const found = await getTransactionById(targetId, normalizeTransactionMonth(month) || txMonthOf(record));
  if (!found) return null;
  const key = txShardKey(found.month);
  const updated = await mutateKey(key, (current) => {
    const list = Array.isArray(current) ? current : [];
    const idx = list.findIndex((e) => e && String(e.id) === targetId);
    if (idx < 0) return { result: null };
    const next = list.slice();
    next[idx] = record;
    return { next: sortTransactionsDesc(next), result: record };
  });
  if (!updated) return null;
  return { transaction: clone(updated), month: found.month };
}

/** Полная замена всех операций (импорт/откат): пересобирает шарды и индекс. */
export async function replaceAllTransactions(transactions) {
  await ensureSeeded();
  const list = Array.isArray(transactions) ? transactions.filter((t) => t && typeof t === 'object') : [];
  const oldMonths = await getTransactionMonths();
  for (const month of oldMonths) {
    await kv.delete(txShardKey(month));
  }
  await kv.delete(KEYS.transactions_legacy);

  const groups = new Map();
  for (const entry of list) {
    const month = txMonthOf(entry);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(entry);
  }
  const months = normalizeTxMonths(Array.from(groups.keys()));
  for (const month of months) {
    const items = sortTransactionsDesc(groups.get(month) || []);
    await mutateKey(txShardKey(month), () => ({ next: clone(items), result: null }));
  }
  await mutateKey(KEYS.tx_months, () => ({ next: months, result: null }));
  return list.length;
}

export { normalizeTransactionMonth, normalizeTxMonths, txMonthOf };

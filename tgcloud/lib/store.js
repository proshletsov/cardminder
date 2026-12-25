// Слой хранения CardMinder в Telegram Serverless KV.
// Карты: cardminder:cards
// Настройки: cardminder:settings
// История платежей — по месяцам: cardminder:history_index + cardminder:history:YYYY-MM
// История доходности: cardminder:savings_history
// Журнал отправленных уведомлений: cardminder:notification_log
// Все изменения — через compareAndSwap (mutateKey/mutateCards).

import { kv } from 'sdk';
import { DEFAULT_SETTINGS, SEED_CARDS } from './seed.js';
import { DEFAULT_OWNERS, normalizeOwners } from './owners.js';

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
};

function clone(value) {
  if (value === undefined || value === null) return value;
  return JSON.parse(JSON.stringify(value));
}

function historyBucketKey(month) {
  return KEYS.history_prefix + month;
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
    if (JSON.stringify(next) === JSON.stringify(current)) return result;
    const res = options
      ? await kv.compareAndSwap(key, current, next, options)
      : await kv.compareAndSwap(key, current, next);
    if (res.ok) return result;
    current = res.value === undefined ? null : res.value;
  }
  throw new Error('Не удалось сохранить изменения: конфликт одновременных запросов');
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

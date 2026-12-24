// Хранилище обезличенных Telegram-напоминаний по пользователям.
// Ключ пользователя: cardminder:reminders:<userId>, индекс: cardminder:reminders_index.
// В text всегда пишется только нейтральная строка — никаких имён карт/банков/сумм.

import { kv } from 'sdk';
import { mutateKey } from './store.js';

export const REMINDER_PREFIX = 'cardminder:reminders:';
export const REMINDER_INDEX_KEY = 'cardminder:reminders_index';
export const NEUTRAL_REMINDER_TEXT = 'CardMinder: приближается плановая дата платежа';
export const MAX_REMINDERS_PER_USER = 100;
export const REMINDER_HORIZON_MS = 400 * 24 * 60 * 60 * 1000;

export function reminderKey(userId) {
  return REMINDER_PREFIX + String(Number(userId));
}

export function normalizeReminderList(input, nowMs = Date.now()) {
  if (!Array.isArray(input)) return [];
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const seen = new Set();
  const out = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const at = Number(item.at);
    if (!Number.isFinite(at) || at <= 0) continue;
    // Прошлое отбрасываем (с допуском 60 с), далёкое будущее — тоже.
    if (at < now - 60 * 1000) continue;
    if (at > now + REMINDER_HORIZON_MS) continue;
    const rawId = item.id != null ? String(item.id) : '';
    const id = (rawId || `r-${Math.round(at)}`).slice(0, 64);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, at: Math.round(at), text: NEUTRAL_REMINDER_TEXT });
    if (out.length >= MAX_REMINDERS_PER_USER) break;
  }
  out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

async function readIndex() {
  let raw;
  try {
    raw = await kv.get(REMINDER_INDEX_KEY, { consistent: true });
  } catch (err) {
    raw = await kv.get(REMINDER_INDEX_KEY);
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((value) => Number(value))
    .filter((value) => Number.isSafeInteger(value) && value > 0);
}

async function addUserToIndex(userId) {
  const uid = Number(userId);
  await mutateKey(REMINDER_INDEX_KEY, (current) => {
    const list = Array.isArray(current)
      ? current.map(Number).filter((v) => Number.isSafeInteger(v) && v > 0)
      : [];
    if (list.includes(uid)) return { result: list };
    list.push(uid);
    list.sort((a, b) => a - b);
    return { next: list.slice(0, 10000), result: list };
  });
}

async function removeUserFromIndex(userId) {
  const uid = Number(userId);
  const current = await readIndex();
  if (!current.includes(uid)) return;
  await mutateKey(REMINDER_INDEX_KEY, (raw) => {
    const list = Array.isArray(raw)
      ? raw.map(Number).filter((v) => Number.isSafeInteger(v) && v > 0)
      : [];
    const next = list.filter((v) => v !== uid);
    return { next: next.length ? next : [], result: next };
  });
}

export async function listUserIds() {
  const list = await readIndex();
  return list.filter((v, i, arr) => arr.indexOf(v) === i);
}

export async function getUserReminders(userId) {
  const key = reminderKey(userId);
  let raw;
  try {
    raw = await kv.get(key, { consistent: true });
  } catch (err) {
    raw = await kv.get(key);
  }
  if (!raw || typeof raw !== 'object') return [];
  return Array.isArray(raw.reminders) ? raw.reminders : [];
}

export async function replaceUserReminders(userId, reminders) {
  const uid = Number(userId);
  if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error('Некорректный user id');
  const list = Array.isArray(reminders) ? reminders : [];
  if (!list.length) {
    await clearUserReminders(uid);
    return { userId: uid, count: 0, reminders: [] };
  }
  const record = {
    userId: uid,
    updated_at: new Date().toISOString(),
    reminders: list,
  };
  await mutateKey(reminderKey(uid), () => ({ next: record, result: record }));
  await addUserToIndex(uid);
  return { userId: uid, count: list.length, reminders: list };
}

export async function clearUserReminders(userId) {
  const uid = Number(userId);
  try {
    await kv.delete(reminderKey(uid));
  } catch (err) {
    /* ключа могло не быть */
  }
  await removeUserFromIndex(uid);
  return { userId: uid, count: 0, reminders: [] };
}

export async function saveUserReminderState(userId, reminders) {
  const uid = Number(userId);
  const list = Array.isArray(reminders) ? reminders : [];
  if (!list.length) {
    await clearUserReminders(uid);
    return;
  }
  const record = { userId: uid, updated_at: new Date().toISOString(), reminders: list };
  await mutateKey(reminderKey(uid), () => ({ next: record, result: record }));
}

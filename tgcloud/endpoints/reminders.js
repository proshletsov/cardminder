// POST /api/reminders — приём обезличенных напоминаний из Telegram Mini App/PWA.
// Принимает JSON (в т.ч. Content-Type: text/plain simple-request, body = JSON-строка):
//   { initData?, reminders: [{ id, at }], test? }
// Подпись initData проверяется HMAC-SHA256 на BOT_TOKEN (см. lib/initdata.js).
// Текст напоминаний всегда нейтральный — пользовательский текст игнорируется.

import { api, EndpointError } from 'sdk';
import { verifyTelegramInitData, timingSafeEqualHex } from '../lib/initdata.js';
import {
  normalizeReminderList,
  replaceUserReminders,
  NEUTRAL_REMINDER_TEXT,
} from '../lib/reminders-store.js';
import {
  BOT_TOKEN_HMAC,
  NOTIFY_TOKEN,
  MINI_APP_URL,
  INITDATA_MAX_AGE_SEC,
} from '../lib/config.js';

export function parseReminderInput(rawInput) {
  let payload = rawInput;
  if (typeof payload === 'string') {
    const text = payload.trim();
    if (!text) return {};
    try {
      payload = JSON.parse(text);
    } catch (err) {
      throw new EndpointError('Некорректный JSON в теле запроса', { code: 'BAD_JSON' });
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new EndpointError('Ожидается JSON-объект', { code: 'BAD_BODY' });
  }
  return payload;
}

function validUserId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

export function resolveReminderUserId(payload, ctx) {
  const rawToken = payload && payload.token != null ? String(payload.token) : '';
  if (!payload.initData && rawToken && NOTIFY_TOKEN && timingSafeEqualHex(rawToken, NOTIFY_TOKEN)) {
    const manualId = validUserId(payload.chat_id != null ? payload.chat_id : payload.user_id);
    if (manualId) return manualId;
    throw new EndpointError('Для ручного токена нужен chat_id', { code: 'BAD_CHAT_ID' });
  }
  if (payload.initData) {
    if (!BOT_TOKEN_HMAC) {
      // В окружении без BOT_TOKEN доверяем только платформенно-проверенному ctx.initData.
      const ctxId = validUserId(ctx?.initData?.user?.id);
      if (ctxId) return ctxId;
      throw new EndpointError('Проверка initData недоступна: не задан BOT_TOKEN', {
        code: 'INITDATA_UNAVAILABLE',
      });
    }
    const verified = verifyTelegramInitData(payload.initData, BOT_TOKEN_HMAC, {
      maxAgeSec: INITDATA_MAX_AGE_SEC,
    });
    if (!verified.ok) {
      throw new EndpointError('Подпись initData не прошла проверку: ' + verified.reason, {
        code: 'INITDATA_INVALID',
      });
    }
    return verified.userId;
  }
  const ctxId = validUserId(ctx?.initData?.user?.id);
  if (ctxId) return ctxId;
  throw new EndpointError('Нужен initData Telegram Mini App', { code: 'UNAUTHORIZED' });
}

export function reminderKeyboard() {
  if (!MINI_APP_URL) return { inline_keyboard: [] };
  return {
    inline_keyboard: [[{ text: '📱 Открыть CardMinder', web_app: { url: MINI_APP_URL } }]],
  };
}

export default async function (rawInput, ctx) {
  const payload = parseReminderInput(rawInput);
  const userId = resolveReminderUserId(payload, ctx);

  if (payload.test === true) {
    await api.sendMessage({
      chat_id: userId,
      text: NEUTRAL_REMINDER_TEXT,
      reply_markup: reminderKeyboard(),
    });
    return { ok: true, test: true, sent: 1, user_id: userId };
  }

  if (!Array.isArray(payload.reminders)) {
    throw new EndpointError('Поле reminders должно быть массивом', { code: 'BAD_REMINDERS' });
  }
  const normalized = normalizeReminderList(payload.reminders, Date.now());
  const res = await replaceUserReminders(userId, normalized);
  return { ok: true, count: res.count, user_id: userId };
}

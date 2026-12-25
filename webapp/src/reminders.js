// Обезличенные напоминания в Telegram.
// Клиент вычисляет только даты/время ближайших событий и отправляет их
// с подписанным initData; текст всегда нейтральный (без банков/карт/сумм).

import { getInitData } from './telegram.js';

export const TG_NOTIFY_KEY = 'cardminder_tg_notify';
export const REMINDER_TEXT = 'CardMinder: приближается плановая дата платежа';
export const REMINDER_ENDPOINT_FALLBACK = './api/reminders';

export function getNotifyPref() {
  try {
    return localStorage.getItem(TG_NOTIFY_KEY) === '1';
  } catch (err) {
    return false;
  }
}

export function setNotifyPref(enabled) {
  try {
    if (enabled) localStorage.setItem(TG_NOTIFY_KEY, '1');
    else localStorage.removeItem(TG_NOTIFY_KEY);
  } catch (err) {
    /* localStorage недоступен */
  }
}

export function getReminderEndpoint() {
  const configured =
    typeof window !== 'undefined' && typeof window.CARDMINDER_REMINDER_URL === 'string'
      ? window.CARDMINDER_REMINDER_URL.trim()
      : '';
  return configured || REMINDER_ENDPOINT_FALLBACK;
}

export function isReminderEndpointSameOrigin(endpoint) {
  try {
    if (typeof window === 'undefined' || !window.location) return false;
    return new URL(endpoint, window.location.href).origin === window.location.origin;
  } catch (err) {
    return false;
  }
}

function parseReminderAt(date, timeMsk) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!dateMatch) return NaN;
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(String(timeMsk || '10:00'));
  const hh = timeMatch ? timeMatch[1] : '10';
  const mm = timeMatch ? timeMatch[2] : '00';
  return Date.parse(`${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T${hh}:${mm}:00+03:00`);
}

/**
 * Строит нейтральный список { id, at, text } из таймлайна уведомлений.
 * Никакие названия/суммы/остатки в id или text не попадают.
 */
export function buildNeutralReminders(data, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const horizonMs = now + 120 * 24 * 60 * 60 * 1000;
  const timelines = data && data.notification_timelines;
  let events =
    timelines && Array.isArray(timelines.d90)
      ? timelines.d90
      : Array.isArray(data && data.notification_timeline)
        ? data.notification_timeline
        : [];
  const byId = new Map();
  const add = function (date, timeMsk) {
    const at = parseReminderAt(date, timeMsk);
    if (!Number.isFinite(at) || at <= now + 30 * 1000 || at > horizonMs) return;
    const id =
      'rem-' +
      String(date).replace(/-/g, '') +
      '-' +
      String(timeMsk || '10:00').replace(':', '');
    if (!byId.has(id)) byId.set(id, { id, at, text: REMINDER_TEXT });
  };

  if (Array.isArray(events)) {
    events.forEach(function (ev) {
      if (ev && ev.date) add(ev.date, ev.time_msk || '10:00');
    });
  }
  if (!byId.size) {
    // Фолбэк, если таймлайн ещё не пришёл: только даты дедлайнов, 10:00 МСК.
    const cards = Array.isArray(data && data.cards) ? data.cards : [];
    cards.forEach(function (card) {
      if (card && card.paused !== true && card.active && card.due_date_effective) {
        add(card.due_date_effective, '10:00');
      }
    });
  }
  // Даты подписок: только дата/время, без названий сервисов и сумм.
  const subscriptions = Array.isArray(data && data.subscriptions) ? data.subscriptions : [];
  subscriptions.forEach(function (sub) {
    if (!sub || sub.paused) return;
    const nextDate = String(sub.next_date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;
    const remindRaw = Number(sub.remind_days);
    const remindDays =
      Number.isInteger(remindRaw) && remindRaw >= 0 && remindRaw <= 365 ? remindRaw : 2;
    const p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(nextDate);
    const base = Date.UTC(Number(p[1]), Number(p[2]) - 1, Number(p[3])) - remindDays * 86400000;
    const notifyDate = new Date(base).toISOString().slice(0, 10);
    add(notifyDate, '10:00');
  });
  return Array.from(byId.values()).sort(function (a, b) {
    return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

export function buildReminderPayload(data, initData, nowMs = Date.now()) {
  return {
    initData: String(initData || ''),
    reminders: buildNeutralReminders(data, nowMs),
  };
}

export async function postReminders(payload, options = {}) {
  const endpoint = options.endpoint || getReminderEndpoint();
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  // На том же origin (Mini App на tgcloud) официальный Serverless.call сам
  // прикладывает Authorization: TMA и не требует CORS/preflight.
  const webApp =
    typeof window !== 'undefined' && window.Telegram && window.Telegram.WebApp;
  const useServerless =
    options.useServerless != null
      ? Boolean(options.useServerless)
      : Boolean(
          isReminderEndpointSameOrigin(endpoint) &&
            webApp &&
            webApp.Serverless &&
            typeof webApp.Serverless.call === 'function',
        );
  if (useServerless) {
    return new Promise(function (resolve, reject) {
      try {
        webApp.Serverless.call('reminders', payload || {}, function (err, result) {
          if (err) {
            reject(new Error(err.message || err.description || 'Ошибка эндпоинта'));
            return;
          }
          resolve(result);
        });
      } catch (err) {
        reject(err);
      }
    });
  }
  if (!fetchImpl) throw new Error('fetch недоступен');
  // Content-Type: text/plain — simple request без preflight OPTIONS.
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(payload || {}),
  });
  if (!res || !res.ok) {
    throw new Error('HTTP ' + (res ? res.status : '0'));
  }
  try {
    return await res.json();
  } catch (err) {
    return null;
  }
}

export async function sendTelegramReminders(options) {
  const initData = options && options.initData != null ? options.initData : '';
  if (!initData) return { skipped: true, reason: 'no_init_data' };
  if (!options.enabled) return { skipped: true, reason: 'disabled' };
  const payload = buildReminderPayload(options.data, initData, options.nowMs);
  return postReminders(payload, options);
}

export async function sendTestReminder(options) {
  const initData = options && options.initData != null ? options.initData : '';
  if (!initData) throw new Error('Откройте CardMinder внутри Telegram');
  return postReminders({ initData, test: true }, options);
}

let queueTimer = null;
let lastQueuedSignature = '';
let inFlight = false;

export function queueTelegramReminders(options) {
  if (!options || !options.enabled) return;
  const initData = getInitData(options.webApp);
  if (!initData) return;
  const reminders = buildNeutralReminders(options.data, options.nowMs);
  const signature = initData.slice(-16) + ':' + reminders.map((r) => r.id).join(',');
  if (signature === lastQueuedSignature && !queueTimer) return;
  lastQueuedSignature = signature;
  if (queueTimer) clearTimeout(queueTimer);
  queueTimer = setTimeout(function () {
    queueTimer = null;
    if (inFlight) return;
    inFlight = true;
    postReminders(
      { initData, reminders: buildNeutralReminders(options.data, options.nowMs) },
      options,
    )
      .catch(function (err) {
        lastQueuedSignature = '';
        options.onError && options.onError(err);
      })
      .finally(function () {
        inFlight = false;
      });
  }, options.delayMs == null ? 350 : Number(options.delayMs));
}

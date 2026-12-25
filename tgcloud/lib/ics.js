// Генерация iCalendar (.ics) для уведомлений CardMinder (все события — на дату).

import { addDays, formatDateRu } from './dates.js';
import { formatCurrencyAmount } from './format.js';

const KIND_LABELS = {
  payment: 'Платёж',
  subscription: 'Подписка',
  limit: 'Лимит',
  min_payment: 'Мин. платёж',
  report: 'Отчёт по доходности',
};

const KIND_ICONS = {
  payment: '💰',
  subscription: '🔁',
  limit: '💳',
  min_payment: '🧮',
  report: '📊',
};

export function isSubscriptionIcsEvent(ev) {
  return Boolean(ev && (ev.kind === 'subscription' || ev.subscription_id != null));
}

export function normalizeIcsScope(scope) {
  return scope === 'cards' || scope === 'subscriptions' ? scope : 'all';
}

export function filterIcsEvents(events, scope) {
  const list = Array.isArray(events) ? events : [];
  const normalized = normalizeIcsScope(scope);
  if (normalized === 'subscriptions') return list.filter(isSubscriptionIcsEvent);
  if (normalized === 'cards') return list.filter((ev) => !isSubscriptionIcsEvent(ev));
  return list.slice();
}

export function icsScopeCounts(events) {
  const list = Array.isArray(events) ? events : [];
  let subscriptions = 0;
  for (const ev of list) {
    if (isSubscriptionIcsEvent(ev)) subscriptions++;
  }
  return { all: list.length, cards: list.length - subscriptions, subscriptions };
}

export function icsCalendarName(scope) {
  const normalized = normalizeIcsScope(scope);
  if (normalized === 'cards') return 'CardMinder — карты';
  if (normalized === 'subscriptions') return 'CardMinder — подписки';
  return 'CardMinder — уведомления';
}

function escapeIcsText(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function foldLine(line) {
  const max = 73;
  if (line.length <= max) return line;
  const parts = [];
  let rest = line;
  while (rest.length > max) {
    parts.push(rest.slice(0, max));
    rest = rest.slice(max);
  }
  parts.push(rest);
  return parts.join('\r\n ');
}

function compactDate(dateStr) {
  return String(dateStr || '').replace(/-/g, '');
}

function compactUtcTrigger(dateStr, timeMsk) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!dm) return null;
  let hours = 10;
  let minutes = 0;
  const tm = /^(\d{1,2}):(\d{2})$/.exec(String(timeMsk || '10:00').trim());
  if (tm) {
    const h = Number(tm[1]);
    const m = Number(tm[2]);
    if (Number.isInteger(h) && h >= 0 && h <= 23 && Number.isInteger(m) && m >= 0 && m <= 59) {
      hours = h;
      minutes = m;
    }
  }
  // Время уведомления задано в МСК (UTC+3) → абсолютный UTC-триггер для iOS Календаря.
  const ms = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), hours - 3, minutes, 0);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const pad = function (n) {
    return String(n).padStart(2, '0');
  };
  return (
    String(d.getUTCFullYear()) +
    pad(d.getUTCMonth() + 1) +
    pad(d.getUTCDate()) +
    'T' +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes()) +
    '00Z'
  );
}

export function buildIcs(events, today, calendarName = 'CardMinder — уведомления') {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CardMinder//CardMinder//RU',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    'X-WR-TIMEZONE:Europe/Moscow',
  ];
  const list = Array.isArray(events) ? events : [];
  list.forEach((ev, idx) => {
    const dt = compactDate(ev.date);
    const nextDt = compactDate(addDays(ev.date, 1));
    const kindLabel = KIND_LABELS[ev.kind] || ev.kind || 'Уведомление';
    const icon = KIND_ICONS[ev.kind] || '🔔';
    const eventName = ev.card_name || ev.subscription_name || '';
    const isSubscription = isSubscriptionIcsEvent(ev);
    const summaryParts = [kindLabel];
    if (eventName) summaryParts.push(eventName);
    if (ev.amount != null) summaryParts.push(formatCurrencyAmount(ev.amount, ev.currency));
    const summary = `${icon} ${summaryParts.join(' · ')}`;
    const descParts = [ev.title || kindLabel];
    if (eventName) {
      descParts.push(
        `${isSubscription ? 'Подписка' : 'Карта'}: ${eventName}${ev.owner_label ? ' (' + ev.owner_label + ')' : ''}`,
      );
    }
    if (ev.amount != null) descParts.push(`Сумма: ${formatCurrencyAmount(ev.amount, ev.currency)}`);
    const dateLabel = ev.due_date || ev.next_date || '';
    if (dateLabel) descParts.push(`${isSubscription ? 'Дата' : 'Дедлайн'}: ${formatDateRu(dateLabel)}`);
    descParts.push(`Время уведомления: ${ev.time_msk || '10:00'} МСК`);
    const entityId = ev.card_id != null ? ev.card_id : ev.subscription_id != null ? 'sub-' + ev.subscription_id : 'all';
    const uid = `cardminder-${dt}-${ev.kind || 'event'}-${entityId}-${idx}@cardminder`;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${compactDate(today)}T000000Z`);
    lines.push(`DTSTART;VALUE=DATE:${dt}`);
    lines.push(`DTEND;VALUE=DATE:${nextDt}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
    lines.push('TRANSP:TRANSPARENT');
    const trigger = compactUtcTrigger(ev.date, ev.time_msk);
    if (trigger) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText('CardMinder: ' + summary)}`);
      lines.push(`TRIGGER;VALUE=DATE-TIME:${trigger}`);
      lines.push('END:VALARM');
    }
    lines.push('END:VEVENT');
  });
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

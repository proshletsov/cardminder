// Генерация iCalendar (.ics) для уведомлений CardMinder (все события — на дату).

import { addDays, formatDateRu } from './dates.js';
import { formatMoney } from './format.js';

const KIND_LABELS = {
  payment: 'Платёж',
  limit: 'Лимит',
  min_payment: 'Мин. платёж',
  report: 'Отчёт по доходности',
};

const KIND_ICONS = {
  payment: '💰',
  limit: '💳',
  min_payment: '🧮',
  report: '📊',
};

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

export function buildIcs(events, today, calendarName = 'CardMinder — уведомления') {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CardMinder//Telegram Serverless//RU',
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
    const summaryParts = [kindLabel];
    if (ev.card_name) summaryParts.push(ev.card_name);
    if (ev.amount != null) summaryParts.push(formatMoney(ev.amount));
    const summary = `${icon} ${summaryParts.join(' · ')}`;
    const descParts = [ev.title || kindLabel];
    if (ev.card_name) descParts.push(`Карта: ${ev.card_name}${ev.owner_label ? ' (' + ev.owner_label + ')' : ''}`);
    if (ev.amount != null) descParts.push(`Сумма: ${formatMoney(ev.amount)}`);
    if (ev.due_date) descParts.push(`Дедлайн: ${formatDateRu(ev.due_date)}`);
    descParts.push(`Время уведомления: ${ev.time_msk || '10:00'} МСК`);
    const uid = `cardminder-${dt}-${ev.kind || 'event'}-${ev.card_id != null ? ev.card_id : 'all'}-${idx}@cardminder`;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${compactDate(today)}T000000Z`);
    lines.push(`DTSTART;VALUE=DATE:${dt}`);
    lines.push(`DTEND;VALUE=DATE:${nextDt}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
    lines.push('TRANSP:TRANSPARENT');
    lines.push('END:VEVENT');
  });
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

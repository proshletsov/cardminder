// Тесты генерации .ics CardMinder: события, напоминания VALARM (iOS Календарь),
// время МСК → UTC, экранирование и перенос строк.
// Запуск: node scripts/test-ics.mjs

import assert from 'node:assert/strict';
import { buildIcs } from '../tgcloud/lib/ics.js';

let checks = 0;
function ok(cond, message) {
  assert.ok(cond, message);
  checks++;
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}

const events = [
  {
    date: '2026-12-25',
    kind: 'payment',
    card_name: 'Альфа Банк, карта; тест',
    owner_label: 'Я',
    title: 'Платёж\nперенос строки',
    amount: 15000,
    due_date: '2026-12-25',
    time_msk: '10:00',
  },
  {
    date: '2026-12-26',
    kind: 'limit',
    card_name: 'Т-Банк',
    title: 'Лимит',
    amount: 50000,
    time_msk: '09:00',
  },
  {
    date: '2026-12-27',
    kind: 'min_payment',
    card_name: 'Сбер',
    title: 'Мин. платёж',
    amount: 3000,
  },
  {
    date: '2026-12-28',
    kind: 'report',
    card_name: null,
    title: 'Отчёт по доходности',
    amount: null,
    time_msk: '12:00',
  },
];

const ics = buildIcs(events, '2026-12-23');

ok(ics.startsWith('BEGIN:VCALENDAR\r\n'), 'VCALENDAR начинается с CRLF');
ok(ics.endsWith('END:VCALENDAR\r\n'), 'VCALENDAR завершается CRLF');
ok(ics.includes('PRODID:-//CardMinder//CardMinder//RU'), 'PRODID CardMinder');
ok(ics.includes('X-WR-TIMEZONE:Europe/Moscow'), 'таймзона Europe/Moscow');
eq((ics.match(/BEGIN:VEVENT/g) || []).length, events.length, 'число VEVENT');
eq((ics.match(/END:VEVENT/g) || []).length, events.length, 'закрытые VEVENT');
eq((ics.match(/BEGIN:VALARM/g) || []).length, events.length, 'VALARM на каждое событие');
eq((ics.match(/END:VALARM/g) || []).length, events.length, 'закрытые VALARM');
eq((ics.match(/ACTION:DISPLAY/g) || []).length, events.length, 'ACTION:DISPLAY в каждом VALARM');

ok(ics.includes('DTSTART;VALUE=DATE:20261225'), 'DTSTART 25.12.2026');
ok(ics.includes('DTEND;VALUE=DATE:20261226'), 'DTEND 26.12.2026');
ok(ics.includes('TRIGGER;VALUE=DATE-TIME:20261225T070000Z'), '10:00 МСК = 07:00 UTC');
ok(ics.includes('TRIGGER;VALUE=DATE-TIME:20261226T060000Z'), '09:00 МСК = 06:00 UTC');
ok(ics.includes('TRIGGER;VALUE=DATE-TIME:20261227T070000Z'), 'без time_msk = 10:00 МСК (07:00 UTC)');
ok(ics.includes('TRIGGER;VALUE=DATE-TIME:20261228T090000Z'), '12:00 МСК = 09:00 UTC');

ok(ics.includes('Альфа Банк\\, карта\\; тест'), 'экранирование запятой и точки с запятой в SUMMARY');
ok(ics.includes('Платёж\\nперенос строки'), 'экранирование переноса строки');

// Перенос строк: каждая физическая строка ≤ 75 символов (RFC 5545).
const physical = ics.split('\r\n').filter((line) => line.length > 0);
ok(
  physical.every((line) => line.length <= 75),
  'все строки ICS не длиннее 75 символов',
);
ok(
  physical.some((line) => line.startsWith(' ')),
  'длинные строки сложены с ведущим пробелом',
);

// Нет событий — валидный пустой календарь.
const empty = buildIcs([], '2026-12-23');
ok(empty.includes('BEGIN:VCALENDAR') && empty.includes('END:VCALENDAR'), 'пустой календарь валиден');
eq((empty.match(/BEGIN:VEVENT/g) || []).length, 0, 'пустой календарь без событий');

console.log(`ALL ICS TESTS PASSED (${checks} assertions)`);

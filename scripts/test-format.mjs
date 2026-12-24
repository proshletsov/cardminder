// Проверка хелперов форматирования/экранирования (src/format.js):
// — дедупликация с ядром tgcloud/lib (единый источник истины);
// — авто-экранирование h() и проход raw() (XSS-защита).
// Запуск: node scripts/test-format.mjs

import assert from 'node:assert/strict';

import {
  esc,
  round2,
  fmtMoney,
  parseDecimal,
  mskDateString,
  formatDateRu,
  formatMonthRu,
  formatDateTimeMsk,
  addDaysClient,
  daysBetweenClient,
  h,
  raw,
} from '../webapp/src/format.js';

import {
  escapeHtml,
  round2 as coreRound2,
  formatMoney as coreFormatMoney,
} from '../tgcloud/lib/format.js';
import {
  mskDateString as coreMskDateString,
  formatDateRu as coreFormatDateRu,
} from '../tgcloud/lib/dates.js';

let n = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  n++;
}
function eq(a, b, msg) {
  assert.equal(a, b, msg);
  n++;
}

// Дедупликация с ядром: алиасы должны совпадать по поведению.
eq(esc('<b>&"\''), escapeHtml('<b>&"\''), 'esc должен совпадать с escapeHtml');
eq(round2(2.675), coreRound2(2.675), 'round2 совпадает с ядром');
eq(fmtMoney(1234.5), coreFormatMoney(1234.5), 'fmtMoney совпадает с formatMoney ядра');
const TS = Date.parse('2026-03-05T00:00:00Z');
eq(
  mskDateString(TS),
  coreMskDateString(TS),
  'mskDateString совпадает с ядром',
);
eq(formatDateRu('2026-03-05'), coreFormatDateRu('2026-03-05'), 'formatDateRu совпадает с ядром');

// Экранирование.
eq(esc('<a b="c">&\'d'), '&lt;a b=&quot;c&quot;&gt;&amp;&#39;d', 'esc экранирует <>"&\'');

// h() авто-экранирует вставки.
eq(h`<b>${'<script>'}</b>`, '<b>&lt;script&gt;</b>', 'h экранирует вставку');
eq(h`${1}${2}`, '12', 'h приводит числа к строке');
eq(h`a${null}b${undefined}c`, 'abc', 'h: null/undefined → пусто');

// raw() пропускается без повторного экранирования.
eq(h`<div>${raw('<b>x</b>')}</div>`, '<div><b>x</b></div>', 'raw не экранируется повторно');
eq(
  h`<i>${raw('<u>y</u>')}${'<z>'}</i>`,
  '<i><u>y</u>&lt;z&gt;</i>',
  'raw + обычная вставка вместе',
);

// Числа/даты.
eq(fmtMoney(-1234.5), '−1 234,50 ₽', 'fmtMoney форматирует отрицательные');
eq(parseDecimal('1 234,5'), 1234.5, 'parseDecimal: пробелы и запятая');
ok(Number.isNaN(parseDecimal('')), 'parseDecimal пусто → NaN');
eq(formatMonthRu('2026-03'), 'Март 2026', 'formatMonthRu');
eq(addDaysClient('2026-02-28', 1), '2026-03-01', 'addDaysClient');
eq(daysBetweenClient('2026-01-01', '2026-01-05'), 4, 'daysBetweenClient');
eq(formatDateTimeMsk('2026-03-05T08:00:00Z'), '05.03.2026 11:00', 'formatDateTimeMsk (МСК)');

console.log(`ALL FORMAT TESTS PASSED (${n} assertions)`);

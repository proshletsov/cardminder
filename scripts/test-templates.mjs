// Unit-проверка поиска и чипов-фильтров шаблонов карт (webapp/src/constants.js).
// Запуск: node scripts/test-templates.mjs

import assert from 'node:assert/strict';

import {
  CARD_TEMPLATES,
  TEMPLATE_GROUPS,
  normalizeTemplateSearch,
  filterCardTemplates,
} from '../webapp/src/constants.js';

let n = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  n++;
}
function eq(actual, expected, msg) {
  assert.equal(actual, expected, `${msg}: expected ${expected}, got ${actual}`);
  n++;
}
function keys(query, group) {
  return filterCardTemplates(query, group).map((tpl) => tpl.key);
}
function hasKey(query, group, key) {
  ok(keys(query, group).includes(key), `поиск "${query}" (${group}) должен находить ${key}`);
}

// 20 обезличенных шаблонов с уникальными ключами и тегами.
ok(CARD_TEMPLATES.length >= 15, 'должно быть 15+ шаблонов');
eq(
  new Set(CARD_TEMPLATES.map((t) => t.key)).size,
  CARD_TEMPLATES.length,
  'ключи шаблонов уникальны',
);
for (const tpl of CARD_TEMPLATES) {
  ok(Boolean(tpl.label && tpl.hint && tpl.card && tpl.card.type), `${tpl.key}: неполный шаблон`);
  ok(Array.isArray(tpl.tags) && tpl.tags.length > 0, `${tpl.key}: нет tags для поиска`);
}

// Нормализация запроса: регистр, ё → е, лишние пробелы.
eq(normalizeTemplateSearch('  СБЕР   Ёжик  '), 'сбер ежик', 'нормализация регистра/пробелов/ё');

// Примеры синонимов из задачи.
hasKey('альфа', 'all', 'alfa100');
hasKey('АЛЬФА', 'all', 'alfa100');
hasKey('сбер', 'all', 'sber120');
hasKey('тинькофф', 'all', 'tbank10');
hasKey('тинькофф', 'all', 'tbank25');
hasKey('гпб', 'all', 'gazprombank180');
hasKey('райф', 'all', 'raiffeisen110');
hasKey('мвидео', 'all', 'porublyu');
hasKey('эльдорадо', 'all', 'porublyu');
hasKey('вайлдберриз', 'all', 'wb');
hasKey('вайлдберриз', 'all', 'wb_sberfix');
hasKey('старый тариф', 'all', 'sberfix_old');
hasKey('  втб   110 ', 'all', 'vtb110');
hasKey('кубышка', 'all', 'kubyshka');
hasKey('озон', 'all', 'ozon_rassrochka');
hasKey('халва', 'all', 'halva');

// Поиск по описанию (hint), а не только по названию/тегам.
hasKey('6 платежей', 'all', 'ozon_rassrochka');
hasKey('25%', 'all', 'porublyu');

// Чипы-фильтры по типам карт.
eq(TEMPLATE_GROUPS.map((g) => g.key).join(','), 'all,credit,installment', 'состав групп фильтра');
const creditAllowed = new Set(['fixed_cycle', 'floating_grace', 'tranche_monthly']);
const installmentAllowed = new Set(['installment_schedule', 'end_of_month', 'end_of_month_offset']);

const allTemplates = filterCardTemplates('', 'all');
eq(allTemplates.length, CARD_TEMPLATES.length, 'группа Все возвращает все шаблоны');

const credit = filterCardTemplates('', 'credit');
ok(credit.length > 0, 'группа Кредитки не пуста');
ok(
  credit.every((tpl) => creditAllowed.has(tpl.card.type)),
  'Кредитки содержат только fixed_cycle/floating_grace/tranche_monthly',
);
hasKey('', 'credit', 'alfa100');
hasKey('', 'credit', 'vtb110');
hasKey('', 'credit', 'sber120');
hasKey('', 'credit', 'tbank10');
ok(!keys('', 'credit').includes('ozon_rassrochka'), 'Кредитки не содержат рассрочки');
ok(!keys('', 'credit').includes('porublyu'), 'Кредитки не содержат Порублю');
ok(!keys('', 'credit').includes('kubyshka'), 'Кредитки не содержат Кубышку');

const installment = filterCardTemplates('', 'installment');
ok(installment.length > 0, 'группа Рассрочки и BNPL не пуста');
ok(
  installment.every((tpl) => installmentAllowed.has(tpl.card.type)),
  'Рассрочки и BNPL содержат только installment_schedule/end_of_month/legacy offset',
);
hasKey('', 'installment', 'split');
hasKey('', 'installment', 'halva');
hasKey('', 'installment', 'ozon_rassrochka');
hasKey('', 'installment', 'porublyu');
hasKey('', 'installment', 'wb_sberfix');
ok(!keys('', 'installment').includes('alfa100'), 'Рассрочки не содержат Альфу');
ok(!keys('', 'installment').includes('sber120'), 'Рассрочки не содержат Сбер 120');

// Поиск и чип работают совместно (AND).
eq(keys('сбер', 'credit').join(','), 'sber120', 'сбер + Кредитки = только Сбер 120');
const sberInstallment = keys('сбер', 'installment');
ok(sberInstallment.includes('sberfix'), 'сбер + Рассрочки включает Сбер Фикс');
ok(sberInstallment.includes('sberfix_old'), 'сбер + Рассрочки включает Сбер Фикс (старый тариф)');
ok(sberInstallment.includes('wb_sberfix'), 'сбер + Рассрочки включает WB / Сбер Фикс');
ok(!sberInstallment.includes('sber120'), 'сбер + Рассрочки не включает Сбер 120');
eq(keys('тинькофф', 'credit').length, 2, 'тинькофф + Кредитки = Т-Банк Платинум и Кредитка');
ok(!keys('тинькофф', 'credit').includes('kubyshka'), 'Кубышка не попадает в Кредитки');
hasKey('вайлдберриз', 'installment', 'wb');
hasKey('вайлдберриз', 'installment', 'wb_sberfix');

// Нет совпадений — пустой список; неизвестная группа трактуется как «Все».
eq(
  filterCardTemplates('несуществующийбанк', 'all').length,
  0,
  'неизвестный запрос даёт пустой список',
);
eq(
  filterCardTemplates('', 'unknown-group').length,
  CARD_TEMPLATES.length,
  'неизвестная группа = Все',
);

console.log(`ALL TEMPLATE FILTER TESTS PASSED (${n} assertions)`);

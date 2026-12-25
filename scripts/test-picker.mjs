// Unit-тесты Smart Card Picker («Какой картой платить?») и «Цены пропуска грейса»:
// нормализация полей, calculateMissedGracePenalty (unfair/fair/фолбэк),
// rankCardsForPayment (лимит/вывод/заморозка/кассовый разрыв/сортировка/профит НС),
// и обратная совместимость enrichCard со старыми картами без новых полей.
// Запуск: node scripts/test-picker.mjs

import { register } from 'node:module';
import assert from 'node:assert/strict';

register('./mock-loader.mjs', import.meta.url);

const picker = await import('../tgcloud/lib/picker.js');
const cardsLib = await import('../tgcloud/lib/cards.js');
const { kv } = await import('./mock-sdk.mjs');
const {
  CASH_ALLOWANCE_LIMIT_PRESETS,
  CARD_TEMPLATES,
  SUBSCRIPTION_TEMPLATES,
} = await import('../webapp/src/constants.js');

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(actual, expected, `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}
function near(actual, expected, msg) {
  ok(Math.abs(Number(actual) - Number(expected)) < 0.01, `${msg}: expected ~${expected}, got ${actual}`);
  checks++;
}

const {
  normalizeInterestRate,
  normalizeGraceType,
  normalizeFrozen,
  calculateMissedGracePenalty,
  rankCardsForPayment,
  graceExtensionDueDate,
  calculateCarouselProfit,
  DEFAULT_INTEREST_RATE,
} = picker;

/* 1. Нормализация полей */
eq(normalizeInterestRate(undefined), 29.9, 'default rate');
eq(normalizeInterestRate(''), 29.9, 'empty rate → default');
eq(normalizeInterestRate('25,5'), 25.5, 'rate comma');
eq(normalizeInterestRate(0), 0, 'rate 0 preserved');
eq(normalizeInterestRate('abc'), 29.9, 'invalid rate → default');
eq(DEFAULT_INTEREST_RATE, 29.9, 'DEFAULT_INTEREST_RATE');
eq(normalizeGraceType('fair'), 'fair', 'grace fair');
eq(normalizeGraceType('unfair'), 'unfair', 'grace unfair');
eq(normalizeGraceType('xxx'), 'unfair', 'grace invalid → unfair');
eq(normalizeGraceType(undefined), 'unfair', 'grace undefined → unfair');
eq(normalizeFrozen(true), true, 'frozen true');
eq(normalizeFrozen('on'), true, 'frozen "on"');
eq(normalizeFrozen(1), true, 'frozen 1');
eq(normalizeFrozen(false), false, 'frozen false');
eq(normalizeFrozen(undefined), false, 'frozen undefined');

/* 2. calculateMissedGracePenalty */
// unfair с транзакциями: 1000 ₽ · 36.5%/год · 30 дней = 30.00
eq(
  calculateMissedGracePenalty(
    { grace_type: 'unfair', interest_rate_purchase: 36.5, due_date_effective: '2026-12-31' },
    [{ date: '2026-12-01', amount: 1000 }],
    '2026-12-25',
  ),
  30,
  'unfair with transactions',
);
// unfair без транзакций (фолбэк 35 дней): 100000 · 29.9%/год · 35 = 2867.12
near(
  calculateMissedGracePenalty(
    {
      type: 'fixed_cycle',
      grace_type: 'unfair',
      interest_rate_purchase: 29.9,
      last_statement_date: '2026-12-01',
      due_date_effective: '2027-01-05',
      statement_amount: 100000,
      debt: 100000,
    },
    null,
    '2026-12-25',
  ),
  2867.12,
  'unfair fallback (35d)',
);
// fair: 100000 · 36.5%/год · 30 = 3000.00
eq(
  calculateMissedGracePenalty(
    {
      type: 'fixed_cycle',
      grace_type: 'fair',
      interest_rate_purchase: 36.5,
      statement_amount: 100000,
      amount_due: 100000,
      debt: 100000,
    },
    null,
    '2026-12-25',
  ),
  3000,
  'fair 30d',
);

/* 3. rankCardsForPayment: ограничения */
function mkCard(id, o = {}) {
  return {
    id,
    name: 'Card ' + id,
    owner_label: 'Я',
    type: 'floating_grace',
    active: true,
    debt: 0,
    credit_limit: 0,
    pick_due_date: '2027-02-01',
    pick_free_days: 60,
    due_date_effective: null,
    amount_due: 0,
    cash_allowance_enabled: false,
    cash_allowance_remaining: 0,
    cash_allowance_limit: 0,
    cash_allowance: { allowed_channels: 'both' },
    is_frozen: false,
    ...o,
  };
}

const frozenRes = rankCardsForPayment([mkCard(1, { is_frozen: true })], {
  amount: 1000,
  opType: 'purchase',
  savingsBalance: 0,
  savingsRate: 0,
  today: '2026-12-25',
});
eq(frozenRes.eligible.length, 0, 'frozen → not eligible');
ok(frozenRes.ineligible.some((r) => /заморозке/.test(r.reason)), 'frozen reason');

const limitRes = rankCardsForPayment([mkCard(2, { credit_limit: 10000, debt: 8000 })], {
  amount: 3000,
  opType: 'purchase',
  savingsBalance: 1e9,
  savingsRate: 0,
  today: '2026-12-25',
});
eq(limitRes.eligible.length, 0, 'limit exceeded → not eligible');
ok(limitRes.ineligible.some((r) => /лимита/.test(r.reason)), 'limit reason');

const cashRes = rankCardsForPayment(
  [mkCard(3, { cash_allowance_enabled: true, cash_allowance_remaining: 500, cash_allowance: { allowed_channels: 'both' } })],
  { amount: 1000, opType: 'atm', savingsBalance: 1e9, savingsRate: 0, today: '2026-12-25' },
);
ok(cashRes.ineligible.some((r) => /превышен/.test(r.reason)), 'cash exceed reason');

const noCashRes = rankCardsForPayment([mkCard(4, { cash_allowance_enabled: false })], {
  amount: 1000,
  opType: 'transfer',
  savingsBalance: 1e9,
  savingsRate: 0,
  today: '2026-12-25',
});
ok(noCashRes.ineligible.some((r) => /платной/.test(r.reason)), 'no free cash reason');

const channelRes = rankCardsForPayment(
  [mkCard(5, { cash_allowance_enabled: true, cash_allowance_remaining: 99999, cash_allowance: { allowed_channels: 'atm' } })],
  { amount: 1000, opType: 'transfer', savingsBalance: 1e9, savingsRate: 0, today: '2026-12-25' },
);
ok(channelRes.ineligible.some((r) => /не действует/.test(r.reason)), 'channel reason');

/* 4. rankCardsForPayment: сортировка по free_days (без риска разрыва) */
const sortRes = rankCardsForPayment(
  [mkCard(6, { pick_free_days: 30 }), mkCard(7, { pick_free_days: 60 })],
  { amount: 1000, opType: 'purchase', savingsBalance: 1e9, savingsRate: 0, today: '2026-12-25' },
);
eq(sortRes.eligible[0].card.id, 7, 'sort by free_days desc');

/* 5. rankCardsForPayment: риск кассового разрыва на pick_due_date */
const obligation = mkCard(10, {
  name: 'Obligation',
  due_date_effective: '2027-02-15',
  amount_due: 90000,
  debt: 90000,
  pick_due_date: '2027-02-15',
  pick_free_days: 52,
});
const safe = mkCard(11, { name: 'Safe', pick_due_date: '2027-01-05', pick_free_days: 20, due_date_effective: '2027-01-05' });
const risky = mkCard(12, { name: 'Risky', pick_due_date: '2027-03-01', pick_free_days: 100, due_date_effective: '2027-03-01' });
const gapRes = rankCardsForPayment([obligation, safe, risky], {
  amount: 0,
  opType: 'purchase',
  savingsBalance: 50000,
  savingsRate: 0,
  today: '2026-12-25',
});
eq(gapRes.eligible[0].card.name, 'Safe', 'no-gap card ranks first');
const riskyEntry = gapRes.eligible.find((e) => e.card.id === 12);
ok(riskyEntry && riskyEntry.risk_gap === true, 'risky card flagged');
const safeEntry = gapRes.eligible.find((e) => e.card.id === 11);
ok(safeEntry && safeEntry.risk_gap === false, 'safe card not flagged');

/* 6. Профит на НС */
const profitRes = rankCardsForPayment([mkCard(8, { pick_free_days: 30 })], {
  amount: 10000,
  opType: 'purchase',
  savingsBalance: 1e9,
  savingsRate: 36.5,
  today: '2026-12-25',
});
near(profitRes.eligible[0].profit, 300, 'profit on savings account');

/* 7. enrichCard: обратная совместимость старых карт без новых полей */
const oldCard = {
  id: 1,
  type: 'floating_grace',
  name: 'Альфа',
  owner: 'me',
  debt: 50000,
  grace_days: 100,
  due_date: '2027-01-15',
};
// активный долг с действующим дедлайном → трата сегодня идёт в текущий цикл
const enriched = cardsLib.enrichCard(oldCard, '2026-12-25');
eq(enriched.interest_rate_purchase, 29.9, 'enrich default rate');
eq(enriched.grace_type, 'unfair', 'enrich default grace_type');
eq(enriched.is_frozen, false, 'enrich default is_frozen');
ok(enriched.grace_penalty > 0, 'enrich grace_penalty computed');
eq(enriched.pick_due_date, '2027-01-15', 'enrich pick_due_date = current deadline when debt active');
eq(enriched.pick_free_days, 21, 'enrich pick_free_days current cycle');

// без долга/даты — новый грейс-цикл от сегодня
const newCycleEnriched = cardsLib.enrichCard(
  { ...oldCard, debt: 0, due_date: null },
  '2026-12-25',
);
eq(newCycleEnriched.pick_due_date, '2027-04-04', 'enrich pick_due_date (100d from today)');
eq(newCycleEnriched.pick_free_days, 100, 'enrich pick_free_days (new cycle)');

// fair-грейс сохраняется при обогащении
const fairEnriched = cardsLib.enrichCard({ ...oldCard, grace_type: 'fair' }, '2026-12-25');
eq(fairEnriched.grace_type, 'fair', 'enrich preserves fair grace_type');

/* 8. computeSpendTodayPick (через enrichCard): реальные кейсы по типам правил */
// ВТБ floating_grace с активным долгом до 20.01.2027: новая трата 25.12.2026
// должна попасть в текущий открытый цикл → 20.01.2027 (26 дней), а не +110 дней.
const vtbActive = {
  id: 5,
  type: 'floating_grace',
  name: 'ВТБ *3754',
  owner: 'me',
  debt: 99261.64,
  grace_days: 110,
  grace_start_day: 1,
  due_date: '2027-01-20',
};
const vtbActivePick = cardsLib.enrichCard(vtbActive, '2026-12-25');
eq(vtbActivePick.pick_due_date, '2027-01-20', 'ВТБ active debt pick due');
eq(vtbActivePick.pick_free_days, 26, 'ВТБ active debt pick free days 26');

// ВТБ без долга / с просроченным дедлайном → новый цикл от today (1-е число + 110 дн.).
const vtbNewPick = cardsLib.enrichCard({ ...vtbActive, debt: 0, due_date: null }, '2026-12-25');
eq(vtbNewPick.pick_due_date, '2027-03-21', 'ВТБ no debt new cycle due');
eq(vtbNewPick.pick_free_days, 86, 'ВТБ no debt new cycle free days');
const vtbOverduePick = cardsLib.enrichCard(
  { ...vtbActive, due_date: '2026-12-01' },
  '2026-12-25',
);
eq(vtbOverduePick.pick_due_date, '2027-03-21', 'ВТБ overdue starts new cycle');

// Сбер tranche_grace с траншами 25.01 / 25.02 / 25.03: трата 25.12.2026
// попадает в декабрьский транш → 25.03.2027 (90 дней), а не 25.01.2027.
const sberTranche = {
  id: 6,
  type: 'tranche_grace',
  name: 'СберКарта 120 дней',
  owner: 'me',
  debt: 147116.22,
  tranches: [
    { date: '2027-01-25', amount: 36936.16 },
    { date: '2027-02-25', amount: 66558.35 },
    { date: '2027-03-25', amount: 43621.71 },
  ],
  min_payment_reminder_day: 27,
  min_payment_percent: 5,
  min_payment_min: 0,
};
const sberPick = cardsLib.enrichCard(sberTranche, '2026-12-25');
eq(sberPick.pick_due_date, '2027-03-25', 'Сбер tranche pick due 25.03.2027');
eq(sberPick.pick_free_days, 90, 'Сбер tranche pick free days 90');

// fixed_cycle: покупка 25.12.2026 при выписке 10-го и платеже 3-го → 03.02.2027 (40 дн.).
const fixedPick = cardsLib.enrichCard(
  {
    id: 7,
    type: 'fixed_cycle',
    name: 'Т-Банк Платинум',
    owner: 'me',
    debt: 100000,
    statement_day: 10,
    due_day: 3,
    next_due_date: '2027-02-03',
    statement_amount: 100000,
    current_amount: 0,
  },
  '2026-12-25',
);
eq(fixedPick.pick_due_date, '2027-02-03', 'fixed_cycle pick due');
eq(fixedPick.pick_free_days, 40, 'fixed_cycle pick free days');

// fixed_cycle с надбавкой циклов: 6 циклов → +5 месяцев к дате платежа.
const fixedCyclesPick = cardsLib.enrichCard(
  {
    id: 16,
    type: 'fixed_cycle',
    name: 'Газпром 180',
    owner: 'me',
    debt: 10000,
    statement_day: 10,
    due_day: 3,
    grace_cycles: 6,
  },
  '2026-12-22',
);
eq(fixedCyclesPick.pick_due_date, '2027-07-03', 'fixed_cycle grace cycles pick due');

// end_of_month / end_of_month_offset: действующий дедлайн и пересчёт просроченного.
const eomNow = cardsLib.enrichCard(
  {
    id: 3,
    type: 'end_of_month_offset',
    name: 'WB Кэш',
    owner: 'me',
    debt: 99999.45,
    offset_days: 1,
    due_date: '2026-12-30',
  },
  '2026-12-25',
);
eq(eomNow.pick_due_date, '2026-12-30', 'end_of_month current due');
eq(eomNow.pick_free_days, 5, 'end_of_month current free days');
const eomOverdue = cardsLib.enrichCard(
  {
    id: 17,
    type: 'end_of_month',
    name: 'WB Кошелёк',
    owner: 'me',
    debt: 5000,
    offset_days: 1,
    due_date: '2026-11-30',
  },
  '2026-12-25',
);
eq(eomOverdue.pick_due_date, '2026-12-30', 'end_of_month overdue rolls to next month');
const eomInclusive = cardsLib.enrichCard(
  {
    id: 18,
    type: 'end_of_month',
    name: 'WB Кэш',
    owner: 'me',
    debt: 10000,
    offset_days: 0,
  },
  '2026-12-25',
);
eq(eomInclusive.pick_due_date, '2026-12-31', 'end_of_month offset 0: due last day of month');
eq(eomInclusive.pick_free_days, 6, 'end_of_month offset 0 on 25.12.2026: 6 free days');

// kubyshka: активный долг → текущий дедлайн, без долга → +6 дней.
const kubActive = cardsLib.enrichCard(
  { id: 14, type: 'kubyshka', name: 'Кубышка', owner: 'father', debt: 25000, due_date: '2026-12-26', default_days: 6 },
  '2026-12-25',
);
eq(kubActive.pick_due_date, '2026-12-26', 'kubyshka active pick due');
const kubNew = cardsLib.enrichCard(
  { id: 18, type: 'kubyshka', name: 'Кубышка 2', owner: 'me', debt: 0, due_date: null, default_days: 6 },
  '2026-12-25',
);
eq(kubNew.pick_due_date, '2026-12-31', 'kubyshka no debt pick due +6');

/* 9. Т-Банк: лимиты вывода в грейс База/Pro/Premium и чипы */
eq(
  CASH_ALLOWANCE_LIMIT_PRESETS.map((p) => p.value + ':' + p.label).join('|'),
  '50000:50 000 ₽ (База)|100000:100 000 ₽ (Pro)|200000:200 000 ₽ (Premium)',
  'CASH_ALLOWANCE_LIMIT_PRESETS: значения и подписи чипов',
);
for (const key of ['tbank10', 'tbank25']) {
  const tpl = CARD_TEMPLATES.find((t) => t.key === key);
  ok(Boolean(tpl), `шаблон ${key} существует`);
  eq(tpl.card.cash_allowance.monthly_limit, 50000, `${key}: базовый лимит 50 000`);
  ok(
    tpl.hint.includes('Pro') && tpl.hint.includes('Premium') && tpl.hint.includes('200 000'),
    `${key}: подсказка про Pro/Premium`,
  );
}
for (const label of ['Т-Банк Pro', 'Т-Банк Premium']) {
  ok(
    SUBSCRIPTION_TEMPLATES.some((t) => t.label === label),
    `каталог подписок: есть ${label}`,
  );
}

function tbankCard(limit, extra = {}) {
  return {
    id: 20,
    type: 'fixed_cycle',
    name: 'Т-Банк',
    owner: 'me',
    debt: 0,
    statement_day: 10,
    due_day: 3,
    next_due_date: '2027-02-03',
    statement_amount: 0,
    current_amount: 0,
    cash_allowance: {
      monthly_limit: limit,
      reset_type: 'billing',
      allowed_channels: 'both',
      first_month_limit: null,
    },
    ...extra,
  };
}
const tbankBase = cardsLib.enrichCard(tbankCard(50000), '2026-12-25');
const tbankPro = cardsLib.enrichCard(tbankCard(100000), '2026-12-25');
const tbankPremium = cardsLib.enrichCard(tbankCard(200000), '2026-12-25');
eq(tbankBase.cash_allowance_limit, 50000, 'Т-Банк База limit 50k');
eq(tbankPro.cash_allowance_limit, 100000, 'Т-Банк Pro limit 100k');
eq(tbankPremium.cash_allowance_limit, 200000, 'Т-Банк Premium limit 200k');
eq(tbankPremium.cash_allowance_remaining, 200000, 'Т-Банк Premium remaining 200k');

const transfer80k = { amount: 80000, opType: 'transfer', savingsBalance: 1e9, savingsRate: 0, today: '2026-12-25' };
const rankBase80 = rankCardsForPayment([tbankBase], transfer80k);
eq(rankBase80.eligible.length, 0, 'База: перевод 80k не проходит лимит 50k');
ok(
  rankBase80.ineligible.some((r) => /Лимит вывода в грейс превышен/.test(r.reason)),
  'База: причина по лимиту вывода',
);
eq(rankCardsForPayment([tbankPro], transfer80k).eligible.length, 1, 'Pro: перевод 80k проходит 100k');
eq(rankCardsForPayment([tbankPremium], transfer80k).eligible.length, 1, 'Premium: перевод 80k проходит 200k');
const atm150k = { amount: 150000, opType: 'atm', savingsBalance: 1e9, savingsRate: 0, today: '2026-12-25' };
eq(rankCardsForPayment([tbankBase], atm150k).eligible.length, 0, 'База: наличные 150k не проходят');
eq(rankCardsForPayment([tbankPro], atm150k).eligible.length, 0, 'Pro: наличные 150k не проходят');
eq(rankCardsForPayment([tbankPremium], atm150k).eligible.length, 1, 'Premium: наличные 150k проходят');

const proUsed = cardsLib.enrichCard(
  tbankCard(100000, {
    cash_allowance_usage: {
      period_key: 'billing-2026-12-10',
      first_period_key: 'billing-2026-12-10',
      used: 60000,
    },
  }),
  '2026-12-25',
);
eq(proUsed.cash_allowance_remaining, 40000, 'Pro: остаток 40k после расхода 60k');
eq(
  rankCardsForPayment([proUsed], { ...transfer80k, amount: 40000 }).eligible.length,
  1,
  'Pro: перевод 40k в остаток проходит',
);
eq(
  rankCardsForPayment([proUsed], { ...transfer80k, amount: 50000 }).eligible.length,
  0,
  'Pro: перевод 50k сверх остатка не проходит',
);

/* 10. Платное продление грейса: поля модели и безопасные дефолты */
const extDefaults = cardsLib.enrichCard(oldCard, '2026-12-25');
eq(extDefaults.grace_extension_days, 0, 'grace_extension_days default 0');
eq(extDefaults.grace_extension_cost, null, 'grace_extension_cost default null');
eq(
  extDefaults.grace_penalty > 0 && extDefaults.pick_due_date === '2027-01-15',
  true,
  'продление не ломает базовый расчёт грейса',
);
const extCard = cardsLib.enrichCard(
  { ...oldCard, grace_extension_days: 40, grace_extension_cost: 1200 },
  '2026-12-25',
);
eq(extCard.grace_extension_days, 40, 'grace_extension_days preserved');
eq(extCard.grace_extension_cost, 1200, 'grace_extension_cost preserved');
eq(
  graceExtensionDueDate(extCard, '2027-01-15'),
  '2027-02-24',
  'graceExtensionDueDate: 15.01.2027 + 40 дн. = 24.02.2027',
);
eq(
  graceExtensionDueDate(extCard, '2027-02-23'),
  '2027-04-04',
  'graceExtensionDueDate: 23.02.2027 + 40 дн. = 04.04.2027',
);
eq(graceExtensionDueDate(extDefaults, '2027-01-15'), null, 'graceExtensionDueDate без продления → null');
eq(graceExtensionDueDate(extCard, null), null, 'graceExtensionDueDate без базовой даты → null');
const extBad = cardsLib.enrichCard(
  { ...oldCard, grace_extension_days: 'abc', grace_extension_cost: -5 },
  '2026-12-25',
);
eq(extBad.grace_extension_days, 0, 'grace_extension_days invalid → 0');
eq(extBad.grace_extension_cost, null, 'grace_extension_cost invalid → null');

kv._reset();
const savedExt = await cardsLib.saveCard({
  name: 'Альфа 60 → 100',
  owner: 'me',
  type: 'floating_grace',
  grace_days: 60,
  grace_extension_days: 40,
  grace_extension_cost: 1200,
});
eq(savedExt.card.grace_extension_days, 40, 'saveCard: grace_extension_days');
eq(savedExt.card.grace_extension_cost, 1200, 'saveCard: grace_extension_cost');
const savedDefaults = await cardsLib.saveCard({
  name: 'Без продления',
  owner: 'me',
  type: 'floating_grace',
  grace_days: 100,
});
eq(savedDefaults.card.grace_extension_days, 0, 'saveCard: grace_extension_days default 0');
eq(savedDefaults.card.grace_extension_cost, null, 'saveCard: grace_extension_cost default null');
const clearedExt = await cardsLib.saveCard({
  id: savedExt.card.id,
  grace_extension_days: '',
  grace_extension_cost: '',
});
eq(clearedExt.card.grace_extension_days, 0, 'saveCard: очистка grace_extension_days');
eq(clearedExt.card.grace_extension_cost, null, 'saveCard: очистка grace_extension_cost');

/* 11. Шаблоны WB Кэш / Сбер · Фикс: конец месяца включительно и лимиты вывода */
function templateByKey(key) {
  const tpl = CARD_TEMPLATES.find((t) => t.key === key);
  ok(Boolean(tpl), `шаблон ${key} существует`);
  return tpl;
}
const wbTpl = templateByKey('wb');
eq(wbTpl.card.type, 'end_of_month', 'WB Кэш: тип end_of_month');
eq(wbTpl.card.offset_days, 0, 'WB Кэш: offset_days 0');
eq(wbTpl.card.cash_allowance.monthly_limit, 100000, 'WB Кэш: лимит вывода 100 000 ₽/мес');
eq(wbTpl.card.cash_allowance.reset_type, 'calendar', 'WB Кэш: сброс лимита календарный месяц');

const sberFixTpl = templateByKey('sberfix');
eq(sberFixTpl.card.type, 'end_of_month', 'Сбер · Фикс: тип end_of_month');
eq(sberFixTpl.card.offset_days, 0, 'Сбер · Фикс: offset_days 0');
eq(sberFixTpl.card.cash_allowance.monthly_limit, 50000, 'Сбер · Фикс (новый): лимит 50 000 ₽/мес');
eq(sberFixTpl.card.cash_allowance.reset_type, 'calendar', 'Сбер · Фикс (новый): calendar');

const sberFixOldTpl = templateByKey('sberfix_old');
eq(sberFixOldTpl.label, 'Сбер · Фикс (старый тариф)', 'Сбер · Фикс (старый тариф): название');
eq(sberFixOldTpl.card.type, 'end_of_month', 'Сбер · Фикс (старый): тип end_of_month');
eq(sberFixOldTpl.card.offset_days, 0, 'Сбер · Фикс (старый): offset_days 0');
eq(sberFixOldTpl.card.cash_allowance.monthly_limit, 100000, 'Сбер · Фикс (старый): лимит 100 000 ₽/мес');
eq(sberFixOldTpl.card.cash_allowance.reset_type, 'calendar', 'Сбер · Фикс (старый): calendar');

const wbFromTpl = cardsLib.enrichCard(
  { id: 30, owner: 'me', debt: 15000, ...wbTpl.card },
  '2026-12-25',
);
eq(wbFromTpl.pick_due_date, '2026-12-31', 'WB Кэш из шаблона: дедлайн 31.12.2026');
eq(wbFromTpl.pick_free_days, 6, 'WB Кэш из шаблона: 6 дней');
eq(wbFromTpl.cash_allowance_limit, 100000, 'WB Кэш из шаблона: лимит в расчёте 100k');

const sberFixFromTpl = cardsLib.enrichCard(
  { id: 31, owner: 'me', debt: 15000, ...sberFixTpl.card },
  '2026-12-25',
);
eq(sberFixFromTpl.pick_due_date, '2026-12-31', 'Сбер · Фикс из шаблона: дедлайн 31.12.2026');
eq(sberFixFromTpl.pick_free_days, 6, 'Сбер · Фикс из шаблона: 6 дней');
eq(sberFixFromTpl.cash_allowance_limit, 50000, 'Сбер · Фикс из шаблона: лимит в расчёте 50k');

const sberFixOldFromTpl = cardsLib.enrichCard(
  { id: 32, owner: 'me', debt: 15000, ...sberFixOldTpl.card },
  '2026-12-25',
);
eq(sberFixOldFromTpl.pick_due_date, '2026-12-31', 'Сбер · Фикс (старый) из шаблона: дедлайн 31.12.2026');
eq(sberFixOldFromTpl.cash_allowance_limit, 100000, 'Сбер · Фикс (старый) из шаблона: лимит в расчёте 100k');

kv._reset();
const savedWbTpl = await cardsLib.saveCard({ ...wbTpl.card, owner: 'me', debt: 0 });
eq(savedWbTpl.card.offset_days, 0, 'saveCard: WB Кэш offset_days 0 сохраняется');
eq(savedWbTpl.card.cash_allowance.monthly_limit, 100000, 'saveCard: WB Кэш лимит 100k сохраняется');
const savedSberFixTpl = await cardsLib.saveCard({ ...sberFixTpl.card, owner: 'me', debt: 0 });
eq(savedSberFixTpl.card.offset_days, 0, 'saveCard: Сбер · Фикс offset_days 0 сохраняется');
eq(savedSberFixTpl.card.cash_allowance.monthly_limit, 50000, 'saveCard: Сбер · Фикс лимит 50k сохраняется');
const savedSberFixOldTpl = await cardsLib.saveCard({ ...sberFixOldTpl.card, owner: 'me', debt: 0 });
eq(savedSberFixOldTpl.card.offset_days, 0, 'saveCard: Сбер · Фикс (старый) offset_days 0 сохраняется');
eq(savedSberFixOldTpl.card.cash_allowance.monthly_limit, 100000, 'saveCard: Сбер · Фикс (старый) лимит 100k сохраняется');

// Пикер: перевод 80 000 ₽ — WB Кэш (100k) и Сбер · Фикс (старый, 100k) проходят,
// Сбер · Фикс (новый, 50k) уходит в «Не подходят» по лимиту вывода.
const wbPickCard = cardsLib.enrichCard(
  { id: 33, owner: 'me', debt: 1000, ...wbTpl.card },
  '2026-12-25',
);
const sberFixPickCard = cardsLib.enrichCard(
  { id: 34, owner: 'me', debt: 1000, ...sberFixTpl.card },
  '2026-12-25',
);
const sberFixOldPickCard = cardsLib.enrichCard(
  { id: 35, owner: 'me', debt: 1000, ...sberFixOldTpl.card },
  '2026-12-25',
);
const transfer80kNewTpl = rankCardsForPayment(
  [wbPickCard, sberFixPickCard, sberFixOldPickCard],
  { amount: 80000, opType: 'transfer', savingsBalance: 1e9, savingsRate: 0, today: '2026-12-25' },
);
eq(transfer80kNewTpl.eligible.length, 2, 'Пикер: WB Кэш и Сбер · Фикс (старый) проходят перевод 80k');
ok(
  transfer80kNewTpl.eligible.some((r) => r.card.name === 'WB Кэш') &&
    transfer80kNewTpl.eligible.some((r) => r.card.name === 'СберКарта Фикс (старый тариф)'),
  'Пикер: в подходящих именно WB Кэш и Сбер · Фикс (старый)',
);
ok(
  transfer80kNewTpl.eligible.every(
    (r) => r.due_date === '2026-12-31' && r.card.pick_due_date === '2026-12-31',
  ),
  'Пикер: у подходящих дедлайн 31.12.2026 (последний день месяца)',
);
eq(transfer80kNewTpl.ineligible.length, 1, 'Пикер: Сбер · Фикс (новый) в «Не подходят»');
eq(
  transfer80kNewTpl.ineligible[0].card.name,
  'СберКарта Фикс',
  'Пикер: в «Не подходят» именно Сбер · Фикс (новый)',
);
ok(
  /Лимит вывода в грейс превышен/.test(transfer80kNewTpl.ineligible[0].reason),
  'Пикер: причина отказа — лимит вывода 50k',
);

/* 12. calculateCarouselProfit — «Счётчик профита от кредитной карусели» */
const carouselCards = [
  { id: 1, active: true, debt: 100000, days_left: 30 },
  { id: 2, active: true, debt: 50000, days_left: 15 },
  { id: 3, active: true, debt: 20000, days_left: -3 },
  { id: 4, active: false, debt: 40000, days_left: 10 },
  { id: 5, active: true, debt: 0, days_left: 20 },
];
const carouselFull = calculateCarouselProfit(carouselCards, { balance: 500000, rate: 20 });
eq(carouselFull.total_grace_debt, 150000, 'карусель: долг в грейсе 150k (просрочка/неактивные/0 исключены)');
eq(carouselFull.working_amount, 150000, 'карусель: достаточно баланса НС — работает весь долг');
eq(carouselFull.monthly_profit, 2500, 'карусель: доход в месяц ~2 500 ₽');
near(carouselFull.until_due_profit, 2054.79, 'карусель: доход до дат погашения');
eq(carouselFull.rate, 20, 'карусель: ставка НС 20%');

const carouselPartial = calculateCarouselProfit(carouselCards, { balance: 30000, rate: 20 });
eq(carouselPartial.total_grace_debt, 150000, 'карусель partial: общий долг 150k');
eq(carouselPartial.working_amount, 30000, 'карусель partial: работает только остаток НС 30k');
eq(carouselPartial.monthly_profit, 500, 'карусель partial: доход в месяц ~500 ₽');
near(carouselPartial.until_due_profit, 410.96, 'карусель partial: until_due пропорционально доле 30/150');

const carouselTheoretical = calculateCarouselProfit(carouselCards, { balance: 0, rate: 12 });
eq(carouselTheoretical.working_amount, 150000, 'карусель: balance 0 — теоретический потенциал');
eq(carouselTheoretical.monthly_profit, 1500, 'карусель: теоретический доход в месяц');
near(carouselTheoretical.until_due_profit, 1232.88, 'карусель: теоретический доход до дат погашения');

const carouselZeroRate = calculateCarouselProfit(carouselCards, { balance: 50000, rate: 0 });
eq(carouselZeroRate.working_amount, 50000, 'карусель zero rate: working_amount остаётся');
eq(carouselZeroRate.monthly_profit, 0, 'карусель zero rate: monthly_profit 0');
eq(carouselZeroRate.until_due_profit, 0, 'карусель zero rate: until_due_profit 0');
eq(carouselZeroRate.rate, 0, 'карусель zero rate: rate 0');

const carouselNoDebt = calculateCarouselProfit([], { balance: 50000, rate: 20 });
eq(carouselNoDebt.total_grace_debt, 0, 'карусель без долга: total 0');
eq(carouselNoDebt.working_amount, 0, 'карусель без долга: working 0');
eq(carouselNoDebt.monthly_profit, 0, 'карусель без долга: monthly 0');
eq(carouselNoDebt.until_due_profit, 0, 'карусель без долга: until_due 0');

const carouselAllOverdue = calculateCarouselProfit(
  [{ active: true, debt: 50000, days_left: -1 }],
  { balance: 50000, rate: 20 },
);
eq(carouselAllOverdue.total_grace_debt, 0, 'карусель: просроченные карты не учитываются');

kv._reset();
const carouselState = await cardsLib.buildState();
ok(
  carouselState.carousel_profit &&
    typeof carouselState.carousel_profit === 'object' &&
    typeof carouselState.carousel_profit.monthly_profit === 'number' &&
    typeof carouselState.carousel_profit.until_due_profit === 'number',
  'buildState: carousel_profit передаётся в состояние',
);

/* 13. Подписки в пикере: уменьшение доступного лимита и риск кассового разрыва */
const subCard = mkCard(20, {
  name: 'Карта с подпиской',
  credit_limit: 100000,
  debt: 10000,
  pick_due_date: '2027-02-01',
  pick_free_days: 38,
  due_date_effective: '2027-02-01',
  amount_due: 10000,
});
const noSubLimit = rankCardsForPayment([subCard], {
  amount: 80000,
  opType: 'purchase',
  savingsBalance: 1e9,
  savingsRate: 0,
  today: '2026-12-25',
});
eq(noSubLimit.eligible.length, 1, 'без подписки лимита 90k хватает на покупку 80k');

const linkedSubLimit = rankCardsForPayment([subCard], {
  amount: 80000,
  opType: 'purchase',
  savingsBalance: 1e9,
  savingsRate: 0,
  today: '2026-12-25',
  subscriptions: [
    {
      id: 101,
      name: 'Привязанная подписка',
      amount: 20000,
      currency: 'RUB',
      period: 'monthly',
      next_date: '2027-01-15',
      card_id: '20',
    },
  ],
});
eq(linkedSubLimit.eligible.length, 0, 'привязанная подписка 20k уменьшает лимит до 70k');
ok(
  /Не хватает лимита/.test(linkedSubLimit.ineligible[0].reason) &&
    /70000/.test(linkedSubLimit.ineligible[0].reason),
  'причина отказа: доступно 70000 ₽',
);
const withSubEligibleSmall = rankCardsForPayment([subCard], {
  amount: 70000,
  opType: 'purchase',
  savingsBalance: 1e9,
  savingsRate: 0,
  today: '2026-12-25',
  subscriptions: [
    {
      id: 101,
      name: 'Привязанная подписка',
      amount: 20000,
      currency: 'RUB',
      period: 'monthly',
      next_date: '2027-01-15',
      card_id: '20',
    },
  ],
});
eq(withSubEligibleSmall.eligible.length, 1, 'покупка 70k ровно в доступный лимит проходит');

// Подписка к другой карте / после дедлайна не уменьшает лимит этой карты.
const otherSubLimit = rankCardsForPayment([subCard], {
  amount: 80000,
  opType: 'purchase',
  savingsBalance: 1e9,
  savingsRate: 0,
  today: '2026-12-25',
  subscriptions: [
    {
      id: 102,
      name: 'Чужая подписка',
      amount: 50000,
      currency: 'RUB',
      next_date: '2027-01-15',
      card_id: '99',
    },
    {
      id: 103,
      name: 'Поздняя подписка',
      amount: 50000,
      currency: 'RUB',
      next_date: '2027-03-15',
      card_id: '20',
    },
  ],
});
eq(otherSubLimit.eligible.length, 1, 'чужая/поздняя подписка не уменьшает лимит');

// Риск кассового разрыва на pick_due_date: неподписанная подписка до дедлайна.
const riskCandidate = mkCard(21, {
  name: 'Кандидат',
  pick_due_date: '2027-02-01',
  pick_free_days: 38,
  due_date_effective: '2027-02-01',
});
const riskObligation = mkCard(22, {
  name: 'Долг',
  due_date_effective: '2027-01-20',
  amount_due: 45000,
  debt: 45000,
  pick_due_date: '2027-01-20',
  pick_free_days: 26,
});
const noSubGap = rankCardsForPayment([riskCandidate, riskObligation], {
  amount: 0,
  opType: 'purchase',
  savingsBalance: 50000,
  savingsRate: 0,
  today: '2026-12-25',
});
eq(
  noSubGap.eligible.find((e) => e.card.id === 21).risk_gap,
  false,
  'без подписки риск-разрыва нет (45k ≤ 50k)',
);
const linkedGap = rankCardsForPayment([riskCandidate, riskObligation], {
  amount: 0,
  opType: 'purchase',
  savingsBalance: 50000,
  savingsRate: 0,
  today: '2026-12-25',
  subscriptions: [
    {
      id: 104,
      name: 'Подписка до дедлайна',
      amount: 10000,
      currency: 'RUB',
      next_date: '2027-01-10',
    },
  ],
});
eq(
  linkedGap.eligible.find((e) => e.card.id === 21).risk_gap,
  true,
  'подписка 10k создаёт риск-разрыв (45k + 10k > 50k)',
);

// Валютная подписка с курсом из настроек учитывается в лимите.
const usdSubLimit = rankCardsForPayment([subCard], {
  amount: 80000,
  opType: 'purchase',
  savingsBalance: 1e9,
  savingsRate: 0,
  today: '2026-12-25',
  settings: { usd_rate: 90 },
  subscriptions: [
    {
      id: 105,
      name: 'USD подписка',
      amount: 200,
      currency: 'USD',
      next_date: '2027-01-15',
      card_id: '20',
    },
  ],
});
// 200 USD × 90 = 18 000 ₽ → доступно 72 000 ₽ < 80 000 ₽.
eq(usdSubLimit.eligible.length, 0, 'USD-подписка по курсу 90 уменьшает лимит на 18k');

console.log(`ALL PICKER TESTS PASSED (${checks} assertions)`);

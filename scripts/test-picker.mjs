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
const enriched = cardsLib.enrichCard(oldCard, '2026-12-25');
eq(enriched.interest_rate_purchase, 29.9, 'enrich default rate');
eq(enriched.grace_type, 'unfair', 'enrich default grace_type');
eq(enriched.is_frozen, false, 'enrich default is_frozen');
ok(enriched.grace_penalty > 0, 'enrich grace_penalty computed');
eq(enriched.pick_due_date, '2027-04-04', 'enrich pick_due_date (100d from today)');
eq(enriched.pick_free_days, 100, 'enrich pick_free_days');

// fair-грейс сохраняется при обогащении
const fairEnriched = cardsLib.enrichCard({ ...oldCard, grace_type: 'fair' }, '2026-12-25');
eq(fairEnriched.grace_type, 'fair', 'enrich preserves fair grace_type');

console.log(`ALL PICKER TESTS PASSED (${checks} assertions)`);

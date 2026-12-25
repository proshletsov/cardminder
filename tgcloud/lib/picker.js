// Smart Card Picker («Какой картой платить?») и «Цена пропуска грейса».
// Чистые функции без sdk/config — импортируются и сервером (cards.js),
// и клиентом (main.js через esbuild), как dates.js/format.js/ics.js.

import { addDays, daysBetween } from './dates.js';
import { round2, normalizeCurrency } from './format.js';

export const DEFAULT_INTEREST_RATE = 29.9;
export const GRACE_TYPES = ['unfair', 'fair'];
export const PICKER_OPERATION_TYPES = ['purchase', 'transfer', 'atm'];

/** Годовая ставка на покупки в %, безопасный дефолт 29.9. */
export function normalizeInterestRate(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_INTEREST_RATE;
  const n = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 365) return DEFAULT_INTEREST_RATE;
  return Math.round(n * 10000) / 10000;
}

/** Тип грейса: 'unfair' (проценты с даты покупки) | 'fair' (на остаток выписки). */
export function normalizeGraceType(value) {
  return GRACE_TYPES.includes(value) ? value : 'unfair';
}

/** Флаг «карта на заморозке / идёт погашение грейса». */
export function normalizeFrozen(value) {
  return (
    value === true ||
    value === 'true' ||
    value === 'on' ||
    value === '1' ||
    value === 1
  );
}

function isPositiveDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Дата дедлайна после платного продления грейса (дни из grace_extension_days). */
export function graceExtensionDueDate(card, baseDue) {
  const days = Number(card && card.grace_extension_days);
  if (!Number.isFinite(days) || days <= 0) return null;
  if (!isPositiveDate(baseDue)) return null;
  return addDays(baseDue, Math.round(days));
}

function firstValidDate(...values) {
  for (const v of values) {
    if (isPositiveDate(v)) return v;
  }
  return null;
}

/** Усреднённый срок жизни долга: дни с начала расчётного периода до дедлайна, иначе 35. */
function averageDebtAgeDays(card, today) {
  let start = null;
  if (card.type === 'fixed_cycle' && isPositiveDate(card.last_statement_date)) {
    start = card.last_statement_date;
  } else if (card.type === 'floating_grace' && isPositiveDate(card.last_spend_date)) {
    start = card.last_spend_date;
  }
  const deadline = firstValidDate(card.due_date_effective, card.due_date, card.next_due_date);
  if (start && deadline) {
    const days = daysBetween(start, deadline);
    if (Number.isFinite(days) && days > 0 && days <= 3660) return days;
  }
  return 35;
}

function effectiveAmountForPenalty(card) {
  if (card.type === 'fixed_cycle' && Number(card.statement_amount) > 0.005) {
    return Number(card.statement_amount);
  }
  const amountDue = Number(card.amount_due);
  if (Number.isFinite(amountDue) && amountDue > 0.005) return amountDue;
  return Number(card.debt) || 0;
}

/**
 * «Цена пропуска грейса» — сколько процентов/потерь набежит при непогашении вовремя.
 * - unfair: проценты с даты каждой покупки текущего цикла до дедлайна
 *           (без списка транзакций — усреднённый срок жизни долга);
 * - fair: стоимость 30 дней просрочки на остаток выписки.
 */
export function calculateMissedGracePenalty(card, transactions, today) {
  const c = card || {};
  const rate = normalizeInterestRate(c.interest_rate_purchase);
  const dailyFactor = rate / 100 / 365;
  const deadline = firstValidDate(c.due_date_effective, c.due_date, c.next_due_date);

  if (normalizeGraceType(c.grace_type) === 'fair') {
    const statementDebt = round2(effectiveAmountForPenalty(c));
    return round2(statementDebt * dailyFactor * 30);
  }

  // unfair
  const txs = Array.isArray(transactions)
    ? transactions.filter(function (t) {
        const date = t && (t.date || t.tx_date);
        return t && Number(t.amount) > 0 && isPositiveDate(date);
      })
    : [];
  if (txs.length && deadline) {
    let total = 0;
    for (const tx of txs) {
      const days = daysBetween(tx.date || tx.tx_date, deadline);
      if (!Number.isFinite(days) || days < 0) continue;
      total += Number(tx.amount) * dailyFactor * days;
    }
    return round2(total);
  }

  const debt = effectiveAmountForPenalty(c);
  const days = averageDebtAgeDays(c, today);
  return round2(debt * dailyFactor * days);
}

/**
 * «Счётчик профита от кредитной карусели»: пассивный доход на накопительном счёте
 * за счёт беспроцентного периода по активным непросроченным картам.
 * cards — обогащённые карты (enrichCard): active, debt, days_left.
 * savings — { rate, balance } (если balance <= 0 — считаем теоретический потенциал).
 */
export function calculateCarouselProfit(cards, savings) {
  const list = Array.isArray(cards) ? cards : [];
  const s = savings && typeof savings === 'object' ? savings : {};
  const rawRate = Number(String(s.rate == null ? '' : s.rate).replace(',', '.'));
  const rate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 0;
  const rawBalance = Number(s.balance);
  const balance = Number.isFinite(rawBalance) && rawBalance > 0 ? rawBalance : 0;

  const activeCards = [];
  let total = 0;
  for (const card of list) {
    if (!card || typeof card !== 'object') continue;
    if (card.active === false) continue;
    const debt = Number(card.debt);
    if (!Number.isFinite(debt) || debt <= 0.005) continue;
    const daysRaw = Number(card.days_left);
    if (Number.isFinite(daysRaw) && daysRaw < 0) continue;
    const days = Number.isFinite(daysRaw) ? Math.max(0, daysRaw) : 0;
    activeCards.push({ debt, days });
    total += debt;
  }

  const totalGraceDebt = round2(total);
  const workingRaw = balance > 0 ? Math.min(total, balance) : total;
  const workingAmount = round2(workingRaw);
  const share = total > 0.005 ? workingRaw / total : 0;
  const monthlyProfit = Math.round((workingRaw * (rate / 100)) / 12);

  let untilDue = 0;
  if (rate > 0 && total > 0.005) {
    for (const item of activeCards) {
      const cardWorkingDebt = item.debt * share;
      untilDue += cardWorkingDebt * (rate / 100 / 365) * item.days;
    }
  }

  return {
    total_grace_debt: totalGraceDebt,
    working_amount: workingAmount,
    monthly_profit: monthlyProfit,
    until_due_profit: round2(untilDue),
    rate,
  };
}

function parsePositiveNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(String(value).replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizeSubscriptionCardId(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  return raw && raw.toLowerCase() !== 'null' ? raw : null;
}

function getCurrencyRate(source, currency) {
  if (!source || typeof source !== 'object') return null;
  const lower = currency.toLowerCase();
  for (const mapKey of [
    'currency_rates',
    'exchange_rates',
    'rates',
    'fx_rates',
    'currency_rates_rub',
  ]) {
    const map = source[mapKey];
    if (map && typeof map === 'object') {
      const rate = parsePositiveNumber(map[currency]) || parsePositiveNumber(map[lower]);
      if (rate) return rate;
    }
  }
  for (const key of [lower + '_rate', lower + '_rub', 'rate_' + lower, lower + '_to_rub']) {
    const rate = parsePositiveNumber(source[key]);
    if (rate) return rate;
  }
  for (const key of ['exchange_rate', 'fx_rate', 'currency_rate', 'rate_to_rub']) {
    const rate = parsePositiveNumber(source[key]);
    if (rate) return rate;
  }
  return null;
}

/**
 * Рублёвая сумма списания подписки.
 * RUB — точная сумма; USD/EUR — рублёвый эквивалент из подписки/карты/настроек
 * (`rub_amount`, `exchange_rate`, `usd_rate`, `currency_rates.USD` и т.п.).
 * Если курс/эквивалент не задан — возвращает null (валютное списание не искажает ₽-баланс).
 */
export function resolveSubscriptionRubAmount(subscription, options) {
  const sub = subscription && typeof subscription === 'object' ? subscription : {};
  const amount = Number(sub.amount);
  if (!Number.isFinite(amount) || amount < 0) return null;
  if (amount === 0) return 0;
  const currency = normalizeCurrency(sub.currency);
  if (currency === 'RUB') return round2(amount);

  for (const key of [
    'rub_amount',
    'amount_rub',
    'rub_equivalent',
    'amount_rub_equivalent',
    'amount_in_rub',
  ]) {
    const direct = parsePositiveNumber(sub[key]);
    if (direct) return round2(direct);
  }
  for (const key of ['exchange_rate', 'fx_rate', 'currency_rate', 'rate_to_rub']) {
    const rate = parsePositiveNumber(sub[key]);
    if (rate) return round2(amount * rate);
  }

  const opts = options && typeof options === 'object' ? options : {};
  const cards = Array.isArray(opts.cards) ? opts.cards : [];
  const cardId = normalizeSubscriptionCardId(sub.card_id);
  const linkedCard = cardId
    ? cards.find((card) => card && String(card.id) === cardId) || null
    : null;
  for (const source of [linkedCard, opts.settings, opts]) {
    const rate = getCurrencyRate(source, currency);
    if (rate) return round2(amount * rate);
  }
  return null;
}

/**
 * Предстоящие списания активных (не на паузе) подписок на их next_date в окне [fromDate, toDate].
 */
export function getUpcomingSubscriptionCharges(subscriptions, fromDate, toDate, options) {
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  if (!isPositiveDate(fromDate) || !isPositiveDate(toDate)) return [];
  const result = [];
  for (const sub of list) {
    if (!sub || typeof sub !== 'object' || sub.paused) continue;
    const date = String(sub.next_date || '');
    if (!isPositiveDate(date) || date < fromDate || date > toDate) continue;
    const currency = normalizeCurrency(sub.currency);
    const rubAmount = resolveSubscriptionRubAmount(sub, options);
    result.push({
      subscription: sub,
      subscription_id: Number(sub.id),
      subscription_name: String(sub.name || ''),
      date,
      amount: round2(sub.amount),
      currency,
      rub_amount: rubAmount,
      card_id: normalizeSubscriptionCardId(sub.card_id),
      owner: String(sub.owner || ''),
      owner_label: String(sub.owner_label || sub.owner || ''),
    });
  }
  return result;
}

/**
 * Ранжирование карт для оплаты сегодня на сумму amount типом opType.
 * cards — обогащённые карты (enrichCard): у каждой есть pick_due_date,
 * pick_free_days, credit_limit, debt, cash_allowance_* и is_frozen.
 * Возвращает { eligible[], ineligible[] } — eligible отсортированы:
 * сначала без риска кассового разрыва, внутри — по убыванию free_days.
 */
export function rankCardsForPayment(cards, opts) {
  const o = opts || {};
  const amount = Number(o.amount) || 0;
  const opType = PICKER_OPERATION_TYPES.includes(o.opType) ? o.opType : 'purchase';
  const savingsRate = Number(o.savingsRate) || 0;
  const savingsBalance = Number(o.savingsBalance) || 0;
  const today = String(o.today || '');
  const list = Array.isArray(cards) ? cards : [];
  const subscriptions = Array.isArray(o.subscriptions) ? o.subscriptions : [];
  const subOptions = {
    settings: o.settings && typeof o.settings === 'object' ? o.settings : o,
    cards: list,
  };
  const upcomingCharges = [];
  if (isPositiveDate(today) && list.length && subscriptions.length) {
    let maxDue = today;
    for (const item of list) {
      if (
        item &&
        isPositiveDate(item.pick_due_date) &&
        item.pick_due_date >= today &&
        item.pick_due_date > maxDue
      ) {
        maxDue = item.pick_due_date;
      }
    }
    upcomingCharges.push(
      ...getUpcomingSubscriptionCharges(subscriptions, today, maxDue, subOptions),
    );
  }
  const cardMap = new Map();
  for (const item of list) {
    if (item && item.id != null) cardMap.set(String(item.id), item);
  }

  const eligible = [];
  const ineligible = [];

  for (const card of list) {
    if (!card || typeof card !== 'object') continue;
    const freeDaysRaw = Number(card.pick_free_days);
    const freeDays = Number.isFinite(freeDaysRaw) ? freeDaysRaw : null;
    const dueDate = isPositiveDate(card.pick_due_date) ? card.pick_due_date : null;
    const debt = Number(card.debt) || 0;
    const limit = Number(card.credit_limit) || 0;
    const cardIdStr = String(card.id);
    const limitCutoff = dueDate || (isPositiveDate(today) ? today : '');
    const linkedUpcoming = upcomingCharges.filter(
      (charge) =>
        charge.card_id === cardIdStr &&
        Number.isFinite(charge.rub_amount) &&
        charge.rub_amount > 0 &&
        (!limitCutoff || charge.date <= limitCutoff),
    );
    const linkedUpcomingTotal = round2(
      linkedUpcoming.reduce((sum, charge) => sum + charge.rub_amount, 0),
    );
    const availableLimit = round2(Math.max(0, limit - debt - linkedUpcomingTotal));

    let reason = null;
    if (card.is_frozen === true) {
      reason = 'Карта на заморозке / погашение грейса';
    } else if (amount > 0 && limit > 0 && availableLimit < amount - 0.005) {
      reason = 'Не хватает лимита (доступно ' + availableLimit + ' ₽)';
    } else if (amount > 0 && opType !== 'purchase') {
      const enabled = Boolean(card.cash_allowance_enabled);
      const cfg = (card.cash_allowance && typeof card.cash_allowance === 'object'
        ? card.cash_allowance
        : {});
      const channels = cfg.allowed_channels || 'both';
      const remain = Number(card.cash_allowance_remaining);
      if (!enabled) {
        reason = 'Бесплатного вывода в грейс нет — операция будет платной';
      } else if (channels !== 'both' && channels !== opType) {
        reason = 'Лимит вывода не действует для этого канала';
      } else if (Number.isFinite(remain) && remain < amount - 0.005) {
        reason = 'Лимит вывода в грейс превышен (осталось ' + round2(remain) + ' ₽)';
      }
    }

    if (reason) {
      ineligible.push({ card: card, reason: reason });
      continue;
    }

    // Риск кассового разрыва на дату pick_due_date: обязательные платежи
    // по всем активным картам с дедлайном ≤ pick_due_date (+ новая сумма)
    // против баланса накопительного счёта.
    let riskGap = false;
    let gapDetail = '';
    if (dueDate) {
      let obligations = 0;
      for (const other of list) {
        if (
          other &&
          other.active &&
          isPositiveDate(other.due_date_effective) &&
          other.due_date_effective <= dueDate &&
          other.due_date_effective >= today
        ) {
          obligations += Number(other.amount_due) || 0;
        }
      }
      for (const charge of upcomingCharges) {
        if (
          !Number.isFinite(charge.rub_amount) ||
          charge.rub_amount <= 0 ||
          charge.date < today ||
          charge.date > dueDate
        ) {
          continue;
        }
        if (charge.card_id) {
          const linked = cardMap.get(charge.card_id);
          if (linked) {
            const linkedDue = isPositiveDate(linked.due_date_effective)
              ? linked.due_date_effective
              : isPositiveDate(linked.due_date)
                ? linked.due_date
                : null;
            if (
              linkedDue &&
              linkedDue >= today &&
              linkedDue <= dueDate &&
              charge.date <= linkedDue
            ) {
              obligations += charge.rub_amount;
            }
          } else {
            obligations += charge.rub_amount;
          }
        } else {
          obligations += charge.rub_amount;
        }
      }
      const need = round2(obligations + (amount > 0 ? amount : 0));
      if (need > savingsBalance + 0.005) {
        riskGap = true;
        gapDetail =
          'к ' +
          dueDate +
          ' обязательные платежи ~' +
          round2(need) +
          ' ₽ > баланс ' +
          round2(savingsBalance) +
          ' ₽';
      }
    }

    const profit =
      amount > 0 && savingsRate > 0 && freeDays !== null && freeDays > 0
        ? round2(amount * (savingsRate / 100 / 365) * freeDays)
        : 0;

    eligible.push({
      card: card,
      free_days: freeDays,
      due_date: dueDate,
      profit: profit,
      risk_gap: riskGap,
      gap_detail: gapDetail,
      available_limit: availableLimit,
      linked_subscriptions: linkedUpcomingTotal,
    });
  }

  eligible.sort(function (a, b) {
    const ra = a.risk_gap ? 1 : 0;
    const rb = b.risk_gap ? 1 : 0;
    if (ra !== rb) return ra - rb;
    const fa = a.free_days === null ? -1 : a.free_days;
    const fb = b.free_days === null ? -1 : b.free_days;
    if (fb !== fa) return fb - fa;
    return (Number(a.card.id) || 0) - (Number(b.card.id) || 0);
  });

  return {
    eligible: eligible,
    ineligible: ineligible,
    amount: round2(amount),
    opType: opType,
    savingsRate: savingsRate,
    savingsBalance: round2(savingsBalance),
  };
}

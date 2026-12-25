// Бизнес-логика CardMinder: 6 типов правил, расчёт дедлайнов, погашения,
// итоги по долгам и доходности, экспорт/импорт.

import { api, InputFile, EndpointError } from 'sdk';
import {
  OWNER_ID,
  CARD_TYPE_LABELS,
  MINI_APP_URL,
} from './config.js';
import {
  mskDateString,
  isValidDateOnly,
  daysBetween,
  addDays,
  computeFixedNextDue,
  nextFixedDueAfter,
  computeNextEndOfMonthDue,
  nextEndOfMonthDueAfter,
  actualBankDeadline,
  dayOfMonth,
  monthLength,
  isMonthlyReportDay,
  formatDateRu,
  parseDateOnly,
  dateOnly,
  addMonthsParts,
  daysInMonth,
} from './dates.js';
import {
  round2,
  escapeHtml,
  formatMoney,
  sanitizeText,
  normalizeCurrency,
  SUPPORTED_CURRENCIES,
  utf8Encode,
} from './format.js';
import {
  calculateMissedGracePenalty,
  calculateCarouselProfit,
  getUpcomingSubscriptionCharges,
  normalizeInterestRate,
  normalizeGraceType,
  normalizeFrozen,
} from './picker.js';
import {
  ensureSeeded,
  saveCards,
  mutateCards,
  saveSubscriptions,
  mutateSubscriptions,
  getSettings,
  mutateSettings,
  saveSettings,
  replaceHistory,
  appendHistory,
  getRecentHistory,
  getAllHistory,
  removeHistoryEntry,
  getSavingsHistory,
  mutateSavingsHistory,
  saveSavingsHistory,
  getNotificationLog,
  getOwners,
  saveOwners,
  getAccounts,
  saveAccounts,
  getRecentTransactions,
  getTransactionMonths,
  getAllTransactions,
  replaceAllTransactions,
  addTransactionRecord,
  removeTransactionRecord,
  getTransactionById,
} from './store.js';
import { DEFAULT_OWNERS, normalizeOwners, ownersToMap } from './owners.js';
import {
  normalizeAccountRecord,
  normalizeTransactionRecord,
  decorateAccount,
  createTransactionId,
  EXPENSE_CATEGORIES,
  MAX_TX_AMOUNT,
} from './money.js';
import { applyAccountTransaction } from './posting.js';

export const CARD_TYPES = [
  'fixed_cycle',
  'end_of_month_offset',
  'end_of_month',
  'floating_grace',
  'tranche_grace',
  'tranche_monthly',
  'kubyshka',
  'installment_schedule',
];
export const OWNER_KEYS = DEFAULT_OWNERS.map((o) => o.key);

const CASH_ALLOWANCE_CHANNELS = ['atm', 'transfer', 'both'];
const CASH_ALLOWANCE_RESET = ['calendar', 'billing'];
const CASH_OPERATION_TYPES = ['purchase', 'atm', 'transfer'];
export const SUBSCRIPTION_PERIODS = ['monthly', 'yearly', 'days'];
export const SUBSCRIPTION_REMIND_DEFAULT = 2;

function isEndOfMonthType(type) {
  return type === 'end_of_month_offset' || type === 'end_of_month';
}

function isTrancheType(type) {
  return type === 'tranche_grace' || type === 'tranche_monthly';
}

function addMonthsClampedDate(dateStr, months) {
  const p = parseDateOnly(dateStr);
  if (!p) return null;
  const t = addMonthsParts(p.y, p.m, Number(months) || 0);
  return dateOnly(t.y, t.m, clampMonthDay(t.y, t.m, p.d));
}

function normalizeGraceCycles(value, fallback = 1) {
  const n = parseIntInRange(value, 1, 240);
  if (n) return n;
  const fb = parseIntInRange(fallback, 1, 240);
  return fb || 1;
}

function normalizeExtraDays(value, fallback = 0) {
  const n = parseIntInRange(value, 0, 3650);
  if (n !== null) return n;
  const fb = parseIntInRange(fallback, 0, 3650);
  return fb || 0;
}

function normalizePercent(value, fallback = 5) {
  const raw = String(value == null || value === '' ? fallback : value)
    .replace(',', '.')
    .trim();
  if (raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 10000) / 10000;
}

/** Сдвиг дедлайна fixed_cycle на кол-во циклов / календарные месяцы / доп. дни. */
function fixedCycleGraceDue(baseDueDate, card) {
  if (!isValidDateOnly(baseDueDate)) return baseDueDate;
  const cycles = normalizeGraceCycles(card && card.grace_cycles, 1);
  const calMonths = normalizeExtraDays(card && card.grace_calendar_months, 0);
  const extraDays = normalizeExtraDays(card && card.extra_days, 0);
  const extraMonths = Math.max(0, cycles - 1) + Math.min(calMonths, 240);
  let due = baseDueDate;
  if (extraMonths > 0) due = addMonthsClampedDate(due, extraMonths);
  if (extraDays > 0) due = addDays(due, extraDays);
  return due;
}

function fixedCycleDueAfterStatement(statementDate, card) {
  const base = fixedDueAfterStatement(statementDate, Number(card && card.due_day) || 1);
  return fixedCycleGraceDue(base, card);
}

/** Дедлайн floating_grace: от даты покупки либо от grace_start_day (например 1-го числа месяца покупки). */
function floatingGraceDueFrom(spendDate, card) {
  const grace = Number(card && card.grace_days) || 100;
  const startDay = parseIntInRange(card && card.grace_start_day, 1, 31);
  const base = isValidDateOnly(spendDate) ? spendDate : mskDateString();
  if (!startDay) return addDays(base, grace);
  const p = parseDateOnly(base);
  if (!p) return addDays(base, grace);
  const start = dateOnly(p.y, p.m, clampMonthDay(p.y, p.m, startDay));
  return addDays(start, grace);
}

function monthlyTrancheDueDate(spendDate, card) {
  const base = isValidDateOnly(spendDate) ? spendDate : mskDateString();
  const swMonths = Math.max(0, Math.min(24, parseIntInRange(card && card.spend_window_months, 0, 24) || 0));
  const repMonths = Math.max(0, Math.min(120, parseIntInRange(card && card.repay_months, 0, 120) || 0));
  const swDays = Math.max(0, Math.min(365, parseIntInRange(card && card.spend_window_days, 0, 365) || 0));
  const repDays = Math.max(0, Math.min(3650, parseIntInRange(card && card.repay_days, 0, 3650) || 0));
  if (!swMonths && !repMonths && !swDays && !repDays) {
    return nextTrancheDefaultDate(base);
  }
  let due = base;
  if (swMonths) due = addMonthsClampedDate(due, swMonths);
  if (swDays) due = addDays(due, swDays);
  if (repMonths) due = addMonthsClampedDate(due, repMonths);
  if (repDays) due = addDays(due, repDays);
  return due;
}

function normalizeInstallmentRule(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'object' || Array.isArray(value)) return fallback;
  const base = fallback && typeof fallback === 'object' ? fallback : {};
  const rec = value;
  const has = (k) => Object.prototype.hasOwnProperty.call(rec, k);
  const rawInterval = has('interval') ? String(rec.interval ?? '').trim() : String(base.interval || '');
  const interval = rawInterval === 'monthly' || rawInterval === 'days14' ? rawInterval : '';
  if (!interval) return null;
  const count =
    parseIntInRange(has('count') ? rec.count : base.count ?? 6, 1, 60) || 6;
  const firstRaw = String(
    has('first_payment_percent')
      ? rec.first_payment_percent ?? ''
      : base.first_payment_percent ?? '',
  )
    .replace(',', '.')
    .trim();
  let firstPercent = 0;
  if (firstRaw !== '') {
    const p = Number(firstRaw);
    if (Number.isFinite(p) && p >= 0 && p <= 100) firstPercent = Math.round(p * 100) / 100;
  }
  const startRaw = has('start_date') ? String(rec.start_date ?? '').trim() : String(base.start_date || '').trim();
  const startDate = isValidDateOnly(startRaw) ? startRaw : '';
  const dueOffset =
    parseIntInRange(
      has('due_offset_days') ? rec.due_offset_days : base.due_offset_days ?? 0,
      0,
      365,
    ) || 0;
  return {
    interval,
    count,
    first_payment_percent: firstPercent,
    start_date: startDate,
    due_offset_days: dueOffset,
  };
}

function buildInstallmentSchedule(amount, rule, startDate) {
  const total = round2(amount);
  if (!rule || !rule.interval || total <= 0.005) return [];
  const count = Math.max(1, Math.min(60, Number(rule.count) || 6));
  const start = isValidDateOnly(startDate)
    ? startDate
    : isValidDateOnly(rule.start_date)
      ? rule.start_date
      : mskDateString();
  const firstPct = Math.max(0, Math.min(100, Number(rule.first_payment_percent) || 0));
  const amounts = [];
  if (count === 1) {
    amounts.push(total);
  } else if (firstPct > 0) {
    const first = round2((total * firstPct) / 100);
    const rest = round2(total - first);
    const each = round2(rest / (count - 1));
    amounts.push(first);
    let used = first;
    for (let i = 1; i < count - 1; i++) {
      amounts.push(each);
      used = round2(used + each);
    }
    amounts.push(round2(total - used));
  } else {
    const each = round2(total / count);
    let used = 0;
    for (let i = 0; i < count - 1; i++) {
      amounts.push(each);
      used = round2(used + each);
    }
    amounts.push(round2(total - used));
  }
  const offsetDays = Math.max(0, Number(rule.due_offset_days) || 0);
  const items = [];
  for (let i = 0; i < count; i++) {
    let date = rule.interval === 'monthly' ? addMonthsClampedDate(start, i) : addDays(start, i * 14);
    if (!date) continue;
    if (offsetDays > 0) date = addDays(date, offsetDays);
    if (amounts[i] > 0.005) items.push({ date, amount: round2(amounts[i]) });
  }
  return sortDated(items);
}

/* ---------------- Cash allowance ---------------- */

function cashAllowanceConfig(rawValue, fallback = null) {
  const rec =
    rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue) ? rawValue : {};
  const fallbackRec =
    fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {};
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  let monthly = 0;
  if (has(rec, 'monthly_limit')) {
    const raw = rec.monthly_limit;
    if (raw === null || raw === undefined || raw === '') monthly = 0;
    else {
      const parsed = parseAmount(raw);
      if (parsed === null) throw bad('Некорректный месячный лимит вывода в грейс', 'INVALID_CASH_LIMIT');
      monthly = parsed;
    }
  } else if (has(fallbackRec, 'monthly_limit')) {
    monthly = round2(Math.max(0, Number(fallbackRec.monthly_limit) || 0));
  }
  let resetType = has(rec, 'reset_type')
    ? String(rec.reset_type ?? '').trim()
    : String(fallbackRec.reset_type || 'calendar');
  if (!CASH_ALLOWANCE_RESET.includes(resetType)) {
    if (has(rec, 'reset_type')) throw bad('Некорректный тип сброса лимита вывода', 'INVALID_CASH_RESET');
    resetType = 'calendar';
  }
  let channels = has(rec, 'allowed_channels')
    ? String(rec.allowed_channels ?? '').trim()
    : String(fallbackRec.allowed_channels || 'both');
  if (!CASH_ALLOWANCE_CHANNELS.includes(channels)) {
    if (has(rec, 'allowed_channels')) {
      throw bad('Некорректные каналы вывода в грейс', 'INVALID_CASH_CHANNELS');
    }
    channels = 'both';
  }
  let firstMonth = null;
  if (has(rec, 'first_month_limit')) {
    const raw = rec.first_month_limit;
    if (raw === null || raw === undefined || raw === '') firstMonth = null;
    else {
      const parsed = parseAmount(raw);
      if (parsed === null) throw bad('Некорректный лимит первого месяца', 'INVALID_CASH_FIRST_LIMIT');
      firstMonth = parsed > 0 ? parsed : null;
    }
  } else if (fallbackRec.first_month_limit != null) {
    const parsed = Number(fallbackRec.first_month_limit);
    firstMonth = Number.isFinite(parsed) && parsed > 0 ? round2(parsed) : null;
  }
  return {
    monthly_limit: round2(monthly),
    reset_type: resetType,
    allowed_channels: channels,
    first_month_limit: firstMonth,
  };
}

function cashPeriodKey(card, today) {
  const cfg = cashAllowanceConfig(card && card.cash_allowance, null);
  if (cfg.reset_type === 'billing') {
    const p = parseDateOnly(today);
    if (p) {
      const day =
        parseIntInRange(card && card.statement_day, 1, 31) ||
        parseIntInRange(card && card.due_day, 1, 31) ||
        1;
      let y = p.y;
      let m = p.m;
      let start = statementDateInMonth(y, m, day);
      if (today < start) {
        const prev = addMonthsParts(y, m, -1);
        y = prev.y;
        m = prev.m;
        start = statementDateInMonth(y, m, day);
      }
      return 'billing-' + start;
    }
  }
  return String(today || mskDateString()).slice(0, 7);
}

function normalizeCashAllowanceUsage(rawValue, card, today) {
  const rec =
    rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue) ? rawValue : {};
  const period = cashPeriodKey(card, today);
  let firstPeriod =
    typeof rec.first_period_key === 'string' && rec.first_period_key
      ? rec.first_period_key
      : period;
  let periodKey = typeof rec.period_key === 'string' && rec.period_key ? rec.period_key : period;
  let used = Number(rec.used);
  if (!Number.isFinite(used) || used < 0) used = 0;
  if (periodKey !== period) {
    periodKey = period;
    used = 0;
  }
  if (!firstPeriod) firstPeriod = periodKey;
  return {
    period_key: periodKey,
    used: round2(used),
    first_period_key: firstPeriod,
  };
}

function cashAllowanceView(card, today) {
  const cfg = cashAllowanceConfig(card && card.cash_allowance, null);
  const usage = normalizeCashAllowanceUsage(card && card.cash_allowance_usage, card, today);
  const isFirst = usage.first_period_key === usage.period_key;
  const limit = isFirst && cfg.first_month_limit > 0 ? cfg.first_month_limit : cfg.monthly_limit;
  const enabled = limit > 0;
  const used = usage.used;
  const remaining = enabled ? round2(Math.max(0, limit - used)) : 0;
  return {
    config: cfg,
    usage,
    limit,
    used,
    remaining,
    exceeded: enabled && used > limit + 0.005,
    is_first_period: isFirst,
    enabled,
  };
}

let currentOwners = DEFAULT_OWNERS.slice();
let currentOwnerLabels = ownersToMap(currentOwners);

async function loadOwners() {
  const owners = await getOwners();
  currentOwners = Array.isArray(owners) && owners.length ? owners : DEFAULT_OWNERS.slice();
  currentOwnerLabels = ownersToMap(currentOwners);
  return currentOwners;
}

function defaultOwnerKey() {
  return currentOwners[0] ? currentOwners[0].key : 'me';
}

function bad(description, code) {
  return new EndpointError(description, { code });
}

// Наружу (UI/API) отдаём только признак наличия токена, не сам секрет.
function sanitizeSettingsForClient(settings) {
  const src =
    settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
  const out = { ...src };
  const token = typeof out.receipt_api_token === 'string' ? out.receipt_api_token.trim() : '';
  delete out.receipt_api_token;
  out.receipt_api_token_set = Boolean(token);
  const yandexToken =
    typeof out.yandex_backup_token === 'string' ? out.yandex_backup_token.trim() : '';
  delete out.yandex_backup_token;
  out.yandex_backup_token_set = Boolean(yandexToken);
  return out;
}

function cloneValue(value) {
  return JSON.parse(JSON.stringify(value));
}


function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function asRecord(input) {
  return input && typeof input === 'object' && !Array.isArray(input) ? input : {};
}

function parseAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const n = Number(String(value).replace(/\s+/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > MAX_TX_AMOUNT) return null;
  return round2(n);
}

function parseOptionalAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = parseAmount(value);
  if (n === null || n <= 0) return null;
  return n;
}

function parseIntInRange(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function normalizeReminderDays(value) {
  if (value === null || value === undefined || value === '') return null;
  let raw = value;
  if (typeof raw === 'string') raw = raw.split(/[,\s]+/).filter(Boolean);
  if (!Array.isArray(raw)) return null;
  const nums = raw
    .map((v) => Number(String(v).trim()))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 60);
  const unique = [...new Set(nums)].sort((a, b) => b - a);
  return unique.length ? unique : null;
}

function clampMonthDay(year, month, day) {
  return Math.min(Math.max(1, Number(day) || 1), daysInMonth(year, month));
}

function statementDateInMonth(year, month, statementDay) {
  return dateOnly(year, month, clampMonthDay(year, month, statementDay));
}

function previousFixedStatementDate(statementDay, today) {
  const p = parseDateOnly(today);
  if (!p) return null;
  let y = p.y;
  let m = p.m;
  let cand = statementDateInMonth(y, m, statementDay);
  if (cand >= today) {
    const prev = addMonthsParts(y, m, -1);
    y = prev.y;
    m = prev.m;
    cand = statementDateInMonth(y, m, statementDay);
  }
  return cand;
}

function latestFixedStatementDate(statementDay, today) {
  const p = parseDateOnly(today);
  if (!p) return null;
  let y = p.y;
  let m = p.m;
  let cand = statementDateInMonth(y, m, statementDay);
  if (cand > today) {
    const prev = addMonthsParts(y, m, -1);
    y = prev.y;
    m = prev.m;
    cand = statementDateInMonth(y, m, statementDay);
  }
  return cand;
}

function fixedDueAfterStatement(statementDate, dueDay) {
  const p = parseDateOnly(statementDate);
  if (!p) return null;
  const dueMonth = addMonthsParts(p.y, p.m, 1);
  return dateOnly(
    dueMonth.y,
    dueMonth.m,
    clampMonthDay(dueMonth.y, dueMonth.m, dueDay),
  );
}

function nextTrancheDefaultDate(today) {
  const p = parseDateOnly(today);
  if (!p) return today;
  let cand = statementDateInMonth(p.y, p.m, 25);
  if (cand < today) {
    const next = addMonthsParts(p.y, p.m, 1);
    cand = statementDateInMonth(next.y, next.m, 25);
  }
  return cand;
}

/** Автоматически формирует новую выписку по fixed_cycle в день выписки. */
export async function syncFixedCycleStatements(today = mskDateString()) {
  const events = [];
  const result = await mutateCards((cards) => {
    let changed = false;
    const nextCards = cards.map((card) => {
      if (!card || card.type !== 'fixed_cycle') return card;
      const next = { ...card };
      const debt0 = round2(card.debt);
      const stRaw = Number(card.statement_amount);
      const curRaw = Number(card.current_amount);
      let st = Number.isFinite(stRaw) ? round2(stRaw) : debt0;
      let cur = Number.isFinite(curRaw) ? round2(curRaw) : 0;
      if (Math.abs(round2(st + cur) - debt0) > 0.005) {
        st = debt0;
        cur = 0;
      }
      const statementDay = Number(card.statement_day) || 1;
      const dueDay = Number(card.due_day) || 1;
      let lastStm = isValidDateOnly(card.last_statement_date)
        ? card.last_statement_date
        : previousFixedStatementDate(statementDay, today);
      const latest = latestFixedStatementDate(statementDay, today);
      let dueDate = isValidDateOnly(card.next_due_date) ? card.next_due_date : null;
      if (latest && lastStm && latest > lastStm) {
        st = round2(st + cur);
        cur = 0;
        dueDate = fixedCycleDueAfterStatement(latest, card);
        lastStm = latest;
        events.push({
          card_id: card.id,
          card_name: card.name,
          statement_date: latest,
          statement_amount: st,
          due_date: dueDate,
        });
      }
      if (!dueDate) {
        dueDate = fixedCycleGraceDue(computeFixedNextDue(statementDay, dueDay, today), card);
      }
      next.statement_amount = st;
      next.current_amount = cur;
      next.debt = round2(st + cur);
      next.last_statement_date = lastStm;
      next.next_due_date = dueDate;
      if (JSON.stringify(next) !== JSON.stringify(card)) changed = true;
      return next;
    });
    if (!changed) return { result: { cards: nextCards, changed: false, events } };
    return { nextCards, result: { cards: nextCards, changed: true, events } };
  });
  return result;
}

function normalizeOwner(value) {
  const owner = String(value ?? '').trim();
  if (!Object.prototype.hasOwnProperty.call(currentOwnerLabels, owner)) {
    throw bad('Неизвестный владелец карты', 'INVALID_OWNER');
  }
  return owner;
}

function sortDated(items) {
  return (Array.isArray(items) ? items : [])
    .filter((x) => x && isValidDateOnly(x.date) && round2(x.amount) > 0)
    .map((x) => ({ date: x.date, amount: round2(x.amount) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function normalizeDatedItems(value) {
  if (!Array.isArray(value)) return [];
  return sortDated(
    value.map((row) => {
      const rec = asRecord(row);
      const amount = parseAmount(rec.amount);
      return { date: String(rec.date ?? '').trim(), amount: amount ?? 0 };
    }),
  );
}

function normalizeReminders(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((row) => {
      const rec = asRecord(row);
      const day = parseIntInRange(rec.day, 1, 31);
      if (!day) return null;
      return { day, amount: parseOptionalAmount(rec.amount) };
    })
    .filter(Boolean)
    .sort((a, b) => a.day - b.day);
}

/* ---------------- Расчёт дедлайнов и статусов ---------------- */

export function effectiveDueDate(card, today) {
  switch (card.type) {
    case 'fixed_cycle':
      if (isValidDateOnly(card.next_due_date)) return card.next_due_date;
      return fixedCycleGraceDue(
        computeFixedNextDue(card.statement_day || 1, card.due_day || 1, today),
        card,
      );
    case 'end_of_month_offset':
    case 'end_of_month':
      if (isValidDateOnly(card.due_date)) return card.due_date;
      return computeNextEndOfMonthDue(today, card.offset_days ?? 1);
    case 'floating_grace':
      return isValidDateOnly(card.due_date) ? card.due_date : null;
    case 'tranche_grace':
    case 'tranche_monthly': {
      const list = sortDated(card.tranches);
      return list.length ? list[0].date : null;
    }
    case 'kubyshka':
      return isValidDateOnly(card.due_date) ? card.due_date : null;
    case 'installment_schedule': {
      const list = sortDated(card.schedule);
      return list.length ? list[0].date : null;
    }
    default:
      return null;
  }
}

export function effectiveAmount(card) {
  const debt = round2(card.debt);
  if (debt <= 0.005) return 0;
  if (card.type === 'fixed_cycle') {
    const st = Number(card.statement_amount);
    if (Number.isFinite(st)) return round2(Math.max(0, st));
    return debt;
  }
  if (isTrancheType(card.type)) {
    const list = sortDated(card.tranches);
    if (list.length) return round2(list[0].amount);
  }
  if (card.type === 'installment_schedule') {
    const list = sortDated(card.schedule);
    if (list.length) return round2(list[0].amount);
  }
  return debt;
}

export function urgencyOf(active, daysLeft) {
  if (!active || daysLeft === null || daysLeft === undefined) return 'gray';
  if (daysLeft <= 2) return 'red';
  if (daysLeft <= 6) return 'yellow';
  return 'green';
}

/** Дни до дедлайна, в которые cron присылает напоминание о погашении. */
export function paymentReminderOffsets(card) {
  const custom = normalizeReminderDays(card.reminder_days);
  if (custom) return custom;
  if (card.type === 'kubyshka') return [1, 0];
  if (card.type === 'installment_schedule') return [2, 1, 0];
  return [3, 2, 1, 0];
}

/** Дедлайн новой траты по траншевому грейсу с явными траншами:
 *  день транша (обычно 25-е) через 3 месяца от ближайшей выписки. */
function trancheGraceSpendDueDate(card, today) {
  const p = parseDateOnly(today);
  if (!p) return nextTrancheDefaultDate(today);
  const list = sortDated(card.tranches);
  let trancheDay = 25;
  if (list.length) {
    const first = parseDateOnly(list[0].date);
    if (first) trancheDay = first.d;
  }
  let stmt = statementDateInMonth(p.y, p.m, trancheDay);
  if (stmt < today) {
    const next = addMonthsParts(p.y, p.m, 1);
    stmt = statementDateInMonth(next.y, next.m, trancheDay);
  }
  const repayMonths = parseIntInRange(card.repay_months, 0, 120);
  const months = repayMonths > 0 ? repayMonths : 3;
  return addMonthsClampedDate(stmt, months);
}

/** Дедлайн новой траты по плавающему грейсу: активный долг с действующим
 *  дедлайном → текущий открытый цикл, иначе новый цикл от сегодня. */
function floatingSpendDueDate(card, today) {
  const debt = round2(card.debt);
  const currentDue = effectiveDueDate(card, today);
  if (debt > 0.005 && currentDue && currentDue >= today) return currentDue;
  return floatingGraceDueFrom(today, card);
}

/** Дедлайн новой траты по фиксированному циклу: ближайшая выписка после today
 *  + due_day следующего месяца + надбавки грейса. */
function fixedCycleSpendDueDate(card, today) {
  const statementDay = Number(card.statement_day) || 1;
  const dueDay = Number(card.due_day) || 1;
  return fixedCycleGraceDue(computeFixedNextDue(statementDay, dueDay, today), card);
}

/** Дедлайн новой траты по концу месяца: действующий дедлайн, иначе следующий. */
function endOfMonthSpendDueDate(card, today) {
  const stored = isValidDateOnly(card.due_date) ? card.due_date : null;
  if (stored && stored >= today) return stored;
  return computeNextEndOfMonthDue(today, card.offset_days ?? 1);
}

/** Дедлайн новой траты по Кубышке: активный долг → его дедлайн, иначе +срок. */
function kubyshkaSpendDueDate(card, today) {
  const debt = round2(card.debt);
  const currentDue = effectiveDueDate(card, today);
  if (debt > 0.005 && currentDue && currentDue >= today) return currentDue;
  return addDays(today, Number(card.default_days) || 6);
}

/**
 * Дедлайн и число беспроцентных дней, если совершить трату сегодня.
 * Использует существующие хелперы расчёта дедлайнов (формулы не меняются).
 */
function computeSpendTodayPick(card, today) {
  let due = null;
  switch (card.type) {
    case 'floating_grace':
      due = floatingSpendDueDate(card, today);
      break;
    case 'tranche_monthly':
      due = monthlyTrancheDueDate(today, card);
      break;
    case 'tranche_grace':
      due = trancheGraceSpendDueDate(card, today);
      break;
    case 'kubyshka':
      due = kubyshkaSpendDueDate(card, today);
      break;
    case 'installment_schedule': {
      const list = sortDated(card.schedule).filter((s) => s.date >= today);
      due = list.length ? list[0].date : null;
      break;
    }
    case 'fixed_cycle':
      due = fixedCycleSpendDueDate(card, today);
      break;
    case 'end_of_month':
    case 'end_of_month_offset':
      due = endOfMonthSpendDueDate(card, today);
      break;
    default:
      due = effectiveDueDate(card, today);
      break;
  }
  if (!due) return { pick_due_date: null, pick_free_days: null };
  const freeDays = daysBetween(today, due);
  return {
    pick_due_date: due,
    pick_free_days: Number.isFinite(freeDays) && freeDays >= 0 ? freeDays : null,
  };
}

export function enrichCard(card, today) {
  const debt = round2(card.debt);
  const due = effectiveDueDate(card, today);
  const active = debt > 0.005 || (card.type === 'kubyshka' && Boolean(due));
  const daysLeft = due ? daysBetween(today, due) : null;
  const amountDue = effectiveAmount(card);
  const urgency = urgencyOf(active, daysLeft);

  let actualDue = null;
  if (isEndOfMonthType(card.type) && due) {
    actualDue = actualBankDeadline(due);
  }

  let statusText;
  if (!active) {
    if (card.type === 'floating_grace') statusText = 'Ожидает новой траты';
    else if (card.type === 'kubyshka') statusText = 'Не активна';
    else statusText = 'Нет долга';
  } else if (daysLeft === null) {
    statusText = 'Нет даты';
  } else if (daysLeft < 0) {
    statusText = `Просрочено на ${-daysLeft} дн.`;
  } else if (daysLeft === 0) {
    statusText = 'Дедлайн сегодня';
  } else {
    statusText = `Через ${daysLeft} дн.`;
  }

  let nextItems = null;
  if (isTrancheType(card.type)) nextItems = sortDated(card.tranches);
  if (card.type === 'installment_schedule') nextItems = sortDated(card.schedule);

  let scheduleTotal = null;
  let offSchedule = null;
  let offScheduleStored = 0;
  let offScheduleNote = '';
  let offScheduleExplained = false;
  if (card.type === 'installment_schedule') {
    scheduleTotal = round2(
      sortDated(card.schedule).reduce((sum, item) => sum + item.amount, 0),
    );
    offSchedule = round2(debt - scheduleTotal);
    offScheduleStored = round2(card.off_schedule_amount);
    offScheduleNote = String(card.off_schedule_note || '');
    offScheduleExplained =
      offScheduleStored > 0.005 && Math.abs(offScheduleStored - offSchedule) < 0.01;
  }

  let statementAmount = null;
  let currentAmount = null;
  if (card.type === 'fixed_cycle') {
    statementAmount = Number.isFinite(Number(card.statement_amount))
      ? round2(card.statement_amount)
      : debt;
    currentAmount = Number.isFinite(Number(card.current_amount))
      ? round2(card.current_amount)
      : 0;
  }

  let minPaymentPercent = null;
  let minPaymentMin = null;
  let minPaymentAmount = null;
  const hasMinPctConfig =
    card.min_payment_percent !== null &&
    card.min_payment_percent !== undefined &&
    card.min_payment_percent !== '' &&
    Number.isFinite(Number(card.min_payment_percent));
  const hasMinDayConfig =
    (card.type === 'floating_grace' ||
      card.type === 'fixed_cycle' ||
      isTrancheType(card.type)) &&
    (card.min_payment_day != null || card.min_payment_reminder_day != null);
  if (isTrancheType(card.type) || hasMinPctConfig || hasMinDayConfig) {
    const pctRaw = hasMinPctConfig ? Number(card.min_payment_percent) : 5;
    minPaymentPercent = Number.isFinite(pctRaw) && pctRaw >= 0 ? pctRaw : 5;
    minPaymentMin = round2(card.min_payment_min);
    if (!Number.isFinite(minPaymentMin) || minPaymentMin < 0) minPaymentMin = 0;
    minPaymentAmount =
      debt > 0.005
        ? round2(Math.max((debt * minPaymentPercent) / 100, minPaymentMin))
        : 0;
  }

  const creditLimit = round2(card.credit_limit);
  const creditUtilization =
    creditLimit > 0 && debt > 0 ? Math.round((debt / creditLimit) * 1000) / 10 : null;

  let limitReminders = card.limit_reminders;
  if (card.type === 'fixed_cycle') {
    const statementDay = Number(card.statement_day) || 1;
    const list = Array.isArray(card.limit_reminders) ? card.limit_reminders.slice() : [];
    if (!list.some((r) => r && Number(r.day) === statementDay)) {
      list.push({ day: statementDay, amount: null });
    }
    list.sort((a, b) => Number(a.day) - Number(b.day));
    limitReminders = list;
  }

  const cash = cashAllowanceView(card, today);

  const pick = computeSpendTodayPick(card, today);
  const gracePenalty =
    debt > 0.005
      ? calculateMissedGracePenalty({ ...card, due_date_effective: due }, null, today)
      : 0;

  return {
    ...card,
    interest_rate_purchase: normalizeInterestRate(card.interest_rate_purchase),
    grace_type: normalizeGraceType(card.grace_type),
    is_frozen: normalizeFrozen(card.is_frozen),
    grace_extension_days: normalizeExtraDays(card.grace_extension_days, 0),
    grace_extension_cost: parseOptionalAmount(card.grace_extension_cost),
    grace_penalty: round2(gracePenalty),
    pick_due_date: pick.pick_due_date,
    pick_free_days: pick.pick_free_days,
    cash_allowance: cash.config,
    cash_allowance_usage: cash.usage,
    cash_allowance_limit: cash.limit,
    cash_allowance_remaining: cash.remaining,
    cash_allowance_used: cash.used,
    cash_allowance_exceeded: cash.exceeded,
    cash_allowance_enabled: cash.enabled,
    cash_allowance_is_first_month: cash.is_first_period,
    limit_reminders: limitReminders,
    debt,
    active,
    due_date_effective: due,
    days_left: daysLeft,
    amount_due: amountDue,
    urgency,
    actual_due_date: actualDue,
    status_text: statusText,
    type_label: CARD_TYPE_LABELS[card.type] || card.type,
    owner_label: currentOwnerLabels[card.owner] || card.owner,
    next_items: nextItems,
    actual_due_date_label: actualDue ? formatDateRu(actualDue) : null,
    schedule_total: scheduleTotal,
    off_schedule: offSchedule,
    off_schedule_amount: offScheduleStored,
    off_schedule_note: offScheduleNote,
    off_schedule_explained: offScheduleExplained,
    statement_amount: statementAmount,
    current_amount: currentAmount,
    min_payment_percent: minPaymentPercent,
    min_payment_min: minPaymentMin,
    min_payment_amount: minPaymentAmount,
    credit_limit: creditLimit,
    credit_utilization: creditUtilization,
  };
}

export function sortCardsForUi(cards) {
  return cards.slice().sort((a, b) => {
    const aa = a.active ? 0 : 1;
    const bb = b.active ? 0 : 1;
    if (aa !== bb) return aa - bb;
    const ad = a.due_date_effective;
    const bd = b.due_date_effective;
    if (ad && bd && ad !== bd) return ad < bd ? -1 : 1;
    if (ad && !bd) return -1;
    if (!ad && bd) return 1;
    return Number(a.id) - Number(b.id);
  });
}

export function computeTotals(cards) {
  const byOwner = {};
  const counts = {};
  for (const owner of currentOwners) {
    if (owner && owner.key) {
      byOwner[owner.key] = 0;
      counts[owner.key] = 0;
    }
  }
  let total = 0;
  for (const card of cards) {
    const debt = round2(card.debt);
    if (debt > 0.005) {
      total += debt;
      if (byOwner[card.owner] === undefined) byOwner[card.owner] = 0;
      byOwner[card.owner] += debt;
      counts[card.owner] = (counts[card.owner] || 0) + 1;
    }
  }
  total = round2(total);
  for (const key of Object.keys(byOwner)) byOwner[key] = round2(byOwner[key]);
  return { total, by_owner: byOwner, active_counts: counts };
}

export function computeSavings(totalDebt, settings, today) {
  const rate = Number(settings?.rate);
  const safeRate = Number.isFinite(rate) && rate >= 0 ? rate : 0;
  const rawOverride = settings?.savings_override;
  const hasOverride =
    rawOverride !== null &&
    rawOverride !== undefined &&
    rawOverride !== '' &&
    Number.isFinite(Number(rawOverride)) &&
    Number(rawOverride) >= 0;
  const amount = round2(hasOverride ? Number(rawOverride) : totalDebt);
  const dim = monthLength(today);
  const dom = dayOfMonth(today);
  const daily = round2((amount * (safeRate / 100)) / 365);
  const monthly = round2(amount * (safeRate / 100) * (dim / 365));
  const accumulated = round2(amount * (safeRate / 100) * (dom / 365));
  return {
    rate: safeRate,
    savings_override: hasOverride ? amount : null,
    amount,
    balance: amount,
    days_in_month: dim,
    day_of_month: dom,
    daily,
    monthly,
    accumulated,
  };
}

export function isReportDay(today) {
  return isMonthlyReportDay(today);
}

/* ---------------- Календарь платежей по месяцам ---------------- */

export function buildPaymentCalendar(cards, today, monthsCount = 4) {
  const p = parseDateOnly(today);
  if (!p) return [];
  const months = [];
  const monthMap = new Map();
  for (let i = 0; i < monthsCount; i++) {
    const ym = addMonthsParts(p.y, p.m, i);
    const month = dateOnly(ym.y, ym.m, 1).slice(0, 7);
    const bucket = {
      month,
      total: 0,
      by_owner: Object.fromEntries(currentOwners.map((o) => [o.key, 0])),
      items: [],
    };
    months.push(bucket);
    monthMap.set(month, bucket);
  }
  const lastYm = addMonthsParts(p.y, p.m, monthsCount - 1);
  const horizonEnd = dateOnly(lastYm.y, lastYm.m, daysInMonth(lastYm.y, lastYm.m));

  const addItem = (date, card, amount) => {
    if (!date || date < today || date > horizonEnd) return;
    const bucket = monthMap.get(date.slice(0, 7));
    if (!bucket) return;
    const amt = round2(amount);
    if (amt <= 0) return;
    bucket.items.push({
      date,
      card_id: card.id,
      card_name: card.name,
      owner: card.owner,
      owner_label: card.owner_label,
      amount: amt,
    });
    bucket.total = round2(bucket.total + amt);
    if (bucket.by_owner[card.owner] === undefined) bucket.by_owner[card.owner] = 0;
    bucket.by_owner[card.owner] = round2(bucket.by_owner[card.owner] + amt);
  };

  for (const card of cards) {
    if (!card.active) continue;
    if (
      (card.type === 'installment_schedule' || isTrancheType(card.type)) &&
      Array.isArray(card.next_items)
    ) {
      for (const item of card.next_items) addItem(item.date, card, item.amount);
    } else if (card.type === 'fixed_cycle') {
      let due = effectiveDueDate(card, today);
      let guard = 0;
      while (due && due <= horizonEnd && guard < 24) {
        addItem(due, card, card.debt);
        const next = nextFixedDueAfter(due, card.due_day || 1, due);
        if (!next || next <= due) break;
        due = next;
        guard++;
      }
    } else if (isEndOfMonthType(card.type)) {
      let due = effectiveDueDate(card, today);
      let guard = 0;
      while (due && due <= horizonEnd && guard < 24) {
        addItem(due, card, card.debt);
        const next = nextEndOfMonthDueAfter(due, card.offset_days ?? 1, due);
        if (!next || next <= due) break;
        due = next;
        guard++;
      }
    } else {
      addItem(effectiveDueDate(card, today), card, card.amount_due);
    }
  }

  for (const bucket of months) {
    bucket.items.sort((a, b) =>
      a.date !== b.date ? (a.date < b.date ? -1 : 1) : Number(a.card_id) - Number(b.card_id),
    );
  }
  return months;
}

/* ---------------- Прогноз кассового разрыва на неделю ---------------- */

export function buildCashGapForecast(
  cards,
  today,
  savings,
  days = 7,
  subscriptions = [],
  options = {},
) {
  const cardList = Array.isArray(cards) ? cards : [];
  let subList = Array.isArray(subscriptions) ? subscriptions : [];
  let opts = options;
  if (subscriptions && !Array.isArray(subscriptions) && typeof subscriptions === 'object') {
    if (Array.isArray(subscriptions.subscriptions)) subList = subscriptions.subscriptions;
    if (!options || (typeof options === 'object' && !Object.keys(options).length)) {
      opts = subscriptions;
    }
  }
  const settings =
    opts && typeof opts === 'object' && opts.settings
      ? opts.settings
      : opts && typeof opts === 'object'
        ? opts
        : {};
  const to = addDays(today, days - 1);
  const calendar = buildPaymentCalendar(cardList, today, 2);
  const items = [];
  for (const month of calendar) {
    for (const item of month.items) {
      if (item.date >= today && item.date <= to) items.push(item);
    }
  }

  const cardMap = new Map();
  for (const card of cardList) {
    if (card && card.id != null) cardMap.set(String(card.id), card);
  }
  const charges = getUpcomingSubscriptionCharges(subList, today, to, {
    settings,
    cards: cardList,
  });
  let subscriptionsNeed = 0;
  for (const charge of charges) {
    if (!Number.isFinite(charge.rub_amount) || charge.rub_amount <= 0) continue;
    const linkedCard = charge.card_id ? cardMap.get(charge.card_id) : null;
    if (linkedCard) {
      const linkedDue = isValidDateOnly(linkedCard.due_date_effective)
        ? linkedCard.due_date_effective
        : isValidDateOnly(linkedCard.due_date)
          ? linkedCard.due_date
          : effectiveDueDate(linkedCard, today);
      // Привязанная подписка увеличивает долг карты и гасится к её дедлайну.
      if (!linkedDue || linkedDue < today || linkedDue > to || charge.date > linkedDue) {
        continue;
      }
      items.push({
        date: linkedDue,
        card_id: linkedCard.id,
        card_name: linkedCard.name,
        owner: linkedCard.owner,
        owner_label: linkedCard.owner_label,
        amount: charge.rub_amount,
        kind: 'subscription',
        subscription_id: charge.subscription_id,
        subscription_name: charge.subscription_name,
        linked_card: true,
      });
      subscriptionsNeed += charge.rub_amount;
    } else {
      // Без привязки к карте — прямой расход с накопительного счёта на дату списания.
      items.push({
        date: charge.date,
        card_id: null,
        card_name: charge.subscription_name,
        owner: charge.owner,
        owner_label: charge.owner_label,
        amount: charge.rub_amount,
        kind: 'subscription',
        subscription_id: charge.subscription_id,
        subscription_name: charge.subscription_name,
        linked_card: false,
      });
      subscriptionsNeed += charge.rub_amount;
    }
  }

  items.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const byCard = Number(a.card_id || 0) - Number(b.card_id || 0);
    if (byCard !== 0) return byCard;
    return Number(a.subscription_id || 0) - Number(b.subscription_id || 0);
  });
  const need = round2(items.reduce((sum, item) => sum + item.amount, 0));
  const income = round2(
    ((Number(savings.amount) || 0) * ((Number(savings.rate) || 0) / 100) * days) / 365,
  );
  const gap = round2(need - income);
  return {
    from: today,
    to,
    days,
    need,
    income,
    gap,
    covered: gap <= 0.005,
    subscriptions_need: round2(subscriptionsNeed),
    items,
  };
}

/* ---------------- Временная шкала уведомлений ---------------- */

const TIMELINE_KIND_ORDER = { payment: 0, subscription: 1, limit: 2, min_payment: 3, report: 4 };

function monthlyDates(today, day, horizonEnd, maxMonths = 6) {
  const p = parseDateOnly(today);
  if (!p) return [];
  const list = [];
  for (let i = 0; i < maxMonths; i++) {
    const ym = addMonthsParts(p.y, p.m, i);
    const d = Math.min(Math.max(1, Number(day) || 1), daysInMonth(ym.y, ym.m));
    const date = dateOnly(ym.y, ym.m, d);
    if (date > horizonEnd) break;
    if (date >= today) list.push(date);
  }
  return list;
}

/**
 * Все уведомления, которые пришлёт cron на ближайшие horizonDays дней
 * (включая сегодня), в виде отсортированной временной шкалы.
 */
export function buildNotificationTimeline(cards, today, horizonDays = 90, settings = {}, subscriptions = []) {
  const horizonEnd = addDays(today, horizonDays);
  const pToday = parseDateOnly(today);
  if (!pToday || !horizonEnd) return [];
  const events = [];
  const rawHour = Number(settings.notification_hour_msk);
  const notifyHour =
    Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : 10;
  const timeMsk = `${String(notifyHour).padStart(2, '0')}:00`;

  const addEvent = (date, kind, data) => {
    if (!date || date < today || date > horizonEnd) return;
    events.push({ date, kind, time_msk: timeMsk, ...data });
  };

  for (const card of cards) {
    // 1. Напоминания о погашении.
    if (card.active) {
      const offsets = paymentReminderOffsets(card);
      const dueItems = [];
      if (
        (card.type === 'installment_schedule' || isTrancheType(card.type)) &&
        Array.isArray(card.next_items) &&
        card.next_items.length
      ) {
        for (const item of card.next_items) {
          dueItems.push({ date: item.date, amount: round2(item.amount) });
        }
      } else if (card.type === 'fixed_cycle') {
        let due = effectiveDueDate(card, today);
        let guard = 0;
        while (due && due <= horizonEnd && guard < 36) {
          dueItems.push({ date: due, amount: round2(card.debt) });
          const next = nextFixedDueAfter(due, card.due_day || 1, due);
          if (!next || next <= due) break;
          due = next;
          guard++;
        }
      } else if (isEndOfMonthType(card.type)) {
        let due = effectiveDueDate(card, today);
        let guard = 0;
        while (due && due <= horizonEnd && guard < 36) {
          dueItems.push({ date: due, amount: round2(card.debt) });
          const next = nextEndOfMonthDueAfter(due, card.offset_days ?? 1, due);
          if (!next || next <= due) break;
          due = next;
          guard++;
        }
      } else {
        const due = effectiveDueDate(card, today);
        if (due) dueItems.push({ date: due, amount: round2(card.debt) });
      }

      for (const item of dueItems) {
        const baseData = {
          card_id: card.id,
          card_name: card.name,
          owner: card.owner,
          owner_label: card.owner_label,
          amount: item.amount,
          due_date: item.date,
        };
        if (item.date < today) {
          // Просроченные обычные карты получают напоминание каждый день.
          if (card.type !== 'kubyshka') {
            addEvent(today, 'payment', {
              ...baseData,
              tag: `pay:${card.id}:${today}`,
              title: `Просрочено на ${-daysBetween(today, item.date)} дн.: оплатить сегодня`,
            });
          }
          continue;
        }
        for (const offset of offsets) {
          const notifyDate = addDays(item.date, -offset);
          let title;
          if (card.type === 'kubyshka') {
            title =
              offset === 0
                ? 'Кубышка: день возврата'
                : 'Кубышка: напоминание за 1 день';
          } else if (offset === 0) {
            title = 'День платежа';
          } else {
            title = `Напоминание за ${offset} дн. до платежа`;
          }
          addEvent(notifyDate, 'payment', {
            ...baseData,
            tag: `pay:${card.id}:${notifyDate}`,
            title,
          });
        }
      }
    }

    // 2. Напоминания об обновлении лимитов / день выписки.
    if (card.type === 'fixed_cycle' && Array.isArray(card.limit_reminders)) {
      for (const reminder of card.limit_reminders) {
        const day = Number(reminder.day);
        if (!Number.isInteger(day) || day < 1 || day > 31) continue;
        const isStatement = day === Number(card.statement_day);
        for (const date of monthlyDates(today, day, horizonEnd)) {
          addEvent(date, 'limit', {
            card_id: card.id,
            card_name: card.name,
            owner: card.owner,
            owner_label: card.owner_label,
            tag: `limit:${card.id}:${date}:${day}`,
            title: isStatement
              ? 'День выписки: обновился лимит переводов'
              : `Напоминание о доп. лимите (${day}-е число)`,
            amount: reminder.amount != null ? round2(reminder.amount) : null,
            day,
          });
        }
      }
    }

    // 3. Минимальный платёж по траншевому/плавающему/фиксированному грейсу.
    const minPaymentDayRaw = Number(
      card.min_payment_reminder_day || card.min_payment_day || card.statement_day || 0,
    );
    if (
      (isTrancheType(card.type) || card.type === 'floating_grace' || card.type === 'fixed_cycle') &&
      card.active &&
      card.min_payment_amount != null &&
      Number.isFinite(minPaymentDayRaw) &&
      minPaymentDayRaw >= 1 &&
      minPaymentDayRaw <= 31
    ) {
      for (const date of monthlyDates(today, minPaymentDayRaw, horizonEnd)) {
        addEvent(date, 'min_payment', {
          card_id: card.id,
          card_name: card.name,
          owner: card.owner,
          owner_label: card.owner_label,
          tag: `minpay:${card.id}:${date}`,
          title: `Минимальный платёж (${card.min_payment_percent != null ? card.min_payment_percent : 5}%): ${card.min_payment_amount != null ? formatMoney(card.min_payment_amount) : ''}`,
          amount: card.min_payment_amount != null ? card.min_payment_amount : null,
        });
      }
    }
  }

  // 3b. Подписки: напоминание за remind_days до следующего списания/окончания триала.
  //     Долгосрочные (2031 и т.п.) не попадают в текущий горизонт, но сработают позже.
  for (const sub of Array.isArray(subscriptions) ? subscriptions : []) {
    if (!sub || sub.paused || !isValidDateOnly(sub.next_date)) continue;
    const remindRaw = Number(sub.remind_days);
    const remindDays =
      Number.isInteger(remindRaw) && remindRaw >= 0 && remindRaw <= 365
        ? remindRaw
        : SUBSCRIPTION_REMIND_DEFAULT;
    const period = SUBSCRIPTION_PERIODS.includes(sub.period) ? sub.period : 'monthly';
    const periodDays = period === 'days' ? parseIntInRange(sub.period_days, 1, 36500) : null;
    const occurrences = [];
    if (sub.is_trial) {
      if (sub.next_date >= today && sub.next_date <= horizonEnd) occurrences.push(sub.next_date);
    } else {
      let cursor = sub.next_date;
      let guard = 0;
      while (cursor && cursor <= horizonEnd && guard < 400) {
        if (cursor >= today) occurrences.push(cursor);
        const next = nextSubscriptionDate(cursor, period, periodDays);
        if (!next || next <= cursor) break;
        cursor = next;
        guard++;
      }
    }
    for (const occDate of occurrences) {
      let notifyDate = addDays(occDate, -remindDays);
      if (!notifyDate) continue;
      if (notifyDate < today && occDate >= today) notifyDate = today;
      if (notifyDate < today || notifyDate > horizonEnd) continue;
      addEvent(notifyDate, 'subscription', {
        subscription_id: sub.id,
        subscription_name: sub.name,
        owner: sub.owner || '',
        owner_label: sub.owner_label || '',
        tag: `sub:${sub.id}:${occDate}:${sub.is_trial ? 'trial' : 'paid'}`,
        title: sub.is_trial
          ? 'Окончание пробного периода подписки'
          : 'Списание за подписку',
        amount: round2(sub.amount),
        currency: normalizeCurrency(sub.currency),
        next_date: occDate,
      });
    }
  }

  // 4. Ежемесячный отчёт по доходности за 2 дня до конца месяца.
  if (settings.report_enabled !== false) {
    for (let i = 0; i < 24; i++) {
      const ym = addMonthsParts(pToday.y, pToday.m, i);
      const dim = daysInMonth(ym.y, ym.m);
      const reportDay = ym.m === 2 ? dim : dim - 2;
      const date = dateOnly(ym.y, ym.m, reportDay);
      if (date > horizonEnd) break;
      addEvent(date, 'report', {
        card_id: null,
        card_name: null,
        owner: null,
        owner_label: null,
        tag: `report:${date}`,
        title: 'Ежемесячный отчёт по доходности',
        amount: null,
      });
    }
  }

  events.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const ko = (TIMELINE_KIND_ORDER[a.kind] ?? 9) - (TIMELINE_KIND_ORDER[b.kind] ?? 9);
    if (ko !== 0) return ko;
    const aid = Number(a.card_id || a.subscription_id) || 0;
    const bid = Number(b.card_id || b.subscription_id) || 0;
    return aid - bid;
  });
  return events.slice(0, 500);
}

/* ---------------- Состояние для Mini App ---------------- */

export async function buildState() {
  const owners = await loadOwners();
  const today = mskDateString();
  const synced = await syncFixedCycleStatements(today);
  const seeded = await ensureSeeded();
  const {
    settings,
    savings_history: savingsHistory,
    subscriptions: rawSubscriptions,
    accounts: rawAccounts,
  } = seeded;
  const accounts = (Array.isArray(rawAccounts) ? rawAccounts : [])
    .filter((a) => a && typeof a === 'object')
    .map(decorateAccount);
  const primarySavings = accounts.find((a) => a.type === 'savings' && a.is_primary_savings) || null;
  const savingsSettings = primarySavings
    ? { ...settings, savings_override: round2(primarySavings.balance) }
    : settings;
  const cards = synced && Array.isArray(synced.cards) ? synced.cards : await ensureSeeded().then((s) => s.cards);
  const history = await getRecentHistory(60);
  const recentTransactions = await getRecentTransactions(today);
  const transactionMonths = await getTransactionMonths();
  const enriched = sortCardsForUi(cards.map((c) => enrichCard(c, today)));
  const subscriptions = (Array.isArray(rawSubscriptions) ? rawSubscriptions : [])
    .filter((s) => s && typeof s === 'object')
    .map((s) => enrichSubscription(s, today, enriched))
    .sort((a, b) => {
      if (a.next_date && b.next_date && a.next_date !== b.next_date) {
        return a.next_date < b.next_date ? -1 : 1;
      }
      if (a.next_date && !b.next_date) return -1;
      if (!a.next_date && b.next_date) return 1;
      return Number(a.id) - Number(b.id);
    });
  const subscriptionSummary = computeSubscriptionSummary(subscriptions);
  const totals = computeTotals(cards);
  const savings = computeSavings(totals.total, savingsSettings, today);
  const carouselProfit = calculateCarouselProfit(enriched, savings);
  const notificationTimelines = {
    d30: buildNotificationTimeline(enriched, today, 30, settings, subscriptions),
    d90: buildNotificationTimeline(enriched, today, 90, settings, subscriptions),
    d180: buildNotificationTimeline(enriched, today, 180, settings, subscriptions),
  };
  const notificationTimeline = notificationTimelines.d90;
  const paymentCalendar = buildPaymentCalendar(enriched, today, 4);
  const cashGapForecast = buildCashGapForecast(enriched, today, savings, 7, subscriptions, {
    settings,
  });
  const notificationLog = await getNotificationLog(80);
  const sortedSavingsHistory = (Array.isArray(savingsHistory) ? savingsHistory : [])
    .filter((h) => h && typeof h.month === 'string')
    .slice()
    .sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
  return {
    today,
    cards: enriched,
    subscriptions,
    subscription_summary: subscriptionSummary,
    settings: sanitizeSettingsForClient(settings),
    history: history.slice(0, 60),
    savings_history: sortedSavingsHistory,
    notification_timeline: notificationTimeline,
    notification_timelines: notificationTimelines,
    payment_calendar: paymentCalendar,
    cash_gap_forecast: cashGapForecast,
    notification_log: notificationLog,
    totals,
    savings,
    carousel_profit: carouselProfit,
    accounts,
    primary_savings_account_id: primarySavings ? primarySavings.id : null,
    transactions: recentTransactions,
    transactions_months: transactionMonths,
    owners: owners,
    card_types: CARD_TYPE_LABELS,
    mini_app_url: MINI_APP_URL,
    owner_id: OWNER_ID,
  };
}

/**
 * Записывает/обновляет снимок доходности за текущий месяц (YYYY-MM).
 * В отчётный день (за 2 дня до конца месяца; в феврале — последний день)
 * месяц фиксируется: его ставка и суммы больше не меняются при смене ставки.
 */
export async function recordSavingsMonth(state) {
  const today = String(state.today || mskDateString());
  const month = today.slice(0, 7);
  const final = isMonthlyReportDay(today);
  const s = state.savings;
  const nowIso = new Date().toISOString();
  return mutateSavingsHistory((history) => {
    const existing = history.find((h) => h && h.month === month);
    if (existing && existing.final === true) {
      return { result: existing };
    }
    const entry = {
      month,
      amount: round2(s.amount),
      rate: s.rate,
      days_in_month: s.days_in_month,
      day_of_month: s.day_of_month,
      daily: round2(s.daily),
      monthly: round2(s.monthly),
      accumulated: round2(s.accumulated),
      final,
      finalized_at: final ? nowIso : null,
      updated_at: nowIso,
    };
    const next = [entry, ...history.filter((h) => h && h.month !== month)]
      .sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0))
      .slice(0, 120);
    return { next, result: entry };
  });
}

/* ---------------- Создание / редактирование ---------------- */

export async function saveCard(rawInput) {
  await loadOwners();
  const input = asRecord(rawInput);
  const today = mskDateString();
  const inputId =
    input.id !== undefined && input.id !== null && input.id !== '' ? Number(input.id) : null;

  return mutateCards(async (cards) => {
    const existing = inputId ? cards.find((c) => Number(c.id) === inputId) : null;
    if (inputId && !existing) throw bad('Карта не найдена', 'NOT_FOUND');

    const type = String(input.type ?? existing?.type ?? '').trim();
    if (!CARD_TYPES.includes(type)) throw bad('Неизвестный тип карты', 'INVALID_TYPE');

    let name = existing?.name ?? '';
    if (hasOwn(input, 'name')) name = sanitizeText(String(input.name ?? '').trim(), 0).trim();
    if (!name) throw bad('Укажите название карты', 'INVALID_NAME');
    if (name.length > 120) throw bad('Название слишком длинное', 'INVALID_NAME');

    const owner = hasOwn(input, 'owner')
      ? normalizeOwner(input.owner)
      : existing?.owner ?? defaultOwnerKey();

    let debt = existing ? round2(existing.debt) : 0;
    if (hasOwn(input, 'debt')) {
      const parsed = parseAmount(input.debt);
      if (parsed === null) throw bad('Некорректная сумма долга', 'INVALID_AMOUNT');
      debt = parsed;
    }

    let creditLimit = round2(existing?.credit_limit);
    if (!Number.isFinite(creditLimit) || creditLimit < 0) creditLimit = 0;
    if (hasOwn(input, 'credit_limit')) {
      const rawLimit = input.credit_limit;
      if (rawLimit === null || rawLimit === undefined || rawLimit === '') {
        creditLimit = 0;
      } else {
        const parsedLimit = parseAmount(rawLimit);
        if (parsedLimit === null) throw bad('Некорректный кредитный лимит', 'INVALID_LIMIT');
        creditLimit = parsedLimit;
      }
    }

    const nextId = existing
      ? Number(existing.id)
      : cards.reduce((max, c) => Math.max(max, Number(c.id) || 0), 0) + 1;

    let graceExtensionDays = normalizeExtraDays(existing?.grace_extension_days, 0);
    if (hasOwn(input, 'grace_extension_days')) {
      const raw = input.grace_extension_days;
      if (raw === null || raw === undefined || String(raw).trim() === '') {
        graceExtensionDays = 0;
      } else {
        const parsed = parseIntInRange(raw, 0, 3650);
        if (parsed === null) throw bad('Продление грейса: 0–3650 дней', 'INVALID_DAYS');
        graceExtensionDays = parsed;
      }
    }
    let graceExtensionCost = parseOptionalAmount(existing?.grace_extension_cost);
    if (hasOwn(input, 'grace_extension_cost')) {
      const raw = input.grace_extension_cost;
      if (raw === null || raw === undefined || String(raw).trim() === '') {
        graceExtensionCost = null;
      } else {
        const parsed = parseAmount(raw);
        if (parsed === null) {
          throw bad('Некорректная стоимость продления грейса', 'INVALID_AMOUNT');
        }
        graceExtensionCost = parsed > 0 ? parsed : null;
      }
    }

    const base = {
      id: nextId,
      owner,
      name,
      type,
      debt,
      credit_limit: creditLimit,
      note: hasOwn(input, 'note')
        ? sanitizeText(String(input.note ?? '').trim(), 300)
        : existing?.note ?? '',
      interest_rate_purchase: hasOwn(input, 'interest_rate_purchase')
        ? normalizeInterestRate(input.interest_rate_purchase)
        : normalizeInterestRate(existing?.interest_rate_purchase),
      grace_type: hasOwn(input, 'grace_type')
        ? normalizeGraceType(input.grace_type)
        : normalizeGraceType(existing?.grace_type),
      is_frozen: hasOwn(input, 'is_frozen')
        ? normalizeFrozen(input.is_frozen)
        : normalizeFrozen(existing?.is_frozen),
      grace_extension_days: graceExtensionDays,
      grace_extension_cost: graceExtensionCost,
      created_at: existing?.created_at ?? new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const reminderDays = hasOwn(input, 'reminder_days')
      ? normalizeReminderDays(input.reminder_days)
      : normalizeReminderDays(existing?.reminder_days);
    if (reminderDays) base.reminder_days = reminderDays;

    if (type === 'fixed_cycle') {
      const statementDay = hasOwn(input, 'statement_day')
        ? parseIntInRange(input.statement_day, 1, 31)
        : parseIntInRange(existing?.statement_day ?? 1, 1, 31);
      const dueDay = hasOwn(input, 'due_day')
        ? parseIntInRange(input.due_day, 1, 31)
        : parseIntInRange(existing?.due_day ?? 1, 1, 31);
      if (!statementDay || !dueDay) throw bad('День выписки и день платежа: 1–31', 'INVALID_DAY');

      const graceCycles = hasOwn(input, 'grace_cycles')
        ? normalizeGraceCycles(input.grace_cycles, existing?.grace_cycles ?? 1)
        : normalizeGraceCycles(existing?.grace_cycles, 1);
      const graceCalendarMonths = hasOwn(input, 'grace_calendar_months')
        ? normalizeExtraDays(input.grace_calendar_months, existing?.grace_calendar_months ?? 0)
        : normalizeExtraDays(existing?.grace_calendar_months, 0);
      const extraDays = hasOwn(input, 'extra_days')
        ? normalizeExtraDays(input.extra_days, existing?.extra_days ?? 0)
        : normalizeExtraDays(existing?.extra_days, 0);
      let minPaymentPercent = null;
      if (hasOwn(input, 'min_payment_percent')) {
        const minPct = normalizePercent(input.min_payment_percent, '');
        if (minPct === null) throw bad('Процент минимального платежа: 0–100', 'INVALID_PERCENT');
        minPaymentPercent = String(input.min_payment_percent ?? '').trim() === '' ? null : minPct;
      } else if (existing?.min_payment_percent !== null && existing?.min_payment_percent !== undefined && existing?.min_payment_percent !== '') {
        minPaymentPercent = Number(existing.min_payment_percent);
      }
      let minPaymentReminderDay = null;
      if (hasOwn(input, 'min_payment_reminder_day')) {
        const rawDay = String(input.min_payment_reminder_day ?? '').trim();
        if (rawDay !== '') {
          minPaymentReminderDay = parseIntInRange(rawDay, 1, 31);
          if (!minPaymentReminderDay) throw bad('День напоминания о минимальном платеже: 1–31', 'INVALID_DAY');
        }
      } else if (existing?.min_payment_reminder_day != null) {
        minPaymentReminderDay = parseIntInRange(existing.min_payment_reminder_day, 1, 31);
      }

      let nextDue = null;
      if (hasOwn(input, 'next_due_date')) {
        if (isValidDateOnly(input.next_due_date)) nextDue = input.next_due_date;
      } else if (isValidDateOnly(existing?.next_due_date)) {
        nextDue = existing.next_due_date;
      }
      if (!nextDue) {
        nextDue = fixedCycleGraceDue(
          computeFixedNextDue(statementDay, dueDay, today),
          {
            grace_cycles: graceCycles,
            grace_calendar_months: graceCalendarMonths,
            extra_days: extraDays,
          },
        );
      }

      let reminders;
      if (hasOwn(input, 'limit_reminders')) {
        reminders = normalizeReminders(input.limit_reminders);
      } else if (
        hasOwn(input, 'statement_reminder') ||
        hasOwn(input, 'limit_amount') ||
        hasOwn(input, 'extra_reminder_day') ||
        hasOwn(input, 'extra_reminder_amount')
      ) {
        const list = [];
        const enabled = hasOwn(input, 'statement_reminder')
          ? Boolean(input.statement_reminder)
          : true;
        if (enabled) {
          list.push({ day: statementDay, amount: parseOptionalAmount(input.limit_amount) });
        }
        const extraDay = parseIntInRange(input.extra_reminder_day, 1, 31);
        if (extraDay) {
          list.push({
            day: extraDay,
            amount: parseOptionalAmount(input.extra_reminder_amount),
          });
        }
        reminders = normalizeReminders(list);
      } else {
        reminders = normalizeReminders(existing?.limit_reminders);
      }
      // В день выписки уведомление приходит всегда — добавляем его, если его нет в списке.
      if (!reminders.some((r) => Number(r.day) === statementDay)) {
        reminders.push({ day: statementDay, amount: null });
      }
      reminders.sort((a, b) => a.day - b.day);

      let stAmt =
        existing && Number.isFinite(Number(existing.statement_amount))
          ? round2(existing.statement_amount)
          : null;
      let curAmt =
        existing && Number.isFinite(Number(existing.current_amount))
          ? round2(existing.current_amount)
          : null;
      if (hasOwn(input, 'statement_amount') || hasOwn(input, 'current_amount')) {
        if (hasOwn(input, 'statement_amount')) {
          const parsedSt = parseAmount(input.statement_amount);
          if (parsedSt === null) throw bad('Некорректная сумма выписки', 'INVALID_AMOUNT');
          stAmt = parsedSt;
        } else if (stAmt === null) {
          stAmt = base.debt;
        }
        if (hasOwn(input, 'current_amount')) {
          const parsedCur = parseAmount(input.current_amount);
          if (parsedCur === null) throw bad('Некорректный текущий долг', 'INVALID_AMOUNT');
          curAmt = parsedCur;
        } else if (curAmt === null) {
          curAmt = 0;
        }
        base.debt = round2(stAmt + curAmt);
      } else if (hasOwn(input, 'debt')) {
        stAmt = base.debt;
        curAmt = 0;
      } else if (stAmt === null || curAmt === null) {
        stAmt = base.debt;
        curAmt = 0;
      } else if (Math.abs(round2(stAmt + curAmt) - base.debt) > 0.005) {
        stAmt = base.debt;
        curAmt = 0;
      }
      const lastStm =
        hasOwn(input, 'last_statement_date') && isValidDateOnly(input.last_statement_date)
          ? input.last_statement_date
          : isValidDateOnly(existing?.last_statement_date)
            ? existing.last_statement_date
            : previousFixedStatementDate(statementDay, today);

      Object.assign(base, {
        statement_day: statementDay,
        due_day: dueDay,
        next_due_date: nextDue,
        limit_reminders: reminders,
        statement_amount: round2(stAmt),
        current_amount: round2(curAmt),
        last_statement_date: lastStm,
        grace_cycles: graceCycles,
        grace_calendar_months: graceCalendarMonths,
        extra_days: extraDays,
        min_payment_percent: minPaymentPercent,
        min_payment_reminder_day: minPaymentReminderDay,
      });
    } else if (type === 'end_of_month_offset' || type === 'end_of_month') {
      const offset = hasOwn(input, 'offset_days')
        ? parseIntInRange(input.offset_days, 0, 30)
        : parseIntInRange(existing?.offset_days ?? 1, 0, 30);
      if (offset === null) throw bad('Запас в днях: 0–30', 'INVALID_OFFSET');

      let due = null;
      if (hasOwn(input, 'due_date') && isValidDateOnly(input.due_date)) {
        due = input.due_date;
      } else if (
        existing &&
        isValidDateOnly(existing.due_date) &&
        Number(existing.offset_days ?? 1) === offset &&
        !hasOwn(input, 'recompute_due')
      ) {
        due = existing.due_date;
      } else {
        due = computeNextEndOfMonthDue(today, offset);
      }

      Object.assign(base, {
        offset_days: offset,
        due_date: due,
      });
    } else if (type === 'floating_grace') {
      const oldGrace = parseIntInRange(existing?.grace_days ?? 100, 1, 3650);
      const graceDays = hasOwn(input, 'grace_days')
        ? parseIntInRange(input.grace_days, 1, 3650)
        : oldGrace;
      if (!graceDays) throw bad('Грейс-период: 1–3650 дней', 'INVALID_GRACE');
      const oldStartDay = parseIntInRange(existing?.grace_start_day, 1, 31);
      let graceStartDay = hasOwn(input, 'grace_start_day')
        ? parseIntInRange(input.grace_start_day, 1, 31)
        : oldStartDay;
      if (hasOwn(input, 'grace_start_day') && String(input.grace_start_day ?? '').trim() !== '' && !graceStartDay) {
        throw bad('День начала грейса: 1–31', 'INVALID_DAY');
      }
      let minPaymentDay = hasOwn(input, 'min_payment_day')
        ? parseIntInRange(input.min_payment_day, 1, 31)
        : parseIntInRange(existing?.min_payment_day, 1, 31);
      if (hasOwn(input, 'min_payment_day') && String(input.min_payment_day ?? '').trim() !== '' && !minPaymentDay) {
        throw bad('День минимального платежа: 1–31', 'INVALID_DAY');
      }
      let minPaymentPercent = null;
      if (hasOwn(input, 'min_payment_percent')) {
        const rawPct = String(input.min_payment_percent ?? '').replace(',', '.').trim();
        if (rawPct !== '') {
          const pct = Number(rawPct);
          if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
            throw bad('Процент минимального платежа: 0–100', 'INVALID_PERCENT');
          }
          minPaymentPercent = Math.round(pct * 10000) / 10000;
        }
      } else if (existing?.min_payment_percent != null && existing.min_payment_percent !== '') {
        minPaymentPercent = Number(existing.min_payment_percent);
      }
      let minPaymentMin = 0;
      if (hasOwn(input, 'min_payment_min')) {
        const rawMin = String(input.min_payment_min ?? '').trim();
        if (rawMin !== '') {
          const parsedMin = parseAmount(rawMin);
          if (parsedMin === null) throw bad('Некорректная минимальная сумма платежа', 'INVALID_AMOUNT');
          minPaymentMin = parsedMin;
        }
      } else if (existing?.min_payment_min != null) {
        minPaymentMin = Number(existing.min_payment_min) || 0;
      }

      let due = existing?.due_date ?? null;
      const dueChanged =
        hasOwn(input, 'due_date') && String(input.due_date ?? '') !== String(existing?.due_date ?? '');
      if (hasOwn(input, 'due_date')) {
        due = isValidDateOnly(input.due_date) ? input.due_date : null;
      }
      let spendDate = existing?.last_spend_date ?? null;
      let spendChanged = false;
      if (hasOwn(input, 'spend_date')) {
        if (isValidDateOnly(input.spend_date)) {
          spendDate = input.spend_date;
          spendChanged = true;
          due = floatingGraceDueFrom(spendDate, {
            grace_days: graceDays,
            grace_start_day: graceStartDay,
          });
        } else if (input.spend_date === '' || input.spend_date === null) {
          spendDate = null;
        }
      }
      // Если поменяли срок/старт грейса — пересчитываем дедлайн от сохранённой даты снятия.
      if (
        !spendChanged &&
        !dueChanged &&
        (graceDays !== oldGrace || graceStartDay !== oldStartDay) &&
        isValidDateOnly(spendDate)
      ) {
        due = floatingGraceDueFrom(spendDate, {
          grace_days: graceDays,
          grace_start_day: graceStartDay,
        });
      }
      Object.assign(base, {
        grace_days: graceDays,
        grace_start_day: graceStartDay,
        due_date: due,
        last_spend_date: spendDate,
        min_payment_day: minPaymentDay,
        min_payment_percent: minPaymentPercent,
        min_payment_min: round2(minPaymentMin),
      });
    } else if (isTrancheType(type)) {
      const tranches = hasOwn(input, 'tranches')
        ? normalizeDatedItems(input.tranches)
        : sortDated(existing?.tranches);
      if (!hasOwn(input, 'debt') && hasOwn(input, 'tranches')) {
        base.debt = round2(tranches.reduce((sum, t) => sum + t.amount, 0));
      }
      const reminderDay = hasOwn(input, 'min_payment_reminder_day')
        ? parseIntInRange(input.min_payment_reminder_day, 1, 31)
        : parseIntInRange(existing?.min_payment_reminder_day ?? 27, 1, 31);
      if (!reminderDay) throw bad('День напоминания о минимальном платеже: 1–31', 'INVALID_DAY');
      const rawPct = String(
        hasOwn(input, 'min_payment_percent')
          ? input.min_payment_percent
          : existing?.min_payment_percent ?? 5,
      )
        .replace(',', '.')
        .trim();
      const minPct = rawPct === '' ? 5 : Number(rawPct);
      if (!Number.isFinite(minPct) || minPct < 0 || minPct > 100) {
        throw bad('Процент минимального платежа: 0–100', 'INVALID_PERCENT');
      }
      let minFixed = 0;
      if (hasOwn(input, 'min_payment_min')) {
        const rawMin = String(input.min_payment_min ?? '').trim();
        if (rawMin !== '') {
          const parsedMin = parseAmount(rawMin);
          if (parsedMin === null) throw bad('Некорректная минимальная сумма', 'INVALID_AMOUNT');
          minFixed = parsedMin;
        }
      } else if (existing?.min_payment_min != null) {
        minFixed = round2(existing.min_payment_min);
        if (!Number.isFinite(minFixed) || minFixed < 0) minFixed = 0;
      }
      const isMonthly = type === 'tranche_monthly';
      let spendWindowMonths = isMonthly ? 1 : 0;
      let repayMonths = isMonthly ? 3 : 0;
      let spendWindowDays = 0;
      let repayDays = 0;
      let calendarMonths = isMonthly ? true : false;
      const readIntField = (key, min, max, fallback) => {
        if (!hasOwn(input, key)) {
          const prev = existing && existing[key];
          if (prev === null || prev === undefined || prev === '') return fallback;
          const parsedPrev = parseIntInRange(prev, min, max);
          return parsedPrev === null ? fallback : parsedPrev;
        }
        const raw = String(input[key] ?? '').trim();
        if (raw === '') return 0;
        const parsed = parseIntInRange(raw, min, max);
        if (parsed === null) throw bad(`Некорректное значение ${key}`, 'INVALID_DAYS');
        return parsed;
      };
      if (isMonthly || hasOwn(input, 'spend_window_months') || existing?.spend_window_months != null) {
        spendWindowMonths = readIntField('spend_window_months', 0, 24, spendWindowMonths);
      }
      if (isMonthly || hasOwn(input, 'repay_months') || existing?.repay_months != null) {
        repayMonths = readIntField('repay_months', 0, 120, repayMonths);
      }
      if (isMonthly || hasOwn(input, 'spend_window_days') || existing?.spend_window_days != null) {
        spendWindowDays = readIntField('spend_window_days', 0, 365, 0);
      }
      if (isMonthly || hasOwn(input, 'repay_days') || existing?.repay_days != null) {
        repayDays = readIntField('repay_days', 0, 3650, 0);
      }
      if (isMonthly) {
        if (hasOwn(input, 'calendar_months')) {
          const rawCal = input.calendar_months;
          calendarMonths = rawCal === true || rawCal === 'true' || rawCal === 'on' || rawCal === '1' || rawCal === 1;
        } else if (existing && typeof existing.calendar_months === 'boolean') {
          calendarMonths = existing.calendar_months;
        }
      }
      const trancheFields = isMonthly
        ? {
            spend_window_months: spendWindowMonths,
            repay_months: repayMonths,
            spend_window_days: spendWindowDays,
            repay_days: repayDays,
            calendar_months: calendarMonths,
          }
        : existing?.spend_window_months != null || hasOwn(input, 'spend_window_months')
          ? {
              spend_window_months: spendWindowMonths,
              repay_months: repayMonths,
              spend_window_days: spendWindowDays,
              repay_days: repayDays,
              calendar_months: calendarMonths,
            }
          : {};
      Object.assign(base, {
        tranches,
        min_payment_reminder_day: reminderDay,
        min_payment_percent: Math.round(minPct * 10000) / 10000,
        min_payment_min: round2(minFixed),
        ...trancheFields,
      });
    } else if (type === 'kubyshka') {
      const defaultDays = hasOwn(input, 'default_days')
        ? parseIntInRange(input.default_days, 1, 365)
        : parseIntInRange(existing?.default_days ?? 6, 1, 365);
      if (!defaultDays) throw bad('Срок Кубышки: 1–365 дней', 'INVALID_DAYS');

      let due = hasOwn(input, 'due_date')
        ? isValidDateOnly(input.due_date)
          ? input.due_date
          : null
        : existing?.due_date ?? null;

      const start = input.action === 'start_kubyshka' || input.start_kubyshka === true;
      if (start) {
        due = isValidDateOnly(input.due_date) ? input.due_date : addDays(today, defaultDays);
      }
      // По умолчанию: дата взятия (сегодня) + срок Кубышки (6 дней), если долг есть, а даты нет.
      if (!isValidDateOnly(due) && base.debt > 0.005) {
        due = addDays(today, defaultDays);
      }
      Object.assign(base, {
        default_days: defaultDays,
        due_date: due,
      });
    } else if (type === 'installment_schedule') {
      let schedule = hasOwn(input, 'schedule')
        ? normalizeDatedItems(input.schedule)
        : sortDated(existing?.schedule);
      if (!hasOwn(input, 'debt') && hasOwn(input, 'schedule')) {
        base.debt = round2(schedule.reduce((sum, s) => sum + s.amount, 0));
      }
      let installmentRule = null;
      if (hasOwn(input, 'installment_rule')) {
        const rawRule = input.installment_rule;
        installmentRule =
          rawRule === null || rawRule === undefined || rawRule === ''
            ? null
            : normalizeInstallmentRule(rawRule, existing?.installment_rule || null);
      } else {
        installmentRule = normalizeInstallmentRule(existing?.installment_rule || null, null);
      }
      let offAmt =
        existing && Number.isFinite(Number(existing.off_schedule_amount))
          ? round2(existing.off_schedule_amount)
          : 0;
      if (hasOwn(input, 'off_schedule_amount')) {
        const rawOff = String(input.off_schedule_amount ?? '').trim();
        if (rawOff === '') {
          offAmt = 0;
        } else {
          const parsedOff = parseAmount(rawOff);
          if (parsedOff === null) throw bad('Некорректная сумма вне графика', 'INVALID_AMOUNT');
          offAmt = parsedOff;
        }
        if (offAmt > 0) {
          const scheduleTotal = round2(schedule.reduce((sum, s) => sum + s.amount, 0));
          base.debt = round2(scheduleTotal + offAmt);
        }
      }
      if (!schedule.length && installmentRule && base.debt > 0.005) {
        schedule = buildInstallmentSchedule(base.debt, installmentRule, installmentRule.start_date || today);
        if (schedule.length) {
          base.debt = round2(schedule.reduce((sum, s) => sum + s.amount, 0));
        }
      }
      const offNote = hasOwn(input, 'off_schedule_note')
        ? sanitizeText(String(input.off_schedule_note ?? '').trim(), 200)
        : existing?.off_schedule_note ?? '';
      const ruleField =
        installmentRule || existing?.installment_rule !== undefined
          ? { installment_rule: installmentRule }
          : {};
      Object.assign(base, {
        schedule,
        off_schedule_amount: round2(offAmt),
        off_schedule_note: offNote,
        ...ruleField,
      });
    }

    // Cash allowance: настройки + состояние периода (сброс calendar/billing).
    const cashConfig = cashAllowanceConfig(
      hasOwn(input, 'cash_allowance') ? input.cash_allowance : null,
      existing?.cash_allowance || null,
    );
    base.cash_allowance = cashConfig;
    const cashUsageInput = hasOwn(input, 'cash_allowance_usage')
      ? input.cash_allowance_usage
      : existing?.cash_allowance_usage;
    const cashTempCard = {
      ...base,
      cash_allowance: cashConfig,
      statement_day: base.statement_day != null ? base.statement_day : existing?.statement_day,
      due_day: base.due_day != null ? base.due_day : existing?.due_day,
    };
    base.cash_allowance_usage = normalizeCashAllowanceUsage(cashUsageInput, cashTempCard, today);

    // Плавающий грейс при нулевом долге ждёт новой траты.
    // Кубышка, запущенная в один тап, может быть активна и с долгом 0 (сумму можно уточнить позже).
    if (base.debt <= 0.005 && type === 'floating_grace') {
      base.debt = 0;
      base.due_date = null;
    }
    if (base.debt <= 0.005 && type === 'kubyshka') {
      base.debt = 0;
      if (!isValidDateOnly(base.due_date)) base.due_date = null;
    }
    base.debt = round2(base.debt);

    let updatedCards;
    if (existing) {
      updatedCards = cards.map((c) => (Number(c.id) === inputId ? base : c));
    } else {
      updatedCards = [...cards, base];
    }
    return { nextCards: updatedCards, result: { card: enrichCard(base, today) } };
  });
}

function parseBoolFlag(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1' || text === 'on' || text === 'yes') return true;
    if (text === 'false' || text === '0' || text === 'off' || text === 'no') return false;
  }
  return Boolean(value);
}

export function nextSubscriptionDate(dateStr, period, periodDays) {
  const p = parseDateOnly(dateStr);
  if (!p) return null;
  if (period === 'monthly') return addMonthsClampedDate(dateStr, 1);
  if (period === 'yearly') return addMonthsClampedDate(dateStr, 12);
  if (period === 'days') {
    const days = parseIntInRange(periodDays, 1, 36500);
    if (!days) return null;
    return addDays(dateStr, days);
  }
  return null;
}

function normalizeSubscriptionCardId(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    throw bad('Некорректная карта оплаты подписки', 'INVALID_CARD_ID');
  }
  const raw = String(value).trim();
  if (!raw || raw.toLowerCase() === 'null') return null;
  if (raw.length > 64) throw bad('Некорректная карта оплаты подписки', 'INVALID_CARD_ID');
  return raw;
}

function safeSubscriptionCardId(value) {
  try {
    return normalizeSubscriptionCardId(value);
  } catch (err) {
    return null;
  }
}

function normalizeSubscriptionOwner(value, ownerMap) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  const map = ownerMap || currentOwnerLabels;
  if (!Object.prototype.hasOwnProperty.call(map, raw)) {
    throw bad('Неизвестный владелец подписки', 'INVALID_OWNER');
  }
  return raw;
}

function normalizeSubscriptionRecord(rawInput, existing, today, ownerMap) {
  const input = asRecord(rawInput);

  let name = existing ? String(existing.name || '') : '';
  if (hasOwn(input, 'name')) {
    name = sanitizeText(String(input.name == null ? '' : input.name).trim(), 0).trim();
  }
  if (!name) throw bad('Укажите название подписки', 'INVALID_NAME');
  if (name.length > 120) throw bad('Название подписки слишком длинное', 'INVALID_NAME');

  let amount = existing ? round2(existing.amount) : 0;
  if (!Number.isFinite(amount) || amount < 0) amount = 0;
  if (hasOwn(input, 'amount')) {
    const parsed = parseAmount(input.amount);
    if (parsed === null) throw bad('Некорректная сумма подписки', 'INVALID_AMOUNT');
    amount = parsed;
  }

  let currency = existing ? normalizeCurrency(existing.currency) : 'RUB';
  if (hasOwn(input, 'currency')) {
    const rawCurrency = String(input.currency == null ? '' : input.currency)
      .trim()
      .toUpperCase();
    if (!SUPPORTED_CURRENCIES.includes(rawCurrency)) {
      throw bad('Валюта подписки: RUB, USD или EUR', 'INVALID_CURRENCY');
    }
    currency = rawCurrency;
  }

  let period =
    existing && SUBSCRIPTION_PERIODS.includes(existing.period) ? existing.period : 'monthly';
  if (hasOwn(input, 'period')) {
    const raw = String(input.period == null ? '' : input.period).trim();
    if (!SUBSCRIPTION_PERIODS.includes(raw)) {
      throw bad('Период подписки: monthly, yearly или days', 'INVALID_PERIOD');
    }
    period = raw;
  }

  let periodDays =
    period === 'days' ? parseIntInRange(existing && existing.period_days, 1, 36500) : null;
  if (period === 'days') {
    if (hasOwn(input, 'period_days') || !existing) {
      const parsed = hasOwn(input, 'period_days')
        ? parseIntInRange(input.period_days, 1, 36500)
        : null;
      if (!parsed) throw bad('Укажите интервал в днях (1–36500)', 'INVALID_PERIOD_DAYS');
      periodDays = parsed;
    }
    if (!periodDays) throw bad('Укажите интервал в днях (1–36500)', 'INVALID_PERIOD_DAYS');
  } else {
    periodDays = null;
  }

  let nextDate = existing ? String(existing.next_date || '') : '';
  if (hasOwn(input, 'next_date')) {
    nextDate = String(input.next_date == null ? '' : input.next_date).trim();
  }
  if (!isValidDateOnly(nextDate)) {
    throw bad('Укажите корректную дату следующего списания/окончания триала', 'INVALID_DATE');
  }

  let isTrial = existing ? Boolean(existing.is_trial) : false;
  if (hasOwn(input, 'is_trial')) isTrial = parseBoolFlag(input.is_trial, false);

  let remindDays =
    existing &&
    Number.isInteger(Number(existing.remind_days)) &&
    Number(existing.remind_days) >= 0 &&
    Number(existing.remind_days) <= 365
      ? Number(existing.remind_days)
      : SUBSCRIPTION_REMIND_DEFAULT;
  if (hasOwn(input, 'remind_days')) {
    const raw = input.remind_days;
    if (raw !== null && raw !== undefined && raw !== '') {
      const parsed = parseIntInRange(raw, 0, 365);
      if (parsed === null) throw bad('Напомнить за: целое число дней 0–365', 'INVALID_REMIND_DAYS');
      remindDays = parsed;
    } else if (!existing) {
      remindDays = SUBSCRIPTION_REMIND_DEFAULT;
    }
  }

  let paused = existing ? Boolean(existing.paused) : false;
  if (hasOwn(input, 'paused')) paused = parseBoolFlag(input.paused, false);

  let owner = existing ? String(existing.owner || '') : '';
  if (hasOwn(input, 'owner')) owner = normalizeSubscriptionOwner(input.owner, ownerMap);

  let cardId = existing ? normalizeSubscriptionCardId(existing.card_id) : null;
  if (hasOwn(input, 'card_id')) cardId = normalizeSubscriptionCardId(input.card_id);

  let id = existing && Number.isInteger(Number(existing.id)) ? Number(existing.id) : null;
  if (hasOwn(input, 'id') && input.id !== null && input.id !== undefined && input.id !== '') {
    const parsedId = Number(input.id);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      throw bad('Некорректный id подписки', 'INVALID_ID');
    }
    id = parsedId;
  }

  return {
    id,
    name,
    amount: round2(amount),
    currency,
    period,
    period_days: periodDays,
    next_date: nextDate,
    is_trial: isTrial,
    remind_days: remindDays,
    paused,
    owner,
    card_id: cardId,
  };
}

export function enrichSubscription(subscription, today, cards) {
  const s = asRecord(subscription);
  const amount = round2(s.amount);
  const currency = normalizeCurrency(s.currency);
  const rawCardId = safeSubscriptionCardId(s.card_id);
  let cardId = rawCardId;
  let cardName = rawCardId ? String(s.card_name || '') || null : null;
  if (Array.isArray(cards)) {
    const linkedCard = rawCardId
      ? cards.find((card) => card && String(card.id) === rawCardId) || null
      : null;
    if (linkedCard) {
      cardId = rawCardId;
      cardName = String(linkedCard.name || '') || null;
    } else {
      cardId = null;
      cardName = null;
    }
  }
  const period = SUBSCRIPTION_PERIODS.includes(s.period) ? s.period : 'monthly';
  const periodDays =
    period === 'days' ? parseIntInRange(s.period_days, 1, 36500) || 30 : null;
  const nextDate = isValidDateOnly(s.next_date) ? s.next_date : null;
  const daysLeft = nextDate ? daysBetween(today, nextDate) : null;
  const isTrial = Boolean(s.is_trial);
  const paused = Boolean(s.paused);
  const longTerm = !isTrial && daysLeft !== null && daysLeft > 60;

  let monthlyEquivalent = 0;
  if (!isTrial) {
    if (period === 'monthly') monthlyEquivalent = amount;
    else if (period === 'yearly') monthlyEquivalent = round2(amount / 12);
    else if (period === 'days' && periodDays > 0) {
      monthlyEquivalent = round2((amount * 30) / periodDays);
    }
  }
  const countsInMonthlyLoad = !paused && !isTrial && !longTerm;
  const periodLabel =
    period === 'monthly'
      ? 'в месяц'
      : period === 'yearly'
        ? 'в год'
        : `каждые ${periodDays} дн.`;

  return {
    ...s,
    id: Number(s.id),
    name: String(s.name || ''),
    amount,
    currency,
    period,
    period_days: periodDays,
    next_date: nextDate,
    is_trial: isTrial,
    remind_days: Number.isInteger(Number(s.remind_days))
      ? Number(s.remind_days)
      : SUBSCRIPTION_REMIND_DEFAULT,
    paused,
    card_id: cardId,
    card_name: cardName,
    owner: String(s.owner || ''),
    owner_label: s.owner ? currentOwnerLabels[s.owner] || String(s.owner) : '',
    days_left: daysLeft,
    long_term: longTerm,
    monthly_equivalent: monthlyEquivalent,
    monthly_load_contribution: countsInMonthlyLoad ? monthlyEquivalent : 0,
    counts_in_monthly_load: countsInMonthlyLoad,
    period_label: periodLabel,
    next_date_label: nextDate ? formatDateRu(nextDate) : '—',
  };
}

export function computeSubscriptionSummary(subscriptions) {
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  let active = 0;
  let trials = 0;
  let paused = 0;
  let longTerm = 0;
  const monthlyByCurrency = {};
  const longTermByCurrency = {};
  const addTotal = (map, currency, amount) => {
    const code = normalizeCurrency(currency);
    map[code] = round2((Number(map[code]) || 0) + (Number(amount) || 0));
  };
  for (const raw of list) {
    const s = raw && typeof raw === 'object' ? raw : null;
    if (!s) continue;
    if (s.paused) {
      paused++;
      continue;
    }
    if (s.is_trial) {
      trials++;
      continue;
    }
    active++;
    const currency = normalizeCurrency(s.currency);
    if (s.long_term || (s.days_left !== null && s.days_left !== undefined && s.days_left > 60)) {
      longTerm++;
      addTotal(longTermByCurrency, currency, s.amount);
    } else {
      addTotal(monthlyByCurrency, currency, s.monthly_equivalent);
    }
  }
  return {
    total: list.length,
    active_count: active,
    trial_count: trials,
    paused_count: paused,
    long_term_count: longTerm,
    // Совместимость: legacy-поля содержат только RUB, чтобы не складывать валюты.
    monthly_load: round2(monthlyByCurrency.RUB || 0),
    long_term_total: round2(longTermByCurrency.RUB || 0),
    monthly_load_by_currency: monthlyByCurrency,
    long_term_total_by_currency: longTermByCurrency,
  };
}

export async function saveSubscription(rawInput) {
  await loadOwners();
  const { cards } = await ensureSeeded();
  const input = asRecord(rawInput);
  const today = mskDateString();
  const inputId =
    input.id !== undefined && input.id !== null && input.id !== '' ? Number(input.id) : null;
  if (inputId !== null && (!Number.isInteger(inputId) || inputId <= 0)) {
    throw bad('Некорректный id подписки', 'INVALID_ID');
  }
  return mutateSubscriptions((subscriptions) => {
    const existing = inputId != null
      ? subscriptions.find((s) => s && Number(s.id) === inputId)
      : null;
    if (inputId != null && !existing) throw bad('Подписка не найдена', 'NOT_FOUND');
    const base = normalizeSubscriptionRecord(input, existing, today, currentOwnerLabels);
    let maxId = 0;
    for (const s of subscriptions) {
      const idNum = Number(s && s.id);
      if (Number.isInteger(idNum) && idNum > maxId) maxId = idNum;
    }
    if (existing) {
      base.id = existing.id;
      const idx = subscriptions.findIndex((s) => s && Number(s.id) === inputId);
      subscriptions[idx] = base;
    } else {
      base.id = maxId + 1;
      subscriptions.push(base);
    }
    return {
      nextSubscriptions: subscriptions,
      result: {
        ok: true,
        id: base.id,
        subscription: enrichSubscription(base, today, cards),
      },
    };
  });
}

export async function deleteSubscription(rawInput) {
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isInteger(id) || id <= 0) throw bad('Не указан id подписки', 'INVALID_ID');
  return mutateSubscriptions((subscriptions) => {
    const idx = subscriptions.findIndex((s) => s && Number(s.id) === id);
    if (idx < 0) throw bad('Подписка не найдена', 'NOT_FOUND');
    const nextSubscriptions = subscriptions.filter((_, i) => i !== idx);
    return { nextSubscriptions, result: { ok: true, deleted: true, id } };
  });
}

export async function advanceSubscription(rawInput) {
  await loadOwners();
  const { cards } = await ensureSeeded();
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isInteger(id) || id <= 0) throw bad('Не указан id подписки', 'INVALID_ID');
  const today = mskDateString();
  return mutateSubscriptions((subscriptions) => {
    const idx = subscriptions.findIndex((s) => s && Number(s.id) === id);
    if (idx < 0) throw bad('Подписка не найдена', 'NOT_FOUND');
    const existing = subscriptions[idx];
    const normalized = normalizeSubscriptionRecord({}, existing, today, currentOwnerLabels);
    let nextDate;
    if (normalized.is_trial) {
      const base = isValidDateOnly(normalized.next_date) ? normalized.next_date : today;
      if (base >= today) {
        nextDate = nextSubscriptionDate(base, normalized.period, normalized.period_days);
      } else {
        // Триал уже закончился — оставляем платной с текущей даты.
        nextDate = today;
      }
      if (!nextDate) {
        nextDate = nextSubscriptionDate(today, normalized.period, normalized.period_days) || today;
      }
      normalized.is_trial = false;
      normalized.next_date = nextDate;
    } else {
      const base = isValidDateOnly(normalized.next_date) ? normalized.next_date : today;
      nextDate = nextSubscriptionDate(base, normalized.period, normalized.period_days);
      if (!nextDate) throw bad('Не удалось рассчитать следующую дату подписки', 'INVALID_PERIOD');
      normalized.next_date = nextDate;
    }
    normalized.id = existing.id;
    subscriptions[idx] = normalized;
    return {
      nextSubscriptions: subscriptions,
      result: {
        ok: true,
        id: existing.id,
        subscription: enrichSubscription(normalized, today, cards),
      },
    };
  });
}

export async function deleteCard(rawInput) {
  await loadOwners();
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isFinite(id)) throw bad('Не указан id карты', 'INVALID_ID');
  return mutateCards((cards) => {
    if (!cards.some((c) => Number(c.id) === id)) throw bad('Карта не найдена', 'NOT_FOUND');
    return {
      nextCards: cards.filter((c) => Number(c.id) !== id),
      result: { deleted: true, id },
    };
  });
}

/* ---------------- Погашение ---------------- */

function subtractFromDated(items, amount, targetDate) {
  let remain = round2(amount);
  const sorted = sortDated(items);
  let ordered = sorted;
  if (targetDate && sorted.some((item) => item.date === targetDate)) {
    ordered = [
      ...sorted.filter((item) => item.date === targetDate),
      ...sorted.filter((item) => item.date !== targetDate),
    ];
  }
  const result = [];
  for (const item of ordered) {
    const amt = round2(item.amount);
    if (remain <= 0.0001) {
      result.push({ ...item });
      continue;
    }
    if (remain >= amt - 0.0001) {
      remain = round2(remain - amt);
    } else {
      const left = round2(amt - remain);
      remain = 0;
      if (left > 0.005) result.push({ ...item, amount: left });
    }
  }
  return sortDated(result);
}

function cardRepaymentSnapshot(card) {
  const c = card && typeof card === 'object' ? card : {};
  const snap = { debt: round2(Number(c.debt) || 0) };
  for (const key of [
    'statement_amount',
    'current_amount',
    'last_statement_date',
    'next_due_date',
    'due_date',
    'last_spend_date',
  ]) {
    if (!hasOwn(c, key)) continue;
    const value = c[key];
    if (value == null) snap[key] = null;
    else if (Number.isFinite(Number(value)) && typeof value === 'number') snap[key] = round2(value);
    else snap[key] = value;
  }
  if (hasOwn(c, 'tranches')) {
    snap.tranches = Array.isArray(c.tranches) ? cloneValue(c.tranches) : null;
  }
  if (hasOwn(c, 'schedule')) {
    snap.schedule = Array.isArray(c.schedule) ? cloneValue(c.schedule) : null;
  }
  return snap;
}

function cardRepaymentSignature(card) {
  return JSON.stringify(cardRepaymentSnapshot(card));
}

/**
 * Погашение кредитной карты (частичное/полное) как чистая операция над массивом карт.
 * Та же математика, что payCard; возвращает card_effect типа repayment для отката.
 */
export function applyCardRepaymentToCards(cards, rawInput, today = mskDateString()) {
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isFinite(id)) throw bad('Не указан id карты', 'INVALID_ID');
  const list = Array.isArray(cards) ? cards : [];
  const index = list.findIndex((c) => Number(c.id) === id);
  if (index < 0) throw bad('Карта не найдена', 'NOT_FOUND');
  const card = list[index];
  const debtBefore = round2(card.debt);
  if (debtBefore <= 0.005) throw bad('Долг уже погашен', 'NOT_ACTIVE');
  const nextDate = isValidDateOnly(input.next_date) ? input.next_date : null;
  const targetDate = isValidDateOnly(input.target_date) ? input.target_date : null;

  let mode = input.mode === 'partial' ? 'partial' : 'full';
  let paid;
  if (mode === 'partial') {
    const parsed = parseAmount(input.amount);
    if (parsed === null || parsed <= 0) {
      throw bad('Укажите сумму частичного погашения', 'INVALID_AMOUNT');
    }
    paid = round2(Math.min(parsed, debtBefore));
    if (paid >= debtBefore - 0.005) {
      mode = 'full';
      paid = debtBefore;
    }
  } else {
    paid = debtBefore;
  }

  const before = cloneValue(card);
  const dueBefore = effectiveDueDate(card, today);
  const debtAfter = round2(Math.max(0, debtBefore - paid));
  const nextCard = { ...card, debt: debtAfter, updated_at: new Date().toISOString() };

  switch (card.type) {
    case 'floating_grace':
      if (debtAfter <= 0.005) {
        nextCard.debt = 0;
        nextCard.due_date = null;
      } else if (nextDate) {
        nextCard.due_date = nextDate;
      }
      break;
    case 'kubyshka':
      if (debtAfter <= 0.005) {
        nextCard.debt = 0;
        nextCard.due_date = null;
      } else if (nextDate) {
        nextCard.due_date = nextDate;
      }
      break;
    case 'fixed_cycle': {
      const st0 = Number.isFinite(Number(card.statement_amount))
        ? round2(card.statement_amount)
        : debtBefore;
      const cur0 = Number.isFinite(Number(card.current_amount))
        ? round2(card.current_amount)
        : 0;
      let stLeft = st0;
      let curLeft = cur0;
      let remainPay = paid;
      const fromStatement = Math.min(stLeft, remainPay);
      stLeft = round2(stLeft - fromStatement);
      remainPay = round2(remainPay - fromStatement);
      const fromCurrent = Math.min(curLeft, remainPay);
      curLeft = round2(curLeft - fromCurrent);
      nextCard.statement_amount = stLeft;
      nextCard.current_amount = curLeft;
      nextCard.debt = round2(stLeft + curLeft);
      const baseDue = isValidDateOnly(card.next_due_date) ? card.next_due_date : dueBefore;
      nextCard.next_due_date =
        nextDate || nextFixedDueAfter(baseDue, card.due_day || 1, today);
      break;
    }
    case 'end_of_month_offset':
    case 'end_of_month': {
      const baseDue = isValidDateOnly(card.due_date) ? card.due_date : dueBefore || today;
      nextCard.due_date =
        nextDate || nextEndOfMonthDueAfter(baseDue, card.offset_days ?? 1, today);
      break;
    }
    case 'tranche_grace':
    case 'tranche_monthly':
      if (mode === 'full' || debtAfter <= 0.005) {
        nextCard.debt = 0;
        nextCard.tranches = [];
      } else {
        nextCard.tranches = subtractFromDated(card.tranches, paid, targetDate);
      }
      break;
    case 'installment_schedule':
      if (mode === 'full' || debtAfter <= 0.005) {
        nextCard.debt = 0;
        nextCard.schedule = [];
      } else {
        nextCard.schedule = subtractFromDated(card.schedule, paid, targetDate);
      }
      break;
    default:
      break;
  }

  const dueAfter = effectiveDueDate(nextCard, today);
  const cardEffect = {
    v: 1,
    kind: 'repayment',
    amount: round2(paid),
    card_type: card.type,
    after_sig: cardRepaymentSignature(nextCard),
    mode,
    before: cardRepaymentSnapshot(card),
  };
  return {
    nextCards: list.map((c, i) => (i === index ? nextCard : c)),
    result: {
      card: enrichCard(nextCard, today),
      paid,
      mode,
      due_before: dueBefore,
      due_after: dueAfter,
      target_date: targetDate,
      card_snapshot: nextCard,
      before,
      card_effect: cardEffect,
    },
  };
}

function makeAutoTransaction(fields) {
  const now = new Date().toISOString();
  return {
    id: createTransactionId(),
    currency: 'RUB',
    merchant: '',
    note: '',
    receipt_json: null,
    account_id: null,
    card_id: null,
    to_account_id: null,
    to_card_id: null,
    from_card_id: null,
    card_effect: null,
    from_card_effect: null,
    ...fields,
    created_at: now,
    updated_at: now,
  };
}

/** Откат уже применённого эффекта карты (если запись операции не удалась). */
async function rollbackAppliedCardEffect(cardId, effect) {
  if (cardId == null || !effect) return null;
  return mutateCards((currentCards) => {
    const idx = currentCards.findIndex((c) => c && Number(c.id) === Number(cardId));
    if (idx < 0) return { nextCards: currentCards, result: null };
    const reverted = reverseCardSpendingEffect(currentCards[idx], effect);
    return {
      nextCards: currentCards.map((c, i) => (i === idx ? reverted : c)),
      result: reverted,
    };
  });
}

export async function payCard(rawInput) {
  await loadOwners();
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isFinite(id)) throw bad('Не указан id карты', 'INVALID_ID');
  const today = mskDateString();
  const targetDate = isValidDateOnly(input.target_date) ? input.target_date : null;

  let sourceAccountId = null;
  if (input.account_id !== undefined && input.account_id !== null && input.account_id !== '') {
    const parsedAccount = Number(input.account_id);
    if (!Number.isInteger(parsedAccount) || parsedAccount <= 0) {
      throw bad('Некорректный счёт списания', 'INVALID_ACCOUNT');
    }
    const accounts = await getAccounts();
    if (!accounts.some((a) => a && Number(a.id) === parsedAccount)) {
      throw bad('Счёт списания не найден', 'ACCOUNT_NOT_FOUND');
    }
    sourceAccountId = parsedAccount;
  }

  const payData = await mutateCards((cards) => {
    const computed = applyCardRepaymentToCards(cards, input, today);
    return { nextCards: computed.nextCards, result: computed.result };
  });

  const txRecord = sourceAccountId != null
    ? makeAutoTransaction({
        type: 'transfer',
        amount: payData.paid,
        category: 'Перевод',
        date: today,
        account_id: sourceAccountId,
        to_card_id: payData.card_snapshot.id,
        card_effect: payData.card_effect,
      })
    : makeAutoTransaction({
        type: 'income',
        amount: payData.paid,
        category: 'Прочее',
        date: today,
        card_id: payData.card_snapshot.id,
        card_effect: payData.card_effect,
      });

  let accountApplied = false;
  let txAdded = false;
  try {
    if (sourceAccountId != null) {
      await applyAccountTransaction(txRecord, 1);
      accountApplied = true;
    }
    const added = await addTransactionRecord(txRecord);
    txAdded = true;
    const entry = await appendHistory({
      card_id: payData.card_snapshot.id,
      card_name: payData.card_snapshot.name,
      owner: payData.card_snapshot.owner,
      type: payData.card_snapshot.type,
      amount: payData.paid,
      mode: payData.mode,
      msk_date: today,
      due_before: payData.due_before,
      due_after: payData.due_after,
      target_date: targetDate,
      before: payData.before,
      transaction_id: txRecord.id,
      account_id: sourceAccountId,
    });
    return {
      card: payData.card,
      history_entry: entry,
      paid: payData.paid,
      due_after: payData.due_after,
      transaction: added.transaction,
      month: added.month,
    };
  } catch (err) {
    if (txAdded) {
      try {
        await removeTransactionRecord(txRecord.id, txRecord.date.slice(0, 7));
      } catch (rollbackErr) {
        console.error('payCard rollback transaction failed', rollbackErr);
      }
    }
    if (accountApplied) {
      try {
        await applyAccountTransaction(txRecord, -1);
      } catch (rollbackErr) {
        console.error('payCard rollback account failed', rollbackErr);
      }
    }
    try {
      await rollbackAppliedCardEffect(payData.card_snapshot.id, payData.card_effect);
    } catch (rollbackErr) {
      console.error('payCard rollback card failed', rollbackErr);
    }
    throw err;
  }
}

/** Сигнатура финансово значимых полей карты — определяет, менялась ли карта после операции. */
function cardEffectSignature(card) {
  const c = card && typeof card === 'object' ? card : {};
  return JSON.stringify({
    debt: c.debt ?? null,
    statement_amount: c.statement_amount ?? null,
    current_amount: c.current_amount ?? null,
    last_statement_date: c.last_statement_date ?? null,
    due_date: c.due_date ?? null,
    last_spend_date: c.last_spend_date ?? null,
    tranches: c.tranches ?? null,
    schedule: c.schedule ?? null,
    cash_allowance: c.cash_allowance ?? null,
    cash_allowance_usage: c.cash_allowance_usage ?? null,
  });
}

function removeDatedItems(list, toRemove) {
  const result = (Array.isArray(list) ? list : []).map((it) => ({ ...it }));
  for (const target of Array.isArray(toRemove) ? toRemove : []) {
    const idx = result.findIndex(
      (it) => it && it.date === target.date && Math.abs(Number(it.amount) - Number(target.amount)) < 0.005,
    );
    if (idx >= 0) result.splice(idx, 1);
  }
  return sortDated(result);
}

function buildCardSpendingEffect(beforeCard, afterCard, meta) {
  const before = {};
  const type = beforeCard.type;
  if (type === 'fixed_cycle') {
    before.debt = beforeCard.debt ?? 0;
    before.statement_amount = beforeCard.statement_amount ?? null;
    before.current_amount = beforeCard.current_amount ?? 0;
    before.last_statement_date = beforeCard.last_statement_date ?? null;
  } else if (type === 'floating_grace') {
    before.debt = beforeCard.debt ?? 0;
    before.due_date = beforeCard.due_date ?? null;
    before.last_spend_date = beforeCard.last_spend_date ?? null;
  } else if (type === 'kubyshka') {
    before.debt = beforeCard.debt ?? 0;
    before.due_date = beforeCard.due_date ?? null;
  } else {
    before.debt = beforeCard.debt ?? 0;
  }
  if (beforeCard.cash_allowance !== undefined) {
    before.cash_allowance = cloneValue(beforeCard.cash_allowance);
  }
  before.cash_used = Number.isFinite(Number(beforeCard.cash_allowance_usage && beforeCard.cash_allowance_usage.used))
    ? round2(beforeCard.cash_allowance_usage.used)
    : null;
  const effect = {
    v: 1,
    amount: round2(meta.amount),
    card_type: type,
    after_sig: cardEffectSignature(afterCard),
    cash_delta: round2(meta.cashDelta || 0),
    before,
  };
  if (meta.createdTranche) effect.created_tranche = { ...meta.createdTranche };
  if (Array.isArray(meta.createdSchedule) && meta.createdSchedule.length) {
    effect.created_schedule = meta.createdSchedule.map((it) => ({ ...it }));
  }
  return effect;
}

/**
 * Применяет трату к массиву карт (та же логика, что addSpending) и возвращает
 * компактный card_effect для точного отката при удалении операции.
 */
export function applySpendingToCards(cards, rawInput, today = mskDateString()) {
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isFinite(id)) throw bad('Не указан id карты', 'INVALID_ID');
  const amount = parseAmount(input.amount);
  if (amount === null || amount <= 0) {
    throw bad('Укажите сумму траты', 'INVALID_AMOUNT');
  }
  const spendDate = isValidDateOnly(input.spend_date) ? input.spend_date : today;
  const amt = round2(amount);
  const opRaw = String(input.operation_type || input.channel || 'purchase').trim().toLowerCase();
  const operationType = CASH_OPERATION_TYPES.includes(opRaw) ? opRaw : 'purchase';

  const idx = cards.findIndex((c) => Number(c.id) === id);
  if (idx < 0) throw bad('Карта не найдена', 'NOT_FOUND');
  const card = cards[idx];
  const next = { ...card, updated_at: new Date().toISOString() };
  const debtNow = round2(card.debt);
  const cash = cashAllowanceView(card, today);
  next.cash_allowance = cash.config;
  next.cash_allowance_usage = { ...cash.usage };
  let cashUsed = cash.used;
  const cashLimit = cash.limit;
  let cashRemaining = cash.remaining;
  let cashExceeded = cash.exceeded;
  let cashDelta = 0;
  const cashChannelAllowed =
    cash.enabled &&
    operationType !== 'purchase' &&
    (cash.config.allowed_channels === 'both' || cash.config.allowed_channels === operationType);
  if (cashChannelAllowed) {
    cashUsed = round2(cash.used + amt);
    cashDelta = round2(cashUsed - cash.used);
    cashExceeded = cashUsed > cash.limit + 0.005;
    cashRemaining = round2(Math.max(0, cash.limit - cashUsed));
    next.cash_allowance_usage = { ...cash.usage, used: cashUsed };
  }
  let createdTranche = null;
  let createdSchedule = null;

  switch (card.type) {
    case 'fixed_cycle': {
      const st = Number.isFinite(Number(card.statement_amount))
        ? round2(card.statement_amount)
        : debtNow;
      const cur = Number.isFinite(Number(card.current_amount))
        ? round2(card.current_amount)
        : 0;
      next.statement_amount = st;
      next.current_amount = round2(cur + amt);
      next.debt = round2(st + next.current_amount);
      if (!isValidDateOnly(next.last_statement_date)) {
        next.last_statement_date = previousFixedStatementDate(
          Number(card.statement_day) || 1,
          today,
        );
      }
      break;
    }
    case 'floating_grace': {
      const wasInactive = debtNow <= 0.005 || !isValidDateOnly(card.due_date);
      next.debt = round2(debtNow + amt);
      if (wasInactive || input.recalc_due === true || hasOwn(input, 'spend_date')) {
        next.last_spend_date = spendDate;
        next.due_date = floatingGraceDueFrom(spendDate, card);
      }
      break;
    }
    case 'kubyshka': {
      next.debt = round2(debtNow + amt);
      if (!isValidDateOnly(next.due_date)) {
        next.due_date = addDays(spendDate, Number(card.default_days) || 6);
      }
      break;
    }
    case 'tranche_grace':
    case 'tranche_monthly': {
      let trancheDate;
      if (isValidDateOnly(input.tranche_date)) trancheDate = input.tranche_date;
      else if (card.type === 'tranche_monthly') trancheDate = monthlyTrancheDueDate(spendDate, card);
      else trancheDate = nextTrancheDefaultDate(today);
      const list = sortDated(card.tranches);
      createdTranche = { date: trancheDate, amount: amt };
      list.push(createdTranche);
      next.tranches = sortDated(list);
      next.debt = round2(debtNow + amt);
      break;
    }
    case 'installment_schedule': {
      next.debt = round2(debtNow + amt);
      if (card.installment_rule && card.installment_rule.interval) {
        const generated = buildInstallmentSchedule(amt, card.installment_rule, spendDate);
        if (generated.length) {
          createdSchedule = generated.map((it) => ({ date: it.date, amount: round2(it.amount) }));
          next.schedule = sortDated([
            ...(Array.isArray(card.schedule) ? card.schedule : []),
            ...generated,
          ]);
        }
      }
      break;
    }
    default: {
      next.debt = round2(debtNow + amt);
      break;
    }
  }

  const effect = buildCardSpendingEffect(card, next, {
    amount: amt,
    cashDelta,
    createdTranche,
    createdSchedule,
  });
  return {
    nextCards: cards.map((c, i) => (i === idx ? next : c)),
    result: {
      card: enrichCard(next, today),
      amount: amt,
      spend_date: spendDate,
      operation_type: operationType,
      cash_allowance_used: cashUsed,
      cash_allowance_limit: cashLimit,
      cash_allowance_remaining: cashRemaining,
      cash_allowance_exceeded: cashExceeded,
      card_effect: effect,
    },
  };
}

/** Откат траты по сохранённому card_effect (точный при отсутствии поздних изменений). */
export function reverseCardSpendingEffect(card, rawEffect) {
  const effect = rawEffect && typeof rawEffect === 'object' ? rawEffect : null;
  const next = { ...card, updated_at: new Date().toISOString() };
  if (!effect) return next;
  const amt = round2(Number(effect.amount) || 0);
  if (effect.kind === 'repayment') {
    const exact =
      Boolean(effect.after_sig) && cardRepaymentSignature(card) === effect.after_sig;
    if (exact && effect.before && typeof effect.before === 'object') {
      const b = effect.before;
      if (b.debt != null) next.debt = round2(Number(b.debt) || 0);
      for (const key of [
        'statement_amount',
        'current_amount',
        'last_statement_date',
        'next_due_date',
        'due_date',
        'last_spend_date',
      ]) {
        if (!hasOwn(b, key)) continue;
        next[key] = b[key] == null ? null : b[key];
      }
      if (hasOwn(b, 'tranches')) {
        next.tranches = Array.isArray(b.tranches) ? cloneValue(b.tranches) : [];
      }
      if (hasOwn(b, 'schedule')) {
        next.schedule = Array.isArray(b.schedule) ? cloneValue(b.schedule) : [];
      }
      return next;
    }
    // Карта менялась после погашения — возвращаем долг на сумму платежа.
    next.debt = round2((Number(card.debt) || 0) + amt);
    if (card.type === 'fixed_cycle') {
      next.current_amount = round2((Number(card.current_amount) || 0) + amt);
    }
    return next;
  }
  const exact = Boolean(effect.after_sig) && cardEffectSignature(card) === effect.after_sig;
  if (exact && effect.before && typeof effect.before === 'object') {
    const b = effect.before;
    if (card.type === 'fixed_cycle') {
      if (b.debt != null) next.debt = round2(b.debt);
      if (b.statement_amount != null) next.statement_amount = round2(b.statement_amount);
      if (b.current_amount != null) next.current_amount = round2(b.current_amount);
      next.last_statement_date = b.last_statement_date == null ? null : b.last_statement_date;
    } else if (card.type === 'floating_grace') {
      if (b.debt != null) next.debt = round2(b.debt);
      next.due_date = b.due_date == null ? null : b.due_date;
      next.last_spend_date = b.last_spend_date == null ? null : b.last_spend_date;
    } else if (card.type === 'kubyshka') {
      if (b.debt != null) next.debt = round2(b.debt);
      next.due_date = b.due_date == null ? null : b.due_date;
    } else if (b.debt != null) {
      next.debt = round2(b.debt);
    }
    if (b.cash_used != null) {
      next.cash_allowance_usage = { ...(next.cash_allowance_usage || {}), used: round2(b.cash_used) };
    }
    if (b.cash_allowance != null) next.cash_allowance = cloneValue(b.cash_allowance);
    if (effect.created_tranche) next.tranches = removeDatedItems(next.tranches, [effect.created_tranche]);
    if (Array.isArray(effect.created_schedule) && effect.created_schedule.length) {
      next.schedule = removeDatedItems(next.schedule, effect.created_schedule);
    }
    return next;
  }

  // Карта менялась после операции — безопасно снимаем только добавленный эффект.
  if (card.type === 'fixed_cycle') {
    const cur = Math.max(0, Number(card.current_amount) || 0);
    const cut = Math.min(cur, amt);
    next.current_amount = round2(cur - cut);
    next.debt = round2(Math.max(0, (Number(card.debt) || 0) - cut));
  } else {
    next.debt = round2(Math.max(0, (Number(card.debt) || 0) - amt));
    if ((card.type === 'floating_grace' || card.type === 'kubyshka') && next.debt <= 0.005) {
      next.debt = 0;
      next.due_date = null;
    }
  }
  if (effect.created_tranche) next.tranches = removeDatedItems(next.tranches, [effect.created_tranche]);
  if (Array.isArray(effect.created_schedule) && effect.created_schedule.length) {
    next.schedule = removeDatedItems(next.schedule, effect.created_schedule);
  }
  if (Number(effect.cash_delta) > 0 && next.cash_allowance_usage) {
    const used = Math.max(0, Number(next.cash_allowance_usage.used) || 0);
    next.cash_allowance_usage = {
      ...next.cash_allowance_usage,
      used: round2(Math.max(0, used - Number(effect.cash_delta))),
    };
  }
  return next;
}

/** Быстрое действие «+ трата / увеличить долг» с карточки + запись в ленту операций. */
export async function addSpending(rawInput) {
  await loadOwners();
  const input = asRecord(rawInput);
  const today = mskDateString();
  const categoryRaw =
    input.category === undefined || input.category === null || input.category === ''
      ? 'Прочее'
      : String(input.category).trim();
  if (!EXPENSE_CATEGORIES.includes(categoryRaw)) {
    throw bad('Неизвестная категория расхода', 'INVALID_CATEGORY');
  }
  const merchant = sanitizeText(
    String(input.merchant == null ? '' : input.merchant).trim(),
    120,
  ).trim();
  const note = sanitizeText(String(input.note == null ? '' : input.note).trim(), 500);

  const computed = await mutateCards((cards) => {
    const result = applySpendingToCards(cards, input, today);
    return { nextCards: result.nextCards, result: result.result };
  });

  const txRecord = makeAutoTransaction({
    type: 'expense',
    amount: computed.amount,
    category: categoryRaw,
    merchant,
    note,
    date: computed.spend_date,
    card_id: Number(input.id),
    card_effect: computed.card_effect,
  });

  try {
    const added = await addTransactionRecord(txRecord);
    return {
      ...computed,
      transaction: added.transaction,
      month: added.month,
    };
  } catch (err) {
    try {
      await rollbackAppliedCardEffect(Number(input.id), computed.card_effect);
    } catch (rollbackErr) {
      console.error('addSpending rollback card failed', rollbackErr);
    }
    throw err;
  }
}

/** Быстрое редактирование долга и/или даты без полной формы. */
export async function quickEditCard(rawInput) {
  await loadOwners();
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isFinite(id)) throw bad('Не указан id карты', 'INVALID_ID');
  if (!hasOwn(input, 'debt') && !hasOwn(input, 'due_date')) {
    throw bad('Нет полей для обновления', 'NO_FIELDS');
  }
  const today = mskDateString();
  return mutateCards((cards) => {
    const idx = cards.findIndex((c) => Number(c.id) === id);
    if (idx < 0) throw bad('Карта не найдена', 'NOT_FOUND');
    const card = cards[idx];
    const next = { ...card, updated_at: new Date().toISOString() };

    if (hasOwn(input, 'debt')) {
      const parsed = parseAmount(input.debt);
      if (parsed === null) throw bad('Некорректная сумма долга', 'INVALID_AMOUNT');
      const debt = round2(parsed);
      if (card.type === 'fixed_cycle') {
        const st = Number.isFinite(Number(card.statement_amount))
          ? round2(card.statement_amount)
          : round2(card.debt);
        if (debt <= st) {
          next.statement_amount = debt;
          next.current_amount = 0;
        } else {
          next.statement_amount = st;
          next.current_amount = round2(debt - st);
        }
        next.debt = debt;
        if (!isValidDateOnly(next.last_statement_date)) {
          next.last_statement_date = previousFixedStatementDate(
            Number(card.statement_day) || 1,
            today,
          );
        }
      } else {
        next.debt = debt;
        if (next.debt <= 0.005 && card.type === 'floating_grace') {
          next.debt = 0;
          next.due_date = null;
        }
        if (next.debt <= 0.005 && card.type === 'kubyshka') {
          next.debt = 0;
        }
      }
    }

    if (hasOwn(input, 'due_date')) {
      const rawDate = String(input.due_date ?? '').trim();
      const date = isValidDateOnly(rawDate) ? rawDate : null;
      if (card.type === 'fixed_cycle') {
        if (date) next.next_due_date = date;
      } else if (isEndOfMonthType(card.type)) {
        if (date) next.due_date = date;
      } else if (card.type === 'floating_grace') {
        next.due_date = next.debt > 0.005 ? date : null;
      } else if (card.type === 'kubyshka') {
        next.due_date = date;
      } else if (isTrancheType(card.type)) {
        const list = sortDated(next.tranches);
        if (date && list.length) {
          list[0].date = date;
          next.tranches = sortDated(list);
        }
      } else if (card.type === 'installment_schedule') {
        const list = sortDated(next.schedule);
        if (date && list.length) {
          list[0].date = date;
          next.schedule = sortDated(list);
        }
      }
    }

    return {
      nextCards: cards.map((c, i) => (i === idx ? next : c)),
      result: { card: enrichCard(next, today) },
    };
  });
}

/** Сплит: распределить разницу по будущим платежам или выделить «вне графика». */
export async function reconcileSplit(rawInput) {
  await loadOwners();
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isFinite(id)) throw bad('Не указан id карты', 'INVALID_ID');
  const action = String(input.action || '').trim();
  if (action !== 'distribute' && action !== 'separate') {
    throw bad('Неизвестное действие для Сплита', 'INVALID_ACTION');
  }
  const today = mskDateString();

  return mutateCards((cards) => {
    const idx = cards.findIndex((c) => Number(c.id) === id);
    if (idx < 0) throw bad('Карта не найдена', 'NOT_FOUND');
    const card = cards[idx];
    if (card.type !== 'installment_schedule') {
      throw bad('Действие доступно только для графика списаний', 'INVALID_TYPE');
    }
    const schedule = sortDated(card.schedule);
    const scheduleTotal = round2(schedule.reduce((sum, s) => sum + s.amount, 0));
    const debt = round2(card.debt);
    const next = { ...card, updated_at: new Date().toISOString() };

    if (action === 'distribute') {
      if (!schedule.length) throw bad('Нет графика для распределения', 'NO_SCHEDULE');
      if (scheduleTotal <= 0) throw bad('Сумма графика должна быть больше нуля', 'NO_SCHEDULE');
      if (debt <= 0) throw bad('Долг уже равен нулю', 'NOT_ACTIVE');
      const factor = debt / scheduleTotal;
      const scaled = schedule.map((item) => ({
        date: item.date,
        amount: round2(item.amount * factor),
      }));
      const sumScaled = round2(scaled.reduce((sum, s) => sum + s.amount, 0));
      const remainder = round2(debt - sumScaled);
      if (scaled.length) {
        scaled[scaled.length - 1].amount = round2(scaled[scaled.length - 1].amount + remainder);
      }
      if (scaled.some((s) => s.amount <= 0)) {
        throw bad('Не удалось распределить сумму по графику', 'DISTRIBUTE_FAILED');
      }
      next.schedule = sortDated(scaled);
      next.off_schedule_amount = 0;
      next.off_schedule_note = '';
    } else {
      const rawAmount = input.amount;
      let amount;
      if (rawAmount === undefined || rawAmount === null || rawAmount === '') {
        amount = round2(debt - scheduleTotal);
      } else {
        amount = parseAmount(rawAmount);
        if (amount === null) throw bad('Некорректная сумма вне графика', 'INVALID_AMOUNT');
      }
      if (amount < 0) amount = 0;
      next.off_schedule_amount = round2(amount);
      const note = hasOwn(input, 'note')
        ? sanitizeText(String(input.note ?? '').trim(), 200)
        : '';
      next.off_schedule_note = note || card.off_schedule_note || 'Проценты/комиссия вне графика';
      next.debt = round2(scheduleTotal + next.off_schedule_amount);
    }

    return {
      nextCards: cards.map((c, i) => (i === idx ? next : c)),
      result: { card: enrichCard(next, today) },
    };
  });
}

export async function undoPayment(rawInput) {
  await loadOwners();
  const input = asRecord(rawInput);
  const wantId = input.history_id ? String(input.history_id) : null;
  const history = await getAllHistory();
  const entry = wantId ? history.find((h) => h && h.id === wantId) : history[0];
  if (!entry) throw bad('Платёж не найден в истории', 'NOT_FOUND');
  if (!entry.before || typeof entry.before !== 'object') {
    throw bad('Для этого платежа нет снимка для отмены', 'NO_SNAPSHOT');
  }
  const restoredSource = entry.before;
  const result = await mutateCards((cards) => {
    const idx = cards.findIndex((c) => Number(c.id) === Number(entry.card_id));
    if (idx < 0) throw bad('Карта не найдена', 'NOT_FOUND');
    const restored = { ...restoredSource, updated_at: new Date().toISOString() };
    return {
      nextCards: cards.map((c, i) => (i === idx ? restored : c)),
      result: { card: enrichCard(restored, mskDateString()), entry_id: entry.id },
    };
  });
  let removedTransactionId = null;
  if (entry.transaction_id) {
    const foundTx = await getTransactionById(String(entry.transaction_id), '');
    if (foundTx && foundTx.transaction) {
      const linked = foundTx.transaction;
      if (linked.account_id != null || linked.to_account_id != null) {
        await applyAccountTransaction(linked, -1);
      }
      const removedTx = await removeTransactionRecord(linked.id, foundTx.month);
      if (removedTx) removedTransactionId = linked.id;
    }
  }
  await removeHistoryEntry(entry.id);
  return {
    undone: true,
    card: result.card,
    entry_id: result.entry_id,
    transaction_id: removedTransactionId,
  };
}

/* ---------------- Настройки / бэкап ---------------- */

export async function updateSettings(rawInput) {
  await loadOwners();
  const input = asRecord(rawInput);
  const saved = await mutateSettings((current) => {
    const next = { ...current };
    if (hasOwn(input, 'rate')) {
      const rate = Number(String(input.rate ?? '').replace(',', '.'));
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        throw bad('Ставка должна быть числом от 0 до 100', 'INVALID_RATE');
      }
      next.rate = Math.round(rate * 10000) / 10000;
    }
    if (hasOwn(input, 'savings_override')) {
      const raw = input.savings_override;
      if (raw === null || raw === undefined || raw === '') {
        next.savings_override = null;
      } else {
        const value = parseAmount(raw);
        if (value === null) throw bad('Некорректная сумма на счёте', 'INVALID_AMOUNT');
        next.savings_override = value;
      }
    }
    if (hasOwn(input, 'notification_hour_msk')) {
      const hour = Number(input.notification_hour_msk);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
        throw bad('Час уведомлений: целое число 0–23', 'INVALID_HOUR');
      }
      next.notification_hour_msk = hour;
    }
    if (hasOwn(input, 'report_enabled')) {
      next.report_enabled = Boolean(input.report_enabled);
    }
    if (hasOwn(input, 'receipt_api_token')) {
      const rawToken = String(input.receipt_api_token == null ? '' : input.receipt_api_token).trim();
      if (rawToken.length > 512) {
        throw bad('Токен проверки чеков слишком длинный (максимум 512 символов)', 'INVALID_TOKEN');
      }
      if (rawToken) next.receipt_api_token = rawToken;
      else delete next.receipt_api_token;
    }
    if (hasOwn(input, 'yandex_backup_mode')) {
      const rawMode = String(input.yandex_backup_mode == null ? '' : input.yandex_backup_mode).trim();
      if (rawMode !== 'telegram' && rawMode !== 'yandex_disk') {
        throw bad('Некорректный режим синхронизации и бэкапов', 'INVALID_SYNC_MODE');
      }
      next.yandex_backup_mode = rawMode;
    }
    if (hasOwn(input, 'yandex_backup_token')) {
      const rawYandexToken = String(
        input.yandex_backup_token == null ? '' : input.yandex_backup_token,
      ).trim();
      if (rawYandexToken.length > 512) {
        throw bad('Токен Яндекс Диска слишком длинный (максимум 512 символов)', 'INVALID_TOKEN');
      }
      if (/[\r\n\0]/.test(rawYandexToken)) {
        throw bad('Токен Яндекс Диска содержит недопустимые символы', 'INVALID_TOKEN');
      }
      if (rawYandexToken) next.yandex_backup_token = rawYandexToken;
      else delete next.yandex_backup_token;
    }
    return { next, result: next };
  });

  const { cards } = await ensureSeeded();
  const today = mskDateString();
  const totals = computeTotals(cards);
  const savings = computeSavings(totals.total, saved, today);
  const savingsHistoryEntry = await recordSavingsMonth({ today, savings });
  return {
    settings: sanitizeSettingsForClient(saved),
    savings_history_entry: savingsHistoryEntry,
  };
}

export async function updateOwners(rawInput) {
  const input = asRecord(rawInput);
  const current = await loadOwners();
  const nextOwners = normalizeOwners(input.owners);
  if (!nextOwners) {
    throw bad('Проверьте список владельцев: имена не пустые (до 40 символов), ключи уникальны', 'INVALID_OWNERS');
  }
  const nextKeys = new Set(nextOwners.map((o) => o.key));
  const removed = current.filter((o) => !nextKeys.has(o.key)).map((o) => o.key);
  let targetKey = String(input.reassignTo ?? '').trim();
  if (!targetKey || !nextKeys.has(targetKey)) targetKey = nextOwners[0].key;

  const { cards } = await ensureSeeded();
  let reassigned = 0;
  if (cards.some((c) => c && !nextKeys.has(c.owner))) {
    const res = await mutateCards((list) => {
      let count = 0;
      const nextCards = list.map((c) => {
        if (c && !nextKeys.has(c.owner)) {
          count++;
          return { ...c, owner: targetKey, updated_at: new Date().toISOString() };
        }
        return c;
      });
      return { nextCards, result: { reassigned: count } };
    });
    reassigned = res && typeof res.reassigned === 'number' ? res.reassigned : 0;
  }
  await saveOwners(nextOwners);
  currentOwners = nextOwners;
  currentOwnerLabels = ownersToMap(nextOwners);
  return { owners: nextOwners, reassigned, reassigned_to: targetKey, removed };
}

export async function buildBackup() {
  const owners = await loadOwners();
  const { cards, settings, savings_history: savingsHistory, subscriptions, accounts } =
    await ensureSeeded();
  const history = await getAllHistory();
  const transactions = await getAllTransactions();
  const backupSettings = { ...settings };
  delete backupSettings.receipt_api_token;
  delete backupSettings.yandex_backup_token;
  return {
    app: 'cardminder',
    version: 1,
    exported_at: new Date().toISOString(),
    cards,
    subscriptions: Array.isArray(subscriptions) ? subscriptions : [],
    accounts: Array.isArray(accounts) ? accounts : [],
    transactions,
    settings: backupSettings,
    owners,
    history,
    savings_history: savingsHistory,
  };
}

/** Отправляет JSON-бэкап документом в чат бота (владельцу или в указанный чат). */
export async function sendBackupToChat(chatId = OWNER_ID) {
  const backup = await buildBackup();
  const json = JSON.stringify(backup, null, 2);
  const filename = `cardminder-backup-${mskDateString()}.json`;
  const savedAt = new Date().toISOString();
  let msg;
  try {
    msg = await api.sendDocument({
      chat_id: chatId,
      document: new InputFile(utf8Encode(json), filename, { type: 'application/json' }),
      caption: `💾 Бэкап CardMinder: карт — ${backup.cards.length}, счетов — ${backup.accounts.length}, операций — ${backup.transactions.length}, история — ${backup.history.length}, месяцев доходности — ${backup.savings_history.length}`,
    });
  } catch (err) {
    await mutateSettings((current) => ({
      next: {
        ...current,
        last_backup_error: String(err?.description || err?.message || err),
      },
      result: null,
    }));
    throw err;
  }
  await mutateSettings((current) => ({
    next: {
      ...current,
      last_backup_at: savedAt,
      last_backup_error: null,
    },
    result: null,
  }));
  return {
    sent: true,
    filename,
    last_backup_at: savedAt,
    cards: backup.cards.length,
    subscriptions: backup.subscriptions.length,
    accounts: backup.accounts.length,
    transactions: backup.transactions.length,
    history: backup.history.length,
    savings_history: backup.savings_history.length,
    message_id: msg && msg.message_id != null ? msg.message_id : null,
  };
}

/** Сводка для /status и вкладки «Бэкап». */
export async function getStatusSummary() {
  const state = await buildState();
  const s = state.settings || {};
  const lastRun = s.last_daily_run || null;
  return {
    today: state.today,
    cards_total: state.cards.length,
    cards_active: state.cards.filter((c) => c.active).length,
    total_debt: state.totals.total,
    last_daily_run: lastRun,
    last_backup_at: s.last_backup_at || null,
    last_backup_error: s.last_backup_error || null,
    notification_log_size: (state.notification_log || []).length,
  };
}

export async function restoreBackup(rawInput) {
  let payload = rawInput;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      throw bad('Файл не является корректным JSON', 'INVALID_BACKUP');
    }
  }
  const rec = asRecord(payload);
  if (hasOwn(rec, 'backup') && !Array.isArray(rec.cards)) payload = rec.backup;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      throw bad('Файл не является корректным JSON', 'INVALID_BACKUP');
    }
  }
  const data = asRecord(payload);
  if (!Array.isArray(data.cards)) {
    throw bad('В бэкапе нет массива cards', 'INVALID_BACKUP');
  }

  const existingOwners = await loadOwners();
  const explicitOwners = normalizeOwners(data.owners);
  const incomingOwners = explicitOwners || existingOwners;
  const incomingOwnerKeys = new Set(incomingOwners.map((o) => o.key));
  const fallbackOwner = incomingOwners[0].key;

  const seen = new Set();
  const cards = data.cards.map((raw, idx) => {
    const c = asRecord(raw);
    const id = Number(c.id);
    if (!Number.isFinite(id) || id <= 0 || !Number.isInteger(id)) {
      throw bad(`cards[${idx}].id некорректен`, 'INVALID_BACKUP');
    }
    if (seen.has(id)) throw bad(`Повторяющийся id карты ${id}`, 'INVALID_BACKUP');
    seen.add(id);
    const rawOwner = String(c.owner ?? '').trim();
    let owner;
    if (incomingOwnerKeys.has(rawOwner)) {
      owner = rawOwner;
    } else if (explicitOwners) {
      owner = fallbackOwner;
    } else {
      throw bad('Неизвестный владелец карты в бэкапе', 'INVALID_OWNER');
    }
    const type = String(c.type ?? '');
    if (!CARD_TYPES.includes(type)) {
      throw bad(`cards[${idx}].type неизвестен`, 'INVALID_BACKUP');
    }
    const name = String(c.name ?? '').trim();
    if (!name) throw bad(`cards[${idx}].name пуст`, 'INVALID_BACKUP');
    const debt = round2(c.debt);
    if (!Number.isFinite(debt) || debt < 0) {
      throw bad(`cards[${idx}].debt некорректен`, 'INVALID_BACKUP');
    }
    const out = { ...c, id, owner, type, name, debt };
    if (c.credit_limit !== undefined) {
      const cl = round2(c.credit_limit);
      out.credit_limit = Number.isFinite(cl) && cl >= 0 ? cl : 0;
    }
    if (c.reminder_days !== undefined) {
      const rd = normalizeReminderDays(c.reminder_days);
      if (rd) out.reminder_days = rd;
      else delete out.reminder_days;
    }
    if (c.cash_allowance !== undefined && c.cash_allowance !== null) {
      try {
        out.cash_allowance = cashAllowanceConfig(c.cash_allowance, null);
      } catch (err) {
        throw bad(`cards[${idx}].cash_allowance некорректен`, 'INVALID_BACKUP');
      }
    }
    if (c.cash_allowance_usage && typeof c.cash_allowance_usage === 'object') {
      const u = c.cash_allowance_usage;
      const used = Number(u.used);
      out.cash_allowance_usage = {
        period_key: typeof u.period_key === 'string' ? u.period_key : '',
        first_period_key: typeof u.first_period_key === 'string' ? u.first_period_key : '',
        used: Number.isFinite(used) && used >= 0 ? round2(used) : 0,
      };
    }
    if (c.installment_rule !== undefined) {
      out.installment_rule = normalizeInstallmentRule(c.installment_rule, null);
    }
    if (c.grace_extension_days !== undefined) {
      const ged = Number(c.grace_extension_days);
      out.grace_extension_days = Number.isFinite(ged)
        ? Math.max(0, Math.min(3650, Math.round(ged)))
        : 0;
    }
    if (c.grace_extension_cost !== undefined) {
      const gec = Number(c.grace_extension_cost);
      out.grace_extension_cost = Number.isFinite(gec) && gec > 0 ? round2(gec) : null;
    }
    return out;
  });

  const seenSubscriptions = new Set();
  const subscriptionOwnerMap = ownersToMap(incomingOwners);
  const subscriptions = (Array.isArray(data.subscriptions) ? data.subscriptions : []).map(
    (raw, idx) => {
      const s = asRecord(raw);
      const id = Number(s.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw bad(`subscriptions[${idx}].id некорректен`, 'INVALID_BACKUP');
      }
      if (seenSubscriptions.has(id)) {
        throw bad(`Повторяющийся id подписки ${id}`, 'INVALID_BACKUP');
      }
      seenSubscriptions.add(id);
      try {
        return normalizeSubscriptionRecord({ ...s, id }, null, mskDateString(), subscriptionOwnerMap);
      } catch (err) {
        const code = err && err.parameters && err.parameters.code
          ? err.parameters.code
          : 'INVALID_SUBSCRIPTION';
        throw bad(`subscriptions[${idx}] некорректен (${code})`, 'INVALID_BACKUP');
      }
    },
  );

  const seenAccounts = new Set();
  let primarySavingsSeen = false;
  const accounts = (Array.isArray(data.accounts) ? data.accounts : []).map((raw, idx) => {
    const a = asRecord(raw);
    const id = Number(a.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw bad(`accounts[${idx}].id некорректен`, 'INVALID_BACKUP');
    }
    if (seenAccounts.has(id)) throw bad(`Повторяющийся id счёта ${id}`, 'INVALID_BACKUP');
    seenAccounts.add(id);
    let normalized;
    try {
      normalized = normalizeAccountRecord(
        a,
        {
          id,
          created_at: typeof a.created_at === 'string' ? a.created_at : undefined,
          updated_at: typeof a.updated_at === 'string' ? a.updated_at : undefined,
        },
        { id },
      );
    } catch (err) {
      throw bad(
        `accounts[${idx}] некорректен (${(err && err.parameters && err.parameters.code) || 'INVALID'})`,
        'INVALID_BACKUP',
      );
    }
    if (normalized.is_primary_savings) {
      if (primarySavingsSeen) normalized.is_primary_savings = false;
      else primarySavingsSeen = true;
    }
    normalized.id = id;
    return normalized;
  });

  const seenTransactions = new Set();
  const transactions = (Array.isArray(data.transactions) ? data.transactions : []).map((raw, idx) => {
    let normalized;
    try {
      normalized = normalizeTransactionRecord(raw, idx);
    } catch (err) {
      throw bad(
        err && err.description ? err.description : `transactions[${idx}] некорректен`,
        'INVALID_BACKUP',
      );
    }
    if (seenTransactions.has(normalized.id)) {
      throw bad(`Повторяющийся id операции ${normalized.id}`, 'INVALID_BACKUP');
    }
    seenTransactions.add(normalized.id);
    return normalized;
  });

  const existingSettingsForRestore = await getSettings();
  const preservedReceiptApiToken =
    existingSettingsForRestore.receipt_api_token != null
      ? String(existingSettingsForRestore.receipt_api_token)
      : '';
  const preservedYandexBackupToken =
    existingSettingsForRestore.yandex_backup_token != null
      ? String(existingSettingsForRestore.yandex_backup_token)
      : '';
  const preservedYandexBackupMode =
    existingSettingsForRestore.yandex_backup_mode === 'yandex_disk' ? 'yandex_disk' : 'telegram';
  const preservedYandexBackupLastSync =
    existingSettingsForRestore.yandex_backup_last_sync &&
    typeof existingSettingsForRestore.yandex_backup_last_sync === 'object'
      ? existingSettingsForRestore.yandex_backup_last_sync
      : null;
  const settingsIn = asRecord(data.settings);
  const rateNum = Number(settingsIn.rate);
  const overrideRaw = settingsIn.savings_override;
  const overrideNum =
    overrideRaw === null || overrideRaw === undefined || overrideRaw === ''
      ? null
      : parseAmount(overrideRaw);
  const settings = {
    rate: Number.isFinite(rateNum) && rateNum >= 0 && rateNum <= 100 ? rateNum : 16.5,
    savings_override: overrideNum,
    yandex_backup_mode: preservedYandexBackupMode,
    yandex_backup_last_sync: preservedYandexBackupLastSync,
  };
  if (preservedReceiptApiToken) settings.receipt_api_token = preservedReceiptApiToken;
  if (preservedYandexBackupToken) settings.yandex_backup_token = preservedYandexBackupToken;

  const history = Array.isArray(data.history) ? data.history.slice(0, 1000) : [];
  const savingsHistory = Array.isArray(data.savings_history)
    ? data.savings_history
        .filter(
          (h) =>
            h &&
            typeof h.month === 'string' &&
            /^\d{4}-\d{2}$/.test(h.month) &&
            Number.isFinite(Number(h.amount)),
        )
        .slice(0, 120)
    : [];

  const snapshot = {
    cards: (await ensureSeeded()).cards,
    subscriptions: (await ensureSeeded()).subscriptions,
    accounts: await getAccounts(),
    transactions: await getAllTransactions(),
    settings: await getSettings(),
    savingsHistory: await getSavingsHistory(),
    history: await getAllHistory(),
    owners: await getOwners(),
  };

  try {
    await saveOwners(incomingOwners);
    await saveCards(cards);
    await saveSubscriptions(subscriptions);
    await saveAccounts(accounts);
    await replaceAllTransactions(transactions);
    await saveSettings(settings);
    await replaceHistory(history);
    await saveSavingsHistory(savingsHistory);
  } catch (err) {
    console.error('restoreBackup failed, rolling back', err);
    try {
      await saveOwners(snapshot.owners);
      await saveCards(snapshot.cards);
      await saveSubscriptions(snapshot.subscriptions);
      await saveAccounts(snapshot.accounts);
      await replaceAllTransactions(snapshot.transactions);
      await saveSettings(snapshot.settings);
      await replaceHistory(snapshot.history);
      await saveSavingsHistory(snapshot.savingsHistory);
    } catch (rollbackErr) {
      console.error('restoreBackup rollback failed', rollbackErr);
    }
    throw bad('Не удалось импортировать бэкап — данные возвращены как были', 'RESTORE_FAILED');
  }

  currentOwners = incomingOwners;
  currentOwnerLabels = ownersToMap(incomingOwners);
  return {
    restored: true,
    cards: cards.length,
    subscriptions: subscriptions.length,
    accounts: accounts.length,
    transactions: transactions.length,
    history: history.length,
    savings_history: savingsHistory.length,
    settings: sanitizeSettingsForClient(settings),
    owners: incomingOwners,
  };
}

export async function sendTestNotification() {
  const state = await buildState();
  const nearest = state.cards.filter((c) => c.active && c.due_date_effective).slice(0, 3);
  const lines = [
    '🔔 <b>Тестовое уведомление CardMinder</b>',
    '',
    `Общий долг: <b>${formatMoney(state.totals.total)}</b>`,
  ];
  if (nearest.length) {
    lines.push('', '<b>Ближайшие платежи:</b>');
    for (const c of nearest) {
      lines.push(
        `• ${escapeHtml(c.name)} — ${formatMoney(c.amount_due)} до ${formatDateRu(c.due_date_effective)}`,
      );
    }
  }
  await api.sendMessage({
    chat_id: OWNER_ID,
    text: lines.join('\n'),
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📱 Открыть Mini App', web_app: { url: MINI_APP_URL } }],
      ],
    },
  });
  return { sent: true };
}

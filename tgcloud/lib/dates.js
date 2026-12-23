// Работа с датами в часовом поясе Europe/Moscow (UTC+3, без перехода на летнее время).
// Все даты дедлайнов — строки YYYY-MM-DD (календарный день по Москве).

export const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function dateOnly(y, m, d) {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function mskDateString(nowMs = Date.now()) {
  return new Date(nowMs + MSK_OFFSET_MS).toISOString().slice(0, 10);
}

export function mskNowParts(nowMs = Date.now()) {
  const dt = new Date(nowMs + MSK_OFFSET_MS);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
    hour: dt.getUTCHours(),
    minute: dt.getUTCMinutes(),
    weekday: dt.getUTCDay(),
  };
}

export function parseDateOnly(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (d > daysInMonth(y, mo)) return null;
  return { y, m: mo, d };
}

export function isValidDateOnly(value) {
  return parseDateOnly(value) !== null;
}

export function dateToMs(value) {
  const p = parseDateOnly(value);
  if (!p) return NaN;
  return Date.UTC(p.y, p.m - 1, p.d);
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function lastDayOfMonth(year, month) {
  return dateOnly(year, month, daysInMonth(year, month));
}

export function addDays(value, days) {
  const p = parseDateOnly(value);
  if (!p) return null;
  const ms = Date.UTC(p.y, p.m - 1, p.d) + Number(days) * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
  const a = dateToMs(from);
  const b = dateToMs(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / DAY_MS);
}

export function addMonthsParts(year, month, delta) {
  let total = year * 12 + (month - 1) + delta;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return { y, m };
}

function clampDay(year, month, day) {
  return Math.min(Math.max(1, Number(day) || 1), daysInMonth(year, month));
}

// fixed_cycle: день выписки statement_day, платёж due_day следующего месяца.
export function computeFixedNextDue(statementDay, dueDay, today) {
  const p = parseDateOnly(today);
  if (!p) return null;
  let sy = p.y;
  let sm = p.m;
  const st = clampDay(sy, sm, statementDay);
  if (p.d > st) {
    const next = addMonthsParts(sy, sm, 1);
    sy = next.y;
    sm = next.m;
  }
  const dueMonth = addMonthsParts(sy, sm, 1);
  return dateOnly(dueMonth.y, dueMonth.m, clampDay(dueMonth.y, dueMonth.m, dueDay));
}

export function nextFixedDueAfter(currentDue, dueDay, today) {
  const p = parseDateOnly(currentDue) || parseDateOnly(today);
  if (!p) return null;
  let cursor = addMonthsParts(p.y, p.m, 1);
  let cand = dateOnly(cursor.y, cursor.m, clampDay(cursor.y, cursor.m, dueDay));
  let guard = 0;
  while (cand <= today && guard < 36) {
    cursor = addMonthsParts(cursor.y, cursor.m, 1);
    cand = dateOnly(cursor.y, cursor.m, clampDay(cursor.y, cursor.m, dueDay));
    guard++;
  }
  return cand;
}

// end_of_month_offset: последний день месяца минус offset_days.
export function computeEndOfMonthDue(year, month, offsetDays) {
  const last = daysInMonth(year, month);
  const offset = Math.max(0, Math.min(Number(offsetDays) || 0, last - 1));
  return dateOnly(year, month, last - offset);
}

export function computeNextEndOfMonthDue(today, offsetDays) {
  const p = parseDateOnly(today);
  if (!p) return null;
  let y = p.y;
  let m = p.m;
  let cand = computeEndOfMonthDue(y, m, offsetDays);
  let guard = 0;
  while (cand < today && guard < 24) {
    const next = addMonthsParts(y, m, 1);
    y = next.y;
    m = next.m;
    cand = computeEndOfMonthDue(y, m, offsetDays);
    guard++;
  }
  return cand;
}

export function nextEndOfMonthDueAfter(currentDue, offsetDays, today) {
  const p = parseDateOnly(currentDue) || parseDateOnly(today);
  if (!p) return null;
  let cursor = addMonthsParts(p.y, p.m, 1);
  let cand = computeEndOfMonthDue(cursor.y, cursor.m, offsetDays);
  let guard = 0;
  while (cand <= today && guard < 24) {
    cursor = addMonthsParts(cursor.y, cursor.m, 1);
    cand = computeEndOfMonthDue(cursor.y, cursor.m, offsetDays);
    guard++;
  }
  return cand;
}

// Фактический крайний срок банка для end_of_month_offset — последний день месяца.
export function actualBankDeadline(dueDate) {
  const p = parseDateOnly(dueDate);
  if (!p) return null;
  return lastDayOfMonth(p.y, p.m);
}

export function dayOfMonth(today) {
  const p = parseDateOnly(today);
  return p ? p.d : 1;
}

export function monthLength(today) {
  const p = parseDateOnly(today);
  return p ? daysInMonth(p.y, p.m) : 30;
}

// Ежемесячный отчёт по доходности: за 2 дня до конца месяца
// (в феврале — 28/29 числа, в 30-дневном месяце — 28-го, в 31-дневном — 29-го).
export function isMonthlyReportDay(today) {
  const p = parseDateOnly(today);
  if (!p) return false;
  const dim = daysInMonth(p.y, p.m);
  if (p.m === 2) return p.d === dim;
  return p.d === dim - 2;
}

export function formatDateRu(value) {
  const p = parseDateOnly(value);
  if (!p) return '—';
  return `${pad2(p.d)}.${pad2(p.m)}.${p.y}`;
}

// Уведомления Telegram для OWNER_ID: напоминания о погашении, лимитах,
// минимальном платеже и ежемесячный отчёт по доходности.

import { api, kv } from 'sdk';
import { OWNER_ID, MINI_APP_URL } from './config.js';
import {
  mskNowParts,
  formatDateRu,
  isMonthlyReportDay,
} from './dates.js';
import { escapeHtml, formatMoney } from './format.js';
import { buildState, recordSavingsMonth, paymentReminderOffsets } from './cards.js';
import {
  appendNotificationLog,
  mutateSettings,
  saveSnoozeMap,
  saveDigestMap,
  getSnoozedEvents,
} from './store.js';

function openAppButton() {
  return { text: '📱 Открыть Mini App', web_app: { url: MINI_APP_URL } };
}

/** Клавиатура дайджеста: оплата/частично по картам, snooze и открытие Mini App. */
export function buildDigestKeyboard(events, snoozeToken) {
  const rows = [];
  const seen = new Set();
  for (const ev of events || []) {
    if (ev.kind !== 'payment' || !ev.cardId || ev.paid) continue;
    const cardId = Number(ev.cardId);
    if (seen.has(cardId)) continue;
    seen.add(cardId);
    rows.push([
      {
        text: `✅ Погасил полностью: ${ev.cardName}`.slice(0, 64),
        callback_data: `paid:${cardId}`,
      },
      {
        text: '✏️ Частично',
        web_app: { url: `${MINI_APP_URL}?card=${cardId}&pay=partial` },
      },
    ]);
  }
  const hasUnpaid = (events || []).some((ev) => !ev.paid);
  if (snoozeToken && hasUnpaid) {
    rows.push([{ text: '⏰ Отложить на завтра', callback_data: `snooze:${snoozeToken}` }]);
  }
  rows.push([openAppButton()]);
  return { inline_keyboard: rows };
}

async function sendHtml(text, replyMarkup) {
  return api.sendMessage({
    chat_id: OWNER_ID,
    text,
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

function formatMskDateTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return String(iso || '—');
  const d = new Date(t + 3 * 60 * 60 * 1000);
  const date = formatDateRu(d.toISOString().slice(0, 10));
  const time = d.toISOString().slice(11, 16);
  return `${date} ${time} МСК`;
}

/** Записывает статус последнего ежедневного запуска в настройки. */
export async function recordDailyRun(info) {
  const entry = {
    ok: Boolean(info.ok),
    at: info.at || new Date().toISOString(),
    ...info,
  };
  await mutateSettings((current) => ({
    next: { ...current, last_daily_run: entry },
    result: null,
  }));
  return entry;
}

/** Уведомляет владельца об ошибке cron-задачи и сохраняет статус. */
export async function sendCronErrorAlert(taskName, err) {
  const msg = String(err?.description || err?.message || err || 'неизвестная ошибка');
  const at = new Date().toISOString();
  if (taskName === 'runDaily') {
    await recordDailyRun({ ok: false, at, error: msg, task: taskName });
  } else {
    try {
      await mutateSettings((current) => ({
        next: { ...current, last_backup_error: msg },
        result: null,
      }));
    } catch (storeErr) {
      console.warn('sendCronErrorAlert: settings update failed', storeErr);
    }
  }
  try {
    await api.sendMessage({
      chat_id: OWNER_ID,
      text: [
        `⚠️ <b>CardMinder: ошибка задачи ${escapeHtml(taskName)}</b>`,
        `<code>${escapeHtml(msg)}</code>`,
        `Время: ${formatMskDateTime(at)}`,
      ].join('\n'),
      parse_mode: 'HTML',
    });
  } catch (alertErr) {
    console.error('sendCronErrorAlert failed', alertErr?.description || String(alertErr));
  }
  return msg;
}

function urgencyEmoji(card) {
  if (card.type === 'kubyshka') return '🏦';
  if (card.days_left !== null && card.days_left < 0) return '🚨';
  if (card.urgency === 'red') return '🔴';
  if (card.urgency === 'yellow') return '🟡';
  return '🟢';
}

export function buildPaymentReminderText(card) {
  const lines = [
    `${urgencyEmoji(card)} <b>${escapeHtml(card.name)}</b> · ${escapeHtml(card.owner_label)}`,
    `К оплате: <b>${formatMoney(card.amount_due)}</b>`,
    `Дедлайн: <b>${formatDateRu(card.due_date_effective)}</b>`,
  ];
  if (card.actual_due_date) {
    lines.push(`Фактический срок банка: ${formatDateRu(card.actual_due_date)}`);
  }
  if (card.amount_due !== card.debt) {
    lines.push(`Общий остаток долга: ${formatMoney(card.debt)}`);
  }
  if (card.days_left < 0) {
    lines.push(`⚠️ Просрочено на ${-card.days_left} дн.`);
  } else if (card.days_left === 0) {
    lines.push('⚠️ Платить нужно сегодня!');
  } else if (card.days_left === 1) {
    lines.push('⏰ Остался 1 день.');
  } else {
    lines.push(`До дедлайна: ${card.days_left} дн.`);
  }
  if (
    Number(card.grace_penalty) > 0 &&
    Number(card.debt) > 0 &&
    card.days_left !== null &&
    card.days_left >= 0 &&
    card.days_left <= 3
  ) {
    lines.push(`Цена пропуска грейса: ~${formatMoney(Number(card.grace_penalty))}`);
  }
  if (card.type === 'kubyshka' && card.note) {
    lines.push(escapeHtml(card.note));
  }
  if (
    (card.type === 'tranche_grace' || card.type === 'tranche_monthly') &&
    Array.isArray(card.next_items) &&
    card.next_items.length
  ) {
    lines.push('', '<b>Транши:</b>');
    for (const t of card.next_items.slice(0, 6)) {
      lines.push(`• ${formatDateRu(t.date)} — ${formatMoney(t.amount)}`);
    }
  }
  if (
    card.type === 'installment_schedule' &&
    Array.isArray(card.next_items) &&
    card.next_items.length > 1
  ) {
    lines.push(
      '',
      `Следующие списания: ${card.next_items
        .slice(1, 4)
        .map((s) => `${formatDateRu(s.date)} — ${formatMoney(s.amount)}`)
        .join('; ')}`,
    );
  }
  return lines.join('\n');
}

export function buildLimitReminderText(card, reminder) {
  const isStatementDay = Number(reminder.day) === Number(card.statement_day);
  const amountLine = reminder.amount
    ? `\nСумма лимита: <b>${formatMoney(reminder.amount)}</b>`
    : '';
  if (isStatementDay) {
    const statementLine =
      card.type === 'fixed_cycle' && card.statement_amount != null
        ? `\nВыписка к оплате: <b>${formatMoney(card.statement_amount)}</b>` +
          (Number(card.current_amount) > 0.005
            ? `\nТекущий долг вне выписки: ${formatMoney(card.current_amount)}`
            : '')
        : '';
    return [
      `💳 <b>Сегодня день выписки по «${escapeHtml(card.name)}»</b>`,
      'Обновился лимит беспроцентных переводов.' + amountLine + statementLine,
    ].join('\n');
  }
  return [
    `💳 <b>${escapeHtml(card.name)}</b>`,
    `Сегодня ${reminder.day}-е число: обновляется лимит беспроцентных переводов.` +
      amountLine,
  ].join('\n');
}

export function buildMinPaymentText(card) {
  const pct = card.min_payment_percent != null ? card.min_payment_percent : 5;
  const minAmount = card.min_payment_amount != null ? card.min_payment_amount : 0;
  const minFixed = Number(card.min_payment_min) > 0 ? card.min_payment_min : 0;
  const lines = [
    `🧮 <b>${escapeHtml(card.name)}</b>: минимальный платёж`,
    `Минимальный платёж (${pct}% от долга): <b>${formatMoney(minAmount)}</b>` +
      (minFixed > 0 ? ` (не менее ${formatMoney(minFixed)})` : ''),
    `Общий долг: <b>${formatMoney(card.debt)}</b>`,
  ];
  if (Array.isArray(card.next_items) && card.next_items.length) {
    lines.push('', '<b>Активные транши:</b>');
    for (const t of card.next_items) {
      lines.push(`• ${formatDateRu(t.date)} — ${formatMoney(t.amount)}`);
    }
  }
  return lines.join('\n');
}

export function buildMonthlyReportText(state) {
  const s = state.savings;
  const lines = [
    '📊 <b>Ежемесячный отчёт CardMinder</b>',
    `Дата: ${formatDateRu(state.today)}`,
    '',
    `Общий долг в работе: <b>${formatMoney(state.totals.total)}</b>`,
    ...(Array.isArray(state.owners) && state.owners.length
      ? state.owners
      : [
          { key: 'me', label: 'Я' },
          { key: 'wife', label: 'Жена' },
          { key: 'father', label: 'Отец' },
        ]
    ).map((o) => `• ${o.label}: ${formatMoney(state.totals.by_owner[o.key] || 0)}`),
    '',
    `Сохранённая ставка накопительного счёта: <b>${s.rate}%</b> годовых`,
    `Сумма на счёте: ${formatMoney(s.amount)}`,
    `Приблизительный доход за месяц (накоплено к сегодня): <b>${formatMoney(s.accumulated)}</b>`,
    `Прогноз за месяц: ${formatMoney(s.monthly)}`,
    `В день: ${formatMoney(s.daily)}`,
  ];
  return lines.join('\n');
}

function notifKey(today) {
  return `cardminder:notified:${today}`;
}

async function loadNotified(today) {
  try {
    const list = await kv.get(notifKey(today), { consistent: true });
    return new Set(Array.isArray(list) ? list : []);
  } catch (err) {
    try {
      const list = await kv.get(notifKey(today));
      return new Set(Array.isArray(list) ? list : []);
    } catch (fallbackErr) {
      console.warn('loadNotified failed', fallbackErr);
      return new Set();
    }
  }
}

async function markNotifiedMany(today, set, tags) {
  for (const tag of tags) set.add(tag);
  const key = notifKey(today);
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await kv.get(key);
    const existing = Array.isArray(current) ? current : [];
    const merged = [...new Set([...existing, ...tags])];
    const res = await kv.compareAndSwap(key, Array.isArray(current) ? current : null, merged, {
      ttl: 3 * 24 * 3600,
    });
    if (res.ok) return;
  }
  console.warn('markNotifiedMany: CAS retries exhausted');
}

export async function runDailyNotifications() {
  const state = await buildState();
  const { today } = state;
  try {
    await recordSavingsMonth(state);
  } catch (err) {
    console.warn('recordSavingsMonth failed', err);
  }
  const parts = mskNowParts();
  const notified = await loadNotified(today);
  const stats = {
    today,
    sent: 0,
    payment: 0,
    limit: 0,
    min_payment: 0,
    report: false,
    errors: 0,
  };

  // Собираем все события за день, затем отправляем одним дайджестом
  // (если не помещается в лимит Telegram — несколькими сообщениями).
  const events = [];
  const addEvent = (tag, kind, data) => {
    if (notified.has(tag)) return;
    events.push({ tag, kind, ...data });
  };

  for (const card of state.cards) {
    // 1. Напоминания о погашении.
    if (card.active && card.due_date_effective && card.days_left !== null) {
      const offsets = paymentReminderOffsets(card);
      const isDueSoon = offsets.includes(card.days_left);
      const shouldNotify =
        card.type === 'kubyshka'
          ? isDueSoon
          : isDueSoon || card.days_left < 0;
      if (shouldNotify) {
        addEvent(`pay:${card.id}:${today}`, 'payment', {
          cardId: card.id,
          cardName: card.name,
          owner: card.owner,
          text: buildPaymentReminderText(card),
        });
      }
    }

    // 2. Напоминания об обновлении лимитов на снятие (Т-Банк fixed_cycle).
    if (card.type === 'fixed_cycle' && Array.isArray(card.limit_reminders)) {
      for (const reminder of card.limit_reminders) {
        if (Number(reminder.day) === parts.day) {
          addEvent(`limit:${card.id}:${today}:${reminder.day}`, 'limit', {
            cardId: card.id,
            cardName: card.name,
            owner: card.owner,
            text: buildLimitReminderText(card, reminder),
          });
        }
      }
    }

    // Напоминание о минимальном платеже по траншевому/плавающему/фиксированному грейсу.
    const isTrancheLike =
      card.type === 'tranche_grace' || card.type === 'tranche_monthly';
    const hasMinPaymentCfg =
      isTrancheLike ||
      (card.min_payment_percent != null &&
        Number.isFinite(Number(card.min_payment_percent)) &&
        Number(card.min_payment_percent) > 0);
    const minPayDay = Number(
      card.min_payment_reminder_day ||
        card.min_payment_day ||
        card.statement_day ||
        (isTrancheLike ? 27 : 0),
    );
    if (
      card.active &&
      hasMinPaymentCfg &&
      minPayDay >= 1 &&
      minPayDay <= 31 &&
      parts.day === minPayDay
    ) {
      addEvent(`minpay:${card.id}:${today}`, 'min_payment', {
        cardId: card.id,
        cardName: card.name,
        owner: card.owner,
        text: buildMinPaymentText(card),
      });
    }
  }

  // 3. Ежемесячный отчёт по доходности за 2 дня до конца месяца.
  if (isMonthlyReportDay(today) && state.settings.report_enabled !== false) {
    addEvent(`report:${today}`, 'report', {
      cardId: null,
      cardName: null,
      owner: null,
      text: buildMonthlyReportText(state),
    });
  }

  // 4. Отложенные на сегодня уведомления (snooze).
  const snoozedEvents = await getSnoozedEvents(today);
  for (const raw of snoozedEvents) {
    if (!raw || !raw.text) continue;
    const originalDate = raw.original_date || raw.date || today;
    const origTag = raw.original_tag || raw.tag || raw.kind || 'event';
    const tag = `snooze:${origTag}:${today}`;
    if (notified.has(tag) || events.some((ev) => ev.tag === tag)) continue;
    events.push({
      tag,
      kind: raw.kind || 'notification',
      cardId: raw.cardId != null ? raw.cardId : null,
      cardName: raw.cardName || null,
      owner: raw.owner || null,
      text: `⏰ <i>Отложено с ${escapeHtml(formatDateRu(originalDate))}</i>\n${raw.text}`,
    });
  }

  if (!events.length) return stats;

  const MAX_CHUNK_CHARS = 3300;
  const chunks = [];
  let current = [];
  let currentLen = 0;
  for (const ev of events) {
    const len = ev.text.length + 8;
    if (current.length && currentLen + len > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      currentLen = 0;
    }
    current.push(ev);
    currentLen += len;
  }
  if (current.length) chunks.push(current);

  for (let ci = 0; ci < chunks.length; ci++) {
    const chunk = chunks[ci];
    const header =
      `🔔 <b>CardMinder — уведомления на ${formatDateRu(today)}</b>` +
      (chunks.length > 1 ? ` (${ci + 1}/${chunks.length})` : '');
    const body = chunk.map((ev) => ev.text).join('\n\n———\n\n');
    const text = `${header}\n\n${body}`;
    const snoozeToken = `${Date.now().toString(36)}${Math.random()
      .toString(36)
      .slice(2, 10)}`.replace(/[^a-z0-9]/g, '');
    const digestEvents = chunk.map((ev) => ({
      tag: ev.tag,
      kind: ev.kind,
      date: today,
      cardId: ev.cardId != null ? ev.cardId : null,
      cardName: ev.cardName || null,
      owner: ev.owner || null,
      text: ev.text,
      paid: false,
    }));
    const keyboard = buildDigestKeyboard(digestEvents, snoozeToken);

    const logBase = (ev) => ({
      date: today,
      tag: ev.tag,
      kind: ev.kind,
      card_id: ev.cardId != null ? ev.cardId : null,
      card_name: ev.cardName || null,
      owner: ev.owner || null,
    });
    try {
      await saveSnoozeMap(snoozeToken, {
        date: today,
        events: digestEvents.map((ev) => ({
          ...ev,
          original_date: today,
          original_tag: ev.tag,
        })),
      });
      const sentMsg = await sendHtml(text, keyboard);
      const messageId =
        sentMsg && sentMsg.message_id != null ? sentMsg.message_id : null;
      if (messageId != null) {
        try {
          await saveDigestMap(messageId, {
            date: today,
            header,
            events: digestEvents,
            snoozeToken,
          });
        } catch (mapErr) {
          console.warn('saveDigestMap failed', mapErr);
        }
      }
      await markNotifiedMany(
        today,
        notified,
        chunk.map((ev) => ev.tag),
      );
      await appendNotificationLog(
        chunk.map((ev) => ({
          ...logBase(ev),
          status: 'sent',
          message_id: messageId,
          error: null,
        })),
      );
      stats.sent++;
      for (const ev of chunk) {
        if (ev.kind === 'payment') stats.payment++;
        else if (ev.kind === 'limit') stats.limit++;
        else if (ev.kind === 'min_payment') stats.min_payment++;
        else if (ev.kind === 'report') stats.report = true;
      }
    } catch (err) {
      stats.errors++;
      const errorText = String(err?.description || err?.message || err);
      try {
        await appendNotificationLog(
          chunk.map((ev) => ({
            ...logBase(ev),
            status: 'error',
            message_id: null,
            error: errorText,
          })),
        );
      } catch (logErr) {
        console.warn('notification log write failed', logErr);
      }
      console.error('notification digest failed', {
        chunk: ci,
        error: errorText,
      });
    }
  }

  return stats;
}

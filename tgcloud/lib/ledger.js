// Бизнес-логика счетов и операций: валидация, связка с картами и балансами,
// помесячные шарды операций, редактирование и откат при удалении.

import { EndpointError } from 'sdk';
import { mskDateString } from './dates.js';
import { round2 } from './format.js';
import {
  ensureSeeded,
  getAccounts,
  getCards,
  saveAccounts,
  saveCards,
  mutateAccounts,
  mutateCards,
  getTransactionsMonth as getTransactionsMonthData,
  getTransactionMonths,
  getAllTransactions,
  addTransactionRecord,
  removeTransactionRecord,
  updateTransactionRecord,
  getTransactionById,
  withKvLock,
} from './store.js';
import {
  applySpendingToCards,
  applyCardRepaymentToCards,
  reverseCardSpendingEffect,
} from './cards.js';
import {
  normalizeAccountRecord,
  decorateAccount,
  normalizeTransactionInput,
  normalizeMonth,
  normalizeReceipt,
  summarizeTransactions,
  monthOfDate,
} from './money.js';
import { applyAccountTransaction } from './posting.js';

function bad(description, code) {
  return new EndpointError(description, { code });
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function clone(value) {
  return value === undefined || value === null ? value : JSON.parse(JSON.stringify(value));
}

function requireMonthIfProvided(rawInput) {
  const input = asRecord(rawInput);
  if (!hasOwn(input, 'month') || input.month == null || input.month === '') return '';
  const m = normalizeMonth(input.month);
  if (!m) throw bad('Некорректный месяц (нужен YYYY-MM)', 'INVALID_MONTH');
  return m;
}

function requireId(rawInput, message) {
  const input = asRecord(rawInput);
  const id = input.id == null ? '' : String(input.id).trim();
  if (!id || id.length > 80) throw bad(message, 'INVALID_ID');
  return id;
}

export async function saveAccount(rawInput) {
  const input = asRecord(rawInput);
  const inputId =
    input.id !== undefined && input.id !== null && input.id !== '' ? Number(input.id) : null;
  if (inputId !== null && (!Number.isInteger(inputId) || inputId <= 0)) {
    throw bad('Некорректный id счёта', 'INVALID_ID');
  }
  return mutateAccounts((accounts) => {
    const existing = inputId != null ? accounts.find((a) => a && Number(a.id) === inputId) : null;
    if (inputId != null && !existing) throw bad('Счёт не найден', 'NOT_FOUND');
    let maxId = 0;
    for (const a of accounts) {
      const n = Number(a && a.id);
      if (Number.isInteger(n) && n > maxId) maxId = n;
    }
    const normalized = normalizeAccountRecord(input, existing, {
      id: existing ? existing.id : maxId + 1,
    });
    let nextAccounts = accounts.slice();
    if (normalized.is_primary_savings) {
      nextAccounts = nextAccounts.map((a) =>
        a && Number(a.id) !== Number(normalized.id) ? { ...a, is_primary_savings: false } : a,
      );
    }
    if (existing) {
      nextAccounts = nextAccounts.map((a) =>
        a && Number(a.id) === Number(normalized.id) ? normalized : a,
      );
    } else {
      nextAccounts.push(normalized);
    }
    return {
      nextAccounts,
      result: { ok: true, id: normalized.id, account: decorateAccount(normalized) },
    };
  });
}

export async function deleteAccount(rawInput) {
  const input = asRecord(rawInput);
  const id = Number(input.id);
  if (!Number.isInteger(id) || id <= 0) throw bad('Не указан id счёта', 'INVALID_ID');
  const existing = (await getAccounts()).find((a) => a && Number(a.id) === id);
  if (!existing) throw bad('Счёт не найден', 'NOT_FOUND');
  const allTx = await getAllTransactions();
  const inUse = allTx.some(
    (t) => t && (Number(t.account_id) === id || Number(t.to_account_id) === id),
  );
  if (inUse) {
    throw bad('По счёту есть операции — сначала удалите или перенесите их', 'ACCOUNT_IN_USE');
  }
  return mutateAccounts((accounts) => {
    const idx = accounts.findIndex((a) => a && Number(a.id) === id);
    if (idx < 0) throw bad('Счёт не найден', 'NOT_FOUND');
    const nextAccounts = accounts.filter((_, i) => i !== idx);
    return { nextAccounts, result: { ok: true, deleted: true, id } };
  });
}

/* ---------------- Эффекты операций на карты ---------------- */

/** Список эффектов карт, которые нужно откатить при удалении/редактировании записи. */
function cardOperationsForRecord(tx) {
  const ops = [];
  const amount = round2(tx.amount);
  if (tx.type === 'expense' && tx.card_id != null) {
    ops.push({
      cardId: Number(tx.card_id),
      effect:
        tx.card_effect && typeof tx.card_effect === 'object'
          ? tx.card_effect
          : { v: 1, amount, card_type: null },
    });
  } else if (tx.type === 'income' && tx.card_id != null) {
    ops.push({
      cardId: Number(tx.card_id),
      effect:
        tx.card_effect && typeof tx.card_effect === 'object'
          ? tx.card_effect
          : { v: 1, kind: 'repayment', amount },
    });
  } else if (tx.type === 'transfer') {
    if (tx.from_card_id != null) {
      ops.push({
        cardId: Number(tx.from_card_id),
        effect:
          tx.from_card_effect && typeof tx.from_card_effect === 'object'
            ? tx.from_card_effect
            : { v: 1, amount, card_type: null },
      });
    }
    if (tx.to_card_id != null) {
      ops.push({
        cardId: Number(tx.to_card_id),
        effect:
          tx.card_effect && typeof tx.card_effect === 'object'
            ? tx.card_effect
            : { v: 1, kind: 'repayment', amount },
      });
    }
  }
  return ops;
}

/** Откатывает карточные эффекты записи (по сохранённым card_effect). */
async function revertCardEffects(tx) {
  const ops = cardOperationsForRecord(tx);
  if (!ops.length) return { cards: [] };
  const res = await mutateCards((currentCards) => {
    const nextCards = currentCards.slice();
    const affected = [];
    for (const op of ops) {
      const idx = nextCards.findIndex((c) => c && Number(c.id) === op.cardId);
      if (idx < 0) continue;
      const reverted = reverseCardSpendingEffect(nextCards[idx], op.effect);
      nextCards[idx] = reverted;
      affected.push(reverted);
    }
    return { nextCards, result: { cards: affected } };
  });
  return { cards: (res && Array.isArray(res.cards) ? res.cards : []).map(clone) };
}

/** Применяет карточные эффекты новой/изменённой операции и возвращает card_effect. */
async function applyCardEffects(tx) {
  const date = tx.date || mskDateString();
  const hasExpenseCard = tx.type === 'expense' && tx.card_id != null;
  const hasIncomeCard = tx.type === 'income' && tx.card_id != null;
  const hasTransferFrom = tx.type === 'transfer' && tx.from_card_id != null;
  const hasTransferTo = tx.type === 'transfer' && tx.to_card_id != null;
  if (!hasExpenseCard && !hasIncomeCard && !hasTransferFrom && !hasTransferTo) {
    return { card_effect: null, from_card_effect: null, cards: [] };
  }
  const res = await mutateCards((currentCards) => {
    let nextCards = currentCards.slice();
    let cardEffect = null;
    let fromCardEffect = null;
    const affected = [];
    if (hasExpenseCard) {
      const computed = applySpendingToCards(
        nextCards,
        {
          id: Number(tx.card_id),
          amount: tx.amount,
          spend_date: date,
          operation_type: 'purchase',
        },
        date,
      );
      cardEffect = computed.result.card_effect;
      nextCards = computed.nextCards;
      affected.push(computed.result.card);
    } else if (hasIncomeCard) {
      const computed = applyCardRepaymentToCards(
        nextCards,
        { id: Number(tx.card_id), amount: tx.amount, mode: 'partial' },
        date,
      );
      cardEffect = computed.result.card_effect;
      nextCards = computed.nextCards;
      affected.push(computed.result.card);
    } else {
      if (hasTransferFrom) {
        const computed = applySpendingToCards(
          nextCards,
          {
            id: Number(tx.from_card_id),
            amount: tx.amount,
            spend_date: date,
            operation_type: 'transfer',
          },
          date,
        );
        fromCardEffect = computed.result.card_effect;
        nextCards = computed.nextCards;
        affected.push(computed.result.card);
      }
      if (hasTransferTo) {
        const computed = applyCardRepaymentToCards(
          nextCards,
          { id: Number(tx.to_card_id), amount: tx.amount, mode: 'partial' },
          date,
        );
        cardEffect = computed.result.card_effect;
        nextCards = computed.nextCards;
        affected.push(computed.result.card);
      }
    }
    return {
      nextCards,
      result: {
        card_effect: cardEffect,
        from_card_effect: fromCardEffect,
        cards: affected,
      },
    };
  });
  return {
    card_effect: res && res.card_effect ? res.card_effect : null,
    from_card_effect: res && res.from_card_effect ? res.from_card_effect : null,
    cards: res && Array.isArray(res.cards) ? res.cards : [],
  };
}

function prepareEditInput(input, existing) {
  const cleaned = { ...input };
  const type = hasOwn(input, 'type') ? String(input.type) : existing.type;
  const typeChanged = hasOwn(input, 'type') && String(input.type) !== existing.type;
  if (type === 'expense' || type === 'income') {
    if (typeChanged || hasOwn(input, 'card_id') || hasOwn(input, 'account_id')) {
      if (!hasOwn(input, 'card_id')) cleaned.card_id = null;
      if (!hasOwn(input, 'account_id')) cleaned.account_id = null;
    }
  } else if (type === 'transfer') {
    if (typeChanged || hasOwn(input, 'account_id') || hasOwn(input, 'from_card_id')) {
      if (!hasOwn(input, 'account_id')) cleaned.account_id = null;
      if (!hasOwn(input, 'from_card_id')) cleaned.from_card_id = null;
    }
    if (typeChanged || hasOwn(input, 'to_account_id') || hasOwn(input, 'to_card_id')) {
      if (!hasOwn(input, 'to_account_id')) cleaned.to_account_id = null;
      if (!hasOwn(input, 'to_card_id')) cleaned.to_card_id = null;
    }
  }
  if (type !== 'transfer') {
    cleaned.to_account_id = null;
    cleaned.to_card_id = null;
    cleaned.from_card_id = null;
  }
  return cleaned;
}

async function saveTransactionUnlocked(rawInput) {
  const input = asRecord(rawInput);
  await ensureSeeded();
  const cards = clone(await getCards());
  const accounts = clone(await getAccounts());
  const rawIdCandidate =
    input.id !== undefined && input.id !== null ? String(input.id).trim() : '';
  if (rawIdCandidate.length > 80) throw bad('Некорректный id операции', 'INVALID_ID');
  const rawId = rawIdCandidate;

  let existing = null;
  let existingMonth = '';
  if (rawId) {
    const requestedMonth = requireMonthIfProvided(rawInput);
    const found = await getTransactionById(rawId, requestedMonth);
    if (!found) throw bad('Операция не найдена', 'NOT_FOUND');
    existing = found.transaction;
    existingMonth = found.month;
  }

  const normalizedInput = existing ? prepareEditInput(input, existing) : input;
  const tx = normalizeTransactionInput(normalizedInput, {
    cards,
    accounts,
    id: existing ? existing.id : undefined,
    base: existing || null,
  });

  if (!existing) {
    const applied = await applyCardEffects(tx);
    const rollbackProvider = () => ({
      ...tx,
      card_effect: applied.card_effect,
      from_card_effect: applied.from_card_effect,
    });
    let accountResult = null;
    try {
      accountResult = await applyAccountTransaction(tx, 1);
    } catch (err) {
      if (applied.card_effect || applied.from_card_effect) {
        try {
          await revertCardEffects(rollbackProvider());
        } catch (rollbackErr) {
          console.error('saveTransaction rollback card failed', rollbackErr);
        }
      }
      throw err;
    }
    const record = {
      ...tx,
      card_effect: applied.card_effect,
      from_card_effect: applied.from_card_effect,
    };
    try {
      const added = await addTransactionRecord(record);
      const result = {
        ok: true,
        transaction: added.transaction,
        month: added.month,
      };
      if (applied.cards.length) {
        result.card = applied.cards[applied.cards.length - 1];
        result.cards = applied.cards;
      }
      if (accountResult && accountResult.accounts && accountResult.accounts.length) {
        result.accounts = accountResult.accounts;
      }
      return result;
    } catch (err) {
      if (accountResult && accountResult.accounts && accountResult.accounts.length) {
        try {
          await applyAccountTransaction(tx, -1);
        } catch (rollbackErr) {
          console.error('saveTransaction rollback account failed', rollbackErr);
        }
      }
      if (applied.card_effect || applied.from_card_effect) {
        try {
          await revertCardEffects(rollbackProvider());
        } catch (rollbackErr) {
          console.error('saveTransaction rollback card failed', rollbackErr);
        }
      }
      throw err;
    }
  }

  /* Редактирование существующей операции: откат старого эффекта → применение нового */
  const cardsBefore = clone(await getCards());
  const accountsBefore = clone(await getAccounts());
  const newMonth = monthOfDate(tx.date);
  try {
    await revertCardEffects(existing);
    await applyAccountTransaction(existing, -1);
    const applied = await applyCardEffects(tx);
    const accountResult = await applyAccountTransaction(tx, 1);
    const nowIso = new Date().toISOString();
    const newRecord = {
      ...tx,
      id: existing.id,
      card_effect: applied.card_effect,
      from_card_effect: applied.from_card_effect,
      created_at: existing.created_at || tx.created_at || nowIso,
      updated_at: nowIso,
    };
    let saved;
    let savedMonth;
    if (newMonth === existingMonth) {
      saved = await updateTransactionRecord(newRecord, existingMonth);
      if (!saved) throw bad('Операция не найдена', 'NOT_FOUND');
      savedMonth = saved.month;
    } else {
      const removed = await removeTransactionRecord(existing.id, existingMonth);
      if (!removed) throw bad('Операция не найдена', 'NOT_FOUND');
      const added = await addTransactionRecord(newRecord);
      saved = added;
      savedMonth = added.month;
    }
    const result = {
      ok: true,
      edited: true,
      transaction: saved && saved.transaction ? saved.transaction : newRecord,
      month: savedMonth || newMonth,
    };
    if (applied.cards.length) {
      result.card = applied.cards[applied.cards.length - 1];
      result.cards = applied.cards;
    }
    if (accountResult && accountResult.accounts && accountResult.accounts.length) {
      result.accounts = accountResult.accounts;
    }
    return result;
  } catch (err) {
    try {
      await saveCards(cardsBefore);
    } catch (rollbackErr) {
      console.error('saveTransaction edit rollback cards failed', rollbackErr);
    }
    try {
      await saveAccounts(accountsBefore);
    } catch (rollbackErr) {
      console.error('saveTransaction edit rollback accounts failed', rollbackErr);
    }
    try {
      if (newMonth !== existingMonth) {
        try {
          await removeTransactionRecord(existing.id, newMonth);
        } catch (removeErr) {
          /* записи в новом месяце могло ещё не быть */
        }
        const foundOld = await getTransactionById(existing.id, existingMonth);
        if (foundOld) await updateTransactionRecord(existing, existingMonth);
        else await addTransactionRecord(existing);
      } else {
        const foundOld = await getTransactionById(existing.id, existingMonth);
        if (foundOld) await updateTransactionRecord(existing, existingMonth);
        else await addTransactionRecord(existing);
      }
    } catch (rollbackErr) {
      console.error('saveTransaction edit rollback record failed', rollbackErr);
    }
    throw err;
  }
}

export async function saveTransaction(rawInput) {
  const input = asRecord(rawInput);
  const rawId =
    input.id !== undefined && input.id !== null ? String(input.id).trim() : '';
  if (!rawId) return saveTransactionUnlocked(rawInput);
  if (rawId.length > 80) throw bad('Некорректный id операции', 'INVALID_ID');
  return withKvLock(
    `tx:${rawId}`,
    () => saveTransactionUnlocked(rawInput),
    { ttl: 60, busyCode: 'OPERATION_IN_PROGRESS' },
  );
}

async function deleteTransactionUnlocked(rawInput) {
  const month = requireMonthIfProvided(rawInput);
  const id = requireId(rawInput, 'Не указан id операции');
  const found = await getTransactionById(id, month);
  if (!found) throw bad('Операция не найдена', 'NOT_FOUND');
  const tx = found.transaction;

  // Сначала убираем запись, затем откатываем эффект. При сбое отката возвращаем запись.
  const removed = await removeTransactionRecord(id, found.month);
  if (!removed) throw bad('Операция не найдена', 'NOT_FOUND');
  let cardResult = { cards: [] };
  let accountResult = { accounts: [] };
  try {
    cardResult = await revertCardEffects(tx);
    accountResult = await applyAccountTransaction(tx, -1);
  } catch (err) {
    try {
      await addTransactionRecord(tx);
    } catch (restoreErr) {
      console.error('deleteTransaction restore record failed', restoreErr);
    }
    throw err;
  }
  return {
    ok: true,
    deleted: true,
    id,
    month: found.month,
    transaction: tx,
    card: cardResult.cards.length ? cardResult.cards[cardResult.cards.length - 1] : null,
    cards: cardResult.cards,
    accounts: accountResult.accounts,
  };
}

export async function deleteTransaction(rawInput) {
  requireMonthIfProvided(rawInput);
  const id = requireId(rawInput, 'Не указан id операции');
  return withKvLock(
    `tx:${id}`,
    () => deleteTransactionUnlocked(rawInput),
    { ttl: 60, busyCode: 'OPERATION_IN_PROGRESS' },
  );
}

export async function getTransactionsMonth(rawInput) {
  const input = asRecord(rawInput);
  const requested = input.month == null || input.month === '' ? '' : String(input.month).trim();
  const month = requested ? normalizeMonth(requested) : mskDateString().slice(0, 7);
  if (!month) throw bad('Некорректный месяц (нужен YYYY-MM)', 'INVALID_MONTH');
  const transactions = await getTransactionsMonthData(month);
  const months = await getTransactionMonths();
  return {
    month,
    transactions,
    summary: summarizeTransactions(transactions),
    months,
  };
}

/** Обновляет только receipt_json операции (например, yadisk_path/товары), не трогая балансы. */
export async function updateTransactionReceipt(rawInput) {
  const month = requireMonthIfProvided(rawInput);
  const id = requireId(rawInput, 'Не указан id операции');
  const input = asRecord(rawInput);
  if (!hasOwn(input, 'receipt_json')) throw bad('Нет данных чека', 'NO_RECEIPT');
  const found = await getTransactionById(id, month);
  if (!found) throw bad('Операция не найдена', 'NOT_FOUND');
  const current = found.transaction;
  let nextReceipt = null;
  if (input.receipt_json !== null) {
    const incoming = asRecord(input.receipt_json);
    const merged = { ...(current.receipt_json || {}), ...incoming };
    nextReceipt = normalizeReceipt(merged);
  }
  const updated = {
    ...current,
    receipt_json: nextReceipt,
    updated_at: new Date().toISOString(),
  };
  const res = await updateTransactionRecord(updated, found.month);
  if (!res) throw bad('Операция не найдена', 'NOT_FOUND');
  return { ok: true, transaction: res.transaction, month: res.month };
}

export { applyAccountTransaction };

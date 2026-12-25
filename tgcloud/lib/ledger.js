// Бизнес-логика счетов и операций: валидация, связка с картами и балансами,
// помесячные шарды операций и откат при удалении.

import { EndpointError } from 'sdk';
import { mskDateString } from './dates.js';
import { round2 } from './format.js';
import {
  ensureSeeded,
  getAccounts,
  mutateAccounts,
  mutateCards,
  getTransactionsMonth as getTransactionsMonthData,
  getTransactionMonths,
  getAllTransactions,
  addTransactionRecord,
  removeTransactionRecord,
  updateTransactionRecord,
  getTransactionById,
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
} from './money.js';

function bad(description, code) {
  return new EndpointError(description, { code });
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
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

async function applyAccountTransaction(tx, sign) {
  // sign = 1 — прямое применение, -1 — откат.
  const s = sign === -1 ? -1 : 1;
  return mutateAccounts((accounts) => {
    const find = (id) => accounts.findIndex((a) => a && Number(a.id) === Number(id));
    const sourceIdx = tx.account_id != null ? find(tx.account_id) : -1;
    const destIdx = tx.to_account_id != null ? find(tx.to_account_id) : -1;
    const hasCardDest = tx.type === 'transfer' && tx.to_card_id != null;
    if (tx.type === 'expense' && sourceIdx < 0) throw bad('Счёт не найден', 'ACCOUNT_NOT_FOUND');
    if (tx.type === 'income' && sourceIdx < 0) throw bad('Счёт не найден', 'ACCOUNT_NOT_FOUND');
    if (tx.type === 'transfer') {
      if (sourceIdx < 0) throw bad('Счёт списания не найден', 'ACCOUNT_NOT_FOUND');
      if (!hasCardDest && destIdx < 0) {
        throw bad('Счёт зачисления не найден', 'ACCOUNT_NOT_FOUND');
      }
    }
    const nextAccounts = accounts.map((a) => ({ ...a }));
    const amount = round2(tx.amount);
    if (tx.type === 'expense') {
      nextAccounts[sourceIdx].balance = round2(
        (Number(nextAccounts[sourceIdx].balance) || 0) - s * amount,
      );
      nextAccounts[sourceIdx].updated_at = new Date().toISOString();
    } else if (tx.type === 'income') {
      nextAccounts[sourceIdx].balance = round2(
        (Number(nextAccounts[sourceIdx].balance) || 0) + s * amount,
      );
      nextAccounts[sourceIdx].updated_at = new Date().toISOString();
    } else if (tx.type === 'transfer') {
      nextAccounts[sourceIdx].balance = round2(
        (Number(nextAccounts[sourceIdx].balance) || 0) - s * amount,
      );
      if (destIdx >= 0) {
        nextAccounts[destIdx].balance = round2(
          (Number(nextAccounts[destIdx].balance) || 0) + s * amount,
        );
      }
      const now = new Date().toISOString();
      nextAccounts[sourceIdx].updated_at = now;
      if (destIdx >= 0) nextAccounts[destIdx].updated_at = now;
    }
    const affected = [];
    if (sourceIdx >= 0) affected.push(decorateAccount(nextAccounts[sourceIdx]));
    if (destIdx >= 0) affected.push(decorateAccount(nextAccounts[destIdx]));
    return { nextAccounts, result: { accounts: affected } };
  });
}

async function rollbackCardMutation(cardId, effect) {
  return mutateCards((currentCards) => {
    const idx = currentCards.findIndex((c) => c && Number(c.id) === Number(cardId));
    if (idx < 0) return { result: { card: null, missing: true } };
    const reverted = reverseCardSpendingEffect(currentCards[idx], effect);
    return {
      nextCards: currentCards.map((c, i) => (i === idx ? reverted : c)),
      result: { card: reverted, missing: false },
    };
  });
}

export async function saveTransaction(rawInput) {
  const input = asRecord(rawInput);
  const seeded = await ensureSeeded();
  const cards = Array.isArray(seeded.cards) ? seeded.cards : [];
  const accounts = Array.isArray(seeded.accounts) ? seeded.accounts : [];
  const tx = normalizeTransactionInput(input, {
    cards,
    accounts,
    id: input.id && typeof input.id === 'string' ? input.id.trim().slice(0, 80) : undefined,
  });

  const isCardExpense = tx.type === 'expense' && tx.card_id != null;
  const isCardIncome = tx.type === 'income' && tx.card_id != null;
  const isCardTransfer = tx.type === 'transfer' && tx.to_card_id != null;
  const targetCardId = isCardExpense
    ? Number(tx.card_id)
    : isCardIncome
      ? Number(tx.card_id)
      : isCardTransfer
        ? Number(tx.to_card_id)
        : null;
  const affectsAccount = tx.account_id != null;

  let cardEffect = null;
  let affectedCard = null;
  if (targetCardId != null) {
    const cardResult = await mutateCards((currentCards) => {
      if (isCardExpense) {
        const computed = applySpendingToCards(
          currentCards,
          {
            id: targetCardId,
            amount: tx.amount,
            spend_date: tx.date,
            operation_type: 'purchase',
          },
          tx.date,
        );
        cardEffect = computed.result.card_effect;
        return { nextCards: computed.nextCards, result: { card: computed.result.card } };
      }
      const idx = currentCards.findIndex((c) => c && Number(c.id) === targetCardId);
      if (idx < 0) {
        throw bad(
          tx.type === 'income' ? 'Карта зачисления не найдена' : 'Карта получателя не найдена',
          'CARD_NOT_FOUND',
        );
      }
      const computed = applyCardRepaymentToCards(
        currentCards,
        { id: targetCardId, amount: tx.amount, mode: 'partial' },
        tx.date,
      );
      cardEffect = computed.result.card_effect;
      return { nextCards: computed.nextCards, result: { card: computed.result.card } };
    });
    affectedCard = cardResult && cardResult.card ? cardResult.card : null;
  }

  let accountResult = null;
  if (affectsAccount) {
    try {
      accountResult = await applyAccountTransaction(tx, 1);
    } catch (err) {
      if (targetCardId != null && cardEffect) {
        try {
          await rollbackCardMutation(targetCardId, cardEffect);
        } catch (rollbackErr) {
          console.error('saveTransaction rollback card failed', rollbackErr);
        }
      }
      throw err;
    }
  }

  const record = { ...tx, card_effect: cardEffect };
  try {
    const added = await addTransactionRecord(record);
    const result = {
      ok: true,
      transaction: added.transaction,
      month: added.month,
    };
    if (affectedCard) result.card = affectedCard;
    if (accountResult) result.accounts = accountResult.accounts;
    return result;
  } catch (err) {
    if (accountResult) {
      try {
        await applyAccountTransaction(tx, -1);
      } catch (rollbackErr) {
        console.error('saveTransaction rollback account failed', rollbackErr);
      }
    }
    if (targetCardId != null && cardEffect) {
      try {
        await rollbackCardMutation(targetCardId, cardEffect);
      } catch (rollbackErr) {
        console.error('saveTransaction rollback card failed', rollbackErr);
      }
    }
    throw err;
  }
}

export async function deleteTransaction(rawInput) {
  const month = requireMonthIfProvided(rawInput);
  const id = requireId(rawInput, 'Не указан id операции');
  const found = await getTransactionById(id, month);
  if (!found) throw bad('Операция не найдена', 'NOT_FOUND');
  const tx = found.transaction;

  // Сначала убираем запись, затем откатываем эффект. При сбое отката возвращаем запись.
  const removed = await removeTransactionRecord(id, found.month);
  if (!removed) throw bad('Операция не найдена', 'NOT_FOUND');
  let affectedCard = null;
  let affectedAccounts = null;
  const cardId =
    tx.type === 'expense'
      ? tx.card_id
      : tx.type === 'income'
        ? tx.card_id
        : tx.type === 'transfer'
          ? tx.to_card_id
          : null;
  const isRepayment = tx.type === 'income' || (tx.type === 'transfer' && tx.to_card_id != null);
  const affectsAccount = tx.account_id != null;
  try {
    if (cardId != null) {
      const effect =
        tx.card_effect ||
        (isRepayment
          ? { v: 1, kind: 'repayment', amount: tx.amount }
          : { amount: tx.amount, card_type: null });
      const result = await rollbackCardMutation(cardId, effect);
      affectedCard = result && result.card ? result.card : null;
    }
    if (affectsAccount) {
      const result = await applyAccountTransaction(tx, -1);
      affectedAccounts = result.accounts;
    }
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
    card: affectedCard,
    accounts: affectedAccounts,
  };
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

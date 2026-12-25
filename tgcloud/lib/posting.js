// Общие проводки по счетам для операций, погашений и быстрых трат.
// Не зависит от cards.js/ledger.js, чтобы избежать циклических импортов.

import { EndpointError } from 'sdk';
import { round2 } from './format.js';
import { decorateAccount, MAX_TX_AMOUNT } from './money.js';
import { mutateAccounts } from './store.js';

function bad(description, code) {
  return new EndpointError(description, { code });
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeAccountId(value) {
  if (value === null || value === undefined || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw bad('Некорректный счёт операции', 'INVALID_ACCOUNT');
  }
  return id;
}

function safeNextBalance(current, delta) {
  const raw = Number(current);
  const base = Number.isFinite(raw) ? raw : 0;
  const next = round2(base + delta);
  if (
    !Number.isFinite(next) ||
    Math.abs(next) > MAX_TX_AMOUNT ||
    Math.abs(Math.round(next * 100)) > Number.MAX_SAFE_INTEGER
  ) {
    throw bad('Переполнение баланса счёта', 'BALANCE_OVERFLOW');
  }
  return next;
}

/**
 * Применяет (sign = 1) или откатывает (sign = -1) влияние операции на счета.
 * Для перевода с кредитной карты на счёт source-счёт отсутствует (account_id = null),
 * а to_account_id получает зачисление. Для перевода карта→карта счетов нет — no-op.
 */
export async function applyAccountTransaction(tx, sign) {
  const record = asRecord(tx);
  const s = sign === -1 ? -1 : 1;
  const type = record.type;
  if (type !== 'expense' && type !== 'income' && type !== 'transfer') {
    throw bad('Неизвестный тип операции', 'INVALID_TYPE');
  }
  const rawAmount = record.amount;
  if (
    typeof rawAmount !== 'number' ||
    !Number.isFinite(rawAmount) ||
    rawAmount <= 0 ||
    rawAmount > MAX_TX_AMOUNT
  ) {
    throw bad('Некорректная сумма операции', 'INVALID_AMOUNT');
  }
  const amount = round2(rawAmount);
  if (!(amount > 0) || !Number.isFinite(amount)) {
    throw bad('Некорректная сумма операции', 'INVALID_AMOUNT');
  }
  const sourceId = normalizeAccountId(record.account_id);
  const destId = type === 'transfer' ? normalizeAccountId(record.to_account_id) : null;
  const touchesSource =
    sourceId != null &&
    (type === 'expense' || type === 'income' || type === 'transfer');
  const touchesDest = type === 'transfer' && destId != null;
  if (!touchesSource && !touchesDest) {
    return { accounts: [], affected: [] };
  }

  return mutateAccounts((accounts) => {
    const find = (id) => accounts.findIndex((a) => a && Number(a.id) === Number(id));
    const sourceIdx = touchesSource ? find(sourceId) : -1;
    const destIdx = touchesDest ? find(destId) : -1;
    if (touchesSource && sourceIdx < 0) {
      throw bad(
        type === 'transfer' ? 'Счёт списания не найден' : 'Счёт не найден',
        'ACCOUNT_NOT_FOUND',
      );
    }
    if (touchesDest && destIdx < 0) {
      throw bad('Счёт зачисления не найден', 'ACCOUNT_NOT_FOUND');
    }
    const nextAccounts = accounts.map((a) => ({ ...a }));
    const now = new Date().toISOString();
    if (type === 'expense') {
      nextAccounts[sourceIdx].balance = safeNextBalance(
        nextAccounts[sourceIdx].balance,
        -s * amount,
      );
      nextAccounts[sourceIdx].updated_at = now;
    } else if (type === 'income') {
      nextAccounts[sourceIdx].balance = safeNextBalance(
        nextAccounts[sourceIdx].balance,
        s * amount,
      );
      nextAccounts[sourceIdx].updated_at = now;
    } else if (type === 'transfer') {
      if (sourceIdx >= 0) {
        nextAccounts[sourceIdx].balance = safeNextBalance(
          nextAccounts[sourceIdx].balance,
          -s * amount,
        );
        nextAccounts[sourceIdx].updated_at = now;
      }
      if (destIdx >= 0) {
        nextAccounts[destIdx].balance = safeNextBalance(
          nextAccounts[destIdx].balance,
          s * amount,
        );
        nextAccounts[destIdx].updated_at = now;
      }
    }
    const affected = [];
    if (sourceIdx >= 0) affected.push(decorateAccount(nextAccounts[sourceIdx]));
    if (destIdx >= 0) affected.push(decorateAccount(nextAccounts[destIdx]));
    return { nextAccounts, result: { accounts: affected, affected } };
  });
}

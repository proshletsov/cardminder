// Общие проводки по счетам для операций, погашений и быстрых трат.
// Не зависит от cards.js/ledger.js, чтобы избежать циклических импортов.

import { EndpointError } from 'sdk';
import { round2 } from './format.js';
import { decorateAccount } from './money.js';
import { mutateAccounts } from './store.js';

function bad(description, code) {
  return new EndpointError(description, { code });
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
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
  const sourceId = record.account_id != null ? Number(record.account_id) : null;
  const destId =
    type === 'transfer' && record.to_account_id != null
      ? Number(record.to_account_id)
      : null;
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
    const amount = round2(record.amount);
    const now = new Date().toISOString();
    if (type === 'expense') {
      nextAccounts[sourceIdx].balance = round2(
        (Number(nextAccounts[sourceIdx].balance) || 0) - s * amount,
      );
      nextAccounts[sourceIdx].updated_at = now;
    } else if (type === 'income') {
      nextAccounts[sourceIdx].balance = round2(
        (Number(nextAccounts[sourceIdx].balance) || 0) + s * amount,
      );
      nextAccounts[sourceIdx].updated_at = now;
    } else if (type === 'transfer') {
      if (sourceIdx >= 0) {
        nextAccounts[sourceIdx].balance = round2(
          (Number(nextAccounts[sourceIdx].balance) || 0) - s * amount,
        );
        nextAccounts[sourceIdx].updated_at = now;
      }
      if (destIdx >= 0) {
        nextAccounts[destIdx].balance = round2(
          (Number(nextAccounts[destIdx].balance) || 0) + s * amount,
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

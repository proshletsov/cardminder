import { assertOwner } from '../lib/access.js';
import { deleteTransaction } from '../lib/ledger.js';

// POST /api/deleteTransaction — удаление операции с откатом баланса/долга.
export default async function (input, ctx) {
  assertOwner(ctx);
  return deleteTransaction(input);
}

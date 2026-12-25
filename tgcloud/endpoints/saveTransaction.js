import { assertOwner } from '../lib/access.js';
import { saveTransaction } from '../lib/ledger.js';

// POST /api/saveTransaction — добавление операции (расход/доход/перевод).
export default async function (input, ctx) {
  assertOwner(ctx);
  return saveTransaction(input);
}

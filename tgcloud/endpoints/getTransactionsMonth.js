import { assertOwner } from '../lib/access.js';
import { getTransactionsMonth } from '../lib/ledger.js';

// POST /api/getTransactionsMonth — операции за месяц YYYY-MM.
export default async function (input, ctx) {
  assertOwner(ctx);
  return getTransactionsMonth(input);
}

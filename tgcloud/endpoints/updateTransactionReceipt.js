import { assertOwner } from '../lib/access.js';
import { updateTransactionReceipt } from '../lib/ledger.js';

// POST /api/updateTransactionReceipt — обновление receipt_json операции без изменения балансов.
export default async function (input, ctx) {
  assertOwner(ctx);
  return updateTransactionReceipt(input);
}

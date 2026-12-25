import { assertOwner } from '../lib/access.js';
import { deleteAccount } from '../lib/ledger.js';

// POST /api/deleteAccount — удаление счёта.
export default async function (input, ctx) {
  assertOwner(ctx);
  return deleteAccount(input);
}

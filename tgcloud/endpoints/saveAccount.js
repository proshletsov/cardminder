import { assertOwner } from '../lib/access.js';
import { saveAccount } from '../lib/ledger.js';

// POST /api/saveAccount — создание/редактирование счёта.
export default async function (input, ctx) {
  assertOwner(ctx);
  return saveAccount(input);
}

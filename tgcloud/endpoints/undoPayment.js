import { assertOwner } from '../lib/access.js';
import { undoPayment } from '../lib/cards.js';

// POST /api/undoPayment — отмена последнего платежа (или указанного history_id).
export default async function (input, ctx) {
  assertOwner(ctx);
  return undoPayment(input);
}

import { assertOwner } from '../lib/access.js';
import { deleteSubscription } from '../lib/cards.js';

// POST /api/deleteSubscription — удаление подписки.
export default async function (input, ctx) {
  assertOwner(ctx);
  return deleteSubscription(input);
}

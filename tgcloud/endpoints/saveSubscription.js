import { assertOwner } from '../lib/access.js';
import { saveSubscription } from '../lib/cards.js';

// POST /api/saveSubscription — создание или редактирование подписки.
export default async function (input, ctx) {
  assertOwner(ctx);
  return saveSubscription(input);
}

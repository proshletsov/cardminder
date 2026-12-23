import { assertOwner } from '../lib/access.js';
import { saveCard } from '../lib/cards.js';

// POST /api/saveCard — создание или редактирование карты.
export default async function (input, ctx) {
  assertOwner(ctx);
  return saveCard(input);
}

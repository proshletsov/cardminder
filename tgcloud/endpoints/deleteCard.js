import { assertOwner } from '../lib/access.js';
import { deleteCard } from '../lib/cards.js';

// POST /api/deleteCard — удаление карты.
export default async function (input, ctx) {
  assertOwner(ctx);
  return deleteCard(input);
}

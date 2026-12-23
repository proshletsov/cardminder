import { assertOwner } from '../lib/access.js';
import { quickEditCard } from '../lib/cards.js';

// POST /api/quickEdit — быстрое редактирование долга и/или даты без полной формы.
export default async function (input, ctx) {
  assertOwner(ctx);
  return quickEditCard(input);
}

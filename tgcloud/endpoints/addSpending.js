import { assertOwner } from '../lib/access.js';
import { addSpending } from '../lib/cards.js';

// POST /api/addSpending — быстрое действие «+ трата / увеличить долг».
export default async function (input, ctx) {
  assertOwner(ctx);
  return addSpending(input);
}

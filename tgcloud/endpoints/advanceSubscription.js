import { assertOwner } from '../lib/access.js';
import { advanceSubscription } from '../lib/cards.js';

// POST /api/advanceSubscription — «Триал завершён / Оплачено»: перевод в платную
// или сдвиг следующей даты на период (месяц / год / N дней).
export default async function (input, ctx) {
  assertOwner(ctx);
  return advanceSubscription(input);
}

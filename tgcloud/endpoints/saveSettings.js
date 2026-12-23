import { assertOwner } from '../lib/access.js';
import { updateSettings } from '../lib/cards.js';

// POST /api/saveSettings — ставка накопительного счёта и корректировка суммы.
export default async function (input, ctx) {
  assertOwner(ctx);
  return updateSettings(input);
}

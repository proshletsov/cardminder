import { assertOwner } from '../lib/access.js';
import { payCard } from '../lib/cards.js';

// POST /api/payCard — полное или частичное погашение.
export default async function (input, ctx) {
  assertOwner(ctx);
  return payCard(input);
}

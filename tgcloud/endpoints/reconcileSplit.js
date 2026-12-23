import { assertOwner } from '../lib/access.js';
import { reconcileSplit } from '../lib/cards.js';

// POST /api/reconcileSplit — распределить разницу Сплита по графику или выделить «вне графика».
export default async function (input, ctx) {
  assertOwner(ctx);
  return reconcileSplit(input);
}

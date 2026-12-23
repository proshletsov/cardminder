import { assertOwner } from '../lib/access.js';
import { buildState } from '../lib/cards.js';

// POST /api/getState — полное состояние для Mini App.
export default async function (_input, ctx) {
  assertOwner(ctx);
  return buildState();
}

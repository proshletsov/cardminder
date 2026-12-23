import { assertOwner } from '../lib/access.js';
import { restoreBackup } from '../lib/cards.js';

// POST /api/importData — восстановление из JSON-бэкапа.
export default async function (input, ctx) {
  assertOwner(ctx);
  return restoreBackup(input);
}

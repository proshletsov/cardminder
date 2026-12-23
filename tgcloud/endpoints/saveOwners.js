import { assertOwner } from '../lib/access.js';
import { updateOwners } from '../lib/cards.js';

// POST /api/saveOwners — добавить/переименовать/удалить владельцев карт.
// При удалении владельца его карты переносятся на reassignTo (или первого в списке).
export default async function (input, ctx) {
  assertOwner(ctx);
  return updateOwners(input);
}

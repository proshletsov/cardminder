import { assertOwner } from '../lib/access.js';
import { sendBackupToChat } from '../lib/cards.js';

// POST /api/exportData — отправляет JSON-бэкап документом в чат с ботом владельцу.
export default async function (_input, ctx) {
  assertOwner(ctx);
  return sendBackupToChat();
}

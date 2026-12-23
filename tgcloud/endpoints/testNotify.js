import { assertOwner } from '../lib/access.js';
import { sendTestNotification } from '../lib/cards.js';

// POST /api/testNotify — тестовое уведомление в бот.
export default async function (_input, ctx) {
  assertOwner(ctx);
  return sendTestNotification();
}

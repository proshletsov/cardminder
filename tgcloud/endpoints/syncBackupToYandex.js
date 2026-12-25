import { assertOwner } from '../lib/access.js';
import { syncBackupToYandex } from '../lib/yandex-backup.js';

// POST /api/syncBackupToYandex — ручная выгрузка JSON-бэкапа на Яндекс Диск
// (только владелец). Токен остаётся в настройках и в ответ не возвращается.
export default async function (_input, ctx) {
  assertOwner(ctx);
  return syncBackupToYandex();
}

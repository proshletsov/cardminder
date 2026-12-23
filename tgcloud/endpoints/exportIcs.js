import { api, InputFile } from 'sdk';
import { assertOwner } from '../lib/access.js';
import { buildState } from '../lib/cards.js';
import { buildIcs } from '../lib/ics.js';
import { utf8Encode } from '../lib/format.js';
import { OWNER_ID } from '../lib/config.js';

// POST /api/exportIcs — отправляет .ics с уведомлениями выбранного горизонта в чат бота.
export default async function (input, ctx) {
  assertOwner(ctx);
  const rawHorizon = Number(input && input.horizon);
  const horizon = [30, 90, 180].includes(rawHorizon) ? rawHorizon : 90;
  const state = await buildState();
  const timeline =
    (state.notification_timelines && state.notification_timelines[`d${horizon}`]) ||
    state.notification_timeline ||
    [];
  const ics = buildIcs(timeline, state.today);
  const filename = `cardminder-notifications-${horizon}d-${state.today}.ics`;
  const msg = await api.sendDocument({
    chat_id: OWNER_ID,
    document: new InputFile(utf8Encode(ics), filename, { type: 'text/calendar' }),
    caption: `📅 CardMinder: уведомления на ${horizon} дн. — ${timeline.length} событий. Откройте файл в календаре iPhone и добавьте события.`,
  });
  return {
    sent: true,
    horizon,
    events: timeline.length,
    filename,
    message_id: msg && msg.message_id != null ? msg.message_id : null,
  };
}

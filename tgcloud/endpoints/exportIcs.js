import { api, InputFile } from 'sdk';
import { assertOwner } from '../lib/access.js';
import { buildState } from '../lib/cards.js';
import { buildIcs, filterIcsEvents, icsCalendarName, normalizeIcsScope } from '../lib/ics.js';
import { utf8Encode } from '../lib/format.js';
import { OWNER_ID } from '../lib/config.js';

// POST /api/exportIcs — отправляет .ics с уведомлениями выбранного горизонта в чат бота.
export default async function (input, ctx) {
  assertOwner(ctx);
  const rawHorizon = Number(input && input.horizon);
  const horizon = [30, 90, 180].includes(rawHorizon) ? rawHorizon : 90;
  const scope = normalizeIcsScope(input && input.scope);
  const state = await buildState();
  const allTimeline =
    (state.notification_timelines && state.notification_timelines[`d${horizon}`]) ||
    state.notification_timeline ||
    [];
  const timeline = filterIcsEvents(allTimeline, scope);
  const ics = buildIcs(timeline, state.today, icsCalendarName(scope));
  const filePrefix =
    scope === 'cards' ? 'cards' : scope === 'subscriptions' ? 'subscriptions' : 'notifications';
  const filename = `cardminder-${filePrefix}-${horizon}d-${state.today}.ics`;
  const scopeLabel =
    scope === 'cards' ? 'карты' : scope === 'subscriptions' ? 'подписки' : 'все уведомления';
  const msg = await api.sendDocument({
    chat_id: OWNER_ID,
    document: new InputFile(utf8Encode(ics), filename, { type: 'text/calendar' }),
    caption: `📅 CardMinder: ${scopeLabel} на ${horizon} дн. — ${timeline.length} событий. Откройте файл в календаре iPhone и добавьте события.`,
  });
  return {
    sent: true,
    horizon,
    scope,
    events: timeline.length,
    filename,
    message_id: msg && msg.message_id != null ? msg.message_id : null,
  };
}

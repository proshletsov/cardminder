// Общие файловые экспорты для сервера и встроенного локального бэкенда.
import { buildBackup, buildState } from '../tgcloud/lib/cards.js';
import { buildIcs, filterIcsEvents, icsCalendarName, normalizeIcsScope } from '../tgcloud/lib/ics.js';
import { mskDateString } from '../tgcloud/lib/dates.js';

export async function exportBackupFile() {
  const backup = await buildBackup();
  return {
    sent: true,
    filename: `cardminder-backup-${mskDateString()}.json`,
    mime: 'application/json',
    content: JSON.stringify(backup, null, 2),
    cards: backup.cards.length,
    subscriptions: Array.isArray(backup.subscriptions) ? backup.subscriptions.length : 0,
    accounts: Array.isArray(backup.accounts) ? backup.accounts.length : 0,
    transactions: Array.isArray(backup.transactions) ? backup.transactions.length : 0,
    history: backup.history.length,
    savings_history: backup.savings_history.length,
  };
}

export async function exportIcsFile(input) {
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
  return {
    sent: true,
    horizon,
    scope,
    events: timeline.length,
    filename: `cardminder-${filePrefix}-${horizon}d-${state.today}.ics`,
    mime: 'text/calendar',
    content: ics,
  };
}

// Unit-тесты подписок и регулярных платежей:
// каталог/поиск, создание из шаблона и вручную, триалы, сдвиг дат (включая 31-е),
// пауза, долгосрочная подписка 2031, .ics, бэкап и Zero-Knowledge в Telegram.
// Запуск: node scripts/test-subscriptions.mjs

import { register } from 'node:module';
import assert from 'node:assert/strict';

register('./mock-loader.mjs', import.meta.url);

const { kv } = await import('./mock-sdk.mjs');
const cardsLib = await import('../tgcloud/lib/cards.js');
const { buildIcs, filterIcsEvents } = await import('../tgcloud/lib/ics.js');
const { REMINDER_TEXT, buildNeutralReminders } = await import('../webapp/src/reminders.js');
const {
  SUBSCRIPTION_TEMPLATES,
  SUBSCRIPTION_CURRENCIES,
  filterSubscriptionTemplates,
  addMonthsClamped,
} = await import('../webapp/src/constants.js');
const {
  SUPPORTED_CURRENCIES,
  normalizeCurrency,
  formatCurrencyAmount,
  formatCurrencyTotals,
} = await import('../tgcloud/lib/format.js');

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(actual, expected, `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}

const REAL_NOW = Date.now;
const NOW = Date.parse('2026-12-22T10:00:00Z');
function setNow() {
  Date.now = () => NOW;
}
function restoreNow() {
  Date.now = REAL_NOW;
}

try {
  setNow();

  /* 1. Каталог шаблонов и живой поиск по названию/категории */
  const requiredLabels = [
    'Яндекс Плюс',
    'СберПрайм',
    'Т-Банк Pro',
    'Т-Банк Premium',
    'МТС Premium',
    'Ozon Premium',
    'ВК Музыка / VK Combo',
    'Кинопоиск',
    'Иви',
    'Okko',
    'Wink',
    'Start',
    'Premier',
    'Литрес',
    'Яндекс 360 (Диск)',
    'Облако Mail.ru',
    'Касперский',
    'Мобильная связь / Интернет',
    'Telegram Premium',
    'ChatGPT Plus',
    'Claude Pro',
    'Midjourney',
    'GitHub Copilot',
    'Spotify',
    'YouTube Premium',
    'Apple One / iCloud+',
    'Netflix',
    'PlayStation Plus',
    'Xbox Game Pass',
    'Google One',
    'Adobe Creative Cloud',
    'Notion',
    'VPN / Прокси',
    'OpenCode Go',
    'Google Gemini',
    'Газпром Бонус',
  ];
  const labels = SUBSCRIPTION_TEMPLATES.map((t) => t.label);
  for (const label of requiredLabels) ok(labels.includes(label), `каталог: нет сервиса ${label}`);
  eq(new Set(SUBSCRIPTION_TEMPLATES.map((t) => t.key)).size, SUBSCRIPTION_TEMPLATES.length, 'ключи подписок уникальны');
  for (const tpl of SUBSCRIPTION_TEMPLATES) {
    ok(
      Boolean(tpl.key && tpl.label && tpl.name && tpl.category) &&
        Number.isFinite(Number(tpl.amount)) &&
        Number(tpl.amount) >= 0 &&
        ['monthly', 'yearly', 'days'].includes(tpl.period) &&
        SUPPORTED_CURRENCIES.includes(tpl.currency),
      `${tpl.key}: неполный шаблон подписки`,
    );
  }

  /* 1b. Новые шаблоны подписок и валюты */
  const tplByKey = (key) => SUBSCRIPTION_TEMPLATES.find((t) => t.key === key);
  const opencode = tplByKey('opencode_go');
  eq(opencode.label, 'OpenCode Go', 'OpenCode Go: название');
  eq(opencode.category, 'AI / Разработка', 'OpenCode Go: категория');
  eq(opencode.amount, 10, 'OpenCode Go: сумма 10');
  eq(opencode.currency, 'USD', 'OpenCode Go: валюта USD');
  eq(opencode.period, 'monthly', 'OpenCode Go: ежемесячно');

  const gemini = tplByKey('google_gemini');
  eq(gemini.label, 'Google Gemini', 'Google Gemini: название');
  eq(gemini.category, 'AI / Сервисы', 'Google Gemini: категория');
  eq(gemini.amount, 20, 'Google Gemini: сумма 20');
  eq(gemini.currency, 'USD', 'Google Gemini: валюта USD');
  eq(gemini.period, 'monthly', 'Google Gemini: ежемесячно');
  ok(gemini.hint.includes('Google AI Pro / Advanced'), 'Google Gemini: подсказка Google AI Pro / Advanced');

  const gazprom = tplByKey('gazprom_bonus');
  eq(gazprom.label, 'Газпром Бонус', 'Газпром Бонус: название');
  eq(gazprom.category, 'Экосистемы / Сервисы', 'Газпром Бонус: категория');
  eq(gazprom.amount, 399, 'Газпром Бонус: сумма 399');
  eq(gazprom.currency, 'RUB', 'Газпром Бонус: валюта RUB');
  eq(gazprom.period, 'monthly', 'Газпром Бонус: ежемесячно');

  for (const key of [
    'chatgpt_plus',
    'claude_pro',
    'midjourney',
    'github_copilot',
    'google_gemini',
    'opencode_go',
    'spotify',
    'youtube_premium',
    'apple_one',
    'netflix',
    'playstation_plus',
    'xbox_game_pass',
    'google_one',
    'adobe_creative_cloud',
    'notion',
  ]) {
    eq(tplByKey(key).currency, 'USD', `${key}: зарубежный шаблон в USD`);
  }
  for (const key of ['yandex_plus', 'sberprime', 'tbank_pro', 'tbank_premium', 'gazprom_bonus']) {
    eq(tplByKey(key).currency, 'RUB', `${key}: российский шаблон в RUB`);
  }
  eq(
    SUBSCRIPTION_CURRENCIES.map((c) => c.code + ':' + c.label).join('|'),
    'RUB:₽ RUB|USD:$ USD|EUR:€ EUR',
    'чипы валют подписок',
  );

  /* 1c. Форматирование валют и группировка итогов */
  eq(normalizeCurrency(undefined), 'RUB', 'normalizeCurrency: default RUB');
  eq(normalizeCurrency('usd'), 'USD', 'normalizeCurrency: регистронезависимо');
  eq(normalizeCurrency('GBP'), 'RUB', 'normalizeCurrency: неизвестная → RUB');
  eq(formatCurrencyAmount(10, 'USD'), '$10', 'формат $10');
  eq(formatCurrencyAmount(20, 'USD'), '$20', 'формат $20');
  eq(formatCurrencyAmount(399, 'RUB'), '399 ₽', 'формат 399 ₽');
  eq(formatCurrencyAmount(15, 'EUR'), '€15', 'формат €15');
  eq(formatCurrencyTotals({ RUB: 1490, USD: 30 }), '1 490 ₽ + $30', 'итоги: 1 490 ₽ + $30');
  eq(
    formatCurrencyTotals({ EUR: 5, USD: 30, RUB: 1490 }),
    '1 490 ₽ + $30 + €5',
    'итоги: порядок RUB → USD → EUR',
  );
  eq(formatCurrencyTotals({}), '0 ₽', 'итоги: пусто → 0 ₽');
  const searchLabels = (q) => filterSubscriptionTemplates(q).map((t) => t.label);
  ok(searchLabels('ии').includes('OpenCode Go'), 'поиск "ии" находит OpenCode Go');
  ok(searchLabels('ии').includes('Google Gemini'), 'поиск "ии" находит Google Gemini');
  ok(searchLabels('экосистемы').includes('Газпром Бонус'), 'поиск "экосистемы" находит Газпром Бонус');
  for (const label of ['Кинопоиск', 'Иви', 'Okko', 'Wink', 'Start', 'Premier', 'Netflix']) {
    ok(searchLabels('кино').includes(label), `поиск "кино" должен находить ${label}`);
  }
  for (const label of ['ChatGPT Plus', 'Claude Pro', 'Midjourney', 'GitHub Copilot']) {
    ok(searchLabels('ии').includes(label), `поиск "ии" должен находить ${label}`);
  }
  for (const label of ['Яндекс Плюс', 'СберПрайм', 'Т-Банк Pro', 'Т-Банк Premium', 'МТС Premium', 'Ozon Premium']) {
    ok(searchLabels('экосистемы').includes(label), `поиск по категории "экосистемы" должен находить ${label}`);
  }
  ok(searchLabels('ЯНДЕКС').includes('Яндекс Плюс'), 'поиск по названию Яндекс');
  ok(searchLabels('яндекс').includes('Яндекс 360 (Диск)'), 'поиск по названию Яндекс 360');
  ok(searchLabels('vpn').includes('VPN / Прокси'), 'поиск VPN');
  eq(searchLabels('несуществующийсервис').length, 0, 'неизвестный запрос даёт пустой список');

  /* 2. Быстрые даты триала +1/+3 месяца и 31-е число */
  eq(addMonthsClamped('2026-12-22', 1), '2027-01-22', 'триал +1 мес');
  eq(addMonthsClamped('2026-12-22', 3), '2027-03-22', 'триал +3 мес');
  eq(addMonthsClamped('2027-01-31', 1), '2027-02-28', '31 января +1 мес = 28 февраля');
  eq(addMonthsClamped('2028-01-31', 1), '2028-02-29', '31 января 2028 +1 мес = 29 февраля');
  eq(addMonthsClamped('2028-02-29', 12), '2029-02-28', '29 февраля +1 год = 28 февраля');

  /* 3. Создание вручную, из шаблона, пауза, триал и переход в платную */
  kv._reset();
  let state = await cardsLib.buildState();
  eq(state.subscriptions.length, 0, 'старый сейф: subscriptions = [] по умолчанию');
  eq(state.subscription_summary.monthly_load, 0, 'пустые подписки: расход в месяц 0');

  const manual = await cardsLib.saveSubscription({
    name: 'Своя подписка',
    amount: '450.50',
    period: 'monthly',
    next_date: '2027-01-15',
    remind_days: 5,
    owner: 'me',
  });
  eq(manual.ok, true, 'saveSubscription вручную: ok');
  eq(manual.subscription.id, 1, 'saveSubscription вручную: id 1');
  eq(manual.subscription.amount, 450.5, 'saveSubscription вручную: сумма');
  eq(manual.subscription.currency, 'RUB', 'saveSubscription вручную: валюта по умолчанию RUB');
  eq(manual.subscription.period_days, null, 'saveSubscription вручную: period_days null для monthly');
  eq(manual.subscription.owner, 'me', 'saveSubscription вручную: владелец');
  eq(manual.subscription.owner_label, 'Я', 'saveSubscription вручную: подпись владельца');
  eq(manual.subscription.remind_days, 5, 'saveSubscription вручную: remind_days');

  const tpl = SUBSCRIPTION_TEMPLATES.find((t) => t.key === 'chatgpt_plus');
  const fromTemplate = await cardsLib.saveSubscription({
    name: tpl.name,
    amount: tpl.amount,
    currency: tpl.currency,
    period: tpl.period,
    next_date: '2026-12-30',
    is_trial: true,
    remind_days: 2,
  });
  eq(fromTemplate.ok, true, 'saveSubscription из шаблона: ok');
  eq(fromTemplate.subscription.name, 'ChatGPT Plus', 'saveSubscription из шаблона: имя');
  eq(fromTemplate.subscription.amount, 20, 'saveSubscription из шаблона: сумма 20');
  eq(fromTemplate.subscription.currency, 'USD', 'saveSubscription из шаблона: валюта USD');
  eq(fromTemplate.subscription.is_trial, true, 'saveSubscription из шаблона: триал');
  eq(fromTemplate.subscription.remind_days, 2, 'по умолчанию remind_days = 2');

  state = await cardsLib.buildState();
  eq(state.subscriptions.length, 2, 'getState: 2 подписки');
  eq(state.subscription_summary.active_count, 1, 'сводка: активных 1');
  eq(state.subscription_summary.trial_count, 1, 'сводка: триалов 1');
  eq(state.subscription_summary.monthly_load, 450.5, 'триал не входит в расход в месяц');

  const paused = await cardsLib.saveSubscription({ id: 1, paused: true });
  eq(paused.subscription.paused, true, 'пауза: paused true');
  eq(paused.subscription.name, 'Своя подписка', 'пауза сохраняет остальные поля');
  eq(paused.subscription.amount, 450.5, 'пауза сохраняет сумму');
  state = await cardsLib.buildState();
  eq(state.subscription_summary.paused_count, 1, 'сводка: на паузе 1');
  eq(state.subscription_summary.monthly_load, 0, 'подписка на паузе не входит в расход');
  ok(
    !state.notification_timelines.d90.some((ev) => ev.kind === 'subscription' && ev.subscription_id === 1),
    'подписка на паузе не попадает в таймлайн',
  );
  await cardsLib.saveSubscription({ id: 1, paused: false });
  state = await cardsLib.buildState();
  eq(state.subscription_summary.paused_count, 0, 'пауза снята');
  eq(state.subscription_summary.monthly_load, 450.5, 'после снятия паузы расход снова учитывается');

  const advancedTrial = await cardsLib.advanceSubscription({ id: 2 });
  eq(advancedTrial.subscription.is_trial, false, 'триал завершён: is_trial false');
  eq(advancedTrial.subscription.next_date, '2027-01-30', 'триал завершён: дата сдвинута на +1 мес');
  state = await cardsLib.buildState();
  eq(state.subscription_summary.trial_count, 0, 'после перевода триала: триалов 0');
  eq(state.subscription_summary.monthly_load, 450.5, 'после перевода триала RUB-расход без смешивания с USD');
  eq(state.subscription_summary.monthly_load_by_currency.USD, 20, 'после перевода триала USD-расход 20');
  eq(
    formatCurrencyTotals(state.subscription_summary.monthly_load_by_currency),
    '450,50 ₽ + $20',
    'итоги после перевода триала по валютам',
  );

  // Просроченный триал: остаётся платной с текущей даты
  const overdueTrial = await cardsLib.saveSubscription({
    name: 'Просроченный триал',
    amount: 100,
    period: 'monthly',
    next_date: '2026-12-20',
    is_trial: true,
  });
  const overdueAdv = await cardsLib.advanceSubscription({ id: overdueTrial.id });
  eq(overdueAdv.subscription.is_trial, false, 'просроченный триал: is_trial false');
  eq(overdueAdv.subscription.next_date, '2026-12-22', 'просроченный триал: платная с текущей даты');

  /* 4. Сдвиг периодов: +1 мес с 31-го, +1 год, +N дней; удаление */
  kv._reset();
  const d31 = await cardsLib.saveSubscription({
    name: 'Сдвиг 31',
    amount: 300,
    period: 'monthly',
    next_date: '2027-01-31',
  });
  const d31Next = await cardsLib.advanceSubscription({ id: d31.id });
  eq(d31Next.subscription.next_date, '2027-02-28', 'advance 31.01 +1 мес = 28.02');

  const yearLeap = await cardsLib.saveSubscription({
    name: 'Годовой високосный',
    amount: 1200,
    period: 'yearly',
    next_date: '2028-02-29',
  });
  const yearNext = await cardsLib.advanceSubscription({ id: yearLeap.id });
  eq(yearNext.subscription.next_date, '2029-02-28', 'advance 29.02.2028 +1 год = 28.02.2029');

  const daysSub = await cardsLib.saveSubscription({
    name: 'Каждые 45 дней',
    amount: 900,
    period: 'days',
    period_days: 45,
    next_date: '2027-01-01',
  });
  eq(daysSub.subscription.period_days, 45, 'period_days сохранён');
  const daysNext = await cardsLib.advanceSubscription({ id: daysSub.id });
  eq(daysNext.subscription.next_date, '2027-02-15', 'advance +45 дней');

  const deleted = await cardsLib.deleteSubscription({ id: daysSub.id });
  eq(deleted.deleted, true, 'deleteSubscription: deleted');
  state = await cardsLib.buildState();
  ok(!state.subscriptions.some((s) => s.id === daysSub.id), 'удалённая подписка исчезла из состояния');

  /* 5. Долгосрочная 2031, таймлайн/ICS/Zero-Knowledge и бэкап */
  kv._reset();
  const regular = await cardsLib.saveSubscription({
    name: 'Секретный сервис',
    amount: 777,
    period: 'monthly',
    next_date: '2026-12-25',
    remind_days: 2,
  });
  const trial = await cardsLib.saveSubscription({
    name: 'Пробный сервис',
    amount: 999,
    period: 'monthly',
    next_date: '2026-12-24',
    is_trial: true,
    remind_days: 1,
  });
  const longTerm = await cardsLib.saveSubscription({
    name: 'Далёкий сервис',
    amount: 9999,
    period: 'yearly',
    next_date: '2031-05-01',
    remind_days: 2,
  });
  const pausedSub = await cardsLib.saveSubscription({
    name: 'Пауза сервис',
    amount: 555,
    period: 'monthly',
    next_date: '2026-12-23',
    paused: true,
  });

  state = await cardsLib.buildState();
  eq(state.subscriptions.length, 4, 'состояние: 4 подписки');
  eq(state.subscription_summary.active_count, 2, 'сводка: активных 2 (включая долгосрочную)');
  eq(state.subscription_summary.trial_count, 1, 'сводка: триалов 1');
  eq(state.subscription_summary.long_term_count, 1, 'сводка: долгосрочных 1');
  eq(state.subscription_summary.monthly_load, 777, 'расход в месяц без триала/долгосрочной/паузы');
  eq(state.subscription_summary.long_term_total, 9999, 'долгосрочная сумма учтена отдельно');
  eq(state.subscriptions.find((s) => s.id === longTerm.id).long_term, true, '2031 помечена long_term');
  eq(state.subscriptions.find((s) => s.id === longTerm.id).next_date, '2031-05-01', 'дата 2031 хранится');

  const d90 = state.notification_timelines.d90;
  const subEvents = d90.filter((ev) => ev.kind === 'subscription');
  ok(
    subEvents.some((ev) => ev.subscription_id === regular.id) &&
      subEvents.some((ev) => ev.subscription_id === trial.id),
    'таймлайн d90 содержит активные подписки',
  );
  ok(
    !subEvents.some((ev) => ev.subscription_id === longTerm.id),
    '2031 не попадает в 90-дневный таймлайн',
  );
  ok(
    !state.notification_timelines.d180.some((ev) => ev.kind === 'subscription' && ev.subscription_id === longTerm.id),
    '2031 не попадает и в 180-дневный таймлайн',
  );
  ok(
    !subEvents.some((ev) => ev.subscription_id === pausedSub.id),
    'подписка на паузе отсутствует в таймлайне',
  );

  // Zero-Knowledge: в Telegram уходят только даты/время и нейтральный текст
  const neutral = buildNeutralReminders(state, NOW);
  ok(neutral.length > 0, 'обезличенные напоминания не пусты');
  ok(
    neutral.every(
      (item) =>
        Object.keys(item).sort().join(',') === 'at,id,text' &&
        item.text === REMINDER_TEXT &&
        /^rem-\d{8}-\d{4}$/.test(item.id),
    ),
    'напоминания содержат только id/at/нейтральный text',
  );
  ok(
    neutral.some((item) => item.id === 'rem-20261223-1000'),
    'в напоминаниях есть дата списания/окончания триала',
  );
  const neutralText = JSON.stringify(neutral);
  for (const secret of ['Секретный сервис', 'Пробный сервис', 'Далёкий сервис', 'Пауза сервис', 'Я', 'Жена', 'amount', 'owner']) {
    ok(!neutralText.includes(secret), `Zero-Knowledge: в Telegram не утекло "${secret}"`);
  }

  // .ics: подписки в пределах горизонта попадают, 2031 — нет
  const ics = buildIcs(d90, state.today);
  ok(ics.includes('BEGIN:VCALENDAR') && ics.includes('BEGIN:VALARM'), 'ICS: календарь и VALARM');
  ok(ics.includes('Подписка') && ics.includes('Секретный сервис'), 'ICS: подписка и название сервиса');
  ok(ics.includes('Пробный сервис'), 'ICS: триал');
  ok(!ics.includes('Далёкий сервис'), 'ICS d90 не содержит подписку 2031');
  const icsSubOnly = filterIcsEvents(d90, 'subscriptions');
  const icsCardsOnly = filterIcsEvents(d90, 'cards');
  ok(icsSubOnly.length > 0, 'ICS subscriptions: события подписок есть');
  ok(
    icsSubOnly.every((ev) => ev.kind === 'subscription' || ev.subscription_id != null),
    'ICS subscriptions: только события подписок',
  );
  ok(
    icsCardsOnly.every((ev) => ev.kind !== 'subscription' && ev.subscription_id == null),
    'ICS cards: без событий подписок',
  );
  eq(
    icsSubOnly.length + icsCardsOnly.length,
    d90.length,
    'ICS scope: подписки + карты = все события горизонта',
  );

  // Бэкап: подписки сохраняются, старый бэкап без subscriptions даёт []
  const backup = await cardsLib.buildBackup();
  eq(Array.isArray(backup.subscriptions) && backup.subscriptions.length, 4, 'bэкап содержит 4 подписки');
  const backupJson = JSON.stringify(backup);
  ok(backupJson.includes('2031-05-01'), 'бэкап сохраняет дату 2031');
  await cardsLib.deleteSubscription({ id: regular.id });
  const restored = await cardsLib.restoreBackup({ backup });
  eq(restored.restored, true, 'restoreBackup: restored');
  eq(restored.subscriptions, 4, 'restoreBackup: подписок 4');
  state = await cardsLib.buildState();
  eq(state.subscriptions.length, 4, 'после restore 4 подписки');
  eq(state.subscriptions.find((s) => s.id === longTerm.id).next_date, '2031-05-01', 'после restore 2031 сохранён');

  const oldBackup = JSON.parse(JSON.stringify(backup));
  delete oldBackup.subscriptions;
  const oldRestored = await cardsLib.restoreBackup({ backup: oldBackup });
  eq(oldRestored.subscriptions, 0, 'старый бэкап без subscriptions: 0');
  state = await cardsLib.buildState();
  eq(state.subscriptions.length, 0, 'старый бэкап: subscriptions = [] без ошибок');

  /* 6. Валюты подписок: модель, сводка по валютам, таймлайн/ICS, бэкап */
  kv._reset();
  const rub1 = await cardsLib.saveSubscription({
    name: 'Яндекс Плюс',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2027-01-10',
    remind_days: 2,
  });
  await cardsLib.saveSubscription({
    name: 'Газпром Бонус',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2027-01-11',
    remind_days: 2,
  });
  await cardsLib.saveSubscription({
    name: 'Российский сервис',
    amount: 692,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2027-01-12',
    remind_days: 2,
  });
  const opencodeSub = await cardsLib.saveSubscription({
    name: 'OpenCode Go',
    amount: 10,
    currency: 'USD',
    period: 'monthly',
    next_date: '2027-01-13',
    remind_days: 2,
  });
  await cardsLib.saveSubscription({
    name: 'Google Gemini',
    amount: 20,
    currency: 'USD',
    period: 'monthly',
    next_date: '2027-01-14',
    remind_days: 2,
  });
  const eurSub = await cardsLib.saveSubscription({
    name: 'Евро сервис',
    amount: 5,
    currency: 'EUR',
    period: 'monthly',
    next_date: '2027-01-15',
    remind_days: 2,
  });
  eq(eurSub.subscription.currency, 'EUR', 'saveSubscription: валюта EUR сохраняется');

  await assert.rejects(
    () =>
      cardsLib.saveSubscription({
        name: 'Неверная валюта',
        amount: 10,
        currency: 'GBP',
        period: 'monthly',
        next_date: '2027-01-15',
      }),
    /Валюта подписки/,
    'saveSubscription: неизвестная валюта отклонена',
  );

  state = await cardsLib.buildState();
  eq(state.subscription_summary.monthly_load_by_currency.RUB, 1490, 'сводка: RUB 1 490');
  eq(state.subscription_summary.monthly_load_by_currency.USD, 30, 'сводка: USD 30');
  eq(state.subscription_summary.monthly_load_by_currency.EUR, 5, 'сводка: EUR 5');
  eq(state.subscription_summary.monthly_load, 1490, 'legacy monthly_load = только RUB');
  eq(
    formatCurrencyTotals(state.subscription_summary.monthly_load_by_currency),
    '1 490 ₽ + $30 + €5',
    'сводка: итоги по валютам не смешиваются',
  );

  const longUsd = await cardsLib.saveSubscription({
    name: 'Долгий USD',
    amount: 100,
    currency: 'USD',
    period: 'yearly',
    next_date: '2031-05-01',
  });
  ok(Boolean(longUsd.id), 'долгосрочная USD-подписка создана');
  state = await cardsLib.buildState();
  eq(state.subscription_summary.long_term_total_by_currency.USD, 100, 'сводка: долгосрочные USD 100');
  eq(state.subscription_summary.long_term_total, 0, 'legacy long_term_total = только RUB');
  eq(
    formatCurrencyTotals(state.subscription_summary.long_term_total_by_currency),
    '$100',
    'сводка: долгосрочные по валютам',
  );
  await cardsLib.deleteSubscription({ id: longUsd.id });
  state = await cardsLib.buildState();

  const d90Cur = state.notification_timelines.d90;
  const opencodeEv = d90Cur.find(
    (ev) => ev.kind === 'subscription' && ev.subscription_id === opencodeSub.id,
  );
  ok(Boolean(opencodeEv), 'таймлайн: событие OpenCode Go');
  eq(opencodeEv.currency, 'USD', 'таймлайн: валюта события USD');
  eq(formatCurrencyAmount(opencodeEv.amount, opencodeEv.currency), '$10', 'таймлайн: $10');
  const rubEv = d90Cur.find((ev) => ev.kind === 'subscription' && ev.subscription_id === rub1.id);
  eq(formatCurrencyAmount(rubEv.amount, rubEv.currency), '399 ₽', 'таймлайн: 399 ₽');

  const icsCur = buildIcs(d90Cur, state.today);
  ok(icsCur.includes('$10'), 'ICS: сумма $10');
  ok(icsCur.includes('$20'), 'ICS: сумма $20');
  ok(icsCur.includes('399 ₽'), 'ICS: сумма 399 ₽');

  const backupCur = await cardsLib.buildBackup();
  eq(
    backupCur.subscriptions.find((sub) => sub.name === 'OpenCode Go').currency,
    'USD',
    'бэкап: валюта USD сохранена',
  );
  await cardsLib.deleteSubscription({ id: opencodeSub.id });
  const restoredCur = await cardsLib.restoreBackup({ backup: backupCur });
  eq(restoredCur.restored, true, 'restoreBackup с валютами: restored');
  state = await cardsLib.buildState();
  eq(
    state.subscriptions.find((sub) => sub.name === 'OpenCode Go').currency,
    'USD',
    'restoreBackup: валюта USD восстановлена',
  );

  // Старые подписки без поля currency читаются как RUB.
  kv._reset();
  await kv.set('cardminder:subscriptions', [
    {
      id: 1,
      name: 'Старая подписка',
      amount: 100,
      period: 'monthly',
      period_days: null,
      next_date: '2027-01-10',
      is_trial: false,
      remind_days: 2,
      paused: false,
      owner: '',
    },
  ]);
  state = await cardsLib.buildState();
  eq(state.subscriptions[0].currency, 'RUB', 'старая подписка без currency → RUB');
  eq(state.subscription_summary.monthly_load_by_currency.RUB, 100, 'старая подписка в RUB-итогах');

  /* 7. Привязка подписки к карте (card_id), удаление карты и кассовый разрыв */
  kv._reset();
  const linkedCard = await cardsLib.saveCard({
    name: 'Карта для подписки',
    owner: 'me',
    type: 'floating_grace',
    debt: 50000,
    due_date: '2026-12-24',
  });
  const linkedCardId = String(linkedCard.card.id);
  const linkedSub = await cardsLib.saveSubscription({
    name: 'Привязанная подписка',
    amount: 1000,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2026-12-23',
    card_id: linkedCardId,
  });
  eq(linkedSub.subscription.card_id, linkedCardId, 'saveSubscription: card_id сохраняется строкой');
  state = await cardsLib.buildState();
  let linkedView = state.subscriptions.find((sub) => sub.id === linkedSub.id);
  eq(linkedView.card_id, linkedCardId, 'buildState: card_id подписки сохранён');
  eq(linkedView.card_name, 'Карта для подписки', 'buildState: card_name подписки заполнен');
  const linkedBackup = await cardsLib.buildBackup();
  eq(
    linkedBackup.subscriptions.find((sub) => sub.id === linkedSub.id).card_id,
    linkedCardId,
    'бэкап сохраняет card_id подписки',
  );
  const clearedCard = await cardsLib.saveSubscription({ id: linkedSub.id, card_id: '' });
  eq(clearedCard.subscription.card_id, null, 'saveSubscription: пустой card_id → null');
  await cardsLib.saveSubscription({ id: linkedSub.id, card_id: linkedCardId });
  await cardsLib.deleteCard({ id: linkedCard.card.id });
  state = await cardsLib.buildState();
  linkedView = state.subscriptions.find((sub) => sub.id === linkedSub.id);
  eq(linkedView.card_id, null, 'удаление карты: card_id сброшен в null при отображении');
  eq(linkedView.card_name, null, 'удаление карты: card_name сброшен в null');

  await assert.rejects(
    () =>
      cardsLib.saveSubscription({
        name: 'Плохая привязка',
        amount: 100,
        period: 'monthly',
        next_date: '2027-01-10',
        card_id: { bad: true },
      }),
    /карта оплаты/i,
    'saveSubscription: объект в card_id отклонён',
  );

  // 7b. Кассовый разрыв: неподписанная рублёвая подписка — прямой расход.
  let gap = cardsLib.buildCashGapForecast(
    [],
    '2026-12-22',
    { amount: 0, rate: 0 },
    7,
    [
      {
        id: 1,
        name: 'Подписка RUB',
        amount: 1000,
        currency: 'RUB',
        period: 'monthly',
        next_date: '2026-12-23',
      },
      {
        id: 2,
        name: 'На паузе',
        amount: 5000,
        currency: 'RUB',
        period: 'monthly',
        next_date: '2026-12-23',
        paused: true,
      },
      {
        id: 3,
        name: 'USD без курса',
        amount: 10,
        currency: 'USD',
        period: 'monthly',
        next_date: '2026-12-24',
      },
    ],
  );
  eq(gap.need, 1000, 'cash gap: неподписанная RUB-подписка в расходах');
  eq(gap.subscriptions_need, 1000, 'cash gap: subscriptions_need 1000');
  ok(
    gap.items.some(
      (it) =>
        it.subscription_id === 1 &&
        it.date === '2026-12-23' &&
        it.amount === 1000 &&
        it.linked_card === false,
    ),
    'cash gap: item неподписанной подписки на next_date',
  );
  ok(
    !gap.items.some((it) => it.subscription_id === 2),
    'cash gap: подписка на паузе не учитывается',
  );
  ok(
    !gap.items.some((it) => it.subscription_id === 3),
    'cash gap: USD без курса не искажает рублёвый баланс',
  );

  // 7c. Валютные подписки: рублёвый эквивалент или курс из настроек.
  gap = cardsLib.buildCashGapForecast(
    [],
    '2026-12-22',
    { amount: 0, rate: 0 },
    7,
    [
      {
        id: 4,
        name: 'USD с курсом',
        amount: 10,
        currency: 'USD',
        period: 'monthly',
        next_date: '2026-12-24',
      },
      {
        id: 5,
        name: 'EUR эквивалент',
        amount: 5,
        currency: 'EUR',
        period: 'monthly',
        next_date: '2026-12-25',
        rub_amount: 500,
      },
    ],
    { settings: { usd_rate: 90 } },
  );
  eq(gap.need, 1400, 'cash gap: USD по курсу 90 + EUR rub_amount 500');
  eq(
    gap.items.find((it) => it.subscription_id === 4).amount,
    900,
    'cash gap: USD 10 × 90 = 900 ₽',
  );
  eq(
    gap.items.find((it) => it.subscription_id === 5).amount,
    500,
    'cash gap: EUR rub_amount 500 ₽',
  );

  // 7d. Подписка, привязанная к карте: увеличивает долг к дедлайну карты.
  const gapCard = {
    id: 10,
    name: 'Карта с подпиской',
    owner: 'me',
    owner_label: 'Я',
    type: 'floating_grace',
    active: true,
    debt: 10000,
    amount_due: 10000,
    due_date: '2026-12-26',
    due_date_effective: '2026-12-26',
  };
  gap = cardsLib.buildCashGapForecast(
    [gapCard],
    '2026-12-22',
    { amount: 0, rate: 0 },
    7,
    [
      {
        id: 6,
        name: 'Linked Sub',
        amount: 2000,
        currency: 'RUB',
        period: 'monthly',
        next_date: '2026-12-23',
        card_id: '10',
      },
    ],
  );
  eq(gap.need, 12000, 'cash gap: привязанная подписка увеличивает платёж по карте');
  eq(gap.subscriptions_need, 2000, 'cash gap: subscriptions_need по привязанной 2000');
  ok(
    gap.items.some(
      (it) =>
        it.subscription_id === 6 &&
        it.date === '2026-12-26' &&
        it.card_id === 10 &&
        it.amount === 2000 &&
        it.linked_card === true,
    ),
    'cash gap: привязанная подписка на дату дедлайна карты',
  );

  // Дедлайн карты вне 7-дневного окна — списание не попадает в недельный разрыв.
  gap = cardsLib.buildCashGapForecast(
    [
      {
        ...gapCard,
        id: 11,
        due_date: '2027-01-20',
        due_date_effective: '2027-01-20',
        debt: 0,
        amount_due: 0,
      },
    ],
    '2026-12-22',
    { amount: 0, rate: 0 },
    7,
    [
      {
        id: 7,
        name: 'Linked Far',
        amount: 2000,
        currency: 'RUB',
        period: 'monthly',
        next_date: '2026-12-23',
        card_id: '11',
      },
    ],
  );
  eq(gap.need, 0, 'cash gap: дедлайн карты вне окна не создаёт расход на неделе');

  console.log(`ALL SUBSCRIPTION TESTS PASSED (${checks} assertions)`);
} finally {
  restoreNow();
}

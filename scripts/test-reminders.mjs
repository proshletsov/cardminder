// Unit-тесты клиентских обезличенных напоминаний и simple-request отправки.
// Запуск: node scripts/test-reminders.mjs

import assert from 'node:assert/strict';
import {
  REMINDER_TEXT,
  buildNeutralReminders,
  buildReminderPayload,
  postReminders,
  sendTelegramReminders,
} from '../webapp/src/reminders.js';

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(a, b, msg) {
  assert.equal(a, b, msg);
  checks++;
}

const NOW = Date.UTC(2026, 4, 10, 12, 0, 0); // 10.05.2026 15:00 МСК
const data = {
  cards: [
    {
      id: 1,
      active: true,
      name: 'Секретная карта Альфа-Банк',
      owner_label: 'Жена',
      debt: 123456.78,
      credit_limit: 500000,
      due_date_effective: '2026-05-12',
    },
  ],
  notification_timelines: {
    d90: [
      {
        date: '2026-05-12',
        time_msk: '10:00',
        kind: 'payment',
        card_name: 'Секретная карта Альфа-Банк',
        amount: 123456.78,
        owner_label: 'Жена',
        title: 'День платежа',
      },
      {
        date: '2026-05-12',
        time_msk: '10:00',
        kind: 'limit',
        card_name: 'Секретная карта Альфа-Банк',
        amount: 60000,
        title: 'День выписки',
      },
      {
        date: '2026-05-01',
        time_msk: '10:00',
        kind: 'payment',
        card_name: 'Старое',
        title: 'Прошлое',
      },
    ],
  },
};

const list = buildNeutralReminders(data, NOW);
eq(list.length, 1, 'дубли одного времени должны схлопываться, прошлое отбрасывается');
eq(list[0].id, 'rem-20260512-1000', 'id должен быть детерминированным и без приватных данных');
eq(list[0].text, REMINDER_TEXT, 'текст напоминания должен быть только нейтральным');
eq(list[0].at, Date.parse('2026-05-12T10:00:00+03:00'), 'время напоминания (МСК)');
const serialized = JSON.stringify(list);
for (const secret of ['Секретная', 'Альфа', '123456', '500000', 'Жена', '60000']) {
  ok(!serialized.includes(secret), `в напоминании утекло приватное: ${secret}`);
}
ok(
  list.every((item) => Object.keys(item).sort().join(',') === 'at,id,text'),
  'в payload не должно быть приватных полей',
);

const payload = buildReminderPayload(data, 'initData=abc', NOW);
eq(payload.initData, 'initData=abc', 'initData должен передаваться');
eq(payload.reminders.length, 1, 'payload reminders');

// Фолбэк без timeline — только дата дедлайна, тоже без имён/сумм.
const fallback = buildNeutralReminders({ cards: data.cards }, NOW);
eq(fallback.length, 1, 'фолбэк по due_date_effective');
eq(fallback[0].id, 'rem-20260512-1000', 'фолбэк id');
ok(!JSON.stringify(fallback).includes('Альфа'), 'фолбэк не должен раскрывать имя карты');

// Отправка: simple request text/plain (без preflight OPTIONS), JSON в теле.
let captured = null;
const fakeFetch = async (url, opts) => {
  captured = { url, opts };
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
  };
};
const res = await postReminders(payload, {
  endpoint: 'https://example.test/api/reminders',
  fetchImpl: fakeFetch,
});
eq(res.ok, true, 'postReminders должен вернуть JSON');
ok(captured && captured.opts.method === 'POST', 'метод POST');
eq(captured.opts.headers['Content-Type'], 'text/plain;charset=UTF-8', 'Content-Type должен быть text/plain (simple request)');
eq(captured.opts.mode, 'cors', 'mode cors');
const sentBody = JSON.parse(captured.opts.body);
eq(sentBody.initData, 'initData=abc', 'initData в теле');
eq(sentBody.reminders.length, 1, 'reminders в теле');
ok(!/Альфа|123456|500000/.test(captured.opts.body), 'тело запроса не должно содержать приватные данные');

const skipped = await sendTelegramReminders({ enabled: true, data, initData: '' });
ok(skipped.skipped, 'без initData отправка должна пропускаться');
const disabled = await sendTelegramReminders({ enabled: false, data, initData: 'x', fetchImpl: fakeFetch });
ok(disabled.skipped, 'при выключенном переключателе отправка пропускается');

console.log(`ALL REMINDERS TESTS PASSED (${checks} assertions)`);

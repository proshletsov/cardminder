// Unit-тесты проверки подписи Telegram.WebApp.initData (HMAC-SHA256).
// Запуск: node scripts/test-initdata.mjs

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  verifyTelegramInitData,
  computeInitDataHash,
  sha256Bytes,
  bytesToHex,
} from '../tgcloud/lib/initdata.js';

const BOT_TOKEN = '12345678:TEST_BOT_TOKEN_FOR_UNIT_TESTS';
const NOW_MS = Date.UTC(2026, 4, 10, 12, 0, 0); // фиксированное «сейчас»

function nodeHmac(key, msg) {
  return crypto.createHmac('sha256', key).update(msg).digest();
}

function makeInitData(fields, botToken) {
  const pairs = Object.keys(fields)
    .filter((key) => key !== 'hash' && fields[key] != null)
    .map((key) => [key, String(fields[key])])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = nodeHmac('WebAppData', botToken);
  const hash = nodeHmac(secret, dataCheckString).toString('hex');
  const params = new URLSearchParams();
  pairs.forEach(([k, v]) => params.append(k, v));
  params.append('hash', hash);
  return params.toString();
}

const nowSec = Math.floor(NOW_MS / 1000);
const baseFields = {
  auth_date: String(nowSec - 60),
  query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
  user: JSON.stringify({ id: 12345678, first_name: 'Test', username: 'tester' }),
};

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(a, b, msg) {
  assert.equal(a, b, msg);
  checks++;
}

// SHA-256 контрольный вектор.
eq(
  bytesToHex(sha256Bytes(new TextEncoder().encode('abc'))),
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  'sha256("abc") не совпадает с эталоном',
);

const valid = makeInitData(baseFields, BOT_TOKEN);
eq(computeInitDataHash(valid, BOT_TOKEN), new URLSearchParams(valid).get('hash'), 'computeInitDataHash не совпадает с HMAC');

// 1. Валидная подпись.
const r1 = verifyTelegramInitData(valid, BOT_TOKEN, { nowMs: NOW_MS });
ok(r1.ok, 'валидный initData отклонён: ' + (r1.reason || ''));
eq(r1.userId, 12345678, 'user.id извлечён неверно');
eq(r1.user.username, 'tester', 'user.username потерян');

// 2. Подменённый user.id после подписи.
const tampered = valid.replace(
  encodeURIComponent(baseFields.user),
  encodeURIComponent(JSON.stringify({ id: 87654321, first_name: 'Hacker' })),
);
const r2 = verifyTelegramInitData(tampered, BOT_TOKEN, { nowMs: NOW_MS });
ok(!r2.ok && r2.reason === 'bad_signature', 'подменённый user.id должен давать bad_signature');
eq(r2.userId, undefined, 'для подделанного initData не должно быть userId');

// 3. Другой bot token.
const r3 = verifyTelegramInitData(valid, 'other:token', { nowMs: NOW_MS });
ok(!r3.ok && r3.reason === 'bad_signature', 'чужой bot token должен отклоняться');

// 4. Просроченный auth_date (> 24 часов).
const oldFields = {
  ...baseFields,
  auth_date: String(nowSec - 25 * 60 * 60),
};
const r4 = verifyTelegramInitData(makeInitData(oldFields, BOT_TOKEN), BOT_TOKEN, {
  nowMs: NOW_MS,
});
ok(!r4.ok && r4.reason === 'expired', 'просроченный auth_date должен отклоняться');

// 5. Будущий auth_date (более 5 минут вперёд).
const futureFields = {
  ...baseFields,
  auth_date: String(nowSec + 3600),
};
const r5 = verifyTelegramInitData(makeInitData(futureFields, BOT_TOKEN), BOT_TOKEN, {
  nowMs: NOW_MS,
});
ok(!r5.ok && r5.reason === 'future_auth_date', 'auth_date из будущего должен отклоняться');

// 6. Пустой initData / без hash / нет user.
ok(!verifyTelegramInitData('', BOT_TOKEN, { nowMs: NOW_MS }).ok, 'пустой initData должен отклоняться');
ok(
  !verifyTelegramInitData('auth_date=' + nowSec + '&user=' + encodeURIComponent(baseFields.user), BOT_TOKEN, { nowMs: NOW_MS }).ok,
  'initData без hash должен отклоняться',
);
const noUser = makeInitData({ auth_date: String(nowSec - 10) }, BOT_TOKEN);
const r6 = verifyTelegramInitData(noUser, BOT_TOKEN, { nowMs: NOW_MS });
ok(!r6.ok && r6.reason === 'bad_user', 'initData без user должен отклоняться');

// 7. Кастомный maxAge.
const r7 = verifyTelegramInitData(valid, BOT_TOKEN, { nowMs: NOW_MS, maxAgeSec: 10 });
ok(!r7.ok && r7.reason === 'expired', 'maxAgeSec должен учитываться');

console.log(`ALL INITDATA TESTS PASSED (${checks} assertions)`);

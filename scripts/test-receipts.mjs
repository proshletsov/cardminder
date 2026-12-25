// Unit-тесты чеков этапа 2: parseReceiptQr, normalizeReceipt, категории,
// проверка через proverkacheka.com, обновление receipt_json и бэкапы.
// Запуск: node scripts/test-receipts.mjs

import { register } from 'node:module';
import assert from 'node:assert/strict';

register('./mock-loader.mjs', import.meta.url);

const { kv, setMockFetch } = await import('./mock-sdk.mjs');
const { OWNER_ID } = await import('./mock-config.mjs');
const OWNER_CTX = { initData: { user: { id: OWNER_ID } } };
const cardsLib = await import('../tgcloud/lib/cards.js');
const money = await import('../tgcloud/lib/money.js');
const receipts = await import('../tgcloud/lib/receipts.js');
const ledger = await import('../tgcloud/lib/ledger.js');
const store = await import('../tgcloud/lib/store.js');
const fetchReceiptDetails = (await import('../tgcloud/endpoints/fetchReceiptDetails.js')).default;

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(
    actual,
    expected,
    `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
  checks++;
}
async function rejectsCode(fn, code, msg) {
  let err = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  ok(err, `${msg}: ожидалась ошибка ${code}`);
  const actual = err && (err.parameters ? err.parameters.code : err.code);
  eq(actual, code, `${msg}: код ошибки`);
}

const REAL_NOW = Date.now;
const NOW = Date.parse('2026-12-25T10:00:00Z');
Date.now = () => NOW;

const QR = 't=20261225T2030&s=3450.00&fn=9281440300012345&i=123456&fp=9876543210&n=1';

async function resetEmptyCards() {
  kv._reset();
  await kv.set('cardminder:cards', []);
}

try {
  /* 1. parseReceiptQr */
  let qr = money.parseReceiptQr(QR);
  eq(qr.valid, true, 'parseReceiptQr: валидная строка');
  eq(qr.amount, 3450, 'parseReceiptQr: сумма');
  eq(qr.date, '2026-12-25', 'parseReceiptQr: дата');
  eq(qr.time, '20:30', 'parseReceiptQr: время');
  eq(qr.fn, '9281440300012345', 'parseReceiptQr: ФН');
  eq(qr.fd, '123456', 'parseReceiptQr: ФД из i');
  eq(qr.fp, '9876543210', 'parseReceiptQr: ФП');
  eq(qr.n, 1, 'parseReceiptQr: признак расчёта');
  eq(qr.qr_raw, QR, 'parseReceiptQr: qr_raw');

  qr = money.parseReceiptQr(
    '  https://example.test/check?t=20261225T203045&s=100,5&fn=00123&i=00456&fp=00789&n=2&extra=1  ',
  );
  eq(qr.valid, true, 'parseReceiptQr: URL/секунды/запятая');
  eq(qr.amount, 100.5, 'parseReceiptQr: запятая в сумме');
  eq(qr.time, '20:30:45', 'parseReceiptQr: секунды во времени');
  eq(qr.fn, '00123', 'parseReceiptQr: ведущие нули ФН');
  eq(qr.fd, '00456', 'parseReceiptQr: ведущие нули ФД');
  eq(qr.fp, '00789', 'parseReceiptQr: ведущие нули ФП');
  eq(qr.n, 2, 'parseReceiptQr: n=2');

  qr = money.parseReceiptQr('');
  eq(qr.valid, false, 'parseReceiptQr: пустая строка невалидна');
  eq(qr.qr_raw, '', 'parseReceiptQr: пустой qr_raw');

  for (const [bad, label] of [
    ['t=20261325T2030&s=100&fn=1&i=2&fp=3&n=1', 'несуществующая дата'],
    ['t=20261225T2560&s=100&fn=1&i=2&fp=3&n=1', 'несуществующее время'],
    ['t=20261225T2030&s=0&fn=1&i=2&fp=3&n=1', 'нулевая сумма'],
    ['t=20261225T2030&s=-5&fn=1&i=2&fp=3&n=1', 'отрицательная сумма'],
    ['t=20261225T2030&s=100&fn=1&i=2&fp=3', 'нет n'],
    ['t=20261225T2030&s=100&fn=abc&i=2&fp=3&n=1', 'нечисловой ФН'],
    ['s=100&fn=1&i=2&fp=3&n=1', 'нет t'],
    ['t=20261225T2030&fn=1&i=2&fp=3&n=1', 'нет s'],
  ]) {
    const badParsed = money.parseReceiptQr(bad);
    eq(badParsed.valid, false, `parseReceiptQr: ${label} → valid false`);
  }

  /* 2. Категории и позиции */
  eq(
    receipts.suggestReceiptCategory([{ name: 'Молоко 3,2%' }, { name: 'Хлеб' }], 'Пятёрочка'),
    'Продукты',
    'категория: продукты',
  );
  eq(
    receipts.suggestReceiptCategory([{ name: 'Бензин АИ-95' }], 'Лукойл'),
    'АЗС и авто',
    'категория: АЗС',
  );
  eq(
    receipts.suggestReceiptCategory([{ name: 'Пицца Маргарита' }], 'Додо Пицца'),
    'Кафе и рестораны',
    'категория: кафе',
  );
  eq(
    receipts.suggestReceiptCategory([{ name: 'Кроссовки' }], 'Ozon'),
    'Маркетплейсы',
    'категория: маркетплейс',
  );
  eq(receipts.suggestReceiptCategory([], 'Аптека Здоровье'), 'Здоровье', 'категория: здоровье');
  eq(receipts.suggestReceiptCategory([], 'Неизвестный магазин'), 'Прочее', 'категория: прочее');

  const normItems = receipts.normalizeReceiptItems([
    { name: 'Молоко', price: '89.90', quantity: '2', sum: '179.80' },
    { name: 'Хлеб', price: 50 },
    'Пакет',
    { name: '', price: 10, quantity: 1 },
  ]);
  eq(normItems.length, 3, 'normalizeReceiptItems: 3 позиции');
  eq(normItems[0].sum, 179.8, 'normalizeReceiptItems: sum');
  eq(normItems[1].quantity, 1, 'normalizeReceiptItems: quantity по умолчанию 1');
  eq(normItems[1].sum, 50, 'normalizeReceiptItems: sum вычислен из цены');

  /* 3. Запрос и нормализация ответа proverkacheka.com */
  const req = receipts.buildProverkachekaRequest(QR, 'secret-token', async (url, opts) => {
    eq(url, receipts.PROVERKACHEKA_URL, 'buildProverkachekaRequest: URL');
    eq(opts.method, 'POST', 'buildProverkachekaRequest: POST');
    const body = JSON.parse(opts.body);
    eq(body.token, 'secret-token', 'buildProverkachekaRequest: token в теле');
    eq(body.qrraw, QR, 'buildProverkachekaRequest: qrraw в теле');
    ok(!url.includes('secret-token'), 'buildProverkachekaRequest: токен не в URL');
    return { ok: true, status: 200, json: async () => ({}) };
  });
  ok(req && typeof req.then === 'function', 'buildProverkachekaRequest возвращает fetch-promise');

  const parsedPayload = receipts.normalizeProverkachekaResponse({
    code: 1,
    data: {
      json: {
        retailer: 'ООО Ромашка',
        totalSum: 3450,
        dateTime: '2026-12-25T20:30:00',
        items: [
          { name: 'Молоко 3,2%', price: 89.9, quantity: 2, sum: 179.8 },
          { name: 'Хлеб бородинский', price: 50, quantity: 1, sum: 50 },
        ],
      },
    },
  });
  eq(parsedPayload.ok, true, 'normalizeProverkachekaResponse: ok');
  eq(parsedPayload.merchant, 'ООО Ромашка', 'normalizeProverkachekaResponse: merchant');
  eq(parsedPayload.items.length, 2, 'normalizeProverkachekaResponse: items');
  eq(parsedPayload.total, 3450, 'normalizeProverkachekaResponse: total');
  eq(parsedPayload.date, '2026-12-25', 'normalizeProverkachekaResponse: date');
  eq(parsedPayload.time, '20:30', 'normalizeProverkachekaResponse: time');
  eq(parsedPayload.category_suggestion, 'Продукты', 'normalizeProverkachekaResponse: категория');

  let apiErr = null;
  try {
    receipts.normalizeProverkachekaResponse({ code: 0, description: 'Чек не найден' });
  } catch (err) {
    apiErr = err;
  }
  ok(apiErr && apiErr.code === 'RECEIPT_API_ERROR', 'normalizeProverkachekaResponse: ошибка API');
  eq(apiErr.message, 'Чек не найден', 'normalizeProverkachekaResponse: текст ошибки');

  /* 4. Обновление receipt_json и сохранение реквизитов в операции */
  await resetEmptyCards();
  const acc = (await ledger.saveAccount({ name: 'Дебет', type: 'debit', balance: 10000 })).account;
  const created = await ledger.saveTransaction({
    type: 'expense',
    amount: 3450,
    category: 'Продукты',
    merchant: 'ООО Ромашка',
    date: '2026-12-25',
    account_id: acc.id,
    receipt_json: { qr_raw: QR },
  });
  const rec = created.transaction.receipt_json;
  eq(rec.fn, '9281440300012345', 'saveTransaction: ФН извлечён из QR');
  eq(rec.fd, '123456', 'saveTransaction: ФД извлечён из QR');
  eq(rec.fp, '9876543210', 'saveTransaction: ФП извлечён из QR');
  eq(rec.n, 1, 'saveTransaction: n извлечён из QR');
  eq(rec.date, '2026-12-25', 'saveTransaction: дата чека');
  eq(rec.time, '20:30', 'saveTransaction: время чека');
  eq(rec.amount, 3450, 'saveTransaction: сумма чека');

  // Обновление только receipt_json не меняет баланс.
  const updated = await ledger.updateTransactionReceipt({
    id: created.transaction.id,
    month: '2026-12',
    receipt_json: {
      yadisk_path: 'app:/receipts/2026-12/' + created.transaction.id + '.jpg',
      items: [{ name: 'Молоко 3,2%', price: 89.9, quantity: 2, sum: 179.8 }],
    },
  });
  eq(updated.ok, true, 'updateTransactionReceipt: ok');
  eq(
    updated.transaction.receipt_json.yadisk_path,
    'app:/receipts/2026-12/' + created.transaction.id + '.jpg',
    'updateTransactionReceipt: yadisk_path',
  );
  eq(
    updated.transaction.receipt_json.fn,
    '9281440300012345',
    'updateTransactionReceipt: ФН сохранён при слиянии',
  );
  eq(updated.transaction.receipt_json.items.length, 1, 'updateTransactionReceipt: items сохранены');
  let st = await cardsLib.buildState();
  eq(
    st.accounts.find((a) => a.id === acc.id).balance,
    6550,
    'updateTransactionReceipt: баланс не изменился',
  );

  await rejectsCode(
    () => ledger.updateTransactionReceipt({ id: 'missing', month: '2026-12', receipt_json: {} }),
    'NOT_FOUND',
    'updateTransactionReceipt: неизвестная операция',
  );
  await rejectsCode(
    () => ledger.updateTransactionReceipt({ id: created.transaction.id, month: '2026-12' }),
    'NO_RECEIPT',
    'updateTransactionReceipt: нет receipt_json',
  );

  // Старый чек без новых полей не ломается и сохраняет items/yadisk_path.
  const legacyTx = await ledger.saveTransaction({
    type: 'expense',
    amount: 500,
    category: 'Прочее',
    date: '2026-12-24',
    account_id: acc.id,
    receipt_json: {
      qr_raw: 'старый-qr',
      items: [{ name: 'Товар', price: 500 }],
      yadisk_path: '/old/path.jpg',
    },
  });
  eq(legacyTx.transaction.receipt_json.qr_raw, 'старый-qr', 'старый чек: qr_raw сохранён');
  eq(
    legacyTx.transaction.receipt_json.yadisk_path,
    '/old/path.jpg',
    'старый чек: yadisk_path сохранён',
  );
  eq(legacyTx.transaction.receipt_json.items.length, 1, 'старый чек: items сохранены');
  const legacyNorm = money.normalizeReceipt({
    qr_raw: 'старый-qr',
    items: [{ name: 'Товар', price: 500 }],
    yadisk_path: '/old/path.jpg',
  });
  ok(legacyNorm && legacyNorm.qr_raw === 'старый-qr', 'normalizeReceipt: старый формат читается');

  /* 5. Эндпоинт fetchReceiptDetails через sdk/fetch (токен только из настроек) */
  await cardsLib.updateSettings({ receipt_api_token: 'tok' });
  const calls = [];
  const okPayload = {
    code: 1,
    data: {
      json: {
        retailer: 'ООО Ромашка',
        retailerINN: '7700000000',
        totalSum: 3450,
        items: [{ name: 'Молоко', price: 100, quantity: 3, sum: 300 }],
      },
    },
  };
  setMockFetch(async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(okPayload),
      json: async () => okPayload,
    };
  });
  const ep = await fetchReceiptDetails({ qr_raw: QR }, OWNER_CTX);
  eq(ep.ok, true, 'fetchReceiptDetails: ok');
  eq(ep.merchant, 'ООО Ромашка', 'fetchReceiptDetails: merchant');
  eq(ep.items.length, 1, 'fetchReceiptDetails: items');
  eq(calls.length, 1, 'fetchReceiptDetails: один запрос');
  eq(calls[0].url, receipts.PROVERKACHEKA_URL, 'fetchReceiptDetails: URL API');
  ok(!calls[0].url.includes('tok'), 'fetchReceiptDetails: токен не в URL');
  eq(JSON.parse(calls[0].opts.body).token, 'tok', 'fetchReceiptDetails: токен из настроек в теле');
  eq(calls[0].opts.redirect, 'error', 'fetchReceiptDetails: redirect отключён');

  setMockFetch(async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ description: 'Неверный токен' }),
  }));
  await rejectsCode(
    () => fetchReceiptDetails({ qr_raw: QR }, OWNER_CTX),
    'RECEIPT_API_ERROR',
    'fetchReceiptDetails: ошибка API',
  );
  setMockFetch(async () => {
    throw new TypeError('network down');
  });
  await rejectsCode(
    () => fetchReceiptDetails({ qr_raw: QR }, OWNER_CTX),
    'NETWORK',
    'fetchReceiptDetails: сетевая ошибка',
  );
  await rejectsCode(
    () => fetchReceiptDetails({ qr_raw: 'bad' }, OWNER_CTX),
    'INVALID_QR',
    'fetchReceiptDetails: невалидный QR',
  );
  await cardsLib.updateSettings({ receipt_api_token: '' });
  await rejectsCode(
    () => fetchReceiptDetails({ qr_raw: QR }, OWNER_CTX),
    'NO_TOKEN',
    'fetchReceiptDetails: нет токена',
  );
  setMockFetch(null);

  /* 6. Токен проверки чеков: настройки, JSON-бэкап, восстановление */
  let upd = await cardsLib.updateSettings({ receipt_api_token: '  secret-receipt-token  ' });
  ok(
    !JSON.stringify(upd).includes('secret-receipt-token'),
    'updateSettings: токен не возвращается наружу',
  );
  eq(upd.settings.receipt_api_token_set, true, 'updateSettings: признак наличия токена');
  let settings = await store.getSettings();
  eq(settings.receipt_api_token, 'secret-receipt-token', 'updateSettings: токен сохранён (trim)');
  let maskedState = await cardsLib.buildState();
  ok(
    !JSON.stringify(maskedState).includes('secret-receipt-token'),
    'buildState: токен не отдаётся в UI/API',
  );
  eq(maskedState.settings.receipt_api_token, undefined, 'buildState: поля токена нет');
  eq(maskedState.settings.receipt_api_token_set, true, 'buildState: признак токена true');
  upd = await cardsLib.updateSettings({ rate: 17 });
  ok(
    !JSON.stringify(upd).includes('secret-receipt-token'),
    'updateSettings(rate): токен не возвращается наружу',
  );
  settings = await store.getSettings();
  eq(
    settings.receipt_api_token,
    'secret-receipt-token',
    'updateSettings: токен сохраняется при смене ставки',
  );
  await rejectsCode(
    () => cardsLib.updateSettings({ receipt_api_token: 'x'.repeat(513) }),
    'INVALID_TOKEN',
    'updateSettings: слишком длинный токен',
  );

  const backup = await cardsLib.buildBackup();
  eq(backup.settings.receipt_api_token, undefined, 'buildBackup: токен не включён в JSON-бэкап');
  eq(backup.transactions.length, 2, 'buildBackup: операции с чеками включены');
  ok(
    backup.transactions.some((t) => t.receipt_json && t.receipt_json.fn === '9281440300012345'),
    'buildBackup: реквизиты чека включены',
  );

  await resetEmptyCards();
  await cardsLib.updateSettings({ receipt_api_token: 'local-secret' });
  const restoredRes = await cardsLib.restoreBackup(backup);
  ok(
    !JSON.stringify(restoredRes).includes('local-secret'),
    'restoreBackup: токен не возвращается в ответе',
  );
  settings = await store.getSettings();
  eq(
    settings.receipt_api_token,
    'local-secret',
    'restoreBackup: локальный токен сохранён, из бэкапа не перезаписан',
  );
  st = await cardsLib.buildState();
  const restoredTx = st.transactions.find((t) => t.id === created.transaction.id);
  ok(restoredTx && restoredTx.receipt_json, 'restoreBackup: чек восстановлен');
  eq(restoredTx.receipt_json.fn, '9281440300012345', 'restoreBackup: ФН восстановлен');
  eq(
    restoredTx.receipt_json.yadisk_path,
    'app:/receipts/2026-12/' + created.transaction.id + '.jpg',
    'restoreBackup: yadisk_path восстановлен',
  );

  upd = await cardsLib.updateSettings({ receipt_api_token: '' });
  eq(upd.settings.receipt_api_token_set, false, 'updateSettings: очистка сбрасывает признак');
  settings = await store.getSettings();
  eq(settings.receipt_api_token, undefined, 'updateSettings: пустой токен очищает поле');

  /* 7. Ленивый jsQR-декодер: «дырявый» термочек после порога и морфологии */
  const NOISY_QR_BITS = Buffer.from(
    'f+TR2D/IZtIJdskYAd0uucym24Ulu3SDEp+W4F9VVfUHkAbvAGkV6qPgM1jPWPqn1VHRWmbQ7bXn5GKMXqaeqKwQkGVRTtl2O9V8FqRU9ja3Hzizc5aAwR4isQYWp027HAsgSAwlsdBCWLR01nuecjZY5lIxcopOVne5RlubbJlXvZZ0Qv8BSqgl9p8YiVYMGj7C+F0Qn/K7q/bBp3WBM5XuIJz+W/FXbOa5AQ==',
    'base64',
  );
  function renderNoisyReceiptQr() {
    const n = 37;
    const W = 800;
    const H = 600;
    const modulePx = 10;
    const angle = Math.PI / 2 + 0.12;
    const holeRate = 0.18;
    const seed = 1;
    const size = n * modulePx;
    const total = (n + 8) * modulePx;
    const cx = W * 0.55;
    const cy = H * 0.5;
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const data = new Uint8ClampedArray(W * H * 4);
    const hash = (x, y, s) => {
      let h =
        Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(s + 1, 2246822519);
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const u = dx * cos - dy * sin;
        const v = dx * sin + dy * cos;
        const paper =
          u >= -total / 2 - 150 &&
          u <= total / 2 + 150 &&
          v >= -total / 2 - 100 &&
          v <= total / 2 + 140;
        let base;
        if (!paper) {
          base = 34 + hash(x, y, seed) * 18;
        } else {
          base = 226 + (hash(x, y, seed + 2) - 0.5) * 14;
          const qx = u + total / 2 - 4 * modulePx;
          const qy = v + total / 2 - 4 * modulePx;
          if (qx >= 0 && qx < size && qy >= 0 && qy < size) {
            const col = Math.floor(qx / modulePx);
            const row = Math.floor(qy / modulePx);
            const idx = row * n + col;
            const dark = (NOISY_QR_BITS[idx >> 3] >> (idx & 7)) & 1;
            if (dark) {
              const hole =
                hash(Math.floor(qx / 2), Math.floor(qy / 2), seed + 5) < holeRate ||
                (Math.floor(qy) % 5 === 0 && hash(col, row, seed + 7) < 0.5);
              base = hole
                ? 218 + (hash(x, y, seed + 8) - 0.5) * 20
                : 72 + (hash(x, y, seed + 3) - 0.5) * 28;
            } else {
              base = 226 + (hash(x, y, seed + 4) - 0.5) * 14;
            }
          }
        }
        const i = (y * W + x) * 4;
        data[i] = base;
        data[i + 1] = base;
        data[i + 2] = base;
        data[i + 3] = 255;
      }
    }
    return { data, width: W, height: H };
  }
  const noisyQrImage = renderNoisyReceiptQr();
  const rawJsqr = (await import('jsqr')).default(
    noisyQrImage.data,
    noisyQrImage.width,
    noisyQrImage.height,
  );
  eq(rawJsqr, null, 'синтетический термо-QR: обычный jsQR без предобработки не находит');
  const hadWindow = typeof globalThis.window !== 'undefined';
  if (!hadWindow) globalThis.window = {};
  await import('../webapp/src/qr-decoder.js');
  const decodeQr = globalThis.window.CardMinderDecodeQr;
  ok(typeof decodeQr === 'function', 'qr-decoder: CardMinderDecodeQr зарегистрирован');
  const noisQrText =
    't=20261225T2030&s=1234.56&fn=' +
    ['99990000', '11112222'].join('') +
    '&i=1234&fp=' +
    ['55556666', '77'].join('') +
    '&n=1';
  eq(decodeQr(noisyQrImage), noisQrText, 'qr-decoder: «дырявый» термо-QR распознан');
  let incremental = '';
  let incrementalAttempts = 0;
  for (let i = 1; i <= 5 && !incremental; i++) {
    incremental = decodeQr(noisyQrImage, { maxAttempts: 1 });
    incrementalAttempts = i;
  }
  eq(incremental, noisQrText, 'qr-decoder: инкрементальный режим камеры распознаёт QR');
  ok(incrementalAttempts <= 5, 'qr-decoder: камера перебирает варианты за ≤ 5 кадров');
  const noisyParsed = money.parseReceiptQr(incremental);
  eq(noisyParsed.valid, true, 'распознанный термо-QR валиден для parseReceiptQr');
  eq(noisyParsed.amount, 1234.56, 'распознанный термо-QR: сумма');
  eq(noisyParsed.date, '2026-12-25', 'распознанный термо-QR: дата');
  eq(noisyParsed.time, '20:30', 'распознанный термо-QR: время');
  if (!hadWindow) delete globalThis.window;

  console.log(`ALL RECEIPT TESTS PASSED (${checks} assertions)`);
} finally {
  setMockFetch(null);
  Date.now = REAL_NOW;
}

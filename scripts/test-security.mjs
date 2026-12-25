// Аудит ИБ CardMinder: авторизация всех endpoint'ов, path traversal,
// лимиты KV, XSS-экранирование, отсутствие утечки токена чека и hardening
// Android/CSP/криптосейфа. Запуск: node scripts/test-security.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

register('./mock-loader.mjs', import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { kv, setMockFetch } = await import('./mock-sdk.mjs');
const { OWNER_ID } = await import('./mock-config.mjs');
const OWNER_CTX = { initData: { user: { id: OWNER_ID } } };
const TEST_QR =
  't=20261225T2030&s=123.45&fn=' +
  ['99990000', '11112222'].join('') +
  '&i=1&fp=' +
  ['55556666', '77'].join('') +
  '&n=1';
const FOREIGN_ID = OWNER_ID === 2 ? 3 : 2;
const FOREIGN_CTX = { initData: { user: { id: FOREIGN_ID } } };

const cardsLib = await import('../tgcloud/lib/cards.js');
const ledger = await import('../tgcloud/lib/ledger.js');
const money = await import('../tgcloud/lib/money.js');
const receipts = await import('../tgcloud/lib/receipts.js');
const store = await import('../tgcloud/lib/store.js');
const format = await import('../tgcloud/lib/format.js');
const uiFormat = await import('../webapp/src/format.js');
const receiptQr = await import('../tgcloud/lib/receipt-qr.js');
const vaultCrypto = await import('../standalone/vault-crypto.js');
const { finalizeHtmlCsp } = await import('./csp-finalize.mjs');

let checks = 0;
function ok(cond, message) {
  assert.ok(cond, message);
  checks++;
}
function eq(actual, expected, message) {
  assert.equal(
    actual,
    expected,
    `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
  checks++;
}
function errCode(err) {
  return err && (err.parameters && err.parameters.code ? err.parameters.code : err.code) || '';
}
async function rejectsCode(fn, code, message) {
  let err = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  ok(err, `${message}: ожидалась ошибка ${code}`);
  eq(errCode(err), code, `${message}: код ошибки`);
  return err;
}
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

const REAL_NOW = Date.now;
const NOW = Date.parse('2026-12-25T10:00:00Z');
Date.now = () => NOW;

try {
  /* 1. Авторизация: каждый endpoint закрыт до любого чтения/записи KV */
  const endpointFiles = fs
    .readdirSync(path.join(ROOT, 'tgcloud/endpoints'))
    .filter((f) => f.endsWith('.js'))
    .sort();
  ok(endpointFiles.length >= 20, 'в проекте найдены endpoint-модули');
  for (const file of endpointFiles) {
    const name = file.replace(/\.js$/, '');
    const mod = await import(`../tgcloud/endpoints/${file}`);
    eq(typeof mod.default, 'function', `${name}: default export — функция`);
    kv._reset();
    const before = JSON.stringify(kv._dump());
    if (name === 'googleOAuth') {
      await rejectsCode(
        () => mod.default({}, null),
        'UNAUTHORIZED',
        `${name}: без ctx.initData доступ запрещён`,
      );
      await rejectsCode(
        () => mod.default({}, {}),
        'UNAUTHORIZED',
        `${name}: без initData.user доступ запрещён`,
      );
    } else if (name === 'reminders') {
      await rejectsCode(
        () => mod.default({}, null),
        'UNAUTHORIZED',
        `${name}: без initData доступ запрещён`,
      );
      await rejectsCode(
        () => mod.default({ token: 'wrong-token', chat_id: FOREIGN_ID }, null),
        'UNAUTHORIZED',
        `${name}: чужой manual-токен отклонён`,
      );
    } else {
      for (const [label, ctx] of [
        ['без ctx', null],
        ['без initData', {}],
        ['чужой user_id', FOREIGN_CTX],
        ['нулевой user_id', { initData: { user: { id: 0 } } }],
      ]) {
        await rejectsCode(
          () => mod.default({ id: 1, month: '2026-12', qr_raw: 't=bad' }, ctx),
          'FORBIDDEN',
          `${name}: ${label} → FORBIDDEN`,
        );
      }
    }
    eq(JSON.stringify(kv._dump()), before, `${name}: отказ не пишет в KV`);
  }

  /* 2. Валидация месяца/id и защита от Path Traversal */
  kv._reset();
  const acc = (await ledger.saveAccount({ name: 'Дебет', type: 'debit', balance: 10000 }))
    .account;
  const tx = (
    await ledger.saveTransaction({
      type: 'expense',
      amount: 100,
      category: 'Прочее',
      date: '2026-12-25',
      account_id: acc.id,
    })
  ).transaction;
  for (const badMonth of [
    '../../2026-12',
    '../../etc/passwd',
    'cardminder:cards',
    '2026-12/../x',
    '2026-13',
    '2026-00',
    '2026-1',
  ]) {
    await rejectsCode(
      () => ledger.getTransactionsMonth({ month: badMonth }),
      'INVALID_MONTH',
      `month=${badMonth}: getTransactionsMonth отклонён`,
    );
    await rejectsCode(
      () => ledger.deleteTransaction({ id: tx.id, month: badMonth }),
      'INVALID_MONTH',
      `month=${badMonth}: deleteTransaction отклонён`,
    );
    await rejectsCode(
      () => ledger.updateTransactionReceipt({ id: tx.id, month: badMonth, receipt_json: {} }),
      'INVALID_MONTH',
      `month=${badMonth}: updateTransactionReceipt отклонён`,
    );
  }
  ok(
    (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.some(
      (t) => t.id === tx.id,
    ),
    'некорректный month не удалил операцию',
  );
  await rejectsCode(
    () => ledger.deleteTransaction({ id: 'x'.repeat(81), month: '2026-12' }),
    'INVALID_ID',
    'deleteTransaction: слишком длинный id',
  );
  await rejectsCode(
    () => ledger.updateTransactionReceipt({ id: 'x'.repeat(81), month: '2026-12', receipt_json: {} }),
    'INVALID_ID',
    'updateTransactionReceipt: слишком длинный id',
  );
  await rejectsCode(
    () => ledger.saveTransaction({ type: 'expense', amount: 10, date: '../2026-12', account_id: acc.id }),
    'INVALID_DATE',
    'saveTransaction: path traversal в date отклонён',
  );
  const parsedHuge = receiptQr.parseReceiptQr(
    't=20261225T2030&s=100.00&fn=1&i=2&fp=3&n=1&pad=' + 'x'.repeat(10000),
  );
  eq(parsedHuge.valid, false, 'parseReceiptQr: строка > 4096 символов невалидна');
  ok(parsedHuge.qr_raw.length <= 4096, 'parseReceiptQr: qr_raw ограничен 4096 символами');

  /* 3. Лимиты KV: строки и массивы items не переполняют хранилище */
  const longText = 'я'.repeat(5000);
  const manyItems = Array.from({ length: 5000 }, (_, i) => ({
    name: 'Товар-' + i + '-' + 'я'.repeat(300),
    price: 10,
    quantity: 1,
    sum: 10,
  }));
  const big = await ledger.saveTransaction({
    type: 'expense',
    amount: 123.45,
    category: 'Прочее',
    date: '2026-12-25',
    account_id: acc.id,
    note: longText,
    merchant: 'M'.repeat(5000),
    receipt_json: { qr_raw: 'q'.repeat(10000), merchant: longText, items: manyItems },
  });
  ok(big.transaction.note.length <= 500, 'note ограничен 500 символами');
  ok(big.transaction.merchant.length <= 120, 'merchant ограничен 120 символами');
  ok(big.transaction.receipt_json.qr_raw.length <= 4096, 'qr_raw ограничен 4096 символами');
  ok(big.transaction.receipt_json.items.length <= receipts.MAX_RECEIPT_ITEMS, 'items ограничен лимитом');
  ok(
    big.transaction.receipt_json.items.every(
      (it) => it.name.length <= receipts.MAX_RECEIPT_ITEM_NAME_LENGTH,
    ),
    'имена товаров ограничены',
  );
  ok(
    JSON.stringify(big.transaction.receipt_json).length <=
      receipts.MAX_RECEIPT_SERIALIZED_CHARS,
    'receipt_json укладывается в лимит 32 КБ',
  );
  const shard = kv._dump()['cardminder:tx:2026-12'] || [];
  ok(
    Buffer.byteLength(JSON.stringify(shard)) < store.MAX_KV_VALUE_BYTES,
    'месячный шард с операцией не раздут до 64 КБ',
  );
  await rejectsCode(
    () =>
      store.mutateKey('test:kv-limit', () => ({
        next: 'x'.repeat(store.MAX_KV_VALUE_BYTES + 10),
        result: null,
      })),
    'KV_LIMIT',
    'mutateKey: запись больше 60 КБ отклонена',
  );
  const tooLargeReceipt = {
    merchant: 'M'.repeat(120),
    qr_raw: 'x'.repeat(4096),
    items: Array.from({ length: receipts.MAX_RECEIPT_ITEMS }, (_, i) => ({
      name: 'Товар'.repeat(28) + i,
      price: 12345678.9,
      quantity: 999,
      sum: 12345678.9,
    })),
  };
  const normalizedBig = money.normalizeReceipt(tooLargeReceipt);
  ok(normalizedBig.items.length <= receipts.MAX_RECEIPT_ITEMS, 'normalizeReceipt: items обрезаны');
  ok(
    JSON.stringify(normalizedBig).length <= receipts.MAX_RECEIPT_SERIALIZED_CHARS,
    'normalizeReceipt: результат в пределах 32 КБ',
  );

  /* 4. Токен проверки чеков не утекает в UI, бэкап и ответы */
  kv._reset();
  const acc2 = (await ledger.saveAccount({ name: 'Дебет', type: 'debit', balance: 5000 }))
    .account;
  const secret = 'secret-receipt-token-12345';
  const upd = await cardsLib.updateSettings({ receipt_api_token: '  ' + secret + '  ' });
  ok(!JSON.stringify(upd).includes(secret), 'updateSettings: токен не возвращается');
  eq(upd.settings.receipt_api_token_set, true, 'updateSettings: флаг наличия токена');
  eq(
    (await store.getSettings()).receipt_api_token,
    secret,
    'внутреннее хранилище сохраняет токен',
  );
  let state = await cardsLib.buildState();
  ok(!JSON.stringify(state).includes(secret), 'buildState: токен не попадает в состояние UI');
  eq(state.settings.receipt_api_token, undefined, 'buildState: поля токена нет');
  eq(state.settings.receipt_api_token_set, true, 'buildState: флаг токена true');
  const getStateEndpoint = (await import('../tgcloud/endpoints/getState.js')).default;
  const getStateRes = await getStateEndpoint({}, OWNER_CTX);
  ok(!JSON.stringify(getStateRes).includes(secret), 'endpoint getState: токен не утекает');
  const saveSettingsEndpoint = (await import('../tgcloud/endpoints/saveSettings.js')).default;
  const saveSettingsRes = await saveSettingsEndpoint(
    { receipt_api_token: 'second-secret-token' },
    OWNER_CTX,
  );
  ok(
    !JSON.stringify(saveSettingsRes).includes('second-secret-token'),
    'endpoint saveSettings: токен не утекает',
  );
  // Возвращаем основной секрет для проверки запроса к API чеков.
  await cardsLib.updateSettings({ receipt_api_token: secret });
  const backup = await cardsLib.buildBackup();
  ok(!JSON.stringify(backup).includes(secret), 'buildBackup: токен исключён из JSON-бэкапа');
  eq(backup.settings.receipt_api_token, undefined, 'buildBackup: поля токена нет');
  await cardsLib.updateSettings({ receipt_api_token: 'local-only-token' });
  const restoreRes = await cardsLib.restoreBackup(backup);
  ok(!JSON.stringify(restoreRes).includes('local-only-token'), 'restoreBackup: ответ без токена');
  eq(
    (await store.getSettings()).receipt_api_token,
    'local-only-token',
    'restoreBackup: локальный токен сохранён',
  );
  await cardsLib.updateSettings({ receipt_api_token: secret });

  const calls = [];
  setMockFetch(async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          code: 1,
          data: {
            json: {
              retailer: 'ООО Ромашка',
              totalSum: 123.45,
              items: [{ name: 'Хлеб', price: 50, quantity: 1, sum: 50 }],
            },
          },
        }),
    };
  });
  const fetchReceiptDetails = (await import('../tgcloud/endpoints/fetchReceiptDetails.js'))
    .default;
  const details = await fetchReceiptDetails(
    { qr_raw: TEST_QR },
    OWNER_CTX,
  );
  eq(details.ok, true, 'fetchReceiptDetails: успешный ответ');
  ok(!JSON.stringify(details).includes(secret), 'fetchReceiptDetails: ответ без токена');
  eq(calls.length, 1, 'fetchReceiptDetails: один запрос к API');
  eq(calls[0].url, receipts.PROVERKACHEKA_URL, 'fetchReceiptDetails: жёстко заданный URL');
  eq(calls[0].opts.method, 'POST', 'fetchReceiptDetails: POST');
  eq(calls[0].opts.redirect, 'error', 'fetchReceiptDetails: redirect отключён');
  ok(!calls[0].url.includes(secret), 'fetchReceiptDetails: токен не в URL');
  eq(JSON.parse(calls[0].opts.body).token, secret, 'fetchReceiptDetails: токен в теле POST');
  await rejectsCode(
    () => fetchReceiptDetails({ qr_raw: 'bad' }, OWNER_CTX),
    'INVALID_QR',
    'fetchReceiptDetails: невалидный QR',
  );
  await rejectsCode(
    () => fetchReceiptDetails({ qr_raw: 'x'.repeat(5000) }, OWNER_CTX),
    'INVALID_QR',
    'fetchReceiptDetails: слишком длинная строка QR',
  );
  setMockFetch(async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ description: 'Неверный токен' }),
  }));
  const apiErr = await rejectsCode(
    () => fetchReceiptDetails(
      { qr_raw: TEST_QR },
      OWNER_CTX,
    ),
    'RECEIPT_API_ERROR',
    'fetchReceiptDetails: ошибка API',
  );
  ok(!JSON.stringify(apiErr).includes(secret), 'fetchReceiptDetails: ошибка без токена');
  setMockFetch(async () => ({
    ok: true,
    status: 200,
    text: async () => 'x'.repeat(receipts.MAX_RECEIPT_API_RESPONSE_BYTES + 1),
  }));
  await rejectsCode(
    () =>
      fetchReceiptDetails(
        { qr_raw: TEST_QR },
        OWNER_CTX,
      ),
    'RECEIPT_API_TOO_LARGE',
    'fetchReceiptDetails: огромный ответ API отклонён',
  );
  setMockFetch(null);
  await cardsLib.updateSettings({ receipt_api_token: '' });
  await rejectsCode(
    () =>
      fetchReceiptDetails(
        { qr_raw: TEST_QR },
        OWNER_CTX,
      ),
    'NO_TOKEN',
    'fetchReceiptDetails: без сохранённого токена отказ',
  );
  const fetchSource = read('tgcloud/endpoints/fetchReceiptDetails.js');
  const receiptsSource = read('tgcloud/lib/receipts.js');
  ok(
    !/console\./.test(fetchSource) && !/console\./.test(receiptsSource),
    'код проверки чеков не логирует токен/ответы',
  );

  /* 4b. Серверная автовыгрузка бэкапа на Яндекс Диск: токен, allowlist, owner-only */
  const yandexBackup = await import('../tgcloud/lib/yandex-backup.js');
  const syncBackupEndpoint = (
    await import('../tgcloud/endpoints/syncBackupToYandex.js')
  ).default;
  const YB_TOKEN = 'yandex-backup-secret-token-12345';
  await rejectsCode(
    () => cardsLib.updateSettings({ yandex_backup_mode: 'dropbox' }),
    'INVALID_SYNC_MODE',
    'updateSettings: неизвестный режим синхронизации отклонён',
  );
  await rejectsCode(
    () => cardsLib.updateSettings({ yandex_backup_token: 'x'.repeat(513) }),
    'INVALID_TOKEN',
    'updateSettings: слишком длинный токен Яндекса отклонён',
  );
  await rejectsCode(
    () => cardsLib.updateSettings({ yandex_backup_token: 'abc\ndef' }),
    'INVALID_TOKEN',
    'updateSettings: перевод строки в токене Яндекса отклонён',
  );
  await rejectsCode(
    () => syncBackupEndpoint({}, FOREIGN_CTX),
    'FORBIDDEN',
    'syncBackupToYandex: отказ не-владельцу',
  );
  eq(
    (await store.getSettings()).yandex_backup_token,
    undefined,
    'syncBackupToYandex: отказ не пишет токен в KV',
  );
  const ybSave = await saveSettingsEndpoint(
    { yandex_backup_token: '  ' + YB_TOKEN + '  ', yandex_backup_mode: 'yandex_disk' },
    OWNER_CTX,
  );
  ok(!JSON.stringify(ybSave).includes(YB_TOKEN), 'saveSettings: токен Яндекса не возвращается');
  eq(ybSave.settings.yandex_backup_token_set, true, 'saveSettings: флаг токена Яндекса true');
  eq(ybSave.settings.yandex_backup_mode, 'yandex_disk', 'saveSettings: режим yandex_disk сохранён');
  eq(
    (await store.getSettings()).yandex_backup_token,
    YB_TOKEN,
    'updateSettings: токен Яндекса сохранён (trim)',
  );
  let ybState = await cardsLib.buildState();
  ok(!JSON.stringify(ybState).includes(YB_TOKEN), 'buildState: токен Яндекса не утекает');
  eq(ybState.settings.yandex_backup_token, undefined, 'buildState: поля токена Яндекса нет');
  eq(ybState.settings.yandex_backup_token_set, true, 'buildState: флаг токена Яндекса true');
  const ybGetState = await getStateEndpoint({}, OWNER_CTX);
  ok(!JSON.stringify(ybGetState).includes(YB_TOKEN), 'getState: токен Яндекса не утекает');
  const ybBackup = await cardsLib.buildBackup();
  eq(ybBackup.settings.yandex_backup_token, undefined, 'buildBackup: токен Яндекса исключён');
  ok(!JSON.stringify(ybBackup).includes(YB_TOKEN), 'buildBackup: JSON без токена Яндекса');
  await cardsLib.updateSettings({ yandex_backup_token: 'local-yandex-token' });
  const ybRestore = await cardsLib.restoreBackup(ybBackup);
  ok(!JSON.stringify(ybRestore).includes('local-yandex-token'), 'restoreBackup: ответ без токена Яндекса');
  eq(
    (await store.getSettings()).yandex_backup_token,
    'local-yandex-token',
    'restoreBackup: локальный токен Яндекса сохранён',
  );
  eq(
    (await store.getSettings()).yandex_backup_mode,
    'yandex_disk',
    'restoreBackup: локальный режим синхронизации сохранён',
  );
  await cardsLib.updateSettings({
    yandex_backup_token: YB_TOKEN,
    yandex_backup_mode: 'yandex_disk',
  });

  // Ссылки загрузки: разрешены HTTPS-хосты Яндекса, включая шарды dst/disk.
  for (const goodUrl of [
    'https://upload.disk.yandex.ru/upload-target',
    'https://uploader7.dst.yandex.net/upload/abc',
    'https://uploader12.disk.yandex.ru/upload/abc',
  ]) {
    ok(
      Boolean(yandexBackup.assertYandexHttpsUrl(goodUrl)),
      `allowlist: разрешён хост ${new URL(goodUrl).hostname}`,
    );
  }
  for (const badUrl of [
    'http://uploader7.dst.yandex.net/upload/abc',
    'https://evil.example/upload',
    'https://yandex.net.evil.example/upload',
  ]) {
    await rejectsCode(
      () => yandexBackup.assertYandexHttpsUrl(badUrl),
      'INVALID_URL',
      `allowlist: отклонён ${badUrl}`,
    );
  }

  const ybCalls = [];
  const ybOkFetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = opts.headers || {};
    ybCalls.push({
      url: String(url),
      method,
      headers,
      body: opts.body == null ? '' : String(opts.body),
    });
    if (u.origin === 'https://cloud-api.yandex.net') {
      if (headers.Authorization !== 'OAuth ' + YB_TOKEN) {
        return { ok: false, status: 401, text: async () => JSON.stringify({ description: 'unauthorized' }) };
      }
      if (u.pathname === '/v1/disk/resources/upload' && method === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              href: 'https://uploader7.dst.yandex.net/upload/abc?sign=1',
              method: 'PUT',
            }),
        };
      }
    }
    if (u.hostname.endsWith('.dst.yandex.net') && method === 'PUT') {
      return { ok: true, status: 201, text: async () => '' };
    }
    return { ok: false, status: 404, text: async () => JSON.stringify({ message: 'unexpected' }) };
  };
  setMockFetch(ybOkFetch);
  ybCalls.length = 0;
  const ybSyncRes = await syncBackupEndpoint({}, OWNER_CTX);
  eq(ybSyncRes.ok, true, 'syncBackupToYandex: выгрузка успешна');
  eq(ybSyncRes.path, 'app:/backups/cardminder-tg-sync.json', 'syncBackupToYandex: путь бэкапа');
  ok(!JSON.stringify(ybSyncRes).includes(YB_TOKEN), 'syncBackupToYandex: ответ без токена');
  eq(ybCalls.length, 2, 'syncBackupToYandex: запрос метаданных + загрузка');
  const ybMetaCall = ybCalls[0];
  eq(ybMetaCall.method, 'GET', 'syncBackupToYandex: метаданные через GET');
  ok(
    ybMetaCall.url.startsWith('https://cloud-api.yandex.net/v1/disk/resources/upload?') &&
      ybMetaCall.url.includes(
        'path=' + encodeURIComponent('app:/backups/cardminder-tg-sync.json'),
      ) &&
      ybMetaCall.url.includes('overwrite=true'),
    'syncBackupToYandex: upload URL с путём и overwrite=true',
  );
  eq(
    ybMetaCall.headers.Authorization,
    'OAuth ' + YB_TOKEN,
    'syncBackupToYandex: токен только в Authorization',
  );
  ok(!ybMetaCall.url.includes(YB_TOKEN), 'syncBackupToYandex: токен не в URL');
  const ybUploadCall = ybCalls[1];
  eq(ybUploadCall.method, 'PUT', 'syncBackupToYandex: загрузка через PUT');
  ok(
    ybUploadCall.url.startsWith('https://uploader7.dst.yandex.net/'),
    'syncBackupToYandex: региональный шард dst.yandex.net разрешён',
  );
  let ybUploaded = null;
  try {
    ybUploaded = JSON.parse(ybUploadCall.body);
  } catch (err) {
    ybUploaded = null;
  }
  ok(ybUploaded && Array.isArray(ybUploaded.cards), 'syncBackupToYandex: загружен JSON-бэкап');
  ok(!ybUploadCall.body.includes(YB_TOKEN), 'syncBackupToYandex: в JSON-бэкапе нет токена');
  eq(
    ybUploaded && ybUploaded.settings && ybUploaded.settings.yandex_backup_token,
    undefined,
    'syncBackupToYandex: токен исключён из settings бэкапа',
  );
  ybState = await cardsLib.buildState();
  ok(
    ybState.settings.yandex_backup_last_sync &&
      ybState.settings.yandex_backup_last_sync.ok === true &&
      ybState.settings.yandex_backup_last_sync.path ===
        'app:/backups/cardminder-tg-sync.json',
    'syncBackupToYandex: статус последней выгрузки сохранён',
  );
  ok(!JSON.stringify(ybState).includes(YB_TOKEN), 'buildState после выгрузки: без токена');
  eq(
    (await store.getSettings()).yandex_backup_token,
    YB_TOKEN,
    'syncBackupToYandex: токен остался в настройках',
  );

  // Чужой домен в href загрузки отклоняется, статус ошибки без токена.
  setMockFetch(async (url) => {
    const u = new URL(String(url));
    if (u.origin === 'https://cloud-api.yandex.net') {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ href: 'https://evil.example/steal', method: 'PUT' }),
      };
    }
    return { ok: false, status: 500, text: async () => 'unexpected upload' };
  });
  const ybBadHrefErr = await rejectsCode(
    () => syncBackupEndpoint({}, OWNER_CTX),
    'INVALID_URL',
    'syncBackupToYandex: чужой домен загрузки отклонён',
  );
  ok(!JSON.stringify(ybBadHrefErr).includes(YB_TOKEN), 'syncBackupToYandex: ошибка без токена');
  const ybFailedStatus = (await store.getSettings()).yandex_backup_last_sync;
  eq(ybFailedStatus && ybFailedStatus.ok, false, 'syncBackupToYandex: ошибка записана в статус');
  ok(!JSON.stringify(ybFailedStatus).includes(YB_TOKEN), 'статус ошибки без токена');

  // 401 от Яндекс API: ошибка без утечки токена.
  setMockFetch(async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ description: 'token invalid' }),
  }));
  const ybAuthErr = await rejectsCode(
    () => syncBackupEndpoint({}, OWNER_CTX),
    'YANDEX_AUTH',
    'syncBackupToYandex: невалидный токен отклонён',
  );
  ok(!JSON.stringify(ybAuthErr).includes(YB_TOKEN), 'syncBackupToYandex: AUTH-ошибка без токена');

  // Режим «только облако Telegram»: автовыгрузка пропускается без сети.
  await cardsLib.updateSettings({ yandex_backup_mode: 'telegram' });
  let ybFetches = 0;
  const ybDirectFetch = async () => {
    ybFetches++;
    return { ok: true, status: 200, text: async () => '{}' };
  };
  const ybSkipped = await yandexBackup.maybeSyncBackupToYandex({ fetch: ybDirectFetch });
  eq(ybSkipped.skipped, true, 'maybeSyncBackupToYandex: при режиме telegram пропуск');
  eq(ybFetches, 0, 'maybeSyncBackupToYandex: при выключенном режиме нет запросов');
  await rejectsCode(
    () => syncBackupEndpoint({}, OWNER_CTX),
    'MODE_DISABLED',
    'syncBackupToYandex: при выключенном режиме выгрузка отклонена',
  );
  // Без токена при включённом режиме — отказ NO_TOKEN.
  await cardsLib.updateSettings({ yandex_backup_mode: 'yandex_disk', yandex_backup_token: '' });
  await rejectsCode(
    () => syncBackupEndpoint({}, OWNER_CTX),
    'NO_TOKEN',
    'syncBackupToYandex: без токена отказ',
  );
  await cardsLib.updateSettings({
    yandex_backup_mode: 'yandex_disk',
    yandex_backup_token: YB_TOKEN,
  });
  setMockFetch(ybOkFetch);
  const ybAuto = await yandexBackup.maybeSyncBackupToYandex();
  eq(ybAuto.ok, true, 'maybeSyncBackupToYandex: автовыгрузка при режиме yandex_disk');
  eq(ybAuto.skipped, false, 'maybeSyncBackupToYandex: не пропущена');
  setMockFetch(null);
  ok(
    !/console\./.test(read('tgcloud/lib/yandex-backup.js')) ||
      !/console\.(?:log|info|warn|error)\([^)]*token/i.test(
        read('tgcloud/lib/yandex-backup.js'),
      ),
    'yandex-backup.js не логирует токен',
  );
  const ybMainSrc = read('webapp/src/main.js');
  for (const marker of [
    'renderTelegramSyncHtml',
    'Синхронизация и бэкапы',
    'Облако Telegram + бэкапы в чат',
    'Облако Telegram + автовыгрузка на Яндекс Диск',
    'Получить OAuth-токен Яндекс Диска',
    'data-action="save-yandex-backup-token"',
    'data-action="clear-yandex-backup-token"',
    'data-action="sync-yandex-backup-now"',
    'type="password"',
    'Последняя выгрузка:',
    'esc(lastSyncText)',
    'syncBackupToYandex',
    'openExternalUrl',
  ]) {
    ok(ybMainSrc.includes(marker), `UI Яндекс-бэкапа: маркер ${marker}`);
  }
  ok(
    !/yandex-backup-token[^>]*value=/.test(ybMainSrc),
    'UI Яндекс-бэкапа: поле токена не подставляет значение',
  );

  /* 5. XSS: экранирование и безопасные шаблоны UI */
  const payloads = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '"\u0027><svg/onload=alert(1)>',
    'javascript:alert(1)',
  ];
  for (const payload of payloads) {
    const escaped = format.escapeHtml(payload);
    ok(!escaped.includes('<') && !escaped.includes('>'), `escapeHtml: теги экранированы (${payload})`);
    const wrapped = uiFormat.h`<span>${payload}</span>`;
    ok(
      wrapped.startsWith('<span>') && !wrapped.includes('<script') && !wrapped.includes('<img'),
      'h`` экранирует пользовательскую вставку',
    );
  }
  const xssAccount = await ledger.saveAccount({
    name: '<img src=x onerror=alert(1)>',
    type: 'debit',
    balance: 10,
  });
  ok(xssAccount.account.name.includes('<img'), 'счёт сохраняет исходное имя');
  ok(
    !format.escapeHtml(xssAccount.account.name).includes('<img'),
    'имя счёта экранируется перед HTML-выводом',
  );
  const xssReceipt = money.normalizeReceipt({
    merchant: '<script>alert("merchant")</script>',
    items: [{ name: '<img src=x onerror=alert(1)>', price: 10, quantity: 1, sum: 10 }],
    yadisk_path: 'javascript:alert(1)',
  });
  eq(xssReceipt.items.length, 1, 'XSS-чек: позиция сохранена');
  ok(
    !format.escapeHtml(xssReceipt.merchant).includes('<script'),
    'merchant экранируется',
  );
  ok(
    !format.escapeHtml(xssReceipt.items[0].name).includes('<img'),
    'items[].name экранируется',
  );
  const xssTx = await ledger.saveTransaction({
    type: 'expense',
    amount: 10,
    category: 'Прочее',
    date: '2026-12-25',
    account_id: acc2.id,
    merchant: '<script>alert(1)</script>',
    note: '<img src=x onerror=alert(1)>',
    receipt_json: xssReceipt,
  });
  ok(xssTx.transaction.note.includes('<img'), 'заметка сохраняется как текст');
  ok(
    !format.escapeHtml(xssTx.transaction.note).includes('<img'),
    'заметка экранируется перед HTML-выводом',
  );
  const mainSrc = read('webapp/src/main.js');
  for (const marker of [
    'esc(r.merchant)',
    'esc(title)',
    'esc(metaParts.filter(Boolean).join',
    'metaParts.push(tx.note)',
    'esc(a.name)',
    'esc(receipt.yadisk_path)',
    'esc(statusText)',
    'esc(c.note)',
    'esc(name)',
  ]) {
    ok(mainSrc.includes(marker), `UI использует безопасный вывод: ${marker}`);
  }
  ok(
    !/href=["']?\s*['"]\s*\+\s*(receipt|tx)\.(yadisk_path|merchant|note)/.test(mainSrc),
    'yadisk_path/merchant/note не подставляются напрямую в href/src',
  );
  ok(!/innerHTML\s*=\s*[^;]*\+[^;]*yadisk_path/.test(mainSrc), 'yadisk_path не пишется в innerHTML без esc');

  /* 6. Яндекс Диск: Path Traversal, MIME/JPEG, лимиты, домены */
  const tmpDir = '/tmp/opencode';
  fs.mkdirSync(tmpDir, { recursive: true });
  const bundlePath = path.join(tmpDir, `cardminder-security-${process.pid}.bundle.js`);
  const build = spawnSync(
    process.execPath,
    ['scripts/build-offline-bundle.mjs', '--out', bundlePath],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (build.status !== 0) {
    throw new Error('Не удалось собрать offline bundle для security-теста: ' + (build.stderr || build.stdout));
  }
  const bundleSource = fs.readFileSync(bundlePath, 'utf8');
  fs.rmSync(bundlePath, { force: true });
  const lsMap = new Map();
  const lsApi = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  const storage = { raw: '{}' };
  const bridge = {
    kvLoad: () => storage.raw,
    kvSave: (text) => {
      storage.raw = String(text);
      return true;
    },
    notifyNow: () => true,
    scheduleLocalNotifications: () => true,
  };
  const sandbox = {
    window: { CardMinderAndroid: bridge },
    console,
    JSON,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Promise,
    Error,
    Uint8Array,
    ArrayBuffer,
    DataView,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    URL,
    localStorage: lsApi,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(bundleSource, sandbox, { filename: 'backend.bundle.js' });
  const backend = sandbox.window.CardMinderBackend || sandbox.CardMinderBackend;
  await backend.vault.create('security-test-passphrase');
  await backend.sync.setToken({ token: 'yandex-test-token', validate: false });
  let fetchCalls = 0;
  const noFetch = async () => {
    fetchCalls++;
    throw new Error('fetch не должен вызываться');
  };
  for (const badPath of [
    '../vault.enc',
    'app:/receipts/2026-12/../../vault.enc',
    'app:/receipts/2026-13/tx.jpg',
    'app:/receipts/2026-00/tx.jpg',
    'app:/receipts/2026-12/tx.png',
    'app:/receipts/2026-12/sub/tx.jpg',
    'app:/receipts/2026-12/..jpg',
    'app:/receipts/2026-12/%2e%2e/tx.jpg',
  ]) {
    await rejectsCode(
      () => backend.sync.downloadReceiptPhoto({ yadisk_path: badPath, fetch: noFetch }),
      'INVALID_PATH',
      `downloadReceiptPhoto: путь ${badPath} отклонён`,
    );
  }
  eq(fetchCalls, 0, 'downloadReceiptPhoto: невалидные пути не ходят в сеть');
  const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]).toString(
    'base64',
  );
  await rejectsCode(
    () =>
      backend.sync.uploadReceiptPhoto({
        tx_id: 'tx-1',
        month: '2026-12',
        mime: 'text/html',
        base64: jpegBase64,
        fetch: noFetch,
      }),
    'INVALID_MIME',
    'uploadReceiptPhoto: не-JPEG MIME отклонён',
  );
  await rejectsCode(
    () =>
      backend.sync.uploadReceiptPhoto({
        tx_id: 'tx-1',
        month: '2026-12',
        mime: 'image/jpeg',
        base64: Buffer.from('not a jpeg').toString('base64'),
        fetch: noFetch,
      }),
    'INVALID_PHOTO',
    'uploadReceiptPhoto: не-JPEG содержимое отклонено',
  );
  await rejectsCode(
    () =>
      backend.sync.uploadReceiptPhoto({
        tx_id: 'tx-1',
        month: '../2026-12',
        mime: 'image/jpeg',
        base64: jpegBase64,
        fetch: noFetch,
      }),
    'INVALID_MONTH',
    'uploadReceiptPhoto: path traversal в month отклонён',
  );
  await rejectsCode(
    () =>
      backend.sync.uploadReceiptPhoto({
        tx_id: 'tx-1',
        month: '2026-12',
        mime: 'image/jpeg',
        base64: 'A'.repeat(12 * 1024 * 1024 + 4),
        fetch: noFetch,
      }),
    'INVALID_PHOTO',
    'uploadReceiptPhoto: слишком большой base64 отклонён',
  );
  eq(fetchCalls, 0, 'uploadReceiptPhoto: невалидные данные не ходят в сеть');
  const yandexCalls = [];
  const yandexFetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    const method = String(opts.method || 'GET').toUpperCase();
    yandexCalls.push({ url: String(url), method, opts });
    if (u.hostname === 'upload.disk.yandex.ru') {
      return { ok: true, status: 201, text: async () => '{}' };
    }
    if (u.hostname === 'downloader.disk.yandex.ru') {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 5, 6, 0xff, 0xd9]);
      return {
        ok: true,
        status: 200,
        headers: { get: () => String(bytes.length) },
        text: async () => '',
        arrayBuffer: async () => bytes.buffer,
      };
    }
    if (u.hostname !== 'cloud-api.yandex.net') {
      return { ok: false, status: 404, text: async () => '{}' };
    }
    if (u.pathname === '/v1/disk/resources' && method === 'GET') {
      return { ok: false, status: 404, text: async () => JSON.stringify({ description: 'not found' }) };
    }
    if (u.pathname === '/v1/disk/resources' && method === 'PUT') {
      return { ok: true, status: 201, text: async () => '{}' };
    }
    if (u.pathname === '/v1/disk/resources/upload' && method === 'GET') {
      const p = u.searchParams.get('path');
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            href: 'https://upload.disk.yandex.ru/' + encodeURIComponent(p),
            method: 'PUT',
          }),
      };
    }
    if (u.pathname === '/v1/disk/resources/download' && method === 'GET') {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            href: 'https://downloader.disk.yandex.ru/file.jpg',
            method: 'GET',
          }),
      };
    }
    return { ok: false, status: 404, text: async () => '{}' };
  };
  const uploaded = await backend.sync.uploadReceiptPhoto({
    tx_id: '../../evil',
    month: '2026-12',
    mime: 'image/jpeg',
    base64: jpegBase64,
    fetch: yandexFetch,
  });
  eq(uploaded.ok, true, 'uploadReceiptPhoto: валидный JPEG загружен');
  ok(
    /^app:\/receipts\/2026-12\/[A-Za-z0-9_-]+\.jpg$/.test(uploaded.yadisk_path),
    'uploadReceiptPhoto: tx_id санитизирован и не выходит из app:/receipts',
  );
  ok(!uploaded.yadisk_path.includes('..'), 'uploadReceiptPhoto: в пути нет ..');
  const downloaded = await backend.sync.downloadReceiptPhoto({
    yadisk_path: 'app:/receipts/2026-12/tx-1.jpg',
    fetch: yandexFetch,
  });
  eq(downloaded.ok, true, 'downloadReceiptPhoto: валидный путь скачан');
  eq(downloaded.mime, 'image/jpeg', 'downloadReceiptPhoto: mime строго image/jpeg');
  const evilFetch = async (url) => {
    const u = new URL(String(url));
    if (u.hostname === 'cloud-api.yandex.net' && u.pathname === '/v1/disk/resources/download') {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ href: 'https://evil.example/steal', method: 'GET' }),
      };
    }
    return { ok: false, status: 404, text: async () => '{}' };
  };
  await rejectsCode(
    () =>
      backend.sync.downloadReceiptPhoto({
        yadisk_path: 'app:/receipts/2026-12/tx-1.jpg',
        fetch: evilFetch,
      }),
    'INVALID_URL',
    'downloadReceiptPhoto: ссылка на чужой домен отклонена',
  );
  for (const badBackupPath of [
    'app:/vault.enc',
    'app:/backups/../vault.enc',
    'app:/backups/sub/vault.enc',
    'app:/backups/not-enc.json',
  ]) {
    await rejectsCode(
      () => backend.sync.restoreBackup({ path: badBackupPath, fetch: noFetch }),
      'BAD_PATH',
      `restoreBackup: путь ${badBackupPath} отклонён`,
    );
  }

  /* 7. CSP, OAuth-страница, Android WebView и криптосейф */
  const finalizedCsp = finalizeHtmlCsp(read('webapp/index.html'), {
    connectUrls: ['https://reminders.example.test/api/reminders'],
  });
  ok(finalizedCsp.includes('http-equiv="Content-Security-Policy"'), 'index.html: есть CSP');
  ok(/script-src[^;]*'sha256-/.test(finalizedCsp), 'CSP: inline-скрипты разрешены по sha256-хэшам');
  ok(
    !/script-src[^;]*'unsafe-inline'/.test(finalizedCsp),
    'CSP: script-src без unsafe-inline',
  );
  ok(!finalizedCsp.includes("'unsafe-eval'"), 'CSP: без unsafe-eval');
  ok(!finalizedCsp.includes('__CSP_'), 'CSP: плейсхолдеры подставлены');
  ok(
    /connect-src[^;]*https:\/\/reminders\.example\.test/.test(finalizedCsp),
    'CSP: connect-src дополняется origin напоминаний',
  );
  ok(
    /default-src 'self'/.test(finalizedCsp) && /object-src 'none'/.test(finalizedCsp),
    'CSP: default-src self и object-src none',
  );
  const oauthHtml = read('webapp/oauth-google.html');
  ok(
    oauthHtml.includes('Content-Security-Policy') &&
      !oauthHtml.includes("postMessage(payload, '*')") &&
      oauthHtml.includes('postMessage(payload, window.location.origin)'),
    'oauth-google.html: CSP и postMessage только на свой origin',
  );

  const mainActivity = read('android/java/com/cardminder/app/MainActivity.java');
  const webBridge = read('android/java/com/cardminder/app/WebBridge.java');
  const manifest = read('android/AndroidManifest.xml');
  for (const marker of [
    'settings.setAllowFileAccess(false)',
    'settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW)',
    'WebView.setWebContentsDebuggingEnabled(false)',
    'shouldOverrideUrlLoading',
    'request.getOrigin()',
    'appassets.androidplatform.net',
    'consumeVaultKeyAccess',
    'grantVaultKeyAccess',
  ]) {
    ok(mainActivity.includes(marker), `MainActivity: ${marker}`);
  }
  ok(
    webBridge.includes('activity.isDeviceSecure() && !activity.consumeVaultKeyAccess()'),
    'WebBridge: ключ сейфа не отдаётся без Keyguard-подтверждения',
  );
  ok(
    webBridge.includes('!"https".equalsIgnoreCase(scheme)'),
    'WebBridge: openExternalUrl разрешает только https',
  );
  ok(
    manifest.includes('android:usesCleartextTraffic="false"') &&
      manifest.includes('android:debuggable="false"') &&
      manifest.includes('android:allowBackup="false"'),
    'AndroidManifest: cleartext/debuggable/backup отключены',
  );

  const vaultSrc = read('standalone/vault-crypto.js');
  ok(
    vaultSrc.includes('DEFAULT_PBKDF2_ITERATIONS = 310000') &&
      vaultSrc.includes('IV_BYTES = 12') &&
      vaultSrc.includes('SALT_BYTES = 16') &&
      vaultSrc.includes("AES-256-GCM") &&
      vaultSrc.includes('const iv = randomBytes(IV_BYTES)') &&
      vaultSrc.includes('additionalData: buildAad'),
    'vault-crypto: PBKDF2 310k, AES-256-GCM, случайный IV и AAD',
  );
  const env1 = await vaultCrypto.encryptVault('{"secret":1}', 'security-test-passphrase');
  const env2 = await vaultCrypto.encryptVault('{"secret":1}', 'security-test-passphrase');
  eq(env1.kdf.iterations, 310000, 'сейф: 310 000 итераций PBKDF2');
  eq(env1.cipher.name, 'AES-256-GCM', 'сейф: AES-256-GCM');
  ok(env1.cipher.iv !== env2.cipher.iv, 'сейф: IV случайный при каждом сохранении');
  ok(env1.kdf.salt !== env2.kdf.salt, 'сейф: соль случайная');
  ok(!JSON.stringify(env1).includes('security-test-passphrase'), 'сейф: фраза не хранится в конверте');
  eq(await vaultCrypto.decryptVault(env1, 'security-test-passphrase'), '{"secret":1}', 'сейф: расшифровка');
  const tampered = JSON.parse(JSON.stringify(env1));
  const cIdx = Math.floor(tampered.ciphertext.length / 2);
  const cCh = tampered.ciphertext[cIdx] === 'A' ? 'B' : 'A';
  tampered.ciphertext =
    tampered.ciphertext.slice(0, cIdx) + cCh + tampered.ciphertext.slice(cIdx + 1);
  await rejectsCode(
    () => vaultCrypto.decryptVault(tampered, 'security-test-passphrase'),
    'VAULT_AUTH',
    'сейф: подмена ciphertext отклонена',
  );
  ok(
    !/cardminder_vault_pass|vault_passphrase|passphrase\s*:\s*true/.test(read('webapp/src/main.js')),
    'main.js: парольная фраза не сохраняется в открытом виде',
  );

  /* 11. Сквозная бухгалтерия: новые поля, лимиты, редактирование и экранирование */
  kv._reset();
  const secAcc1 = (
    await ledger.saveAccount({
      name: '<img src=x onerror=alert(1)>',
      type: 'savings',
      balance: 10000,
    })
  ).account;
  const secAcc2 = (
    await ledger.saveAccount({ name: 'Дебет', type: 'debit', balance: 5000 })
  ).account;
  const secCard1 = (
    await cardsLib.saveCard({
      name: '<script>alert(1)</script>',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 1000,
      cash_allowance: {
        monthly_limit: 50000,
        reset_type: 'calendar',
        allowed_channels: 'both',
      },
    })
  ).card;

  await rejectsCode(
    () =>
      ledger.saveTransaction({
        id: 'x'.repeat(81),
        type: 'expense',
        amount: 10,
        date: '2026-12-25',
        account_id: secAcc2.id,
      }),
    'INVALID_ID',
    'saveTransaction: слишком длинный id',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        id: 'missing-operation',
        type: 'expense',
        amount: 10,
        date: '2026-12-25',
        account_id: secAcc2.id,
      }),
    'NOT_FOUND',
    'saveTransaction: редактирование несуществующей операции',
  );
  const secTx = await ledger.saveTransaction({
    type: 'expense',
    amount: 100,
    category: 'Прочее',
    date: '2026-12-25',
    account_id: secAcc2.id,
  });
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        id: secTx.transaction.id,
        month: '../../2026-12',
        amount: 200,
      }),
    'INVALID_MONTH',
    'saveTransaction edit: path traversal в month отклонён',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        from_card_id: 999,
        to_account_id: secAcc1.id,
      }),
    'CARD_NOT_FOUND',
    'transfer с карты: несуществующая карта отклонена',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        from_card_id: secCard1.id,
        to_account_id: 999,
      }),
    'ACCOUNT_NOT_FOUND',
    'transfer с карты: несуществующий счёт получателя отклонён',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        from_card_id: '1; DROP',
        to_account_id: secAcc1.id,
      }),
    'INVALID_CARD',
    'transfer с карты: инъекция в from_card_id отклонена',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        from_card_id: secCard1.id,
        to_card_id: secCard1.id,
      }),
    'INVALID_SOURCE',
    'transfer: та же карта источник и получатель запрещена',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        account_id: secAcc2.id,
        from_card_id: secCard1.id,
        to_account_id: secAcc1.id,
      }),
    'INVALID_SOURCE',
    'transfer: два источника отклонены',
  );

  const secTransfer = await ledger.saveTransaction({
    type: 'transfer',
    amount: 500,
    date: '2026-12-25',
    from_card_id: secCard1.id,
    to_account_id: secAcc1.id,
  });
  eq(secTransfer.transaction.from_card_id, secCard1.id, 'security transfer: from_card_id');
  ok(
    secTransfer.transaction.from_card_effect &&
      secTransfer.transaction.from_card_effect.amount === 500,
    'security transfer: from_card_effect сохранён',
  );
  let secState = await cardsLib.buildState();
  eq(
    secState.cards.find((c) => c.id === secCard1.id).debt,
    1500,
    'security transfer: долг карты 1500',
  );
  eq(
    secState.cards.find((c) => c.id === secCard1.id).cash_allowance_used,
    500,
    'security transfer: лимит вывода 500',
  );
  eq(
    secState.accounts.find((a) => a.id === secAcc1.id).balance,
    10500,
    'security transfer: баланс НС 10500',
  );

  ok(
    !format.escapeHtml(secCard1.name).includes('<script'),
    'XSS-карта: имя экранируется перед выводом',
  );
  ok(
    !format.escapeHtml(secAcc1.name).includes('<img'),
    'XSS-счёт: имя экранируется перед выводом',
  );
  const secMainSrc = read('webapp/src/main.js');
  for (const marker of [
    'esc(badge)',
    'txBadgeLabel(tx)',
    'from_card_id',
    'data-action="edit-transaction"',
    'tx-edit',
    'esc(transactionSourceLabel(initialType))',
    "txCategoryOptionsHtml('expense', 'Прочее')",
  ]) {
    ok(secMainSrc.includes(marker), `UI бухгалтерии: маркер ${marker}`);
  }
  ok(
    !/innerHTML\s*=\s*[^;]*txBadgeLabel[^;]*\+[^;]*name/.test(secMainSrc),
    'UI бухгалтерии: бейджи не вставляются в innerHTML без экранирования',
  );

  const beforeInvalidPay = JSON.stringify(kv._dump());
  await rejectsCode(
    () =>
      cardsLib.payCard({
        id: secCard1.id,
        mode: 'partial',
        amount: 100,
        account_id: 999,
      }),
    'ACCOUNT_NOT_FOUND',
    'payCard: несуществующий счёт списания отклонён',
  );
  await rejectsCode(
    () =>
      cardsLib.payCard({
        id: secCard1.id,
        mode: 'partial',
        amount: 100,
        account_id: 'bad;account',
      }),
    'INVALID_ACCOUNT',
    'payCard: некорректный account_id отклонён',
  );
  eq(
    JSON.stringify(kv._dump()),
    beforeInvalidPay,
    'payCard: невалидный счёт не пишет в KV',
  );
  await rejectsCode(
    () =>
      cardsLib.addSpending({
        id: secCard1.id,
        amount: 100,
        category: '<script>alert(1)</script>',
      }),
    'INVALID_CATEGORY',
    'addSpending: XSS-категория отклонена',
  );
  eq(
    JSON.stringify(kv._dump()),
    beforeInvalidPay,
    'addSpending: невалидная категория не пишет в KV',
  );

  const secReceipt = {
    qr_raw: TEST_QR,
    items: [{ name: '<img src=x onerror=alert(1)>', price: 1, quantity: 1, sum: 1 }],
    yadisk_path: 'app:/receipts/2026-12/sec.jpg',
    merchant: '<script>alert(2)</script>',
  };
  const secReceiptTx = await ledger.saveTransaction({
    type: 'expense',
    amount: 50,
    category: 'Прочее',
    date: '2026-12-25',
    account_id: secAcc2.id,
    receipt_json: secReceipt,
  });
  const secEdited = await ledger.saveTransaction({
    id: secReceiptTx.transaction.id,
    month: '2026-12',
    type: 'expense',
    amount: 60,
    category: 'Прочее',
    date: '2026-12-25',
    account_id: secAcc2.id,
  });
  eq(
    secEdited.transaction.receipt_json.yadisk_path,
    secReceipt.yadisk_path,
    'edit: yadisk_path чека сохранён',
  );
  eq(
    secEdited.transaction.receipt_json.qr_raw,
    TEST_QR,
    'edit: строка QR чека сохранена',
  );
  ok(
    secEdited.transaction.receipt_json.items[0].name.includes('<img'),
    'edit: название товара сохранено как текст',
  );
  ok(
    !format.escapeHtml(secEdited.transaction.receipt_json.items[0].name).includes('<img'),
    'edit: название товара экранируется при выводе',
  );

  const secBackup = await cardsLib.buildBackup();
  const badTransferBackup = JSON.parse(JSON.stringify(secBackup));
  badTransferBackup.transactions = [
    {
      ...secTransfer.transaction,
      id: 'bad-transfer-both-sources',
      account_id: secAcc2.id,
    },
  ];
  await rejectsCode(
    () => cardsLib.restoreBackup(badTransferBackup),
    'INVALID_BACKUP',
    'restoreBackup: transfer с двумя источниками отклонён',
  );
  const badSameCardBackup = JSON.parse(JSON.stringify(secBackup));
  badSameCardBackup.transactions = [
    {
      ...secTransfer.transaction,
      id: 'bad-same-card',
      to_account_id: null,
      to_card_id: secCard1.id,
    },
  ];
  await rejectsCode(
    () => cardsLib.restoreBackup(badSameCardBackup),
    'INVALID_BACKUP',
    'restoreBackup: transfer на ту же карту отклонён',
  );

  console.log(`ALL SECURITY TESTS PASSED (${checks} assertions)`);
} finally {
  setMockFetch(null);
  Date.now = REAL_NOW;
}

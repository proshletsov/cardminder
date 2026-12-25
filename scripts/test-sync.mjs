// Тесты синхронизации CardMinder с Яндекс Диском (mock REST API):
// OAuth-токен (шифрованное локальное хранение), первый upload, up_to_date,
// второй девайс с другой солью (PASSPHRASE_REQUIRED + download),
// конфликт, бэкап предыдущей версии app:/backups/ и ротация.
// Запуск: node scripts/test-sync.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { webcrypto } from 'node:crypto';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

register('./mock-loader.mjs', import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DIR = '/tmp/opencode';
fs.mkdirSync(TMP_DIR, { recursive: true });
const bundlePath = path.join(TMP_DIR, `cardminder-sync-test-${process.pid}.bundle.js`);
const build = spawnSync(
  process.execPath,
  ['scripts/build-offline-bundle.mjs', '--out', bundlePath],
  { cwd: ROOT, encoding: 'utf8' },
);
if (build.status !== 0) {
  console.error(build.stdout, build.stderr);
  process.exit(1);
}
const bundleSource = fs.readFileSync(bundlePath, 'utf8');

let checks = 0;
function ok(cond, message) {
  assert.ok(cond, message);
  checks++;
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}
function errCode(err) {
  return err && (err.code || (err.parameters && err.parameters.code)) ? err.code || err.parameters.code : '';
}

function response(status, payload) {
  const isBinary = payload instanceof Uint8Array;
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () =>
      isBinary ? Buffer.from(payload).toString('utf8') : typeof payload === 'string' ? payload : JSON.stringify(payload),
    arrayBuffer: async () => {
      if (isBinary) return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
      const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
      return new TextEncoder().encode(text).buffer;
    },
  };
}

function makeMockYandex(goodToken) {
  const files = new Map();
  const dirs = new Set();
  const downloadRequests = [];
  let revision = 0;
  const nowIso = () => new Date(Date.now() + revision).toISOString();

  function putFile(filePath, content) {
    revision++;
    const now = nowIso();
    const isBinary = content instanceof Uint8Array;
    const text = isBinary ? '' : String(content);
    const bytes = isBinary ? new Uint8Array(content) : null;
    const md5 = createHash('md5')
      .update(isBinary ? Buffer.from(bytes) : text)
      .digest('hex');
    files.set(filePath, {
      text,
      bytes,
      md5,
      revision,
      modified: now,
      created: now,
      name: filePath.split('/').pop(),
      path: filePath,
    });
  }

  async function fetchFn(url, options = {}) {
    const u = new URL(String(url));
    const method = String(options.method || 'GET').toUpperCase();
    if (u.hostname === 'upload.disk.yandex.ru') {
      if (method !== 'PUT') return response(405, { message: 'method' });
      const filePath = decodeURIComponent(u.pathname.slice(1));
      putFile(filePath, options.body == null ? '' : options.body);
      return response(201, {});
    }
    if (u.hostname === 'downloader.disk.yandex.ru') {
      const filePath = decodeURIComponent(u.pathname.slice(1));
      const f = files.get(filePath);
      if (!f) return response(404, { message: 'not found' });
      downloadRequests.push({
        headers: options.headers || {},
        credentials: options.credentials,
        referrerPolicy: options.referrerPolicy,
      });
      if (!options.headers || options.headers.Authorization !== 'OAuth ' + goodToken) {
        return response(401, { message: 'unauthorized download' });
      }
      return response(200, f.bytes || f.text);
    }
    if (u.origin !== 'https://cloud-api.yandex.net' || !u.pathname.startsWith('/v1/disk')) {
      return response(404, { message: 'unknown host' });
    }
    const headers = options.headers || {};
    const auth = headers.Authorization || headers.authorization || '';
    if (auth !== 'OAuth ' + goodToken) return response(401, { message: 'invalid token' });
    const p = u.pathname;
    const sp = u.searchParams;

    if (p === '/v1/disk' && method === 'GET') {
      return response(200, { user: { login: 'tester' } });
    }
    if (p === '/v1/disk/resources' && method === 'GET') {
      const resPath = sp.get('path');
      const fields = sp.get('fields') || '';
      if (fields.includes('_embedded')) {
        const prefix = resPath.endsWith('/') ? resPath : resPath + '/';
        const items = [...files.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((k) => {
            const f = files.get(k);
            return {
              name: f.name,
              path: k,
              type: 'file',
              created: f.created,
              modified: f.modified,
              md5: f.md5,
              size: f.bytes ? f.bytes.length : f.text.length,
            };
          })
          .sort((a, b) => String(b.created).localeCompare(String(a.created)));
        return response(200, { _embedded: { items } });
      }
      if (dirs.has(resPath)) {
        return response(200, {
          name: resPath.split('/').pop(),
          path: resPath,
          type: 'dir',
          created: new Date(0).toISOString(),
        });
      }
      const f = files.get(resPath);
      if (!f) return response(404, { message: 'not found' });
      return response(200, {
        name: f.name,
        path: f.path,
        type: 'file',
        md5: f.md5,
        size: f.bytes ? f.bytes.length : f.text.length,
        revision: f.revision,
        modified: f.modified,
        created: f.created,
      });
    }
    if (p === '/v1/disk/resources' && method === 'PUT') {
      const resPath = sp.get('path');
      if (dirs.has(resPath) || files.has(resPath)) return response(409, { message: 'exists' });
      dirs.add(resPath);
      return response(201, {});
    }
    if (p === '/v1/disk/resources' && method === 'DELETE') {
      const resPath = sp.get('path');
      if (files.delete(resPath)) return response(204, {});
      if (dirs.delete(resPath)) return response(204, {});
      return response(404, { message: 'not found' });
    }
    if (p === '/v1/disk/resources/upload' && method === 'GET') {
      const resPath = sp.get('path');
      return response(200, {
        href: 'https://upload.disk.yandex.ru/' + encodeURIComponent(resPath),
        method: 'PUT',
      });
    }
    if (p === '/v1/disk/resources/download' && method === 'GET') {
      const resPath = sp.get('path');
      if (!files.has(resPath)) return response(404, { message: 'not found' });
      return response(200, {
        href: 'https://downloader.disk.yandex.ru/' + encodeURIComponent(resPath),
        method: 'GET',
      });
    }
    if (p === '/v1/disk/resources/copy' && method === 'POST') {
      const fromPath = sp.get('from');
      const toPath = sp.get('path');
      const src = files.get(fromPath);
      if (!src) return response(404, { message: 'not found' });
      if (files.has(toPath) && sp.get('overwrite') !== 'true') {
        return response(409, { message: 'exists' });
      }
      putFile(toPath, src.text);
      return response(201, {});
    }
    return response(404, { message: 'unknown request' });
  }

  return {
    fetch: fetchFn,
    files,
    dirs,
    downloadRequests,
    putFile,
    getFile: (p) => files.get(p),
    setRemoteVault: (text) => putFile('app:/vault.enc', text),
    backups: () => [...files.keys()].filter((k) => k.startsWith('app:/backups/')),
  };
}

function makeLocalStorage() {
  const map = new Map();
  return {
    map,
    api: {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    },
  };
}

function loadBackend(storage, lsApi) {
  const bridge = {
    kvLoad: () => storage.raw,
    kvSave: (text) => {
      storage.raw = String(text);
      return true;
    },
    notifyNow: () => true,
    scheduleLocalNotifications: () => true,
  };
  const windowObj = { CardMinderAndroid: bridge };
  const sandbox = {
    window: windowObj,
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
  const backend = sandbox.CardMinderBackend || windowObj.CardMinderBackend;
  if (!backend || !backend.sync) throw new Error('CardMinderBackend.sync не зарегистрирован');
  return backend;
}

async function addCard(backend, name, debt = 1000) {
  await backend.invoke('saveCard', {
    name,
    owner: 'me',
    type: 'floating_grace',
    debt,
    grace_days: 100,
    due_date: '2027-05-01',
  });
}

async function main() {
  const TOKEN = 'yandex-test-token';
  const PASS = 'sync-test-passphrase';
  const yandex = makeMockYandex(TOKEN);

  /* 1. Первый девайс: сейф, токен, upload */
  const storageA = { raw: '{}' };
  const lsA = makeLocalStorage();
  const A = loadBackend(storageA, lsA.api);
  await A.vault.create(PASS);
  await addCard(A, 'Карта A', 1000);

  let st = await A.sync.status();
  eq(st.hasToken, false, 'sync.status: токена нет');
  eq(st.path, 'app:/vault.enc', 'sync.status: путь app:/vault.enc');

  const badToken = await A.sync
    .setToken({ token: 'wrong-token', validate: true, fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(badToken && badToken.code === 'AUTH', 'неверный токен отклонён при проверке');

  const saved = await A.sync.setToken({ token: TOKEN, validate: true, fetch: yandex.fetch });
  eq(saved.ok, true, 'токен сохранён');
  eq(saved.hasToken, true, 'hasToken true');
  const tokenRaw = lsA.map.get('cardminder_yandex_token_v1');
  ok(tokenRaw && !tokenRaw.includes(TOKEN), 'токен не хранится открытым текстом');
  eq(JSON.parse(tokenRaw).format, 'cardminder-vault-v1', 'токен хранится в зашифрованном конверте');
  eq((await A.sync.status()).hasToken, true, 'status: hasToken');

  let res = await A.sync.now({ fetch: yandex.fetch });
  eq(res.ok, true, 'первый sync ok');
  eq(res.status, 'uploaded', 'первый sync: uploaded');
  eq(res.created, true, 'первый sync: created');
  const remoteA = yandex.getFile('app:/vault.enc');
  ok(remoteA, 'app:/vault.enc создан');
  eq(JSON.parse(remoteA.text).format, 'cardminder-vault-v1', 'в облаке зашифрованный конверт');
  ok(!remoteA.text.includes('Карта A'), 'в облаке нет открытых названий карт');
  res = await A.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'up_to_date', 'повторный sync: up_to_date');

  /* 2. Второй девайс с другой солью: конфликт → требуется фраза → download */
  const storageB = { raw: '{}' };
  const lsB = makeLocalStorage();
  const B = loadBackend(storageB, lsB.api);
  await B.vault.create(PASS);
  await addCard(B, 'Локальная карта B', 500);
  await B.sync.setToken({ token: TOKEN, validate: true, fetch: yandex.fetch });
  res = await B.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'conflict', 'первый sync B: конфликт (локальные + облако)');
  const needPass = await B.sync
    .now({ fetch: yandex.fetch, conflictChoice: 'download' })
    .then(() => null)
    .catch((e) => e);
  ok(needPass && needPass.code === 'PASSPHRASE_REQUIRED', 'другая соль: требуется парольная фраза');
  res = await B.sync.now({
    fetch: yandex.fetch,
    conflictChoice: 'download',
    passphrase: PASS,
  });
  eq(res.status, 'conflict_resolved_download', 'скачивание из облака выполнено');
  eq(res.key_changed, true, 'ключ/соль приняты из облака');
  let stateB = await B.invoke('getState', {});
  eq(stateB.cards.length, 1, 'B: принята 1 облачная карта');
  eq(stateB.cards[0].name, 'Карта A', 'B: карта из облака');
  eq((await B.sync.status()).hasToken, true, 'B: токен остался расшифровываемым после смены ключа');
  ok(
    yandex.downloadRequests.length >= 1 &&
      yandex.downloadRequests.every(
        (req) =>
          req.headers &&
          req.headers.Authorization === 'OAuth ' + TOKEN &&
          req.credentials === 'omit' &&
          req.referrerPolicy === 'no-referrer',
      ),
    'download: ссылка скачивается с Authorization OAuth, credentials:omit и referrerPolicy:no-referrer',
  );
  res = await B.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'up_to_date', 'B: после скачивания up_to_date');

  /* 3. Изменение на B → upload с бэкапом; локальное изменение на A → конфликт */
  await addCard(B, 'Карта B2', 2000);
  res = await B.sync.now({ fetch: yandex.fetch, keepBackups: 2 });
  eq(res.status, 'uploaded', 'B: загружено изменение');
  ok(res.backup && res.backup.startsWith('app:/backups/vault-'), 'B: перед перезаписью создан бэкап');
  const backupTextB = yandex.getFile(res.backup).text;
  ok(backupTextB !== yandex.getFile('app:/vault.enc').text, 'бэкап содержит предыдущую версию');

  await addCard(A, 'Карта A2', 3000);
  const stDirty = await A.sync.status();
  eq(stDirty.synced_once, true, 'sync.status: synced_once после первой синхронизации');
  eq(stDirty.local_changed, true, 'sync.status: local_changed после локального изменения');
  res = await A.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'conflict', 'A: конфликт (локальные и облако изменились)');
  eq(res.local && res.local.cards, 2, 'конфликт: число карт локальной версии');
  eq(res.remote && res.remote.cards, 2, 'конфликт: число карт облачной версии');
  ok(res.local && res.local.updated_at, 'конфликт: дата локальной версии');
  ok(res.remote && res.remote.updated_at && res.remote.size != null, 'конфликт: дата и размер облачной версии');
  const remoteBeforeUpload = yandex.getFile('app:/vault.enc').text;
  res = await A.sync.now({
    fetch: yandex.fetch,
    conflictChoice: 'upload',
    keepBackups: 2,
  });
  eq(res.status, 'conflict_resolved_upload', 'A: конфликт разрешён загрузкой');
  ok(res.backup && yandex.getFile(res.backup), 'A: создан бэкап облака перед перезаписью');
  eq(yandex.getFile(res.backup).text, remoteBeforeUpload, 'бэкап содержит облачную версию до перезаписи');
  const conflictBackup = res.backup;
  ok(yandex.backups().length <= 2, 'ротация: бэкапов не больше 2');
  res = await A.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'up_to_date', 'A: после разрешения конфликта up_to_date');
  eq((await A.sync.status()).local_changed, false, 'sync.status: local_changed=false после синхронизации');

  /* 3b. Восстановление из бэкапа app:/backups/ */
  const listedBackups = await A.sync.listBackups({ fetch: yandex.fetch });
  ok(
    Array.isArray(listedBackups) && listedBackups.some((it) => it.path === conflictBackup),
    'listBackups: созданный бэкап в списке',
  );
  const restoreRes = await A.sync.restoreBackup({ path: conflictBackup, fetch: yandex.fetch });
  eq(restoreRes.ok, true, 'restoreBackup: ok');
  eq(restoreRes.restored, true, 'restoreBackup: restored');
  const stateRestored = await A.invoke('getState', {});
  eq(stateRestored.cards.length, 2, 'restoreBackup: восстановлены 2 карты из бэкапа');
  ok(
    stateRestored.cards.some((c) => c.name === 'Карта B2'),
    'restoreBackup: восстановлена карта из предыдущей облачной версии',
  );
  res = await A.sync.now({ fetch: yandex.fetch, keepBackups: 3 });
  eq(res.status, 'uploaded', 'после restoreBackup sync загружает восстановленную версию');
  ok(res.backup && yandex.getFile(res.backup), 'после restoreBackup создан бэкап текущей облачной версии');

  /* 4. Ротация бэкапов при нескольких загрузках */
  for (let i = 0; i < 3; i++) {
    await addCard(A, 'Ротация ' + i, 100 + i);
    res = await A.sync.now({ fetch: yandex.fetch, keepBackups: 2 });
    eq(res.status, 'uploaded', 'загрузка ' + i);
    ok(res.backup, 'бэкап ' + i + ' создан');
    ok(yandex.backups().length <= 2, 'ротация ' + i + ': бэкапов <= 2');
  }

  /* 4b. Фото чека на Яндекс Диске: app:/receipts/YYYY-MM/<tx_id>.jpg и обратное скачивание */
  const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const jpegBase64 = Buffer.from(jpegBytes).toString('base64');
  const uploadedReceipt = await A.sync.uploadReceiptPhoto({
    tx_id: 'tx-test-1',
    month: '2026-12',
    base64: jpegBase64,
    fetch: yandex.fetch,
  });
  eq(uploadedReceipt.ok, true, 'uploadReceiptPhoto: ok');
  eq(uploadedReceipt.yadisk_path, 'app:/receipts/2026-12/tx-test-1.jpg', 'uploadReceiptPhoto: путь в app:/receipts');
  ok(yandex.dirs.has('app:/receipts'), 'uploadReceiptPhoto: создана папка app:/receipts');
  ok(yandex.dirs.has('app:/receipts/2026-12'), 'uploadReceiptPhoto: создана папка месяца');
  const remoteReceipt = yandex.getFile('app:/receipts/2026-12/tx-test-1.jpg');
  ok(remoteReceipt && remoteReceipt.bytes, 'uploadReceiptPhoto: файл загружен');
  eq(remoteReceipt.bytes.length, jpegBytes.length, 'uploadReceiptPhoto: размер JPEG');
  eq(Buffer.from(remoteReceipt.bytes).toString('base64'), jpegBase64, 'uploadReceiptPhoto: байты JPEG совпадают');
  ok(!yandex.getFile('disk:/CardMinder/receipts/2026-12/tx-test-1.jpg'), 'uploadReceiptPhoto: не используется disk:/CardMinder');

  const downloadedReceipt = await A.sync.downloadReceiptPhoto({
    yadisk_path: 'app:/receipts/2026-12/tx-test-1.jpg',
    fetch: yandex.fetch,
  });
  eq(downloadedReceipt.ok, true, 'downloadReceiptPhoto: ok');
  eq(downloadedReceipt.mime, 'image/jpeg', 'downloadReceiptPhoto: mime');
  eq(downloadedReceipt.base64, jpegBase64, 'downloadReceiptPhoto: base64 совпадает');

  const badReceiptPath = await A.sync
    .downloadReceiptPhoto({ yadisk_path: '../vault.enc', fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(badReceiptPath && errCode(badReceiptPath) === 'INVALID_PATH', 'downloadReceiptPhoto: путь вне receipts отклонён');
  const badMonth = await A.sync
    .uploadReceiptPhoto({ tx_id: 'x', month: '../2026', base64: jpegBase64, fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(badMonth && errCode(badMonth) === 'INVALID_MONTH', 'uploadReceiptPhoto: некорректный месяц отклонён');

  /* 5. Нет токена / отключение */
  const storageC = { raw: '{}' };
  const lsC = makeLocalStorage();
  const C = loadBackend(storageC, lsC.api);
  await C.vault.create(PASS);
  const noToken = await C.sync
    .now({ fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(noToken && errCode(noToken) === 'NO_TOKEN', 'без токена sync.now отклонён (NO_TOKEN)');
  const noTokenPhoto = await C.sync
    .uploadReceiptPhoto({ tx_id: 'x', month: '2026-12', base64: jpegBase64, fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(noTokenPhoto && errCode(noTokenPhoto) === 'NO_TOKEN', 'без токена uploadReceiptPhoto отклонён (NO_TOKEN)');
  let flakyCalls = 0;
  const flakyFetch = async (url, options) => {
    if (String(url).includes('fields=user') && flakyCalls < 1) {
      flakyCalls++;
      throw new TypeError('network down');
    }
    return yandex.fetch(url, options);
  };
  const retrySaved = await A.sync.setToken({ token: TOKEN, validate: true, fetch: flakyFetch });
  eq(retrySaved.ok, true, 'retry: setToken после сетевой ошибки');
  eq(flakyCalls, 1, 'retry: fetchWithRetry повторил запрос');
  await A.sync.clearToken();
  eq((await A.sync.status()).hasToken, false, 'clearToken: токен удалён');
  ok(!lsA.map.get('cardminder_yandex_token_v1'), 'clearToken: шифрованный токен удалён из localStorage');
  ok(lsA.map.has('cardminder_yandex_sync_v1') === false, 'clearToken: sync-метаданные удалены');
  ok((await A.invoke('getState', {})).cards.length > 0, 'clearToken: локальный сейф и карты остались на месте');

  /* 5b. Новое устройство: восстановление из облака до создания локального сейфа */
  const storageD = { raw: '{}' };
  const lsD = makeLocalStorage();
  const D = loadBackend(storageD, lsD.api);
  const prepBad = await D.sync
    .prepareNewDevice({ token: 'bad-token', fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(prepBad && prepBad.code === 'AUTH', 'prepareNewDevice: неверный токен отклонён');
  const prep = await D.sync.prepareNewDevice({ token: TOKEN, fetch: yandex.fetch });
  eq(prep.ok, true, 'prepareNewDevice: сейф скачан из облака');
  ok(prep.meta && prep.meta.md5, 'prepareNewDevice: метаданные облака');
  const wrongNew = await D.vault
    .restoreNewDevice({ passphrase: 'wrong-pass' })
    .then(() => null)
    .catch((e) => e);
  ok(wrongNew && wrongNew.code === 'VAULT_AUTH', 'restoreNewDevice: неверная фраза отклонена');
  const restoredD = await D.vault.restoreNewDevice({ passphrase: PASS });
  eq(restoredD.ok, true, 'restoreNewDevice: ok');
  eq(await D.vault.status(), 'unlocked', 'restoreNewDevice: сейф разблокирован');
  const stateD = await D.invoke('getState', {});
  ok(stateD.cards.length >= 1, 'restoreNewDevice: карты из облака');
  eq(stateD.cards[0].name, 'Карта A', 'restoreNewDevice: первая карта из облака');
  const stD = await D.sync.status();
  eq(stD.hasToken, true, 'restoreNewDevice: токен сохранён зашифрованным');
  eq(stD.local_changed, false, 'restoreNewDevice: локальная копия совпадает с облаком');
  const dTokenRaw = lsD.map.get('cardminder_yandex_token_v1');
  ok(
    dTokenRaw && !dTokenRaw.includes(TOKEN) && JSON.parse(dTokenRaw).format === 'cardminder-vault-v1',
    'restoreNewDevice: токен не хранится открытым текстом',
  );
  const dSync = await D.sync.now({ fetch: yandex.fetch });
  eq(dSync.status, 'up_to_date', 'restoreNewDevice: повторный sync up_to_date');
  await D.sync.prepareNewDevice({ token: TOKEN, fetch: yandex.fetch });
  const existsErr = await D.vault
    .restoreNewDevice({ passphrase: PASS })
    .then(() => null)
    .catch((e) => e);
  ok(existsErr && existsErr.code === 'VAULT_EXISTS', 'restoreNewDevice: существующий сейф без overwrite не перезаписывается');
  D.sync.cancelNewDevice();

  /* 6. Секретов в бандле нет */
  ok(!bundleSource.includes(TOKEN), 'токен не попал в бандл');

  /* 7. Серверная автовыгрузка JSON-бэкапа на Яндекс Диск (Mini App) */
  const { setMockFetch } = await import('./mock-sdk.mjs');
  const { OWNER_ID } = await import('./mock-config.mjs');
  const { kv } = await import('./mock-sdk.mjs');
  const cardsLib = await import('../tgcloud/lib/cards.js');
  const store = await import('../tgcloud/lib/store.js');
  const yandexBackup = await import('../tgcloud/lib/yandex-backup.js');
  const syncEndpoint = (await import('../tgcloud/endpoints/syncBackupToYandex.js')).default;
  // tgcloud/tasks/ в .gitignore (локальные/облачные задачи), поэтому в публичном
  // клоне CI проверки задач пропускаются, а в рабочем окружении выполняются.
  let runDailyTask = null;
  let autoBackupTask = null;
  let tasksAvailable = true;
  try {
    runDailyTask = (await import('../tgcloud/tasks/runDaily.js')).default;
    autoBackupTask = (await import('../tgcloud/tasks/autoBackup.js')).default;
  } catch (err) {
    if (!err || err.code !== 'ERR_MODULE_NOT_FOUND') throw err;
    tasksAvailable = false;
  }
  const OWNER_CTX = { initData: { user: { id: OWNER_ID } } };
  const SERVER_TOKEN = 'server-yandex-backup-token-777';
  kv._reset();
  await cardsLib.updateSettings({
    yandex_backup_token: SERVER_TOKEN,
    yandex_backup_mode: 'yandex_disk',
  });
  const tgSyncPath = 'app:/backups/cardminder-tg-sync.json';
  const serverRequests = [];
  const serverYandexFetch = async (url, options = {}) => {
    const u = new URL(String(url));
    const method = String(options.method || 'GET').toUpperCase();
    const auth = (options.headers || {}).Authorization || '';
    serverRequests.push({
      url: String(url),
      method,
      auth,
      body: options.body == null ? '' : String(options.body),
    });
    if (u.origin === 'https://cloud-api.yandex.net') {
      if (auth !== 'OAuth ' + SERVER_TOKEN) {
        return response(401, { description: 'invalid token' });
      }
      if (u.pathname === '/v1/disk/resources/upload' && method === 'GET') {
        return response(200, {
          href: 'https://upload.disk.yandex.ru/upload-target?sign=1',
          method: 'PUT',
        });
      }
    }
    if (u.hostname === 'upload.disk.yandex.ru' && method === 'PUT') {
      return response(201, {});
    }
    return response(404, { description: 'unexpected request' });
  };
  setMockFetch(serverYandexFetch);
  serverRequests.length = 0;
  const syncRes = await syncEndpoint({}, OWNER_CTX);
  eq(syncRes.ok, true, 'syncBackupToYandex: выгрузка ok');
  eq(syncRes.path, tgSyncPath, 'syncBackupToYandex: путь app:/backups/cardminder-tg-sync.json');
  ok(!JSON.stringify(syncRes).includes(SERVER_TOKEN), 'syncBackupToYandex: токен не возвращается');
  eq(serverRequests.length, 2, 'syncBackupToYandex: 2 запроса (upload URL + PUT)');
  const metaReq = serverRequests[0];
  eq(metaReq.method, 'GET', 'syncBackupToYandex: GET метаданных');
  ok(
    metaReq.url.startsWith('https://cloud-api.yandex.net/v1/disk/resources/upload?') &&
      metaReq.url.includes('path=' + encodeURIComponent(tgSyncPath)) &&
      metaReq.url.includes('overwrite=true'),
    'syncBackupToYandex: path и overwrite=true в запросе',
  );
  eq(metaReq.auth, 'OAuth ' + SERVER_TOKEN, 'syncBackupToYandex: Authorization OAuth');
  ok(!metaReq.url.includes(SERVER_TOKEN), 'syncBackupToYandex: токен не в URL');
  const putReq = serverRequests[1];
  eq(putReq.method, 'PUT', 'syncBackupToYandex: PUT файла на upload.disk.yandex.ru');
  ok(
    putReq.url.startsWith('https://upload.disk.yandex.ru/'),
    'syncBackupToYandex: загрузка на разрешённый хост',
  );
  let uploadedBackup = null;
  try {
    uploadedBackup = JSON.parse(putReq.body);
  } catch (err) {
    uploadedBackup = null;
  }
  ok(
    uploadedBackup &&
      uploadedBackup.app === 'cardminder' &&
      Array.isArray(uploadedBackup.cards) &&
      Array.isArray(uploadedBackup.transactions),
    'syncBackupToYandex: загружен валидный JSON-бэкап',
  );
  eq(
    uploadedBackup && uploadedBackup.settings
      ? uploadedBackup.settings.yandex_backup_token
      : undefined,
    undefined,
    'syncBackupToYandex: токен отсутствует в JSON-бэкапе',
  );
  ok(!putReq.body.includes(SERVER_TOKEN), 'syncBackupToYandex: тело без токена');
  const syncStatus = (await store.getSettings()).yandex_backup_last_sync;
  ok(
    syncStatus && syncStatus.ok === true && syncStatus.path === tgSyncPath && syncStatus.at,
    'syncBackupToYandex: статус yandex_backup_last_sync сохранён',
  );

  // Автовыгрузка из фоновых задач: runDaily и autoBackup обновляют бэкап.
  if (tasksAvailable) {
    serverRequests.length = 0;
    const dailyRes = await runDailyTask({ force: true }, {});
    eq(
      dailyRes.yandex_backup && dailyRes.yandex_backup.ok,
      true,
      'runDaily: автовыгрузка на Яндекс Диск выполнена',
    );
    ok(
      serverRequests.some(
        (r) =>
          r.method === 'GET' &&
          r.url.startsWith('https://cloud-api.yandex.net/v1/disk/resources/upload?') &&
          r.url.includes('overwrite=true'),
      ),
      'runDaily: запрос загрузки бэкапа на Яндекс Диск',
    );
    serverRequests.length = 0;
    const backupTaskRes = await autoBackupTask({}, {});
    eq(
      backupTaskRes.yandex_backup && backupTaskRes.yandex_backup.ok,
      true,
      'autoBackup: автовыгрузка на Яндекс Диск выполнена',
    );
    ok(serverRequests.length === 2, 'autoBackup: 2 запроса на Яндекс Диск');

    // В режиме telegram задачи не обращаются к Яндекс Диску.
    await cardsLib.updateSettings({ yandex_backup_mode: 'telegram' });
    serverRequests.length = 0;
    const backupTelegram = await autoBackupTask({}, {});
    eq(
      backupTelegram.yandex_backup && backupTelegram.yandex_backup.skipped,
      true,
      'autoBackup: режим telegram пропускает выгрузку',
    );
    eq(serverRequests.length, 0, 'autoBackup: при режиме telegram нет запросов');
    const skippedDaily = await runDailyTask({ force: true }, {});
    eq(
      skippedDaily.yandex_backup && skippedDaily.yandex_backup.skipped,
      true,
      'runDaily: режим telegram пропускает выгрузку',
    );
    eq(serverRequests.length, 0, 'runDaily: при режиме telegram нет запросов');
  }
  setMockFetch(null);

  // Ошибка сети фиксируется в статусе и не ломает задачи.
  await cardsLib.updateSettings({ yandex_backup_mode: 'yandex_disk' });
  setMockFetch(async () => {
    throw new TypeError('network down');
  });
  const syncFailure = await yandexBackup.maybeSyncBackupToYandex();
  eq(syncFailure.ok, false, 'maybeSyncBackupToYandex: сетевая ошибка → ok false');
  const failedStatus = (await store.getSettings()).yandex_backup_last_sync;
  eq(failedStatus && failedStatus.ok, false, 'maybeSyncBackupToYandex: статус ошибки сохранён');
  ok(
    !JSON.stringify(failedStatus).includes(SERVER_TOKEN),
    'maybeSyncBackupToYandex: статус без токена',
  );
  if (tasksAvailable) {
    const backupWithError = await autoBackupTask({}, {});
    eq(
      backupWithError.sent,
      true,
      'autoBackup: ошибка Яндекс-выгрузки не мешает бэкапу в чат',
    );
    eq(
      backupWithError.yandex_backup && backupWithError.yandex_backup.ok,
      false,
      'autoBackup: ошибка Яндекс-выгрузки отражена в результате',
    );
  }
  setMockFetch(null);

  /* 8. Ссылка OAuth-токена Яндекс Диска и ручной приём #access_token */
  const constants = await import('../webapp/src/constants.js');
  eq(
    constants.YANDEX_OAUTH_TOKEN_REDIRECT_URI,
    'https://yandex.ru',
    'Yandex OAuth token redirect_uri',
  );
  const yandexAuthUrl = constants.buildYandexTokenAuthUrl('test-yandex-client-id');
  ok(
    yandexAuthUrl.startsWith(
      'https://oauth.yandex.ru/authorize?response_type=token&client_id=test-yandex-client-id',
    ),
    'buildYandexTokenAuthUrl: authorize URL с client_id',
  );
  ok(
    yandexAuthUrl.includes('redirect_uri=' + encodeURIComponent('https://yandex.ru')),
    'buildYandexTokenAuthUrl: redirect_uri=https://yandex.ru',
  );
  ok(
    !yandexAuthUrl.includes(encodeURIComponent('https://proshletsov.github.io/cardminder/')),
    'buildYandexTokenAuthUrl: не редиректит в веб-версию CardMinder',
  );
  const parsedYandexHash = constants.parseYandexOAuthHash(
    '#access_token=manual-token-777&expires_in=3600&state=st-1',
  );
  eq(parsedYandexHash.token, 'manual-token-777', 'parseYandexOAuthHash: access_token');
  eq(parsedYandexHash.state, 'st-1', 'parseYandexOAuthHash: state');
  eq(parsedYandexHash.error, '', 'parseYandexOAuthHash: без ошибки');
  eq(
    constants.parseYandexOAuthHash('#error=access_denied&error_description=denied').error,
    'denied',
    'parseYandexOAuthHash: error_description',
  );
  eq(
    constants.parseYandexOAuthHash('').token,
    '',
    'parseYandexOAuthHash: пустой hash',
  );
  const mainOauthSrc = fs.readFileSync(path.join(ROOT, 'webapp/src/main.js'), 'utf8');
  for (const marker of [
    'buildYandexTokenAuthUrl',
    'parseYandexOAuthHash',
    'pendingYandexManualToken',
    'Ваш OAuth-токен Яндекс Диска',
    '📋 Скопировать токен',
    'copy-yandex-manual-token',
    'yandex-manual-token',
  ]) {
    ok(
      mainOauthSrc.includes(marker),
      `webapp/src/main.js: есть обработчик OAuth-токена (${marker})`,
    );
  }

  console.log(`ALL SYNC TESTS PASSED (${checks} assertions)`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(bundlePath, { force: true });
  });

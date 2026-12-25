// Unit-тесты клиента Google Drive (Drive API v3 через mock fetch) и
// локального хранилища токена в зашифрованном сейфе:
// implicit-токен PWA/APK, шифрование, appDataFolder, ротация бэкапов,
// восстановление с другой солью, истечение/повторная авторизация,
// автообновление refresh_token в Mini App.
// Запуск: node scripts/test-google-drive.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DIR = '/tmp/opencode';
fs.mkdirSync(TMP_DIR, { recursive: true });
const bundlePath = path.join(TMP_DIR, `cardminder-google-drive-test-${process.pid}.bundle.js`);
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
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(actual, expected, `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}
function errCode(err) {
  return err && (err.code || (err.parameters && err.parameters.code) || '');
}
function response(status, payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, text: async () => text };
}

const NOW = Date.parse('2026-12-31T12:00:00Z');

function makeMockGoogle() {
  const validTokens = new Set();
  const files = new Map();
  const requests = [];
  let seq = 0;
  let clock = NOW;

  function nextTime() {
    clock += 1000;
    return new Date(clock).toISOString();
  }
  function fileMeta(f) {
    return {
      id: f.id,
      name: f.name,
      createdTime: f.createdTime,
      modifiedTime: f.modifiedTime,
      size: String(f.content.length),
      md5Checksum: 'md5-' + f.id,
    };
  }
  function addFile(name, content) {
    seq++;
    const time = nextTime();
    const f = {
      id: 'file_' + seq,
      name,
      content: String(content),
      createdTime: time,
      modifiedTime: time,
    };
    files.set(f.id, f);
    return f;
  }
  function parseMultipart(body, contentType) {
    const m = /boundary=([^;]+)/i.exec(String(contentType || ''));
    if (!m) return { metadata: {}, content: '' };
    const boundary = m[1].trim();
    const parts = String(body || '').split('--' + boundary);
    let metadata = {};
    let content = '';
    for (const part of parts) {
      const idx = part.indexOf('\r\n\r\n');
      if (idx < 0) continue;
      const headers = part.slice(0, idx);
      const data = part.slice(idx + 4).replace(/\r\n$/, '');
      if (/application\/json; charset=UTF-8/i.test(headers) && !headers.includes('Content-Type: application/json\r\nContent-Disposition') && !content) {
        if (/"parents"/.test(data) || /"name"/.test(data)) {
          try {
            metadata = JSON.parse(data);
            continue;
          } catch (err) {
            /* не metadata */
          }
        }
      }
      if (!content && data && !/^\r?\n?$/.test(data)) content = data;
    }
    return { metadata, content };
  }

  const fetchFn = async (url, opts = {}) => {
    const u = new URL(String(url));
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = opts.headers || {};
    const auth = String(headers.Authorization || headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    requests.push({
      url: String(url),
      method,
      authorization: auth,
      headers,
      body: opts.body == null ? '' : String(opts.body),
    });
    if (u.origin !== 'https://www.googleapis.com') {
      return response(404, { error: { message: 'unknown host' } });
    }
    if (!validTokens.has(token)) {
      return response(401, { error: { message: 'Invalid Credentials' } });
    }
    const p = u.pathname;
    if (p === '/drive/v3/files' && method === 'GET') {
      const all = [...files.values()].map(fileMeta);
      return response(200, { files: all });
    }
    const copyMatch = /^\/drive\/v3\/files\/([^/]+)\/copy$/.exec(p);
    if (copyMatch && method === 'POST') {
      const src = files.get(decodeURIComponent(copyMatch[1]));
      if (!src) return response(404, { error: { message: 'not found' } });
      const body = JSON.parse(String(opts.body || '{}'));
      const copied = addFile(body.name || src.name, src.content);
      return response(200, fileMeta(copied));
    }
    const idMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(p);
    if (idMatch && method === 'GET') {
      const id = decodeURIComponent(idMatch[1]);
      const f = files.get(id);
      if (!f) return response(404, { error: { message: 'not found' } });
      if (u.searchParams.get('alt') === 'media') return response(200, f.content);
      return response(200, fileMeta(f));
    }
    if (idMatch && method === 'DELETE') {
      const id = decodeURIComponent(idMatch[1]);
      if (!files.has(id)) return response(404, { error: { message: 'not found' } });
      files.delete(id);
      return response(204, '');
    }
    if (p === '/upload/drive/v3/files' && method === 'POST') {
      const { metadata, content } = parseMultipart(opts.body, headers['Content-Type']);
      if (!Array.isArray(metadata.parents) || !metadata.parents.includes('appDataFolder')) {
        return response(400, { error: { message: 'parents appDataFolder required' } });
      }
      const f = addFile(metadata.name || 'untitled', content);
      return response(200, fileMeta(f));
    }
    const uploadMatch = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(p);
    if (uploadMatch && method === 'PATCH') {
      const f = files.get(decodeURIComponent(uploadMatch[1]));
      if (!f) return response(404, { error: { message: 'not found' } });
      const { metadata, content } = parseMultipart(opts.body, headers['Content-Type']);
      if (metadata.name) f.name = metadata.name;
      f.content = content;
      f.modifiedTime = nextTime();
      return response(200, fileMeta(f));
    }
    return response(404, { error: { message: 'unknown request ' + method + ' ' + p } });
  };

  return {
    fetch: fetchFn,
    validTokens,
    files,
    requests,
    addToken: (t) => validTokens.add(t),
    removeToken: (t) => validTokens.delete(t),
    byName: (name) => [...files.values()].filter((f) => f.name === name),
    backups: () => [...files.values()].filter((f) => /^cardminder-backup-.*\.enc$/.test(f.name)),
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
    Date,
    Uint8Array,
    ArrayBuffer,
    DataView,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    localStorage: lsApi,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(bundleSource, sandbox, { filename: 'backend.bundle.js' });
  const backend = sandbox.CardMinderBackend || windowObj.CardMinderBackend;
  if (!backend || !backend.googleDrive) throw new Error('CardMinderBackend.googleDrive не зарегистрирован');
  return backend;
}

async function main() {
  const PASS = 'google-drive-test-pass';
  const mock = makeMockGoogle();

  /* 1. Первое устройство: создание сейфа, подключение implicit-токена */
  const storageA = { raw: '{}' };
  const lsA = makeLocalStorage();
  const A = loadBackend(storageA, lsA.api);
  await A.vault.create(PASS);
  await A.invoke('saveCard', {
    name: 'Карта A1',
    owner: 'me',
    type: 'floating_grace',
    debt: 1000,
    grace_days: 100,
    due_date: '2027-05-01',
  });

  let st = await A.googleDrive.status();
  eq(st.hasToken, false, 'до подключения: hasToken false');
  eq(st.requires_reauth, false, 'до подключения: requires_reauth false');

  const ACCESS = 'ya29.TEST-ACCESS-TOKEN-1';
  mock.addToken(ACCESS);
  const saved = await A.googleDrive.setTokens({
    access_token: ACCESS,
    expires_in: 3600,
    mode: 'implicit',
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW,
  });
  eq(saved.ok, true, 'setTokens: ok');
  eq(saved.mode, 'implicit', 'setTokens: mode implicit');
  const tokenRaw = lsA.map.get('cardminder_google_token_v1');
  ok(tokenRaw && !tokenRaw.includes(ACCESS), 'токен Google не хранится открытым текстом');
  eq(JSON.parse(tokenRaw).format, 'cardminder-vault-v1', 'токен Google в зашифрованном конверте');
  st = await A.googleDrive.status({ now_ms: NOW + 1000 });
  eq(st.hasToken, true, 'status: hasToken');
  eq(st.requires_reauth, false, 'status: токен действителен');

  /* 2. Первый backup в appDataFolder: только зашифрованный сейф */
  let res = await A.googleDrive.backup({ fetch: mock.fetch, now_ms: NOW });
  eq(res.ok, true, 'backup #1 ok');
  eq(res.status, 'uploaded', 'backup #1 status uploaded');
  eq(res.created, true, 'backup #1 created');
  const mainFiles = mock.byName('cardminder-vault.enc');
  eq(mainFiles.length, 1, 'в appDataFolder один cardminder-vault.enc');
  const mainContent = mainFiles[0].content;
  eq(JSON.parse(mainContent).format, 'cardminder-vault-v1', 'на Диске зашифрованный конверт');
  ok(!mainContent.includes('Карта A1'), 'на Диске нет открытого названия карты');
  ok(!mainContent.includes('cardminder:cards'), 'на Диске нет открытых ключей KV');
  const uploadReq = mock.requests.find((r) => r.method === 'POST' && r.url.includes('/upload/drive/v3/files'));
  ok(uploadReq && uploadReq.body.includes('appDataFolder'), 'upload metadata содержит parents appDataFolder');
  ok(!uploadReq.body.includes(ACCESS), 'токен не попадает в тело upload');
  st = await A.googleDrive.status({ now_ms: NOW + 1000 });
  eq(st.last_backup_at, new Date(NOW).toISOString(), 'status: last_backup_at сохранён');
  eq(mock.backups().length, 0, 'после первого backup резервных копий нет');

  /* 3. Повторный backup: копия предыдущей версии и ротация */
  await A.invoke('saveCard', {
    name: 'Карта A2',
    owner: 'me',
    type: 'floating_grace',
    debt: 2000,
    grace_days: 100,
    due_date: '2027-06-01',
  });
  res = await A.googleDrive.backup({ fetch: mock.fetch, now_ms: NOW + 60000 });
  eq(res.ok, true, 'backup #2 ok');
  eq(res.created, false, 'backup #2 обновил существующий файл');
  ok(res.backup && /^cardminder-backup-/.test(res.backup.name), 'backup #2 создал резервную копию');
  eq(mock.backups().length, 1, 'одна резервная копия в appDataFolder');
  ok(mock.backups()[0].content !== mock.byName('cardminder-vault.enc')[0].content, 'бэкап хранит предыдущую версию');

  await A.invoke('saveCard', {
    name: 'Карта A3',
    owner: 'me',
    type: 'floating_grace',
    debt: 3000,
    grace_days: 100,
    due_date: '2027-07-01',
  });
  res = await A.googleDrive.backup({ fetch: mock.fetch, now_ms: NOW + 120000, keepBackups: 2 });
  eq(res.ok, true, 'backup #3 ok');
  res = await A.googleDrive.backup({ fetch: mock.fetch, now_ms: NOW + 180000, keepBackups: 2 });
  eq(res.ok, true, 'backup #4 ok');
  ok(mock.backups().length <= 2, 'ротация: резервных копий не больше 2');

  const backups = await A.googleDrive.listBackups({ fetch: mock.fetch });
  ok(Array.isArray(backups) && backups.length >= 1, 'listBackups возвращает копии');
  ok(
    backups.every((b) => /^cardminder-backup-.*\.enc$/.test(b.name) && b.id),
    'listBackups: у копий есть id и имя',
  );

  /* 4. Восстановление основного сейфа на другом устройстве с другой солью */
  const storageB = { raw: '{}' };
  const lsB = makeLocalStorage();
  const B = loadBackend(storageB, lsB.api);
  await B.vault.create('another-passphrase');
  mock.addToken(ACCESS);
  await B.googleDrive.setTokens({
    access_token: ACCESS,
    expires_in: 3600,
    mode: 'implicit',
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW,
  });
  const needPass = await B.googleDrive
    .restore({ fetch: mock.fetch, now_ms: NOW + 200000 })
    .then(() => null)
    .catch((err) => err);
  ok(needPass && errCode(needPass) === 'PASSPHRASE_REQUIRED', 'restore с другой солью: PASSPHRASE_REQUIRED');
  const restoredB = await B.googleDrive.restore({
    fetch: mock.fetch,
    now_ms: NOW + 200000,
    passphrase: PASS,
  });
  eq(restoredB.restored, true, 'restore: restored');
  eq(restoredB.key_changed, true, 'restore: key_changed');
  const stateB = await B.invoke('getState', {});
  eq(stateB.cards.length, 3, 'restore: восстановлены 3 карты');
  eq(stateB.cards[0].name, 'Карта A1', 'restore: первая карта из последнего основного сейфа');
  st = await B.googleDrive.status({ now_ms: NOW + 200000 });
  eq(st.hasToken, true, 'restore: токен Google остался расшифровываемым после смены ключа');
  const tokenRawB = lsB.map.get('cardminder_google_token_v1');
  ok(tokenRawB && !tokenRawB.includes(ACCESS), 'после restore токен перешифрован и не в открытом виде');

  /* 5. Восстановление из резервной копии */
  if (backups.length) {
    const target = backups[backups.length - 1];
    const r = await B.googleDrive.restore({
      fetch: mock.fetch,
      fileId: target.id,
      passphrase: PASS,
      now_ms: NOW + 210000,
    });
    eq(r.restored, true, 'restore из backup-файла ok');
    eq(r.source.id, target.id, 'restore использовал выбранный fileId');
  }

  /* 6. Истечение implicit-токена -> «Требуется повторная авторизация» */
  const storageC = { raw: '{}' };
  const lsC = makeLocalStorage();
  const C = loadBackend(storageC, lsC.api);
  await C.vault.create(PASS);
  const SHORT = 'ya29.SHORT-TOKEN';
  mock.addToken(SHORT);
  await C.googleDrive.setTokens({
    access_token: SHORT,
    expires_in: 30,
    mode: 'implicit',
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW,
  });
  st = await C.googleDrive.status({ now_ms: NOW + 120000 });
  eq(st.expired, true, 'истёкший implicit-токен: expired true');
  eq(st.requires_reauth, true, 'истёкший implicit-токен: requires_reauth true');
  const expiredErr = await C.googleDrive
    .backup({ fetch: mock.fetch, now_ms: NOW + 120000 })
    .then(() => null)
    .catch((err) => err);
  ok(expiredErr && errCode(expiredErr) === 'REAUTH', 'backup с истёкшим implicit-токеном -> REAUTH');
  const reconnected = 'ya29.RECONNECTED';
  mock.addToken(reconnected);
  await C.googleDrive.setTokens({
    access_token: reconnected,
    expires_in: 3600,
    mode: 'implicit',
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW + 130000,
  });
  st = await C.googleDrive.status({ now_ms: NOW + 130000 });
  eq(st.requires_reauth, false, 'повторное подключение сбрасывает requires_reauth');

  /* 7. Mini App code-flow: refresh_token автообновление */
  const storageD = { raw: '{}' };
  const lsD = makeLocalStorage();
  const D = loadBackend(storageD, lsD.api);
  await D.vault.create(PASS);
  const CODE_ACCESS = 'ya29.CODE-ACCESS-1';
  const CODE_NEW = 'ya29.CODE-ACCESS-2';
  mock.addToken(CODE_ACCESS);
  await D.googleDrive.setTokens({
    access_token: CODE_ACCESS,
    expires_in: 30,
    refresh_token: '1//TEST-REFRESH',
    mode: 'code',
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW,
  });
  let refreshCalls = 0;
  const refreshTokens = async (payload) => {
    refreshCalls++;
    eq(payload.refresh_token, '1//TEST-REFRESH', 'refresh вызван с refresh_token');
    mock.addToken(CODE_NEW);
    return {
      access_token: CODE_NEW,
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'https://www.googleapis.com/auth/drive.appdata',
    };
  };
  res = await D.googleDrive.backup({
    fetch: mock.fetch,
    now_ms: NOW + 120000,
    refreshTokens,
  });
  eq(res.ok, true, 'code-flow backup после истечения access_token ok');
  eq(refreshCalls, 1, 'refresh_token использован один раз');
  const reqs = mock.requests.filter((r) => r.authorization === 'Bearer ' + CODE_NEW);
  ok(reqs.length >= 1, 'после refresh запросы идут с новым access_token');
  const tokenRawD = lsD.map.get('cardminder_google_token_v1');
  ok(tokenRawD && !tokenRawD.includes(CODE_NEW) && !tokenRawD.includes('1//TEST-REFRESH'), 'обновлённый токен и refresh_token не в открытом виде');

  // 401 от API (токен отозван/невалиден) -> один refresh и retry
  mock.removeToken(CODE_NEW);
  const CODE_NEW3 = 'ya29.CODE-ACCESS-3';
  let refresh401 = 0;
  res = await D.googleDrive.backup({
    fetch: mock.fetch,
    now_ms: NOW + 130000,
    refreshTokens: async () => {
      refresh401++;
      mock.addToken(CODE_NEW3);
      return { access_token: CODE_NEW3, expires_in: 3600, token_type: 'Bearer' };
    },
  });
  eq(res.ok, true, '401 -> refresh -> retry backup ok');
  eq(refresh401, 1, '401 retry выполнил один refresh');

  /* 8. Отключение Google Диска не удаляет локальный сейф */
  const cleared = await A.googleDrive.clearToken();
  eq(cleared.hasToken, false, 'clearToken: hasToken false');
  st = await A.googleDrive.status({ now_ms: NOW + 500000 });
  eq(st.hasToken, false, 'status после clearToken: не подключено');
  ok(!lsA.map.get('cardminder_google_token_v1'), 'clearToken: токен удалён из localStorage');
  ok(!lsA.map.get('cardminder_google_drive_v1'), 'clearToken: метаданные удалены');
  const stateA = await A.invoke('getState', {});
  ok(stateA.cards.length >= 1, 'clearToken: локальный сейф и карты остались');

  /* 10. googleDrive.connect: state при изолированном Safari/ручном вводе */
  const storageE = { raw: '{}' };
  const lsE = makeLocalStorage();
  const E = loadBackend(storageE, lsE.api);
  await E.vault.create(PASS);
  const CONNECT_TOKEN = 'ya29.CONNECT-STATE-TOKEN';
  mock.addToken(CONNECT_TOKEN);
  // 10a. savedState есть и совпадает -> OK, state очищается
  lsE.api.setItem(
    'cardminder_google_oauth_state_v1',
    JSON.stringify({ state: 'saved-state-123', mode: 'implicit', at: Date.now() }),
  );
  let conn = await E.googleDrive.connect({
    access_token: CONNECT_TOKEN,
    expires_in: 3600,
    mode: 'implicit',
    state: 'saved-state-123',
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW,
  });
  eq(conn.ok, true, 'connect: savedState совпал -> ok');
  ok(!lsE.map.get('cardminder_google_oauth_state_v1'), 'connect: state очищен после подключения');
  eq((await E.googleDrive.status()).hasToken, true, 'connect: токен сохранён');

  // 10b. savedState есть и НЕ совпадает -> STATE_MISMATCH, токен не сохранён
  await E.googleDrive.clearToken();
  lsE.api.setItem(
    'cardminder_google_oauth_state_v1',
    JSON.stringify({ state: 'saved-state-456', mode: 'implicit', at: Date.now() }),
  );
  const mismatch = await E.googleDrive.connect({
    access_token: CONNECT_TOKEN,
    expires_in: 3600,
    mode: 'implicit',
    state: 'other-state-456',
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW,
  })
    .then(() => null)
    .catch((err) => err);
  ok(
    mismatch &&
      errCode(mismatch) === 'STATE_MISMATCH' &&
      /Проверка state не пройдена/.test(mismatch.message),
    'connect: savedState не совпал -> STATE_MISMATCH',
  );
  eq((await E.googleDrive.status()).hasToken, false, 'connect: при mismatch токен не сохранён');

  // 10c. savedState отсутствует (изолированный SFSafariViewController) + валидный state -> OK
  lsE.api.removeItem('cardminder_google_oauth_state_v1');
  conn = await E.googleDrive.connect({
    access_token: CONNECT_TOKEN,
    expires_in: 3600,
    mode: 'implicit',
    state: 'isolated-state-789',
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW,
  });
  eq(conn.ok, true, 'connect: без savedState с валидным incomingState -> ok');
  eq((await E.googleDrive.status()).hasToken, true, 'connect: токен сохранён без savedState');

  // 10d. Ручной ввод: state не требуется даже при старом savedState
  await E.googleDrive.clearToken();
  lsE.api.setItem(
    'cardminder_google_oauth_state_v1',
    JSON.stringify({ state: 'saved-state-000', mode: 'implicit', at: Date.now() }),
  );
  conn = await E.googleDrive.connect({
    access_token: CONNECT_TOKEN,
    expires_in: 3600,
    mode: 'implicit',
    manual: true,
    validate: true,
    fetch: mock.fetch,
    now_ms: NOW,
  });
  eq(conn.ok, true, 'connect: manual без state -> ok');
  ok(!lsE.map.get('cardminder_google_oauth_state_v1'), 'connect: manual сбрасывает старый state');

  // 10e. Нет savedState и нет state, не manual -> STATE_MISMATCH
  await E.googleDrive.clearToken();
  const noState = await E.googleDrive.connect({
    access_token: CONNECT_TOKEN,
    expires_in: 3600,
    mode: 'implicit',
    validate: false,
    now_ms: NOW,
  })
    .then(() => null)
    .catch((err) => err);
  ok(noState && errCode(noState) === 'STATE_MISMATCH', 'connect: без savedState и state -> STATE_MISMATCH');

  /* 9. В бандл не попадают секреты/токены */
  ok(!bundleSource.includes('GOCSPX-'), 'в backend.bundle.js нет Google client_secret');
  ok(!bundleSource.includes(ACCESS) && !bundleSource.includes(CODE_ACCESS), 'в бандле нет тестовых токенов');

  console.log(`ALL GOOGLE DRIVE TESTS PASSED (${checks} assertions)`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(bundlePath, { force: true });
  });

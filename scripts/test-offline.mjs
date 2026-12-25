// Тесты офлайн-бэкенда CardMinder (backend.bundle.js): пустой локальный старт,
// операции, экспорт/импорт, уведомления, расписание на 90 дней, персистентность.
// Запуск: node scripts/test-offline.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DIR = '/tmp/opencode';
fs.mkdirSync(TMP_DIR, { recursive: true });
const bundlePath = path.join(TMP_DIR, `cardminder-offline-test-${process.pid}.bundle.js`);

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

const FIXED_NOW = Date.parse('2026-12-23T06:00:00Z'); // 09:00 МСК
const PASS = 'test-vault-passphrase';
class FakeDate extends Date {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() {
    return FIXED_NOW;
  }
}

function makeStorage() {
  return { raw: '{}' };
}

function loadBackend(storage, options = {}) {
  const notifications = [];
  const scheduled = [];
  const bridge = {
    kvLoad: () => storage.raw,
    kvSave: (text) => {
      storage.raw = String(text);
      return true;
    },
    notifyNow: (text) => {
      notifications.push(String(text));
      return true;
    },
    scheduleLocalNotifications: (json) => {
      scheduled.push(json);
      return true;
    },
  };
  const windowObj = {};
  if (!options.noBridge) windowObj.CardMinderAndroid = bridge;
  const sandbox = {
    window: windowObj,
    console,
    Date: FakeDate,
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
    parseFloat,
    parseInt,
    isFinite,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
  };
  if (options.localStorage) sandbox.localStorage = options.localStorage;
  if (options.indexedDB) sandbox.indexedDB = options.indexedDB;
  vm.createContext(sandbox);
  vm.runInContext(bundleSource, sandbox, { filename: 'backend.bundle.js' });
  const backend = sandbox.CardMinderBackend || windowObj.CardMinderBackend;
  if (!backend) throw new Error('CardMinderBackend не зарегистрирован');
  return { backend, notifications, scheduled };
}

async function main() {
  /* 1. В бандле нет реальных данных владельца и секретов */
  ok(!/Банк\s*\*[0-9]{4}/.test(bundleSource), 'бандл не содержит номеров реальных карт');
  ok(!/\b\d{9,}\b/.test(bundleSource), 'бандл не содержит 9-значных идентификаторов (Telegram-ID и т.п.)');
  ok(
    !/https?:\/\/(?!cloud-api\.yandex\.net|www\.googleapis\.com|proverkacheka\.com)/.test(
      bundleSource,
    ),
    'бандл не содержит внешних URL кроме API Яндекс/Google Диска/проверки чеков',
  );
  ok(!/token"\s*:\s*"[0-9a-f]{32,}"/.test(bundleSource), 'в бандле нет зашитого токена сервера');

  /* 2. Пустой локальный старт: сейф создаётся с парольной фразой */
  const storage = makeStorage();
  const app1 = loadBackend(storage);
  eq(await app1.backend.vault.status(), 'empty', 'до создания: сейф пуст');
  const lockedErr = await app1.backend
    .invoke('getState', {})
    .then(() => null)
    .catch((err) => err);
  ok(lockedErr && lockedErr.code === 'VAULT_LOCKED', 'до разблокировки getState отклонён (VAULT_LOCKED)');
  const created = await app1.backend.vault.create(PASS);
  eq(created.ok, true, 'сейф создан');
  eq(created.migrated, false, 'пустое хранилище: миграции нет');
  eq(await app1.backend.vault.status(), 'unlocked', 'после создания сейф разблокирован');
  const empty = await app1.backend.invoke('getState', {});
  eq(empty.cards.length, 0, 'локальный старт: 0 карт (без реального seed)');
  eq(empty.totals.total, 0, 'локальный старт: долг 0');
  eq(empty.settings.notification_hour_msk, 10, 'локальный старт: час уведомлений 10');
  eq(empty.today, '2026-12-23', 'локальный старт: дата МСК');

  /* 3. Шаблоны: Альфа 100 дней, ВТБ 110 дней, Сбер 120 дней (транши), Т-Банк fixed_cycle */
  const alfa = await app1.backend.invoke('saveCard', {
    name: 'Альфа-Банк',
    owner: 'me',
    type: 'floating_grace',
    debt: 40000,
    grace_days: 100,
    due_date: '2027-01-20',
  });
  eq(alfa.card.type, 'floating_grace', 'Альфа: тип floating_grace');
  eq(alfa.card.grace_days, 100, 'Альфа: грейс 100 дней');
  eq(alfa.card.id, 1, 'Альфа: id 1');

  const vtb = await app1.backend.invoke('saveCard', {
    name: 'ВТБ',
    owner: 'me',
    type: 'floating_grace',
    debt: 50000,
    grace_days: 110,
    due_date: '2027-01-15',
  });
  eq(vtb.card.grace_days, 110, 'ВТБ: грейс 110 дней');

  const sber = await app1.backend.invoke('saveCard', {
    name: 'СберКарта 120 дней',
    owner: 'me',
    type: 'tranche_grace',
    tranches: [{ date: '2027-01-25', amount: 10000 }],
    min_payment_reminder_day: 27,
    min_payment_percent: 5,
    min_payment_min: 0,
  });
  eq(sber.card.type, 'tranche_grace', 'Сбер: тип tranche_grace');
  eq(sber.card.tranches.length, 1, 'Сбер: транш сохранён');

  const tbank = await app1.backend.invoke('saveCard', {
    name: 'Т-Банк Платинум',
    owner: 'me',
    type: 'fixed_cycle',
    statement_day: 10,
    due_day: 3,
    statement_amount: 30000,
    current_amount: 5000,
    limit_reminders: [{ day: 10, amount: null }],
  });
  eq(tbank.card.type, 'fixed_cycle', 'Т-Банк: fixed_cycle');
  eq(tbank.card.debt, 35000, 'Т-Банк: долг = выписка + текущий');

  /* 4. Платёж, отмена, настройки */
  const paid = await app1.backend.invoke('payCard', { id: 1, mode: 'partial', amount: 1000 });
  eq(paid.card.debt, 39000, 'payCard: долг Альфы уменьшен');
  let state = await app1.backend.invoke('getState', {});
  eq(state.cards.length, 4, 'getState: 4 карты');
  eq(state.history.length, 1, 'getState: история платежа');
  const undone = await app1.backend.invoke('undoPayment', {});
  eq(undone.restored !== false, true, 'undoPayment выполнен');
  state = await app1.backend.invoke('getState', {});
  eq(state.cards.find((c) => c.id === 1).debt, 40000, 'undoPayment вернул долг');

  /* 4b. Подписки: создание, сдвиг периода, пауза/возобновление */
  const subRes = await app1.backend.invoke('saveSubscription', {
    name: 'Тест подписка',
    amount: 500,
    period: 'monthly',
    next_date: '2027-01-15',
    owner: 'me',
  });
  eq(subRes.subscription.name, 'Тест подписка', 'saveSubscription: имя');
  eq(subRes.subscription.amount, 500, 'saveSubscription: сумма');
  state = await app1.backend.invoke('getState', {});
  eq(state.subscriptions.length, 1, 'getState: 1 подписка');
  eq(state.subscription_summary.monthly_load, 500, 'getState: расход в месяц по подписке');
  const advSub = await app1.backend.invoke('advanceSubscription', { id: subRes.subscription.id });
  eq(advSub.subscription.next_date, '2027-02-15', 'advanceSubscription: +1 мес');
  const pausedSub = await app1.backend.invoke('saveSubscription', {
    id: subRes.subscription.id,
    paused: true,
  });
  eq(pausedSub.subscription.paused, true, 'saveSubscription: пауза');
  const resumedSub = await app1.backend.invoke('saveSubscription', {
    id: subRes.subscription.id,
    paused: false,
  });
  eq(resumedSub.subscription.paused, false, 'saveSubscription: возобновление');

  /* 4c. Счета и помесячные операции в офлайн-сейфе */
  const acc1 = await app1.backend.invoke('saveAccount', {
    name: 'Дебетовая',
    type: 'debit',
    balance: 10000,
  });
  eq(acc1.account.balance, 10000, 'offline saveAccount: баланс');
  const acc2 = await app1.backend.invoke('saveAccount', {
    name: 'Копилка',
    type: 'savings',
    balance: 50000,
    is_primary_savings: true,
  });
  eq(acc2.account.is_primary_savings, true, 'offline saveAccount: основной накопительный');
  const incTx = await app1.backend.invoke('saveTransaction', {
    type: 'income',
    amount: 5000,
    category: 'Зарплата',
    date: '2026-12-23',
    account_id: acc1.account.id,
  });
  eq(incTx.ok, true, 'offline saveTransaction: доход');
  const cardTx = await app1.backend.invoke('saveTransaction', {
    type: 'expense',
    amount: 1000,
    category: 'Кафе и рестораны',
    date: '2026-12-23',
    card_id: 1,
  });
  eq(cardTx.ok, true, 'offline saveTransaction: расход по карте');
  state = await app1.backend.invoke('getState', {});
  eq(state.accounts.find((a) => a.id === acc1.account.id).balance, 15000, 'offline: доход увеличил счёт');
  eq(state.cards.find((c) => c.id === 1).debt, 41000, 'offline: расход увеличил долг карты');
  eq(state.primary_savings_account_id, acc2.account.id, 'offline: основной счёт в state');
  eq(state.savings.balance, 50000, 'offline: savings учитывает основной счёт');
  eq(state.transactions.length, 2, 'offline: getState отдаёт операции текущего месяца');
  const janTx = await app1.backend.invoke('saveTransaction', {
    type: 'expense',
    amount: 500,
    category: 'Продукты',
    date: '2026-01-15',
    account_id: acc1.account.id,
  });
  eq(janTx.month, '2026-01', 'offline: историческая операция в шарде 2026-01');
  const janMonth = await app1.backend.invoke('getTransactionsMonth', { month: '2026-01' });
  eq(janMonth.transactions.length, 1, 'offline getTransactionsMonth: старый месяц');
  eq(janMonth.months.includes('2026-01') && janMonth.months.includes('2026-12'), true, 'offline getTransactionsMonth: список месяцев');

  const settingsRes = await app1.backend.invoke('saveSettings', {
    rate: 17,
    notification_hour_msk: 9,
    report_enabled: true,
  });
  eq(settingsRes.settings.rate, 17, 'saveSettings: ставка');
  eq(settingsRes.settings.notification_hour_msk, 9, 'saveSettings: час уведомлений');

  /* 5. Экспорт JSON/.ics, импорт */
  const backup = await app1.backend.invoke('exportBackupFile', {});
  ok(backup.filename.startsWith('cardminder-backup-'), 'exportBackupFile: имя');
  const backupData = JSON.parse(backup.content);
  eq(backupData.cards.length, 4, 'exportBackupFile: 4 карты');
  eq(backupData.subscriptions.length, 1, 'exportBackupFile: 1 подписка');
  eq(backupData.accounts.length, 2, 'exportBackupFile: 2 счёта');
  eq(backupData.transactions.length, 3, 'exportBackupFile: все операции за все месяцы');
  eq(backupData.transactions.some((t) => t.date === '2026-01-15'), true, 'exportBackupFile: включает старый шард');

  const ics = await app1.backend.invoke('exportIcsFile', { horizon: 90 });
  eq(ics.mime, 'text/calendar', 'exportIcsFile: mime');
  ok(ics.content.includes('BEGIN:VCALENDAR'), 'exportIcsFile: VCALENDAR');
  ok(ics.content.includes('BEGIN:VALARM') && ics.content.includes('TRIGGER;VALUE=DATE-TIME:'), 'exportIcsFile: VALARM для календаря');
  ok(ics.events > 0, 'exportIcsFile: есть события на 90 дней');
  eq(ics.scope, 'all', 'exportIcsFile: scope по умолчанию all');
  ok(ics.filename.includes('cardminder-notifications-90d-'), 'exportIcsFile: имя all');
  const icsCards = await app1.backend.invoke('exportIcsFile', { horizon: 90, scope: 'cards' });
  const icsSubs = await app1.backend.invoke('exportIcsFile', { horizon: 90, scope: 'subscriptions' });
  eq(icsCards.scope, 'cards', 'exportIcsFile: scope cards');
  eq(icsSubs.scope, 'subscriptions', 'exportIcsFile: scope subscriptions');
  ok(icsCards.filename.includes('cardminder-cards-90d-'), 'exportIcsFile: имя cards');
  ok(icsSubs.filename.includes('cardminder-subscriptions-90d-'), 'exportIcsFile: имя subscriptions');
  eq(icsCards.events + icsSubs.events, ics.events, 'exportIcsFile: cards + subscriptions = all');
  ok(icsSubs.events > 0, 'exportIcsFile: подписки попадают в subscriptions');
  ok(icsCards.content.includes('X-WR-CALNAME:CardMinder — карты'), 'exportIcsFile: календарь cards');
  ok(icsSubs.content.includes('X-WR-CALNAME:CardMinder — подписки'), 'exportIcsFile: календарь subscriptions');
  ok(!icsCards.content.includes('Списание за подписку'), 'exportIcsFile: cards без подписок');
  ok(icsSubs.content.includes('Списание за подписку'), 'exportIcsFile: subscriptions с подпиской');

  const badImport = await app1.backend
    .invoke('importData', { backup: { cards: 'bad' } })
    .then(() => null)
    .catch((err) => err);
  ok(badImport && /cards/.test(badImport.description || badImport.message || ''), 'битый импорт отклонён');

  backupData.cards[0].debt = 12345;
  backupData.history = [];
  backupData.subscriptions[0].amount = 777;
  const imported = await app1.backend.invoke('importData', { backup: backupData });
  eq(imported.restored, true, 'importData: restored');
  state = await app1.backend.invoke('getState', {});
  eq(state.cards.find((c) => c.id === 1).debt, 12345, 'importData применил долг');
  eq(state.history.length, 0, 'importData заменил историю');
  eq(state.subscriptions[0].amount, 777, 'importData применил подписки');
  eq(imported.accounts, 2, 'importData: счета восстановлены');
  eq(imported.transactions, 3, 'importData: операции восстановлены');
  const janAfterImport = await app1.backend.invoke('getTransactionsMonth', { month: '2026-01' });
  eq(janAfterImport.transactions.length, 1, 'importData: исторический шард восстановлен');

  /* 6. Уведомления: testNotify -> notifyNow, расписание на 90 дней */
  const testRes = await app1.backend.invoke('testNotify', {});
  eq(testRes.sent, true, 'testNotify: sent');
  ok(app1.notifications.length >= 1, 'testNotify вызвал системное уведомление');
  ok(app1.notifications[0].includes('Тестовое уведомление'), 'текст тестового уведомления');
  ok(!/<[a-z]/i.test(app1.notifications[0]), 'в уведомлении нет HTML-тегов');

  await app1.backend.invoke('saveSettings', { notification_hour_msk: 10 });
  const schedule = await app1.backend.buildNotificationSchedule(90);
  ok(Array.isArray(schedule) && schedule.length > 0, 'расписание на 90 дней не пустое');
  ok(schedule.every((x) => x.at > FIXED_NOW), 'все уведомления в будущем');
  ok(schedule.every((x) => Number.isInteger(x.id) && x.id > 0), 'у всех уведомлений целочисленный id');
  const sortedOk = schedule.every((x, i) => i === 0 || schedule[i - 1].at <= x.at);
  ok(sortedOk, 'расписание отсортировано по времени');
  const vtbDay = schedule.find((x) => {
    const d = new Date(x.at + 3 * 3600 * 1000).toISOString().slice(0, 10);
    return d === '2027-01-12' && x.body.includes('ВТБ');
  });
  ok(vtbDay, 'есть напоминание по ВТБ за 3 дня до 15.01.2027');
  eq(new Date(vtbDay.at).toISOString(), '2027-01-12T07:00:00.000Z', 'время уведомления 10:00 МСК');
  const todayItem = schedule.find((x) => x.body.includes('23.12.2026'));
  ok(!todayItem, 'уведомление на сегодня (уже после 10:00 МСК) не планируется');
  const report = schedule.find((x) => x.body.includes('отчёт по доходности'));
  ok(report, 'в расписании есть ежемесячный отчёт');
  ok(schedule.length <= 95, 'расписание ограничено горизонтом ~90 дней');

  /* 7. Персистентность и шифрование между перезапусками WebView */
  const rawEnvelope = JSON.parse(storage.raw);
  eq(rawEnvelope.format, 'cardminder-vault-v1', 'хранилище: формат cardminder-vault-v1');
  eq(rawEnvelope.version, 1, 'хранилище: версия формата 1');
  eq(rawEnvelope.kdf.name, 'PBKDF2-SHA256', 'хранилище: KDF PBKDF2-SHA256');
  eq(rawEnvelope.kdf.iterations, 310000, 'хранилище: 310 000 итераций PBKDF2');
  eq(rawEnvelope.cipher.name, 'AES-256-GCM', 'хранилище: шифр AES-256-GCM');
  ok(!storage.raw.includes('Альфа-Банк'), 'KV-файл не содержит открытых названий карт');
  ok(!storage.raw.includes('cardminder:cards'), 'KV-файл не содержит открытых ключей KV');
  ok(!storage.raw.includes('12345'), 'KV-файл не содержит открытых сумм');
  const app2 = loadBackend(storage);
  eq(await app2.backend.vault.status(), 'locked', 'после перезапуска сейф заблокирован');
  const wrongUnlock = await app2.backend.vault
    .unlock('wrong-passphrase')
    .then(() => null)
    .catch((err) => err);
  ok(
    wrongUnlock && (wrongUnlock.code === 'VAULT_AUTH' || /парол/i.test(wrongUnlock.message || '')),
    'неверная парольная фраза отклонена',
  );
  const stillLocked = await app2.backend
    .invoke('getState', {})
    .then(() => null)
    .catch((err) => err);
  ok(stillLocked && stillLocked.code === 'VAULT_LOCKED', 'после неверной фразы сейф остаётся заблокирован');
  const unlocked = await app2.backend.vault.unlock(PASS);
  eq(unlocked.ok, true, 'верная парольная фраза разблокировала сейф');
  const restarted = await app2.backend.invoke('getState', {});
  eq(restarted.cards.length, 4, 'после перезапуска: 4 карты');
  eq(restarted.cards.find((c) => c.id === 1).debt, 12345, 'после перезапуска: долг сохранён');
  eq(restarted.settings.notification_hour_msk, 10, 'после перезапуска: настройки сохранены');
  eq(restarted.accounts.length, 2, 'после перезапуска: 2 счёта');
  eq(restarted.transactions.length, 2, 'после перезапуска: операции текущего месяца');
  await app2.backend.vault.lock();
  eq(await app2.backend.vault.status(), 'locked', 'lock(): сейф заблокирован');

  /* 8. PWA без Android-моста: fallback localStorage (шифрованный конверт) */
  const lsData = new Map();
  const fakeLocalStorage = {
    getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
    setItem: (k, v) => lsData.set(k, String(v)),
    removeItem: (k) => lsData.delete(k),
  };
  const noBridge = loadBackend({}, { noBridge: true, localStorage: fakeLocalStorage });
  eq(await noBridge.backend.vault.status(), 'empty', 'PWA localStorage: сейф пуст');
  await noBridge.backend.vault.create(PASS);
  await noBridge.backend.invoke('saveCard', {
    name: 'PWA LocalStorage',
    owner: 'me',
    type: 'kubyshka',
    debt: 1500,
    due_date: '2027-01-10',
  });
  ok(lsData.has('cardminder_local_kv_v1'), 'PWA fallback: данные записаны в localStorage');
  const lsRaw = lsData.get('cardminder_local_kv_v1');
  eq(JSON.parse(lsRaw).format, 'cardminder-vault-v1', 'PWA fallback: в localStorage зашифрованный конверт');
  ok(!lsRaw.includes('PWA LocalStorage') && !lsRaw.includes('cardminder:cards'), 'PWA fallback: открытых данных нет');
  const noBridge2 = loadBackend({}, { noBridge: true, localStorage: fakeLocalStorage });
  eq(await noBridge2.backend.vault.status(), 'locked', 'PWA fallback: после перезапуска сейф заблокирован');
  await noBridge2.backend.vault.unlock(PASS);
  const lsState = await noBridge2.backend.invoke('getState', {});
  eq(lsState.cards.length, 1, 'PWA fallback localStorage: карта сохранилась после перезапуска');
  eq(lsState.cards[0].debt, 1500, 'PWA fallback localStorage: долг сохранился');

  /* 9. PWA без Android-моста: IndexedDB (основное шифрованное хранилище) */
  function makeFakeIndexedDB() {
    const dbs = new Map();
    return {
      dump: () => dbs,
      open(name) {
        const req = {};
        if (!dbs.has(name)) dbs.set(name, new Map());
        const stores = dbs.get(name);
        const db = {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore(n) {
            stores.set(n, new Map());
            return {};
          },
          transaction(storeName) {
            const store = stores.get(storeName);
            const tx = {};
            Promise.resolve().then(() => {
              if (tx.oncomplete) tx.oncomplete();
            });
            tx.objectStore = () => ({
              get(key) {
                const r = {};
                Promise.resolve().then(() => {
                  r.result = store.get(key);
                  if (r.onsuccess) r.onsuccess();
                });
                return r;
              },
              put(value, key) {
                const r = {};
                Promise.resolve().then(() => {
                  store.set(key, value);
                  if (r.onsuccess) r.onsuccess();
                });
                return r;
              },
            });
            return tx;
          },
          close() {},
        };
        req.result = db;
        Promise.resolve().then(() => {
          if (!stores.has('kv') && req.onupgradeneeded) req.onupgradeneeded();
          if (req.onsuccess) req.onsuccess();
        });
        return req;
      },
    };
  }
  const fakeIDB = makeFakeIndexedDB();
  const unusedLs = new Map();
  const idbApp1 = loadBackend(
    {},
    {
      noBridge: true,
      indexedDB: fakeIDB,
      localStorage: {
        getItem: (k) => (unusedLs.has(k) ? unusedLs.get(k) : null),
        setItem: (k, v) => unusedLs.set(k, String(v)),
      },
    },
  );
  eq(await idbApp1.backend.vault.status(), 'empty', 'PWA IndexedDB: сейф пуст');
  await idbApp1.backend.vault.create(PASS);
  await idbApp1.backend.invoke('saveCard', {
    name: 'PWA IndexedDB',
    owner: 'me',
    type: 'floating_grace',
    debt: 2500,
    grace_days: 100,
    due_date: '2027-02-01',
  });
  ok(!unusedLs.has('cardminder_local_kv_v1'), 'PWA IndexedDB: localStorage не используется при рабочем IndexedDB');
  const idbRaw = fakeIDB.dump().get('cardminder-pwa').get('kv').get('local_kv_v1');
  eq(JSON.parse(idbRaw).format, 'cardminder-vault-v1', 'PWA IndexedDB: хранится зашифрованный конверт');
  ok(!idbRaw.includes('PWA IndexedDB') && !idbRaw.includes('cardminder:cards'), 'PWA IndexedDB: открытых данных нет');
  const idbApp2 = loadBackend({}, { noBridge: true, indexedDB: fakeIDB });
  eq(await idbApp2.backend.vault.status(), 'locked', 'PWA IndexedDB: после перезапуска сейф заблокирован');
  await idbApp2.backend.vault.unlock(PASS);
  const idbState = await idbApp2.backend.invoke('getState', {});
  eq(idbState.cards.length, 1, 'PWA IndexedDB: карта сохранилась после перезапуска');
  eq(idbState.cards[0].name, 'PWA IndexedDB', 'PWA IndexedDB: имя карты');
  const idbBackup = await idbApp2.backend.invoke('exportBackupFile', {});
  ok(idbBackup.filename.startsWith('cardminder-backup-'), 'PWA IndexedDB: exportBackupFile работает');
  const idbIcs = await idbApp2.backend.invoke('exportIcsFile', { horizon: 30 });
  ok(idbIcs.content.includes('BEGIN:VCALENDAR'), 'PWA IndexedDB: exportIcsFile работает');

  console.log(`ALL OFFLINE TESTS PASSED (${checks} assertions)`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(bundlePath, { force: true });
  });

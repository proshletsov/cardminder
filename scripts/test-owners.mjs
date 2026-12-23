// Тесты редактируемых владельцев карт CardMinder: добавление, переименование,
// удаление с переносом карт, валидация, хранение внутри зашифрованного сейфа.
// Запуск: node scripts/test-owners.mjs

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
const bundlePath = path.join(TMP_DIR, `cardminder-owners-test-${process.pid}.bundle.js`);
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
function errCode(e) {
  return (e && (e.code || (e.parameters && e.parameters.code))) || '';
}
function ok(cond, message) {
  assert.ok(cond, message);
  checks++;
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}

function loadBackend(storage) {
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
  };
  vm.createContext(sandbox);
  vm.runInContext(bundleSource, sandbox, { filename: 'backend.bundle.js' });
  const backend = sandbox.CardMinderBackend || windowObj.CardMinderBackend;
  if (!backend) throw new Error('CardMinderBackend не зарегистрирован');
  return backend;
}

const PASS = 'owners-test-passphrase';

async function main() {
  const storage = { raw: '{}' };
  const backend = loadBackend(storage);
  await backend.vault.create(PASS);
  await backend.invoke('saveCard', {
    name: 'Карта 1',
    owner: 'me',
    type: 'floating_grace',
    debt: 1000,
    grace_days: 100,
    due_date: '2027-01-10',
  });
  await backend.invoke('saveCard', {
    name: 'Карта 2',
    owner: 'wife',
    type: 'floating_grace',
    debt: 2000,
    grace_days: 100,
    due_date: '2027-01-11',
  });
  await backend.invoke('saveCard', {
    name: 'Карта 3',
    owner: 'father',
    type: 'floating_grace',
    debt: 3000,
    grace_days: 100,
    due_date: '2027-01-12',
  });

  let state = await backend.invoke('getState', {});
  ok(Array.isArray(state.owners), 'getState: owners — массив');
  eq(state.owners.length, 3, 'getState: 3 владельца по умолчанию');
  eq(state.owners[0].key, 'me', 'первый владелец me');
  eq(state.owners[1].label, 'Жена', 'подпись wife');
  eq(state.cards.find((c) => c.name === 'Карта 2').owner_label, 'Жена', 'owner_label карты');

  /* Переименование без изменения ключей */
  const renamed = await backend.invoke('saveOwners', {
    owners: [
      { key: 'me', label: 'Я' },
      { key: 'wife', label: 'Супруга' },
      { key: 'father', label: 'Отец' },
    ],
  });
  eq(renamed.reassigned, 0, 'переименование: карты не переносились');
  state = await backend.invoke('getState', {});
  eq(state.owners.find((o) => o.key === 'wife').label, 'Супруга', 'новое имя сохранено');
  eq(state.cards.find((c) => c.name === 'Карта 2').owner, 'wife', 'ключ владельца карты не изменился');
  eq(state.cards.find((c) => c.name === 'Карта 2').owner_label, 'Супруга', 'owner_label обновился');
  eq(state.totals.by_owner.wife, 2000, 'итоги по владельцу сохранились');

  /* Добавление нового владельца и карта в нём */
  const added = await backend.invoke('saveOwners', {
    owners: state.owners.concat([{ key: 'business', label: 'Бизнес' }]),
  });
  eq(added.owners.length, 4, 'добавлен 4-й владелец');
  await backend.invoke('saveCard', {
    name: 'Бизнес-карта',
    owner: 'business',
    type: 'floating_grace',
    debt: 4000,
    grace_days: 100,
    due_date: '2027-01-13',
  });
  state = await backend.invoke('getState', {});
  eq(state.cards.find((c) => c.name === 'Бизнес-карта').owner_label, 'Бизнес', 'карта в новой категории');

  /* Валидация */
  const dupErr = await backend
    .invoke('saveOwners', {
      owners: [
        { key: 'me', label: 'Я' },
        { key: 'me', label: 'Дубль' },
      ],
    })
    .then(() => null)
    .catch((e) => e);
  ok(dupErr && errCode(dupErr) === 'INVALID_OWNERS', 'дубли ключей отклонены');
  const emptyLabelErr = await backend
    .invoke('saveOwners', { owners: [{ key: 'me', label: '   ' }] })
    .then(() => null)
    .catch((e) => e);
  ok(emptyLabelErr && errCode(emptyLabelErr) === 'INVALID_OWNERS', 'пустое имя отклонено');
  const emptyListErr = await backend
    .invoke('saveOwners', { owners: [] })
    .then(() => null)
    .catch((e) => e);
  ok(emptyListErr && errCode(emptyListErr) === 'INVALID_OWNERS', 'пустой список отклонён');

  /* Удаление владельца с картами без reassignTo → перенос в первого (me) */
  const beforeCount = state.cards.length;
  const deleted = await backend.invoke('saveOwners', {
    owners: state.owners.filter((o) => o.key !== 'wife'),
  });
  eq(deleted.reassigned, 1, 'удаление wife: перенесена 1 карта');
  eq(deleted.reassigned_to, 'me', 'перенос по умолчанию в первого владельца');
  state = await backend.invoke('getState', {});
  eq(state.cards.length, beforeCount, 'карты не потеряны после удаления владельца');
  const movedCard = state.cards.find((c) => c.name === 'Карта 2');
  eq(movedCard.owner, 'me', 'карта перенесена в me');
  eq(movedCard.owner_label, 'Я', 'подпись перенесённой карты');
  ok(!state.owners.some((o) => o.key === 'wife'), 'удалённый владелец отсутствует');

  /* Удаление с явным reassignTo business */
  const deleted2 = await backend.invoke('saveOwners', {
    owners: state.owners.filter((o) => o.key !== 'father'),
    reassignTo: 'business',
  });
  eq(deleted2.reassigned, 1, 'удаление father: перенесена 1 карта');
  eq(deleted2.reassigned_to, 'business', 'выбран reassignTo business');
  state = await backend.invoke('getState', {});
  eq(state.cards.find((c) => c.name === 'Карта 3').owner, 'business', 'карта отца перенесена в business');
  eq(state.cards.length, beforeCount, 'все карты на месте');

  /* Хранение внутри зашифрованного сейфа */
  const env = JSON.parse(storage.raw);
  eq(env.format, 'cardminder-vault-v1', 'хранилище остаётся зашифрованным');
  ok(!storage.raw.includes('Супруга') && !storage.raw.includes('Бизнес'), 'имена владельцев не хранятся открыто');

  /* Персистентность после перезапуска */
  const backend2 = loadBackend(storage);
  eq(await backend2.vault.status(), 'locked', 'после перезапуска сейф заблокирован');
  await backend2.vault.unlock(PASS);
  const state2 = await backend2.invoke('getState', {});
  eq(state2.owners.length, 2, 'после перезапуска: 2 владельца (me, business)');
  ok(state2.owners.some((o) => o.key === 'business' && o.label === 'Бизнес'), 'новый владелец сохранился');
  eq(state2.cards.length, beforeCount, 'после перезапуска: карты на месте');

  /* Legacy-данные без cardminder:owners получают владельцев по умолчанию */
  const legacyCard = {
    id: 1,
    owner: 'wife',
    name: 'Legacy карта',
    type: 'floating_grace',
    debt: 555,
    due_date: '2027-02-01',
    grace_days: 100,
  };
  const legacyRaw = JSON.stringify({
    'cardminder:cards': [legacyCard],
    'cardminder:settings': {
      rate: 16.5,
      savings_override: null,
      notification_hour_msk: 10,
      report_enabled: true,
    },
  });
  const legacyStorage = { raw: legacyRaw };
  const legacyBackend = loadBackend(legacyStorage);
  eq(await legacyBackend.vault.status(), 'legacy', 'legacy: статус legacy');
  await legacyBackend.vault.create(PASS);
  const legacyState = await legacyBackend.invoke('getState', {});
  eq(legacyState.owners.length, 3, 'legacy: владельцы по умолчанию созданы');
  eq(legacyState.cards.length, 1, 'legacy: карта на месте');
  eq(legacyState.cards[0].owner_label, 'Жена', 'legacy: подпись владельца из умолчаний');

  console.log(`ALL OWNERS TESTS PASSED (${checks} assertions)`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(bundlePath, { force: true });
  });

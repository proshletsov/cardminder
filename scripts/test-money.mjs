// Unit-тесты финансового трекера: счета, операции, шардирование по месяцам,
// связка с кредитными картами, откат, бэкап и основной накопительный счёт.
// Запуск: node scripts/test-money.mjs

import { register } from 'node:module';
import assert from 'node:assert/strict';

register('./mock-loader.mjs', import.meta.url);

const { kv, failNext } = await import('./mock-sdk.mjs');
const cardsLib = await import('../tgcloud/lib/cards.js');
const money = await import('../tgcloud/lib/money.js');
const ledger = await import('../tgcloud/lib/ledger.js');
const store = await import('../tgcloud/lib/store.js');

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
  eq(err && err.parameters && err.parameters.code, code, `${msg}: код ошибки`);
}

const REAL_NOW = Date.now;
const NOW = Date.parse('2026-12-25T10:00:00Z');
Date.now = () => NOW;

async function resetEmptyCards() {
  kv._reset();
  await kv.set('cardminder:cards', []);
}

try {
  /* 0. Категории и типы совпадают с ТЗ */
  eq(
    money.EXPENSE_CATEGORIES.join('|'),
    'Продукты|Кафе и рестораны|Транспорт|АЗС и авто|Дом и ЖКХ|Здоровье|Маркетплейсы|Подписки|Развлечения|Прочее',
    'категории расходов',
  );
  eq(
    money.INCOME_CATEGORIES.join('|'),
    'Зарплата|Кэшбэк и проценты|Переводы|Прочее',
    'категории доходов',
  );
  eq(money.ACCOUNT_TYPES.join('|'), 'debit|cash|savings', 'типы счетов');

  /* 1. Счета: типы, валидация, уникальность основного накопительного */
  await resetEmptyCards();
  const debit = await ledger.saveAccount({ name: 'Дебетовая', type: 'debit', balance: 10000 });
  eq(debit.ok, true, 'saveAccount: ok');
  eq(debit.account.id, 1, 'saveAccount: id 1');
  eq(debit.account.balance, 10000, 'saveAccount: баланс');
  eq(debit.account.currency, 'RUB', 'saveAccount: валюта RUB');
  eq(debit.account.is_primary_savings, false, 'saveAccount: debit не основной накопительный');

  const cash = await ledger.saveAccount({ name: 'Наличные', type: 'cash', balance: '2500,50' });
  eq(cash.account.balance, 2500.5, 'saveAccount: дробный баланс');
  const sav1 = await ledger.saveAccount({
    name: 'Накопительный',
    type: 'savings',
    balance: 50000,
    is_primary_savings: true,
  });
  eq(sav1.account.is_primary_savings, true, 'saveAccount: основной накопительный');
  const sav2 = await ledger.saveAccount({
    name: 'Второй накопительный',
    type: 'savings',
    balance: 70000,
    is_primary_savings: true,
  });
  eq(sav2.account.is_primary_savings, true, 'saveAccount: новый основной');
  let accounts = await store.getAccounts();
  eq(
    accounts.filter((a) => a.is_primary_savings).length,
    1,
    'основной накопительный счёт ровно один',
  );
  eq(
    accounts.find((a) => a.is_primary_savings).id,
    sav2.account.id,
    'флаг снят с предыдущего счёта',
  );
  const edited = await ledger.saveAccount({ id: sav2.account.id, name: 'Копилка', balance: 75000 });
  eq(edited.account.name, 'Копилка', 'saveAccount: редактирование имени');
  eq(edited.account.is_primary_savings, true, 'saveAccount: флаг сохраняется при редактировании');
  const debitEdited = await ledger.saveAccount({
    id: debit.account.id,
    is_primary_savings: true,
  });
  eq(debitEdited.account.is_primary_savings, false, 'флаг основного только для savings');
  await rejectsCode(
    () => ledger.saveAccount({ name: '', type: 'debit', balance: 1 }),
    'INVALID_NAME',
    'saveAccount: пустое имя',
  );
  await rejectsCode(
    () => ledger.saveAccount({ name: 'Валюта', type: 'debit', balance: 1, currency: 'USD' }),
    'INVALID_CURRENCY',
    'saveAccount: валюта только RUB',
  );

  /* 2. Операции со счётом: расход, доход, перевод, удаление и откат */
  await resetEmptyCards();
  const a1 = (await ledger.saveAccount({ name: 'Карта', type: 'debit', balance: 10000 })).account;
  const a2 = (await ledger.saveAccount({ name: 'Копилка', type: 'savings', balance: 1000 }))
    .account;
  const exp = await ledger.saveTransaction({
    type: 'expense',
    amount: 1500,
    category: 'Продукты',
    merchant: 'Пятёрочка',
    note: 'Хлеб',
    date: '2026-12-25',
    account_id: a1.id,
    receipt_json: {
      qr_raw: 't=20261225',
      items: [{ name: 'Хлеб', price: 50 }],
      yadisk_path: '/receipts/1',
    },
  });
  eq(exp.ok, true, 'saveTransaction: расход создан');
  eq(exp.transaction.category, 'Продукты', 'расход: категория');
  eq(exp.transaction.receipt_json.qr_raw, 't=20261225', 'расход: receipt_json qr_raw');
  eq(exp.transaction.card_effect, null, 'расход со счёта: card_effect null');
  let state = await cardsLib.buildState();
  eq(state.accounts.find((a) => a.id === a1.id).balance, 8500, 'расход уменьшил баланс счёта');

  const inc = await ledger.saveTransaction({
    type: 'income',
    amount: 5000,
    category: 'Зарплата',
    date: '2026-12-25',
    account_id: a1.id,
  });
  state = await cardsLib.buildState();
  eq(state.accounts.find((a) => a.id === a1.id).balance, 13500, 'доход увеличил баланс счёта');

  const tr = await ledger.saveTransaction({
    type: 'transfer',
    amount: 2000,
    date: '2026-12-25',
    account_id: a1.id,
    to_account_id: a2.id,
  });
  state = await cardsLib.buildState();
  eq(state.accounts.find((a) => a.id === a1.id).balance, 11500, 'перевод списал с исходного счёта');
  eq(state.accounts.find((a) => a.id === a2.id).balance, 3000, 'перевод зачислил на целевой счёт');

  await rejectsCode(
    () => ledger.deleteAccount({ id: a1.id }),
    'ACCOUNT_IN_USE',
    'нельзя удалить счёт с операциями',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'expense',
        amount: 100,
        category: 'Продукты',
        account_id: a1.id,
        card_id: 1,
      }),
    'INVALID_SOURCE',
    'нельзя указать и карту, и счёт',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'expense',
        amount: 100,
        category: 'Неизвестно',
        account_id: a1.id,
      }),
    'INVALID_CATEGORY',
    'неизвестная категория расхода',
  );

  const delExp = await ledger.deleteTransaction({ id: exp.transaction.id, month: '2026-12' });
  eq(delExp.deleted, true, 'deleteTransaction: расход удалён');
  state = await cardsLib.buildState();
  eq(state.accounts.find((a) => a.id === a1.id).balance, 13000, 'удаление расхода вернуло деньги');
  await ledger.deleteTransaction({ id: inc.transaction.id });
  state = await cardsLib.buildState();
  eq(state.accounts.find((a) => a.id === a1.id).balance, 8000, 'удаление дохода списало сумму');
  await ledger.deleteTransaction({ id: tr.transaction.id });
  state = await cardsLib.buildState();
  eq(
    state.accounts.find((a) => a.id === a1.id).balance,
    10000,
    'удаление перевода вернуло исходный баланс',
  );
  eq(
    state.accounts.find((a) => a.id === a2.id).balance,
    1000,
    'удаление перевода вернуло целевой баланс',
  );
  const delAcc = await ledger.deleteAccount({ id: a2.id });
  eq(delAcc.deleted, true, 'счёт без операций удаляется');

  /* 3. Связка с кредитной картой: долг растёт и откатывается */
  await resetEmptyCards();
  const fixed = await cardsLib.saveCard({
    name: 'Фикс-карта',
    owner: 'me',
    type: 'fixed_cycle',
    statement_day: 10,
    due_day: 20,
    credit_limit: 100000,
    debt: 0,
  });
  const floatCard = await cardsLib.saveCard({
    name: 'Плавающая',
    owner: 'me',
    type: 'floating_grace',
    grace_days: 100,
    debt: 0,
  });
  const acc = (await ledger.saveAccount({ name: 'Дебет', type: 'debit', balance: 5000 })).account;

  const cardTx1 = await ledger.saveTransaction({
    type: 'expense',
    amount: 1000,
    category: 'Кафе и рестораны',
    merchant: 'Кафе',
    date: '2026-12-20',
    card_id: fixed.card.id,
  });
  let cardState = await cardsLib.buildState();
  let fixedNow = cardState.cards.find((c) => c.id === fixed.card.id);
  eq(fixedNow.current_amount, 1000, 'трата по fixed_cycle: current_amount');
  eq(fixedNow.debt, 1000, 'трата по fixed_cycle: долг вырос');
  ok(
    cardTx1.transaction.card_effect && cardTx1.transaction.card_effect.v === 1,
    'card_effect сохранён',
  );

  const cardTx2 = await ledger.saveTransaction({
    type: 'expense',
    amount: 2000,
    category: 'Транспорт',
    date: '2026-12-21',
    card_id: fixed.card.id,
  });
  cardState = await cardsLib.buildState();
  fixedNow = cardState.cards.find((c) => c.id === fixed.card.id);
  eq(fixedNow.debt, 3000, 'вторая трата: долг 3000');
  eq(cardState.accounts.find((a) => a.id === acc.id).balance, 5000, 'трата с карты не меняет счёт');

  // Удаляем первую трату, когда карта уже менялась: безопасный откат на сумму.
  await ledger.deleteTransaction({ id: cardTx1.transaction.id, month: '2026-12' });
  cardState = await cardsLib.buildState();
  fixedNow = cardState.cards.find((c) => c.id === fixed.card.id);
  eq(fixedNow.debt, 2000, 'удаление первой траты: долг 2000');
  eq(fixedNow.current_amount, 2000, 'удаление первой траты: current_amount 2000');
  await ledger.deleteTransaction({ id: cardTx2.transaction.id, month: '2026-12' });
  cardState = await cardsLib.buildState();
  fixedNow = cardState.cards.find((c) => c.id === fixed.card.id);
  eq(fixedNow.debt, 0, 'удаление всех трат: долг 0');
  eq(fixedNow.current_amount, 0, 'удаление всех трат: current_amount 0');

  // Одиночная трата по плавающей карте: точный откат снимка, включая дату.
  const beforeFloat = (await cardsLib.buildState()).cards.find((c) => c.id === floatCard.card.id);
  const floatTx = await ledger.saveTransaction({
    type: 'expense',
    amount: 5000,
    category: 'Маркетплейсы',
    date: '2026-12-22',
    card_id: floatCard.card.id,
  });
  cardState = await cardsLib.buildState();
  const afterFloat = cardState.cards.find((c) => c.id === floatCard.card.id);
  eq(afterFloat.debt, 5000, 'трата по плавающей карте: долг 5000');
  ok(afterFloat.due_date, 'трата по плавающей карте: дедлайн установлен');
  await ledger.deleteTransaction({ id: floatTx.transaction.id, month: '2026-12' });
  cardState = await cardsLib.buildState();
  const revertedFloat = cardState.cards.find((c) => c.id === floatCard.card.id);
  eq(revertedFloat.debt, beforeFloat.debt, 'откат плавающей карты: долг восстановлен');
  eq(revertedFloat.due_date, beforeFloat.due_date, 'откат плавающей карты: дедлайн восстановлен');

  /* 3b. Пополнение кредитной карты через income и перевод со счёта на карту */
  await resetEmptyCards();
  const payAcc = (await ledger.saveAccount({ name: 'Дебет', type: 'debit', balance: 10000 }))
    .account;
  const payFixed = (
    await cardsLib.saveCard({
      name: 'Фикс-кредитка',
      owner: 'me',
      type: 'fixed_cycle',
      statement_day: 10,
      due_day: 20,
      debt: 5000,
    })
  ).card;
  const payTranche = (
    await cardsLib.saveCard({
      name: 'Транши-кредитка',
      owner: 'me',
      type: 'tranche_grace',
      tranches: [
        { date: '2026-12-10', amount: 1000 },
        { date: '2027-01-10', amount: 2000 },
      ],
    })
  ).card;

  // income на карту: долг/выписка уменьшаются, счёт не меняется, card_effect сохраняется.
  const payIncome = await ledger.saveTransaction({
    type: 'income',
    amount: 2000,
    category: 'Переводы',
    merchant: 'Пополнение',
    date: '2026-12-25',
    card_id: payFixed.id,
  });
  eq(payIncome.ok, true, 'income на карту: создано');
  eq(payIncome.transaction.card_id, payFixed.id, 'income на карту: card_id сохранён');
  eq(payIncome.transaction.account_id, null, 'income на карту: account_id null');
  eq(
    payIncome.transaction.card_effect && payIncome.transaction.card_effect.kind,
    'repayment',
    'income на карту: card_effect.kind=repayment',
  );
  eq(payIncome.transaction.card_effect.amount, 2000, 'income на карту: сумма эффекта');
  let payState = await cardsLib.buildState();
  let payCardNow = payState.cards.find((c) => c.id === payFixed.id);
  eq(payCardNow.debt, 3000, 'income на карту: долг 3000');
  eq(payCardNow.statement_amount, 3000, 'income на карту: выписка уменьшена');
  eq(payState.accounts.find((a) => a.id === payAcc.id).balance, 10000, 'income на карту: счёт не меняется');

  // Удаление income на карту откатывает долг/выписку.
  await ledger.deleteTransaction({ id: payIncome.transaction.id, month: '2026-12' });
  payState = await cardsLib.buildState();
  payCardNow = payState.cards.find((c) => c.id === payFixed.id);
  eq(payCardNow.debt, 5000, 'удаление income на карту: долг восстановлен');
  eq(payCardNow.statement_amount, 5000, 'удаление income на карту: выписка восстановлена');

  // transfer со счёта на карту: списание счёта + погашение долга, откат обоих.
  const payTransfer = await ledger.saveTransaction({
    type: 'transfer',
    amount: 1000,
    date: '2026-12-25',
    account_id: payAcc.id,
    to_card_id: payFixed.id,
  });
  eq(payTransfer.ok, true, 'transfer на карту: создано');
  eq(payTransfer.transaction.to_card_id, payFixed.id, 'transfer на карту: to_card_id');
  eq(payTransfer.transaction.to_account_id, null, 'transfer на карту: to_account_id null');
  payState = await cardsLib.buildState();
  eq(payState.accounts.find((a) => a.id === payAcc.id).balance, 9000, 'transfer на карту: счёт -1000');
  eq(
    payState.cards.find((c) => c.id === payFixed.id).debt,
    4000,
    'transfer на карту: долг -1000',
  );

  await ledger.deleteTransaction({ id: payTransfer.transaction.id, month: '2026-12' });
  payState = await cardsLib.buildState();
  eq(payState.accounts.find((a) => a.id === payAcc.id).balance, 10000, 'откат transfer на карту: счёт');
  eq(
    payState.cards.find((c) => c.id === payFixed.id).debt,
    5000,
    'откат transfer на карту: долг',
  );

  // Траншевая карта: перевод закрывает ближайший транш, откат возвращает транши.
  const trancheTransfer = await ledger.saveTransaction({
    type: 'transfer',
    amount: 1200,
    date: '2026-12-25',
    account_id: payAcc.id,
    to_card_id: payTranche.id,
  });
  payState = await cardsLib.buildState();
  let trancheNow = payState.cards.find((c) => c.id === payTranche.id);
  eq(trancheNow.debt, 1800, 'transfer на траншевую карту: долг 1800');
  eq(trancheNow.tranches.length, 1, 'transfer на траншевую карту: первый транш закрыт');
  eq(trancheNow.tranches[0].date, '2027-01-10', 'transfer на траншевую карту: остался дальний транш');
  eq(trancheNow.tranches[0].amount, 1800, 'transfer на траншевую карту: остаток транша 1800');
  eq(payState.accounts.find((a) => a.id === payAcc.id).balance, 8800, 'transfer на траншевую карту: счёт 8800');
  await ledger.deleteTransaction({ id: trancheTransfer.transaction.id, month: '2026-12' });
  payState = await cardsLib.buildState();
  trancheNow = payState.cards.find((c) => c.id === payTranche.id);
  eq(trancheNow.debt, 3000, 'откат transfer на траншевую карту: долг 3000');
  eq(trancheNow.tranches.length, 2, 'откат transfer на траншевую карту: транши восстановлены');
  eq(trancheNow.tranches[0].amount, 1000, 'откат: первый транш 1000');
  eq(payState.accounts.find((a) => a.id === payAcc.id).balance, 10000, 'откат transfer на траншевую карту: счёт 10000');

  // Валидация источников/получателей.
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'income',
        amount: 100,
        category: 'Переводы',
        date: '2026-12-25',
        account_id: payAcc.id,
        card_id: payFixed.id,
      }),
    'INVALID_SOURCE',
    'income: нельзя одновременно счёт и карту',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'income',
        amount: 100,
        category: 'Переводы',
        date: '2026-12-25',
      }),
    'INVALID_SOURCE',
    'income: нужен счёт или карта',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        account_id: payAcc.id,
        to_account_id: payAcc.id,
        to_card_id: payFixed.id,
      }),
    'INVALID_SOURCE',
    'transfer: нельзя два получателя',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        account_id: payAcc.id,
        card_id: payFixed.id,
        to_account_id: payAcc.id,
      }),
    'INVALID_SOURCE',
    'transfer: card_id как источник запрещён',
  );

  // Аналитика: transfer не попадает в income/expense и не задваивает итоги.
  await resetEmptyCards();
  const anAcc = (await ledger.saveAccount({ name: 'Счёт', type: 'debit', balance: 10000 })).account;
  const anCard = (
    await cardsLib.saveCard({
      name: 'Карта',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 2000,
    })
  ).card;
  await ledger.saveTransaction({
    type: 'expense',
    amount: 300,
    category: 'Продукты',
    date: '2026-12-25',
    account_id: anAcc.id,
  });
  await ledger.saveTransaction({
    type: 'transfer',
    amount: 500,
    date: '2026-12-25',
    account_id: anAcc.id,
    to_card_id: anCard.id,
  });
  const anMonth = await ledger.getTransactionsMonth({ month: '2026-12' });
  eq(anMonth.transactions.length, 2, 'аналитика: обе операции в ленте');
  eq(anMonth.summary.income, 0, 'аналитика: transfer не доход');
  eq(anMonth.summary.expense, 300, 'аналитика: transfer не расход');
  eq(anMonth.summary.count, 1, 'аналитика: transfer не считается в count');
  eq(
    anMonth.summary.expense_by_category.length,
    1,
    'аналитика: только расходная категория',
  );

    /* 3c. Бэкап/восстановление операции transfer на кредитную карту */
  await resetEmptyCards();
  const bkAcc = (await ledger.saveAccount({ name: 'Бэкап-счёт', type: 'debit', balance: 4000 }))
    .account;
  const bkCard = (
    await cardsLib.saveCard({
      name: 'Бэкап-карта',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 2000,
    })
  ).card;
  const bkTx = await ledger.saveTransaction({
    type: 'transfer',
    amount: 500,
    date: '2026-12-25',
    account_id: bkAcc.id,
    to_card_id: bkCard.id,
  });
  const bkBackup = await cardsLib.buildBackup();
  ok(
    bkBackup.transactions.some(
      (t) => t.id === bkTx.transaction.id && t.to_card_id === bkCard.id,
    ),
    'backup: transfer на карту сохраняет to_card_id',
  );
  ok(
    bkBackup.transactions.some(
      (t) => t.id === bkTx.transaction.id && t.card_effect && t.card_effect.kind === 'repayment',
    ),
    'backup: card_effect.kind=repayment сохраняется',
  );
  await resetEmptyCards();
  await cardsLib.restoreBackup(bkBackup);
  let bkState = await cardsLib.buildState();
  eq(bkState.accounts.find((a) => a.id === bkAcc.id).balance, 3500, 'restore: баланс счёта 3500');
  eq(bkState.cards.find((c) => c.id === bkCard.id).debt, 1500, 'restore: долг карты 1500');
  const bkRestoredTx = (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.find(
    (t) => t.id === bkTx.transaction.id,
  );
  eq(bkRestoredTx.to_card_id, bkCard.id, 'restore: to_card_id восстановлен');
  eq(bkRestoredTx.card_effect.kind, 'repayment', 'restore: kind=repayment восстановлен');
  await ledger.deleteTransaction({ id: bkTx.transaction.id, month: '2026-12' });
  bkState = await cardsLib.buildState();
  eq(bkState.accounts.find((a) => a.id === bkAcc.id).balance, 4000, 'restore+delete: счёт 4000');
  eq(bkState.cards.find((c) => c.id === bkCard.id).debt, 2000, 'restore+delete: долг 2000');

    /* 4. Помесячное шардирование, индекс и ленивая загрузка */
  await resetEmptyCards();
  const shAcc = (await ledger.saveAccount({ name: 'Основной', type: 'debit', balance: 100000 }))
    .account;
  for (const date of ['2026-12-05', '2026-12-10', '2026-11-15', '2026-01-20']) {
    await ledger.saveTransaction({
      type: 'expense',
      amount: 100,
      category: 'Продукты',
      date,
      account_id: shAcc.id,
    });
  }
  const dump = kv._dump();
  ok(Array.isArray(dump['cardminder:tx:2026-12']), 'есть шард cardminder:tx:2026-12');
  ok(Array.isArray(dump['cardminder:tx:2026-11']), 'есть шард cardminder:tx:2026-11');
  ok(Array.isArray(dump['cardminder:tx:2026-01']), 'есть шард cardminder:tx:2026-01');
  ok(!('cardminder:transactions' in dump), 'единого ключа операций нет');
  eq(
    dump['cardminder:tx_months'].join(','),
    '2026-12,2026-11,2026-01',
    'индекс месяцев отсортирован',
  );
  const stateShards = await cardsLib.buildState();
  eq(stateShards.transactions.length, 3, 'buildState грузит только текущий и предыдущий месяц');
  ok(
    !stateShards.transactions.some((t) => t.date === '2026-01-20'),
    'старый месяц не грузится при старте',
  );
  const jan = await ledger.getTransactionsMonth({ month: '2026-01' });
  eq(jan.month, '2026-01', 'getTransactionsMonth: месяц');
  eq(jan.transactions.length, 1, 'getTransactionsMonth: исторический месяц');
  eq(jan.summary.expense, 100, 'getTransactionsMonth: сводка');
  eq(jan.months.length, 3, 'getTransactionsMonth: список месяцев');
  await rejectsCode(
    () => ledger.getTransactionsMonth({ month: '2026-13' }),
    'INVALID_MONTH',
    'некорректный месяц',
  );
  const summary = money.summarizeTransactions(await store.getAllTransactions());
  eq(summary.income, 0, 'сводка: доходов 0');
  eq(summary.expense, 400, 'сводка: расходов 400');
  eq(summary.expense_by_category[0].category, 'Продукты', 'сводка: категория Продукты');

  /* 5. Полный бэкап со всеми шардами, восстановление и старый бэкап */
  const backup = await cardsLib.buildBackup();
  eq(Array.isArray(backup.accounts), true, 'backup: accounts массив');
  eq(backup.accounts.length, 1, 'backup: 1 счёт');
  eq(backup.transactions.length, 4, 'backup: все 4 операции за все месяцы');
  ok(
    backup.transactions.some((t) => t.date === '2026-01-20'),
    'backup: включает старый шард',
  );
  await resetEmptyCards();
  const restored = await cardsLib.restoreBackup(backup);
  eq(restored.accounts, 1, 'restoreBackup: счёт восстановлен');
  eq(restored.transactions, 4, 'restoreBackup: операции восстановлены');
  const restoredDump = kv._dump();
  eq(
    restoredDump['cardminder:tx_months'].join(','),
    '2026-12,2026-11,2026-01',
    'restoreBackup: индекс месяцев',
  );
  ok(
    Array.isArray(restoredDump['cardminder:tx:2026-01']),
    'restoreBackup: старый шард восстановлен',
  );
  const restoredJan = await ledger.getTransactionsMonth({ month: '2026-01' });
  eq(restoredJan.transactions.length, 1, 'restoreBackup: getTransactionsMonth читает старый шард');

  const oldBackup = JSON.parse(JSON.stringify(backup));
  delete oldBackup.accounts;
  delete oldBackup.transactions;
  await resetEmptyCards();
  const restoredOld = await cardsLib.restoreBackup(oldBackup);
  eq(restoredOld.accounts, 0, 'старый бэкап: accounts пуст');
  eq(restoredOld.transactions, 0, 'старый бэкап: transactions пуст');
  const afterOldDump = kv._dump();
  eq(afterOldDump['cardminder:tx_months'].length, 0, 'старый бэкап: индекс месяцев пуст');
  ok(!('cardminder:tx:2026-12' in afterOldDump), 'старый бэкап: старые шарды удалены');

  /* 6. Основной накопительный счёт влияет на savings и кассовый разрыв */
  await resetEmptyCards();
  await cardsLib.saveCard({
    name: 'Карта с долгом',
    owner: 'me',
    type: 'floating_grace',
    grace_days: 100,
    debt: 50000,
    due_date: '2026-12-27',
  });
  const beforeSav = await cardsLib.buildState();
  eq(beforeSav.savings.amount, 50000, 'без счёта: savings считается по долгу');
  const savAcc = await ledger.saveAccount({
    name: 'Накопительный',
    type: 'savings',
    balance: 120000,
    is_primary_savings: true,
  });
  const afterSav = await cardsLib.buildState();
  eq(afterSav.savings.balance, 120000, 'основной счёт: savings.balance');
  eq(afterSav.savings.amount, 120000, 'основной счёт: savings.amount');
  eq(afterSav.primary_savings_account_id, savAcc.account.id, 'state: id основного счёта');
  eq(
    afterSav.accounts.find((a) => a.id === savAcc.account.id).type_label,
    'Накопительный счёт',
    'state: type_label',
  );
  eq(afterSav.settings.savings_override, null, 'настройка savings_override не перезаписывается');
  ok(
    afterSav.cash_gap_forecast.income > beforeSav.cash_gap_forecast.income,
    'кассовый разрыв учитывает баланс основного счёта',
  );

  /* 7. Уникальность id и миграция старого единого ключа операций в шарды */
  const uniqueIds = new Set(backup.transactions.map((t) => t.id));
  eq(uniqueIds.size, backup.transactions.length, 'id операций уникальны');

  await resetEmptyCards();
  await kv.set('cardminder:transactions', [
    {
      id: 'legacy-1',
      type: 'expense',
      amount: 250,
      currency: 'RUB',
      category: 'Продукты',
      merchant: 'Старый ключ',
      note: '',
      date: '2026-10-10',
      account_id: 1,
      card_id: null,
      receipt_json: null,
      created_at: '2026-10-10T10:00:00.000Z',
    },
  ]);
  await kv.delete('cardminder:tx_months');
  const migratedMonths = await store.getTransactionMonths();
  eq(migratedMonths.join(','), '2026-10', 'legacy transactions: индекс после миграции');
  const migratedDump = kv._dump();
  ok(
    Array.isArray(migratedDump['cardminder:tx:2026-10']),
    'legacy transactions: создан шард 2026-10',
  );
  ok(!('cardminder:transactions' in migratedDump), 'legacy transactions: старый ключ удалён');
  eq(
    (await store.getTransactionsMonth('2026-10')).length,
    1,
    'legacy transactions: операция доступна из шарда',
  );

  /* 8. Ошибка импорта откатывает и счета, и операции */
  await resetEmptyCards();
  const accA = (await ledger.saveAccount({ name: 'Счёт A', type: 'debit', balance: 1000 })).account;
  await ledger.saveTransaction({
    type: 'expense',
    amount: 100,
    category: 'Продукты',
    date: '2026-12-25',
    account_id: accA.id,
  });
  const beforeRollback = {
    accounts: await store.getAccounts(),
    transactions: await store.getAllTransactions(),
  };
  const badRestore = {
    ...backup,
    accounts: [{ id: 1, name: 'Подменённый', type: 'debit', balance: 999999, currency: 'RUB' }],
    transactions: [],
    history: [{ id: 'h1', created_at: '2026-12-25T10:00:00.000Z', amount: 1 }],
  };
  failNext('compareAndSwap', (key) => String(key).startsWith('cardminder:history:'));
  await rejectsCode(
    () => cardsLib.restoreBackup(badRestore),
    'RESTORE_FAILED',
    'restoreBackup с ошибкой откатывает счета и операции',
  );
  const afterRollback = {
    accounts: await store.getAccounts(),
    transactions: await store.getAllTransactions(),
  };
  eq(
    JSON.stringify(afterRollback.accounts),
    JSON.stringify(beforeRollback.accounts),
    'rollback restoreBackup: счета восстановлены',
  );
  eq(
    JSON.stringify(afterRollback.transactions),
    JSON.stringify(beforeRollback.transactions),
    'rollback restoreBackup: операции восстановлены',
  );

  console.log(`ALL MONEY TESTS PASSED (${checks} assertions)`);
} finally {
  Date.now = REAL_NOW;
}

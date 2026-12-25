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

  /* 3d. Перевод с кредитной карты на накопительный счёт (грейс-вывод) */
  await resetEmptyCards();
  const nsAcc = (
    await ledger.saveAccount({
      name: 'Накопительный',
      type: 'savings',
      balance: 10000,
      is_primary_savings: true,
    })
  ).account;
  const nsCard = (
    await cardsLib.saveCard({
      name: 'Т-Банк Кредитка',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 1000,
      due_date: '2027-01-15',
      cash_allowance: {
        monthly_limit: 50000,
        reset_type: 'calendar',
        allowed_channels: 'both',
      },
    })
  ).card;
  const nsTx = await ledger.saveTransaction({
    type: 'transfer',
    amount: 5000,
    date: '2026-12-25',
    from_card_id: nsCard.id,
    to_account_id: nsAcc.id,
  });
  eq(nsTx.transaction.from_card_id, nsCard.id, 'transfer с карты: from_card_id');
  eq(nsTx.transaction.account_id, null, 'transfer с карты: account_id null');
  eq(nsTx.transaction.card_effect, null, 'transfer с карты: card_effect получателя null');
  ok(
    nsTx.transaction.from_card_effect && nsTx.transaction.from_card_effect.v === 1,
    'transfer с карты: from_card_effect сохранён',
  );
  let nsState = await cardsLib.buildState();
  let nsCardNow = nsState.cards.find((c) => c.id === nsCard.id);
  eq(nsCardNow.debt, 6000, 'transfer с карты: долг вырос до 6000');
  eq(nsCardNow.cash_allowance_used, 5000, 'transfer с карты: лимит вывода израсходован на 5000');
  eq(nsCardNow.cash_allowance_remaining, 45000, 'transfer с карты: остаток лимита 45000');
  eq(nsCardNow.due_date, '2027-04-04', 'transfer с карты: дедлайн по дате операции');
  eq(
    nsState.accounts.find((a) => a.id === nsAcc.id).balance,
    15000,
    'transfer с карты: накопительный счёт вырос до 15000',
  );
  const nsMonth = await ledger.getTransactionsMonth({ month: '2026-12' });
  const nsSummary = money.summarizeTransactions(nsMonth.transactions);
  eq(nsSummary.income, 0, 'transfer с карты: не доход в аналитике');
  eq(nsSummary.expense, 0, 'transfer с карты: не расход в аналитике');
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        from_card_id: nsCard.id,
        to_card_id: nsCard.id,
      }),
    'INVALID_SOURCE',
    'transfer с карты на ту же карту запрещён',
  );
  await rejectsCode(
    () =>
      ledger.saveTransaction({
        type: 'transfer',
        amount: 100,
        date: '2026-12-25',
        account_id: nsAcc.id,
        from_card_id: nsCard.id,
        to_account_id: nsAcc.id,
      }),
    'INVALID_SOURCE',
    'transfer: нельзя указать и счёт, и карту списания',
  );
  await ledger.deleteTransaction({ id: nsTx.transaction.id, month: '2026-12' });
  nsState = await cardsLib.buildState();
  nsCardNow = nsState.cards.find((c) => c.id === nsCard.id);
  eq(nsCardNow.debt, 1000, 'откат transfer с карты: долг 1000');
  eq(nsCardNow.cash_allowance_used, 0, 'откат transfer с карты: лимит вывода 0');
  eq(nsCardNow.due_date, '2027-01-15', 'откат transfer с карты: дедлайн восстановлен');
  eq(
    nsState.accounts.find((a) => a.id === nsAcc.id).balance,
    10000,
    'откат transfer с карты: счёт 10000',
  );

  /* 3e. Редактирование операции: смена суммы/счёта/карты, шарда и сохранение чека */
  await resetEmptyCards();
  const eAcc = (await ledger.saveAccount({ name: 'Дебет', type: 'debit', balance: 10000 })).account;
  const eCard = (
    await cardsLib.saveCard({
      name: 'Кредитка для правки',
      owner: 'me',
      type: 'fixed_cycle',
      statement_day: 10,
      due_day: 20,
      debt: 5000,
    })
  ).card;
  const eReceipt = {
    qr_raw: 't=20261225T1200&s=1500.00&fn=123&fd=456&fp=789&n=1',
    items: [{ name: 'Хлеб', price: 50, quantity: 1, sum: 50 }],
    yadisk_path: 'app:/receipts/2026-12/e1.jpg',
    merchant: 'Пятёрочка',
  };
  const editOrig = await ledger.saveTransaction({
    type: 'expense',
    amount: 1500,
    category: 'Продукты',
    merchant: 'Пятёрочка',
    date: '2026-12-25',
    account_id: eAcc.id,
    receipt_json: eReceipt,
  });
  const editId = editOrig.transaction.id;
  const editCreatedAt = editOrig.transaction.created_at;
  eq(
    editOrig.transaction.receipt_json.yadisk_path,
    'app:/receipts/2026-12/e1.jpg',
    'редактирование: исходный чек сохранён',
  );
  let eState = await cardsLib.buildState();
  eq(
    eState.accounts.find((a) => a.id === eAcc.id).balance,
    8500,
    'редактирование: исходный расход списал 1500',
  );

  const editSameMonth = await ledger.saveTransaction({
    id: editId,
    month: '2026-12',
    type: 'expense',
    amount: 2000,
    category: 'Кафе и рестораны',
    date: '2026-12-25',
    account_id: eAcc.id,
  });
  eq(editSameMonth.ok, true, 'редактирование: ok');
  eq(editSameMonth.edited, true, 'редактирование: edited=true');
  eq(editSameMonth.transaction.id, editId, 'редактирование: id сохранён');
  eq(editSameMonth.transaction.amount, 2000, 'редактирование: новая сумма 2000');
  eq(
    editSameMonth.transaction.category,
    'Кафе и рестораны',
    'редактирование: новая категория',
  );
  eq(
    editSameMonth.transaction.merchant,
    'Пятёрочка',
    'редактирование: магазин сохранён из старой версии',
  );
  eq(editSameMonth.transaction.created_at, editCreatedAt, 'редактирование: created_at сохранён');
  eq(
    editSameMonth.transaction.receipt_json.qr_raw,
    eReceipt.qr_raw,
    'редактирование: receipt_json.qr_raw сохранён без повторной передачи',
  );
  eq(
    editSameMonth.transaction.receipt_json.items.length,
    1,
    'редактирование: позиции чека сохранены',
  );
  eq(
    editSameMonth.transaction.receipt_json.yadisk_path,
    eReceipt.yadisk_path,
    'редактирование: yadisk_path сохранён',
  );
  eState = await cardsLib.buildState();
  eq(
    eState.accounts.find((a) => a.id === eAcc.id).balance,
    8000,
    'редактирование: счёт пересчитан на 2000 (8000)',
  );
  eq(
    (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.filter(
      (t) => t.id === editId,
    ).length,
    1,
    'редактирование: в месяце ровно одна запись',
  );

  const editMove = await ledger.saveTransaction({
    id: editId,
    month: '2026-12',
    type: 'expense',
    amount: 1200,
    category: 'Маркетплейсы',
    date: '2027-01-10',
    card_id: eCard.id,
  });
  eq(editMove.month, '2027-01', 'редактирование: перенос в шард 2027-01');
  eq(editMove.transaction.card_id, eCard.id, 'редактирование: новый источник — карта');
  eq(editMove.transaction.account_id, null, 'редактирование: старый счёт очищен');
  eq(
    editMove.transaction.receipt_json.yadisk_path,
    eReceipt.yadisk_path,
    'редактирование: чек сохранён при смене месяца и карты',
  );
  eq(
    editMove.transaction.receipt_json.items.length,
    1,
    'редактирование: товары чека сохранены при переносе',
  );
  eState = await cardsLib.buildState();
  eq(
    eState.accounts.find((a) => a.id === eAcc.id).balance,
    10000,
    'редактирование: старый эффект счёта откатан (10000)',
  );
  eq(
    eState.cards.find((c) => c.id === eCard.id).debt,
    6200,
    'редактирование: новый расход по карте увеличил долг до 6200',
  );
  const decIds = (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.map(
    (t) => t.id,
  );
  ok(!decIds.includes(editId), 'редактирование: старой записи в декабре нет');
  const janIds = (await ledger.getTransactionsMonth({ month: '2027-01' })).transactions.map(
    (t) => t.id,
  );
  ok(janIds.includes(editId), 'редактирование: новая запись в январе');

  // Компенсирующий откат при сбое записи нового шарда.
  const failOrig = await ledger.saveTransaction({
    type: 'expense',
    amount: 700,
    category: 'Прочее',
    merchant: 'Сбой',
    date: '2026-12-25',
    account_id: eAcc.id,
    receipt_json: eReceipt,
  });
  eState = await cardsLib.buildState();
  eq(
    eState.accounts.find((a) => a.id === eAcc.id).balance,
    9300,
    'правка при сбое: исходный расход 700 списан (9300)',
  );
  failNext('compareAndSwap', (key) => key === 'cardminder:tx:2026-12');
  let editError = null;
  try {
    await ledger.saveTransaction({
      id: failOrig.transaction.id,
      month: '2026-12',
      type: 'expense',
      amount: 900,
      category: 'Прочее',
      date: '2026-12-25',
      account_id: eAcc.id,
    });
  } catch (err) {
    editError = err;
  }
  ok(editError, 'правка при сбое: ошибка проброшена');
  eState = await cardsLib.buildState();
  eq(
    eState.accounts.find((a) => a.id === eAcc.id).balance,
    9300,
    'правка при сбое: баланс счёта восстановлен (9300)',
  );
  const failRow = (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.find(
    (t) => t.id === failOrig.transaction.id,
  );
  ok(failRow, 'правка при сбое: старая операция на месте');
  eq(failRow.amount, 700, 'правка при сбое: сумма старой версии 700');
  eq(
    failRow.receipt_json.yadisk_path,
    eReceipt.yadisk_path,
    'правка при сбое: чек старой версии сохранён',
  );
  await ledger.deleteTransaction({ id: editId, month: '2027-01' });
  await ledger.deleteTransaction({ id: failOrig.transaction.id, month: '2026-12' });

  /* 3f. Синхронизация payCard: счёт → transfer, извне → income, без дублей */
  await resetEmptyCards();
  const syncAcc = (
    await ledger.saveAccount({
      name: 'Копилка',
      type: 'savings',
      balance: 100000,
      is_primary_savings: true,
    })
  ).account;
  const syncCard = (
    await cardsLib.saveCard({
      name: 'Кредитка синхро',
      owner: 'me',
      type: 'fixed_cycle',
      statement_day: 10,
      due_day: 20,
      debt: 10000,
    })
  ).card;
  const payAccRes = await cardsLib.payCard({
    id: syncCard.id,
    mode: 'partial',
    amount: 3000,
    account_id: syncAcc.id,
  });
  eq(payAccRes.paid, 3000, 'payCard со счёта: paid 3000');
  eq(payAccRes.card.debt, 7000, 'payCard со счёта: долг 7000');
  eq(payAccRes.transaction.type, 'transfer', 'payCard со счёта: создан transfer');
  eq(payAccRes.transaction.account_id, syncAcc.id, 'payCard со счёта: account_id');
  eq(payAccRes.transaction.to_card_id, syncCard.id, 'payCard со счёта: to_card_id');
  eq(
    payAccRes.transaction.card_effect && payAccRes.transaction.card_effect.kind,
    'repayment',
    'payCard со счёта: card_effect.kind=repayment',
  );
  eq(payAccRes.history_entry.transaction_id, payAccRes.transaction.id, 'payCard: история связана с операцией');
  let syncState = await cardsLib.buildState();
  eq(
    syncState.accounts.find((a) => a.id === syncAcc.id).balance,
    97000,
    'payCard со счёта: счёт списан до 97000',
  );
  let syncMonth = (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions;
  eq(syncMonth.length, 1, 'payCard со счёта: ровно одна запись в ленте');
  eq(syncMonth[0].id, payAccRes.transaction.id, 'payCard со счёта: запись совпадает');
  await ledger.deleteTransaction({ id: payAccRes.transaction.id, month: payAccRes.month });
  syncState = await cardsLib.buildState();
  eq(
    syncState.accounts.find((a) => a.id === syncAcc.id).balance,
    100000,
    'удаление payCard-transfer: счёт восстановлен',
  );
  eq(
    syncState.cards.find((c) => c.id === syncCard.id).debt,
    10000,
    'удаление payCard-transfer: долг восстановлен',
  );
  eq(
    (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.length,
    0,
    'удаление payCard-transfer: лента пуста',
  );

  const payExt = await cardsLib.payCard({ id: syncCard.id, mode: 'partial', amount: 1000 });
  eq(payExt.transaction.type, 'income', 'payCard извне: создан income');
  eq(payExt.transaction.card_id, syncCard.id, 'payCard извне: card_id');
  eq(payExt.transaction.account_id, null, 'payCard извне: account_id null');
  eq(
    payExt.transaction.card_effect && payExt.transaction.card_effect.kind,
    'repayment',
    'payCard извне: card_effect.kind=repayment',
  );
  syncState = await cardsLib.buildState();
  eq(
    syncState.cards.find((c) => c.id === syncCard.id).debt,
    9000,
    'payCard извне: долг 9000',
  );
  eq(
    syncState.accounts.find((a) => a.id === syncAcc.id).balance,
    100000,
    'payCard извне: счёт не меняется',
  );
  eq(
    (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.length,
    1,
    'payCard извне: одна запись без дублей',
  );
  await ledger.deleteTransaction({ id: payExt.transaction.id, month: payExt.month });
  syncState = await cardsLib.buildState();
  eq(
    syncState.cards.find((c) => c.id === syncCard.id).debt,
    10000,
    'удаление payCard-income: долг восстановлен',
  );
  eq(
    (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.length,
    0,
    'удаление payCard-income: лента пуста',
  );

  /* 3g. Синхронизация addSpending: автоматический expense и откат */
  await resetEmptyCards();
  const spendCard = (
    await cardsLib.saveCard({
      name: 'Карта трат',
      owner: 'me',
      type: 'fixed_cycle',
      statement_day: 10,
      due_day: 20,
      debt: 1000,
    })
  ).card;
  const spendRes = await cardsLib.addSpending({
    id: spendCard.id,
    amount: 500,
    spend_date: '2026-12-25',
    category: 'Продукты',
  });
  eq(spendRes.card.debt, 1500, 'addSpending: долг 1500');
  eq(spendRes.transaction.type, 'expense', 'addSpending: создан expense');
  eq(spendRes.transaction.card_id, spendCard.id, 'addSpending: card_id');
  eq(spendRes.transaction.amount, 500, 'addSpending: сумма 500');
  eq(spendRes.transaction.date, '2026-12-25', 'addSpending: дата операции');
  eq(spendRes.transaction.category, 'Продукты', 'addSpending: выбранная категория');
  ok(spendRes.transaction.card_effect, 'addSpending: card_effect сохранён');
  let spMonth = (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions;
  eq(spMonth.length, 1, 'addSpending: одна запись в ленте (без дублей)');
  await ledger.deleteTransaction({ id: spendRes.transaction.id, month: spendRes.month });
  let spState = await cardsLib.buildState();
  eq(
    spState.cards.find((c) => c.id === spendCard.id).debt,
    1000,
    'удаление addSpending-expense: долг восстановлен',
  );
  eq(
    (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.length,
    0,
    'удаление addSpending-expense: лента пуста',
  );
  const spendDefault = await cardsLib.addSpending({
    id: spendCard.id,
    amount: 100,
    spend_date: '2026-12-25',
  });
  eq(spendDefault.transaction.category, 'Прочее', 'addSpending: категория по умолчанию Прочее');
  await rejectsCode(
    () => cardsLib.addSpending({ id: spendCard.id, amount: 100, category: 'Неизвестно' }),
    'INVALID_CATEGORY',
    'addSpending: неизвестная категория отклонена',
  );
  spState = await cardsLib.buildState();
  eq(
    spState.cards.find((c) => c.id === spendCard.id).debt,
    1100,
    'addSpending: ошибка категории не изменила долг',
  );
  eq(
    (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.length,
    1,
    'addSpending: ошибка категории не создала запись',
  );
  await ledger.deleteTransaction({ id: spendDefault.transaction.id, month: spendDefault.month });

  /* 3h. Бэкап/восстановление transfer с карты и старых записей */
  await resetEmptyCards();
  const bAcc = (
    await ledger.saveAccount({ name: 'НС-бэкап', type: 'savings', balance: 20000 })
  ).account;
  const bCard = (
    await cardsLib.saveCard({
      name: 'Кредитка-бэкап',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 2000,
      cash_allowance: { monthly_limit: 50000, reset_type: 'calendar', allowed_channels: 'both' },
    })
  ).card;
  const bTx = await ledger.saveTransaction({
    type: 'transfer',
    amount: 1500,
    date: '2026-12-25',
    from_card_id: bCard.id,
    to_account_id: bAcc.id,
  });
  const bBackup = await cardsLib.buildBackup();
  const bBackupTx = bBackup.transactions.find((t) => t.id === bTx.transaction.id);
  eq(bBackupTx.from_card_id, bCard.id, 'бэкап: from_card_id сохранён');
  ok(
    bBackupTx.from_card_effect && bBackupTx.from_card_effect.v === 1,
    'бэкап: from_card_effect сохранён',
  );
  await resetEmptyCards();
  await cardsLib.restoreBackup(bBackup);
  let bState = await cardsLib.buildState();
  eq(
    bState.accounts.find((a) => a.id === bAcc.id).balance,
    21500,
    'restore: баланс НС 21500',
  );
  const bCardState = bState.cards.find((c) => c.id === bCard.id);
  eq(bCardState.debt, 3500, 'restore: долг карты 3500');
  eq(bCardState.cash_allowance_used, 1500, 'restore: лимит вывода 1500');
  const bRestoredTx = (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.find(
    (t) => t.id === bTx.transaction.id,
  );
  eq(bRestoredTx.from_card_id, bCard.id, 'restore: from_card_id восстановлен');
  eq(bRestoredTx.to_account_id, bAcc.id, 'restore: to_account_id восстановлен');
  eq(bRestoredTx.from_card_effect.kind, undefined, 'restore: from_card_effect — расход');
  eq(bRestoredTx.from_card_effect.card_type, 'floating_grace', 'restore: тип карты в эффекте');
  await ledger.deleteTransaction({ id: bTx.transaction.id, month: '2026-12' });
  bState = await cardsLib.buildState();
  eq(
    bState.accounts.find((a) => a.id === bAcc.id).balance,
    20000,
    'restore+delete: счёт 20000',
  );
  eq(
    bState.cards.find((c) => c.id === bCard.id).debt,
    2000,
    'restore+delete: долг карты 2000',
  );

  // Старый бэкап без from_card_id/from_card_effect по-прежнему читается.
  const legacyBackup = JSON.parse(JSON.stringify(bBackup));
  legacyBackup.transactions = [
    {
      id: 'legacy-expense-1',
      type: 'expense',
      amount: 100,
      currency: 'RUB',
      category: 'Прочее',
      merchant: 'Старая запись',
      note: '',
      date: '2026-12-20',
      account_id: bAcc.id,
      card_id: null,
      to_account_id: null,
      to_card_id: null,
      receipt_json: null,
      created_at: '2026-12-20T10:00:00.000Z',
      updated_at: '2026-12-20T10:00:00.000Z',
    },
  ];
  await cardsLib.restoreBackup(legacyBackup);
  const legacyTx = (await ledger.getTransactionsMonth({ month: '2026-12' })).transactions.find(
    (t) => t.id === 'legacy-expense-1',
  );
  ok(legacyTx, 'старый бэкап: операция восстановлена');
  eq(legacyTx.from_card_id, null, 'старый бэкап: from_card_id=null');
  eq(legacyTx.from_card_effect, null, 'старый бэкап: from_card_effect=null');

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

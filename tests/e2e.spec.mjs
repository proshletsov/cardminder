// Лёгкий E2E smoke-тест CardMinder PWA (Chromium, мобильный вьюпорт 390x844).
// Проверяет: загрузку без ошибок, создание сейфа, добавление карты,
// регистрацию Service Worker и перезагрузку в offline.
// Запуск: npm run test:e2e (собирает dist-pwa и поднимает локальный сервер).

import { test, expect } from '@playwright/test';
import { addMonthsClamped } from '../webapp/src/constants.js';

const PASSPHRASE = 'test-passphrase-123';

test('PWA: загрузка → сейф → карта → SW offline', async ({ page, context }) => {
  const consoleErrors = [];
  const pageErrors = [];
  const telegramRequests = [];
  page.on('console', function (msg) {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  page.on('request', function (req) {
    if (req.url().indexOf('telegram.org') >= 0) telegramRequests.push(req.url());
  });
  // Офлайн-сценарий: внешний telegram-web-app.js недоступен.
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });

  // 1. Загрузка: экран создания сейфа.
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[data-action="vault-create"]')).toBeVisible();

  // 2. Создание зашифрованного сейфа.
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');

  // Онбординг после создания — закрываем.
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // 3. Вкладка «Платежи» с кнопкой добавления карты.
  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 15000 });

  // 4. Добавление карты (пустой шаблон → floating_grace).
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Тестовая карта');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('body')).toContainText('Тестовая карта', { timeout: 15000 });

  // Вкладка «Бэкап»: блок «Уведомления в Telegram» доступен без токенов/Chat ID.
  await page.click('[data-tab="backup"]');
  await expect(page.locator('#tg-notify-toggle')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('body')).toContainText('Уведомления в Telegram');
  await page.click('[data-tab="payments"]');

  // 5. Service Worker: готов и управляет страницей после перезагрузки.
  await page.evaluate(function () {
    return navigator.serviceWorker.ready;
  });
  await page.reload({ waitUntil: 'load' });
  const controlled = await page.evaluate(function () {
    return Boolean(navigator.serviceWorker.controller);
  });
  expect(controlled).toBe(true);

  // 6. Offline: страница должна подняться из кэша SW.
  // Быстрый вход (indexeddb-key) разблокирует сейф автоматически,
  // поэтому офлайн-запуск приводит сразу к списку платежей с нашей картой.
  await context.setOffline(true);
  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('.card-name', { hasText: 'Тестовая карта' })).toBeVisible({
    timeout: 20000,
  });
  await context.setOffline(false);

  // 6b. PWA с экрана «Домой» не тянула внешний telegram-web-app.js (до Telegram Desktop шага).
  expect(telegramRequests).toEqual([]);

  // 6c. Telegram Desktop + повторный переход с длинным #tgWebAppData:
  // SW не должен отдавать ERR_FAILED (даже если navigation fetch падает),
  // а на tdesktop SW обязан сняться (unregister).
  const longTgData =
    '#tgWebAppData=' +
    encodeURIComponent(
      'user=' +
        encodeURIComponent(JSON.stringify({ id: 777, first_name: 'Desktop' })) +
        '&auth_date=1&hash=' +
        'a'.repeat(64),
    ) +
    '&tgWebAppPlatform=tdesktop&tgWebAppVersion=8.0';
  await context.setOffline(true);
  await page.goto('/?reopen=1' + longTgData, { waitUntil: 'load' });
  await expect(page.locator('.card-name', { hasText: 'Тестовая карта' })).toBeVisible({
    timeout: 20000,
  });
  await context.setOffline(false);
  await page.waitForFunction(
    async function () {
      if (!navigator.serviceWorker || !navigator.serviceWorker.getRegistrations) return true;
      return (await navigator.serviceWorker.getRegistrations()).length === 0;
    },
    null,
    { timeout: 10000 },
  );

  // 7. Без необработанных исключений страницы.
  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

test('Шаблон ВТБ и списание лимита вывода в грейс', async ({ page }) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 15000 });
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="vtb110"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await expect(page.locator('#card-form input[name="name"]')).toHaveValue('ВТБ');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('50000');
  await expect(page.locator('#card-form input[name="cash_first_month_limit"]')).toHaveValue('100000');

  // Мобильная форма «Новая карта» (ВТБ) не распирает экран по ширине (iOS overflow-x).
  const cardFormOverflow = await page.evaluate(function () {
    const doc = document.documentElement;
    const form = document.querySelector('#card-form');
    const modal = document.querySelector('.modal');
    const fields = Array.from(document.querySelectorAll('#card-form input, #card-form select'));
    const outside = fields
      .map(function (el) {
        const rect = el.getBoundingClientRect();
        return {
          name: el.getAttribute('name') || el.getAttribute('type') || el.tagName,
          left: rect.left,
          right: rect.right,
        };
      })
      .filter(function (item) {
        return item.left < -0.5 || item.right > window.innerWidth + 0.5;
      });
    return {
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      innerWidth: window.innerWidth,
      bodyScrollWidth: document.body.scrollWidth,
      formScrollWidth: form ? form.scrollWidth : 0,
      formClientWidth: form ? form.clientWidth : 0,
      modalRight: modal ? modal.getBoundingClientRect().right : 0,
      outside: outside,
    };
  });
  expect(cardFormOverflow.docScrollWidth).toBeLessThanOrEqual(cardFormOverflow.innerWidth);
  expect(cardFormOverflow.bodyScrollWidth).toBeLessThanOrEqual(cardFormOverflow.innerWidth);
  expect(cardFormOverflow.docClientWidth).toBeLessThanOrEqual(cardFormOverflow.innerWidth);
  expect(cardFormOverflow.formScrollWidth).toBeLessThanOrEqual(cardFormOverflow.formClientWidth + 1);
  expect(cardFormOverflow.modalRight).toBeLessThanOrEqual(cardFormOverflow.innerWidth + 0.5);
  expect(cardFormOverflow.outside).toEqual([]);

  // iOS Safari принудительно зумит экран при фокусе на поле с font-size < 16px.
  const smallFields = await page.evaluate(function () {
    return Array.from(document.querySelectorAll('input, select, textarea'))
      .filter(function (el) {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      })
      .map(function (el) {
        const style = getComputedStyle(el);
        return {
          name: el.getAttribute('name') || el.id || el.getAttribute('type') || el.tagName,
          fontSize: parseFloat(style.fontSize),
        };
      })
      .filter(function (item) {
        return !(item.fontSize >= 16);
      });
  });
  expect(smallFields).toEqual([]);

  await page.fill('#card-form input[name="debt"]', '10000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('body')).toContainText('ВТБ', { timeout: 15000 });
  const cashNote = page.locator('.cash-allowance-note').first();
  await expect(cashNote).toBeVisible();
  await expect(cashNote).toContainText('100 000');

  await page.click('[data-action="add-spend"]');
  await expect(page.locator('#spend-form')).toBeVisible();
  await page.fill('#spend-form input[name="amount"]', '80000');
  await page.selectOption('#spend-form select[name="operation_type"]', 'atm');
  await page.click('#spend-form button[type="submit"]');
  await expect(page.locator('.cash-allowance-note').first()).toContainText('20 000', {
    timeout: 15000,
  });

  // Переключение темы оформления на светлую (вкладка «Бэкап»).
  await page.click('[data-tab="backup"]');
  const lightThemeBtn = page.locator('[data-action="set-theme"][data-theme-value="light"]');
  await expect(lightThemeBtn).toBeVisible({ timeout: 10000 });
  await expect(page.locator('[data-action="set-theme"][data-theme-value="auto"]')).toBeVisible();
  await expect(page.locator('[data-action="set-theme"][data-theme-value="dark"]')).toBeVisible();
  await lightThemeBtn.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(lightThemeBtn).toHaveAttribute('aria-pressed', 'true');
  const lightThemeState = await page.evaluate(function () {
    const meta = document.querySelector('meta[name="theme-color"]');
    return {
      stored: localStorage.getItem('cardminder_theme'),
      meta: meta ? meta.getAttribute('content') : '',
      bg: getComputedStyle(document.body).backgroundColor,
      text: getComputedStyle(document.body).color,
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(lightThemeState.stored).toBe('light');
  expect(lightThemeState.meta.toLowerCase()).toBe('#f0f3f8');
  expect(lightThemeState.bg).toBe('rgb(240, 243, 248)');
  expect(lightThemeState.text).toBe('rgb(17, 24, 39)');
  expect(lightThemeState.docScrollWidth).toBeLessThanOrEqual(lightThemeState.innerWidth);
});

test('Поиск и чипы-фильтры шаблонов карт', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 15000 });
  await page.click('[data-action="add-card"]');
  const search = page.locator('#template-search');
  const items = page.locator('#template-list .template-item');
  await expect(search).toBeVisible();
  await expect(search).toHaveAttribute('placeholder', 'Поиск банка или шаблона...');
  const total = await items.count();
  expect(total).toBeGreaterThanOrEqual(15);
  await expect(
    page.locator('[data-modal-action="set-template-group"][data-group="all"]'),
  ).toHaveClass(/active/);

  // На узком экране 360px поиск и чипы помещаются без горизонтального скролла страницы.
  const chipsOverflow = await page.evaluate(function () {
    const el = document.querySelector('.template-chips');
    return el ? el.scrollWidth - el.clientWidth : -1;
  });
  expect(chipsOverflow).toBeLessThanOrEqual(1);

  // Поиск по синониму + чип «Кредитки» (AND).
  await search.fill('тинькофф');
  await expect(items).toHaveCount(3);
  await expect(page.locator('#template-list')).toContainText('Т-Банк Платинум');
  await expect(page.locator('[data-modal-action="clear-template-search"]')).toBeVisible();
  await page.click('[data-modal-action="set-template-group"][data-group="credit"]');
  await expect(items).toHaveCount(2);
  await expect(page.locator('#template-list')).not.toContainText('Кубышка');
  await expect(page.locator('#template-list')).toContainText('Т-Банк Кредитка');

  // Пустое состояние: заглушка, сброс и всегда доступная «Пустая карта».
  await search.fill('несуществующийбанк');
  await expect(items).toHaveCount(0);
  await expect(page.locator('.template-empty')).toContainText('Ничего не найдено');
  await expect(page.locator('[data-modal-action="reset-template-filter"]')).toBeVisible();
  await expect(page.locator('[data-modal-action="pick-template"][data-key="blank"]')).toBeVisible();
  await page.click('[data-modal-action="reset-template-filter"]');
  await expect(search).toHaveValue('');
  await expect(items).toHaveCount(total);
  await expect(
    page.locator('[data-modal-action="set-template-group"][data-group="all"]'),
  ).toHaveClass(/active/);

  // Чип «Рассрочки и BNPL».
  await page.click('[data-modal-action="set-template-group"][data-group="installment"]');
  await expect(items).toHaveCount(7);
  await expect(page.locator('#template-list')).toContainText('Ozon · Рассрочка');
  await expect(page.locator('#template-list')).toContainText('Порублю · М.Видео / Эльдорадо');
  await expect(page.locator('#template-list')).not.toContainText('Альфа-Банк · 100 дней');

  // Синоним «вайлдберриз» и кнопка очистки поиска (чип сохраняется).
  await search.fill('вайлдберриз');
  await expect(items).toHaveCount(2);
  await expect(page.locator('#template-list')).toContainText('WB Кэш');
  await page.click('[data-modal-action="clear-template-search"]');
  await expect(search).toHaveValue('');
  await expect(items).toHaveCount(7);
  await expect(page.locator('[data-modal-action="clear-template-search"]')).not.toBeVisible();

  // Повторное открытие модалки сбрасывает поиск и чип.
  await page.click('.modal-close[data-modal-action="close"]');
  await page.click('[data-action="add-card"]');
  await expect(page.locator('#template-search')).toHaveValue('');
  await expect(
    page.locator('[data-modal-action="set-template-group"][data-group="all"]'),
  ).toHaveClass(/active/);
  await expect(items).toHaveCount(total);

  // Отфильтрованный шаблон открывает форму карты с нужными данными.
  await page.fill('#template-search', 'гпб');
  await expect(items).toHaveCount(1);
  await page.click('[data-modal-action="pick-template"][data-key="gazprombank180"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await expect(page.locator('#card-form input[name="name"]')).toHaveValue('Газпромбанк');
});

test('Google Диск: блок в «Бэкап» и статическая страница oauth-google.html', async ({ page }) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.click('[data-tab="backup"]');
  await expect(page.locator('body')).toContainText('Google Диск');
  await expect(page.locator('[data-action="google-oauth"]')).toBeVisible();
  await expect(page.locator('[data-action="google-manual-modal"]')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Адрес сервера');
  await expect(page.locator('body')).not.toContainText('Режим и сервер');

  // Callback implicit-потока: hash access_token показывается и сохраняется для PWA.
  await page.goto('/oauth-google.html#access_token=ya29.E2E-TOKEN&expires_in=3599&state=st-e2e', {
    waitUntil: 'load',
  });
  await expect(page.locator('#status')).toContainText('Готово');
  await expect(page.locator('#result-value')).toHaveValue('ya29.E2E-TOKEN');
  const stored = await page.evaluate(function () {
    return JSON.parse(localStorage.getItem('cardminder_google_oauth_callback_v1') || '{}');
  });
  expect(stored.access_token).toBe('ya29.E2E-TOKEN');
  expect(stored.state).toBe('st-e2e');

  // Ручной ввод/разбор кода на странице возврата.
  await page.fill(
    '#manual-input',
    'https://proshletsov.github.io/cardminder/oauth-google.html?code=4/E2E-CODE&state=st-code',
  );
  await page.click('#manual-parse');
  await expect(page.locator('#result-value')).toHaveValue('4/E2E-CODE');
  await expect(page.locator('#result-label')).toContainText('Код авторизации');
});

test('Подписки: каталог, поиск, триал +1/+3 мес, долгосрочная 2031 и сводка', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  const section = page.locator('#subscriptions-section');
  await expect(section).toBeVisible({ timeout: 15000 });
  await expect(section).toContainText('Подписки');
  await expect(section).toContainText('Расход в месяц');
  await expect(section.locator('[data-action="add-subscription"]')).toBeVisible();

  // Пикер: живой поиск по названию/категории, 16px на iOS, «Своя подписка».
  await page.click('[data-action="add-subscription"]');
  const search = page.locator('#subscription-search');
  await expect(search).toBeVisible();
  const searchFontSize = await search.evaluate(function (el) {
    return parseFloat(getComputedStyle(el).fontSize);
  });
  expect(searchFontSize).toBeGreaterThanOrEqual(16);
  await expect(page.locator('.subscription-template-item', { hasText: 'Яндекс Плюс' })).toBeVisible();
  await expect(page.locator('.subscription-template-item', { hasText: 'ChatGPT Plus' })).toBeVisible();
  await expect(
    page.locator('[data-modal-action="pick-subscription-template"][data-key="custom"]'),
  ).toContainText('Своя подписка');

  await search.fill('кино');
  await expect(page.locator('.subscription-template-item', { hasText: 'Кинопоиск' })).toBeVisible();
  await expect(page.locator('.subscription-template-item', { hasText: 'Яндекс Плюс' })).toHaveCount(0);
  await search.fill('ии');
  await expect(page.locator('.subscription-template-item', { hasText: 'ChatGPT Plus' })).toBeVisible();
  await expect(page.locator('.subscription-template-item', { hasText: 'Кинопоиск' })).toHaveCount(0);
  await page.fill('#subscription-search', 'несуществующийсервис');
  await expect(page.locator('.subscription-template-list .template-empty')).toContainText('Ничего не найдено');
  await page.click('[data-modal-action="reset-subscription-search"]');
  await expect(search).toHaveValue('');
  await expect(page.locator('.subscription-template-item', { hasText: 'Яндекс Плюс' })).toBeVisible();

  // Создание из шаблона с триалом +1 мес.
  await search.fill('chatgpt');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="chatgpt_plus"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await expect(page.locator('#subscription-form input[name="name"]')).toHaveValue('ChatGPT Plus');
  await expect(page.locator('#subscription-form input[name="amount"]')).toHaveValue('2000');
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
  const today = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  await page.click('[data-modal-action="sub-trial-1m"]');
  await expect(page.locator('#subscription-is-trial')).toBeChecked();
  await expect(page.locator('#subscription-form input[name="next_date"]')).toHaveValue(
    addMonthsClamped(today, 1),
  );
  await page.click('[data-modal-action="sub-trial-3m"]');
  await expect(page.locator('#subscription-form input[name="next_date"]')).toHaveValue(
    addMonthsClamped(today, 3),
  );
  await page.click('[data-modal-action="sub-trial-1m"]');
  // Для проверки перехода в платную ставим близкую дату окончания триала,
  // чтобы следующее списание гарантированно осталось в пределах 60 дней.
  const inDays = function (dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  await page.fill('#subscription-form input[name="next_date"]', inDays(today, 3));
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);
  await expect(section).toContainText('ChatGPT Plus');
  await expect(section.locator('.subscription-item').first()).toContainText('Триал до');
  await expect(section.locator('.subscription-item').first()).toContainText('далее 2 000 ₽');
  await expect(section.locator('#subscriptions-summary')).toContainText('Триалов: 1');
  await expect(section.locator('#subscriptions-summary')).toContainText('Расход в месяц: 0 ₽');

  // Перевод триала в платную.
  await page.click('[data-action="advance-subscription"]');
  await expect(section.locator('#subscriptions-summary')).toContainText('Триалов: 0', {
    timeout: 15000,
  });
  await expect(section.locator('#subscriptions-summary')).toContainText('Расход в месяц: 2 000 ₽');
  await expect(section.locator('.subscription-badge-trial')).toHaveCount(0);

  // Своя долгосрочная подписка до 2031 года.
  await page.click('[data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await page.fill('#subscription-form input[name="name"]', 'Долгая подписка');
  await page.fill('#subscription-form input[name="amount"]', '5999');
  await page.selectOption('#subscription-period', 'yearly');
  await page.fill('#subscription-form input[name="next_date"]', '2031-05-01');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);
  await expect(section).toContainText('Долгая подписка');
  await expect(section.locator('.subscription-badge-long')).toContainText(
    'Оплачено до 2031 г. · далее 5 999 ₽/год',
  );
  await expect(section.locator('.subscription-long-term')).toContainText('Оплачено надолго');
  await expect(section.locator('#subscriptions-summary')).toContainText('Оплачено надолго: 1');
  // Долгосрочная предоплата не завышает расход в месяц.
  await expect(section.locator('#subscriptions-summary')).toContainText('Расход в месяц: 2 000 ₽');
});

// Лёгкий E2E smoke-тест CardMinder PWA (Chromium, мобильный вьюпорт 390x844).
// Проверяет: загрузку без ошибок, создание сейфа, добавление карты,
// регистрацию Service Worker и перезагрузку в offline.
// Запуск: npm run test:e2e (собирает dist-pwa и поднимает локальный сервер).

import { test, expect } from '@playwright/test';
import { addMonthsClamped } from '../webapp/src/constants.js';

const PASSPHRASE = 'test-passphrase-123';
const QR_FN = ['92814403', '00012345'].join('');
const QR_FP = ['9876543', '210'].join('');
const QR_STR =
  't=20261225T2030&s=3450.00&fn=' + QR_FN + '&i=123456&fp=' + QR_FP + '&n=1';

async function openSecondary(page, tab) {
  await page.click('#menu-btn');
  const item = page.locator(
    '[data-modal-action="open-secondary"][data-tab="' + tab + '"]',
  );
  await expect(item).toBeVisible();
  await item.click();
}


async function openLocalDonateSettings(page, context) {
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });
  await page.addInitScript(function () {
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 25000 });
  await openSecondary(page, 'backup');
  await expect(page.locator('#donate-card')).toBeVisible({ timeout: 10000 });
}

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
  await openSecondary(page, 'backup');
  await expect(page.locator('#tg-notify-toggle')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('body')).toContainText('Уведомления в Telegram');
  await page.click('[data-tab="cards"]');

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
  await openSecondary(page, 'backup');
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
  await expect(items).toHaveCount(8);
  await expect(page.locator('#template-list')).toContainText('Ozon · Рассрочка');
  await expect(page.locator('#template-list')).toContainText('Сбер · Фикс (старый тариф)');
  await expect(page.locator('#template-list')).toContainText('Порублю · М.Видео / Эльдорадо');
  await expect(page.locator('#template-list')).not.toContainText('Альфа-Банк · 100 дней');

  // Синоним «вайлдберриз» и кнопка очистки поиска (чип сохраняется).
  await search.fill('вайлдберриз');
  await expect(items).toHaveCount(2);
  await expect(page.locator('#template-list')).toContainText('WB Кэш');
  await page.click('[data-modal-action="clear-template-search"]');
  await expect(search).toHaveValue('');
  await expect(items).toHaveCount(8);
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
  await openSecondary(page, 'backup');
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
  await expect(page.locator('[data-action="add-subscription"]')).toBeVisible();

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
  await expect(page.locator('#subscription-form input[name="amount"]')).toHaveValue('20');
  await expect(page.locator('#subscription-form input[name="currency"]')).toHaveValue('USD');
  await expect(page.locator('.currency-chip[data-currency="USD"]')).toHaveClass(/active/);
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
  await expect(section.locator('.subscription-item').first()).toContainText('далее $20');
  await expect(section.locator('#subscriptions-summary')).toContainText('Триалов: 1');
  await expect(section.locator('#subscriptions-summary')).toContainText('Расход в месяц: 0 ₽');

  // Перевод триала в платную.
  await page.click('[data-action="advance-subscription"]');
  await expect(section.locator('#subscriptions-summary')).toContainText('Триалов: 0', {
    timeout: 15000,
  });
  await expect(section.locator('#subscriptions-summary')).toContainText('Расход в месяц: $20');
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
  await expect(section.locator('#subscriptions-summary')).toContainText('Расход в месяц: $20');
});

test('Подписки: новые шаблоны и валюты RUB / USD / EUR, сводка по валютам', async ({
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

  async function addTemplateCard(searchText, key, expected) {
    await page.click('[data-action="add-subscription"]');
    const search = page.locator('#subscription-search');
    await expect(search).toBeVisible();
    await search.fill(searchText);
    const tpl = page.locator(
      '[data-modal-action="pick-subscription-template"][data-key="' + key + '"]',
    );
    await expect(tpl).toBeVisible();
    await expect(tpl).toContainText(expected.price);
    await tpl.click();
    await expect(page.locator('#subscription-form')).toBeVisible();
    await expect(page.locator('#subscription-form input[name="name"]')).toHaveValue(expected.name);
    await expect(page.locator('#subscription-form input[name="amount"]')).toHaveValue(
      expected.amount,
    );
    await expect(page.locator('#subscription-form input[name="currency"]')).toHaveValue(
      expected.currency,
    );
    await expect(
      page.locator('.currency-chip[data-currency="' + expected.currency + '"]'),
    ).toHaveClass(/active/);
    const chips = page.locator('.currency-chip');
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(0)).toContainText('₽ RUB');
    await expect(chips.nth(1)).toContainText('$ USD');
    await expect(chips.nth(2)).toContainText('€ EUR');
    const formOverflow = await page.evaluate(function () {
      const form = document.querySelector('#subscription-form');
      return form ? form.scrollWidth - form.clientWidth : -1;
    });
    expect(formOverflow).toBeLessThanOrEqual(1);
    await page.click('#subscription-form button[type="submit"]');
    await expect(page.locator('#subscription-form')).toHaveCount(0);
    await expect(section).toContainText(expected.name);
    await expect(section.locator('.subscription-item', { hasText: expected.name })).toContainText(
      expected.listPrice,
    );
  }

  await addTemplateCard('opencode', 'opencode_go', {
    name: 'OpenCode Go',
    amount: '10',
    currency: 'USD',
    price: '$10/мес',
    listPrice: '$10/мес',
  });
  await addTemplateCard('gemini', 'google_gemini', {
    name: 'Google Gemini',
    amount: '20',
    currency: 'USD',
    price: '$20/мес',
    listPrice: '$20/мес',
  });
  await addTemplateCard('газпром', 'gazprom_bonus', {
    name: 'Газпром Бонус',
    amount: '399',
    currency: 'RUB',
    price: '399 ₽/мес',
    listPrice: '399 ₽/мес',
  });

  // Своя подписка в EUR через чип валюты.
  await page.click('[data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await page.fill('#subscription-form input[name="name"]', 'Евро сервис');
  await page.fill('#subscription-form input[name="amount"]', '15');
  await expect(page.locator('#subscription-form input[name="currency"]')).toHaveValue('RUB');
  await page.click('.currency-chip[data-currency="EUR"]');
  await expect(page.locator('#subscription-form input[name="currency"]')).toHaveValue('EUR');
  await expect(page.locator('.currency-chip[data-currency="EUR"]')).toHaveClass(/active/);
  await expect(page.locator('.currency-chip[data-currency="RUB"]')).not.toHaveClass(/active/);
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);
  await expect(section.locator('.subscription-item', { hasText: 'Евро сервис' })).toContainText(
    '€15/мес',
  );

  // Сводка группирует итоги по валютам, не складывая ₽/$/€ как одинаковые числа.
  await expect(section.locator('#subscriptions-summary')).toContainText(
    'Расход в месяц: 399 ₽ + $30 + €15',
  );
  await openSecondary(page, 'debt');
  await expect(page.locator('#debt-subscriptions-stats')).toContainText('399 ₽ + $30 + €15');

  // Таймлайн уведомлений показывает валюту события.
  await openSecondary(page, 'timeline');
  await expect(
    page.locator('.timeline-item', { hasText: 'OpenCode Go' }).first(),
  ).toContainText('$10');
  await expect(
    page.locator('.timeline-item', { hasText: 'Газпром Бонус' }).first(),
  ).toContainText('399 ₽');

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('iPhone 17 (402×874): верхние кнопки добавления и фильтр Все / Карты / Подписки', async ({
  page,
}) => {
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  const topbar = page.locator('.payments-topbar');
  await expect(topbar).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.payments-topbar [data-action="add-card"]')).toBeVisible();
  await expect(page.locator('.payments-topbar [data-action="add-subscription"]')).toBeVisible();

  // Верхняя панель с фильтром и кнопками видна в первом экране iPhone 17 (402×874) без прокрутки.
  const layout = await page.evaluate(function () {
    const rect = function (el) {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    const view = document.querySelector('#view');
    const bar = document.querySelector('.payments-topbar');
    const switchEl = document.querySelector('.payments-view-switch');
    const addCard = bar.querySelector('[data-action="add-card"]');
    const addSub = bar.querySelector('[data-action="add-subscription"]');
    const tabbar = document.querySelector('.tabbar');
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollTop: view.scrollTop,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bar: rect(bar),
      addCard: rect(addCard),
      addSub: rect(addSub),
      tabbarTop: tabbar ? tabbar.getBoundingClientRect().top : window.innerHeight,
      barOverflow: bar.scrollWidth > bar.clientWidth + 1,
      switchOverflow: switchEl.scrollWidth > switchEl.clientWidth + 1,
      buttonOverflow: Array.from(bar.querySelectorAll('.payments-view-btn'))
        .filter(function (b) {
          return b.scrollWidth > b.clientWidth + 1;
        })
        .map(function (b) {
          return b.textContent.trim();
        }),
    };
  });
  expect(layout.width).toBe(402);
  expect(layout.height).toBe(874);
  expect(layout.scrollTop).toBe(0);
  expect(layout.docOverflow).toBeLessThanOrEqual(1);
  expect(layout.barOverflow).toBe(false);
  expect(layout.switchOverflow).toBe(false);
  expect(layout.buttonOverflow).toEqual([]);
  expect(layout.addCard.top).toBeGreaterThan(0);
  expect(layout.addSub.right).toBeLessThanOrEqual(layout.width - 8);
  expect(layout.addCard.bottom).toBeLessThanOrEqual(layout.tabbarTop);
  expect(layout.addSub.bottom).toBeLessThanOrEqual(layout.tabbarTop);

  // «Все» по умолчанию: видны обе секции; старых кнопок добавления внизу списков нет.
  await expect(page.locator('.cards-grid')).toBeVisible();
  await expect(page.locator('#subscriptions-section')).toBeVisible();
  await expect(page.locator('.payments-view-btn.active')).toHaveText('Все');
  await expect(page.locator('.cards-grid [data-action="add-card"]')).toHaveCount(0);
  await expect(page.locator('#subscriptions-section [data-action="add-subscription"]')).toHaveCount(0);

  // Режим «Подписки»: карты и их фильтры скрыты, остаётся только «+ Подписка».
  await page.click('[data-action="set-payments-view"][data-view="subs"]');
  await expect(page.locator('#subscriptions-section')).toBeVisible();
  await expect(page.locator('.cards-grid')).toHaveCount(0);
  await expect(page.locator('.owner-filter')).toHaveCount(0);
  await expect(page.locator('#card-search')).toHaveCount(0);
  await expect(page.locator('.payments-topbar [data-action="add-card"]')).toHaveCount(0);
  await expect(page.locator('.payments-topbar [data-action="add-subscription"]')).toBeVisible();
  await expect(page.locator('.payments-view-btn[data-view="subs"]')).toHaveClass(/active/);
  expect(
    await page.evaluate(function () {
      return localStorage.getItem('cardminder_payments_view');
    }),
  ).toBe('subs');

  // Добавление подписки из верхней кнопки в режиме «Подписки».
  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'яндекс');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="yandex_plus"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);
  await expect(page.locator('#subscriptions-section')).toContainText('Яндекс Плюс');
  const subsGap = await page.evaluate(function () {
    const bar = document.querySelector('.payments-topbar').getBoundingClientRect();
    const sec = document.querySelector('#subscriptions-section').getBoundingClientRect();
    return { top: sec.top - bar.bottom, scrollTop: document.querySelector('#view').scrollTop };
  });
  expect(subsGap.scrollTop).toBe(0);
  expect(subsGap.top).toBeLessThan(80);

  // Режим «Карты»: подписки скрыты, доступна только «+ Карта».
  await page.click('[data-action="set-payments-view"][data-view="cards"]');
  await expect(page.locator('.cards-grid')).toBeVisible();
  await expect(page.locator('.owner-filter')).toBeVisible();
  await expect(page.locator('#subscriptions-section')).toHaveCount(0);
  await expect(page.locator('.payments-topbar [data-action="add-subscription"]')).toHaveCount(0);
  await expect(page.locator('.payments-topbar [data-action="add-card"]')).toBeVisible();
  expect(
    await page.evaluate(function () {
      return localStorage.getItem('cardminder_payments_view');
    }),
  ).toBe('cards');

  // Добавление карты из верхней кнопки в режиме «Карты».
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'iPhone 17 Карта');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await expect(page.locator('.cards-grid')).toContainText('iPhone 17 Карта');
  await expect(page.locator('#subscriptions-section')).toHaveCount(0);

  // Возврат «Все»: видны и карта, и подписка, и обе кнопки; горизонтального overflow нет.
  await page.click('[data-action="set-payments-view"][data-view="all"]');
  await expect(page.locator('.cards-grid')).toContainText('iPhone 17 Карта');
  await expect(page.locator('#subscriptions-section')).toContainText('Яндекс Плюс');
  await expect(page.locator('.payments-topbar [data-action="add-card"]')).toBeVisible();
  await expect(page.locator('.payments-topbar [data-action="add-subscription"]')).toBeVisible();
  const finalOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(finalOverflow).toBeLessThanOrEqual(1);

  // Залипающая панель: у шапки нет прозрачного зазора, карточки уходят под неё.
  const sticky = await page.evaluate(function () {
    const view = document.querySelector('#view');
    view.scrollTop = 300;
    const header = document.querySelector('.app-header').getBoundingClientRect();
    const bar = document.querySelector('.payments-topbar').getBoundingClientRect();
    const cs = getComputedStyle(view);
    return {
      scrollTop: view.scrollTop,
      gap: bar.top - header.bottom,
      viewPaddingTop: parseFloat(cs.paddingTop),
      viewBg: cs.backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
    };
  });
  expect(sticky.scrollTop).toBeGreaterThan(0);
  expect(Math.abs(sticky.gap)).toBeLessThanOrEqual(0.5);
  expect(sticky.viewPaddingTop).toBe(0);
  expect(sticky.viewBg).toBe(sticky.bodyBg);
  expect(sticky.viewBg).not.toBe('rgba(0, 0, 0, 0)');
});

test('Т-Банк лимиты Pro/Premium, продление грейса и пикер (390×844)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // 1. T-Банк: базовый лимит 50 000 и быстрые чипы 50k/100k/200k.
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="tbank10"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Т-Банк Платинум');
  await page.fill('#card-form input[name="debt"]', '1000');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('50000');
  const chips = page.locator('.cash-limit-chip');
  await expect(chips).toHaveCount(3);
  await expect(chips.nth(0)).toContainText('50 000 ₽ (База)');
  await expect(chips.nth(1)).toContainText('100 000 ₽ (Pro)');
  await expect(chips.nth(2)).toContainText('200 000 ₽ (Premium)');
  await expect(chips.nth(0)).toHaveClass(/active/);

  // Pro → 100 000, затем Premium → 200 000, возвращаем Pro и сохраняем.
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="100000"]');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('100000');
  await expect(chips.nth(1)).toHaveClass(/active/);
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="200000"]');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('200000');
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="100000"]');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await expect(page.locator('.card', { hasText: 'Т-Банк Платинум' })).toContainText('100 000');

  // Пикер: перевод 80 000 проходит при лимите Pro 100 000.
  await page.click('.payments-picker-btn');
  await page.click('[data-modal-action="picker-op"][data-op="transfer"]');
  await page.fill('#picker-amount', '80000');
  await expect(page.locator('.picker-card')).toHaveCount(1);
  await expect(page.locator('.picker-ineligible')).toHaveCount(0);
  await page.click('.modal-close[data-modal-action="close"]');

  // Переключаем на Базовый 50 000 → перевод 80 000 не проходит.
  await page
    .locator('.card', { hasText: 'Т-Банк Платинум' })
    .locator('[data-action="edit-card"]')
    .click();
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="50000"]');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('50000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await page.click('.payments-picker-btn');
  await page.click('[data-modal-action="picker-op"][data-op="transfer"]');
  await page.fill('#picker-amount', '80000');
  await expect(page.locator('.picker-card')).toHaveCount(0);
  await expect(page.locator('.picker-ineligible')).toContainText(
    'Лимит вывода в грейс превышен',
  );
  await page.click('.modal-close[data-modal-action="close"]');

  // Переключаем на Premium 200 000 → перевод 150 000 проходит.
  await page
    .locator('.card', { hasText: 'Т-Банк Платинум' })
    .locator('[data-action="edit-card"]')
    .click();
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="200000"]');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await page.click('.payments-picker-btn');
  await page.click('[data-modal-action="picker-op"][data-op="transfer"]');
  await page.fill('#picker-amount', '150000');
  await expect(page.locator('.picker-card')).toHaveCount(1);
  await page.click('.modal-close[data-modal-action="close"]');

  // 2. Платное продление грейса: подсказка на карточке и в пикере.
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Альфа 60 → 100');
  await page.fill('#card-form input[name="debt"]', '10000');
  await page.selectOption('#card-form select[name="type"]', 'floating_grace');
  await page.fill('#card-form input[name="grace_days"]', '60');
  await page.fill('#card-form input[name="due_date"]', '2027-02-23');
  await page.fill('#card-form input[name="grace_extension_days"]', '40');
  await page.fill('#card-form input[name="grace_extension_cost"]', '1200');
  const formOverflow = await page.evaluate(function () {
    const form = document.querySelector('#card-form');
    return form ? form.scrollWidth - form.clientWidth : -1;
  });
  expect(formOverflow).toBeLessThanOrEqual(1);
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  const alfaCard = page.locator('.card', { hasText: 'Альфа 60 → 100' });
  await expect(alfaCard).toContainText('+40 дн. при платном продлении');
  await expect(alfaCard).toContainText('(до 04.04.2027)');
  await expect(alfaCard).toContainText('1 200');

  await page.click('.payments-picker-btn');
  const alfaPickerCard = page.locator('.picker-card', { hasText: 'Альфа 60 → 100' });
  await expect(alfaPickerCard).toContainText('+40 дн. при платном продлении');
  await expect(alfaPickerCard).toContainText('(до 04.04.2027)');
  await expect(alfaPickerCard).toContainText('1 200');
  const finalOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(finalOverflow).toBeLessThanOrEqual(1);
});

test('Модалки поиска: visualViewport offsetTop не сдвигает шторку (подписки и рассрочки/BNPL)', async ({
  page,
}) => {
  // Симуляция iOS: visualViewport.offsetTop становится большим при фокусе в поиске
  // и скролле списка. fixed-слой не должен из-за этого уезжать вниз.
  await page.addInitScript(function () {
    var listeners = {};
    var fake = {
      width: 402,
      height: 874,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: function (type, fn) {
        (listeners[type] = listeners[type] || []).push(fn);
      },
      removeEventListener: function () {},
    };
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      get: function () {
        return fake;
      },
    });
    Object.defineProperty(navigator, 'standalone', {
      configurable: true,
      get: function () {
        return true;
      },
    });
    window.__setFakeVV = function (height, offsetTop) {
      fake.height = height;
      fake.offsetTop = offsetTop;
      (listeners.resize || []).forEach(function (fn) {
        fn();
      });
      (listeners.scroll || []).forEach(function (fn) {
        fn();
      });
    };
  });
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  const readPickerState = function (args) {
    const listSelector = args[0];
    const searchSelector = args[1];
    const css = getComputedStyle(document.documentElement);
    const backdrop = document.querySelector('.modal-backdrop');
    const modal = document.querySelector('.modal');
    const list = document.querySelector(listSelector);
    const search = document.querySelector(searchSelector);
    const br = backdrop.getBoundingClientRect();
    const mr = modal.getBoundingClientRect();
    const sr = search.getBoundingClientRect();
    return {
      vvOffset: css.getPropertyValue('--vv-offset-top').trim(),
      vvHeight: css.getPropertyValue('--vv-height').trim(),
      appOffset: css.getPropertyValue('--app-offset-top').trim(),
      appHeight: css.getPropertyValue('--app-height').trim(),
      backdropTop: Math.round(br.top),
      backdropHeight: Math.round(br.height),
      modalTop: Math.round(mr.top),
      modalBottom: Math.round(mr.bottom),
      modalOverflowY: getComputedStyle(modal).overflowY,
      modalScrollable: modal.scrollHeight > modal.clientHeight + 1,
      modalScrollTop: modal.scrollTop,
      listOverflowY: getComputedStyle(list).overflowY,
      listOverscroll: getComputedStyle(list).overscrollBehaviorY,
      listScrollable: list.scrollHeight > list.clientHeight + 1,
      listScrollTop: list.scrollTop,
      searchTop: Math.round(sr.top),
      searchBottom: Math.round(sr.bottom),
    };
  };

  // 1. Подписки: ввод буквы + скролл списка при смещённом visualViewport.
  await page.click('.payments-topbar [data-action="add-subscription"]');
  await expect(page.locator('.modal.modal-picker')).toBeVisible();
  await page.fill('#subscription-search', 'г');
  await page.evaluate(function () {
    window.__setFakeVV(500, 300);
  });
  await expect
    .poll(function () {
      return page.evaluate(function () {
        return getComputedStyle(document.documentElement).getPropertyValue('--vv-height').trim();
      });
    })
    .toBe('500px');
  await page.waitForTimeout(300);
  let subs = await page.evaluate(readPickerState, ['#subscription-template-list', '#subscription-search']);
  expect(subs.vvOffset).toBe('0px');
  expect(subs.vvHeight).toBe('500px');
  expect(subs.appOffset).toBe('0px');
  expect(subs.appHeight).toBe('500px');
  expect(subs.backdropTop).toBe(0);
  expect(subs.backdropHeight).toBe(500);
  expect(subs.modalTop).toBeGreaterThanOrEqual(0);
  expect(subs.modalBottom).toBeLessThanOrEqual(500);
  expect(subs.modalOverflowY).toBe('hidden');
  expect(subs.modalScrollable).toBe(false);
  expect(subs.listScrollable).toBe(true);
  expect(subs.listOverscroll).toBe('contain');
  expect(subs.searchTop).toBeGreaterThanOrEqual(0);
  expect(subs.searchBottom).toBeLessThanOrEqual(500);

  await page.evaluate(function () {
    const list = document.querySelector('#subscription-template-list');
    list.scrollTop = list.scrollHeight;
    window.__setFakeVV(500, 300);
  });
  await page.waitForTimeout(80);
  const subsAfter = await page.evaluate(readPickerState, [
    '#subscription-template-list',
    '#subscription-search',
  ]);
  expect(subsAfter.listScrollTop).toBeGreaterThan(0);
  expect(subsAfter.modalScrollTop).toBe(0);
  expect(subsAfter.backdropTop).toBe(0);
  expect(subsAfter.searchTop).toBe(subs.searchTop);
  expect(subsAfter.searchBottom).toBe(subs.searchBottom);
  await page.click('.modal-close[data-modal-action="close"]');

  // 2. Карты: чип «Рассрочки и BNPL», буква в поиске и скролл списка.
  await page.click('.payments-topbar [data-action="add-card"]');
  await expect(page.locator('.modal.modal-picker')).toBeVisible();
  await page.click('[data-modal-action="set-template-group"][data-group="installment"]');
  await page.fill('#template-search', 'а');
  await page.evaluate(function () {
    window.__setFakeVV(500, 300);
  });
  await expect
    .poll(function () {
      return page.evaluate(function () {
        return getComputedStyle(document.documentElement).getPropertyValue('--vv-height').trim();
      });
    })
    .toBe('500px');
  await page.waitForTimeout(300);
  const cards = await page.evaluate(readPickerState, ['#template-list', '#template-search']);
  expect(cards.vvOffset).toBe('0px');
  expect(cards.appOffset).toBe('0px');
  expect(cards.backdropTop).toBe(0);
  expect(cards.backdropHeight).toBe(500);
  expect(cards.modalTop).toBeGreaterThanOrEqual(0);
  expect(cards.modalBottom).toBeLessThanOrEqual(500);
  expect(cards.modalOverflowY).toBe('hidden');
  expect(cards.modalScrollable).toBe(false);
  expect(cards.listScrollable).toBe(true);
  expect(cards.listOverscroll).toBe('contain');
  expect(cards.searchTop).toBeGreaterThanOrEqual(0);
  expect(cards.searchBottom).toBeLessThanOrEqual(500);

  await page.evaluate(function () {
    const list = document.querySelector('#template-list');
    list.scrollTop = list.scrollHeight;
    window.__setFakeVV(500, 300);
  });
  await page.waitForTimeout(80);
  const cardsAfter = await page.evaluate(readPickerState, ['#template-list', '#template-search']);
  expect(cardsAfter.listScrollTop).toBeGreaterThan(0);
  expect(cardsAfter.modalScrollTop).toBe(0);
  expect(cardsAfter.backdropTop).toBe(0);
  expect(cardsAfter.searchTop).toBe(cards.searchTop);
  expect(cardsAfter.searchBottom).toBe(cards.searchBottom);
});

test('Долг/Уведомления/Настройки: статистика подписок, раздельный .ics, без диагностики', async ({
  page,
}) => {
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  // Карта и две подписки: обычная (399 ₽/мес) и долгосрочная до 2031 (5 999 ₽/год).
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для статистики');
  await page.fill('#card-form input[name="debt"]', '10000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'яндекс');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="yandex_plus"]');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await page.fill('#subscription-form input[name="name"]', 'Долгая подписка');
  await page.fill('#subscription-form input[name="amount"]', '5999');
  await page.selectOption('#subscription-period', 'yearly');
  await page.fill('#subscription-form input[name="next_date"]', '2031-05-01');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // 1. Вкладка «Долг»: статистика подписок в самом низу.
  await openSecondary(page, 'debt');
  const debtStats = page.locator('#debt-subscriptions-stats');
  await expect(debtStats).toBeAttached();
  await debtStats.scrollIntoViewIfNeeded();
  await expect(debtStats).toBeVisible();
  await expect(debtStats).toContainText('Статистика подписок');
  await expect(debtStats).toContainText('Расход в месяц');
  await expect(debtStats).toContainText('399 ₽');
  await expect(debtStats).toContainText('Оплачено надолго · 1');
  await expect(debtStats).toContainText('5 999 ₽');
  await expect(debtStats).toContainText('Ближайшее списание');
  await expect(debtStats).toContainText('Яндекс Плюс');
  await expect(debtStats.locator('.mini-stat')).toHaveCount(4);
  const debtStatsPos = await page.evaluate(function () {
    const view = document.querySelector('#view');
    const cards = Array.from(view.querySelectorAll('.section-card'));
    const stats = document.querySelector('#debt-subscriptions-stats');
    return {
      isLast: cards[cards.length - 1] === stats,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  expect(debtStatsPos.isLast).toBe(true);
  expect(debtStatsPos.overflow).toBeLessThanOrEqual(1);

  // 2. Вкладка «Уведомления»: три кнопки .ics — карты / подписки / всё вместе.
  await openSecondary(page, 'timeline');
  const exportCard = page.locator('#ics-export-card');
  await expect(exportCard).toBeVisible({ timeout: 15000 });
  await expect(exportCard).toContainText('Сохранить в календарь (.ics)');
  const cardsBtn = exportCard.locator('[data-action="export-ics"][data-scope="cards"]');
  const subsBtn = exportCard.locator('[data-action="export-ics"][data-scope="subscriptions"]');
  const allBtn = exportCard.locator('[data-action="export-ics"][data-scope="all"]');
  await expect(cardsBtn).toBeVisible();
  await expect(subsBtn).toBeVisible();
  await expect(allBtn).toBeVisible();
  await expect(cardsBtn).toBeEnabled();
  await expect(subsBtn).toBeEnabled();
  await expect(allBtn).toBeEnabled();
  const countsText = await exportCard.locator('.ics-export-actions').innerText();
  const countCards = Number((/Только карты · (\d+)/.exec(countsText) || [])[1]);
  const countSubs = Number((/Только подписки · (\d+)/.exec(countsText) || [])[1]);
  const countAll = Number((/Все вместе · (\d+)/.exec(countsText) || [])[1]);
  expect(countCards).toBeGreaterThan(0);
  expect(countSubs).toBeGreaterThan(0);
  expect(countAll).toBe(countCards + countSubs);
  const timelineOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(timelineOverflow).toBeLessThanOrEqual(1);

  // 3. «Настройки» доступны из меню в шапке: понятные блоки, без «Диагностики экрана».
  await page.click('#menu-btn');
  const backupTab = page.locator('[data-modal-action="open-secondary"][data-tab="backup"]');
  await expect(backupTab).toContainText('Настройки');
  await expect(backupTab).not.toContainText('Бэкап');
  await backupTab.click();
  await expect(page.locator('body')).toContainText('Данные и подписки');
  await expect(page.locator('body')).toContainText('Резервная копия и перенос');
  await expect(page.locator('body')).toContainText('Расписание уведомлений');
  await expect(page.locator('body')).toContainText('О приложении');
  await expect(page.locator('[data-action="screen-diagnostics"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Диагностика экрана');
  // Тап по логотипу больше не открывает скрытую диагностику.
  await page.click('.brand');
  await expect(page.locator('#modal-root .modal')).toHaveCount(0);
  // Онбординг ссылается на «Настройки», а не на «Бэкап».
  await page.click('[data-action="show-onboarding"]');
  const onboarding = page.locator('#modal-root .modal');
  await expect(onboarding).toContainText('CardMinder 2.5');
  await expect(onboarding).toContainText('Умный выбор карты и кредитная карусель');
  await expect(onboarding).toContainText('Единый учёт счетов, операций и подписок');
  await expect(onboarding).toContainText('Сканер QR-чеков и архив');
  await expect(onboarding).toContainText('Приватность и кроссплатформенность');
  await expect(onboarding).toContainText('AES-256-GCM');
  await expect(onboarding).toContainText('«Настройки»');
  await expect(onboarding).not.toContainText('«Бэкап»');
  await page.click('.modal-close[data-modal-action="close-onboarding"]');
  const settingsOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(settingsOverflow).toBeLessThanOrEqual(1);
});


test('Профит от карусели: плашка в накопительном счёте, частичное покрытие и 375px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  const today = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  const due = new Date(today + 'T00:00:00Z');
  due.setUTCDate(due.getUTCDate() + 30);
  const dueDate = due.toISOString().slice(0, 10);

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для карусели');
  await page.fill('#card-form input[name="debt"]', '100000');
  await page.fill('#card-form input[name="due_date"]', dueDate);
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await openSecondary(page, 'debt');
  const profitCard = page.locator('#carousel-profit-card');
  await expect(page.locator('#savings-rate')).toBeVisible({ timeout: 15000 });

  async function saveSavings(rate, override) {
    await page.fill('#savings-rate', rate);
    await page.fill('#savings-override', override);
    await page.click('[data-action="save-savings"]');
    // Ждём завершения refresh(): старый DOM с disabled-кнопкой заменяется новым.
    await page.waitForFunction(function () {
      const btn = document.querySelector('[data-action="save-savings"]');
      return Boolean(btn && !btn.disabled && document.querySelector('#savings-rate'));
    });
  }

  // Ставка 0 — плашка скрыта.
  await saveSavings('0', '');
  await expect(profitCard).toBeHidden({ timeout: 15000 });

  // Ставка 20%, баланс НС по умолчанию = долг: 100 000 × 20% / 12 ≈ 1 667 ₽/мес.
  await saveSavings('20', '');
  await expect(profitCard).toBeVisible({ timeout: 15000 });
  await expect(profitCard).toContainText('Профит от карусели');
  await expect(profitCard).toContainText('ставка НС 20%');
  await expect(profitCard).toContainText('~1 667 ₽/мес');
  await expect(profitCard).toContainText('В грейсе: 100 000 ₽');
  await expect(profitCard).toContainText('До дат погашения набежит: ~');
  await expect(profitCard.locator('#cp-note')).toBeHidden();

  // Частичное покрытие: на НС 50 000 ₽ → ~833 ₽/мес и мягкая пометка.
  await saveSavings('20', '50000');
  await expect(profitCard).toBeVisible({ timeout: 15000 });
  await expect(profitCard).toContainText('~833 ₽/мес');
  await expect(profitCard).toContainText('В грейсе: 100 000 ₽');
  await expect(profitCard.locator('#cp-note')).toBeVisible();
  await expect(profitCard.locator('#cp-note')).toContainText(
    'На НС 50 000 ₽ — меньше долга в грейсе',
  );

  // Живое обновление при вводе ставки без сохранения.
  await page.fill('#savings-rate', '10');
  await expect(profitCard).toContainText('~417 ₽/мес');
  await page.fill('#savings-rate', '20');

  const lightCheck = await page.evaluate(function () {
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      bg: getComputedStyle(document.querySelector('#carousel-profit-card')).backgroundColor,
    };
  });
  expect(lightCheck.overflow).toBeLessThanOrEqual(1);
  expect(lightCheck.bg).not.toBe('rgba(0, 0, 0, 0)');

  // Светлая и тёмная темы: плашка меняет фон и остаётся видимой.
  await openSecondary(page, 'backup');
  await page.click('[data-action="set-theme"][data-theme-value="light"]');
  await openSecondary(page, 'debt');
  await expect(profitCard).toBeVisible({ timeout: 10000 });
  const lightBg = await profitCard.evaluate(function (el) {
    return getComputedStyle(el).backgroundColor;
  });
  await openSecondary(page, 'backup');
  await page.click('[data-action="set-theme"][data-theme-value="dark"]');
  await openSecondary(page, 'debt');
  await expect(profitCard).toBeVisible({ timeout: 10000 });
  const darkBg = await profitCard.evaluate(function (el) {
    return getComputedStyle(el).backgroundColor;
  });
  expect(lightBg).not.toBe(darkBg);
  const finalOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(finalOverflow).toBeLessThanOrEqual(1);
});


test('Подписка: выбор карты оплаты в форме и бейдж карты в списке', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для подписки');
  await page.fill('#card-form input[name="debt"]', '1000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  const cardName = page.locator('.card-name', { hasText: 'Карта для подписки' });
  await expect(cardName).toBeVisible();
  const cardId = await cardName.evaluate(function (el) {
    const card = el.closest('.card');
    const btn = card && card.querySelector('[data-action="edit-card"]');
    return btn ? String(btn.dataset.id || '') : '';
  });
  expect(cardId).not.toBe('');

  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  const cardSelect = page.locator('#subscription-form select[name="card_id"]');
  await expect(cardSelect).toBeVisible();
  await expect(cardSelect.locator('option').first()).toHaveText('Не выбрана');
  await expect(cardSelect.locator('option', { hasText: 'Карта для подписки' })).toHaveCount(1);
  await page.fill('#subscription-form input[name="name"]', 'Подписка на карту');
  await page.fill('#subscription-form input[name="amount"]', '399');
  await cardSelect.selectOption(cardId);
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  const subItem = page.locator('.subscription-item', { hasText: 'Подписка на карту' });
  await expect(subItem).toBeVisible({ timeout: 15000 });
  const cardBadge = subItem.locator('.subscription-badge-card');
  await expect(cardBadge).toBeVisible();
  await expect(cardBadge).toContainText('💳 Карта для подписки');

  // При редактировании выбранная карта сохраняется в селекте.
  await subItem.locator('[data-action="edit-subscription"]').click();
  await expect(page.locator('#subscription-form select[name="card_id"]')).toHaveValue(cardId);
  await page.click('.modal-close[data-modal-action="close"]');

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Сводка и общий фильтр Все/Карты/Подписки в Платежах, Сводке и Уведомлениях', async ({
  page,
}) => {
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для сводки');
  await page.fill('#card-form input[name="debt"]', '10000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'яндекс');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="yandex_plus"]');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // «Сводка» доступна из меню в шапке.
  await page.click('#menu-btn');
  const debtTab = page.locator('[data-modal-action="open-secondary"][data-tab="debt"]');
  await expect(debtTab).toContainText('Сводка');
  await expect(debtTab).not.toContainText('Долг');
  await page.click('.modal-close[data-modal-action="close"]');
  await expect(page.locator('.payments-view-btn.active')).toHaveText('Все');

  // Переключаем «Подписки» в «Платежах» → в «Сводке» тот же фильтр.
  await page.click('[data-action="set-payments-view"][data-view="subs"]');
  await expect(page.locator('#subscriptions-section')).toBeVisible();
  await expect(page.locator('.cards-grid')).toHaveCount(0);
  await openSecondary(page, 'debt');
  await expect(page.locator('.payments-view-btn[data-view="subs"]')).toHaveClass(/active/);
  await expect(page.locator('#debt-subscriptions-stats')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-upcoming')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-upcoming')).toContainText('Яндекс Плюс');
  await expect(page.locator('.hero-card')).toHaveCount(0);
  await expect(page.locator('.breakdown-grid')).toHaveCount(0);

  // Переключаем «Карты» в «Сводке» → в «Платежах» тот же фильтр.
  await page.click('[data-action="set-payments-view"][data-view="cards"]');
  await expect(page.locator('.hero-card')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-stats')).toHaveCount(0);
  await expect(page.locator('#debt-subscriptions-upcoming')).toHaveCount(0);
  await page.click('[data-tab="cards"]');
  await expect(page.locator('.payments-view-btn[data-view="cards"]')).toHaveClass(/active/);
  await expect(page.locator('.cards-grid')).toBeVisible();
  await expect(page.locator('#subscriptions-section')).toHaveCount(0);

  // В «Уведомлениях» тот же фильтр: «Карты» — только события карт.
  await openSecondary(page, 'timeline');
  await expect(page.locator('.payments-view-btn[data-view="cards"]')).toHaveClass(/active/);
  await expect(page.locator('.timeline-item.kind-payment').first()).toBeVisible();
  await expect(page.locator('.timeline-item.kind-subscription')).toHaveCount(0);
  await expect(page.locator('.timeline-summary')).toContainText('карты:');
  await expect(page.locator('.timeline-summary')).not.toContainText('подписки:');
  await expect(page.locator('#ics-export-card [data-scope="cards"]')).toHaveClass(/btn-primary/);
  // Кнопки раздельного/совместного .ics остаются все три.
  await expect(page.locator('#ics-export-card [data-action="export-ics"]')).toHaveCount(3);

  // «Подписки» в «Уведомлениях» — только события подписок.
  await page.click('[data-action="set-payments-view"][data-view="subs"]');
  await expect(page.locator('.timeline-item.kind-subscription').first()).toBeVisible();
  await expect(page.locator('.timeline-item.kind-payment')).toHaveCount(0);
  await expect(page.locator('.timeline-summary')).toContainText('подписки:');
  await expect(
    page.locator('#ics-export-card [data-scope="subscriptions"]'),
  ).toHaveClass(/btn-primary/);

  // «Все» в «Уведомлениях» — оба типа событий.
  await page.click('[data-action="set-payments-view"][data-view="all"]');
  await expect(page.locator('.timeline-item.kind-payment').first()).toBeVisible();
  await expect(page.locator('.timeline-item.kind-subscription').first()).toBeVisible();
  await expect(page.locator('#ics-export-card [data-scope="all"]')).toHaveClass(/btn-primary/);

  // Возврат в «Сводку» с фильтром «Все»: оба блока, статистика подписок внизу.
  await openSecondary(page, 'debt');
  await expect(page.locator('.payments-view-btn[data-view="all"]')).toHaveClass(/active/);
  await expect(page.locator('.hero-card')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-stats')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-upcoming')).toHaveCount(0);
  const lastIsStats = await page.evaluate(function () {
    const cards = Array.from(document.querySelectorAll('#view .section-card'));
    return cards[cards.length - 1] === document.querySelector('#debt-subscriptions-stats');
  });
  expect(lastIsStats).toBe(true);
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('WB Кэш и Сбер · Фикс: шаблоны, конец месяца и пикер перевода 80 000 ₽ (390×844)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  // Последний день текущего календарного месяца (МСК) — ожидаемый дедлайн.
  const todayMsk = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  const [year, month] = todayMsk.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const expectedDue =
    String(lastDay).padStart(2, '0') + '.' + String(month).padStart(2, '0') + '.' + year;

  async function addEndOfMonthTemplateCard(opts) {
    await page.click('.payments-topbar [data-action="add-card"]');
    await page.click('[data-modal-action="pick-template"][data-key="' + opts.key + '"]');
    await expect(page.locator('#card-form')).toBeVisible();
    await expect(page.locator('#card-form select[name="type"]')).toHaveValue('end_of_month');
    await expect(page.locator('#card-form input[name="offset_days"]')).toHaveValue('0');
    await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue(
      opts.limitRaw,
    );
    await expect(page.locator('#card-form select[name="cash_reset_type"]')).toHaveValue('calendar');
    await expect(page.locator('#card-form input[name="name"]')).toHaveValue(opts.defaultName);
    await page.fill('#card-form input[name="name"]', opts.name);
    await page.fill('#card-form input[name="debt"]', '1000');
    await page.click('#card-form button[type="submit"]');
    await expect(page.locator('#card-form')).toHaveCount(0);
    const card = page.locator('.card', { hasText: opts.name });
    await expect(card).toBeVisible();
    await expect(card.locator('.due-date')).toHaveText(expectedDue);
    await expect(card.locator('.cash-allowance-note')).toContainText('из ' + opts.limitText + ' ₽');
  }

  await addEndOfMonthTemplateCard({
    key: 'wb',
    name: 'WB Кэш',
    defaultName: 'WB Кэш',
    limitRaw: '100000',
    limitText: '100 000',
  });
  await addEndOfMonthTemplateCard({
    key: 'sberfix',
    name: 'Сбер Фикс (новый)',
    defaultName: 'СберКарта Фикс',
    limitRaw: '50000',
    limitText: '50 000',
  });
  await addEndOfMonthTemplateCard({
    key: 'sberfix_old',
    name: 'Сбер Фикс (старый)',
    defaultName: 'СберКарта Фикс (старый тариф)',
    limitRaw: '100000',
    limitText: '100 000',
  });

  // Пикер: перевод 80 000 ₽ — WB Кэш и Сбер · Фикс (старый) проходят,
  // Сбер · Фикс (новый) с лимитом 50 000 ₽ уходит в «Не подходят».
  await page.click('.payments-picker-btn');
  await expect(page.locator('#picker-amount')).toBeVisible();
  await page.click('[data-modal-action="picker-op"][data-op="transfer"]');
  await page.fill('#picker-amount', '80000');
  await expect(page.locator('.picker-card')).toHaveCount(2);
  const wbPickerCard = page.locator('.picker-card', { hasText: 'WB Кэш' });
  const oldSberPickerCard = page.locator('.picker-card', { hasText: 'Сбер Фикс (старый)' });
  await expect(wbPickerCard).toContainText('Дедлайн: ' + expectedDue);
  await expect(oldSberPickerCard).toContainText('Дедлайн: ' + expectedDue);
  await expect(page.locator('.picker-ineligible')).toContainText('Не подходят (1)');
  await expect(page.locator('.picker-ineligible')).toContainText('Сбер Фикс (новый)');
  await expect(page.locator('.picker-ineligible')).toContainText(
    'Лимит вывода в грейс превышен',
  );
  await expect(page.locator('.picker-card', { hasText: 'Сбер Фикс (новый)' })).toHaveCount(0);

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Smart Card Picker: выбор карты, лимит, «Не подходят» и префилл траты (375×812)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });
  const pickerBtn = page.locator('.payments-picker-btn');
  await expect(pickerBtn).toBeVisible();
  await expect(pickerBtn).toContainText('Какой картой платить');
  const overflowBefore = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflowBefore).toBeLessThanOrEqual(1);

  // Карта с длинным грейсом и выводом в грейс 50 000 ₽.
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="alfa100"]');
  await page.fill('#card-form input[name="name"]', 'Альфа 100 дней');
  await page.fill('#card-form input[name="debt"]', '0');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // Карта с маленьким лимитом — попадёт в «Не подходят».
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Ограниченная');
  await page.fill('#card-form input[name="credit_limit"]', '3000');
  await page.fill('#card-form input[name="debt"]', '0');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // Открываем пикер.
  await page.click('.payments-picker-btn');
  await expect(page.locator('#picker-amount')).toBeVisible();
  await expect(page.locator('.picker-segmented')).toBeVisible();

  // Пустая сумма — рейтинг по остатку беспроцентного периода (обе карты).
  await expect(page.locator('.picker-card')).toHaveCount(2);

  // Сумма 5000: «Ограниченная» уходит в «Не подходят (1)».
  await page.fill('#picker-amount', '5000');
  await expect(page.locator('.picker-card')).toHaveCount(1);
  await expect(page.locator('.picker-card').first()).toContainText('Альфа 100 дней');
  await expect(page.locator('.picker-card-badge')).toContainText('Топ-1');
  await expect(page.locator('.picker-ineligible')).toContainText('Не подходят (1)');
  await expect(page.locator('.picker-ineligible')).toContainText('Ограниченная');
  await expect(page.locator('.picker-ineligible')).toContainText('лимита');

  // Чип +5 000 добавляет к сумме.
  await page.click('[data-modal-action="picker-chip"][data-amount="5000"]');
  await expect(page.locator('#picker-amount')).toHaveValue('10000');

  // «Наличные»: у Альфы вывод 50 000 ₽, 10 000 ₽ проходят.
  await page.click('[data-modal-action="picker-op"][data-op="atm"]');
  await expect(page.locator('.picker-card').first()).toContainText('Альфа 100 дней');

  // Выбираем карту → форма траты с префиллом суммы и типа операции.
  await page.click('[data-modal-action="select-picker-card"]');
  await expect(page.locator('#spend-form')).toBeVisible();
  await expect(page.locator('#spend-form input[name="amount"]')).toHaveValue('10000');
  await expect(page.locator('#spend-form select[name="operation_type"]')).toHaveValue('atm');

  const overflowAfter = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflowAfter).toBeLessThanOrEqual(1);
});


test('Бэкап: «Сохранить в Файлы / iCloud» — JSON и .enc через navigator.share', async ({
  page,
}) => {
  await page.addInitScript(function () {
    window.__shareCalls = [];
    window.__downloads = [];
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: function (data) {
        return Boolean(data && Array.isArray(data.files) && data.files.length > 0);
      },
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async function (data) {
        const files = (data.files || []).map(function (f) {
          return { name: f.name, type: f.type, size: f.size };
        });
        const texts = await Promise.all(
          (data.files || []).map(function (f) {
            return f.text();
          }),
        );
        window.__shareCalls.push({ title: data.title, files: files, texts: texts });
      },
    });
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute && this.hasAttribute('download')) {
        window.__downloads.push(this.download);
        return;
      }
      return origClick.apply(this, arguments);
    };
  });

  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await openSecondary(page, 'backup');

  // JSON-бэкап.
  await page.click('[data-action="download-backup"]');
  const shareJsonBtn = page.locator('[data-modal-action="share-backup-json"]');
  await expect(shareJsonBtn).toBeVisible();
  await expect(shareJsonBtn).toContainText('📤 Сохранить в Файлы / iCloud');
  await shareJsonBtn.click();
  await page.waitForFunction(function () {
    return window.__shareCalls.length === 1;
  });
  const jsonShare = await page.evaluate(function () {
    return window.__shareCalls[0];
  });
  expect(jsonShare.title).toBe('CardMinder Backup');
  expect(jsonShare.files).toHaveLength(1);
  expect(jsonShare.files[0].name).toMatch(/^cardminder-backup-.*\.json$/);
  expect(jsonShare.files[0].type).toBe('application/json');
  const jsonBackup = JSON.parse(jsonShare.texts[0]);
  expect(Array.isArray(jsonBackup.cards)).toBe(true);
  await expect(page.locator('#toast')).toContainText('Бэкап передан в «Файлы» / iCloud');

  // Зашифрованный сейф .enc.
  await page.click('[data-action="download-backup"]');
  const shareEncBtn = page.locator('[data-modal-action="share-backup-encrypted"]');
  await expect(shareEncBtn).toBeVisible();
  await expect(shareEncBtn).toContainText('Сохранить в Файлы / iCloud (.enc)');
  await shareEncBtn.click();
  await page.waitForFunction(function () {
    return window.__shareCalls.length === 2;
  });
  const encShare = await page.evaluate(function () {
    return window.__shareCalls[1];
  });
  expect(encShare.title).toBe('CardMinder Backup');
  expect(encShare.files).toHaveLength(1);
  expect(encShare.files[0].name).toMatch(/^cardminder-vault-.*\.enc$/);
  expect(encShare.texts[0]).toContain('cardminder-vault-v1');

  // При успешном share обычное скачивание <a download> не вызывалось.
  const downloads = await page.evaluate(function () {
    return window.__downloads;
  });
  expect(downloads).toEqual([]);
});

test('Бэкап: AbortError без ошибки, ошибка share и отсутствие API → fallback <a download>', async ({
  page,
}) => {
  await page.addInitScript(function () {
    window.__shareBehavior = 'ok';
    window.__shareEnabled = true;
    window.__shareCalls = 0;
    window.__downloads = [];
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: function (data) {
        return Boolean(
          window.__shareEnabled && data && Array.isArray(data.files) && data.files.length > 0,
        );
      },
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: function () {
        window.__shareCalls++;
        if (window.__shareBehavior === 'abort') {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          return Promise.reject(err);
        }
        if (window.__shareBehavior === 'error') {
          return Promise.reject(new Error('Share failed'));
        }
        return Promise.resolve();
      },
    });
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute && this.hasAttribute('download')) {
        window.__downloads.push(this.download);
        return;
      }
      return origClick.apply(this, arguments);
    };
  });

  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await openSecondary(page, 'backup');

  async function clickShareJson() {
    await page.click('[data-action="download-backup"]');
    await page.click('[data-modal-action="share-backup-json"]');
  }

  // AbortError: пользователь отменил меню — ни ошибки, ни скачивания.
  await page.evaluate(function () {
    window.__shareBehavior = 'abort';
  });
  await clickShareJson();
  await page.waitForFunction(function () {
    return window.__shareCalls === 1;
  });
  await expect(page.locator('#toast')).not.toContainText('⚠️');
  expect(
    await page.evaluate(function () {
      return window.__downloads.length;
    }),
  ).toBe(0);

  // Другая ошибка share → fallback на <a download>.
  await page.evaluate(function () {
    window.__shareBehavior = 'error';
  });
  await clickShareJson();
  await page.waitForFunction(function () {
    return window.__downloads.length === 1;
  });
  const firstDownload = await page.evaluate(function () {
    return window.__downloads[0];
  });
  expect(firstDownload).toMatch(/^cardminder-backup-.*\.json$/);

  // API отсутствует (navigator.share/canShare undefined) → fallback на <a download>.
  await page.evaluate(function () {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
  });
  await clickShareJson();
  await page.waitForFunction(function () {
    return window.__downloads.length === 2;
  });
  const secondDownload = await page.evaluate(function () {
    return window.__downloads[1];
  });
  expect(secondDownload).toMatch(/^cardminder-backup-.*\.json$/);
});

test('Финансовый трекер: 4 вкладки, счета, операции, связка с картой, аналитика и откат', async ({
  page,
}) => {
  page.on('dialog', function (dialog) {
    dialog.accept();
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Ровно 4 вкладки нижнего Tab Bar.
  await expect(page.locator('#tabbar .tab-btn')).toHaveCount(4);
  await expect(page.locator('[data-tab="cards"]')).toContainText('Карты');
  await expect(page.locator('[data-tab="operations"]')).toContainText('Операции');
  await expect(page.locator('[data-tab="accounts"]')).toContainText('Счета');
  await expect(page.locator('[data-tab="analytics"]')).toContainText('Аналитика');

  // Счета: дебетовый и основной накопительный.
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toContainText('10 000 ₽');

  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Копилка');
  await page.selectOption('#account-type', 'savings');
  await expect(page.locator('#account-primary-row')).toBeVisible();
  await page.fill('#account-balance', '50000');
  await page.check('#account-primary');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Копилка' })).toContainText('основной НС');

  // Доход и расход со счёта.
  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '5000');
  await page.selectOption('#tx-type', 'income');
  await page.fill('#tx-merchant', 'Работодатель');
  await page.fill('#tx-note', 'Зарплата');
  await page.selectOption('#tx-category', 'Зарплата');
  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  await expect(page.locator('.tx-item', { hasText: 'Работодатель' })).toContainText('+5 000 ₽');

  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '1500');
  await page.selectOption('#tx-category', 'Продукты');
  await page.fill('#tx-merchant', 'Пятёрочка');
  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('.tx-item', { hasText: 'Пятёрочка' })).toContainText('−1 500 ₽');

  let state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(13500);
  expect(state.primary_savings_account_id).toBe(2);
  expect(state.savings.balance).toBe(50000);
  expect(Array.isArray(state.transactions)).toBe(true);
  expect(state.transactions.length).toBe(2);

  // Карта и расход с неё: долг растёт автоматически.
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Кредитка');
  await page.fill('#card-form input[name="debt"]', '0');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '2000');
  await page.selectOption('#tx-category', 'Кафе и рестораны');
  await page.fill('#tx-merchant', 'Кафе');
  await page.selectOption('#tx-source', 'card:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('.tx-item', { hasText: 'Кафе' })).toContainText('−2 000 ₽');

  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.cards.find((c) => c.name === 'Кредитка').debt).toBe(2000);
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(13500);

  // Удаление расхода с карты откатывает долг.
  const cafeItem = page.locator('.tx-item', { hasText: 'Кафе' });
  await cafeItem.locator('[data-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Кафе' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка');
    return Boolean(card && Number(card.debt) === 0);
  });

  // Аналитика: категории доходов и расходов + раздел подписок.
  await page.click('[data-tab="analytics"]');
  await expect(page.locator('body')).toContainText('Продукты');
  await expect(page.locator('body')).toContainText('Зарплата');
  await expect(page.locator('body')).toContainText('Расходы по категориям');
  await expect(page.locator('#subscriptions-section')).toBeVisible();
  await expect(page.locator('.month-input')).toHaveValue(/^\d{4}-\d{2}$/);

  // Старые разделы доступны из меню в шапке.
  await page.click('#menu-btn');
  await expect(page.locator('[data-modal-action="open-secondary"][data-tab="backup"]')).toContainText(
    'Настройки',
  );
  await page.click('[data-modal-action="open-secondary"][data-tab="debt"]');
  await expect(page.locator('#carousel-profit-card')).toBeAttached();

  // Нет горизонтального переполнения на мобильном экране.
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Операции: пополнение кредитки (income) и перевод со счёта на карту (transfer) с откатом', async ({
  page,
}) => {
  page.on('dialog', function (dialog) {
    dialog.accept();
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Счёт и кредитная карта с долгом 5000.
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toContainText('10 000 ₽');

  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Кредитка');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // 1. Пополнение кредитной карты через income (в списке есть и счёт, и карта).
  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '1500');
  await page.selectOption('#tx-type', 'income');
  await expect(page.locator('#tx-source option[value="card:1"]')).toHaveCount(1);
  await expect(page.locator('#tx-source option[value="account:1"]')).toHaveCount(1);
  await page.selectOption('#tx-source', 'card:1');
  await page.selectOption('#tx-category', 'Переводы');
  await page.fill('#tx-merchant', 'Пополнение');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const incomeItem = page.locator('.tx-item', { hasText: 'Пополнение' });
  await expect(incomeItem).toContainText('Погашение: Кредитка');
  await expect(incomeItem).toContainText('+1 500 ₽');

  let state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.cards.find((c) => c.name === 'Кредитка').debt).toBe(3500);
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(10000);

  // Удаление пополнения возвращает долг.
  await incomeItem.locator('[data-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Пополнение' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    return Number(st.cards.find((c) => c.name === 'Кредитка').debt) === 5000;
  });

  // 2. Расход 300 для проверки аналитики.
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '300');
  await page.selectOption('#tx-category', 'Прочее');
  await page.fill('#tx-merchant', 'Расход');
  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('.tx-item', { hasText: 'Расход' })).toContainText('−300 ₽');

  // 3. Перевод со счёта на кредитную карту: Откуда — счёт, Куда — карта.
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '2000');
  await page.selectOption('#tx-type', 'transfer');
  await expect(page.locator('#tx-category-field')).toHaveClass(/hidden/);
  await expect(page.locator('#tx-source option[value="card:1"]')).toHaveCount(1);
  await expect(page.locator('#tx-source option[value="account:1"]')).toHaveCount(1);
  await page.selectOption('#tx-source', 'account:1');
  await expect(page.locator('#tx-to option[value="card:1"]')).toHaveCount(1);
  await page.selectOption('#tx-to', 'card:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const transferItem = page.locator('.tx-item', { hasText: 'Дебетовая → Кредитка' });
  await expect(transferItem).toContainText('Дебетовая → Кредитка');
  await expect(transferItem).toContainText('2 000 ₽');

  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(7700);
  expect(state.cards.find((c) => c.name === 'Кредитка').debt).toBe(3000);

  // Аналитика не считает transfer доходом/расходом: только расход 300.
  await page.click('[data-tab="analytics"]');
  await expect(page.locator('.money-stat.expense', { hasText: 'Расходы' })).toContainText(
    '300 ₽',
  );
  await expect(page.locator('.money-stat.income', { hasText: 'Доходы' })).toContainText('0 ₽');

  // 4. Удаление перевода откатывает и счёт, и долг карты.
  await page.click('[data-tab="operations"]');
  await transferItem.locator('[data-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Дебетовая → Кредитка' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const acc = st.accounts.find((a) => a.name === 'Дебетовая');
    const card = st.cards.find((c) => c.name === 'Кредитка');
    return Number(acc.balance) === 9700 && Number(card.debt) === 5000;
  });
});

test('Бухгалтерия: перевод с кредитки на НС, правка с чеком и синхронизация Карт с Операциями', async ({
  page,
}) => {
  page.on('dialog', function (dialog) {
    dialog.accept();
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Счета: дебетовый (id=1) и основной накопительный (id=2).
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toBeVisible();

  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Копилка');
  await page.selectOption('#account-type', 'savings');
  await page.fill('#account-balance', '50000');
  await page.check('#account-primary');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Копилка' })).toContainText('основной НС');

  // Кредитная карта с лимитом бесплатного вывода в грейс (шаблон Альфа 100 дней).
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="alfa100"]');
  await page.fill('#card-form input[name="name"]', 'Кредитка Альфа');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // 1. Перевод с кредитной карты на накопительный счёт.
  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.selectOption('#tx-type', 'transfer');
  await expect(page.locator('#tx-source option[value="card:1"]')).toHaveCount(1);
  await expect(page.locator('#tx-source option[value="account:2"]')).toHaveCount(1);
  await page.selectOption('#tx-source', 'card:1');
  // Ту же самую карту нельзя выбрать получателем.
  await expect(page.locator('#tx-to option[value="card:1"]')).toHaveCount(0);
  await expect(page.locator('#tx-to option[value="account:2"]')).toHaveCount(1);
  await page.selectOption('#tx-to', 'account:2');
  await page.fill('#tx-amount', '3000');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const cardToAcc = page.locator('.tx-item', { hasText: 'Кредитка Альфа' }).filter({
    hasText: 'Копилка',
  });
  await expect(cardToAcc.locator('.tx-badge')).toContainText(
    '💳 Кредитка Альфа → 🏦 Копилка',
  );
  await expect(cardToAcc).toContainText('3 000 ₽');

  let state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  let cardNow = state.cards.find((c) => c.name === 'Кредитка Альфа');
  expect(cardNow.debt).toBe(8000);
  expect(cardNow.cash_allowance_used).toBe(3000);
  expect(state.accounts.find((a) => a.name === 'Копилка').balance).toBe(53000);

  await cardToAcc.locator('[data-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Копилка' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    const acc = st.accounts.find((a) => a.name === 'Копилка');
    return (
      Number(card.debt) === 5000 &&
      Number(card.cash_allowance_used) === 0 &&
      Number(acc.balance) === 50000
    );
  });

  // 2. Редактирование операции с QR-чеком: сумма, категория и счёт меняются, чек остаётся.
  await page.click('[data-action="add-transaction"]');
  await page.selectOption('#tx-category', 'Прочее');
  await page.fill('#receipt-qr-text', QR_STR);
  await page.click('[data-modal-action="receipt-parse-paste"]');
  await expect(page.locator('#receipt-pending-preview')).toContainText('Чек распознан');
  await expect(page.locator('#tx-amount')).toHaveValue('3450');
  await page.fill('#tx-merchant', 'Чек-правка');
  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const createdTx = await page.evaluate(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    return st.transactions.find((t) => t.merchant === 'Чек-правка') || null;
  });
  expect(createdTx).toBeTruthy();
  expect(createdTx.receipt_json.qr_raw).toBe(QR_STR);
  expect(createdTx.receipt_json.fn).toBe(QR_FN);

  const receiptItem = page.locator('.tx-item', { hasText: 'Чек-правка' });
  await expect(receiptItem).toContainText('−3 450 ₽');
  await receiptItem.locator('[data-action="edit-transaction"]').click();
  await expect(page.locator('#transaction-form')).toBeVisible();
  await expect(page.locator('#tx-amount')).toHaveValue('3450');
  await expect(page.locator('#tx-merchant')).toHaveValue('Чек-правка');
  await expect(page.locator('#tx-source')).toHaveValue('account:1');
  await expect(page.locator('#tx-date')).toHaveValue(createdTx.date);
  await expect(page.locator('#transaction-form button[type="submit"]')).toContainText(
    'Сохранить изменения',
  );
  await page.fill('#tx-amount', '4000');
  await page.selectOption('#tx-category', 'Кафе и рестораны');
  await page.selectOption('#tx-source', 'account:2');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const editedItem = page.locator('.tx-item', { hasText: 'Чек-правка' });
  await expect(editedItem).toContainText('−4 000 ₽');
  await expect(editedItem.locator('[data-action="open-receipt"]')).toHaveCount(1);
  await editedItem.locator('[data-action="open-receipt"]').click();
  const receiptModal = page.locator('#modal-root .modal');
  await expect(receiptModal).toContainText(QR_FN);
  await receiptModal.locator('.modal-close').click();

  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  const editedTx = state.transactions.find((t) => t.id === createdTx.id);
  expect(editedTx.amount).toBe(4000);
  expect(editedTx.category).toBe('Кафе и рестораны');
  expect(editedTx.account_id).toBe(2);
  expect(editedTx.card_id).toBeNull();
  expect(editedTx.receipt_json.qr_raw).toBe(QR_STR);
  expect(editedTx.receipt_json.fn).toBe(QR_FN);
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(10000);
  expect(state.accounts.find((a) => a.name === 'Копилка').balance).toBe(46000);

  // Удаление правленой операции возвращает баланс счёта.
  await editedItem.locator('[data-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Чек-правка' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    return Number(st.accounts.find((a) => a.name === 'Копилка').balance) === 50000;
  });

  // 3a. Быстрая трата из «Карт» автоматически появляется в «Операциях» без дублей.
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-spend"]');
  await expect(page.locator('#spend-form')).toBeVisible();
  await expect(page.locator('#spend-category')).toHaveValue('Прочее');
  await page.selectOption('#spend-category', 'Продукты');
  await page.fill('#spend-form input[name="amount"]', '777');
  await page.click('#spend-form button[type="submit"]');
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    return Boolean(card && Number(card.debt) === 5777);
  });
  await page.click('[data-tab="operations"]');
  const spendItem = page.locator('.tx-item', { hasText: 'Продукты' });
  await expect(spendItem).toHaveCount(1);
  await expect(spendItem).toContainText('−777 ₽');
  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.transactions.filter((t) => t.type === 'expense' && t.amount === 777).length).toBe(
    1,
  );
  expect(state.cards.find((c) => c.name === 'Кредитка Альфа').debt).toBe(5777);
  await spendItem.locator('[data-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Продукты' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    return (
      Number(card.debt) === 5000 &&
      st.transactions.filter((t) => t.amount === 777).length === 0
    );
  });

  // 3b. Погашение из «Карт»: по умолчанию списание с основного НС → transfer в ленте.
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="pay"]');
  await expect(page.locator('#pay-form')).toBeVisible();
  await expect(page.locator('#pay-account')).toHaveValue('2');
  await page.check('#pay-form input[name="mode"][value="partial"]');
  await page.fill('#pay-form input[name="amount"]', '2000');
  await page.click('#pay-form button[type="submit"]');
  await expect(page.locator('#pay-form')).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    const acc = st.accounts.find((a) => a.name === 'Копилка');
    return Number(card.debt) === 3000 && Number(acc.balance) === 48000;
  });
  await page.click('[data-tab="operations"]');
  const payTransferItem = page.locator('.tx-item', { hasText: 'Копилка → Кредитка Альфа' });
  await expect(payTransferItem).toHaveCount(1);
  await expect(payTransferItem).toContainText('2 000 ₽');
  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(
    state.transactions.filter((t) => t.type === 'transfer' && t.amount === 2000).length,
  ).toBe(1);
  expect(state.transactions.find((t) => t.type === 'transfer' && t.amount === 2000).account_id).toBe(2);

  await payTransferItem.locator('[data-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Копилка → Кредитка Альфа' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    const acc = st.accounts.find((a) => a.name === 'Копилка');
    return Number(card.debt) === 5000 && Number(acc.balance) === 50000;
  });

  // 3c. Погашение «извне» создаёт income (пополнение карты) без списания счёта.
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="pay"]');
  await expect(page.locator('#pay-account')).toHaveValue('2');
  await page.selectOption('#pay-account', '');
  await page.check('#pay-form input[name="mode"][value="partial"]');
  await page.fill('#pay-form input[name="amount"]', '500');
  await page.click('#pay-form button[type="submit"]');
  await expect(page.locator('#pay-form')).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    const acc = st.accounts.find((a) => a.name === 'Копилка');
    return Number(card.debt) === 4500 && Number(acc.balance) === 50000;
  });
  await page.click('[data-tab="operations"]');
  const externalPayItem = page.locator('.tx-item', { hasText: 'Погашение: Кредитка Альфа' });
  await expect(externalPayItem).toHaveCount(1);
  await expect(externalPayItem).toContainText('+500 ₽');
  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.transactions.filter((t) => t.type === 'income' && t.amount === 500).length).toBe(1);
  expect(state.transactions.find((t) => t.type === 'income' && t.amount === 500).account_id).toBeNull();

  await externalPayItem.locator('[data-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Погашение: Кредитка Альфа' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    return Number(st.cards.find((c) => c.name === 'Кредитка Альфа').debt) === 5000;
  });

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Чек: вставка QR в + Операция, проверка товаров по токену и карточка чека', async ({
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

  // Мок ответа API проверки чеков на уровне локального бэкенда.
  await page.evaluate(function () {
    const backend = window.CardMinderBackend;
    const orig = backend.invoke.bind(backend);
    window.__receiptFetches = [];
    backend.invoke = async function (name, input) {
      if (name === 'fetchReceiptDetails') {
        window.__receiptFetches.push(input);
        return {
          ok: true,
          merchant: 'ООО Ромашка',
          items: [
            { name: 'Молоко 3,2%', price: 100, quantity: 2, sum: 200 },
            { name: 'Хлеб', price: 50, quantity: 1, sum: 50 },
          ],
          total: 3450,
          category_suggestion: 'Продукты',
        };
      }
      return orig(name, input);
    };
  });

  // Счёт для списания.
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toBeVisible();

  // Токен проверки чеков в настройках.
  await openSecondary(page, 'backup');
  await expect(page.locator('body')).toContainText('Проверка чеков');
  await page.fill('#receipt-api-token', 'test-receipt-token');
  await page.click('[data-action="save-receipt-token"]');
  await expect(page.locator('body')).toContainText('токен задан');
  const maskedState = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(maskedState.settings.receipt_api_token).toBeUndefined();
  expect(maskedState.settings.receipt_api_token_set).toBe(true);
  await page.click('[data-tab="operations"]');

  // Вставка QR-строки в модалку + Операция.
  await page.click('[data-action="add-transaction"]');
  await page.selectOption('#tx-category', 'Прочее');
  const qr = QR_STR;
  // Копия строки QR из буфера (например, со встроенного сканера iPhone)
  // распознаётся одной кнопкой и подставляет сумму/дату.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(function (text) {
    return navigator.clipboard.writeText(text);
  }, qr);
  await page.click('[data-modal-action="receipt-paste-clipboard"]');
  await expect(page.locator('#receipt-pending-preview')).toContainText('Чек распознан');
  await expect(page.locator('#tx-amount')).toHaveValue('3450');
  await expect(page.locator('#tx-date')).toHaveValue('2026-12-25');
  await page.click('[data-modal-action="receipt-clear"]');
  await page.evaluate(function () {
    window.__receiptFetches = [];
  });
  await page.selectOption('#tx-category', 'Прочее');

  // Ручная вставка строки QR в поле и кнопка «Распознать».
  await page.fill('#receipt-qr-text', qr);
  await page.click('[data-modal-action="receipt-parse-paste"]');
  await expect(page.locator('#receipt-pending-preview')).toContainText('Чек распознан');
  await expect(page.locator('#receipt-pending-preview')).toContainText('ФН ' + QR_FN);
  await expect(page.locator('#tx-amount')).toHaveValue('3450');
  await expect(page.locator('#tx-date')).toHaveValue('2026-12-25');

  // Опциональная проверка по токену подтянула магазин, позиции и категорию.
  await expect(page.locator('#tx-merchant')).toHaveValue('ООО Ромашка');
  await expect(page.locator('#tx-category')).toHaveValue('Продукты');
  await expect(page.locator('#receipt-pending-preview')).toContainText('Товаров в чеке: 2');
  const fetches = await page.evaluate(function () {
    return window.__receiptFetches;
  });
  expect(fetches.length).toBe(1);
  expect(fetches[0].qr_raw).toBe(qr);
  expect(fetches[0].token).toBeUndefined();

  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);

  // В ленте есть иконка чека 🧾, по клику — реквизиты и позиции.
  const txItem = page.locator('.tx-item', { hasText: 'ООО Ромашка' });
  await expect(txItem).toContainText('−3 450 ₽');
  await txItem.locator('[data-action="open-receipt"]').click();
  const modal = page.locator('#modal-root .modal');
  await expect(modal).toContainText('ООО Ромашка');
  await expect(modal).toContainText(QR_FN);
  await expect(modal).toContainText('123456');
  await expect(modal).toContainText(QR_FP);
  await expect(modal).toContainText('Молоко 3,2%');
  await expect(modal).toContainText('Хлеб');
  const uploadBtn = modal.locator('[data-modal-action="receipt-upload-photo"]');
  await expect(uploadBtn).toContainText('Прикрепить фото чека (Яндекс Диск)');
  await expect(uploadBtn).toBeDisabled();

  // Баланс счёта уменьшился на сумму чека.
  const state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(6550);
  expect(state.transactions.find((t) => t.merchant === 'ООО Ромашка').receipt_json.fn).toBe(
    QR_FN,
  );
});

test('Telegram Mini App: валидный initData → облачный режим без локального сейфа', async ({
  page,
  context,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', function (msg) {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });

  // Внешний telegram-web-app.js блокируем: Telegram-контекст инжектим сами,
  // как это делает Telegram на iOS (TelegramWebviewProxy + initData).
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });

  const state = {
    today: '2026-12-25',
    owners: [
      { key: 'me', label: 'Я' },
      { key: 'wife', label: 'Жена' },
      { key: 'father', label: 'Отец' },
    ],
    cards: [
      {
        id: 1,
        name: 'Карта для карусели',
        owner: 'me',
        owner_label: 'Я',
        type: 'floating_grace',
        type_label: 'Плавающий грейс',
        grace_days: 100,
        debt: 100000,
        amount_due: 100000,
        active: true,
        due_date: '2027-01-24',
        due_date_effective: '2027-01-24',
        days_left: 30,
        status_text: 'Через 30 дн.',
        urgency: 'green',
        credit_limit: 0,
        cash_allowance_limit: 0,
        cash_allowance_remaining: 0,
        is_frozen: false,
        pick_due_date: '2027-01-24',
        pick_free_days: 30,
        grace_penalty: 0,
      },
    ],
    subscriptions: [],
    subscription_summary: {
      total: 0,
      active_count: 0,
      trial_count: 0,
      paused_count: 0,
      long_term_count: 0,
      monthly_load: 0,
      long_term_total: 0,
    },
    settings: {
      rate: 16.5,
      savings_override: null,
      notification_hour_msk: 10,
      report_enabled: true,
    },
    history: [],
    savings_history: [],
    notification_timeline: [],
    notification_timelines: { d30: [], d90: [], d180: [] },
    payment_calendar: [],
    cash_gap_forecast: [],
    notification_log: [],
    totals: {
      total: 100000,
      by_owner: { me: 100000, wife: 0, father: 0 },
      active_counts: { me: 1, wife: 0, father: 0 },
    },
    savings: {
      rate: 16.5,
      savings_override: null,
      amount: 100000,
      balance: 100000,
      days_in_month: 31,
      day_of_month: 25,
      daily: 45.21,
      monthly: 1401.37,
      accumulated: 1130.14,
    },
    carousel_profit: {
      total_grace_debt: 100000,
      working_amount: 100000,
      monthly_profit: 1375,
      until_due_profit: 2712.33,
      rate: 16.5,
    },
    card_types: {},
    mini_app_url: 'https://example.com/',
    owner_id: 1,
  };

  await page.addInitScript(function (payload) {
    window.__serverlessCalls = [];
    window.Telegram = {
      WebApp: {
        initData:
          'user=' +
          encodeURIComponent(JSON.stringify({ id: 1, first_name: 'Owner' })) +
          '&auth_date=1&hash=' +
          'a'.repeat(64),
        initDataUnsafe: { user: { id: 1, first_name: 'Owner' }, auth_date: 1 },
        platform: 'ios',
        colorScheme: 'dark',
        themeParams: {},
        safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        ready: function () {},
        expand: function () {},
        disableVerticalSwipes: function () {},
        BackButton: {
          onClick: function () {},
          show: function () {},
          hide: function () {},
        },
        HapticFeedback: {
          notificationOccurred: function () {},
          selectionChanged: function () {},
          impactOccurred: function () {},
        },
        onEvent: function () {},
        setHeaderColor: function () {},
        setBackgroundColor: function () {},
        Serverless: {
          call: function (name, input, cb) {
            window.__serverlessCalls.push(name);
            if (name === 'getState') {
              cb(null, payload);
              return;
            }
            cb({ message: 'not implemented' });
          },
        },
      },
    };
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
  }, state);

  await page.goto('/#tgWebAppData=user%3D%7B%22id%22%3A1%7D', { waitUntil: 'load' });

  // Облачный режим: нет экрана создания локального сейфа, приложение отрисовано.
  await expect(page.locator('#vault-pass')).toHaveCount(0);
  await expect(page.locator('.tabbar')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[data-action="open-payment-picker"]')).toBeVisible();

  // Состояние запрошено из облака через tg.Serverless.call.
  const calls = await page.evaluate(function () {
    return window.__serverlessCalls;
  });
  expect(calls).toContain('getState');

  // Плашка «Профит от карусели» работает и в Telegram Mini App (облачный getState).
  await openSecondary(page, 'debt');
  const tgProfit = page.locator('#carousel-profit-card');
  await expect(tgProfit).toBeVisible({ timeout: 10000 });
  await expect(tgProfit).toContainText('Профит от карусели');
  await expect(tgProfit).toContainText('~1 375 ₽/мес');
  await expect(tgProfit).toContainText('В грейсе: 100 000 ₽');

  // Кнопка «Проверить облачный доступ владельца» в настройках: у владельца
  // облако остаётся доступным, красной ошибки нет.
  await openSecondary(page, 'backup');
  await expect(page.locator('#owner-cloud-access-card')).toBeVisible();
  await page.click('#owner-cloud-access-card [data-action="check-owner-cloud-access"]');
  await expect(page.locator('body')).not.toContainText('Не удалось загрузить данные');
  await expect(page.locator('#owner-cloud-access-card')).toBeVisible();
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return window.__serverlessCalls.filter(function (n) {
          return n === 'getState';
        }).length;
      });
    })
    .toBeGreaterThanOrEqual(2);

  // Без необработанных исключений.
  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

test('Яндекс OAuth: #access_token в обычном браузере → окно копирования токена', async ({
  page,
  context,
}) => {
  const pageErrors = [];
  const consoleMessages = [];
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  page.on('console', function (msg) {
    consoleMessages.push(msg.text());
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/#access_token=yandex-e2e-token-123&expires_in=3600', {
    waitUntil: 'load',
  });
  const modal = page.locator('#modal-root .modal');
  await expect(modal).toBeVisible({ timeout: 20000 });
  await expect(modal).toContainText('Ваш OAuth-токен Яндекс Диска');
  await expect(modal).toContainText('Скопируйте его и вставьте в Telegram Mini App');
  const tokenArea = page.locator('#yandex-manual-token');
  await expect(tokenArea).toHaveValue('yandex-e2e-token-123');
  const copyBtn = modal.locator('[data-modal-action="copy-yandex-manual-token"]');
  await expect(copyBtn).toContainText('📋 Скопировать токен');
  // Защитные meta-теги и отсутствие токена в хранилищах/логах.
  const metaReferrer = await page.evaluate(function () {
    const meta = document.querySelector('meta[name="referrer"]');
    return meta ? meta.getAttribute('content') : '';
  });
  expect(metaReferrer).toBe('no-referrer');
  const storageWhileOpen = await page.evaluate(function () {
    const ls = [];
    const ss = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      ls.push(k + '=' + localStorage.getItem(k));
    }
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      ss.push(k + '=' + sessionStorage.getItem(k));
    }
    return ls.join('\n') + '\n' + ss.join('\n');
  });
  expect(storageWhileOpen).not.toContain('yandex-e2e-token-123');
  // Хэш не затёрт молча, пока окно копирования открыто.
  const hashWhileOpen = await page.evaluate(function () {
    return window.location.hash;
  });
  expect(hashWhileOpen).toContain('access_token=yandex-e2e-token-123');

  await copyBtn.click();
  const clipboardText = await page.evaluate(function () {
    return navigator.clipboard.readText();
  });
  expect(clipboardText).toBe('yandex-e2e-token-123');
  await expect(copyBtn).toContainText('Токен скопирован');

  // Закрытие окна убирает токен из адресной строки и DOM.
  await modal.locator('.modal-close[data-modal-action="close"]').click();
  await expect(page.locator('#modal-root .modal')).toHaveCount(0);
  await expect(page.locator('#yandex-manual-token')).toHaveCount(0);
  const hashAfterClose = await page.evaluate(function () {
    return window.location.hash;
  });
  expect(hashAfterClose).not.toContain('access_token');
  const storageAfterClose = await page.evaluate(function () {
    const all = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      all.push(k + '=' + localStorage.getItem(k));
    }
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      all.push(k + '=' + sessionStorage.getItem(k));
    }
    return all.join('\n');
  });
  expect(storageAfterClose).not.toContain('yandex-e2e-token-123');
  expect(consoleMessages.join('\n')).not.toContain('yandex-e2e-token-123');
  expect(pageErrors).toEqual([]);
});

test('Telegram Mini App: не-владелец → приватный локальный режим, меню ☰ и проверка облака', async ({
  page,
  context,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', function (msg) {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });

  await page.addInitScript(function () {
    window.__serverlessCalls = [];
    window.Telegram = {
      WebApp: {
        initData:
          'user=' +
          encodeURIComponent(JSON.stringify({ id: 777, first_name: 'Community' })) +
          '&auth_date=1&hash=' +
          'a'.repeat(64),
        initDataUnsafe: { user: { id: 777, first_name: 'Community' }, auth_date: 1 },
        platform: 'ios',
        colorScheme: 'dark',
        themeParams: {},
        safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        ready: function () {},
        expand: function () {},
        disableVerticalSwipes: function () {},
        BackButton: {
          onClick: function () {},
          show: function () {},
          hide: function () {},
        },
        HapticFeedback: {
          notificationOccurred: function () {},
          selectionChanged: function () {},
          impactOccurred: function () {},
        },
        onEvent: function () {},
        setHeaderColor: function () {},
        setBackgroundColor: function () {},
        setBottomBarColor: function () {},
        openLink: function () {},
        Serverless: {
          call: function (name, input, cb) {
            window.__serverlessCalls.push(name);
            if (name === 'getState') {
              cb({
                message: 'Доступ разрешён только владельцу.',
                type: 'ENDPOINT_ERROR',
                parameters: { code: 'FORBIDDEN' },
              });
              return;
            }
            cb({ message: 'not implemented' });
          },
        },
      },
    };
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
  });

  await page.goto('/#tgWebAppData=user%3D%7B%22id%22%3A777%7D', { waitUntil: 'load' });

  // Бесшовный переход: нет красной ошибки, показан локальный сейф и плашка.
  await expect(page.locator('body')).not.toContainText('Не удалось загрузить данные');
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  const banner = page.locator('.private-mode-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Приватный режим:');
  await expect(banner).toContainText(
    'ваши данные шифруются и хранятся локально на вашем устройстве',
  );
  await expect(banner).toContainText(
    'подключите ваш Яндекс или Google Диск в настройках',
  );
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return localStorage.getItem('cardminder_tg_local_mode_777');
      });
    })
    .toBe('1');

  // Меню ☰ доступно до разблокировки сейфа: настройки, справка, сброс.
  await expect(page.locator('#menu-btn')).toBeVisible();
  await page.click('#menu-btn');
  await expect(page.locator('.modal')).toBeVisible();
  await expect(page.locator('[data-modal-action="menu-help"]')).toBeVisible();
  await expect(page.locator('[data-modal-action="local-reset-open"]')).toBeVisible();
  await page.click('[data-modal-action="open-secondary"][data-tab="backup"]');
  await expect(page.locator('#modal-root')).toContainText('Настройки');
  const lockedCheckBtn = page.locator('[data-modal-action="check-owner-cloud-access"]');
  await expect(lockedCheckBtn).toContainText('Проверить облачный доступ владельца');
  // Проверка облака не-владельцем из модалки настроек: без красной ошибки,
  // приложение возвращается к локальному сейфу, модалка закрыта.
  await lockedCheckBtn.click();
  await expect(page.locator('#modal-root .modal')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Не удалось загрузить данные');
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return localStorage.getItem('cardminder_tg_local_mode_777');
      });
    })
    .toBe('1');
  await expect(page.locator('.private-mode-banner')).toBeVisible();

  await page.click('#menu-btn');
  await page.click('[data-modal-action="menu-help"]');
  await expect(page.locator('#modal-root')).toContainText('Справка CardMinder');
  await page.locator('#modal-root .modal-close[data-modal-action="close"]').click();

  await page.click('#menu-btn');
  await page.click('[data-modal-action="local-reset-open"]');
  await expect(page.locator('#modal-root')).toContainText('Сброс локальных данных');
  await page.locator('#modal-root .modal-close[data-modal-action="close"]').click();

  // Создание локального сейфа, карта и операция работают в приватном режиме.
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 25000 });

  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Карта сообщества');
  await page.fill('#card-form input[name="debt"]', '1000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('body')).toContainText('Карта сообщества');

  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '500');
  await page.selectOption('#tx-category', 'Продукты');
  await page.fill('#tx-merchant', 'Тест операции');
  await page.selectOption('#tx-source', 'card:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('.tx-item', { hasText: 'Тест операции' })).toContainText('−500 ₽');

  // Меню ☰ и после входа; в настройках есть проверка облачного доступа владельца.
  await page.click('#menu-btn');
  await expect(page.locator('[data-modal-action="open-secondary"][data-tab="debt"]')).toBeVisible();
  await page.click('[data-modal-action="open-secondary"][data-tab="backup"]');
  await expect(page.locator('#owner-cloud-access-card')).toBeVisible();
  await expect(
    page.locator('#owner-cloud-access-card [data-action="check-owner-cloud-access"]'),
  ).toContainText('Проверить облачный доступ владельца');
  await page.click('#owner-cloud-access-card [data-action="check-owner-cloud-access"]');

  // Не-владельцу облако недоступно: снова локальный режим, без красной ошибки.
  await expect(page.locator('body')).not.toContainText('Не удалось загрузить данные');
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return localStorage.getItem('cardminder_tg_local_mode_777');
      });
    })
    .toBe('1');
  const callsAfterCheck = await page.evaluate(function () {
    return window.__serverlessCalls;
  });
  expect(callsAfterCheck.filter(function (n) { return n === 'getState'; }).length).toBe(3);

  // Повторный вход с флагом не делает облачный getState; данные сейфа на месте.
  await page.reload({ waitUntil: 'load' });
  const card = page.locator('.card-name', { hasText: 'Карта сообщества' });
  const unlock = page.locator('#vault-pass');
  await expect
    .poll(async function () {
      return (await card.count()) + (await unlock.count());
    })
    .toBeGreaterThan(0);
  if (await unlock.isVisible()) {
    await page.fill('#vault-pass', PASSPHRASE);
    await page.click('[data-action="vault-unlock"]');
  }
  await expect(card).toBeVisible({ timeout: 25000 });
  const callsAfterReload = await page.evaluate(function () {
    return window.__serverlessCalls;
  });
  expect(callsAfterReload).not.toContain('getState');
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return localStorage.getItem('cardminder_tg_local_mode_777');
      });
    })
    .toBe('1');

  // Сброс локальных данных из меню ☰ очищает сейф и возвращает к созданию нового.
  await page.click('#menu-btn');
  await page.click('[data-modal-action="local-reset-open"]');
  await expect(page.locator('#modal-root')).toContainText('Сброс локальных данных');
  await page.click('[data-modal-action="local-reset-do"]');
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 25000 });
  await expect(page.locator('body')).toContainText('Создайте сейф');
  await expect(page.locator('.private-mode-banner')).toBeVisible();
  await expect(page.locator('#menu-btn')).toBeVisible();

  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

test('Поддержка проекта: PWA — window.open, офлайн-тост и карточка в настройках', async ({
  page,
  context,
}) => {
  const pageErrors = [];
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  await openLocalDonateSettings(page, context);
  const card = page.locator('#donate-card');
  await expect(card).toContainText('Поддержать развитие CardMinder');
  await expect(card).toContainText(
    'Приложение полностью бесплатное. Добровольный донат помогает развивать проект.',
  );
  const donateBtn = card.locator('[data-action="open-donate"]');
  await expect(donateBtn).toHaveText('Поддержать');

  await page.evaluate(function () {
    window.__openedDonate = [];
    window.open = function (url, target, features) {
      window.__openedDonate.push({ url: url, target: target, features: features });
      return { closed: false };
    };
  });
  await donateBtn.click();
  const opened = await page.evaluate(function () {
    return window.__openedDonate;
  });
  expect(opened).toEqual([
    {
      url: 'https://pay.cloudtips.ru/p/a0b85197',
      target: '_blank',
      features: 'noopener,noreferrer',
    },
  ]);

  // Офлайн: клик не ломает интерфейс, показывает понятный тост и не открывает окно.
  await page.evaluate(function () {
    Object.defineProperty(window.navigator, 'onLine', {
      value: false,
      configurable: true,
    });
    const toast = document.getElementById('toast');
    if (toast) toast.textContent = '';
  });
  await donateBtn.click();
  await expect(page.locator('#toast')).toContainText(
    'Для перехода на страницу поддержки нужен интернет',
  );
  const openedAfterOffline = await page.evaluate(function () {
    return window.__openedDonate.length;
  });
  expect(openedAfterOffline).toBe(1);
  await expect(card).toBeVisible();
  await expect(donateBtn).toBeEnabled();
  await page.evaluate(function () {
    Object.defineProperty(window.navigator, 'onLine', {
      value: true,
      configurable: true,
    });
  });
  expect(pageErrors).toEqual([]);
});

test('Поддержка проекта: Telegram Mini App — openLink(url, { try_instant_view: false })', async ({
  page,
  context,
}) => {
  await openLocalDonateSettings(page, context);
  await page.evaluate(function () {
    window.__tgOpenCalls = [];
    window.__openedDonate = [];
    window.open = function () {
      window.__openedDonate.push(Array.from(arguments));
      return {};
    };
    window.Telegram = {
      WebApp: {
        openLink: function (url, options) {
          window.__tgOpenCalls.push({ url: url, options: options });
        },
      },
    };
  });
  await page.locator('#donate-card [data-action="open-donate"]').click();
  const calls = await page.evaluate(function () {
    return {
      tg: window.__tgOpenCalls,
      webOpen: window.__openedDonate.length,
    };
  });
  expect(calls.tg).toEqual([
    {
      url: 'https://pay.cloudtips.ru/p/a0b85197',
      options: { try_instant_view: false },
    },
  ]);
  expect(calls.webOpen).toBe(0);
});

test('Поддержка проекта: Android APK — CardMinderAndroid.openExternalUrl(url)', async ({
  page,
  context,
}) => {
  await openLocalDonateSettings(page, context);
  await page.evaluate(function () {
    window.__androidDonateUrls = [];
    window.__openedDonate = [];
    window.open = function () {
      window.__openedDonate.push(Array.from(arguments));
      return {};
    };
    window.CardMinderAndroid = {
      openExternalUrl: function (url) {
        window.__androidDonateUrls.push(url);
      },
    };
  });
  await page.locator('#donate-card [data-action="open-donate"]').click();
  const calls = await page.evaluate(function () {
    return {
      android: window.__androidDonateUrls,
      webOpen: window.__openedDonate.length,
    };
  });
  expect(calls.android).toEqual(['https://pay.cloudtips.ru/p/a0b85197']);
  expect(calls.webOpen).toBe(0);
});

test('Telegram Mini App: режим синхронизации/бэкапов и автовыгрузка на Яндекс Диск', async ({
  page,
  context,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', function (msg) {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });

  const state = {
    today: '2026-12-25',
    owners: [
      { key: 'me', label: 'Я' },
      { key: 'wife', label: 'Жена' },
      { key: 'father', label: 'Отец' },
    ],
    cards: [
      {
        id: 1,
        name: 'Карта для синхронизации',
        owner: 'me',
        owner_label: 'Я',
        type: 'floating_grace',
        type_label: 'Плавающий грейс',
        grace_days: 100,
        debt: 100000,
        amount_due: 100000,
        active: true,
        due_date: '2027-01-24',
        due_date_effective: '2027-01-24',
        days_left: 30,
        status_text: 'Через 30 дн.',
        urgency: 'green',
        credit_limit: 0,
        cash_allowance_limit: 0,
        cash_allowance_remaining: 0,
        is_frozen: false,
        pick_due_date: '2027-01-24',
        pick_free_days: 30,
        grace_penalty: 0,
      },
    ],
    subscriptions: [],
    subscription_summary: {
      total: 0,
      active_count: 0,
      trial_count: 0,
      paused_count: 0,
      long_term_count: 0,
      monthly_load: 0,
      long_term_total: 0,
    },
    settings: {
      rate: 16.5,
      savings_override: null,
      notification_hour_msk: 10,
      report_enabled: true,
      yandex_backup_mode: 'telegram',
      yandex_backup_token_set: false,
      yandex_backup_last_sync: null,
    },
    history: [],
    savings_history: [],
    notification_timeline: [],
    notification_timelines: { d30: [], d90: [], d180: [] },
    payment_calendar: [],
    cash_gap_forecast: [],
    notification_log: [],
    totals: {
      total: 100000,
      by_owner: { me: 100000, wife: 0, father: 0 },
      active_counts: { me: 1, wife: 0, father: 0 },
    },
    savings: {
      rate: 16.5,
      savings_override: null,
      amount: 100000,
      balance: 100000,
      days_in_month: 31,
      day_of_month: 25,
      daily: 45.21,
      monthly: 1401.37,
      accumulated: 1130.14,
    },
    carousel_profit: {
      total_grace_debt: 100000,
      working_amount: 100000,
      monthly_profit: 1375,
      until_due_profit: 2712.33,
      rate: 16.5,
    },
    card_types: {},
    mini_app_url: 'https://example.com/',
    owner_id: 1,
  };

  await page.addInitScript(function (payload) {
    window.__serverlessCalls = [];
    window.__serverlessLog = [];
    window.__openLinks = [];
    window.confirm = function () {
      return true;
    };
    function sanitize(settings) {
      const copy = Object.assign({}, settings);
      delete copy.yandex_backup_token;
      delete copy.receipt_api_token;
      return copy;
    }
    window.Telegram = {
      WebApp: {
        initData:
          'user=' +
          encodeURIComponent(JSON.stringify({ id: 1, first_name: 'Owner' })) +
          '&auth_date=1&hash=' +
          'a'.repeat(64),
        initDataUnsafe: { user: { id: 1, first_name: 'Owner' }, auth_date: 1 },
        platform: 'ios',
        colorScheme: 'dark',
        themeParams: {},
        safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        ready: function () {},
        expand: function () {},
        disableVerticalSwipes: function () {},
        BackButton: {
          onClick: function () {},
          show: function () {},
          hide: function () {},
        },
        HapticFeedback: {
          notificationOccurred: function () {},
          selectionChanged: function () {},
          impactOccurred: function () {},
        },
        onEvent: function () {},
        setHeaderColor: function () {},
        setBackgroundColor: function () {},
        openLink: function (url) {
          window.__openLinks.push(String(url));
        },
        Serverless: {
          call: function (name, input, cb) {
            window.__serverlessCalls.push(name);
            window.__serverlessLog.push({ name: name, input: input || {} });
            if (name === 'getState') {
              cb(null, payload);
              return;
            }
            if (name === 'saveSettings') {
              if (input && input.yandex_backup_mode) {
                payload.settings.yandex_backup_mode =
                  input.yandex_backup_mode === 'yandex_disk' ? 'yandex_disk' : 'telegram';
              }
              if (
                input &&
                Object.prototype.hasOwnProperty.call(input, 'yandex_backup_token')
              ) {
                payload.settings.yandex_backup_token_set = Boolean(
                  String(input.yandex_backup_token || '').trim(),
                );
              }
              cb(null, { settings: sanitize(payload.settings) });
              return;
            }
            if (name === 'syncBackupToYandex') {
              payload.settings.yandex_backup_last_sync = {
                at: '2026-12-25T20:10:00.000Z',
                ok: true,
                path: 'app:/backups/cardminder-tg-sync.json',
                cards: 1,
              };
              cb(null, {
                ok: true,
                synced: true,
                at: '2026-12-25T20:10:00.000Z',
                path: 'app:/backups/cardminder-tg-sync.json',
                cards: 1,
              });
              return;
            }
            cb({ message: 'not implemented' });
          },
        },
      },
    };
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
  }, state);

  await page.goto('/#tgWebAppData=user%3D%7B%22id%22%3A1%7D', { waitUntil: 'load' });
  await expect(page.locator('.tabbar')).toBeVisible({ timeout: 20000 });

  // Настройки → Синхронизация и бэкапы в облачном Telegram-режиме.
  await openSecondary(page, 'backup');
  const settingsView = page.locator('#view');
  await expect(settingsView).toContainText('☁️ Синхронизация и бэкапы');
  const modeTelegram = page.locator('[data-action="set-sync-mode"][data-mode="telegram"]');
  const modeYandex = page.locator('[data-action="set-sync-mode"][data-mode="yandex_disk"]');
  await expect(modeTelegram).toHaveClass(/active/);
  await expect(modeTelegram).toHaveAttribute('aria-checked', 'true');
  await expect(modeYandex).toHaveAttribute('aria-checked', 'false');
  await expect(settingsView).toContainText(
    'Данные автоматически доступны на всех ваших устройствах внутри Telegram. Раз в неделю бот присылает резервный JSON-файл в личный чат. Чтобы перенести данные в PWA или APK, используйте ручной экспорт/импорт',
  );
  await expect(page.locator('#yandex-backup-token')).toHaveCount(0);

  // Вариант Б: подсказка и блок токена раскрываются.
  await modeYandex.click();
  await expect(modeYandex).toHaveClass(/active/);
  await expect(modeYandex).toHaveAttribute('aria-checked', 'true');
  await expect(settingsView).toContainText('Сервер бота будет автоматически сохранять актуальный JSON-бэкап на ваш Яндекс Диск');
  await expect(settingsView).toContainText('Приложения/CardMinder/backups/cardminder-tg-sync.json');
  await expect(settingsView).toContainText('при ежедневном/недельном задании и по кнопке');
  await expect(settingsView).toContainText('в автономный PWA или Android APK');
  const tokenInput = page.locator('#yandex-backup-token');
  await expect(tokenInput).toBeVisible();
  await expect(tokenInput).toHaveAttribute('type', 'password');
  await expect(settingsView).toContainText('Статус токена: токен не задан');
  await expect(settingsView).toContainText('Последняя выгрузка: ещё не выгружался');
  await expect(page.locator('[data-action="clear-yandex-backup-token"]')).toHaveCount(0);
  await expect(page.locator('[data-action="sync-yandex-backup-now"]')).toBeDisabled();

  // Ссылка на получение OAuth-токена открывается через tg.openLink с Client ID проекта.
  await page.locator('[data-action="open-yandex-token-link"]').click();
  const openLinks = await page.evaluate(function () {
    return window.__openLinks;
  });
  expect(openLinks.length).toBe(1);
  expect(openLinks[0]).toContain('https://oauth.yandex.ru/authorize?response_type=token&client_id=');
  expect(openLinks[0]).toContain('client_id=fc908c9a6cb54b8bb14514c71d6025a4');
  expect(openLinks[0]).toContain('redirect_uri=' + encodeURIComponent('https://yandex.ru'));
  expect(openLinks[0]).not.toContain(encodeURIComponent('https://proshletsov.github.io/cardminder/'));

  // Сохранение токена (маскированное поле, токен не отображается в UI).
  await tokenInput.fill('yandex-e2e-token-123');
  await page.locator('[data-action="save-yandex-backup-token"]').click();
  await expect(settingsView).toContainText('Статус токена: токен задан');
  await expect(tokenInput).toHaveValue('');
  await expect(tokenInput).toHaveAttribute('placeholder', /токен сохранён/);
  await expect(settingsView).not.toContainText('yandex-e2e-token-123');
  await expect(page.locator('[data-action="clear-yandex-backup-token"]')).toBeVisible();
  await expect(page.locator('[data-action="sync-yandex-backup-now"]')).toBeEnabled();

  // «Выгрузить сейчас» → статус последней выгрузки с датой/временем и OK.
  await page.locator('[data-action="sync-yandex-backup-now"]').click();
  await expect(settingsView).toContainText('Последняя выгрузка: 25.12.2026 23:10 • OK');
  const callsAfterSync = await page.evaluate(function () {
    return window.__serverlessLog;
  });
  expect(callsAfterSync.some(function (c) { return c.name === 'syncBackupToYandex'; })).toBe(true);
  const tokenSaveCall = callsAfterSync.find(function (c) {
    return c.name === 'saveSettings' && c.input && c.input.yandex_backup_token;
  });
  expect(tokenSaveCall).toBeTruthy();
  expect(tokenSaveCall.input.yandex_backup_token).toBe('yandex-e2e-token-123');

  // Очистка токена.
  await page.locator('[data-action="clear-yandex-backup-token"]').click();
  await expect(settingsView).toContainText('Статус токена: токен не задан');
  await expect(page.locator('[data-action="clear-yandex-backup-token"]')).toHaveCount(0);
  await expect(page.locator('[data-action="sync-yandex-backup-now"]')).toBeDisabled();

  // Возврат к Варианту А: блок токена скрывается, подсказка меняется.
  await modeTelegram.click();
  await expect(modeTelegram).toHaveClass(/active/);
  await expect(settingsView).toContainText(
    'Данные автоматически доступны на всех ваших устройствах внутри Telegram. Раз в неделю бот присылает резервный JSON-файл в личный чат. Чтобы перенести данные в PWA или APK, используйте ручной экспорт/импорт',
  );
  await expect(page.locator('#yandex-backup-token')).toHaveCount(0);
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);

  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

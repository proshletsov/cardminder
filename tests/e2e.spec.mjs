// Лёгкий E2E smoke-тест CardMinder PWA (Chromium, мобильный вьюпорт 390x844).
// Проверяет: загрузку без ошибок, создание сейфа, добавление карты,
// регистрацию Service Worker и перезагрузку в offline.
// Запуск: npm run test:e2e (собирает dist-pwa и поднимает локальный сервер).

import { test, expect } from '@playwright/test';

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

  // 7. PWA с экрана «Домой» не должна тянуть внешний telegram-web-app.js.
  expect(telegramRequests).toEqual([]);
  // 8. Без необработанных исключений страницы.
  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

// Playwright E2E-конфиг CardMinder (smoke-тест собранной PWA).
// Запуск: npm run test:e2e (сначала собирает dist-pwa, потом поднимает сервер).

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 60000,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 390, height: 844 },
    ...devices['iPhone 13'],
    // Оставляем Chromium, но с мобильным вьюпортом/UA для репрезентативности.
    browserName: 'chromium',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node scripts/serve-pwa.mjs --port 4173 --dir dist-pwa',
    url: 'http://127.0.0.1:4173/index.html',
    reuseExistingServer: true,
    timeout: 30000,
  },
});

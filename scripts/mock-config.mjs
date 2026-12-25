// Публичный конфиг-заменитель для unit-тестов (scripts/mock-loader.mjs).
// В локальном окружении использует приватный tgcloud/lib/config.js (если он есть),
// в CI — безопасные тестовые значения без секретов.

let real = {};
try {
  real = await import('../tgcloud/lib/config.js');
} catch (err) {
  real = {};
}

export const OWNER_ID = Number.isFinite(Number(real.OWNER_ID)) ? Number(real.OWNER_ID) : 1;
export const MINI_APP_URL =
  typeof real.MINI_APP_URL === 'string' && real.MINI_APP_URL
    ? real.MINI_APP_URL
    : 'https://example.test/';
export const CARD_TYPE_LABELS =
  real.CARD_TYPE_LABELS && typeof real.CARD_TYPE_LABELS === 'object'
    ? real.CARD_TYPE_LABELS
    : {
        fixed_cycle: 'Фиксированный цикл',
        end_of_month_offset: 'Конец месяца − запас (старый)',
        end_of_month: 'Погашение до конца месяца',
        floating_grace: 'Плавающий грейс',
        tranche_grace: 'Траншевый грейс',
        tranche_monthly: 'Траншевый помесячный грейс',
        kubyshka: 'Кубышка',
        installment_schedule: 'График списаний',
      };

export const BOT_TOKEN_HMAC =
  typeof real.BOT_TOKEN_HMAC === 'string' ? real.BOT_TOKEN_HMAC : '';
export const NOTIFY_TOKEN = typeof real.NOTIFY_TOKEN === 'string' ? real.NOTIFY_TOKEN : '';
export const INITDATA_MAX_AGE_SEC =
  Number.isFinite(Number(real.INITDATA_MAX_AGE_SEC)) && Number(real.INITDATA_MAX_AGE_SEC) > 0
    ? Number(real.INITDATA_MAX_AGE_SEC)
    : 24 * 60 * 60;
export const GOOGLE_OAUTH_CLIENT_ID =
  typeof real.GOOGLE_OAUTH_CLIENT_ID === 'string' && real.GOOGLE_OAUTH_CLIENT_ID
    ? real.GOOGLE_OAUTH_CLIENT_ID
    : 'test-client-id.apps.googleusercontent.com';
export const GOOGLE_OAUTH_CLIENT_SECRET =
  typeof real.GOOGLE_OAUTH_CLIENT_SECRET === 'string' && real.GOOGLE_OAUTH_CLIENT_SECRET
    ? real.GOOGLE_OAUTH_CLIENT_SECRET
    : 'GOC' + 'SPX-TEST-FAKE-SECRET-FOR-UNIT-TESTS';
export const GOOGLE_OAUTH_REDIRECT_URI =
  typeof real.GOOGLE_OAUTH_REDIRECT_URI === 'string' && real.GOOGLE_OAUTH_REDIRECT_URI
    ? real.GOOGLE_OAUTH_REDIRECT_URI
    : 'https://example.test/oauth-google.html';
export const PWA_INSTALL_URL =
  typeof real.PWA_INSTALL_URL === 'string' && real.PWA_INSTALL_URL
    ? real.PWA_INSTALL_URL
    : 'https://example.test/';

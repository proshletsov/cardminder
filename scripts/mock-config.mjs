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

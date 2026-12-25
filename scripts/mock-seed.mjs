// Публичный seed-заменитель для unit-тестов (scripts/mock-loader.mjs).
// Локально использует приватный tgcloud/lib/seed.js (если есть), в CI — пустой список карт.

let real = {};
try {
  real = await import('../tgcloud/lib/seed.js');
} catch (err) {
  real = {};
}

export const DEFAULT_SETTINGS =
  real.DEFAULT_SETTINGS && typeof real.DEFAULT_SETTINGS === 'object'
    ? real.DEFAULT_SETTINGS
    : {
        rate: 16.5,
        savings_override: null,
        notification_hour_msk: 10,
        report_enabled: true,
        yandex_backup_mode: 'telegram',
        yandex_backup_last_sync: null,
      };

export const SEED_CARDS = Array.isArray(real.SEED_CARDS) ? real.SEED_CARDS : [];

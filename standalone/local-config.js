// Санитизированная конфигурация для офлайн-бандла APK (без личных данных владельца).
export const OWNER_ID = 1;
export const MINI_APP_URL = '';
export const MSK_OFFSET_HOURS = 3;
export const CURRENCY = '₽';

export const OWNER_LABELS = {
  me: 'Я',
  wife: 'Жена',
  father: 'Отец',
};

export const CARD_TYPE_LABELS = {
  fixed_cycle: 'Фиксированный цикл',
  end_of_month_offset: 'Конец месяца − запас',
  end_of_month: 'Погашение до конца месяца',
  floating_grace: 'Плавающий грейс',
  tranche_grace: 'Траншевый грейс',
  tranche_monthly: 'Траншевый помесячный грейс',
  kubyshka: 'Кубышка',
  installment_schedule: 'График списаний',
};

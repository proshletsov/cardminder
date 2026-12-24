// Карточные шаблоны, категории владельцев и константы CardMinder.
// Чистые данные без состояния — импортируются UI-ядром (src/main.js).

export const YANDEX_OAUTH_CLIENT_ID_DEFAULT = 'fc908c9a6cb54b8bb14514c71d6025a4';
export const YANDEX_OAUTH_REDIRECT_FALLBACK = 'https://proshletsov.github.io/cardminder/';
export const YANDEX_CLIENT_ID_STORAGE = 'cardminder_yandex_client_id';
export const YANDEX_OAUTH_STATE_KEY = 'cardminder_yandex_oauth_state';
export const NEW_DEVICE_OAUTH_FLAG = 'cardminder_restore_after_oauth';

export const AUTO_LOCK_BG_MS = 5 * 60 * 1000;
export const AUTO_LOCK_IDLE_MS = 15 * 60 * 1000;

export const DEFAULT_OWNERS_UI = [
  { key: 'me', label: 'Я' },
  { key: 'wife', label: 'Жена' },
  { key: 'father', label: 'Отец' },
];

export const MONTHS_NOM = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];

export const TYPE_OPTIONS = [
  { value: 'fixed_cycle', label: 'Фиксированный цикл (выписка/платёж)' },
  { value: 'end_of_month_offset', label: 'Конец месяца − запас дней' },
  { value: 'floating_grace', label: 'Плавающий грейс (дата + дни)' },
  { value: 'tranche_grace', label: 'Траншевый грейс (Сбер 120 дней)' },
  { value: 'kubyshka', label: 'Кубышка (Т-Банк, +6 дней)' },
  { value: 'installment_schedule', label: 'График списаний (Яндекс Сплит)' },
];

// Шаблоны карт (обезличенные: без номеров карт, сумм долгов и владельцев).
export const CARD_TEMPLATES = [
  {
    key: 'alfa100',
    label: 'Альфа-Банк · 100 дней',
    hint: 'Плавающий грейс 100 дней',
    card: { type: 'floating_grace', name: 'Альфа-Банк', grace_days: 100 },
  },
  {
    key: 'vtb110',
    label: 'ВТБ · 110 дней',
    hint: 'Плавающий грейс 110 дней',
    card: { type: 'floating_grace', name: 'ВТБ', grace_days: 110 },
  },
  {
    key: 'wb',
    label: 'WB Кэш · конец месяца − 1 день',
    hint: 'Дедлайн за 1 день до конца месяца',
    card: { type: 'end_of_month_offset', name: 'WB Кэш', offset_days: 1 },
  },
  {
    key: 'sber120',
    label: 'Сбер · 120 дней',
    hint: 'Траншевый грейс, транши обычно 25-го, мин. платёж 5%',
    card: {
      type: 'tranche_grace',
      name: 'СберКарта 120 дней',
      min_payment_reminder_day: 27,
      min_payment_percent: 5,
      min_payment_min: 0,
      tranches: [],
    },
  },
  {
    key: 'sberfix',
    label: 'Сбер · Фикс',
    hint: 'Дедлайн за 1 день до конца месяца',
    card: { type: 'end_of_month_offset', name: 'СберКарта Фикс', offset_days: 1 },
  },
  {
    key: 'tbank10',
    label: 'Т-Банк Платинум · выписка 10, платёж 3',
    hint: 'Фиксированный цикл + напоминание о лимите',
    card: {
      type: 'fixed_cycle',
      name: 'Т-Банк Платинум',
      statement_day: 10,
      due_day: 3,
      limit_reminders: [{ day: 10, amount: null }],
      current_amount: 0,
    },
  },
  {
    key: 'tbank25',
    label: 'Т-Банк Кредитка · выписка 25, платёж 18',
    hint: 'Фиксированный цикл + напоминание о лимите',
    card: {
      type: 'fixed_cycle',
      name: 'Т-Банк Кредитка',
      statement_day: 25,
      due_day: 18,
      limit_reminders: [{ day: 25, amount: null }],
      current_amount: 0,
    },
  },
  {
    key: 'kubyshka',
    label: 'Т-Банк Кубышка · 6 дней',
    hint: 'Возврат через 6 дней или своя дата',
    card: { type: 'kubyshka', name: 'Т-Банк Кубышка', default_days: 6 },
  },
  {
    key: 'split',
    label: 'Яндекс Сплит · график',
    hint: 'График списаний (1-е и 16-е) и кредитный лимит',
    card: {
      type: 'installment_schedule',
      name: 'Яндекс Сплит',
      credit_limit: 250000,
      off_schedule_amount: 0,
      schedule: [],
    },
  },
];

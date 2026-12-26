// Карточные шаблоны, категории владельцев и константы CardMinder.
// Чистые данные без состояния — импортируются UI-ядром (src/main.js).

export const YANDEX_OAUTH_CLIENT_ID_DEFAULT = 'fc908c9a6cb54b8bb14514c71d6025a4';
export const YANDEX_OAUTH_REDIRECT_FALLBACK = 'https://proshletsov.github.io/cardminder/';
export const YANDEX_OAUTH_TOKEN_REDIRECT_URI = 'https://yandex.ru';
export const YANDEX_CLIENT_ID_STORAGE = 'cardminder_yandex_client_id';
export const YANDEX_OAUTH_STATE_KEY = 'cardminder_yandex_oauth_state';
export const NEW_DEVICE_OAUTH_FLAG = 'cardminder_restore_after_oauth';

// Добровольная поддержка развития проекта (внешняя страница CloudTips).
export const DONATE_URL = 'https://pay.cloudtips.ru/p/a0b85197';

/** OAuth-ссылка Яндекса для получения токена вручную (redirect_uri=https://yandex.ru). */
export function buildYandexTokenAuthUrl(clientId) {
  const id = String(clientId == null ? '' : clientId).trim();
  return (
    'https://oauth.yandex.ru/authorize?response_type=token&client_id=' +
    encodeURIComponent(id) +
    '&redirect_uri=' +
    encodeURIComponent(YANDEX_OAUTH_TOKEN_REDIRECT_URI)
  );
}

export const YANDEX_OAUTH_HASH_MAX_LENGTH = 8192;
export const YANDEX_OAUTH_TOKEN_MAX_LENGTH = 2048;
export const YANDEX_OAUTH_ERROR_MAX_LENGTH = 300;
export const YANDEX_OAUTH_STATE_MAX_LENGTH = 128;

/**
 * Разбирает hash OAuth-редиректа Яндекса (#access_token=... / #error=...).
 * Длины ограничены; токен с управляющими символами (перевод строки/NUL)
 * отбрасывается, чтобы не попасть в DOM/буфер обмена неожиданным образом.
 */
export function parseYandexOAuthHash(hash) {
  const raw = String(hash == null ? '' : hash);
  if (!raw || raw === '#' || raw.length > YANDEX_OAUTH_HASH_MAX_LENGTH) {
    return { token: '', error: '', state: '' };
  }
  const params = new URLSearchParams(raw.charAt(0) === '#' ? raw.slice(1) : raw);
  let token = String(params.get('access_token') || '').trim();
  if (token.length > YANDEX_OAUTH_TOKEN_MAX_LENGTH || /[\r\n\0]/.test(token)) {
    token = '';
  }
  const error = String(params.get('error_description') || params.get('error') || '')
    .trim()
    .slice(0, YANDEX_OAUTH_ERROR_MAX_LENGTH);
  const state = String(params.get('state') || '')
    .trim()
    .slice(0, YANDEX_OAUTH_STATE_MAX_LENGTH);
  return { token, error, state };
}

export const GOOGLE_OAUTH_REDIRECT_URI =
  'https://proshletsov.github.io/cardminder/oauth-google.html';
export const GOOGLE_CLIENT_ID_STORAGE = 'cardminder_google_client_id';
export const GOOGLE_OAUTH_STATE_KEY = 'cardminder_google_oauth_state_v1';
export const GOOGLE_OAUTH_CALLBACK_KEY = 'cardminder_google_oauth_callback_v1';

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
  { value: 'end_of_month', label: 'Погашение до конца месяца' },
  { value: 'end_of_month_offset', label: 'Конец месяца − запас дней (старый)' },
  { value: 'floating_grace', label: 'Плавающий грейс (дата + дни)' },
  { value: 'tranche_monthly', label: 'Траншевый помесячный грейс (1 мес. + N мес.)' },
  { value: 'tranche_grace', label: 'Траншевый грейс (старый, явные транши)' },
  { value: 'kubyshka', label: 'Кубышка (Т-Банк, +6 дней)' },
  { value: 'installment_schedule', label: 'График списаний / рассрочка' },
];

function cashAllowance(monthlyLimit, resetType, firstMonthLimit = null, channels = 'both') {
  return {
    monthly_limit: monthlyLimit,
    reset_type: resetType,
    allowed_channels: channels,
    first_month_limit: firstMonthLimit,
  };
}

// Пресеты лимита бесплатного вывода в грейс для Т-Банка (в расчётный период).
export const CASH_ALLOWANCE_LIMIT_PRESETS = [
  { value: 50000, label: '50 000 ₽ (База)' },
  { value: 100000, label: '100 000 ₽ (Pro)' },
  { value: 200000, label: '200 000 ₽ (Premium)' },
];

// Шаблоны карт (обезличенные: без номеров карт, сумм долгов и владельцев).
export const CARD_TEMPLATES = [
  {
    key: 'alfa100',
    label: 'Альфа-Банк · 100 дней',
    tags: ['альфа', 'альфабанк', 'alfa', 'альфа банк', '100 дней'],
    hint: 'Плавающий грейс 100 дней · вывод в грейс 50 000 ₽/мес (сброс 1-го числа)',
    card: {
      type: 'floating_grace',
      name: 'Альфа-Банк',
      grace_days: 100,
      cash_allowance: cashAllowance(50000, 'calendar'),
    },
  },
  {
    key: 'vtb110',
    label: 'ВТБ · 110 дней',
    tags: ['втб', 'vtb', 'втб банк', '110 дней'],
    hint: 'Плавающий грейс 110 дней с 1-го числа месяца покупки · вывод 50 000 ₽/мес, 100 000 ₽ в 1-й месяц',
    card: {
      type: 'floating_grace',
      name: 'ВТБ',
      grace_days: 110,
      grace_start_day: 1,
      cash_allowance: cashAllowance(50000, 'calendar', 100000),
    },
  },
  {
    key: 'wb',
    label: 'WB Кэш · конец месяца',
    tags: ['вайлдберриз', 'wildberries', 'wb', 'вб', 'кэш'],
    hint: 'Погашение до последнего дня месяца включительно · бесплатный вывод 100 000 ₽/мес (календарный месяц)',
    card: {
      type: 'end_of_month',
      name: 'WB Кэш',
      offset_days: 0,
      cash_allowance: cashAllowance(100000, 'calendar'),
    },
  },
  {
    key: 'sber120',
    label: 'Сбер · 120 дней',
    tags: ['сбер', 'сбербанк', 'sber', '120 дней'],
    hint: 'Траншевый помесячный грейс 1 мес. + 3 мес., мин. платёж 5% · вывод 50 000 ₽/мес',
    card: {
      type: 'tranche_monthly',
      name: 'СберКарта 120 дней',
      spend_window_months: 1,
      repay_months: 3,
      calendar_months: true,
      min_payment_reminder_day: 27,
      min_payment_percent: 5,
      min_payment_min: 0,
      tranches: [],
      cash_allowance: cashAllowance(50000, 'calendar'),
    },
  },
  {
    key: 'sberfix',
    label: 'Сбер · Фикс',
    tags: ['сбер', 'сбербанк', 'sber', 'фикс', 'sber fix'],
    hint: 'Новый тариф · погашение до последнего дня месяца включительно · бесплатный вывод 50 000 ₽/мес (календарный месяц)',
    card: {
      type: 'end_of_month',
      name: 'СберКарта Фикс',
      offset_days: 0,
      cash_allowance: cashAllowance(50000, 'calendar'),
    },
  },
  {
    key: 'sberfix_old',
    label: 'Сбер · Фикс (старый тариф)',
    tags: ['сбер', 'сбербанк', 'sber', 'фикс', 'sber fix', 'старый тариф'],
    hint: 'Старый тариф · погашение до последнего дня месяца включительно · бесплатный вывод 100 000 ₽/мес (календарный месяц)',
    card: {
      type: 'end_of_month',
      name: 'СберКарта Фикс (старый тариф)',
      offset_days: 0,
      cash_allowance: cashAllowance(100000, 'calendar'),
    },
  },
  {
    key: 'tbank10',
    label: 'Т-Банк Платинум · выписка 10, платёж 3',
    tags: ['тинькофф', 'тинькоф', 'т-банк', 'тбанк', 'tbank', 'tinkoff', 'платинум'],
    hint: 'Фиксированный цикл + напоминание о лимите · вывод в грейс: 50 000 ₽/мес (База), 100 000 ₽ (Pro), 200 000 ₽ (Premium) · сброс в день выписки',
    card: {
      type: 'fixed_cycle',
      name: 'Т-Банк Платинум',
      statement_day: 10,
      due_day: 3,
      limit_reminders: [{ day: 10, amount: null }],
      current_amount: 0,
      cash_allowance: cashAllowance(50000, 'billing'),
    },
  },
  {
    key: 'tbank25',
    label: 'Т-Банк Кредитка · выписка 25, платёж 18',
    tags: ['тинькофф', 'тинькоф', 'т-банк', 'тбанк', 'tbank', 'tinkoff', 'кредитка'],
    hint: 'Фиксированный цикл + напоминание о лимите · вывод в грейс: 50 000 ₽/мес (База), 100 000 ₽ (Pro), 200 000 ₽ (Premium) · сброс в день выписки',
    card: {
      type: 'fixed_cycle',
      name: 'Т-Банк Кредитка',
      statement_day: 25,
      due_day: 18,
      limit_reminders: [{ day: 25, amount: null }],
      current_amount: 0,
      cash_allowance: cashAllowance(50000, 'billing'),
    },
  },
  {
    key: 'kubyshka',
    label: 'Т-Банк Кубышка · 6 дней',
    tags: ['тинькофф', 'тинькоф', 'т-банк', 'тбанк', 'tbank', 'tinkoff', 'кубышка', 'kubyshka'],
    hint: 'Возврат через 6 дней или своя дата',
    card: { type: 'kubyshka', name: 'Т-Банк Кубышка', default_days: 6 },
  },
  {
    key: 'split',
    label: 'Яндекс Сплит · график',
    tags: ['яндекс', 'yandex', 'сплит', 'split', 'яндекс сплит'],
    hint: 'График списаний (1-е и 16-е) и кредитный лимит',
    card: {
      type: 'installment_schedule',
      name: 'Яндекс Сплит',
      credit_limit: 250000,
      off_schedule_amount: 0,
      schedule: [],
    },
  },
  {
    key: 'gazprombank180',
    label: 'Газпромбанк · 180 дней',
    tags: ['газпромбанк', 'газпром', 'гпб', 'gpb', 'gazprombank', '180 дней'],
    hint: 'Фиксированный цикл, 6 циклов (дни выписки/платежа настраиваются) · вывод 50 000 ₽/мес',
    card: {
      type: 'fixed_cycle',
      name: 'Газпромбанк',
      statement_day: 10,
      due_day: 3,
      grace_cycles: 6,
      extra_days: 0,
      limit_reminders: [{ day: 10, amount: null }],
      current_amount: 0,
      cash_allowance: cashAllowance(50000, 'calendar'),
    },
  },
  {
    key: 'raiffeisen110',
    label: 'Райффайзенбанк · 110 дней',
    tags: ['райффайзенбанк', 'райффайзен', 'райф', 'raiffeisen', '110 дней'],
    hint: 'Фиксированный цикл, 3 цикла + 20 дн. · вывод 50 000 ₽/мес',
    card: {
      type: 'fixed_cycle',
      name: 'Райффайзенбанк',
      statement_day: 10,
      due_day: 3,
      grace_cycles: 3,
      extra_days: 20,
      limit_reminders: [{ day: 10, amount: null }],
      current_amount: 0,
      cash_allowance: cashAllowance(50000, 'calendar'),
    },
  },
  {
    key: 'rosbank120',
    label: 'Росбанк · 120 на ВСЁ',
    tags: ['росбанк', 'rosbank', '120 на всё'],
    hint: 'Календарный месяц + 3 цикла + 20 дн. · вывод 50 000 ₽/мес',
    card: {
      type: 'fixed_cycle',
      name: 'Росбанк 120 на ВСЁ',
      statement_day: 10,
      due_day: 3,
      grace_cycles: 3,
      grace_calendar_months: 1,
      extra_days: 20,
      limit_reminders: [{ day: 10, amount: null }],
      current_amount: 0,
      cash_allowance: cashAllowance(50000, 'calendar'),
    },
  },
  {
    key: 'otp120',
    label: 'ОТП Банк · 120 дней',
    tags: ['отп', 'отп банк', 'otp', '120 дней'],
    hint: 'Траншевый помесячный грейс 30 + 90 дн., без бесплатного вывода в грейс',
    card: {
      type: 'tranche_monthly',
      name: 'ОТП Банк 120 дней',
      spend_window_days: 30,
      repay_days: 90,
      spend_window_months: 0,
      repay_months: 0,
      calendar_months: false,
      min_payment_reminder_day: 27,
      min_payment_percent: 5,
      min_payment_min: 0,
      tranches: [],
      cash_allowance: cashAllowance(0, 'calendar'),
    },
  },
  {
    key: 'pochta_vezdehod',
    label: 'Почта Банк · Вездедоход',
    tags: ['почта', 'почта банк', 'почтабанк', 'pochta', 'вездедоход', 'везде доход'],
    hint: 'Траншевый грейс 1 + 3 мес., без бесплатного вывода в грейс',
    card: {
      type: 'tranche_monthly',
      name: 'Почта Банк Вездедоход',
      spend_window_months: 1,
      repay_months: 3,
      calendar_months: true,
      min_payment_reminder_day: 27,
      min_payment_percent: 5,
      min_payment_min: 0,
      tranches: [],
      cash_allowance: cashAllowance(0, 'calendar'),
    },
  },
  {
    key: 'mkb_mozhno_bolshe',
    label: 'МКБ · Можно больше',
    tags: ['мкб', 'mkb', 'можно больше', 'московский кредитный банк'],
    hint: 'Траншевый грейс 1 + 3 кал. мес., без бесплатного вывода в грейс',
    card: {
      type: 'tranche_monthly',
      name: 'МКБ Можно больше',
      spend_window_months: 1,
      repay_months: 3,
      calendar_months: true,
      min_payment_reminder_day: 27,
      min_payment_percent: 5,
      min_payment_min: 0,
      tranches: [],
      cash_allowance: cashAllowance(0, 'calendar'),
    },
  },
  {
    key: 'mts_dengi',
    label: 'МТС Банк · МТС Деньги',
    tags: ['мтс', 'мтс банк', 'mts', 'мтс деньги'],
    hint: 'Фиксированный цикл до 51 дн. (дни настраиваются) · вывод 50 000 ₽/мес',
    card: {
      type: 'fixed_cycle',
      name: 'МТС Банк МТС Деньги',
      statement_day: 10,
      due_day: 3,
      grace_cycles: 1,
      extra_days: 20,
      limit_reminders: [{ day: 10, amount: null }],
      current_amount: 0,
      cash_allowance: cashAllowance(50000, 'calendar'),
    },
  },
  {
    key: 'halva',
    label: 'Совкомбанк · Халва',
    tags: ['халва', 'совкомбанк', 'совком', 'halva', 'sovcombank'],
    hint: 'Рассрочка: ежемесячный график + 15 дн.',
    card: {
      type: 'installment_schedule',
      name: 'Совкомбанк Халва',
      credit_limit: 0,
      off_schedule_amount: 0,
      schedule: [],
      installment_rule: {
        interval: 'monthly',
        count: 6,
        first_payment_percent: 0,
        start_date: '',
        due_offset_days: 15,
      },
    },
  },
  {
    key: 'ozon_rassrochka',
    label: 'Ozon · Рассрочка',
    tags: ['озон', 'ozon', 'рассрочка'],
    hint: '6 платежей раз в месяц',
    card: {
      type: 'installment_schedule',
      name: 'Ozon Рассрочка',
      credit_limit: 0,
      off_schedule_amount: 0,
      schedule: [],
      installment_rule: {
        interval: 'monthly',
        count: 6,
        first_payment_percent: 0,
        start_date: '',
        due_offset_days: 0,
      },
    },
  },
  {
    key: 'porublyu',
    label: 'Порублю · М.Видео / Эльдорадо',
    tags: ['порублю', 'porublyu', 'мвидео', 'м.видео', 'эльдорадо', 'eldorado'],
    hint: 'Первый платёж 25%, далее каждые 14 дней или раз в месяц',
    card: {
      type: 'installment_schedule',
      name: 'Порублю М.Видео / Эльдорадо',
      credit_limit: 0,
      off_schedule_amount: 0,
      schedule: [],
      installment_rule: {
        interval: 'days14',
        count: 6,
        first_payment_percent: 25,
        start_date: '',
        due_offset_days: 0,
      },
    },
  },
  {
    key: 'wb_sberfix',
    label: 'WB Кошелёк / Сбер Фикс',
    tags: ['вайлдберриз', 'wildberries', 'wb', 'вб', 'сбер', 'сбербанк', 'фикс', 'кошелёк'],
    hint: 'Погашение до последнего дня месяца включительно',
    card: { type: 'end_of_month', name: 'WB Кошелёк / Сбер Фикс', offset_days: 0 },
  },
];

// Нормализация поиска по шаблонам: регистр, ё → е, лишние пробелы.
export function normalizeTemplateSearch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Прибавление месяцев к YYYY-MM-DD с зажимом 31-го числа к последнему дню месяца. */
export function addMonthsClamped(dateStr, months) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return dateStr || '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const total = y * 12 + (mo - 1) + Number(months || 0);
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(d, dim);
  return ny + '-' + String(nm).padStart(2, '0') + '-' + String(nd).padStart(2, '0');
}

// Группы для чипов-фильтров. legacy-типы отнесены к ближайшей группе,
// чтобы старые шаблоны не пропадали из фильтров.
export const TEMPLATE_GROUPS = [
  { key: 'all', label: 'Все', types: null },
  {
    key: 'credit',
    label: 'Кредитки',
    types: ['fixed_cycle', 'floating_grace', 'tranche_monthly'],
  },
  {
    key: 'installment',
    label: 'Рассрочки и BNPL',
    types: ['installment_schedule', 'end_of_month', 'end_of_month_offset'],
  },
];

// Совместная фильтрация: группа по типу карты (AND) и поиск по label/hint/синонимам.
export function filterCardTemplates(query = '', group = 'all', templates = CARD_TEMPLATES) {
  const groupDef = TEMPLATE_GROUPS.find((g) => g.key === group) || TEMPLATE_GROUPS[0];
  const tokens = normalizeTemplateSearch(query).split(' ').filter(Boolean);
  return (templates || []).filter((tpl) => {
    const card = tpl && tpl.card ? tpl.card : {};
    if (groupDef.types && !groupDef.types.includes(card.type)) return false;
    if (!tokens.length) return true;
    const haystack = normalizeTemplateSearch(
      [tpl.label, tpl.hint, tpl.key, ...(Array.isArray(tpl.tags) ? tpl.tags : [])].join(' '),
    );
    return tokens.every((token) => haystack.includes(token));
  });
}

// Валюты подписок: компактные чипы в форме и группировка итогов.
export const SUBSCRIPTION_CURRENCIES = [
  { code: 'RUB', label: '₽ RUB' },
  { code: 'USD', label: '$ USD' },
  { code: 'EUR', label: '€ EUR' },
];

/* ---------------- Каталог подписок и регулярных платежей ---------------- */

export const SUBSCRIPTION_TEMPLATES = [
  // Российские экосистемы, музыка, кино, связь, облака
  {
    key: 'yandex_plus',
    name: 'Яндекс Плюс',
    label: 'Яндекс Плюс',
    category: 'Экосистемы',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Экосистемы',
    tags: ['яндекс', 'yandex', 'плюс', 'plus'],
  },
  {
    key: 'sberprime',
    name: 'СберПрайм',
    label: 'СберПрайм',
    category: 'Экосистемы',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Экосистемы',
    tags: ['сбер', 'sber', 'прайм', 'prime', 'сберпрайм'],
  },
  {
    key: 'tbank_pro',
    name: 'Т-Банк Pro',
    label: 'Т-Банк Pro',
    category: 'Экосистемы',
    amount: 199,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '199 ₽/мес · Экосистемы · вывод в грейс до 100 000 ₽',
    tags: ['тинькофф', 'tbank', 'т-банк', 'pro', 'про'],
  },
  {
    key: 'tbank_premium',
    name: 'Т-Банк Premium',
    label: 'Т-Банк Premium',
    category: 'Экосистемы',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Экосистемы · вывод в грейс до 200 000 ₽',
    tags: ['тинькофф', 'tbank', 'т-банк', 'premium', 'премиум'],
  },
  {
    key: 'mts_premium',
    name: 'МТС Premium',
    label: 'МТС Premium',
    category: 'Экосистемы',
    amount: 349,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '349 ₽/мес · Экосистемы',
    tags: ['мтс', 'mts', 'premium', 'премиум'],
  },
  {
    key: 'ozon_premium',
    name: 'Ozon Premium',
    label: 'Ozon Premium',
    category: 'Экосистемы',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Экосистемы',
    tags: ['озон', 'ozon', 'premium', 'премиум'],
  },
  {
    key: 'gazprom_bonus',
    name: 'Газпром Бонус',
    label: 'Газпром Бонус',
    category: 'Экосистемы / Сервисы',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Экосистемы / Сервисы · российская подписка',
    tags: ['газпром', 'газпром бонус', 'gazprom', 'бонус', 'бонусы', 'экосистемы'],
  },
  {
    key: 'vk_music',
    name: 'ВК Музыка / VK Combo',
    label: 'ВК Музыка / VK Combo',
    category: 'Музыка',
    amount: 299,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '299 ₽/мес · Музыка',
    tags: ['вк', 'vk', 'музыка', 'music', 'combo', 'комбо', 'vk combo'],
  },
  {
    key: 'kinopoisk',
    name: 'Кинопоиск',
    label: 'Кинопоиск',
    category: 'Кино',
    amount: 349,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '349 ₽/мес · Кино',
    tags: ['кинопоиск', 'kinopoisk', 'кино', 'фильмы'],
  },
  {
    key: 'ivi',
    name: 'Иви',
    label: 'Иви',
    category: 'Кино',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Кино',
    tags: ['иви', 'ivi', 'кино', 'фильмы'],
  },
  {
    key: 'okko',
    name: 'Okko',
    label: 'Okko',
    category: 'Кино',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Кино',
    tags: ['окко', 'okko', 'кино', 'фильмы'],
  },
  {
    key: 'wink',
    name: 'Wink',
    label: 'Wink',
    category: 'Кино',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Кино',
    tags: ['винк', 'wink', 'кино', 'фильмы'],
  },
  {
    key: 'start',
    name: 'Start',
    label: 'Start',
    category: 'Кино',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Кино',
    tags: ['старт', 'start', 'кино', 'сериалы'],
  },
  {
    key: 'premier',
    name: 'Premier',
    label: 'Premier',
    category: 'Кино',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Кино',
    tags: ['премьер', 'premier', 'кино', 'сериалы'],
  },
  {
    key: 'litres',
    name: 'Литрес',
    label: 'Литрес',
    category: 'Книги',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '399 ₽/мес · Книги',
    tags: ['литрес', 'litres', 'книги', 'аудиокниги'],
  },
  {
    key: 'yandex_360',
    name: 'Яндекс 360 (Диск)',
    label: 'Яндекс 360 (Диск)',
    category: 'Облака',
    amount: 199,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '199 ₽/мес · Облака',
    tags: ['яндекс 360', 'yandex 360', 'диск', 'облако', 'облака'],
  },
  {
    key: 'mailru_cloud',
    name: 'Облако Mail.ru',
    label: 'Облако Mail.ru',
    category: 'Облака',
    amount: 199,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '199 ₽/мес · Облака',
    tags: ['облако', 'mail.ru', 'mailru', 'мейл', 'облака'],
  },
  {
    key: 'kaspersky',
    name: 'Касперский',
    label: 'Касперский',
    category: 'Безопасность',
    amount: 1199,
    currency: 'RUB',
    period: 'yearly',
    period_days: null,
    hint: '1199 ₽/год · Безопасность',
    tags: ['касперский', 'kaspersky', 'антивирус', 'безопасность'],
  },
  {
    key: 'mobile_internet',
    name: 'Мобильная связь / Интернет',
    label: 'Мобильная связь / Интернет',
    category: 'Связь',
    amount: 600,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '600 ₽/мес · Связь',
    tags: ['связь', 'интернет', 'мобильная связь', 'тариф', 'sim'],
  },

  // Зарубежные и ИИ-сервисы
  {
    key: 'telegram_premium',
    name: 'Telegram Premium',
    label: 'Telegram Premium',
    category: 'Мессенджеры',
    amount: 349,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '349 ₽/мес · Мессенджеры',
    tags: ['телеграм', 'telegram', 'premium', 'премиум'],
  },
  {
    key: 'chatgpt_plus',
    name: 'ChatGPT Plus',
    label: 'ChatGPT Plus',
    category: 'ИИ',
    amount: 20,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$20/мес · ИИ · зарубежная подписка',
    tags: ['chatgpt', 'gpt', 'openai', 'ии', 'ai', 'нейросеть'],
  },
  {
    key: 'claude_pro',
    name: 'Claude Pro',
    label: 'Claude Pro',
    category: 'ИИ',
    amount: 20,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$20/мес · ИИ · зарубежная подписка',
    tags: ['claude', 'anthropic', 'ии', 'ai', 'нейросеть'],
  },
  {
    key: 'midjourney',
    name: 'Midjourney',
    label: 'Midjourney',
    category: 'ИИ',
    amount: 10,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$10/мес · ИИ · зарубежная подписка',
    tags: ['midjourney', 'mj', 'ии', 'ai', 'картинки'],
  },
  {
    key: 'github_copilot',
    name: 'GitHub Copilot',
    label: 'GitHub Copilot',
    category: 'ИИ',
    amount: 10,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$10/мес · ИИ · зарубежная подписка',
    tags: ['github', 'copilot', 'код', 'разработка', 'ии', 'ai'],
  },
  {
    key: 'opencode_go',
    name: 'OpenCode Go',
    label: 'OpenCode Go',
    category: 'AI / Разработка',
    amount: 10,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$10/мес · AI / Разработка · зарубежная подписка',
    tags: ['opencode', 'open code', 'open code go', 'опенкод', 'код', 'разработка', 'ai', 'ии'],
  },
  {
    key: 'google_gemini',
    name: 'Google Gemini',
    label: 'Google Gemini',
    category: 'AI / Сервисы',
    amount: 20,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$20/мес · AI / Сервисы · Google AI Pro / Advanced · зарубежная подписка',
    tags: ['google', 'гугл', 'gemini', 'джемини', 'google ai', 'google ai pro', 'advanced', 'ai', 'ии', 'нейросеть'],
  },
  {
    key: 'spotify',
    name: 'Spotify',
    label: 'Spotify',
    category: 'Музыка',
    amount: 12,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$12/мес · Музыка · зарубежная подписка',
    tags: ['spotify', 'спотифай', 'музыка', 'music'],
  },
  {
    key: 'youtube_premium',
    name: 'YouTube Premium',
    label: 'YouTube Premium',
    category: 'Видео',
    amount: 14,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$14/мес · Видео · зарубежная подписка',
    tags: ['youtube', 'ютуб', 'premium', 'видео'],
  },
  {
    key: 'apple_one',
    name: 'Apple One / iCloud+',
    label: 'Apple One / iCloud+',
    category: 'Экосистемы',
    amount: 20,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$20/мес · Экосистемы · зарубежная подписка',
    tags: ['apple', 'apple one', 'icloud', 'айклауд', 'эпл'],
  },
  {
    key: 'netflix',
    name: 'Netflix',
    label: 'Netflix',
    category: 'Кино',
    amount: 15,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$15/мес · Кино · зарубежная подписка',
    tags: ['netflix', 'нетфликс', 'кино', 'сериалы'],
  },
  {
    key: 'playstation_plus',
    name: 'PlayStation Plus',
    label: 'PlayStation Plus',
    category: 'Игры',
    amount: 80,
    currency: 'USD',
    period: 'yearly',
    period_days: null,
    hint: '$80/год · Игры · зарубежная подписка',
    tags: ['playstation', 'ps plus', 'psn', 'сони', 'игры'],
  },
  {
    key: 'xbox_game_pass',
    name: 'Xbox Game Pass',
    label: 'Xbox Game Pass',
    category: 'Игры',
    amount: 20,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$20/мес · Игры · зарубежная подписка',
    tags: ['xbox', 'game pass', 'майкрософт', 'игры'],
  },
  {
    key: 'google_one',
    name: 'Google One',
    label: 'Google One',
    category: 'Облака',
    amount: 2,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$2/мес · Облака · зарубежная подписка',
    tags: ['google', 'гугл', 'google one', 'облако', 'облака'],
  },
  {
    key: 'adobe_creative_cloud',
    name: 'Adobe Creative Cloud',
    label: 'Adobe Creative Cloud',
    category: 'Работа',
    amount: 60,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$60/мес · Работа · зарубежная подписка',
    tags: ['adobe', 'creative cloud', 'фотошоп', 'photoshop', 'дизайн'],
  },
  {
    key: 'notion',
    name: 'Notion',
    label: 'Notion',
    category: 'Работа',
    amount: 10,
    currency: 'USD',
    period: 'monthly',
    period_days: null,
    hint: '$10/мес · Работа · зарубежная подписка',
    tags: ['notion', 'ноушен', 'заметки', 'работа'],
  },
  {
    key: 'vpn_proxy',
    name: 'VPN / Прокси',
    label: 'VPN / Прокси',
    category: 'Безопасность',
    amount: 500,
    currency: 'RUB',
    period: 'monthly',
    period_days: null,
    hint: '500 ₽/мес · Безопасность',
    tags: ['vpn', 'прокси', 'proxy', 'безопасность', 'сеть'],
  },
];

/** Поиск по каталогу подписок: название, категория, ключ, подсказка, теги. */
export function filterSubscriptionTemplates(query = '', templates = SUBSCRIPTION_TEMPLATES) {
  const tokens = normalizeTemplateSearch(query).split(' ').filter(Boolean);
  if (!tokens.length) return (templates || []).slice();
  return (templates || []).filter((tpl) => {
    const haystack = normalizeTemplateSearch(
      [
        tpl.label,
        tpl.name,
        tpl.category,
        tpl.hint,
        tpl.key,
        ...(Array.isArray(tpl.tags) ? tpl.tags : []),
      ].join(' '),
    );
    return tokens.every((token) => haystack.includes(token));
  });
}

// Финансовый трекер: категории операций и типы счетов.
export const EXPENSE_CATEGORIES = [
  'Продукты',
  'Кафе и рестораны',
  'Транспорт',
  'АЗС и авто',
  'Дом и ЖКХ',
  'Здоровье',
  'Маркетплейсы',
  'Подписки',
  'Развлечения',
  'Прочее',
];

export const INCOME_CATEGORIES = ['Зарплата', 'Кэшбэк и проценты', 'Переводы', 'Прочее'];

export const ACCOUNT_TYPES = [
  { value: 'debit', label: 'Дебетовая карта', icon: '💳' },
  { value: 'cash', label: 'Наличные', icon: '💵' },
  { value: 'savings', label: 'Накопительный счёт', icon: '🏦' },
];

export const TRANSACTION_TYPES_UI = [
  { value: 'expense', label: 'Расход' },
  { value: 'income', label: 'Доход / Пополнение' },
  { value: 'transfer', label: 'Перевод' },
];

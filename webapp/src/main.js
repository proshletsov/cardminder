/* CardMinder Mini App — ядро UI.
 * Собирается esbuild'ом из webapp/src/*.js в webapp/app.js (scripts/build-app.mjs). */

import {
  YANDEX_OAUTH_CLIENT_ID_DEFAULT,
  YANDEX_OAUTH_REDIRECT_FALLBACK,
  DONATE_URL,
  buildYandexTokenAuthUrl,
  parseYandexOAuthHash,
  YANDEX_CLIENT_ID_STORAGE,
  YANDEX_OAUTH_STATE_KEY,
  NEW_DEVICE_OAUTH_FLAG,
  GOOGLE_OAUTH_REDIRECT_URI,
  GOOGLE_CLIENT_ID_STORAGE,
  GOOGLE_OAUTH_STATE_KEY,
  GOOGLE_OAUTH_CALLBACK_KEY,
  AUTO_LOCK_BG_MS,
  AUTO_LOCK_IDLE_MS,
  DEFAULT_OWNERS_UI,
  TYPE_OPTIONS,
  CARD_TEMPLATES,
  TEMPLATE_GROUPS,
  filterCardTemplates,
  CASH_ALLOWANCE_LIMIT_PRESETS,
  SUBSCRIPTION_TEMPLATES,
  SUBSCRIPTION_CURRENCIES,
  filterSubscriptionTemplates,
  addMonthsClamped,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  ACCOUNT_TYPES,
  TRANSACTION_TYPES_UI,
} from './constants.js';

import {
  buildGoogleImplicitAuthUrl,
  buildGoogleCodeAuthUrl,
  parseGoogleOAuthInput,
} from '../../tgcloud/lib/google-oauth.js';

import { luminance } from './color.js';
import {
  filterIcsEvents,
  icsScopeCounts,
  normalizeIcsScope,
} from '../../tgcloud/lib/ics.js';

import {
  rankCardsForPayment,
  graceExtensionDueDate,
  calculateCarouselProfit,
  DEFAULT_INTEREST_RATE,
} from '../../tgcloud/lib/picker.js';

import { parseReceiptQr } from '../../tgcloud/lib/receipt-qr.js';

import {
  esc,
  round2,
  fmtMoney,
  formatCurrencyAmount,
  formatCurrencyTotals,
  normalizeCurrency,
  parseDecimal,
  mskDateString,
  formatDateRu,
  formatMonthRu,
  formatDateTimeMsk,
  addDaysClient,
  daysBetweenClient,
  h,
} from './format.js';

import { debugLog } from './debug.js';
import {
  getTg,
  waitForTelegramScript,
  getInitData,
  isTelegramMiniApp,
  applyTelegramMiniAppUi,
  setTelegramBackButtonVisible,
} from './telegram.js';
import {
  getNotifyPref,
  setNotifyPref,
  getReminderEndpoint,
  queueTelegramReminders,
  sendTelegramReminders,
  postReminders,
  sendTestReminder,
} from './reminders.js';

  let tg = getTg();
  const ANDROID_BRIDGE = window.CardMinderAndroid || null;
  const IS_PWA = Boolean(window.CARDMINDER_PWA);
  // Режим определяется в init() после загрузки telegram-web-app.js:
  // внутри Telegram Mini App (валидный initData/WebApp) — облачный профиль tgcloud
  // для владельца; остальные участники сообщества работают в приватном локальном
  // режиме (флаг cardminder_tg_local_mode_<userId>). PWA/APK — локальный сейф.
  let APP_MODE = 'telegram';
  const TG_LOCAL_MODE_PREFIX = 'cardminder_tg_local_mode_';

  function currentTelegramUserId() {
    try {
      const unsafe = tg && tg.initDataUnsafe;
      if (unsafe && unsafe.user && unsafe.user.id != null) return String(unsafe.user.id);
    } catch (err) {
      debugLog('currentTelegramUserId.unsafe', err);
    }
    try {
      const raw = getInitData(tg);
      if (raw) {
        const params = new URLSearchParams(raw);
        const userRaw = params.get('user');
        if (userRaw) {
          const parsed = JSON.parse(userRaw);
          if (parsed && parsed.id != null) return String(parsed.id);
        }
      }
    } catch (err) {
      debugLog('currentTelegramUserId.initData', err);
    }
    return '';
  }

  function telegramLocalModeKey() {
    const userId = currentTelegramUserId();
    return userId ? TG_LOCAL_MODE_PREFIX + userId : '';
  }

  function isTelegramLocalModePreferred() {
    const key = telegramLocalModeKey();
    if (!key) return false;
    try {
      return localStorage.getItem(key) === '1';
    } catch (err) {
      debugLog('isTelegramLocalModePreferred', err);
      return false;
    }
  }

  function setTelegramLocalModeFlag(enabled) {
    const key = telegramLocalModeKey();
    if (!key) return;
    try {
      if (enabled) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch (err) {
      debugLog('setTelegramLocalModeFlag', err);
    }
  }

  function isOwnerAccessDeniedError(err) {
    if (!err) return false;
    const rawCode =
      err.parameters && err.parameters.code
        ? err.parameters.code
        : err.code
          ? err.code
          : '';
    const code = String(rawCode).toUpperCase();
    if (code === 'FORBIDDEN') return true;
    const message = String(err.message || err.description || err).toLowerCase();
    return message.includes('доступ разрешён только владельцу') ||
      message.includes('доступ разрешен только владельцу');
  }

  function isTelegramPrivateLocalMode() {
    return APP_MODE === 'local' && isTelegramMiniApp(tg);
  }

  function privateModeBannerHtml() {
    if (!isTelegramPrivateLocalMode()) return '';
    return (
      '<div class="private-mode-banner" role="note">🔒 <b>Приватный режим:</b> ' +
      'ваши данные шифруются и хранятся локально на вашем устройстве. ' +
      'Для переноса между устройствами подключите ваш Яндекс или Google Диск в настройках.</div>'
    );
  }

  function applyStandaloneViewportHeight() {
    try {
      const standalone =
        (window.navigator && window.navigator.standalone === true) ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
      const vv = window.visualViewport;
      const vh = vv && Number(vv.height) > 0 ? Number(vv.height) : Number(window.innerHeight) || 0;
      const target = Math.round(vh);
      // Видимая область с учётом клавиатуры — для модалок в любом режиме.
      if (target > 0) {
        document.documentElement.style.setProperty('--vv-height', target + 'px');
      } else {
        document.documentElement.style.removeProperty('--vv-height');
      }
      // На iOS fixed-слой привязан к visual viewport. При фокусе в поиске и
      // скролле списка visualViewport.offsetTop становится большим, и подстановка
      // его в top уводит оболочку/шторку вниз (пустота сверху). Держим top = 0.
      document.documentElement.style.setProperty('--vv-offset-top', '0px');
      if (!standalone) {
        document.documentElement.style.removeProperty('--app-height');
        document.documentElement.style.removeProperty('--app-offset-top');
        return;
      }
      // Берём реальную видимую высоту WebView (visualViewport/innerHeight).
      // В iOS standalone innerHeight иногда = screen.height - safe-area-top (например 812 вместо 874) —
      // именно на эту высоту и должен приходиться низ .app, иначе tabbar уходит за экран.
      if (target > 0) {
        document.documentElement.style.setProperty('--app-height', target + 'px');
      }
      // Оболочку не сдвигаем по offsetTop — иначе при клавиатуре/скролле она уезжает.
      document.documentElement.style.setProperty('--app-offset-top', '0px');
    } catch (err) {
      debugLog('applyStandaloneViewportHeight', err);
    }
  }
  applyStandaloneViewportHeight();
  window.addEventListener('load', applyStandaloneViewportHeight);
  window.addEventListener('resize', applyStandaloneViewportHeight);
  window.addEventListener('orientationchange', function () {
    applyStandaloneViewportHeight();
    setTimeout(applyStandaloneViewportHeight, 150);
  });
  if (window.visualViewport && window.visualViewport.addEventListener) {
    window.visualViewport.addEventListener('resize', applyStandaloneViewportHeight);
    window.visualViewport.addEventListener('scroll', applyStandaloneViewportHeight);
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(applyStandaloneViewportHeight);
  }
  setTimeout(applyStandaloneViewportHeight, 150);
  setTimeout(applyStandaloneViewportHeight, 600);

  let pendingOAuthToken = null;
  let pendingOAuthError = null;
  let pendingYandexManualToken = null;
  let yandexManualTokenModalShown = false;
  let googleAuthInFlight = false;

  function randomOAuthState() {
    try {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes)
        .map(function (b) {
          return b.toString(16).padStart(2, '0');
        })
        .join('');
    } catch (err) {
      return Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
  }

  function clearYandexOAuthHash() {
    try {
      if (window.location.hash) {
        window.history.replaceState(
          null,
          '',
          window.location.pathname + window.location.search,
        );
      }
    } catch (e) {
      debugLog('clearYandexOAuthHash', e);
    }
  }

  function captureOAuthRedirect() {
    try {
      const hash = String(window.location.hash || '');
      if (!hash || hash.length < 2) return;
      const parsed = parseYandexOAuthHash(hash);
      const token = parsed.token;
      const err = parsed.error;
      const returnedState = parsed.state;
      if (!token && !err) return;
      let stored = null;
      try {
        const raw = localStorage.getItem(YANDEX_OAUTH_STATE_KEY);
        stored = raw ? JSON.parse(raw) : null;
      } catch (e) {
        stored = null;
      }
      const storedState = stored && stored.state ? String(stored.state) : '';
      if (token && !storedState) {
        // Обычный браузер без активной OAuth-сессии (например, редирект из
        // Telegram Mini App): не затираем хэш молча и показываем окно для
        // копирования токена, чтобы его можно было вставить в Mini App.
        pendingYandexManualToken = token;
        return;
      }
      try {
        localStorage.removeItem(YANDEX_OAUTH_STATE_KEY);
      } catch (e) {
        debugLog('captureOAuthRedirect', e);
      }
      if (token) {
        if (!storedState || storedState !== returnedState) {
          pendingOAuthError = 'Проверка state не пройдена — повторите вход через Яндекс';
        } else {
          pendingOAuthToken = token;
        }
      }
      if (err) pendingOAuthError = err;
      clearYandexOAuthHash();
    } catch (err) {
      debugLog('captureOAuthRedirect', err);
    }
  }
  captureOAuthRedirect();

  function ownersList() {
    if (state.data && Array.isArray(state.data.owners) && state.data.owners.length) {
      return state.data.owners;
    }
    return DEFAULT_OWNERS_UI;
  }

  const THEME_STORAGE_KEY = 'cardminder_theme';

  function normalizeThemePref(value) {
    return value === 'light' || value === 'dark' || value === 'auto' ? value : 'auto';
  }

  function loadThemePref() {
    try {
      return normalizeThemePref(localStorage.getItem(THEME_STORAGE_KEY));
    } catch (err) {
      debugLog('loadThemePref', err);
      return 'auto';
    }
  }

  function loadOwnerFilter() {
    try {
      const saved = localStorage.getItem('cardminder_owner_filter');
      if (saved === 'all') return 'all';
      if (saved && /^[a-z0-9_-]{1,32}$/.test(saved)) return saved;
    } catch (err) {
      debugLog('loadOwnerFilter', err);
    }
    return 'all';
  }

  const PAYMENTS_VIEW_STORAGE_KEY = 'cardminder_payments_view';

  function normalizePaymentsView(value) {
    return value === 'cards' || value === 'subs' ? value : 'all';
  }

  function loadPaymentsView() {
    try {
      return normalizePaymentsView(localStorage.getItem(PAYMENTS_VIEW_STORAGE_KEY));
    } catch (err) {
      debugLog('loadPaymentsView', err);
      return 'all';
    }
  }

  function isEndOfMonthCardType(type) {
    return type === 'end_of_month_offset' || type === 'end_of_month';
  }

  function isTrancheCardType(type) {
    return type === 'tranche_grace' || type === 'tranche_monthly';
  }

  function findCardTemplate(key) {
    for (let i = 0; i < CARD_TEMPLATES.length; i++) {
      if (CARD_TEMPLATES[i].key === key) return CARD_TEMPLATES[i];
    }
    return null;
  }

  const state = {
    tab: 'cards',
    loading: true,
    error: null,
    data: null,
    ownerFilter: loadOwnerFilter(),
    paymentsView: loadPaymentsView(),
    themePref: loadThemePref(),
    busy: false,
    editId: null,
    editOpts: null,
    pendingImport: null,
    pendingImportName: '',
    deepLinkHandled: false,
    timelineHorizon: 90,
    searchQuery: '',
    templateQuery: '',
    templateGroup: 'all',
    subscriptionQuery: '',
    urgentOnly: false,
    pickerAmount: '',
    pickerOpType: 'purchase',
    offline: false,
    cachedAt: null,
    onboardingChecked: false,
    setup: false,
    vaultGate: false,
    deviceUnlock: null,
    pendingShareFile: null,
    pendingFileUrl: null,
    pendingOwnersSave: null,
    sync: null,
    googleDrive: null,
    googleBusy: false,
    pendingSyncInput: null,
    newDeviceRestore: null,
    syncBusy: false,
    autoLockBound: false,
    lastActivity: 0,
    hiddenAt: null,
    lastAutoSyncAt: 0,
    operationsMonth: '',
    analyticsMonth: '',
    txByMonth: {},
    txSummaryByMonth: {},
    txMonths: null,
    txLoadingMonth: '',
    pendingReceipt: null,
    receiptScan: null,
    receiptDetailsLoading: false,
    receiptDetailsError: '',
    receiptPhotoBusy: false,
    receiptDetailsBusy: false,
  };

  let toastTimer = null;
  let themeMediaQuery = null;
  let themeMediaListenerBound = false;

  const viewEl = document.getElementById('view');
  const modalRoot = document.getElementById('modal-root');
  const pullEl = document.getElementById('pull-indicator');
  const toastEl = document.getElementById('toast');
  const importInput = document.getElementById('import-input');
  const tabbarEl = document.getElementById('tabbar');

  /* ---------------- Тема оформления ---------------- */

  function getTelegramColorScheme() {
    if (!tg || !isTelegramMiniApp(tg)) return '';
    try {
      const scheme = String(tg.colorScheme || '').toLowerCase();
      if (scheme === 'light' || scheme === 'dark') return scheme;
      const tp = (tg && tg.themeParams) || {};
      const providedBg = tp.bg_color || tp.secondary_bg_color || '';
      if (providedBg) return luminance(providedBg) < 0.5 ? 'dark' : 'light';
    } catch (err) {
      debugLog('getTelegramColorScheme', err);
    }
    return '';
  }

  function systemPrefersLight() {
    try {
      return Boolean(
        window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches,
      );
    } catch (err) {
      return false;
    }
  }

  function bindThemeMediaListener() {
    if (themeMediaListenerBound) return;
    themeMediaListenerBound = true;
    try {
      themeMediaQuery = window.matchMedia
        ? window.matchMedia('(prefers-color-scheme: light)')
        : null;
      if (!themeMediaQuery) return;
      const onChange = function () {
        if (state.themePref === 'auto') applyTheme();
      };
      if (themeMediaQuery.addEventListener) {
        themeMediaQuery.addEventListener('change', onChange);
      } else if (themeMediaQuery.addListener) {
        themeMediaQuery.addListener(onChange);
      }
    } catch (err) {
      debugLog('bindThemeMediaListener', err);
    }
  }

  function updateThemeOptionButtons() {
    if (!viewEl) return;
    const buttons = viewEl.querySelectorAll('[data-action="set-theme"]');
    Array.prototype.forEach.call(buttons, function (btn) {
      const active = normalizeThemePref(btn.dataset.themeValue) === state.themePref;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function applyTheme() {
    const root = document.documentElement;
    const pref = normalizeThemePref(state.themePref);
    let attr = pref;
    if (pref === 'auto') {
      const tgScheme = getTelegramColorScheme();
      if (tgScheme) attr = tgScheme;
    }
    root.dataset.theme = attr;
    const resolved = attr === 'auto' ? (systemPrefersLight() ? 'light' : 'dark') : attr;
    const bg = resolved === 'light' ? '#f0f3f8' : '#0f1115';
    root.style.colorScheme = resolved;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', bg);
    try {
      if (tg) {
        tg.setHeaderColor && tg.setHeaderColor(bg);
        tg.setBackgroundColor && tg.setBackgroundColor(bg);
        tg.setBottomBarColor && tg.setBottomBarColor(bg);
      }
    } catch (err) {
      debugLog('applyTheme', err);
    }
    try {
      if (window.CardMinderAndroid && window.CardMinderAndroid.setSystemBars) {
        window.CardMinderAndroid.setSystemBars(bg, resolved === 'light');
      }
    } catch (err) {
      debugLog('applyThemeAndroid', err);
    }
    updateThemeOptionButtons();
  }

  function applyTelegramTheme() {
    applyTheme();
  }

  function applyStandaloneTheme() {
    applyTheme();
  }

  function setThemePreference(value) {
    state.themePref = normalizeThemePref(value);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, state.themePref);
    } catch (err) {
      debugLog('setThemePreference', err);
    }
    haptic('selection');
    applyTheme();
  }

  function themeOptionHtml(value, label) {
    const active = normalizeThemePref(state.themePref) === value;
    return (
      '<button type="button" class="theme-option' +
      (active ? ' active' : '') +
      '" data-action="set-theme" data-theme-value="' +
      value +
      '" aria-pressed="' +
      (active ? 'true' : 'false') +
      '">' +
      label +
      '</button>'
    );
  }

  function handleThemeStorageChange(e) {
    if (!e || e.key !== THEME_STORAGE_KEY) return;
    state.themePref = loadThemePref();
    applyTheme();
  }

  /* ---------------- Telegram ---------------- */

  function handleTelegramBack() {
    if (modalRoot.innerHTML.trim()) closeModal();
    else if (state.tab !== 'cards') switchTab('cards');
  }

  function isTelegramDesktopEnv() {
    try {
      if (tg && String(tg.platform || '').toLowerCase() === 'tdesktop') return true;
      const raw =
        String((window.location && window.location.hash) || '') +
        '&' +
        String((window.location && window.location.search) || '');
      return /[?&#]tgWebAppPlatform=tdesktop(?:&|#|$)/i.test(raw);
    } catch (err) {
      return false;
    }
  }

  function unregisterServiceWorkersForDesktop() {
    if (!isTelegramDesktopEnv()) return false;
    try {
      if (
        navigator.serviceWorker &&
        typeof navigator.serviceWorker.getRegistrations === 'function'
      ) {
        navigator.serviceWorker
          .getRegistrations()
          .then(function (regs) {
            (regs || []).forEach(function (reg) {
              try {
                reg.unregister().catch(function () {});
              } catch (err) {
                /* ignore */
              }
            });
          })
          .catch(function () {});
      }
    } catch (err) {
      debugLog('unregisterServiceWorkersForDesktop', err);
    }
    return true;
  }

  function initTelegram() {
    unregisterServiceWorkersForDesktop();
    tg = getTg();
    bindThemeMediaListener();
    if (!tg) {
      applyStandaloneTheme();
      return;
    }
    try {
      tg.ready && tg.ready();
      tg.expand && tg.expand();
      applyTheme();
      if (tg.onEvent) tg.onEvent('themeChanged', applyTelegramTheme);
      tg.disableVerticalSwipes && tg.disableVerticalSwipes();
      if (isTelegramMiniApp(tg)) {
        applyTelegramMiniAppUi(tg, {
          onBack: handleTelegramBack,
          onTheme: applyTelegramTheme,
        });
      } else if (tg.BackButton) {
        tg.BackButton.onClick(handleTelegramBack);
      }
    } catch (err) {
      console.warn('Telegram init warning', err);
    }
    updateBackButton();
  }

  function updateBackButton() {
    if (!tg || !tg.BackButton) return;
    try {
      const hasModal = Boolean(modalRoot.innerHTML.trim());
      setTelegramBackButtonVisible(tg, hasModal || state.tab !== 'cards');
    } catch (err) {
      debugLog('updateBackButton', err);
    }
  }

  function queueTelegramNotifications() {
    if (!getNotifyPref() || !state.data) return;
    const initData = getInitData(tg);
    if (!initData) return;
    queueTelegramReminders({
      enabled: true,
      webApp: tg,
      data: state.data,
      endpoint: getReminderEndpoint(),
      onError: function (err) {
        debugLog('telegramReminders', err);
      },
    });
  }

  async function clearTelegramReminders() {
    const initData = getInitData(tg);
    if (!initData) return;
    try {
      await postReminders(
        { initData, reminders: [] },
        { endpoint: getReminderEndpoint() },
      );
    } catch (err) {
      debugLog('clearTelegramReminders', err);
    }
  }

  async function setTelegramNotifyEnabled(enabled) {
    setNotifyPref(Boolean(enabled));
    haptic('selection');
    if (enabled) {
      const initData = getInitData(tg);
      if (!initData) {
        toast('📨 Доступно внутри Telegram Mini App');
      } else {
        await sendTelegramReminders({
          enabled: true,
          initData: initData,
          webApp: tg,
          data: state.data,
          endpoint: getReminderEndpoint(),
        }).catch(function (err) {
          debugLog('telegramRemindersEnable', err);
        });
        toast('📨 Уведомления в Telegram включены');
      }
    } else {
      await clearTelegramReminders();
      toast('🔕 Уведомления в Telegram выключены');
    }
    if (state.tab === 'backup' && !state.vaultGate) render();
  }

  async function sendTelegramTest(btn) {
    if (state.busy) return;
    const initData = getInitData(tg);
    if (!initData) {
      toast('⚠️ Откройте CardMinder внутри Telegram', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await sendTestReminder({ initData, endpoint: getReminderEndpoint() });
      haptic('success');
      toast('🔔 Тестовое уведомление отправлено в Telegram');
    } catch (err) {
      haptic('error');
      debugLog('sendTelegramTest', err);
      toast(
        '⚠️ ' + (err && err.message ? err.message : 'Не удалось отправить уведомление'),
        'error',
      );
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  function haptic(kind) {
    const hf = tg && tg.HapticFeedback;
    if (!hf) return;
    try {
      if (kind === 'success' || kind === 'error' || kind === 'warning') {
        hf.notificationOccurred(kind);
      } else if (kind === 'selection') {
        hf.selectionChanged();
      } else {
        hf.impactOccurred('light');
      }
    } catch (err) {
      debugLog('haptic', err);
    }
  }

  /* ---------------- API ---------------- */

  function makeEndpointError(message, type, parameters) {
    const error = new Error(message);
    if (type) error.type = type;
    if (parameters) error.parameters = parameters;
    return error;
  }

  // Локальный офлайн-бэкенд (backend.bundle.js) грузится по требованию:
  // при первом обращении к callEndpoint в локальном режиме или при старте.
  // Промис кэшируется, чтобы параллельные вызовы не грузили скрипт дважды.
  let backendLoadPromise = null;

  function backendUrl() {
    if (window.CARDMINDER_BACKEND_URL) return window.CARDMINDER_BACKEND_URL;
    return './backend.bundle.js'; // fallback для APK
  }

  function ensureLocalBackend() {
    if (window.CardMinderBackend && typeof window.CardMinderBackend.invoke === 'function') {
      return Promise.resolve(window.CardMinderBackend);
    }
    if (!backendLoadPromise) {
      backendLoadPromise = new Promise(function (resolve, reject) {
        const script = document.createElement('script');
        script.src = backendUrl();
        script.onload = function () {
          if (window.CardMinderBackend && typeof window.CardMinderBackend.invoke === 'function') {
            resolve(window.CardMinderBackend);
          } else {
            reject(new Error('Локальный бэкенд не загрузился'));
          }
        };
        script.onerror = function () {
          backendLoadPromise = null; // разрешаем повторную попытку
          reject(new Error('Не удалось загрузить локальный бэкенд'));
        };
        document.head.appendChild(script);
      });
    }
    return backendLoadPromise;
  }

  function callEndpoint(name, payload) {
    if (APP_MODE === 'local') {
      return ensureLocalBackend()
        .then(function () {
          return window.CardMinderBackend.invoke(name, payload || {});
        })
        .catch(function (err) {
          const message =
            err && (err.description || err.message)
              ? err.description || err.message
              : 'Ошибка локального запроса';
          throw makeEndpointError(message, err && err.type, err && err.parameters);
        });
    }
    if (!tg || !tg.Serverless || typeof tg.Serverless.call !== 'function') {
      return Promise.reject(new Error('Откройте Mini App из Telegram'));
    }
    return new Promise(function (resolve, reject) {
      tg.Serverless.call(name, payload || {}, function (err, result) {
        if (err) {
          const message = err.message || err.description || 'Ошибка запроса';
          reject(makeEndpointError(message, err.type, err.parameters));
          return;
        }
        resolve(result);
      });
    });
  }

  function isIosDevice() {
    try {
      const nav = window.navigator || {};
      const ua = String(nav.userAgent || '');
      return /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    } catch (err) {
      return false;
    }
  }

  async function shareBackupFile(filename, jsonString) {
    const content = jsonString == null ? '' : String(jsonString);
    const downloadName = String(filename || 'cardminder-backup.json');
    const file = new File([jsonString], filename, { type: 'application/json' });
    let canShare = false;
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function'
    ) {
      try {
        canShare = Boolean(navigator.canShare({ files: [file] }));
      } catch (err) {
        canShare = false;
      }
    }
    if (canShare) {
      try {
        await navigator.share({ files: [file], title: 'CardMinder Backup' });
        return {
          shared: true,
          cancelled: false,
          downloaded: false,
          message: 'Файл передан через меню «Поделиться»',
        };
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return { shared: false, cancelled: true, downloaded: false, message: '' };
        }
        console.warn('shareBackupFile failed', err);
      }
    }
    // Fallback: обычное скачивание через <a download>.
    try {
      const blob = new Blob([content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = downloadName;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 60000);
      return {
        shared: false,
        cancelled: false,
        downloaded: true,
        message: 'Файл скачан: ' + downloadName,
      };
    } catch (err) {
      return {
        shared: false,
        cancelled: false,
        downloaded: false,
        message: err && err.message ? err.message : String(err),
      };
    }
  }

  async function deliverFile(filename, mime, content, options) {
    if (window.CardMinderAndroid && typeof window.CardMinderAndroid.saveFile === 'function') {
      try {
        const nativeMessage = window.CardMinderAndroid.saveFile(
          filename,
          mime || 'application/octet-stream',
          content || '',
        );
        const msg = String(nativeMessage || '');
        if (/^(Ошибка|Не удалось)/.test(msg)) {
          return { saved: false, native: true, message: msg };
        }
        return {
          saved: true,
          native: true,
          message: msg || 'Файл сохранён в Загрузки',
        };
      } catch (err) {
        console.warn('native saveFile failed', err);
      }
    }
    const opts = options && typeof options === 'object' ? options : {};
    const type = mime || 'application/octet-stream';
    const text = content || '';
    const isIcs = type === 'text/calendar' || /\.ics$/i.test(String(filename || ''));
    try {
      // iOS PWA: календарь открывается только прямым переходом на data:text/calendar,
      // через системный share sheet приложение «Календарь» недоступно.
      if (opts.iosCalendar && isIosDevice()) {
        const dataUrl = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(text);
        window.location.href = dataUrl;
        return {
          saved: true,
          calendarOpened: true,
          native: false,
          message: 'Открываем добавление в Календарь',
        };
      }
      const blob = new Blob([text], { type: type });
      let file = null;
      try {
        if (typeof File !== 'undefined') file = new File([blob], filename, { type: type });
      } catch (err) {
        file = null;
      }
      const allowShare =
        opts.allowShare === true || (opts.allowShare !== false && !isIcs);
      let canShare = false;
      if (
        allowShare &&
        file &&
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof navigator.canShare === 'function'
      ) {
        try {
          canShare = Boolean(navigator.canShare({ files: [file] }));
        } catch (err) {
          canShare = false;
        }
      }
      if (allowShare && canShare) {
        try {
          await navigator.share({ files: [file], title: filename });
          return {
            saved: true,
            shared: true,
            native: false,
            message: 'Файл передан через «Поделиться»: ' + filename,
          };
        } catch (err) {
          if (err && err.name === 'AbortError') {
            return { saved: false, cancelled: true, message: 'Отправка отменена' };
          }
          console.warn('navigator.share failed', err);
        }
      }
      if (isIosDevice()) {
        return {
          saved: false,
          fallback: true,
          filename: filename,
          mime: type,
          content: text,
          message: 'Выберите способ сохранить файл',
        };
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 60000);
      return { saved: true, native: false, message: 'Файл сохранён: ' + filename };
    } catch (err) {
      return { saved: false, message: err && err.message ? err.message : String(err) };
    }
  }

  function openFileShareModal(filename, mime, content, notice) {
    try {
      const type = mime || 'application/octet-stream';
      const blob = new Blob([content || ''], { type: type });
      const url = URL.createObjectURL(blob);
      let file = null;
      try {
        if (typeof File !== 'undefined') file = new File([blob], filename, { type: type });
      } catch (err) {
        file = null;
      }
      let canShare = false;
      try {
        canShare = Boolean(
          file &&
            typeof navigator !== 'undefined' &&
            typeof navigator.share === 'function' &&
            typeof navigator.canShare === 'function' &&
            navigator.canShare({ files: [file] }),
        );
      } catch (err) {
        canShare = false;
      }
      state.pendingShareFile = file ? { filename: filename, mime: type, file: file } : null;
      state.pendingFileUrl = url;
      const html =
        '<div class="modal-header"><div class="modal-title">📎 Сохранение файла</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
        '<div class="modal-info"><div><b>' +
        esc(filename) +
        '</b></div><div class="field-hint">' +
        esc(notice || 'Файл готов. Сохраните его или откройте в подходящем приложении.') +
        '</div></div>' +
        '<a class="btn btn-primary" href="' +
        url +
        '" download="' +
        esc(filename) +
        '" target="_blank" rel="noopener">📥 Скачать / открыть файл</a>' +
        (canShare
          ? '<button type="button" class="btn btn-primary" data-modal-action="share-pending-file">📤 Поделиться (Календарь / Файлы)</button>'
          : '') +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>';
      openModal(html);
    } catch (err) {
      toast('⚠️ Не удалось подготовить файл', 'error');
    }
  }

  /* ---------------- Форматирование ---------------- */

  function todayStr() {
    return (state.data && state.data.today) || mskDateString();
  }

  function toast(text, kind) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.className = 'toast show' + (kind === 'error' ? ' error' : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.className = 'toast';
    }, 2600);
  }

  /* ---------------- Загрузка ---------------- */

  function stateCacheKey() {
    if (APP_MODE === 'local') return 'cardminder_state_cache_local_v2';
    return 'cardminder_state_cache';
  }

  function loadStateCache() {
    if (APP_MODE === 'local') return null;
    try {
      const raw = localStorage.getItem(stateCacheKey());
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.data && typeof parsed.data === 'object') return parsed;
    } catch (err) {
      debugLog('loadStateCache', err);
    }
    return null;
  }

  function saveStateCache(data) {
    // Локальный/PWA-режим: единственный источник — зашифрованный сейф,
    // открытый кэш состояния в localStorage не храним.
    if (APP_MODE === 'local') return;
    try {
      let safeData = data;
      if (
        data &&
        data.settings &&
        (data.settings.receipt_api_token || data.settings.yandex_backup_token)
      ) {
        const cleanSettings = { ...data.settings };
        delete cleanSettings.receipt_api_token;
        delete cleanSettings.yandex_backup_token;
        safeData = { ...data, settings: cleanSettings };
      }
      localStorage.setItem(
        stateCacheKey(),
        JSON.stringify({ at: Date.now(), data: safeData }),
      );
    } catch (err) {
      debugLog('saveStateCache', err);
    }
  }

  async function syncLocalNotifications() {
    if (APP_MODE !== 'local' || !ANDROID_BRIDGE) return;
    if (typeof ANDROID_BRIDGE.scheduleLocalNotifications !== 'function') return;
    if (!window.CardMinderBackend || typeof window.CardMinderBackend.buildNotificationSchedule !== 'function') {
      return;
    }
    try {
      const items = await window.CardMinderBackend.buildNotificationSchedule(90);
      ANDROID_BRIDGE.scheduleLocalNotifications(JSON.stringify(items || []));
    } catch (err) {
      console.warn('syncLocalNotifications failed', err);
    }
  }

  async function enterTelegramLocalMode(options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (opts.remember !== false) setTelegramLocalModeFlag(true);
    closeModal();
    APP_MODE = 'local';
    state.data = null;
    state.error = null;
    state.offline = false;
    state.cachedAt = null;
    state.loading = false;
    state.vaultGate = false;
    state.setup = false;
    state.sync = null;
    state.googleDrive = null;
    state.deviceUnlock = null;
    state.deepLinkHandled = false;
    state.pendingImport = null;
    state.pendingSyncInput = null;
    setAppModeUi();
    try {
      await ensureLocalBackend();
    } catch (err) {
      state.error =
        err && err.message ? err.message : 'Не удалось загрузить локальный модуль';
      render();
      return false;
    }
    if (vaultSupport()) {
      await openVaultGate();
      return true;
    }
    await refresh();
    return true;
  }

  async function refresh() {
    if (state.vaultGate) return;
    state.loading = true;
    state.error = null;
    render();
    try {
      const data = await callEndpoint('getState', {});
      if (
        state.ownerFilter !== 'all' &&
        !(Array.isArray(data.owners) ? data.owners : []).some(function (o) {
          return o && o.key === state.ownerFilter;
        })
      ) {
        state.ownerFilter = 'all';
        try {
          localStorage.removeItem('cardminder_owner_filter');
        } catch (err) {
          debugLog('refresh', err);
        }
      }
      state.data = data;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      saveStateCache(data);
      queueTelegramNotifications();
      if (APP_MODE === 'local') {
        syncLocalNotifications();
        await refreshSyncState();
      }
      await refreshGoogleDriveState();
    } catch (err) {
      if (
        APP_MODE === 'telegram' &&
        isTelegramMiniApp(tg) &&
        isOwnerAccessDeniedError(err)
      ) {
        state.error = null;
        state.offline = false;
        state.cachedAt = null;
        state.loading = false;
        await enterTelegramLocalMode({ remember: true });
        return;
      }
      state.error = err && err.message ? err.message : String(err);
      const cached = loadStateCache();
      if (cached) {
        state.data = cached.data;
        state.cachedAt = cached.at || null;
        state.offline = true;
      } else if (state.data) {
        state.offline = true;
        toast('⚠️ ' + state.error, 'error');
      }
    } finally {
      state.loading = false;
      render();
      maybeOpenDeepLink();
      if (!state.setup) maybeShowOnboarding();
    }
  }

  /* ---------------- Оболочка приложения ---------------- */

  function setAppModeUi() {
    const showSetup = Boolean(state.vaultGate);
    const tabbar = document.getElementById('tabbar');
    if (tabbar) tabbar.style.display = showSetup ? 'none' : '';
    const refreshBtn = document.getElementById('refresh-btn');
    if (refreshBtn) refreshBtn.style.display = showSetup ? 'none' : '';
    // Меню ☰ доступно всегда: при загрузке, сетевой ошибке и до разблокировки сейфа.
    const menuBtn = document.getElementById('menu-btn');
    if (menuBtn) menuBtn.style.display = '';
  }

  function passphraseStrength(value) {
    const s = String(value || '');
    if (!s) return { score: 0, label: '', color: '' };
    let classes = 0;
    if (/[a-zа-яё]/.test(s)) classes++;
    if (/[A-ZА-ЯЁ]/.test(s)) classes++;
    if (/\d/.test(s)) classes++;
    if (/[^A-Za-zА-Яа-яЁё0-9]/.test(s)) classes++;
    let score = 0;
    if (s.length >= 8) score = 1;
    if (s.length >= 12 && classes >= 2) score = 2;
    if (s.length >= 16 && classes >= 3) score = 3;
    if (s.length >= 24 && classes >= 2) score = Math.max(score, 3);
    if (s.length >= 20 && classes >= 4) score = 4;
    const labels = ['Очень слабая', 'Слабая', 'Средняя', 'Хорошая', 'Надёжная'];
    const colors = [
      'var(--red-text)',
      'var(--red-text)',
      'var(--yellow-text)',
      'var(--green-text)',
      'var(--green-text)',
    ];
    return { score: score, label: labels[score], color: colors[score] };
  }

  function updatePassphraseStrength(inputId, targetId) {
    try {
      const input = document.getElementById(inputId);
      const target = document.getElementById(targetId);
      if (!input || !target) return;
      const st = passphraseStrength(input.value);
      if (!st.label) {
        target.textContent = 'Надёжность фразы: — (минимум 8 символов)';
        target.style.color = '';
        return;
      }
      target.textContent = 'Надёжность фразы: ' + st.label;
      target.style.color = st.color;
    } catch (err) {
      debugLog('updatePassphraseStrength', err);
    }
  }

  function vaultSupport() {
    return Boolean(
      APP_MODE === 'local' &&
        window.CardMinderBackend &&
        window.CardMinderBackend.vault &&
        typeof window.CardMinderBackend.vault.status === 'function',
    );
  }

  function setVaultError(errorText) {
    const el = document.getElementById('vault-error');
    if (el) el.textContent = errorText || '';
  }

  function deviceUnlockMethodLabel(method) {
    if (method === 'webauthn-prf') return 'Face ID / отпечаток';
    if (method === 'android-biometric') return 'экранная блокировка / биометрия';
    if (method === 'android-keystore') return 'Android Keystore';
    if (method === 'indexeddb-key') return 'ключ устройства';
    return 'быстрый вход';
  }

  async function refreshDeviceUnlockState() {
    if (
      !vaultSupport() ||
      !window.CardMinderBackend.vault ||
      typeof window.CardMinderBackend.vault.deviceUnlockStatus !== 'function'
    ) {
      state.deviceUnlock = null;
      return null;
    }
    try {
      state.deviceUnlock = await window.CardMinderBackend.vault.deviceUnlockStatus();
    } catch (err) {
      state.deviceUnlock = null;
    }
    return state.deviceUnlock;
  }

  async function ensureDeviceUnlockEnabled() {
    if (
      !vaultSupport() ||
      !window.CardMinderBackend.vault ||
      typeof window.CardMinderBackend.vault.enableDeviceUnlock !== 'function'
    ) {
      return null;
    }
    try {
      const status = await refreshDeviceUnlockState();
      if (status && status.enabled) return status;
      if (status && status.supported === false) return status;
      await window.CardMinderBackend.vault.enableDeviceUnlock();
      return await refreshDeviceUnlockState();
    } catch (err) {
      console.warn('enableDeviceUnlock failed', err);
      return refreshDeviceUnlockState();
    }
  }

  // Открыто в Telegram WebView (есть iOS-мост или платформа Telegram), но без
  // валидного initData: локальное хранилище WebView может быть изолировано от PWA.
  function isTelegramWebViewWithoutInitData() {
    try {
      if (window.TelegramWebviewProxy) return true;
      if (tg && String(tg.platform || '') && !isTelegramMiniApp(tg)) return true;
    } catch (err) {
      /* ignore */
    }
    return false;
  }

  function showVaultSetupScreen(isLegacy, errorText) {
    state.vaultGate = true;
    state.setup = true;
    state.loading = false;
    setAppModeUi();
    const title = isLegacy ? 'Защитите данные' : 'Создайте сейф';
    const isolatedHint = isTelegramWebViewWithoutInitData()
      ? '<div class="field-hint">⚠️ CardMinder открыт во встроенном браузере Telegram без привязки к аккаунту — локальный сейф здесь может не сохраняться между запусками. Для надёжного хранения установите CardMinder на экран «Домой» (PWA) или откройте Mini App из меню бота.</div>'
      : '';
    const subtitle = isLegacy
      ? 'Найдены локальные данные в старом формате. Задайте парольную фразу — они будут зашифрованы на этом устройстве.'
      : 'Данные на устройстве будут зашифрованы (AES-256-GCM, ключ из парольной фразы).';
    const html =
      '<div class="setup-screen">' +
      '<div class="setup-hero"><div class="setup-logo">🔐</div><div class="setup-title">' +
      title +
      '</div><div class="setup-subtitle">' +
      subtitle +
      '</div></div>' +
      isolatedHint +
      privateModeBannerHtml() +
      '<div class="section-card setup-option">' +
      '<div class="field"><label for="vault-pass">Парольная фраза</label><input id="vault-pass" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" minlength="8" placeholder="не короче 8 символов"></div>' +
      '<div class="field"><label for="vault-pass2">Повторите парольную фразу</label><input id="vault-pass2" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="ещё раз"></div>' +
      '<div class="error-box">⚠️ <b>Восстановить забытую парольную фразу невозможно.</b> Мы её не храним и не можем сбросить. Если забыть фразу, данные на устройстве и в облаке не расшифровать — останется только начать с нового сейфа или импортировать старый JSON-бэкап.</div>' +
      '<div class="field-hint">💡 Сразу сохраните фразу в менеджере паролей (например, «Пароли iCloud» или «Google Пароли») или другом надёжном месте.</div>' +
      '<div class="field-hint" id="vault-strength">Надёжность фразы: — (минимум 8 символов)</div>' +
      '<div class="field-hint">После создания включится быстрый вход на этом устройстве (Face ID / Android Keystore / защищённый ключ браузера), если он поддерживается.</div>' +
      '<div class="setup-error" id="vault-error">' +
      esc(errorText || '') +
      '</div>' +
      '<button type="button" class="btn btn-primary" data-action="vault-create">🔐 Создать зашифрованный сейф</button>' +
      '</div>' +
      (!isLegacy
        ? '<div class="section-card setup-option">' +
          '<div class="setup-option-title">☁️ Уже есть сейф в Яндекс Диске?</div>' +
          '<div class="field-hint">На новом устройстве восстановите зашифрованный сейф <b>app:/vault.enc</b> из облака — понадобится только парольная фраза. Создавать новый локальный сейф не нужно.</div>' +
          '<button type="button" class="btn btn-ghost" data-action="vault-new-device-restore">☁️ Восстановить с Яндекс Диска</button>' +
          '</div>'
        : '') +
      '</div>';
    if (viewEl) viewEl.innerHTML = html;
    const passInput = document.getElementById('vault-pass');
    if (passInput) {
      passInput.addEventListener('input', function () {
        updatePassphraseStrength('vault-pass', 'vault-strength');
      });
    }
    if (viewEl) viewEl.scrollTop = 0;
  }

  function openNewDeviceRestoreModal(errorText) {
    const html =
      '<div class="modal-header"><div class="modal-title">☁️ Восстановление с Яндекс Диска</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">На новом устройстве скачайте зашифрованный сейф <b>app:/vault.enc</b> и расшифруйте его парольной фразой. Локальный сейф будет создан из облачного файла.</div>' +
      '<button type="button" class="btn btn-primary" data-modal-action="new-device-oauth">🔐 Войти через Яндекс</button>' +
      '<div class="field-hint" style="text-align:center">или вставьте токен вручную</div>' +
      '<div class="field"><label for="new-device-token">OAuth-токен Яндекс Диска</label><textarea id="new-device-token" rows="3" autocomplete="off" spellcheck="false" placeholder="Вставьте токен, полученный для вашего приложения"></textarea></div>' +
      '<div class="setup-error" id="new-device-error">' +
      esc(errorText || '') +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="new-device-download">⬇️ Скачать сейф</button></div>';
    openModal(html);
  }

  function openNewDevicePassphraseModal() {
    const meta = (state.newDeviceRestore && state.newDeviceRestore.meta) || {};
    const parts = [];
    if (meta.modified) parts.push(formatDateTimeMsk(meta.modified) + ' МСК');
    if (meta.size != null) parts.push(formatBackupSize(meta.size));
    const info = parts.filter(Boolean).join(' · ');
    const html =
      '<div class="modal-header"><div class="modal-title">🔑 Фраза облачного сейфа</div>' +
      '<button type="button" class="modal-close" data-modal-action="new-device-cancel" aria-label="Закрыть">✕</button></div>' +
      '<div class="modal-info"><div>Файл: <b>app:/vault.enc</b>' +
      (info ? ' · ' + esc(info) : '') +
      '</div></div>' +
      '<div class="field-hint">Введите парольную фразу, которой этот сейф был создан на другом устройстве. После расшифровки он станет локальным сейфом на этом устройстве.</div>' +
      '<div class="field"><label for="new-device-pass">Парольная фраза</label><input id="new-device-pass" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="setup-error" id="new-device-error"></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="new-device-cancel">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="new-device-restore">🔓 Расшифровать и восстановить</button></div>';
    openModal(html);
  }

  async function runNewDeviceDownload(token, btn) {
    const value = String(token || '').trim();
    const errEl = modalRoot ? modalRoot.querySelector('#new-device-error') : null;
    if (errEl) errEl.textContent = '';
    if (!value) {
      if (errEl) errEl.textContent = 'Введите OAuth-токен Яндекс Диска';
      else toast('⚠️ Введите OAuth-токен Яндекс Диска', 'error');
      return;
    }
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const prep = await window.CardMinderBackend.sync.prepareNewDevice({ token: value });
      state.newDeviceRestore = { meta: prep && prep.meta ? prep.meta : {} };
      openNewDevicePassphraseModal();
    } catch (err) {
      const msg =
        err && (err.message || err.description)
          ? err.message || err.description
          : 'Не удалось скачать сейф из Яндекс Диска';
      haptic('error');
      if (modalRoot && modalRoot.querySelector('#new-device-error')) {
        const el = modalRoot.querySelector('#new-device-error');
        if (el) el.textContent = msg;
        if (btn) btn.disabled = false;
      } else {
        openNewDeviceRestoreModal(msg);
      }
    } finally {
      state.busy = false;
    }
  }

  async function runNewDeviceRestore(btn) {
    if (!vaultSupport() || state.busy) return;
    const passEl = modalRoot.querySelector('#new-device-pass');
    const errEl = modalRoot.querySelector('#new-device-error');
    const pass = passEl ? String(passEl.value || '') : '';
    if (errEl) errEl.textContent = '';
    if (!pass) {
      if (errEl) errEl.textContent = 'Введите парольную фразу';
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.restoreNewDevice({ passphrase: pass });
      if (passEl) passEl.value = '';
      state.newDeviceRestore = null;
      closeModal();
      haptic('success');
      await ensureDeviceUnlockEnabled();
      await onVaultUnlocked();
      toast('☁️ Сейф восстановлен из Яндекс Диска');
    } catch (err) {
      const msg =
        err && (err.message || err.description)
          ? err.message || err.description
          : 'Не удалось восстановить сейф';
      if (errEl) errEl.textContent = msg;
      else toast('⚠️ ' + msg, 'error');
      if (passEl) passEl.value = '';
      haptic('error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function maybeResumeNewDeviceRestore() {
    let flag = false;
    try {
      flag = sessionStorage.getItem(NEW_DEVICE_OAUTH_FLAG) === '1';
    } catch (err) {
      flag = false;
    }
    if (!flag) return false;
    try {
      sessionStorage.removeItem(NEW_DEVICE_OAUTH_FLAG);
    } catch (err) {
      debugLog('maybeResumeNewDeviceRestore', err);
    }
    if (pendingOAuthError) {
      const msg = pendingOAuthError;
      pendingOAuthError = null;
      openNewDeviceRestoreModal('Ошибка Яндекс OAuth: ' + msg);
      return true;
    }
    if (!pendingOAuthToken) {
      openNewDeviceRestoreModal('Яндекс OAuth не вернул токен — попробуйте снова');
      return true;
    }
    const token = pendingOAuthToken;
    pendingOAuthToken = null;
    await runNewDeviceDownload(token, null);
    return true;
  }

  function showVaultUnlockScreen(errorText, deviceInfo) {
    state.vaultGate = true;
    state.setup = true;
    state.loading = false;
    setAppModeUi();
    const hasDevice = Boolean(deviceInfo && deviceInfo.enabled);
    const deviceBlock = hasDevice
      ? '<button type="button" class="btn btn-primary" data-action="vault-device-unlock">🔓 Быстрый вход (' +
        esc(deviceUnlockMethodLabel(deviceInfo.method)) +
        ')</button><div class="field-hint" style="text-align:center">или введите парольную фразу</div>'
      : '';
    const html =
      '<div class="setup-screen">' +
      '<div class="setup-hero"><div class="setup-logo">🔒</div><div class="setup-title">Сейф заблокирован</div><div class="setup-subtitle">' +
      (hasDevice
        ? 'Разблокируйте быстрым входом или введите парольную фразу.'
        : 'Введите парольную фразу, чтобы расшифровать данные на этом устройстве.') +
      '</div></div>' +
      privateModeBannerHtml() +
      '<div class="section-card setup-option">' +
      deviceBlock +
      '<div class="field"><label for="vault-pass">Парольная фраза</label><input id="vault-pass" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" placeholder="парольная фраза"></div>' +
      '<div class="setup-error" id="vault-error">' +
      esc(errorText || '') +
      '</div>' +
      '<button type="button" class="btn ' +
      (hasDevice ? 'btn-ghost' : 'btn-primary') +
      '" data-action="vault-unlock">🔓 Разблокировать</button>' +
      '<button type="button" class="btn btn-ghost" data-action="vault-forgot">Забыли парольную фразу?</button>' +
      '</div>' +
      '</div>';
    if (viewEl) viewEl.innerHTML = html;
    if (viewEl) viewEl.scrollTop = 0;
  }

  function showVaultCorruptScreen(errorText) {
    state.vaultGate = true;
    state.setup = true;
    state.loading = false;
    setAppModeUi();
    const html =
      '<div class="setup-screen">' +
      '<div class="setup-hero"><div class="setup-logo">⚠️</div><div class="setup-title">Сейф повреждён</div><div class="setup-subtitle">Не удалось прочитать зашифрованное хранилище на этом устройстве.</div></div>' +
      privateModeBannerHtml() +
      '<div class="section-card setup-option">' +
      '<div class="setup-error">' +
      esc(errorText || 'Файл сейфа повреждён или имеет неизвестный формат. Восстановите данные из JSON-бэкапа после сброса.') +
      '</div>' +
      '<button type="button" class="btn btn-ghost" data-action="vault-reload">Обновить</button>' +
      '</div>' +
      '</div>';
    if (viewEl) viewEl.innerHTML = html;
    if (viewEl) viewEl.scrollTop = 0;
  }

  function showVaultRecoveryScreen(step) {
    state.vaultGate = true;
    state.setup = true;
    state.loading = false;
    setAppModeUi();
    let html;
    if (step === 'confirm') {
      html =
        '<div class="setup-screen">' +
        '<div class="setup-hero"><div class="setup-logo">⚠️</div><div class="setup-title">Сбросить локальный сейф?</div></div>' +
        '<div class="section-card setup-option">' +
        '<div class="error-box">Это действие необратимо. На этом устройстве будут удалены зашифрованный сейф, сохранённый быстрый вход, локальный токен Яндекс Диска и кэш. Облачный файл <b>app:/vault.enc</b> не удаляется, но открыть его без старой парольной фразы нельзя.</div>' +
        '<div class="field-hint">После сброса вы сможете создать новую парольную фразу и при необходимости импортировать старый JSON-бэкап в «Настройки» → «Восстановить из JSON / .enc».</div>' +
        '<div class="setup-error" id="vault-error"></div>' +
        '<button type="button" class="btn btn-ghost" data-action="vault-forgot">← Отмена</button>' +
        '<button type="button" class="btn btn-danger" data-action="vault-reset-do">🗑 Да, удалить локальные данные</button>' +
        '</div>' +
        '</div>';
    } else {
      html =
        '<div class="setup-screen">' +
        '<div class="setup-hero"><div class="setup-logo">🆘</div><div class="setup-title">Восстановление доступа</div><div class="setup-subtitle">Парольная фраза не хранится — восстановить её невозможно.</div></div>' +
        '<div class="section-card setup-option">' +
        '<div class="error-box">Без парольной фразы зашифрованные данные (локальные и облачные) расшифровать нельзя. Если доступен быстрый вход (Face ID / Android Keystore / ключ устройства), вернитесь и используйте его — затем новую фразу можно задать в «Настройки» → «Безопасность и доступ».</div>' +
        '<div class="field-hint">Если быстрый вход недоступен, единственный вариант на этом устройстве — сбросить локальный сейф и создать новый с новой фразой. Локальные карты и настройки будут удалены; старый JSON-бэкап можно импортировать после сброса.</div>' +
        '<button type="button" class="btn btn-primary" data-action="vault-back-unlock">← Вернуться к разблокировке</button>' +
        '<button type="button" class="btn btn-ghost danger" data-action="vault-reset-confirm">🗑 Сбросить локальный сейф</button>' +
        '</div>' +
        '</div>';
    }
    if (viewEl) viewEl.innerHTML = html;
    if (viewEl) viewEl.scrollTop = 0;
  }

  async function resetVaultFromUi(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Сброс…';
    }
    try {
      await window.CardMinderBackend.vault.reset();
      closeModal();
      state.data = null;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      state.deviceUnlock = null;
      state.sync = null;
      state.pendingImport = null;
      state.pendingSyncInput = null;
      try {
        localStorage.removeItem('cardminder_state_cache_local_v2');
      } catch (err) {
        debugLog('resetVaultFromUi', err);
      }
      haptic('success');
      await openVaultGate();
      toast('🗑 Локальный сейф сброшен — создайте новую фразу');
    } catch (err) {
      const el = document.getElementById('vault-error');
      if (el) el.textContent = err && err.message ? err.message : 'Не удалось сбросить сейф';
      haptic('error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🗑 Да, удалить локальные данные';
      }
    } finally {
      state.busy = false;
    }
  }

  async function openVaultGate(autoDeviceUnlock) {
    if (autoDeviceUnlock === undefined) autoDeviceUnlock = true;
    if (!vaultSupport()) return false;
    state.vaultGate = true;
    state.setup = true;
    setAppModeUi();
    let status = 'corrupt';
    try {
      status = await window.CardMinderBackend.vault.status();
    } catch (err) {
      status = 'corrupt';
    }
    if (status === 'unlocked') {
      await onVaultUnlocked();
      return true;
    }
    if (status === 'empty') {
      showVaultSetupScreen(false, '');
      await maybeResumeNewDeviceRestore();
    } else if (status === 'legacy') showVaultSetupScreen(true, '');
    else if (status === 'locked') {
      await refreshDeviceUnlockState();
      const deviceInfo = state.deviceUnlock;
      if (
        autoDeviceUnlock &&
        deviceInfo &&
        deviceInfo.enabled &&
        (deviceInfo.method === 'indexeddb-key' || deviceInfo.method === 'android-keystore')
      ) {
        try {
          const res = await window.CardMinderBackend.vault.unlockWithDevice();
          if (res && res.ok) {
            await onVaultUnlocked();
            return true;
          }
        } catch (err) {
          /* покажем экран с фразой */
        }
      }
      showVaultUnlockScreen('', deviceInfo);
    } else showVaultCorruptScreen('');
    return true;
  }

  async function onVaultUnlocked() {
    state.vaultGate = false;
    state.setup = false;
    state.loading = true;
    state.error = null;
    state.data = null;
    state.offline = false;
    state.cachedAt = null;
    state.deepLinkHandled = false;
    state.pendingImport = null;
    try {
      localStorage.removeItem('cardminder_state_cache_local_v2');
    } catch (err) {
      debugLog('onVaultUnlocked', err);
    }
    await refreshDeviceUnlockState();
    await processPendingOAuth();
    await processPendingGoogleCallback();
    await refreshGoogleDriveState();
    state.lastActivity = Date.now();
    setAppModeUi();
    refresh().then(function () {
      maybeAutoSync();
    });
  }

  async function createVaultFromUi(btn) {
    if (state.busy) return;
    const passEl = document.getElementById('vault-pass');
    const pass2El = document.getElementById('vault-pass2');
    const pass = passEl ? String(passEl.value || '') : '';
    const pass2 = pass2El ? String(pass2El.value || '') : '';
    setVaultError('');
    if (pass.length < 8) {
      setVaultError('Парольная фраза должна быть не короче 8 символов');
      return;
    }
    if (pass !== pass2) {
      setVaultError('Парольные фразы не совпадают');
      return;
    }
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Шифрование…';
    }
    try {
      const res = await window.CardMinderBackend.vault.create(pass);
      if (passEl) passEl.value = '';
      if (pass2El) pass2El.value = '';
      haptic('success');
      toast(res && res.migrated ? '🔐 Данные зашифрованы' : '🔐 Сейф создан');
      await ensureDeviceUnlockEnabled();
      await onVaultUnlocked();
    } catch (err) {
      const msg = err && (err.message || err.description) ? err.message || err.description : 'Не удалось создать сейф';
      setVaultError(msg);
      haptic('error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    } finally {
      state.busy = false;
    }
  }

  async function unlockVaultFromUi(btn) {
    if (state.busy) return;
    const passEl = document.getElementById('vault-pass');
    const pass = passEl ? String(passEl.value || '') : '';
    setVaultError('');
    if (!pass) {
      setVaultError('Введите парольную фразу');
      return;
    }
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Расшифровка…';
    }
    try {
      await window.CardMinderBackend.vault.unlock(pass);
      if (passEl) passEl.value = '';
      haptic('success');
      await ensureDeviceUnlockEnabled();
      await onVaultUnlocked();
    } catch (err) {
      const msg = err && (err.message || err.description) ? err.message || err.description : 'Неверная парольная фраза';
      setVaultError(msg);
      haptic('error');
      if (passEl) passEl.value = '';
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    } finally {
      state.busy = false;
    }
  }

  async function vaultUnlockWithDeviceFromUi(btn) {
    if (state.busy) return;
    setVaultError('');
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Проверка…';
    }
    try {
      const res = await window.CardMinderBackend.vault.unlockWithDevice();
      if (res && res.ok) {
        haptic('success');
        await onVaultUnlocked();
        return;
      }
      setVaultError('Быстрый вход недоступен — введите парольную фразу');
      haptic('error');
      await refreshDeviceUnlockState();
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    } catch (err) {
      setVaultError('Быстрый вход недоступен — введите парольную фразу');
      haptic('error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    } finally {
      state.busy = false;
    }
  }

  async function enableDeviceUnlockFromUi(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.enableDeviceUnlock();
      await refreshDeviceUnlockState();
      haptic('success');
      toast('🔓 Быстрый вход включён');
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : 'Не удалось включить быстрый вход'), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
      render();
    }
  }

  async function disableDeviceUnlockFromUi(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.disableDeviceUnlock();
      await refreshDeviceUnlockState();
      haptic('selection');
      toast('🔓 Быстрый вход выключен');
    } catch (err) {
      haptic('error');
      toast('⚠️ Не удалось выключить быстрый вход', 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
      render();
    }
  }

  function openLogoutCardMinderModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">🚪 Выйти из CardMinder</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="error-box">Локальный сейф на этом устройстве, быстрый вход и локальный токен Яндекс Диска будут удалены. Облачный файл <b>app:/vault.enc</b> не удаляется, но открыть его можно только со старой парольной фразой.</div>' +
      '<div class="field-hint">После выхода откроется экран создания нового сейфа — можно задать фразу другого пользователя и подключить свой Яндекс Диск. Старый JSON-бэкап при необходимости импортируется в «Настройки» → «Восстановить из JSON / .enc». Отозвать доступ приложения к Яндекс Диску можно также в Яндекс ID → «Доступы к данным».</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-danger" data-modal-action="logout-cardminder-confirm">🚪 Выйти и сменить пользователя</button></div>';
    openModal(html);
  }

  async function performLogoutCardMinder(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Выход…';
    }
    try {
      await window.CardMinderBackend.vault.reset();
      closeModal();
      state.data = null;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      state.deviceUnlock = null;
      state.sync = null;
      state.pendingImport = null;
      state.pendingSyncInput = null;
      state.ownerFilter = 'all';
      state.paymentsView = 'all';
      state.onboardingChecked = false;
      try {
        localStorage.removeItem('cardminder_owner_filter');
        localStorage.removeItem(PAYMENTS_VIEW_STORAGE_KEY);
        localStorage.removeItem('cardminder_onboarding_seen_v1');
        localStorage.removeItem('cardminder_state_cache_local_v2');
      } catch (err) {
        debugLog('performLogoutCardMinder', err);
      }
      haptic('success');
      await openVaultGate();
      toast('🚪 Вы вышли из CardMinder — создайте сейф для нового пользователя');
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : 'Не удалось выйти'), 'error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🚪 Выйти и сменить пользователя';
      }
    } finally {
      state.busy = false;
    }
  }

  async function lockVaultNow() {
    if (!vaultSupport()) return;
    try {
      await window.CardMinderBackend.vault.lock();
    } catch (err) {
      debugLog('lockVaultNow', err);
    }
    closeModal();
    state.data = null;
    state.loading = false;
    state.error = null;
    state.busy = false;
    haptic('selection');
    await openVaultGate(false);
    toast('🔒 Сейф заблокирован');
  }

  function openChangePassModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">🔑 Сменить парольную фразу</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field"><label for="change-old">Текущая фраза</label><input id="change-old" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="field"><label for="change-new">Новая фраза</label><input id="change-new" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="не короче 8 символов"></div>' +
      '<div class="field"><label for="change-new2">Повторите новую фразу</label><input id="change-new2" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="setup-error" id="change-error"></div>' +
      '<div class="field-hint">Если не помните текущую фразу, но сейф уже разблокирован быстрым входом, можно задать новую фразу без старой.</div>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="vault-change-no-old">Задать новую фразу без старой</button>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="vault-change-submit">🔑 Сменить</button></div>';
    openModal(html);
  }

  function openSetNewPassModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">🔑 Новая парольная фраза</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">Сейф уже разблокирован. Задайте новую парольную фразу — старая перестанет работать. Новая фраза не хранится и не восстанавливается: сразу сохраните её в менеджере паролей (Пароли iCloud / Google Пароли).</div>' +
      '<div class="field"><label for="setnew-pass">Новая фраза</label><input id="setnew-pass" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="не короче 8 символов"></div>' +
      '<div class="field"><label for="setnew-pass2">Повторите новую фразу</label><input id="setnew-pass2" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="field-hint" id="setnew-strength">Надёжность фразы: — (минимум 8 символов)</div>' +
      '<div class="setup-error" id="setnew-error"></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="vault-set-new-submit">🔑 Сохранить новую фразу</button></div>';
    openModal(html);
    const input = document.getElementById('setnew-pass');
    if (input) {
      input.addEventListener('input', function () {
        updatePassphraseStrength('setnew-pass', 'setnew-strength');
      });
    }
  }

  async function setNewPassFromModal(btn) {
    const passEl = modalRoot.querySelector('#setnew-pass');
    const pass2El = modalRoot.querySelector('#setnew-pass2');
    const errEl = modalRoot.querySelector('#setnew-error');
    const pass = passEl ? String(passEl.value || '') : '';
    const pass2 = pass2El ? String(pass2El.value || '') : '';
    if (errEl) errEl.textContent = '';
    if (pass.length < 8) {
      if (errEl) errEl.textContent = 'Парольная фраза должна быть не короче 8 символов';
      return;
    }
    if (pass !== pass2) {
      if (errEl) errEl.textContent = 'Парольные фразы не совпадают';
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.changePassphraseWithCurrentKey(pass);
      closeModal();
      haptic('success');
      toast('🔑 Парольная фраза изменена');
      await refreshDeviceUnlockState();
      if (!state.vaultGate) render();
    } catch (err) {
      if (errEl) errEl.textContent = err && err.message ? err.message : 'Не удалось изменить фразу';
      haptic('error');
      if (btn) btn.disabled = false;
    }
  }

  async function changePassFromModal(btn) {
    const oldEl = modalRoot.querySelector('#change-old');
    const newEl = modalRoot.querySelector('#change-new');
    const new2El = modalRoot.querySelector('#change-new2');
    const errEl = modalRoot.querySelector('#change-error');
    const oldPass = oldEl ? String(oldEl.value || '') : '';
    const newPass = newEl ? String(newEl.value || '') : '';
    const newPass2 = new2El ? String(new2El.value || '') : '';
    if (errEl) errEl.textContent = '';
    if (!oldPass) {
      if (errEl) errEl.textContent = 'Введите текущую парольную фразу';
      return;
    }
    if (newPass.length < 8) {
      if (errEl) errEl.textContent = 'Новая фраза должна быть не короче 8 символов';
      return;
    }
    if (newPass !== newPass2) {
      if (errEl) errEl.textContent = 'Новые фразы не совпадают';
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.changePassphrase(oldPass, newPass);
      closeModal();
      haptic('success');
      toast('🔑 Парольная фраза изменена');
    } catch (err) {
      const msg = err && (err.message || err.description) ? err.message || err.description : 'Не удалось сменить фразу';
      if (errEl) errEl.textContent = msg;
      haptic('error');
      if (btn) btn.disabled = false;
    }
  }

  function openOwnersEditorModal(draft, notice) {
    const list =
      Array.isArray(draft) && draft.length
        ? draft
        : ownersList().map(function (o) {
            return { key: o.key, label: o.label };
          });
    const rows = list
      .map(function (o) {
        return (
          '<div class="owner-row" data-owner-key="' +
          esc(o.key) +
          '" style="display:flex;gap:8px;align-items:center;margin-bottom:8px">' +
          '<input class="owner-row-input" type="text" maxlength="40" placeholder="Название категории" value="' +
          esc(o.label) +
          '" style="flex:1">' +
          '<button type="button" class="icon-btn danger" data-modal-action="remove-owner-row" aria-label="Удалить владельца">✕</button>' +
          '</div>'
        );
      })
      .join('');
    const html =
      '<div class="modal-header"><div class="modal-title">👥 Владельцы карт</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">Переименуйте категории или добавьте свои (например «Муж», «Семья», «Бизнес»). Ключи карт не меняются при переименовании. При удалении владельца его карты можно перенести в другую категорию — карты не удаляются.</div>' +
      '<div id="owner-rows">' +
      rows +
      '</div>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="add-owner-row">➕ Добавить владельца</button>' +
      '<div class="setup-error" id="owners-error">' +
      esc(notice || '') +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="save-owners">💾 Сохранить</button></div>';
    state.pendingOwnersSave = null;
    openModal(html);
  }

  function collectOwnerRows() {
    const rows = modalRoot.querySelectorAll('.owner-row');
    const out = [];
    Array.prototype.forEach.call(rows, function (row) {
      const input = row.querySelector('.owner-row-input');
      out.push({
        key: row.dataset.ownerKey || '',
        label: input ? String(input.value || '').trim() : '',
      });
    });
    return out;
  }

  function addOwnerRow() {
    const container = modalRoot.querySelector('#owner-rows');
    if (!container) return;
    const key = 'cat_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const wrap = document.createElement('div');
    wrap.className = 'owner-row';
    wrap.dataset.ownerKey = key;
    wrap.setAttribute('style', 'display:flex;gap:8px;align-items:center;margin-bottom:8px');
    wrap.innerHTML =
      '<input class="owner-row-input" type="text" maxlength="40" placeholder="Название категории" style="flex:1">' +
      '<button type="button" class="icon-btn danger" data-modal-action="remove-owner-row" aria-label="Удалить владельца">✕</button>';
    container.appendChild(wrap);
    const input = wrap.querySelector('input');
    if (input) input.focus();
    haptic('selection');
  }

  function removeOwnerRow(btn) {
    const row = btn && btn.closest ? btn.closest('.owner-row') : null;
    const rows = modalRoot.querySelectorAll('.owner-row');
    const errEl = modalRoot.querySelector('#owners-error');
    if (!row) return;
    if (rows.length <= 1) {
      if (errEl) errEl.textContent = 'Нужен хотя бы один владелец';
      return;
    }
    row.remove();
    if (errEl) errEl.textContent = '';
    haptic('selection');
  }

  async function saveOwnersFromModal(btn) {
    if (state.busy) return;
    const errEl = modalRoot.querySelector('#owners-error');
    const next = collectOwnerRows();
    if (!next.length) {
      if (errEl) errEl.textContent = 'Нужен хотя бы один владелец';
      return;
    }
    if (
      next.some(function (o) {
        return !o.label || o.label.length > 40;
      })
    ) {
      if (errEl) errEl.textContent = 'У каждого владельца должно быть имя (1–40 символов)';
      return;
    }
    const existing = ownersList();
    const nextKeys = {};
    next.forEach(function (o) {
      nextKeys[o.key] = true;
    });
    const removed = existing.filter(function (o) {
      return !nextKeys[o.key];
    });
    const cards = state.data && Array.isArray(state.data.cards) ? state.data.cards : [];
    const affected = removed
      .map(function (o) {
        return {
          owner: o,
          cards: cards.filter(function (c) {
            return c.owner === o.key;
          }).length,
        };
      })
      .filter(function (x) {
        return x.cards > 0;
      });
    if (affected.length) {
      const totalCards = affected.reduce(function (s, x) {
        return s + x.cards;
      }, 0);
      const names = affected
        .map(function (x) {
          return x.owner.label + ': ' + x.cards + ' карт';
        })
        .join(', ');
      const options = next
        .map(function (o) {
          return '<option value="' + esc(o.key) + '">' + esc(o.label) + '</option>';
        })
        .join('');
      const html =
        '<div class="modal-header"><div class="modal-title">⚠️ Удаление владельца</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
        '<div class="error-box">У удаляемых владельцев есть карты (' +
        esc(names) +
        ' — всего ' +
        totalCards +
        '). Карты не будут удалены: они перейдут в выбранную категорию.</div>' +
        '<div class="field"><label for="owner-reassign">Перенести карты в</label><select id="owner-reassign">' +
        options +
        '</select></div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="owner-reassign-back">Назад</button>' +
        '<button type="button" class="btn btn-primary" data-modal-action="confirm-owner-reassign">Перенести и сохранить</button></div>';
      state.pendingOwnersSave = next;
      openModal(html);
      return;
    }
    await submitOwners(next, null, null, btn);
  }

  async function submitOwners(next, reassignTo, successExtra, btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const payload = { owners: next };
      if (reassignTo) payload.reassignTo = reassignTo;
      const res = await callEndpoint('saveOwners', payload);
      state.pendingOwnersSave = null;
      closeModal();
      haptic('success');
      toast(
        '👥 Владельцы сохранены' +
          (successExtra ||
            (res && res.reassigned
              ? ' · перенесено карт: ' + res.reassigned
              : '')),
      );
      await refresh();
    } catch (err) {
      haptic('error');
      const msg = err && (err.message || err.description) ? err.message || err.description : String(err);
      const errEl = modalRoot.querySelector('#owners-error') || modalRoot.querySelector('#owner-reassign-error');
      if (errEl) errEl.textContent = msg;
      else toast('⚠️ ' + msg, 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function confirmOwnerReassign(btn) {
    const next = state.pendingOwnersSave;
    if (!Array.isArray(next)) return;
    const select = modalRoot.querySelector('#owner-reassign');
    const target = select ? String(select.value || '') : '';
    await submitOwners(next, target, '', btn);
  }

  /* ---------------- Синхронизация с Яндекс Диском ---------------- */

  function hasSyncSupport() {
    if (APP_MODE !== 'local') return false;
    return Boolean(
      window.CardMinderBackend &&
        window.CardMinderBackend.sync &&
        typeof window.CardMinderBackend.sync.now === 'function',
    );
  }

  function yandexClientId() {
    try {
      return localStorage.getItem(YANDEX_CLIENT_ID_STORAGE) || YANDEX_OAUTH_CLIENT_ID_DEFAULT;
    } catch (err) {
      return YANDEX_OAUTH_CLIENT_ID_DEFAULT;
    }
  }

  function saveYandexClientId(value) {
    try {
      const v = String(value || '').trim();
      if (!v || v === YANDEX_OAUTH_CLIENT_ID_DEFAULT) {
        localStorage.removeItem(YANDEX_CLIENT_ID_STORAGE);
      } else {
        localStorage.setItem(YANDEX_CLIENT_ID_STORAGE, v);
      }
    } catch (err) {
      debugLog('saveYandexClientId', err);
    }
  }

  function yandexRedirectUri() {
    try {
      const host = String(window.location.hostname || '');
      if (host.endsWith('github.io')) {
        let path = String(window.location.pathname || '/');
        if (path.endsWith('/index.html')) path = path.slice(0, -10);
        if (!path.endsWith('/')) path += '/';
        return window.location.origin + path;
      }
    } catch (err) {
      debugLog('yandexRedirectUri', err);
    }
    return YANDEX_OAUTH_REDIRECT_FALLBACK;
  }

  function startYandexOAuth() {
    const clientId = yandexClientId();
    if (!clientId) {
      toast('⚠️ Укажите Client ID приложения Яндекс OAuth', 'error');
      return;
    }
    const state = randomOAuthState();
    try {
      localStorage.setItem(
        YANDEX_OAUTH_STATE_KEY,
        JSON.stringify({ state: state, at: Date.now() }),
      );
    } catch (err) {
      debugLog('startYandexOAuth', err);
    }
    const url =
      'https://oauth.yandex.ru/authorize?response_type=token&client_id=' +
      encodeURIComponent(clientId) +
      '&redirect_uri=' +
      encodeURIComponent(yandexRedirectUri()) +
      '&state=' +
      encodeURIComponent(state);
    window.location.href = url;
  }

  async function refreshSyncState() {
    if (!hasSyncSupport() || typeof window.CardMinderBackend.sync.status !== 'function') {
      state.sync = null;
      return null;
    }
    try {
      state.sync = await window.CardMinderBackend.sync.status();
    } catch (err) {
      state.sync = null;
    }
    return state.sync;
  }

  async function refreshGoogleDriveState() {
    if (
      APP_MODE !== 'local' ||
      !window.CardMinderBackend ||
      !window.CardMinderBackend.googleDrive ||
      typeof window.CardMinderBackend.googleDrive.status !== 'function'
    ) {
      state.googleDrive = null;
      return null;
    }
    try {
      state.googleDrive = await window.CardMinderBackend.googleDrive.status();
    } catch (err) {
      state.googleDrive = null;
    }
    return state.googleDrive;
  }

  async function processPendingOAuth() {
    if (!pendingOAuthToken && !pendingOAuthError) return;
    const token = pendingOAuthToken;
    const errText = pendingOAuthError;
    pendingOAuthToken = null;
    pendingOAuthError = null;
    if (errText) {
      toast('⚠️ Яндекс OAuth: ' + errText, 'error');
      return;
    }
    if (!token || !hasSyncSupport()) return;
    try {
      await window.CardMinderBackend.sync.setToken({ token: token, validate: true });
      haptic('success');
      toast('☁️ Яндекс Диск подключён');
    } catch (err) {
      toast(
        '⚠️ Не удалось сохранить токен Яндекса: ' +
          (err && err.message ? err.message : String(err)),
        'error',
      );
    }
  }

  function openYandexTokenModal() {
    const hasToken = Boolean(state.sync && state.sync.hasToken);
    const html =
      '<div class="modal-header"><div class="modal-title">☁️ Яндекс Диск</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">Токен хранится только на этом устройстве в зашифрованном виде и не попадает в репозиторий. Синхронизация идёт с вашим файлом <b>app:/vault.enc</b>.</div>' +
      '<div class="field"><label for="yandex-client-id">Client ID приложения Яндекс OAuth</label><input id="yandex-client-id" type="text" autocomplete="off" spellcheck="false" value="' +
      esc(yandexClientId()) +
      '"><div class="field-hint">По умолчанию встроен Client ID CardMinder; можно указать свой.</div></div>' +
      '<div class="field"><label for="yandex-token">OAuth-токен Яндекс Диска</label><textarea id="yandex-token" rows="3" autocomplete="off" spellcheck="false" placeholder="Вставьте токен, полученный для вашего приложения"></textarea></div>' +
      '<div class="setup-error" id="yandex-error"></div>' +
      '<div class="modal-actions">' +
      (hasToken
        ? '<button type="button" class="btn btn-danger" data-modal-action="yandex-token-clear">Отключить</button>'
        : '') +
      '<button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="yandex-token-save">💾 Сохранить токен</button>' +
      '</div>';
    openModal(html);
  }

  async function saveYandexTokenFromModal(btn) {
    const clientEl = modalRoot.querySelector('#yandex-client-id');
    const tokenEl = modalRoot.querySelector('#yandex-token');
    const errEl = modalRoot.querySelector('#yandex-error');
    saveYandexClientId(clientEl ? clientEl.value : '');
    const token = tokenEl ? String(tokenEl.value || '').trim() : '';
    if (errEl) errEl.textContent = '';
    if (!token) {
      if (errEl) errEl.textContent = 'Вставьте OAuth-токен Яндекс Диска';
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.sync.setToken({ token: token, validate: true });
      closeModal();
      haptic('success');
      toast('☁️ Яндекс Диск подключён');
      await refreshSyncState();
      render();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err && (err.message || err.description) ? err.message || err.description : 'Не удалось проверить токен';
      }
      if (btn) btn.disabled = false;
      haptic('error');
    }
  }

  async function clearYandexToken(btn) {
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.sync.clearToken();
      closeModal();
      haptic('selection');
      toast('☁️ Яндекс Диск отключён');
      await refreshSyncState();
      render();
    } catch (err) {
      const errEl = modalRoot.querySelector('#yandex-error');
      if (errEl) errEl.textContent = err && err.message ? err.message : 'Не удалось отключить';
      if (btn) btn.disabled = false;
    }
  }

  function formatBackupSize(size) {
    const n = Number(size);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return n + ' Б';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' КБ';
    return (n / (1024 * 1024)).toFixed(1) + ' МБ';
  }

  async function handleEncryptedImport(filename, content, passphrase) {
    if (
      !vaultSupport() ||
      typeof window.CardMinderBackend.vault.importEncrypted !== 'function'
    ) {
      toast('⚠️ Импорт зашифрованного сейфа недоступен', 'error');
      return;
    }
    if (state.busy) return;
    state.busy = true;
    const hadDevice = Boolean(state.deviceUnlock && state.deviceUnlock.enabled);
    try {
      const input = { content: content };
      if (passphrase) input.passphrase = passphrase;
      const res = await window.CardMinderBackend.vault.importEncrypted(input);
      if (res && res.key_changed) {
        await refreshDeviceUnlockState();
        if (hadDevice) await ensureDeviceUnlockEnabled();
      }
      await syncLocalNotifications();
      haptic('success');
      toast('🔐 Сейф восстановлен из файла: ' + filename);
      await refresh();
    } catch (err) {
      if (err && err.code === 'PASSPHRASE_REQUIRED') {
        state.pendingSyncInput = {
          __importEncrypted: content,
          __importName: filename,
        };
        openSyncPassphraseModal();
        return;
      }
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      await refreshSyncState();
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function openYandexBackupsModal() {
    if (!hasSyncSupport() || state.busy) return;
    state.busy = true;
    try {
      const items = await window.CardMinderBackend.sync.listBackups({});
      const rows = Array.isArray(items) && items.length
        ? items
            .map(function (it) {
              const name = it.name || String(it.path || '').split('/').pop();
              const when = it.created ? formatDateTimeMsk(it.created) + ' МСК' : '';
              const size = formatBackupSize(it.size);
              const path = it.path || 'app:/backups/' + name;
              return (
                '<button type="button" class="btn btn-ghost" style="justify-content:flex-start;text-align:left" data-modal-action="sync-restore-backup" data-path="' +
                esc(path) +
                '">📦 <b>' +
                esc(name) +
                '</b>' +
                (when ? ' · ' + esc(when) : '') +
                (size ? ' · ' + esc(size) : '') +
                '</button>'
              );
            })
            .join('')
        : '<div class="field-hint">На Яндекс Диске пока нет резервных копий в app:/backups/.</div>';
      const html =
        '<div class="modal-header"><div class="modal-title">🗂 Восстановить из бэкапа</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
        '<div class="error-box">Восстановление заменит локальные данные версией из выбранного бэкапа. Текущий облачный <b>app:/vault.enc</b> не изменится до следующей синхронизации (перед загрузкой будет создана ещё одна копия).</div>' +
        '<div class="field-hint">Если бэкап создан с другой парольной фразой, приложение запросит её.</div>' +
        rows +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>';
      openModal(html);
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : 'Не удалось получить список бэкапов'), 'error');
    } finally {
      state.busy = false;
    }
  }

  async function runYandexRestore(path, passphrase) {
    if (!hasSyncSupport() || state.busy) return;
    state.busy = true;
    const hadDevice = Boolean(state.deviceUnlock && state.deviceUnlock.enabled);
    try {
      const input = { path: path };
      if (passphrase) input.passphrase = passphrase;
      const res = await window.CardMinderBackend.sync.restoreBackup(input);
      if (res && res.key_changed) {
        await refreshDeviceUnlockState();
        if (hadDevice) await ensureDeviceUnlockEnabled();
      }
      await syncLocalNotifications();
      haptic('success');
      toast('🗂 Сейф восстановлен из бэкапа — нажмите «Синхронизировать», чтобы обновить облако');
      await refresh();
    } catch (err) {
      if (err && err.code === 'PASSPHRASE_REQUIRED') {
        state.pendingSyncInput = { __restorePath: path };
        openSyncPassphraseModal();
        return;
      }
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      await refreshSyncState();
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function logoutYandexFromUi(btn) {
    if (state.busy) return;
    if (
      !window.confirm(
        'Выйти из аккаунта Яндекс Диска? Токен и данные синхронизации будут удалены с этого устройства, синхронизация остановится. Локальный сейф и файл в облаке останутся.',
      )
    ) {
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.sync.clearToken();
      state.sync = null;
      haptic('success');
      toast('🚪 Вы вышли из аккаунта Яндекса');
      await refreshSyncState();
      if (!state.vaultGate) render();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : 'Не удалось выйти из аккаунта'), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  function isVaultUnlockedLocal() {
    return Boolean(
      vaultSupport() &&
        !state.vaultGate &&
        state.data &&
        window.CardMinderBackend &&
        window.CardMinderBackend.vault &&
        typeof window.CardMinderBackend.vault.isUnlocked === 'function' &&
        window.CardMinderBackend.vault.isUnlocked(),
    );
  }

  async function autoLockNow(reason) {
    if (!vaultSupport() || state.vaultGate) return;
    try {
      await window.CardMinderBackend.vault.lock();
    } catch (err) {
      debugLog('autoLockNow', err);
    }
    closeModal();
    state.data = null;
    state.deviceUnlock = null;
    state.sync = null;
    state.loading = false;
    state.error = null;
    state.busy = false;
    state.lastActivity = Date.now();
    await openVaultGate();
    toast(
      reason === 'idle'
        ? '🔒 Сейф заблокирован по неактивности'
        : '🔒 Сейф заблокирован (приложение было в фоне)',
    );
  }

  function setupAutoLock() {
    if (state.autoLockBound) return;
    state.autoLockBound = true;
    state.lastActivity = Date.now();
    const touch = function () {
      state.lastActivity = Date.now();
    };
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) {
      document.addEventListener(ev, touch, { passive: true });
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        state.hiddenAt = Date.now();
        return;
      }
      const away = state.hiddenAt ? Date.now() - state.hiddenAt : 0;
      state.hiddenAt = null;
      state.lastActivity = Date.now();
      if (!isVaultUnlockedLocal()) return;
      if (away >= AUTO_LOCK_BG_MS) {
        autoLockNow('background');
      } else {
        maybeAutoSync();
      }
    });
    setInterval(function () {
      if (!isVaultUnlockedLocal()) return;
      if (state.lastActivity && Date.now() - state.lastActivity >= AUTO_LOCK_IDLE_MS) {
        autoLockNow('idle');
      }
    }, 30000);
  }

  async function maybeAutoSync() {
    if (!hasSyncSupport() || state.busy || state.vaultGate) return;
    if (!isVaultUnlockedLocal()) return;
    if (modalRoot && modalRoot.innerHTML.trim()) return;
    const info = state.sync || (await refreshSyncState());
    if (!info || !info.hasToken) return;
    const now = Date.now();
    if (state.lastAutoSyncAt && now - state.lastAutoSyncAt < 60000) return;
    state.lastAutoSyncAt = now;
    await runYandexSync({}, { auto: true });
  }

  function openSyncConflictModal(res) {
    const remote = (res && res.remote) || {};
    const local = (res && res.local) || {};
    const fmtOpt = function (v) {
      return v ? formatDateTimeMsk(v) + ' МСК' : '—';
    };
    const localCards = local.cards != null ? local.cards : '?';
    const remoteCards = remote.cards != null ? remote.cards : '?';
    const localDate = fmtOpt(local.updated_at || local.last_synced_at);
    const remoteDate = fmtOpt(remote.updated_at || remote.modified);
    const remoteSize = remote.size != null ? formatBackupSize(remote.size) : '—';
    const html =
      '<div class="modal-header"><div class="modal-title">⚠️ Конфликт синхронизации</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="error-box">Данные изменились и на этом устройстве, и в облаке. Выберите, какую версию оставить. Перед перезаписью облака автоматически создаётся резервная копия в <b>app:/backups/</b>.</div>' +
      '<div class="modal-info">' +
      '<div><b>Локальная версия:</b> карт ' +
      esc(String(localCards)) +
      ' · изменена ' +
      esc(localDate) +
      (local.last_synced_at ? ' · последняя синхронизация ' + esc(fmtOpt(local.last_synced_at)) : '') +
      '</div>' +
      '<div><b>Облачная версия:</b> карт ' +
      esc(String(remoteCards)) +
      ' · изменена ' +
      esc(remoteDate) +
      ' · размер ' +
      esc(remoteSize) +
      (remote.md5 ? ' · md5 ' + esc(String(remote.md5).slice(0, 8)) : '') +
      '</div></div>' +
      '<div class="modal-actions" style="flex-direction:column;align-items:stretch">' +
      '<button type="button" class="btn btn-primary" data-modal-action="sync-conflict-download">⬇️ Скачать из облака (заменить локальные)</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="sync-conflict-upload">⬆️ Загрузить мои данные (с бэкапом облака)</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '</div>';
    openModal(html);
  }

  function openSyncPassphraseModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">🔑 Парольная фраза облачного сейфа</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">Облачный сейф создан на другом устройстве с другой солью. Введите парольную фразу этого сейфа, чтобы расшифровать его и принять данные.</div>' +
      '<div class="field"><label for="sync-passphrase">Парольная фраза</label><input id="sync-passphrase" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="setup-error" id="sync-passphrase-error"></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="sync-passphrase-submit">🔓 Расшифровать и синхронизировать</button></div>';
    openModal(html);
  }

  async function submitSyncPassphrase(btn) {
    const passEl = modalRoot.querySelector('#sync-passphrase');
    const errEl = modalRoot.querySelector('#sync-passphrase-error');
    const pass = passEl ? String(passEl.value || '') : '';
    if (!pass) {
      if (errEl) errEl.textContent = 'Введите парольную фразу';
      return;
    }
    const baseInput = state.pendingSyncInput || {};
    if (Object.prototype.hasOwnProperty.call(baseInput, '__googleFileId')) {
      const googleFileId = baseInput.__googleFileId || '';
      state.pendingSyncInput = null;
      closeModal();
      await runGoogleRestore(googleFileId, pass);
      return;
    }
    if (baseInput.__restorePath) {
      const restorePath = baseInput.__restorePath;
      state.pendingSyncInput = null;
      closeModal();
      await runYandexRestore(restorePath, pass);
      return;
    }
    if (baseInput.__importEncrypted) {
      const content = baseInput.__importEncrypted;
      const name = baseInput.__importName || 'backup.enc';
      state.pendingSyncInput = null;
      closeModal();
      await handleEncryptedImport(name, content, pass);
      return;
    }
    const input = Object.assign({}, baseInput, { passphrase: pass });
    state.pendingSyncInput = null;
    closeModal();
    await runYandexSync(input);
  }

  async function runYandexSync(input, opts) {
    if (!hasSyncSupport()) return;
    if (state.busy) return;
    state.busy = true;
    state.syncBusy = true;
    if (state.tab === 'backup' && !state.vaultGate) render();
    const hadDevice = Boolean(state.deviceUnlock && state.deviceUnlock.enabled);
    try {
      const res = await window.CardMinderBackend.sync.now(input || {});
      if (res && res.status === 'conflict') {
        openSyncConflictModal(res);
        return;
      }
      haptic('success');
      await syncLocalNotifications();
      if (res && (res.status === 'downloaded' || res.status === 'conflict_resolved_download')) {
        if (res.key_changed) {
          await refreshDeviceUnlockState();
          if (hadDevice) await ensureDeviceUnlockEnabled();
        }
        toast('☁️ Сейф обновлён из облака');
        await refresh();
      } else if (res && (res.status === 'uploaded' || res.status === 'conflict_resolved_upload')) {
        toast(
          res.backup
            ? '☁️ Загружено в Яндекс Диск · бэкап облака создан'
            : '☁️ Загружено в Яндекс Диск',
        );
      } else {
        toast('☁️ Синхронизировано: изменений нет');
      }
    } catch (err) {
      if (err && err.code === 'PASSPHRASE_REQUIRED') {
        state.pendingSyncInput = input || {};
        openSyncPassphraseModal();
        return;
      }
      if (err && err.code === 'AUTH') {
        haptic('error');
        toast('⚠️ Токен Яндекс Диска недействителен — переподключите аккаунт', 'error');
        if (!modalRoot || !modalRoot.innerHTML.trim()) openYandexTokenModal();
        return;
      }
      if (
        opts &&
        opts.auto &&
        err &&
        (err.code === 'NETWORK' || err.code === 'SERVER' || err.code === 'RATE_LIMIT')
      ) {
        console.warn('auto sync failed', err);
        return;
      }
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      state.syncBusy = false;
      await refreshSyncState();
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  function syncBadgeInfo(info, busy) {
    if (busy) {
      return { state: 'busy', label: '⏳ Синхронизация…', detail: 'идёт обмен с Яндекс Диском' };
    }
    if (!info || !info.hasToken) {
      return { state: 'idle', label: '☁️ Не подключено', detail: 'войдите через Яндекс или введите токен' };
    }
    const meta = info.meta || {};
    const when = meta.last_synced_at
      ? formatDateTimeMsk(meta.last_synced_at) + ' МСК'
      : '';
    if (!info.synced_once && !meta.last_synced_at) {
      return { state: 'pending', label: '○ Ожидает первой синхронизации', detail: 'нажмите «Синхронизировать»' };
    }
    if (info.local_changed) {
      return {
        state: 'dirty',
        label: '● Есть локальные изменения',
        detail: 'не отправлены в облако' + (when ? ' · последняя синхронизация ' + when : ''),
      };
    }
    return {
      state: 'ok',
      label: '✓ Синхронизировано',
      detail: when ? 'последняя синхронизация ' + when : 'изменений нет',
    };
  }

  function renderYandexSyncHtml() {
    if (!hasSyncSupport()) return '';
    const info = state.sync || {};
    const meta = info.meta || {};
    const hasToken = Boolean(info.hasToken);
    const lastSync = meta.last_synced_at
      ? formatDateTimeMsk(meta.last_synced_at) + ' МСК'
      : 'ещё не синхронизировалось';
    const badge = syncBadgeInfo(info, state.syncBusy);
    return (
      '<div class="section-card">' +
      '<div class="section-title">☁️ Яндекс Диск</div>' +
      '<div class="field-hint">Синхронизация напрямую с вашим Яндекс Диском: <b>app:/vault.enc</b>, резервные копии — <b>app:/backups/</b>. Токен хранится только на устройстве в зашифрованном виде.</div>' +
      '<div class="sync-status sync-' +
      esc(badge.state) +
      '" role="status" aria-live="polite"><span class="sync-dot" aria-hidden="true"></span><span><b>' +
      esc(badge.label) +
      '</b>' +
      (badge.detail ? ' <span class="sync-detail">· ' + esc(badge.detail) + '</span>' : '') +
      '</span></div>' +
      (hasToken
        ? '<div class="field-hint">Статус: <b>подключено</b><br>Последняя синхронизация: ' +
          esc(lastSync) +
          '</div>' +
          '<button type="button" class="btn btn-primary" data-action="yandex-sync-now"' +
          (state.syncBusy ? ' disabled' : '') +
          '>' +
          (state.syncBusy ? '⏳ Синхронизация…' : '🔄 Синхронизировать') +
          '</button>' +
          '<button type="button" class="btn btn-ghost" data-action="yandex-backups"' +
          (state.syncBusy ? ' disabled' : '') +
          '>🗂 Восстановить из бэкапа</button>' +
          '<button type="button" class="btn btn-ghost" data-action="yandex-token-modal">⚙️ Токен / настройки</button>' +
          '<button type="button" class="btn btn-ghost danger" data-action="yandex-logout">🚪 Выйти из аккаунта Яндекса</button>'
        : '<div class="field-hint">Статус: <b>не подключено</b></div>' +
          '<button type="button" class="btn btn-primary" data-action="yandex-oauth">🔐 Войти через Яндекс</button>' +
          '<button type="button" class="btn btn-ghost" data-action="yandex-token-modal">✏️ Ввести токен вручную</button>') +
      '</div>'
    );
  }

  /* ---------------- Google Диск: OAuth и бэкап ---------------- */

  function hasGoogleDriveSupport() {
    if (APP_MODE !== 'local') return false;
    return Boolean(
      window.CardMinderBackend &&
        window.CardMinderBackend.googleDrive &&
        typeof window.CardMinderBackend.googleDrive.status === 'function',
    );
  }

  function hasGoogleServerless() {
    return Boolean(
      tg &&
        isTelegramMiniApp(tg) &&
        tg.Serverless &&
        typeof tg.Serverless.call === 'function' &&
        getInitData(tg),
    );
  }

  function googleClientId() {
    try {
      const saved = localStorage.getItem(GOOGLE_CLIENT_ID_STORAGE) || '';
      if (saved) return saved;
    } catch (err) {
      debugLog('googleClientId', err);
    }
    if (typeof window !== 'undefined' && window.CARDMINDER_GOOGLE_CLIENT_ID) {
      return String(window.CARDMINDER_GOOGLE_CLIENT_ID).trim();
    }
    return '';
  }

  function saveGoogleClientId(value) {
    try {
      const v = String(value || '').trim();
      if (!v) localStorage.removeItem(GOOGLE_CLIENT_ID_STORAGE);
      else localStorage.setItem(GOOGLE_CLIENT_ID_STORAGE, v);
    } catch (err) {
      debugLog('saveGoogleClientId', err);
    }
  }

  function googleOAuthServerCall(payload) {
    if (!tg || !tg.Serverless || typeof tg.Serverless.call !== 'function') {
      return Promise.reject(new Error('Google OAuth доступен только в Telegram Mini App'));
    }
    return new Promise(function (resolve, reject) {
      try {
        tg.Serverless.call('googleOAuth', payload || {}, function (err, result) {
          if (err) {
            const parameters = err.parameters || {};
            const e = makeEndpointError(
              err.message || err.description || 'Ошибка Google OAuth',
              err.type,
              parameters,
            );
            e.code = parameters.code || err.code || '';
            reject(e);
            return;
          }
          resolve(result || {});
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  async function resolveGoogleClientId() {
    const existing = googleClientId();
    if (existing) return existing;
    if (hasGoogleServerless()) {
      const cfg = await googleOAuthServerCall({ action: 'config' });
      if (cfg && cfg.client_id) {
        saveGoogleClientId(cfg.client_id);
        return cfg.client_id;
      }
    }
    throw new Error('Не настроен Google OAuth Client ID');
  }

  function refreshGoogleTokensViaServer(payload) {
    return googleOAuthServerCall({
      action: 'refresh',
      refresh_token: payload && payload.refresh_token ? payload.refresh_token : '',
    });
  }

  function googleDriveOptions() {
    const opts = {};
    if (hasGoogleServerless()) opts.refreshTokens = refreshGoogleTokensViaServer;
    return opts;
  }

  function storeGoogleOAuthState(mode) {
    const st = randomOAuthState();
    try {
      localStorage.setItem(
        GOOGLE_OAUTH_STATE_KEY,
        JSON.stringify({ state: st, mode: mode, at: Date.now() }),
      );
    } catch (err) {
      debugLog('storeGoogleOAuthState', err);
    }
    return st;
  }

  const GOOGLE_OAUTH_STATE_RE = /^[A-Za-z0-9._~-]{1,256}$/;

  function isValidGoogleOAuthState(value) {
    return GOOGLE_OAUTH_STATE_RE.test(String(value == null ? '' : value).trim());
  }

  function validateGoogleOAuthState(returnedState, mode, opts) {
    if (opts && opts.manual) return true;
    const incomingState = String(returnedState || '').trim();
    let stored = null;
    try {
      const raw = localStorage.getItem(GOOGLE_OAUTH_STATE_KEY);
      stored = raw ? JSON.parse(raw) : null;
    } catch (err) {
      stored = null;
    }
    const savedState = stored && stored.state ? String(stored.state).trim() : '';
    if (savedState) {
      if (!incomingState || incomingState !== savedState) return false;
      if (mode && stored.mode && stored.mode !== mode) return false;
      return true;
    }
    // iPhone standalone PWA и Telegram Mini App открывают OAuth в изолированном
    // SFSafariViewController/внешнем браузере с отдельным localStorage: savedState
    // в основном окне может отсутствовать. Принимаем валидный incomingState с
    // токеном/кодом, полученным со страницы oauth-google.html того же origin.
    return Boolean(incomingState && isValidGoogleOAuthState(incomingState));
  }

  function openGoogleAuthUrl(url) {
    if (ANDROID_BRIDGE && typeof ANDROID_BRIDGE.openExternalUrl === 'function') {
      try {
        ANDROID_BRIDGE.openExternalUrl(url);
        return 'external';
      } catch (err) {
        debugLog('openGoogleAuthUrl.android', err);
      }
    }
    if (tg && isTelegramMiniApp(tg) && typeof tg.openLink === 'function') {
      try {
        tg.openLink(url);
        return 'external';
      } catch (err) {
        debugLog('openGoogleAuthUrl.tg', err);
      }
    }
    let popup = null;
    try {
      popup = window.open(url, 'cardminder-google-oauth', 'width=520,height=720');
    } catch (err) {
      popup = null;
    }
    if (popup) return 'popup';
    window.location.href = url;
    return 'redirect';
  }

  function openExternalUrl(url) {
    if (ANDROID_BRIDGE && typeof ANDROID_BRIDGE.openExternalUrl === 'function') {
      try {
        ANDROID_BRIDGE.openExternalUrl(url);
        return 'external';
      } catch (err) {
        debugLog('openExternalUrl.android', err);
      }
    }
    if (tg && isTelegramMiniApp(tg) && typeof tg.openLink === 'function') {
      try {
        tg.openLink(url);
        return 'external';
      } catch (err) {
        debugLog('openExternalUrl.tg', err);
      }
    }
    let popup = null;
    try {
      popup = window.open(url, 'cardminder-external', 'width=520,height=720');
    } catch (err) {
      popup = null;
    }
    if (popup) return 'popup';
    window.location.href = url;
    return 'redirect';
  }

  // Добровольная поддержка проекта: открывает DONATE_URL в подходящем окружении.
  // Telegram — во внешнем браузере (СБП/T-Pay), APK — через мост, PWA — новая вкладка.
  function openDonateLink(url = DONATE_URL) {
    const target = url || DONATE_URL;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      toast('Для перехода на страницу поддержки нужен интернет', 'error');
      return 'offline';
    }
    const tgApp = window.Telegram && window.Telegram.WebApp;
    if (tgApp && typeof tgApp.openLink === 'function') {
      try {
        tgApp.openLink(target, { try_instant_view: false });
        return 'telegram';
      } catch (err) {
        debugLog('openDonateLink.tg', err);
      }
    }
    const androidBridge = window.CardMinderAndroid;
    if (androidBridge && typeof androidBridge.openExternalUrl === 'function') {
      try {
        androidBridge.openExternalUrl(target);
        return 'android';
      } catch (err) {
        debugLog('openDonateLink.android', err);
      }
    }
    let popup = null;
    try {
      popup = window.open(target, '_blank', 'noopener,noreferrer');
    } catch (err) {
      debugLog('openDonateLink.open', err);
      popup = null;
    }
    if (popup) return 'popup';
    try {
      window.location.href = target;
      return 'redirect';
    } catch (err) {
      debugLog('openDonateLink.location', err);
      toast('Не удалось открыть страницу поддержки', 'error');
      return 'error';
    }
  }

  function hasYandexBackupToken() {
    const settings = state.data && state.data.settings;
    if (!settings || typeof settings !== 'object') return false;
    if (settings.yandex_backup_token_set === true) return true;
    return (
      typeof settings.yandex_backup_token === 'string' &&
      Boolean(settings.yandex_backup_token.trim())
    );
  }

  function renderTelegramSyncHtml() {
    if (APP_MODE === 'local') return '';
    const settings = (state.data && state.data.settings) || {};
    const mode = settings.yandex_backup_mode === 'yandex_disk' ? 'yandex_disk' : 'telegram';
    const isYandex = mode === 'yandex_disk';
    const hasToken = hasYandexBackupToken();
    const lastSync =
      settings.yandex_backup_last_sync && typeof settings.yandex_backup_last_sync === 'object'
        ? settings.yandex_backup_last_sync
        : null;
    let lastSyncText = 'ещё не выгружался';
    if (lastSync && lastSync.at) {
      const when = formatDateTimeMsk(lastSync.at);
      lastSyncText =
        (when || String(lastSync.at)) +
        ' • ' +
        (lastSync.ok ? 'OK' : 'Ошибка' + (lastSync.error ? ': ' + lastSync.error : ''));
    } else if (lastSync && lastSync.ok === false && lastSync.error) {
      lastSyncText = 'Ошибка: ' + lastSync.error;
    }
    const hintTelegram =
      'Данные автоматически доступны на всех ваших устройствах внутри Telegram. Раз в неделю бот присылает резервный JSON-файл в личный чат. Чтобы перенести данные в PWA или APK, используйте ручной экспорт/импорт';
    const hintYandex =
      'Сервер бота будет автоматически сохранять актуальный JSON-бэкап на ваш Яндекс Диск (<b>Приложения/CardMinder/backups/cardminder-tg-sync.json</b>) при ежедневном/недельном задании и по кнопке, чтобы вы могли легко импортировать его в автономный PWA или Android APK';
    const disabled = state.busy ? ' disabled' : '';
    return (
      '<div class="section-card">' +
      '<div class="section-title">☁️ Синхронизация и бэкапы</div>' +
      '<div class="field-hint">Режим облачной синхронизации и резервных копий для Telegram Mini App.</div>' +
      '<div class="sync-mode-switch" role="radiogroup" aria-label="Режим синхронизации и бэкапов">' +
      '<button type="button" class="sync-mode-option' +
      (!isYandex ? ' active' : '') +
      '" data-action="set-sync-mode" data-mode="telegram" role="radio" aria-checked="' +
      (!isYandex ? 'true' : 'false') +
      '"' +
      disabled +
      '>Облако Telegram + бэкапы в чат</button>' +
      '<button type="button" class="sync-mode-option' +
      (isYandex ? ' active' : '') +
      '" data-action="set-sync-mode" data-mode="yandex_disk" role="radio" aria-checked="' +
      (isYandex ? 'true' : 'false') +
      '"' +
      disabled +
      '>Облако Telegram + автовыгрузка на Яндекс Диск</button>' +
      '</div>' +
      '<div class="field-hint sync-mode-hint">' +
      (isYandex ? hintYandex : esc(hintTelegram)) +
      '</div>' +
      (isYandex
        ? '<div class="yandex-backup-box">' +
          '<div class="field-hint">Серверная автовыгрузка сохраняет JSON-бэкап в <b>app:/backups/cardminder-tg-sync.json</b> (папка <b>Приложения/CardMinder/backups</b> на Яндекс Диске). Токен хранится в настройках владельца и не попадает в JSON-бэкап.</div>' +
          '<button type="button" class="btn btn-ghost yandex-token-link" data-action="open-yandex-token-link">Получить OAuth-токен Яндекс Диска</button>' +
          '<div class="field"><label for="yandex-backup-token">OAuth-токен Яндекс Диска</label><input id="yandex-backup-token" type="password" autocomplete="off" spellcheck="false" placeholder="' +
          (hasToken ? '•••••••• (токен сохранён)' : 'Вставьте OAuth-токен Яндекс Диска') +
          '"></div>' +
          '<div class="field-hint">Статус токена: <b>' +
          (hasToken ? 'токен задан' : 'токен не задан') +
          '</b>. Токен не возвращается в интерфейс и не включается в резервную копию.</div>' +
          '<div class="yandex-backup-actions">' +
          '<button type="button" class="btn btn-primary" data-action="save-yandex-backup-token"' +
          disabled +
          '>💾 Сохранить токен</button>' +
          (hasToken
            ? '<button type="button" class="btn btn-ghost danger" data-action="clear-yandex-backup-token"' +
              disabled +
              '>Очистить</button>'
            : '') +
          '<button type="button" class="btn btn-ghost" data-action="sync-yandex-backup-now"' +
          (state.busy || !hasToken ? ' disabled' : '') +
          '>☁️ Выгрузить сейчас</button>' +
          '</div>' +
          '<div class="field-hint yandex-backup-status">Последняя выгрузка: <b>' +
          esc(lastSyncText) +
          '</b></div>' +
          '</div>'
        : '') +
      '</div>'
    );
  }

  function openGoogleTokenModal(mode, note) {
    const isCode = mode === 'code';
    const hint = isCode
      ? 'Откройте Google и разрешите доступ к скрытой папке приложения. Если Google открылся во внешнем браузере, скопируйте код со страницы <b>oauth-google.html</b> и вставьте его сюда — обмен выполнится через защищённый эндпоинт Telegram Mini App.'
      : mode === 'implicit'
        ? 'Откройте Google и разрешите доступ. Если Google открылся во внешнем браузере или приложении, скопируйте токен доступа со страницы <b>oauth-google.html</b> и вставьте его сюда.'
        : 'Вставьте код авторизации или токен доступа со страницы <b>oauth-google.html</b>.';
    const html =
      '<div class="modal-header"><div class="modal-title">☁️ Google Диск</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">' +
      hint +
      '</div>' +
      (note ? '<div class="field-hint">' + esc(note) + '</div>' : '') +
      '<div class="field"><label for="google-oauth-manual">Код авторизации или токен доступа</label><textarea id="google-oauth-manual" rows="3" data-mode="' +
      esc(mode || '') +
      '" autocomplete="off" spellcheck="false" placeholder="Вставьте код или токен, либо полный URL со страницы oauth-google.html"></textarea></div>' +
      (isCode || mode === 'implicit'
        ? '<button type="button" class="btn btn-ghost" data-modal-action="google-oauth-reopen">🔐 Открыть Google ещё раз</button>'
        : '') +
      '<div class="setup-error" id="google-oauth-error"></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="google-oauth-submit-manual">Подключить</button></div>';
    openModal(html);
  }

  async function startGoogleOAuth() {
    if (state.busy || googleAuthInFlight) return;
    try {
      const clientId = await resolveGoogleClientId();
      if (hasGoogleServerless()) {
        const st = storeGoogleOAuthState('code');
        const url = buildGoogleCodeAuthUrl({
          clientId: clientId,
          redirectUri: GOOGLE_OAUTH_REDIRECT_URI,
          state: st,
        });
        openGoogleAuthUrl(url);
        openGoogleTokenModal('code', 'Ожидаем авторизацию Google…');
        return;
      }
      const st = storeGoogleOAuthState('implicit');
      const url = buildGoogleImplicitAuthUrl({
        clientId: clientId,
        redirectUri: GOOGLE_OAUTH_REDIRECT_URI,
        state: st,
      });
      const how = openGoogleAuthUrl(url);
      if (how === 'redirect') return;
      openGoogleTokenModal(
        'implicit',
        how === 'external'
          ? 'После входа скопируйте токен со страницы oauth-google.html и вставьте его сюда.'
          : 'Ожидаем подтверждение в открытом окне Google… Если окно не открылось, скопируйте токен со страницы oauth-google.html.',
      );
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    }
  }

  async function connectGoogleDriveTokens(tokens, opts) {
    const drive =
      window.CardMinderBackend &&
      window.CardMinderBackend.googleDrive;
    if (!drive) throw new Error('Google Диск недоступен');
    const input = {
      access_token: tokens.access_token,
      token_type: tokens.token_type,
      expires_in: tokens.expires_in,
      scope: tokens.scope,
      refresh_token: tokens.refresh_token || '',
      mode: opts && opts.mode === 'code' ? 'code' : 'implicit',
      validate: true,
      state: opts && opts.state != null ? String(opts.state).trim() : '',
      manual: Boolean(opts && opts.manual),
    };
    if (typeof drive.connect === 'function') return drive.connect(input);
    return drive.setTokens(input);
  }

  async function completeGoogleOAuthPayload(parsedInput, opts) {
    const parsed = parseGoogleOAuthInput(parsedInput);
    const manual = Boolean(opts && opts.manual);
    if (parsed.error) {
      throw new Error(parsed.error_description || parsed.error);
    }
    if (parsed.code) {
      if (!hasGoogleServerless()) {
        throw new Error(
          'Обмен кода доступен только в Telegram Mini App. Для PWA/APK скопируйте токен доступа со страницы oauth-google.html.',
        );
      }
      if (!manual && !validateGoogleOAuthState(parsed.state, 'code', opts)) {
        throw new Error('Проверка state не пройдена — повторите вход через Google');
      }
      const tokens = await googleOAuthServerCall({
        action: 'exchange',
        code: parsed.code,
        redirect_uri: GOOGLE_OAUTH_REDIRECT_URI,
      });
      if (!tokens || !tokens.access_token) throw new Error('Google не вернул access_token');
      return connectGoogleDriveTokens(
        {
          access_token: tokens.access_token,
          token_type: tokens.token_type,
          expires_in: tokens.expires_in,
          scope: tokens.scope,
          refresh_token: tokens.refresh_token || '',
        },
        { mode: 'code', state: parsed.state, manual: manual },
      );
    }
    if (parsed.access_token) {
      if (!manual && !validateGoogleOAuthState(parsed.state, 'implicit', opts)) {
        throw new Error('Проверка state не пройдена — повторите вход через Google');
      }
      return connectGoogleDriveTokens(
        {
          access_token: parsed.access_token,
          token_type: parsed.token_type,
          expires_in: parsed.expires_in,
          scope: parsed.scope,
        },
        { mode: 'implicit', state: parsed.state, manual: manual },
      );
    }
    throw new Error('Не удалось найти код авторизации или токен');
  }

  async function processGoogleCallbackPayload(payload, opts) {
    if (googleAuthInFlight) return null;
    if (!hasGoogleDriveSupport() || !isVaultUnlockedLocal()) return null;
    googleAuthInFlight = true;
    state.googleBusy = true;
    if (state.tab === 'backup' && !state.vaultGate) render();
    try {
      try {
        const raw = localStorage.getItem(GOOGLE_OAUTH_CALLBACK_KEY);
        if (raw) {
          const pending = JSON.parse(raw);
          if (pending && pending.at && Date.now() - Number(pending.at) < 10 * 60 * 1000) {
            // если пришёл отдельный payload — не теряем его, иначе обработаем сохранённый
          }
          localStorage.removeItem(GOOGLE_OAUTH_CALLBACK_KEY);
        }
      } catch (err) {
        /* noop */
      }
      const res = await completeGoogleOAuthPayload(payload, opts || {});
      haptic('success');
      toast('☁️ Google Диск подключён');
      closeModal();
      await refreshGoogleDriveState();
      if (state.tab === 'backup' && !state.vaultGate) render();
      return res;
    } catch (err) {
      const msg =
        err && (err.message || err.description) ? err.message || err.description : String(err);
      haptic('error');
      if (opts && opts.modalErrEl) {
        opts.modalErrEl.textContent = msg;
      } else {
        toast('⚠️ ' + msg, 'error');
      }
      if (state.tab === 'backup' && !state.vaultGate) render();
      throw err;
    } finally {
      googleAuthInFlight = false;
      state.googleBusy = false;
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function processPendingGoogleCallback() {
    let raw = null;
    try {
      raw = localStorage.getItem(GOOGLE_OAUTH_CALLBACK_KEY);
    } catch (err) {
      raw = null;
    }
    if (!raw) return false;
    let payload = null;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      payload = null;
    }
    try {
      localStorage.removeItem(GOOGLE_OAUTH_CALLBACK_KEY);
    } catch (err) {
      debugLog('processPendingGoogleCallback', err);
    }
    if (!payload || typeof payload !== 'object') return false;
    if (payload.at && Date.now() - Number(payload.at) > 10 * 60 * 1000) return false;
    try {
      await processGoogleCallbackPayload(payload, { fromStorage: true });
      return true;
    } catch (err) {
      debugLog('processPendingGoogleCallback', err);
      return false;
    }
  }

  function handleGoogleOAuthMessage(event) {
    if (!event || !event.data || event.data.type !== 'cardminder-google-oauth') return;
    const origin = String(event.origin || '');
    if (
      origin &&
      origin !== window.location.origin &&
      origin !== 'https://proshletsov.github.io'
    ) {
      return;
    }
    if (!isVaultUnlockedLocal()) return;
    processGoogleCallbackPayload(event.data, { fromMessage: true }).catch(function (err) {
      debugLog('handleGoogleOAuthMessage', err);
    });
  }

  function handleGoogleOAuthStorage(event) {
    if (!event || event.key !== GOOGLE_OAUTH_CALLBACK_KEY || !event.newValue) return;
    if (!isVaultUnlockedLocal()) return;
    let payload = null;
    try {
      payload = JSON.parse(event.newValue);
    } catch (err) {
      payload = null;
    }
    try {
      localStorage.removeItem(GOOGLE_OAUTH_CALLBACK_KEY);
    } catch (err) {
      /* noop */
    }
    if (!payload || typeof payload !== 'object') return;
    processGoogleCallbackPayload(payload, { fromStorageEvent: true }).catch(function (err) {
      debugLog('handleGoogleOAuthStorage', err);
    });
  }

  async function submitManualGoogleOAuth(btn) {
    const inputEl = modalRoot.querySelector('#google-oauth-manual');
    const errEl = modalRoot.querySelector('#google-oauth-error');
    const raw = inputEl ? String(inputEl.value || '').trim() : '';
    if (errEl) errEl.textContent = '';
    if (!raw) {
      if (errEl) errEl.textContent = 'Вставьте код авторизации или токен доступа';
      return;
    }
    const parsed = parseGoogleOAuthInput(raw);
    if (btn) btn.disabled = true;
    try {
      await processGoogleCallbackPayload(parsed, { manual: true, modalErrEl: errEl });
    } catch (err) {
      if (btn) btn.disabled = false;
    }
  }

  function googleDriveBadgeInfo(info, busy) {
    if (busy) {
      return { state: 'busy', label: '⏳ Google Диск…', detail: 'идёт обмен с Google Диском' };
    }
    if (!info || !info.hasToken) {
      return {
        state: 'idle',
        label: '☁️ Не подключено',
        detail: 'подключите Google Диск для резервного копирования',
      };
    }
    if (info.requires_reauth) {
      return {
        state: 'dirty',
        label: '⚠️ Требуется повторная авторизация',
        detail: 'нажмите «Подключить снова» для обновления доступа',
      };
    }
    const when = info.last_backup_at
      ? formatDateTimeMsk(info.last_backup_at) + ' МСК'
      : 'ещё не делался';
    return {
      state: 'ok',
      label: '✓ Подключено',
      detail: info.last_backup_at ? 'последний бэкап ' + when : 'бэкап ещё не сохранён',
    };
  }

  function renderGoogleDriveHtml() {
    if (!hasGoogleDriveSupport()) return '';
    const info = state.googleDrive || {};
    const hasToken = Boolean(info.hasToken);
    const badge = googleDriveBadgeInfo(info, state.googleBusy);
    const lastBackup = info.last_backup_at
      ? formatDateTimeMsk(info.last_backup_at) + ' МСК'
      : 'ещё не делался';
    const lastRestore = info.last_restore_at
      ? formatDateTimeMsk(info.last_restore_at) + ' МСК'
      : '';
    return (
      '<div class="section-card">' +
      '<div class="section-title">☁️ Google Диск</div>' +
      '<div class="field-hint">Прямой доступ к скрытой папке <b>appDataFolder</b> вашего Google Диска: файл <b>cardminder-vault.enc</b> и резервные копии. Файл шифруется на устройстве (Zero-Knowledge), токен хранится в зашифрованном сейфе.</div>' +
      '<div class="sync-status sync-' +
      esc(badge.state) +
      '" role="status" aria-live="polite"><span class="sync-dot" aria-hidden="true"></span><span><b>' +
      esc(badge.label) +
      '</b>' +
      (badge.detail ? ' <span class="sync-detail">· ' + esc(badge.detail) + '</span>' : '') +
      '</span></div>' +
      (hasToken
        ? '<div class="field-hint">Статус: <b>подключено</b>' +
          (info.requires_reauth
            ? '<br><b>Требуется повторная авторизация</b> — токен истёк или отозван. Нажмите «Подключить снова», чтобы обновить доступ в один клик.'
            : '') +
          '<br>Последний бэкап: ' +
          esc(lastBackup) +
          (lastRestore ? '<br>Последнее восстановление: ' + esc(lastRestore) : '') +
          '</div>' +
          '<button type="button" class="btn btn-primary" data-action="google-backup"' +
          (state.googleBusy ? ' disabled' : '') +
          '>' +
          (state.googleBusy ? '⏳ Сохранение…' : '☁️ Сохранить бэкап') +
          '</button>' +
          '<button type="button" class="btn btn-ghost" data-action="google-backups"' +
          (state.googleBusy ? ' disabled' : '') +
          '>⬇️ Восстановить из Google Диска</button>' +
          '<button type="button" class="btn btn-ghost" data-action="google-oauth"' +
          (state.googleBusy ? ' disabled' : '') +
          '>' +
          (info.requires_reauth ? '🔐 Подключить снова' : '🔐 Обновить доступ') +
          '</button>' +
          '<button type="button" class="btn btn-ghost" data-action="google-manual-modal">✏️ Ввести код / токен</button>' +
          '<button type="button" class="btn btn-ghost danger" data-action="google-logout">🚪 Отключить Google Диск</button>'
        : '<div class="field-hint">Статус: <b>не подключено</b></div>' +
          '<button type="button" class="btn btn-primary" data-action="google-oauth">🔐 Подключить Google Диск</button>' +
          '<button type="button" class="btn btn-ghost" data-action="google-manual-modal">✏️ Ввести код / токен</button>') +
      '</div>'
    );
  }

  async function runGoogleBackup(btn) {
    if (!hasGoogleDriveSupport() || state.busy) return;
    state.busy = true;
    state.googleBusy = true;
    if (btn) btn.disabled = true;
    if (state.tab === 'backup' && !state.vaultGate) render();
    try {
      const res = await window.CardMinderBackend.googleDrive.backup(googleDriveOptions());
      haptic('success');
      toast(
        res && res.backup
          ? '☁️ Бэкап сохранён в Google Диск · резервная копия создана'
          : '☁️ Бэкап сохранён в Google Диск',
      );
      await refreshGoogleDriveState();
    } catch (err) {
      haptic('error');
      const code = err && err.code;
      if (code === 'REAUTH') {
        toast(
          '⚠️ Требуется повторная авторизация Google Диска — нажмите «Подключить снова»',
          'error',
        );
        await refreshGoogleDriveState();
      } else {
        toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      }
    } finally {
      state.busy = false;
      state.googleBusy = false;
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function openGoogleBackupsModal() {
    if (!hasGoogleDriveSupport() || state.googleBusy) return;
    state.googleBusy = true;
    if (state.tab === 'backup' && !state.vaultGate) render();
    try {
      let items = [];
      try {
        items = await window.CardMinderBackend.googleDrive.listBackups(googleDriveOptions());
      } catch (err) {
        if (err && err.code === 'REAUTH') {
          await refreshGoogleDriveState();
          throw err;
        }
        if (err && err.code !== 'NOT_FOUND') throw err;
      }
      const rows = Array.isArray(items) && items.length
        ? items
            .map(function (it) {
              const name = it.name || 'cardminder-backup.enc';
              const when = it.modifiedTime ? formatDateTimeMsk(it.modifiedTime) + ' МСК' : '';
              const size = formatBackupSize(it.size);
              return (
                '<button type="button" class="btn btn-ghost" style="justify-content:flex-start;text-align:left" data-modal-action="google-restore-file" data-file-id="' +
                esc(it.id || '') +
                '">📦 <b>' +
                esc(name) +
                '</b>' +
                (when ? ' · ' + esc(when) : '') +
                (size ? ' · ' + esc(size) : '') +
                '</button>'
              );
            })
            .join('')
        : '<div class="field-hint">Резервных копий в appDataFolder пока нет — можно восстановить основной файл cardminder-vault.enc.</div>';
      const html =
        '<div class="modal-header"><div class="modal-title">🗂 Восстановить из Google Диска</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
        '<div class="error-box">Восстановление заменит локальные данные выбранной версией из Google Диска. Файл в облаке не изменится; перед следующей загрузкой будет создана резервная копия.</div>' +
        '<div class="field-hint">Если копия создана с другой парольной фразой, приложение запросит её.</div>' +
        '<button type="button" class="btn btn-primary" data-modal-action="google-restore-main">⬇️ Восстановить основной сейф (cardminder-vault.enc)</button>' +
        rows +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>';
      openModal(html);
    } catch (err) {
      haptic('error');
      if (err && err.code === 'REAUTH') {
        toast(
          '⚠️ Требуется повторная авторизация Google Диска — нажмите «Подключить снова»',
          'error',
        );
      } else {
        toast('⚠️ ' + (err && err.message ? err.message : 'Не удалось получить список бэкапов'), 'error');
      }
    } finally {
      state.googleBusy = false;
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function runGoogleRestore(fileId, passphrase) {
    if (!hasGoogleDriveSupport() || state.busy) return;
    state.busy = true;
    state.googleBusy = true;
    if (state.tab === 'backup' && !state.vaultGate) render();
    const hadDevice = Boolean(state.deviceUnlock && state.deviceUnlock.enabled);
    try {
      const input = Object.assign({}, googleDriveOptions());
      if (fileId) input.fileId = fileId;
      if (passphrase) input.passphrase = passphrase;
      const res = await window.CardMinderBackend.googleDrive.restore(input);
      if (res && res.key_changed) {
        await refreshDeviceUnlockState();
        if (hadDevice) await ensureDeviceUnlockEnabled();
      }
      await syncLocalNotifications();
      haptic('success');
      toast('☁️ Сейф восстановлен из Google Диска');
      await refreshGoogleDriveState();
      await refresh();
    } catch (err) {
      if (err && err.code === 'PASSPHRASE_REQUIRED') {
        state.pendingSyncInput = { __googleFileId: fileId || '' };
        openSyncPassphraseModal();
        return;
      }
      haptic('error');
      if (err && err.code === 'REAUTH') {
        toast(
          '⚠️ Требуется повторная авторизация Google Диска — нажмите «Подключить снова»',
          'error',
        );
        await refreshGoogleDriveState();
      } else {
        toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      }
    } finally {
      state.busy = false;
      state.googleBusy = false;
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function clearGoogleDriveFromUi(btn) {
    if (state.busy) return;
    if (
      !window.confirm(
        'Отключить Google Диск? Токен и данные подключения будут удалены с этого устройства; локальный сейф и файлы в Google Диске останутся.',
      )
    ) {
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.googleDrive.clearToken();
      state.googleDrive = null;
      haptic('success');
      toast('🚪 Google Диск отключён');
      await refreshGoogleDriveState();
      if (state.tab === 'backup' && !state.vaultGate) render();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : 'Не удалось отключить Google Диск'), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  function maybeOpenDeepLink() {
    if (state.deepLinkHandled || !state.data) return;
    state.deepLinkHandled = true;
    try {
      const params = new URLSearchParams(window.location.search || '');
      let cardId = Number(params.get('card'));
      let mode = params.get('pay') === 'partial' ? 'partial' : 'full';
      if (!Number.isFinite(cardId) || cardId <= 0) {
        const start = tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param;
        const m = /^pay_(\d+)(_partial)?$/.exec(String(start || ''));
        if (m) {
          cardId = Number(m[1]);
          if (m[2]) mode = 'partial';
        }
      }
      if (Number.isFinite(cardId) && cardId > 0 && getCard(cardId)) {
        openPayModal(cardId, { mode: mode });
      }
    } catch (err) {
      console.warn('deep link warning', err);
    }
  }

  function switchTab(tab) {
    if (state.tab === tab) return;
    state.tab = tab;
    haptic('selection');
    closeModal();
    render();
    if (viewEl) viewEl.scrollTop = 0;
  }

  /* ---------------- Рендер ---------------- */

  /** Высота залипающей панели фильтров → отступ sticky-чипов владельцев под ней. */
  function syncPaymentsTopbarHeight() {
    if (!viewEl) return;
    const bar = viewEl.querySelector('.payments-topbar');
    if (!bar) {
      viewEl.style.removeProperty('--payments-topbar-h');
      return;
    }
    const h = Math.ceil(bar.getBoundingClientRect().height || 0);
    if (h > 0) viewEl.style.setProperty('--payments-topbar-h', h + 'px');
    else viewEl.style.removeProperty('--payments-topbar-h');
  }

  function render() {
    if (!viewEl || state.setup) return;
    Array.prototype.forEach.call(tabbarEl.querySelectorAll('[data-tab]'), function (btn) {
      btn.classList.toggle('active', btn.dataset.tab === state.tab);
    });
    updateBackButton();

    if (state.loading && !state.data) {
      viewEl.innerHTML =
        '<div class="loader"><div class="spinner"></div><div>Загрузка…</div></div>';
      return;
    }
    if (state.error && !state.data) {
      viewEl.innerHTML =
        '<div class="error-box">Не удалось загрузить данные: ' +
        esc(state.error) +
        '<br><br><button type="button" class="btn btn-primary" data-action="refresh">Повторить</button></div>';
      return;
    }
    if (!state.data) return;

    let html;
    if (state.tab === 'cards') html = renderPaymentsHtml();
    else if (state.tab === 'operations') html = renderOperationsHtml();
    else if (state.tab === 'accounts') html = renderAccountsHtml();
    else if (state.tab === 'analytics') html = renderAnalyticsHtml();
    else if (state.tab === 'debt') html = renderDebtHtml();
    else if (state.tab === 'timeline') html = renderTimelineHtml();
    else html = renderBackupHtml();

    if (state.offline) {
      const when = state.cachedAt
        ? ' от ' + formatDateTimeMsk(new Date(state.cachedAt).toISOString())
        : '';
      html =
        '<div class="offline-banner">📴 Офлайн-режим: показаны последние сохранённые данные' +
        esc(when) +
        '. Изменения не сохранятся, пока нет связи.</div>' +
        html;
    }
    viewEl.innerHTML = html;
    syncPaymentsTopbarHeight();
    updateThemeOptionButtons();

    if (state.tab === 'debt') updateSavingsPreview();
    if (state.tab === 'operations' || state.tab === 'analytics') {
      const wanted = state.tab === 'operations' ? state.operationsMonth : state.analyticsMonth;
      if (wanted) loadTransactionsMonth(wanted);
    }
  }

  function sumForFilter(filter) {
    const cards = state.data.cards || [];
    return cards.reduce(function (sum, c) {
      if (filter !== 'all' && c.owner !== filter) return sum;
      const debt = Number(c.debt) || 0;
      return sum + (debt > 0 ? debt : 0);
    }, 0);
  }

  /* ---------------- Подписки и регулярные платежи ---------------- */

  function addMonthsClampedClient(dateStr, months) {
    return addMonthsClamped(dateStr, months);
  }

  function findSubscription(id) {
    const list =
      state.data && Array.isArray(state.data.subscriptions) ? state.data.subscriptions : [];
    return (
      list.find(function (s) {
        return Number(s.id) === Number(id);
      }) || null
    );
  }

  function subscriptionPriceLabel(sub) {
    const amount = formatCurrencyAmount(sub && sub.amount, sub && sub.currency);
    if (sub && sub.period === 'yearly') return amount + '/год';
    if (sub && sub.period === 'days') {
      return amount + '/' + (Number(sub.period_days) || 30) + ' дн.';
    }
    return amount + '/мес';
  }

  function subscriptionTemplatePriceLabel(tpl) {
    const amount = formatCurrencyAmount(tpl && tpl.amount, tpl && tpl.currency);
    if (tpl && tpl.period === 'yearly') return amount + '/год';
    if (tpl && tpl.period === 'days') {
      return amount + '/' + (Number(tpl.period_days) || 30) + ' дн.';
    }
    return amount + '/мес';
  }

  function subscriptionTemplateItemsHtml(list) {
    return list
      .map(function (tpl) {
        return (
          '<button type="button" class="subscription-template-item" data-modal-action="pick-subscription-template" data-key="' +
          esc(tpl.key) +
          '"><span class="subscription-template-main"><b>' +
          esc(tpl.label || tpl.name || '') +
          '</b><span class="subscription-template-category">' +
          esc(tpl.category || '') +
          '</span></span><span class="subscription-template-price">' +
          esc(subscriptionTemplatePriceLabel(tpl)) +
          '</span></button>'
        );
      })
      .join('');
  }

  function renderSubscriptionTemplateList() {
    const listEl = modalRoot.querySelector('#subscription-template-list');
    if (!listEl) return;
    const list = filterSubscriptionTemplates(state.subscriptionQuery);
    if (list.length) {
      listEl.innerHTML = subscriptionTemplateItemsHtml(list);
    } else {
      listEl.innerHTML =
        '<div class="template-empty">' +
        '<div class="template-empty-title">Ничего не найдено</div>' +
        '<div class="template-empty-hint">Попробуйте изменить запрос или создайте «Свою подписку».</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="reset-subscription-search">Сбросить поиск</button>' +
        '</div>';
    }
    const clearBtn = modalRoot.querySelector('[data-modal-action="clear-subscription-search"]');
    if (clearBtn) {
      const hasQuery = Boolean(String(state.subscriptionQuery || '').trim());
      clearBtn.hidden = !hasQuery;
      clearBtn.classList.toggle('hidden', !hasQuery);
    }
  }

  function openSubscriptionPickerModal() {
    state.subscriptionQuery = '';
    const html =
      '<div class="modal-header"><div class="modal-title">🔁 Добавить подписку</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">Выберите сервис из каталога или создайте «Свою подписку». Поиск работает по названию сервиса и категории.</div>' +
      '<div class="template-search-wrap">' +
      '<input id="subscription-search" class="template-search-input subscription-search-input" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Поиск по названию или категории..." aria-label="Поиск подписки" value="">' +
      '<button type="button" class="template-search-clear" data-modal-action="clear-subscription-search" aria-label="Очистить поиск" hidden>×</button>' +
      '</div>' +
      '<div class="subscription-template-list" id="subscription-template-list">' +
      subscriptionTemplateItemsHtml(SUBSCRIPTION_TEMPLATES) +
      '</div>' +
      '<div class="modal-actions single"><button type="button" class="btn btn-primary" data-modal-action="pick-subscription-template" data-key="custom">✏️ Своя подписка</button></div>';
    openModal(html, { modalClass: 'modal-picker' });
  }

  function updateSubscriptionPeriodFields() {
    const periodEl = modalRoot.querySelector('#subscription-period');
    const wrap = modalRoot.querySelector('#subscription-period-days-wrap');
    if (!periodEl || !wrap) return;
    const isDays = periodEl.value === 'days';
    wrap.classList.toggle('hidden', !isDays);
  }

  function openSubscriptionEditModal(id, opts) {
    const existing = id ? findSubscription(id) : null;
    if (id && !existing) return;
    const tpl = opts && opts.template ? opts.template : null;
    const today = todayStr();
    let period = existing
      ? existing.period
      : tpl && tpl.period
        ? tpl.period
        : 'monthly';
    if (!['monthly', 'yearly', 'days'].includes(period)) period = 'monthly';
    let periodDays = existing
      ? existing.period_days
      : tpl && tpl.period_days
        ? tpl.period_days
        : 30;
    if (!Number.isInteger(Number(periodDays)) || Number(periodDays) < 1) periodDays = 30;
    let nextDate = existing && existing.next_date ? existing.next_date : '';
    if (!nextDate) {
      nextDate =
        period === 'yearly'
          ? addMonthsClampedClient(today, 12)
          : period === 'days'
            ? addDaysClient(today, Number(periodDays) || 30)
            : addMonthsClampedClient(today, 1);
    }
    const name = existing ? existing.name : tpl ? tpl.label || tpl.name || '' : '';
    const amount = existing ? existing.amount : tpl ? tpl.amount : '';
    const currency = existing
      ? normalizeCurrency(existing.currency)
      : tpl
        ? normalizeCurrency(tpl.currency)
        : 'RUB';
    const currencyChips = SUBSCRIPTION_CURRENCIES.map(function (item) {
      const active = item.code === currency;
      return (
        '<button type="button" class="currency-chip' +
        (active ? ' active' : '') +
        '" data-modal-action="sub-currency-chip" data-currency="' +
        item.code +
        '" aria-pressed="' +
        (active ? 'true' : 'false') +
        '">' +
        esc(item.label) +
        '</button>'
      );
    }).join('');
    const isTrial = existing ? Boolean(existing.is_trial) : false;
    const remindDays =
      existing && existing.remind_days != null ? existing.remind_days : 2;
    const paused = existing ? Boolean(existing.paused) : false;
    const owner = existing ? existing.owner || '' : '';
    const periodOptions = [
      ['monthly', 'Ежемесячно'],
      ['yearly', 'Ежегодно'],
      ['days', 'Каждые N дней'],
    ]
      .map(function (o) {
        return (
          '<option value="' +
          o[0] +
          '"' +
          (period === o[0] ? ' selected' : '') +
          '>' +
          o[1] +
          '</option>'
        );
      })
      .join('');
    const ownerOptions =
      '<option value="">Без владельца</option>' +
      ownersList()
        .map(function (o) {
          return (
            '<option value="' +
            esc(o.key) +
            '"' +
            (owner === o.key ? ' selected' : '') +
            '>' +
            esc(o.label || o.key) +
            '</option>'
          );
        })
        .join('');
    const currentCardId = existing && existing.card_id ? String(existing.card_id) : '';
    const activeCards = ((state.data && state.data.cards) || []).filter(function (c) {
      return c && !c.is_frozen;
    });
    const cardOptions =
      '<option value="">Не выбрана</option>' +
      activeCards
        .map(function (c) {
          const value = String(c.id);
          return (
            '<option value="' +
            esc(value) +
            '"' +
            (currentCardId === value ? ' selected' : '') +
            '>' +
            esc(c.name || 'Карта') +
            '</option>'
          );
        })
        .join('');
    const title = existing ? 'Редактировать подписку' : 'Новая подписка';
    const submitLabel = existing ? '💾 Сохранить' : '➕ Добавить';
    const html =
      '<div class="modal-header"><div class="modal-title">' +
      title +
      '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<form id="subscription-form" class="modal-form" data-id="' +
      (existing ? existing.id : '') +
      '">' +
      '<div class="field"><label>Название сервиса</label><input name="name" type="text" maxlength="120" required placeholder="например Яндекс Плюс" value="' +
      esc(name) +
      '"></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Сумма списания</label><input name="amount" type="number" step="0.01" inputmode="decimal" min="0" required placeholder="например 399" value="' +
      (amount === '' || amount == null ? '' : esc(amount)) +
      '"></div>' +
      '<div class="field"><label>Период</label><select id="subscription-period" name="period">' +
      periodOptions +
      '</select></div>' +
      '</div>' +
      '<input type="hidden" id="subscription-currency" name="currency" value="' +
      esc(currency) +
      '">' +
      '<div class="currency-chips" role="group" aria-label="Валюта подписки">' +
      currencyChips +
      '</div>' +
      '<div class="field"><label for="subscription-card">Карта оплаты</label><select id="subscription-card" name="card_id">' +
      cardOptions +
      '</select><div class="field-hint">Если выбрана карта — списание увеличит её долг; «Не выбрана» — прямой расход с накопительного счёта.</div></div>' +
      '<div class="field' +
      (period === 'days' ? '' : ' hidden') +
      '" id="subscription-period-days-wrap"><label>Интервал, дней</label><input name="period_days" type="number" inputmode="numeric" min="1" max="36500" value="' +
      esc(periodDays) +
      '"><div class="field-hint">Используется для периода «Каждые N дней».</div></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Следующее списание / конец триала</label><input name="next_date" type="date" required value="' +
      esc(nextDate) +
      '"><div class="field-hint">Любой год, включая 2030+ (например, до 2031 года).</div></div>' +
      '<div class="field"><label>Напомнить за, дней</label><input name="remind_days" type="number" inputmode="numeric" min="0" max="365" value="' +
      esc(remindDays) +
      '"></div>' +
      '</div>' +
      '<div class="field"><label>Владелец (опционально)</label><select name="owner">' +
      ownerOptions +
      '</select></div>' +
      '<div class="subscription-trial-box">' +
      '<label class="checkbox-row" for="subscription-is-trial"><input type="checkbox" id="subscription-is-trial" name="is_trial"' +
      (isTrial ? ' checked' : '') +
      '><span>Бесплатный пробный период (триал)</span></label>' +
      '<div class="quick-buttons subscription-trial-quick">' +
      '<button type="button" class="btn btn-ghost" data-modal-action="sub-trial-1m">+1 мес</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="sub-trial-3m">+3 мес</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="sub-trial-custom">Свой срок / дата</button>' +
      '</div>' +
      '<div class="field-hint">Кнопки +1/+3 мес включают триал и ставят дату окончания от сегодня. Для долгосрочной предоплаты укажите дату в поле выше.</div>' +
      '</div>' +
      '<div class="checkbox-row"><input type="checkbox" id="subscription-paused" name="paused"' +
      (paused ? ' checked' : '') +
      '><label for="subscription-paused">На паузе</label></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-primary">' +
      submitLabel +
      '</button></div>' +
      '</form>';
    openModal(html);
  }

  async function submitSubscriptionForm(form) {
    if (state.busy) return;
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim();
    if (!name) {
      toast('Укажите название подписки', 'error');
      return;
    }
    const amountRaw = String(fd.get('amount') == null ? '' : fd.get('amount')).trim();
    const amount = amountRaw === '' ? 0 : parseDecimal(amountRaw);
    if (!Number.isFinite(amount) || amount < 0) {
      toast('Некорректная сумма подписки', 'error');
      return;
    }
    const period = String(fd.get('period') || 'monthly').trim();
    let periodDays = null;
    if (period === 'days') {
      const parsed = Number(String(fd.get('period_days') || '').trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 36500) {
        toast('Укажите интервал в днях (1–36500)', 'error');
        return;
      }
      periodDays = parsed;
    }
    const nextDate = String(fd.get('next_date') || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      toast('Укажите дату следующего списания или окончания триала', 'error');
      return;
    }
    const remindRaw = String(fd.get('remind_days') || '').trim();
    const remindDays = remindRaw === '' ? 2 : Number(remindRaw);
    if (!Number.isInteger(remindDays) || remindDays < 0 || remindDays > 365) {
      toast('Напомнить за: целое число дней 0–365', 'error');
      return;
    }
    const payload = {
      name: name,
      amount: round2(amount),
      currency: String(fd.get('currency') || 'RUB').trim().toUpperCase(),
      card_id: String(fd.get('card_id') || '').trim() || null,
      period: period,
      period_days: periodDays,
      next_date: nextDate,
      is_trial: Boolean(fd.get('is_trial')),
      remind_days: remindDays,
      paused: Boolean(fd.get('paused')),
      owner: String(fd.get('owner') || '').trim(),
    };
    if (form.dataset.id) payload.id = Number(form.dataset.id);
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSubscription', payload);
      closeModal();
      haptic('success');
      toast(form.dataset.id ? '💾 Подписка обновлена' : '✅ Подписка добавлена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function advanceSubscriptionAction(id, btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('advanceSubscription', { id: Number(id) });
      const sub = res && res.subscription ? res.subscription : null;
      haptic('success');
      toast(
        '🔁 Следующее списание: ' +
          (sub && sub.next_date ? formatDateRu(sub.next_date) : '—'),
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function toggleSubscriptionPaused(id, btn) {
    const sub = findSubscription(id);
    if (!sub || state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSubscription', { id: Number(id), paused: !sub.paused });
      haptic('success');
      toast(sub.paused ? '▶️ Подписка возобновлена' : '⏸ Подписка на паузе');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function deleteSubscriptionAction(id) {
    const sub = findSubscription(id);
    if (!sub || state.busy) return;
    if (!window.confirm('Удалить подписку «' + sub.name + '»?')) return;
    state.busy = true;
    try {
      await callEndpoint('deleteSubscription', { id: Number(id) });
      haptic('success');
      toast('🗑 Подписка удалена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  function renderSubscriptionItem(s) {
    const trial = Boolean(s.is_trial);
    const paused = Boolean(s.paused);
    const longTerm = Boolean(s.long_term);
    const date = s.next_date ? formatDateRu(s.next_date) : '—';
    const year = s.next_date ? String(s.next_date).slice(0, 4) : '';
    let badge;
    if (trial) {
      badge =
        '<span class="subscription-badge subscription-badge-trial">Триал до ' +
        esc(date) +
        ' · далее ' +
        esc(formatCurrencyAmount(s.amount, s.currency)) +
        '</span>';
    } else if (longTerm) {
      badge =
        '<span class="subscription-badge subscription-badge-long">Оплачено до ' +
        esc(year) +
        ' г. · далее ' +
        esc(subscriptionPriceLabel(s)) +
        '</span>';
    } else {
      badge =
        '<span class="subscription-badge subscription-badge-regular">Следующее списание: ' +
        esc(date) +
        ' · ' +
        esc(subscriptionPriceLabel(s)) +
        '</span>';
    }
    const pausedBadge = paused
      ? '<span class="subscription-badge subscription-badge-paused">⏸ На паузе</span>'
      : '';
    const cardBadge =
      s.card_id && s.card_name
        ? '<span class="subscription-badge subscription-badge-card">💳 ' +
          esc(s.card_name) +
          '</span>'
        : '';
    const advanceLabel = trial
      ? '🎁 Триал завершён / Перевести в платную'
      : '✅ Оплачено / Следующий период';
    return (
      '<article class="subscription-item' +
      (paused ? ' paused' : '') +
      (trial ? ' trial' : '') +
      '" data-subscription-id="' +
      esc(s.id) +
      '">' +
      '<div class="subscription-name">' +
      esc(s.name) +
      (s.owner_label
        ? '<span class="card-owner">' + esc(s.owner_label) + '</span>'
        : '') +
      '</div>' +
      '<div class="subscription-badges">' +
      badge +
      pausedBadge +
      cardBadge +
      '</div>' +
      '<div class="subscription-meta">Напомнить за ' +
      esc(s.remind_days) +
      ' дн. · ' +
      esc(s.period_label || subscriptionPriceLabel(s)) +
      '</div>' +
      '<div class="subscription-actions">' +
      '<button type="button" class="btn btn-ghost subscription-advance-btn" data-action="advance-subscription" data-id="' +
      esc(s.id) +
      '">' +
      esc(advanceLabel) +
      '</button>' +
      '<button type="button" class="btn btn-ghost" data-action="toggle-subscription-paused" data-id="' +
      esc(s.id) +
      '">' +
      (paused ? '▶️ Возобновить' : '⏸ На паузу') +
      '</button>' +
      '<button type="button" class="btn btn-ghost" data-action="edit-subscription" data-id="' +
      esc(s.id) +
      '">✏️ Изменить</button>' +
      '<button type="button" class="btn btn-ghost danger" data-action="delete-subscription" data-id="' +
      esc(s.id) +
      '">🗑 Удалить</button>' +
      '</div>' +
      '</article>'
    );
  }

  function subscriptionStatsOf(d) {
    const data = d || {};
    const list = Array.isArray(data.subscriptions) ? data.subscriptions.slice() : [];
    const summary = data.subscription_summary || {};
    const activeCount =
      summary.active_count != null
        ? summary.active_count
        : list.filter(function (s) {
            return !s.paused && !s.is_trial;
          }).length;
    const trialCount =
      summary.trial_count != null
        ? summary.trial_count
        : list.filter(function (s) {
            return !s.paused && s.is_trial;
          }).length;
    const pausedCount =
      summary.paused_count != null
        ? summary.paused_count
        : list.filter(function (s) {
            return Boolean(s.paused);
          }).length;
    const longTermList = list.filter(function (s) {
      return !s.paused && !s.is_trial && s.long_term;
    });
    const longTermCount =
      summary.long_term_count != null ? summary.long_term_count : longTermList.length;
    function addCurrencyTotal(map, currency, value) {
      const code = normalizeCurrency(currency);
      const num = Number(value) || 0;
      map[code] = round2((Number(map[code]) || 0) + num);
    }
    const monthlyLoadByCurrency = {};
    if (summary.monthly_load_by_currency && typeof summary.monthly_load_by_currency === 'object') {
      Object.keys(summary.monthly_load_by_currency).forEach(function (code) {
        addCurrencyTotal(monthlyLoadByCurrency, code, summary.monthly_load_by_currency[code]);
      });
    } else if (summary.monthly_load != null) {
      addCurrencyTotal(monthlyLoadByCurrency, 'RUB', summary.monthly_load);
    } else {
      list.forEach(function (s) {
        if (!s.paused && !s.is_trial && !s.long_term) {
          addCurrencyTotal(monthlyLoadByCurrency, s.currency, s.monthly_load_contribution);
        }
      });
    }
    const longTermByCurrency = {};
    if (
      summary.long_term_total_by_currency &&
      typeof summary.long_term_total_by_currency === 'object'
    ) {
      Object.keys(summary.long_term_total_by_currency).forEach(function (code) {
        addCurrencyTotal(longTermByCurrency, code, summary.long_term_total_by_currency[code]);
      });
    } else if (summary.long_term_total != null) {
      addCurrencyTotal(longTermByCurrency, 'RUB', summary.long_term_total);
    } else {
      longTermList.forEach(function (s) {
        addCurrencyTotal(longTermByCurrency, s.currency, s.amount);
      });
    }
    return {
      list: list,
      total: summary.total != null ? summary.total : list.length,
      activeCount: activeCount,
      trialCount: trialCount,
      pausedCount: pausedCount,
      longTermCount: longTermCount,
      monthlyLoadByCurrency: monthlyLoadByCurrency,
      longTermByCurrency: longTermByCurrency,
    };
  }

  function renderSubscriptionsSection() {
    const d = state.data || {};
    const stats = subscriptionStatsOf(d);
    const list = stats.list;
    const activeCount = stats.activeCount;
    const trialCount = stats.trialCount;
    const longTermCount = stats.longTermCount;
    const mainList = list.filter(function (s) {
      return !s.long_term;
    });
    const longList = list.filter(function (s) {
      return Boolean(s.long_term);
    });
    const summaryText =
      'Активных: ' +
      activeCount +
      ' · Триалов: ' +
      trialCount +
      ' · Расход в месяц: ' +
      formatCurrencyTotals(stats.monthlyLoadByCurrency) +
      (longTermCount ? ' · Оплачено надолго: ' + longTermCount : '');
    let itemsHtml = mainList.map(renderSubscriptionItem).join('');
    if (longList.length) {
      itemsHtml +=
        '<div class="subscription-long-term"><div class="subscription-long-term-title">Оплачено надолго · ' +
        longList.length +
        '</div>' +
        longList.map(renderSubscriptionItem).join('') +
        '</div>';
    }
    if (!list.length) {
      itemsHtml =
        '<div class="subscription-empty">Подписок пока нет — нажмите «+ Подписка» сверху и выберите сервис из каталога.</div>';
    }
    return (
      '<section class="subscriptions-section" id="subscriptions-section" aria-label="Подписки и регулярные платежи">' +
      '<div class="subscriptions-head">' +
      '<div><div class="section-title">🔁 Подписки</div>' +
      '<div class="field-hint" id="subscriptions-summary">' +
      esc(summaryText) +
      '</div></div>' +
      '</div>' +
      itemsHtml +
      '</section>'
    );
  }

  function renderPaymentsViewSwitch(view) {
    const views = [
      ['all', 'Все'],
      ['cards', 'Карты'],
      ['subs', 'Подписки'],
    ];
    return (
      '<div class="payments-view-switch" role="group" aria-label="Что показывать">' +
      views
        .map(function (item) {
          const active = view === item[0];
          return (
            '<button type="button" class="payments-view-btn' +
            (active ? ' active' : '') +
            '" data-action="set-payments-view" data-view="' +
            item[0] +
            '" aria-pressed="' +
            (active ? 'true' : 'false') +
            '">' +
            item[1] +
            '</button>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  function renderPaymentsTopbar(view) {
    const showCards = view !== 'subs';
    const showSubs = view !== 'cards';
    return (
      '<div class="payments-topbar">' +
      renderPaymentsViewSwitch(view) +
      '<div class="payments-quick-add">' +
      (showCards
        ? '<button type="button" class="payments-quick-btn" data-action="add-card" aria-label="Добавить карту">+ Карта</button>'
        : '') +
      (showSubs
        ? '<button type="button" class="payments-quick-btn" data-action="add-subscription" aria-label="Добавить подписку">+ Подписка</button>'
        : '') +
      '</div>' +
      '<button type="button" class="payments-picker-btn" data-action="open-payment-picker">💳 Какой картой платить сегодня?</button>' +
      '</div>'
    );
  }

  function renderPaymentsHtml() {
    const d = state.data;
    const cards = d.cards || [];
    const view = normalizePaymentsView(state.paymentsView);
    const showCards = view !== 'subs';
    const showSubs = view !== 'cards';
    const query = state.searchQuery.trim().toLowerCase();
    let filtered =
      state.ownerFilter === 'all'
        ? cards.slice()
        : cards.filter(function (c) {
            return c.owner === state.ownerFilter;
          });
    if (state.urgentOnly) {
      filtered = filtered.filter(function (c) {
        return c.active && c.days_left != null && c.days_left <= 2;
      });
    }
    if (query) {
      filtered = filtered.filter(function (c) {
        const hay = [c.name, c.type_label, c.owner_label, c.note || '', c.type]
          .join(' ')
          .toLowerCase();
        return hay.indexOf(query) >= 0;
      });
    }
    const filterSum = round2(
      filtered.reduce(function (sum, c) {
        const debt = Number(c.debt) || 0;
        return sum + (debt > 0 ? debt : 0);
      }, 0),
    );
    const activeCount = filtered.filter(function (c) {
      return c.active;
    }).length;

    const chips = [{ key: 'all', label: 'Все' }]
      .concat(ownersList())
      .map(function (o) {
        const sum = sumForFilter(o.key);
        const active = state.ownerFilter === o.key ? ' active' : '';
        return (
          '<button type="button" class="owner-chip' +
          active +
          '" data-action="set-owner" data-owner="' +
          o.key +
          '" aria-pressed="' +
          (state.ownerFilter === o.key ? 'true' : 'false') +
          '"><span>' +
          esc(o.label) +
          '</span><span class="chip-sum">' +
          fmtMoney(sum) +
          '</span></button>'
        );
      })
      .join('');

    const activeCards = filtered.filter(function (c) {
      return c.active;
    });
    const inactiveCards = filtered.filter(function (c) {
      return !c.active;
    });
    let cardsHtml = '';
    if (!filtered.length) {
      cardsHtml =
        '<div class="section-card"><div class="section-subtitle" style="margin:0">Карт пока нет. Нажмите «+ Карта» сверху — можно выбрать шаблон (Альфа, ВТБ, WB Кэш, Сбер, Т-Банк, Кубышка, Сплит) или создать пустую карту.</div></div>';
    } else {
      if (activeCards.length) {
        cardsHtml += activeCards.map(renderCardHtml).join('');
      } else {
        cardsHtml +=
          '<div class="section-card"><div class="section-subtitle" style="margin:0">Активных карт по фильтру нет.</div></div>';
      }
      if (inactiveCards.length) {
        cardsHtml +=
          '<details class="inactive-section"><summary>Неактивные / без долга (' +
          inactiveCards.length +
          ')</summary><div class="inactive-list">' +
          inactiveCards.map(renderCardHtml).join('') +
          '</div></details>';
      }
    }

    let cardsPart = '';
    if (showCards) {
      cardsPart =
        '<div class="payments-tools">' +
        '<input id="card-search" class="search-input" type="search" autocomplete="off" aria-label="Поиск карты, банка, владельца" placeholder="Поиск карты, банка, владельца…" value="' +
        esc(state.searchQuery) +
        '">' +
        '<button type="button" class="urgent-toggle' +
        (state.urgentOnly ? ' active' : '') +
        '" data-action="toggle-urgent" aria-pressed="' +
        (state.urgentOnly ? 'true' : 'false') +
        '">🔥 ≤2 дн.</button>' +
        '</div>' +
        '<div class="owner-filter">' +
        chips +
        '</div>' +
        '<div class="filter-summary"><span>Сумма по фильтру · ' +
        activeCount +
        ' активн.</span><b>' +
        fmtMoney(filterSum) +
        '</b></div>' +
        '<div class="cards-grid">' +
        cardsHtml +
        '</div>';
    }

    return (
      renderPaymentsTopbar(view) +
      renderCarouselProfitCard(d) +
      cardsPart +
      (showSubs ? renderSubscriptionsSection() : '')
    );
  }

  function renderItemsDetails(card) {
    if (!Array.isArray(card.next_items) || !card.next_items.length) return '';
    const label = isTrancheCardType(card.type) ? 'Транши' : 'График списаний';
    const rows = card.next_items
      .map(function (item) {
        return (
          '<li><span>' +
          formatDateRu(item.date) +
          '</span><b>' +
          fmtMoney(item.amount) +
          '</b></li>'
        );
      })
      .join('');
    return (
      '<details><summary>' +
      label +
      ' · ' +
      card.next_items.length +
      '</summary><ul class="items-list">' +
      rows +
      '</ul></details>'
    );
  }

  function renderCardHtml(c) {
    const dueText = c.due_date_effective
      ? formatDateRu(c.due_date_effective)
      : 'Нет даты';
    const actualLine = c.actual_due_date
      ? '<div class="actual-due">Факт. срок банка: ' +
        esc(c.actual_due_date_label || formatDateRu(c.actual_due_date)) +
        '</div>'
      : '';
    const gracePenaltyLine =
      c.active && Number(c.grace_penalty) > 0
        ? '<div class="card-note grace-penalty-note">💸 Цена пропуска грейса: ~' +
          fmtMoney(c.grace_penalty) +
          '</div>'
        : '';
    const extensionDays = Number(c.grace_extension_days) || 0;
    const extensionCost =
      c.grace_extension_cost != null && Number(c.grace_extension_cost) > 0
        ? Number(c.grace_extension_cost)
        : null;
    const extensionDue = graceExtensionDueDate(c, c.due_date_effective || c.due_date);
    const graceExtensionLine =
      extensionDays > 0
        ? '<div class="card-note grace-extension-note">⏳ +' +
          extensionDays +
          ' дн. при платном продлении' +
          (extensionDue ? ' (до ' + formatDateRu(extensionDue) + ')' : '') +
          (extensionCost ? ' · ' + fmtMoney(extensionCost) : '') +
          '</div>'
        : '';
    const debtSub =
      c.amount_due !== c.debt
        ? '<small>остаток ' + fmtMoney(c.debt) + '</small>'
        : '';
    const noteLine = c.note
      ? '<div class="card-note">' + esc(c.note) + '</div>'
      : '';
    const scheduleDiffLine =
      c.type === 'installment_schedule' &&
      c.schedule_total != null &&
      Math.abs(Number(c.off_schedule) || 0) >= 0.01
        ? '<div class="card-note">По графику: ' +
          fmtMoney(c.schedule_total) +
          ' · вне графика' +
          (c.off_schedule_explained && c.off_schedule_note
            ? ' (' + esc(c.off_schedule_note) + ')'
            : '') +
          ': ' +
          fmtMoney(c.off_schedule) +
          '</div>'
        : '';
    const splitActions =
      c.type === 'installment_schedule' &&
      Math.abs(Number(c.off_schedule) || 0) >= 0.01
        ? '<div class="card-inline-actions">' +
          '<button type="button" class="inline-edit" data-action="split-distribute" data-id="' +
          c.id +
          '">🔀 Распределить по графику</button>' +
          (c.off_schedule_explained
            ? ''
            : '<button type="button" class="inline-edit" data-action="split-separate" data-id="' +
              c.id +
              '">💼 Вне графика</button>') +
          '</div>'
        : '';
    const fixedSplitLine =
      c.type === 'fixed_cycle' && c.statement_amount != null
        ? '<div class="card-note">Выписка: ' +
          fmtMoney(c.statement_amount) +
          ' · текущий долг вне выписки: ' +
          fmtMoney(c.current_amount || 0) +
          '</div>'
        : '';
    const minPayLine =
      c.min_payment_amount != null
        ? '<div class="card-note">Мин. платёж ~ ' +
          fmtMoney(c.min_payment_amount) +
          ' (' +
          esc(c.min_payment_percent) +
          '% от долга)</div>'
        : '';
    const limitLine =
      Number(c.credit_limit) > 0
        ? '<div class="card-note">Лимит: ' +
          fmtMoney(c.credit_limit) +
          (c.credit_utilization != null
            ? ' · использовано ' + esc(c.credit_utilization) + '%'
            : '') +
          '</div>'
        : '';
    const cashCfg = c.cash_allowance && typeof c.cash_allowance === 'object' ? c.cash_allowance : {};
    const cashLimit = Number(
      c.cash_allowance_limit != null
        ? c.cash_allowance_limit
        : c.cash_allowance_is_first_month && Number(cashCfg.first_month_limit) > 0
          ? cashCfg.first_month_limit
          : cashCfg.monthly_limit,
    );
    let cashLine = '';
    if (Number.isFinite(cashLimit) && cashLimit > 0) {
      const cashRemain =
        c.cash_allowance_remaining != null
          ? Number(c.cash_allowance_remaining)
          : Math.max(0, cashLimit - (Number(c.cash_allowance_used) || 0));
      const channelsText =
        cashCfg.allowed_channels === 'atm'
          ? 'снятие наличных'
          : cashCfg.allowed_channels === 'transfer'
            ? 'переводы'
            : 'снятие и переводы';
      const resetText =
        cashCfg.reset_type === 'billing'
          ? 'сброс в день выписки'
          : 'сброс 1-го числа';
      cashLine =
        '<div class="card-note cash-allowance-note' +
        (c.cash_allowance_exceeded ? ' danger' : '') +
        '">💸 Вывод в грейс (' +
        channelsText +
        '): осталось ' +
        fmtMoney(cashRemain) +
        ' из ' +
        fmtMoney(cashLimit) +
        ' · ' +
        resetText +
        (c.cash_allowance_is_first_month && Number(cashCfg.first_month_limit) > 0
          ? ' · лимит 1-го месяца'
          : '') +
        '</div>';
    }
    const isKub = c.type === 'kubyshka';
    let kubHint = '';
    if (isKub && !c.active) {
      kubHint =
        '<div class="card-note">Нажмите «Взять на ' +
        (Number(c.default_days) || 6) +
        ' дн.» или «Изменить / Взять» и выберите дату возврата.</div>';
    }

    const buttons = [];
    if (c.active) {
      buttons.push(
        '<button type="button" class="btn btn-success" data-action="pay" data-id="' +
          c.id +
          '">✅ Погашено</button>',
      );
    } else if (isKub) {
      buttons.push(
        '<button type="button" class="btn btn-primary" data-action="kubyshka-quick" data-id="' +
          c.id +
          '">⚡ Взять на ' +
          (Number(c.default_days) || 6) +
          ' дн.</button>',
      );
    }
    buttons.push(
      '<button type="button" class="btn btn-ghost" data-action="edit-card" data-id="' +
        c.id +
        '">✏️ Изменить / Взять</button>',
    );

    let typeLine = esc(c.type_label);
    if (c.type === 'floating_grace') {
      typeLine +=
        ' · <span class="grace-pill">' +
        (Number(c.grace_days) || 0) +
        ' дн.</span>' +
        '<button type="button" class="inline-edit" data-action="edit-grace" data-id="' +
        c.id +
        '">✎ изменить</button>';
    }

    return (
      '<article class="card urgency-' +
      esc(c.urgency) +
      '">' +
      '<div class="card-top">' +
      '<div>' +
      '<div class="card-name">' +
      h`${c.name}<span class="card-owner">${c.owner_label}</span>` +
      '</div>' +
      '<div class="card-type">' +
      typeLine +
      '</div>' +
      '</div>' +
      '<div class="card-amount">' +
      fmtMoney(c.amount_due) +
      debtSub +
      '</div>' +
      '</div>' +
      '<div class="card-meta">' +
      '<div class="card-meta-row"><span>📅 <span class="due-date">' +
      esc(dueText) +
      '</span></span><span class="status-badge status-' +
      esc(c.urgency) +
      '">' +
      esc(c.status_text) +
      '</span></div>' +
      actualLine +
      gracePenaltyLine +
      graceExtensionLine +
      '</div>' +
      noteLine +
      limitLine +
      cashLine +
      fixedSplitLine +
      minPayLine +
      scheduleDiffLine +
      splitActions +
      '<div class="card-inline-actions">' +
      '<button type="button" class="inline-edit" data-action="add-spend" data-id="' +
      c.id +
      '">➕ Трата / увеличить долг</button>' +
      '<button type="button" class="inline-edit" data-action="quick-edit" data-id="' +
      c.id +
      '">⚡ Долг / дата</button>' +
      '</div>' +
      kubHint +
      renderItemsDetails(c) +
      '<div class="card-actions' +
      (buttons.length === 1 ? ' single' : '') +
      '">' +
      buttons.join('') +
      '</div>' +
      '</article>'
    );
  }

  function renderDebtHtml() {
    const d = state.data;
    const totals = d.totals;
    const s = d.savings;
    const carouselHtml = renderCarouselProfitCard(d);
    const breakdown = ownersList()
      .map(function (owner) {
        const key = owner.key;
        return (
          '<div class="breakdown-item"><span class="breakdown-owner">' +
          esc(owner.label) +
          '</span><span class="breakdown-sum">' +
          fmtMoney(totals.by_owner[key] || 0) +
          '</span><span class="breakdown-count">' +
          (totals.active_counts[key] || 0) +
          ' карт</span></div>'
        );
      })
      .join('');

    const history = Array.isArray(d.history) ? d.history : [];
    const historyHtml = history.length
      ? '<div class="history-list">' +
        history
          .slice(0, 12)
          .map(function (h) {
            const modeLabel =
              h.mode === 'partial' ? 'частично' : 'полностью';
            const undoBtn = h.before
              ? '<button type="button" class="h-undo" data-action="undo-payment" data-history-id="' +
                esc(h.id) +
                '">↩ Отменить</button>'
              : '';
            return (
              '<div class="history-item"><div><div class="h-name">' +
              esc(h.card_name) +
              '</div><div class="h-meta">' +
              esc(formatDateTimeMsk(h.created_at || '')) +
              ' · ' +
              modeLabel +
              '</div></div><div class="h-right"><div class="h-amount">' +
              fmtMoney(h.amount) +
              '</div>' +
              undoBtn +
              '</div></div>'
            );
          })
          .join('') +
        '</div>'
      : '<div class="field-hint">Платежей пока нет — история появится после первого погашения.</div>';

    const calendar = Array.isArray(d.payment_calendar) ? d.payment_calendar : [];
    const calendarHtml = calendar.length
      ? '<div class="calendar-grid">' +
        calendar
          .map(function (m) {
            const itemsHtml = m.items.length
              ? m.items
                  .slice(0, 8)
                  .map(function (it) {
                    return (
                      '<div class="calendar-item"><span>' +
                      formatDateRu(it.date) +
                      ' · ' +
                      esc(it.card_name) +
                      '</span><b>' +
                      fmtMoney(it.amount) +
                      '</b></div>'
                    );
                  })
                  .join('') +
                (m.items.length > 8
                  ? '<div class="field-hint">и ещё ' + (m.items.length - 8) + '…</div>'
                  : '')
              : '<div class="field-hint">Платежей нет</div>';
            return (
              '<div class="calendar-month"><div class="calendar-head"><span class="calendar-title">' +
              esc(formatMonthRu(m.month)) +
              '</span><b>' +
              fmtMoney(m.total) +
              '</b></div>' +
              itemsHtml +
              '</div>'
            );
          })
          .join('') +
        '</div>'
      : '';

    const savingsHistory = Array.isArray(d.savings_history) ? d.savings_history : [];
    const savingsHistoryHtml = savingsHistory.length
      ? '<div class="history-list">' +
        savingsHistory
          .slice(0, 24)
          .map(function (h) {
            return (
              '<div class="history-item"><div><div class="h-name">' +
              esc(formatMonthRu(h.month)) +
              '</div><div class="h-meta">Сумма ' +
              fmtMoney(h.amount) +
              ' · ' +
              esc(h.rate) +
              '%' +
              (h.final ? ' · ставка зафиксирована' : ' · текущий месяц') +
              ' · прогноз ' +
              fmtMoney(h.monthly) +
              (h.updated_at
                ? ' · обновлено ' + esc(formatDateTimeMsk(h.updated_at))
                : '') +
              '</div></div><div class="h-amount">' +
              fmtMoney(h.accumulated) +
              '</div></div>'
            );
          })
          .join('') +
        '</div>'
      : '<div class="field-hint">История появится после сохранения ставки или ежедневной cron-проверки.</div>';

    const year = String(d.today || '').slice(0, 4);
    const chartEntries = savingsHistory.slice(0, 12).slice().reverse();
    const maxAccum = Math.max(
      1,
      ...chartEntries.map(function (h) {
        return Number(h.accumulated) || 0;
      }),
    );
    const ytdTotal = savingsHistory
      .filter(function (h) {
        return String(h.month || '').slice(0, 4) === year;
      })
      .reduce(function (sum, h) {
        return sum + (Number(h.accumulated) || 0);
      }, 0);
    const savingsChartHtml = chartEntries.length
      ? '<div class="chart-card"><div class="savings-row"><span>Итого за ' +
        esc(year) +
        ' год</span><b>' +
        fmtMoney(ytdTotal) +
        '</b></div><div class="savings-chart">' +
        chartEntries
          .map(function (h) {
            const val = Number(h.accumulated) || 0;
            const pct = Math.max(6, Math.round((val / maxAccum) * 100));
            return (
              '<div class="chart-col" title="' +
              esc(formatMonthRu(h.month)) +
              ': ' +
              fmtMoney(val) +
              '"><div class="chart-bar" style="height:' +
              pct +
              '%"></div><div class="chart-label">' +
              esc(String(h.month || '').slice(5, 7)) +
              '</div></div>'
            );
          })
          .join('') +
        '</div></div>'
      : '';

    const gap = d.cash_gap_forecast;
    const gapHtml = gap
      ? '<div class="section-card">' +
        '<div class="section-title">Прогноз кассового разрыва (7 дней)</div>' +
        '<div class="section-subtitle">С ' +
        formatDateRu(gap.from) +
        ' по ' +
        formatDateRu(gap.to) +
        '</div>' +
        '<div class="savings-results">' +
        '<div class="savings-row"><span>Нужно оплатить</span><b>' +
        fmtMoney(gap.need) +
        '</b></div>' +
        '<div class="savings-row"><span>Доход по накопительному счёту за ' +
        esc(gap.days) +
        ' дн.</span><b>' +
        fmtMoney(gap.income) +
        '</b></div>' +
        '<div class="savings-row main"><span>' +
        (gap.covered ? 'Запас' : 'Разрыв') +
        '</span><b' +
        (gap.covered ? '' : ' class="gap-negative"') +
        '>' +
        fmtMoney(Math.abs(gap.gap)) +
        '</b></div>' +
        '</div>' +
        (gap.items && gap.items.length
          ? '<div class="calendar-month">' +
            gap.items
              .map(function (it) {
                const gapName = it.subscription_name
                  ? it.linked_card && it.card_name
                    ? it.subscription_name + ' → ' + it.card_name
                    : it.subscription_name
                  : it.card_name || 'Платёж';
                return (
                  '<div class="calendar-item"><span>' +
                  formatDateRu(it.date) +
                  ' · ' +
                  esc(gapName) +
                  '</span><b>' +
                  fmtMoney(it.amount) +
                  '</b></div>'
                );
              })
              .join('') +
            '</div>'
          : '<div class="field-hint">На ближайшие 7 дней платежей нет.</div>') +
        '</div>'
      : '';

    const subStats = subscriptionStatsOf(d);
    const upcomingSub =
      subStats.list
        .filter(function (sub) {
          return sub && !sub.paused && sub.next_date;
        })
        .slice()
        .sort(function (a, b) {
          return String(a.next_date).localeCompare(String(b.next_date));
        })[0] || null;
    const upcomingSubValue = upcomingSub
      ? formatDateRu(upcomingSub.next_date) +
        ' · ' +
        formatCurrencyAmount(upcomingSub.amount, upcomingSub.currency) +
        (upcomingSub.is_trial ? ' · триал' : '')
      : 'нет';
    const upcomingSubHint = upcomingSub
      ? esc(upcomingSub.name || 'Подписка') +
        (upcomingSub.is_trial
          ? ' · окончание пробного периода'
          : upcomingSub.period === 'yearly'
            ? ' · раз в год'
            : upcomingSub.period === 'days'
              ? ' · каждые ' + (Number(upcomingSub.period_days) || 30) + ' дн.'
              : ' · раз в месяц')
      : 'Подписок пока нет — добавьте их во вкладке «Платежи».';
    const debtSubsStatsHtml =
      '<div class="section-card" id="debt-subscriptions-stats">' +
      '<div class="section-title">🔁 Статистика подписок</div>' +
      '<div class="section-subtitle">Регулярные платежи: активные подписки, триалы, пауза и долгосрочные оплаты.</div>' +
      '<div class="subs-stats-grid">' +
      '<div class="mini-stat"><b>' +
      subStats.total +
      '</b><span>всего</span></div>' +
      '<div class="mini-stat"><b>' +
      subStats.activeCount +
      '</b><span>активных</span></div>' +
      '<div class="mini-stat"><b>' +
      subStats.trialCount +
      '</b><span>триалов</span></div>' +
      '<div class="mini-stat"><b>' +
      subStats.pausedCount +
      '</b><span>на паузе</span></div>' +
      '</div>' +
      '<div class="savings-results">' +
      '<div class="savings-row main"><span>Расход в месяц</span><b>' +
      formatCurrencyTotals(subStats.monthlyLoadByCurrency) +
      '</b></div>' +
      '<div class="savings-row"><span>Оплачено надолго · ' +
      subStats.longTermCount +
      '</span><b>' +
      formatCurrencyTotals(subStats.longTermByCurrency) +
      '</b></div>' +
      '<div class="savings-row"><span>Ближайшее списание</span><b>' +
      esc(upcomingSubValue) +
      '</b></div>' +
      '</div>' +
      '<div class="field-hint">Расход в месяц — без триалов, паузы и долгосрочных оплат. ' +
      upcomingSubHint +
      '</div>' +
      '</div>';

    const upcomingSubs = subStats.list
      .filter(function (sub) {
        return sub && !sub.paused && sub.next_date;
      })
      .slice()
      .sort(function (a, b) {
        return String(a.next_date).localeCompare(String(b.next_date));
      });
    const upcomingSubsRows = upcomingSubs
      .slice(0, 8)
      .map(function (sub) {
        const suffix =
          sub.period === 'yearly'
            ? '/год'
            : sub.period === 'days'
              ? '/' + (Number(sub.period_days) || 30) + ' дн.'
              : '/мес';
        const tags =
          (sub.is_trial ? ' · триал' : '') + (sub.long_term ? ' · надолго' : '');
        return (
          '<div class="calendar-item"><span>' +
          formatDateRu(sub.next_date) +
          ' · ' +
          esc(sub.name || 'Подписка') +
          esc(tags) +
          '</span><b>' +
          formatCurrencyAmount(sub.amount, sub.currency) +
          esc(suffix) +
          '</b></div>'
        );
      })
      .join('');
    const debtSubsUpcomingHtml =
      '<div class="section-card" id="debt-subscriptions-upcoming">' +
      '<div class="section-title">📅 Ближайшие списания подписок</div>' +
      '<div class="section-subtitle">Активные подписки и триалы по дате следующего платежа.</div>' +
      (upcomingSubs.length
        ? '<div class="calendar-month">' +
          upcomingSubsRows +
          (upcomingSubs.length > 8
            ? '<div class="field-hint">и ещё ' + (upcomingSubs.length - 8) + '…</div>'
            : '') +
          '</div>'
        : '<div class="field-hint">Нет активных подписок с датой следующего списания.</div>') +
      '</div>';

    const view = normalizePaymentsView(state.paymentsView);
    const showCards = view !== 'subs';
    const showSubs = view !== 'cards';
    const cardsPart =
      '<div class="hero-card">' +
      '<div class="hero-label">Общий долг по кредиткам</div>' +
      '<div class="hero-value">' +
      fmtMoney(totals.total) +
      '</div>' +
      '<div class="hero-sub">Активных карт: ' +
      (totals.active_counts.me +
        totals.active_counts.wife +
        totals.active_counts.father) +
      ' · ' +
      formatDateRu(d.today) +
      '</div>' +
      '</div>' +
      '<div class="breakdown-grid">' +
      breakdown +
      '</div>' +
      gapHtml +
      (calendarHtml
        ? '<div class="section-card"><div class="section-title">Календарь платежей</div>' +
          '<div class="section-subtitle">Ближайшие 4 месяца по графикам, траншам и дедлайнам.</div>' +
          calendarHtml +
          '</div>'
        : '') +
      '<div class="section-card">' +
      '<div class="section-title">Накопительный счёт (Профит карусели)</div>' +
      '<div class="section-subtitle">Ставка сохраняется в базе. Сумма по умолчанию = общий долг.</div>' +
      '<div class="field-row">' +
      '<div class="field"><label for="savings-rate">Ставка, % годовых</label>' +
      '<input id="savings-rate" type="number" step="0.01" inputmode="numeric" value="' +
      esc(s.rate) +
      '"></div>' +
      '<div class="field"><label for="savings-override">Сумма на счёте, ₽</label>' +
      '<input id="savings-override" type="number" step="0.01" inputmode="decimal" placeholder="' +
      esc(round2(totals.total)) +
      '" value="' +
      (s.savings_override == null ? '' : esc(s.savings_override)) +
      '"></div>' +
      '</div>' +
      '<button type="button" class="btn btn-primary" data-action="save-savings">💾 Сохранить ставку</button>' +
      '<div class="savings-results">' +
      '<div class="savings-row"><span>Сумма для расчёта</span><b id="sv-amount">' +
      fmtMoney(s.amount) +
      '</b></div>' +
      '<div class="savings-row"><span>Доход в день</span><b id="sv-daily">' +
      fmtMoney(s.daily) +
      '</b></div>' +
      '<div class="savings-row main"><span>Доход за месяц (' +
      esc(s.days_in_month) +
      ' дн.)</span><b id="sv-monthly">' +
      fmtMoney(s.monthly) +
      '</b></div>' +
      '<div class="savings-row"><span>Накоплено к сегодня (' +
      esc(s.day_of_month) +
      '-е число)</span><b id="sv-accumulated">' +
      fmtMoney(s.accumulated) +
      '</b></div>' +
      '<div class="savings-formula">Формула: Сумма × (Ставка / 100) × (Дней_в_месяце / 365). ' +
      'Дней в текущем месяце: ' +
      esc(s.days_in_month) +
      '.</div>' +
      '</div>' +
      carouselHtml +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">История по месяцам (Профит карусели)</div>' +
      '<div class="section-subtitle">Ставка месяца фиксируется за 2 дня до его конца; изменение ставки не пересчитывает прошлые месяцы.</div>' +
      savingsChartHtml +
      savingsHistoryHtml +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">История платежей</div>' +
      historyHtml +
      '</div>';
    const subsPart =
      view === 'subs' ? debtSubsStatsHtml + debtSubsUpcomingHtml : debtSubsStatsHtml;
    return (
      '<div class="payments-topbar view-switch-bar">' +
      renderPaymentsViewSwitch(view) +
      '</div>' +
      (showCards ? cardsPart : '') +
      (showSubs ? subsPart : '')
    );
  }

  function updateSavingsPreview() {
    const d = state.data;
    if (!d) return;
    const rateEl = document.getElementById('savings-rate');
    const overrideEl = document.getElementById('savings-override');
    if (!rateEl || !overrideEl) return;
    const rate = parseDecimal(rateEl.value);
    const safeRate = Number.isFinite(rate) && rate >= 0 ? rate : 0;
    const overrideRaw = overrideEl.value.trim();
    let amount = round2(d.totals.total);
    if (overrideRaw !== '') {
      const parsed = parseDecimal(overrideRaw);
      if (Number.isFinite(parsed) && parsed >= 0) amount = round2(parsed);
    }
    const dim = Number(d.savings.days_in_month) || 30;
    const dom = Number(d.savings.day_of_month) || 1;
    const daily = round2((amount * (safeRate / 100)) / 365);
    const monthly = round2(amount * (safeRate / 100) * (dim / 365));
    const accumulated = round2(amount * (safeRate / 100) * (dom / 365));
    const set = function (id, text) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    set('sv-amount', fmtMoney(amount));
    set('sv-daily', fmtMoney(daily));
    set('sv-monthly', fmtMoney(monthly));
    set('sv-accumulated', fmtMoney(accumulated));
    const profit = calculateCarouselProfit(d.cards || [], { balance: amount, rate: safeRate });
    const profitCard = document.getElementById('carousel-profit-card');
    if (profitCard) {
      const totalDebt = Number(profit.total_grace_debt) || 0;
      const visible = safeRate > 0 && totalDebt > 0;
      profitCard.hidden = !visible;
      if (visible) {
        set('cp-rate', 'ставка НС ' + safeRate + '%');
        set('cp-monthly', '~' + fmtMoney(profit.monthly_profit) + '/мес');
        set(
          'cp-detail',
          'В грейсе: ' +
            fmtMoney(totalDebt) +
            ' • До дат погашения набежит: ~' +
            fmtMoney(Math.round(Number(profit.until_due_profit) || 0)),
        );
        const note = document.getElementById('cp-note');
        if (note) {
          const limited = amount > 0 && totalDebt > amount;
          note.hidden = !limited;
          if (limited) {
            note.textContent =
              'На НС ' +
              fmtMoney(amount) +
              ' — меньше долга в грейсе, профит считается только с доступной суммы.';
          }
        }
      }
    }
  }

  function timelineRelativeLabel(dateStr) {
    const diff = daysBetweenClient(todayStr(), dateStr);
    if (diff === null) return '';
    if (diff === 0) return 'Сегодня';
    if (diff === 1) return 'Завтра';
    if (diff > 1) return 'Через ' + diff + ' дн.';
    return 'Просрочено';
  }

  function renderIcsExportCard(events, horizon, view) {
    const counts = icsScopeCounts(events);
    const disabled = function (count) {
      return count > 0 ? '' : ' disabled';
    };
    const activeScope =
      view === 'cards' ? 'cards' : view === 'subs' ? 'subscriptions' : 'all';
    const variant = function (scope) {
      return scope === activeScope ? 'btn-primary' : 'btn-ghost';
    };
    return (
      '<div class="section-card ics-export-card" id="ics-export-card">' +
      '<div class="section-title">📅 Сохранить в календарь (.ics)</div>' +
      '<div class="field-hint">Выберите, что сохранить на ' +
      horizon +
      ' дн.: только карты, только подписки или всё вместе.</div>' +
      '<div class="ics-export-actions">' +
      '<button type="button" class="btn ' +
      variant('cards') +
      '" data-action="export-ics" data-scope="cards"' +
      disabled(counts.cards) +
      '>💳 Только карты · ' +
      counts.cards +
      '</button>' +
      '<button type="button" class="btn ' +
      variant('subscriptions') +
      '" data-action="export-ics" data-scope="subscriptions"' +
      disabled(counts.subscriptions) +
      '>🔁 Только подписки · ' +
      counts.subscriptions +
      '</button>' +
      '<button type="button" class="btn ' +
      variant('all') +
      '" data-action="export-ics" data-scope="all"' +
      disabled(counts.all) +
      '>📅 Все вместе · ' +
      counts.all +
      '</button>' +
      '</div>' +
      '<div class="field-hint">' +
      (APP_MODE === 'local'
        ? 'Файл сохранится на устройство и откроется в календаре.'
        : 'Файл придёт документом в чат с ботом.') +
      '</div>' +
      '</div>'
    );
  }

  function renderTimelineHtml() {
    const d = state.data;
    const horizon = [30, 90, 180].includes(Number(state.timelineHorizon))
      ? Number(state.timelineHorizon)
      : 90;
    const timelines = d.notification_timelines || {};
    const timelineKey = 'd' + horizon;
    const allEvents = Array.isArray(timelines[timelineKey])
      ? timelines[timelineKey]
      : horizon === 90 && Array.isArray(d.notification_timeline)
        ? d.notification_timeline
        : [];
    const view = normalizePaymentsView(state.paymentsView);
    const exportScope =
      view === 'cards' ? 'cards' : view === 'subs' ? 'subscriptions' : 'all';
    const events = filterIcsEvents(allEvents, exportScope);
    const notificationsViewBar =
      '<div class="payments-topbar view-switch-bar">' +
      renderPaymentsViewSwitch(view) +
      '</div>';
    const hourRaw = Number(d.settings && d.settings.notification_hour_msk);
    const notifyHour =
      Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23
        ? String(hourRaw).padStart(2, '0')
        : '10';
    const horizonButtons = [30, 90, 180]
      .map(function (days) {
        return (
          '<button type="button" class="horizon-btn' +
          (horizon === days ? ' active' : '') +
          '" data-action="set-horizon" data-days="' +
          days +
          '" aria-pressed="' +
          (horizon === days ? 'true' : 'false') +
          '">' +
          days +
          ' дн.</button>'
        );
      })
      .join('');
    const horizonSwitch = '<div class="horizon-switch">' + horizonButtons + '</div>';
    const allLog = Array.isArray(d.notification_log) ? d.notification_log : [];
    const log = allLog.filter(function (entry) {
      if (!entry) return false;
      const isSubscription = entry.kind === 'subscription';
      if (view === 'cards') return !isSubscription;
      if (view === 'subs') return isSubscription;
      return true;
    });
    const kindLabels = {
      payment: 'Платёж',
      subscription: 'Подписка',
      limit: 'Лимит',
      min_payment: 'Мин. платёж',
      report: 'Отчёт',
    };
    const logByKey = {};
    log.forEach(function (entry) {
      if (entry && entry.date && entry.tag) {
        const key = entry.date + '|' + entry.tag;
        if (!logByKey[key]) logByKey[key] = entry;
      }
    });
    const icons = {
      payment: '💰',
      subscription: '🔁',
      limit: '💳',
      min_payment: '🧮',
      report: '📊',
    };
    const logHtml = log.length
      ? '<div class="section-card"><div class="section-title">Журнал отправок</div>' +
        '<div class="section-subtitle">Фактические отправки: дата, тип, карта, статус и message_id.</div>' +
        '<div class="history-list">' +
        log
          .slice(0, 30)
          .map(function (entry) {
            const isSent = entry.status === 'sent';
            const metaParts = [
              formatDateTimeMsk(entry.created_at || ''),
              isSent ? 'отправлено' : 'ошибка',
            ];
            if (entry.message_id != null) metaParts.push('msg ' + entry.message_id);
            if (entry.error) metaParts.push(entry.error);
            return (
              '<div class="history-item"><div><div class="h-name">' +
              esc(kindLabels[entry.kind] || entry.kind || 'Уведомление') +
              (entry.card_name || entry.subscription_name
                ? ' · ' + esc(entry.card_name || entry.subscription_name)
                : '') +
              '</div><div class="h-meta">' +
              esc(metaParts.join(' · ')) +
              '</div></div><span class="log-status ' +
              (isSent ? 'sent' : 'error') +
              '">' +
              (isSent ? '✓' : '⚠') +
              '</span></div>'
            );
          })
          .join('') +
        '</div></div>'
      : '';
    if (!allEvents.length) {
      return (
        notificationsViewBar +
        horizonSwitch +
        renderIcsExportCard([], horizon, view) +
        '<div class="section-card">' +
        '<div class="section-title">Уведомления</div>' +
        '<div class="field-hint">На ближайшие ' +
        horizon +
        ' дней уведомлений нет.</div>' +
        '</div>' +
        logHtml
      );
    }
    if (!events.length) {
      const filterName = view === 'cards' ? 'Карты' : 'Подписки';
      return (
        notificationsViewBar +
        horizonSwitch +
        renderIcsExportCard(allEvents, horizon, view) +
        '<div class="section-card">' +
        '<div class="section-title">Уведомления</div>' +
        '<div class="field-hint">В фильтре «' +
        filterName +
        '» на ближайшие ' +
        horizon +
        ' дней событий нет. Переключите фильтр на «Все» или другой раздел.</div>' +
        '</div>' +
        logHtml
      );
    }
    const groups = [];
    let current = null;
    events.forEach(function (ev) {
      if (!current || current.date !== ev.date) {
        current = { date: ev.date, items: [] };
        groups.push(current);
      }
      current.items.push(ev);
    });
    const scopeCounts = icsScopeCounts(events);
    const summaryRight =
      view === 'cards'
        ? 'карты: ' + scopeCounts.cards
        : view === 'subs'
          ? 'подписки: ' + scopeCounts.subscriptions
          : 'карты: ' + scopeCounts.cards + ' · подписки: ' + scopeCounts.subscriptions;
    const groupsHtml = groups
      .map(function (g) {
        const rel = timelineRelativeLabel(g.date);
        const isToday = rel === 'Сегодня';
        const itemsHtml = g.items
          .map(function (ev) {
            const icon = icons[ev.kind] || '🔔';
            const eventName = ev.card_name || ev.subscription_name || '';
            const parts = [];
            if (eventName) {
              parts.push(esc(eventName));
              if (ev.owner_label) parts.push(esc(ev.owner_label));
            }
            if (ev.amount != null) {
              parts.push(formatCurrencyAmount(ev.amount, ev.currency));
            }
            const sub = parts.join(' · ');
            const logEntry = ev.tag ? logByKey[ev.date + '|' + ev.tag] : null;
            const sentBadge = logEntry
              ? '<div class="timeline-sent ' +
                (logEntry.status === 'sent' ? 'sent' : 'error') +
                '">' +
                (logEntry.status === 'sent' ? '✓ отправлено' : '⚠ ошибка') +
                (logEntry.message_id != null ? ' · msg ' + esc(logEntry.message_id) : '') +
                '</div>'
              : '';
            return (
              '<div class="timeline-item kind-' +
              esc(ev.kind) +
              '"><div class="timeline-ico">' +
              icon +
              '</div><div class="timeline-body"><div class="timeline-title">' +
              esc(ev.title) +
              '</div>' +
              (sub ? '<div class="timeline-sub">' + sub + '</div>' : '') +
              sentBadge +
              '</div><div class="timeline-time">' +
              esc(ev.time_msk || '10:00') +
              ' МСК</div></div>'
            );
          })
          .join('');
        return (
          '<div class="timeline-group"><div class="timeline-day"><span class="timeline-date">' +
          formatDateRu(g.date) +
          '</span><span class="timeline-rel' +
          (isToday ? ' today' : '') +
          '">' +
          esc(rel) +
          '</span></div><div class="timeline-items">' +
          itemsHtml +
          '</div></div>'
        );
      })
      .join('');
    return (
      notificationsViewBar +
      horizonSwitch +
      '<div class="timeline-summary"><span><b>' +
      events.length +
      '</b> уведомлений на ' +
      horizon +
      ' дн.</span><span>' +
      summaryRight +
      '</span></div>' +
      renderIcsExportCard(allEvents, horizon, view) +
      '<div class="field-hint">Время отправки — ' +
      notifyHour +
      ':00 МСК (настраивается в «Настройки»). Платежи: за 3/2/1 день и в день платежа; Яндекс Сплит — за 2/1 день и в день платежа; Кубышка — за 1 день и в день возврата. Лимиты Т-Банка, минимальный платёж, отчёт за 2 дня до конца месяца.</div>' +
      groupsHtml +
      logHtml
    );
  }

  function renderTelegramNotifyHtml() {
    const enabled = getNotifyPref();
    const inTelegram = Boolean(getInitData(tg));
    return (
      '<div class="section-card">' +
      '<div class="section-title">📨 Уведомления в Telegram</div>' +
      '<div class="field-hint">Обезличенные напоминания в чат с ботом: только «CardMinder: приближается плановая дата платежа». Названия банков, карт, суммы и остатки не передаются.</div>' +
      '<div class="checkbox-row"><input type="checkbox" id="tg-notify-toggle"' +
      (enabled ? ' checked' : '') +
      '><label for="tg-notify-toggle">Уведомления в Telegram</label></div>' +
      '<button type="button" class="btn btn-ghost" data-action="tg-notify-test"' +
      (inTelegram ? '' : ' disabled') +
      '>🔔 Проверить уведомление</button>' +
      '<div class="field-hint" id="tg-notify-hint">' +
      (inTelegram
        ? 'При сохранении изменений ближайшие даты напоминаний отправляются в бот автоматически. Токены и Chat ID вводить не нужно.'
        : 'Переключатель работает внутри Telegram Mini App. Сейчас приложение открыто вне Telegram — напоминания не отправляются.') +
      '</div>' +
      '</div>'
    );
  }

  function renderReceiptIntegrationHtml() {
    const hasToken = hasReceiptApiToken();
    return (
      '<div class="section-card">' +
      '<div class="section-title">🧾 Проверка чеков</div>' +
      '<div class="field-hint">Необязательный токен API proverkacheka.com: по QR чека подтягивает магазин и список товаров. Без токена операция сохраняется с суммой, датой и реквизитами ФНС. Токен не попадает в JSON-бэкап и не логируется.</div>' +
      '<div class="field"><label for="receipt-api-token">Токен API проверки чеков</label><input id="receipt-api-token" type="password" autocomplete="off" spellcheck="false" placeholder="' +
      (hasToken ? '•••••••• (токен сохранён)' : 'Вставьте токен proverkacheka.com') +
      '"></div>' +
      '<div class="field-hint">Статус: <b>' +
      (hasToken ? 'токен задан' : 'токен не задан') +
      '</b>. Токен хранится в сейфе/KV и не включается в резервную копию.</div>' +
      '<button type="button" class="btn btn-ghost" data-action="save-receipt-token">💾 Сохранить токен</button>' +
      (hasToken
        ? '<button type="button" class="btn btn-ghost danger" data-action="clear-receipt-token">Очистить токен</button>'
        : '') +
      '</div>'
    );
  }

  function renderBackupHtml() {
    const d = state.data;
    const cards = d.cards || [];
    const cardsCount = cards.length;
    const activeCount = cards.filter(function (c) {
      return c.active;
    }).length;
    const historyCount = (d.history || []).length;
    const subStats = subscriptionStatsOf(d);
    const s = d.settings || {};
    const lastBackupText = s.last_backup_at
      ? formatDateTimeMsk(s.last_backup_at) + ' МСК'
      : 'ещё не делался';
    const hourRaw = Number(s.notification_hour_msk);
    const notifyHour =
      Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : 10;
    const reportEnabled = s.report_enabled !== false;
    const hourOptions = [9, 10, 12]
      .map(function (h) {
        return (
          '<option value="' +
          h +
          '"' +
          (notifyHour === h ? ' selected' : '') +
          '>' +
          String(h).padStart(2, '0') +
          ':00 МСК</option>'
        );
      })
      .join('');
    const lastRun = s.last_daily_run;
    let lastRunText = 'ещё не запускался';
    if (lastRun && lastRun.at) {
      lastRunText =
        formatDateTimeMsk(lastRun.at) +
        ' МСК — ' +
        (lastRun.ok ? 'OK' : 'ОШИБКА') +
        (lastRun.ok
          ? ', сообщений: ' + (lastRun.sent != null ? lastRun.sent : 0)
          : lastRun.error
            ? ': ' + lastRun.error
            : '');
    }
    return (
      privateModeBannerHtml() +
      '<div class="section-card">' +
      '<div class="section-title">📊 Данные и подписки</div>' +
      '<div class="field-hint">Краткая сводка по сейфу: карты, подписки и история платежей.</div>' +
      '<div class="backup-counts">' +
      '<div class="mini-stat"><b>' +
      cardsCount +
      '</b><span>карт</span></div>' +
      '<div class="mini-stat"><b>' +
      subStats.total +
      '</b><span>подписок</span></div>' +
      '<div class="mini-stat"><b>' +
      historyCount +
      '</b><span>платежей</span></div>' +
      '</div>' +
      '<div class="field-hint">Активных карт: ' +
      activeCount +
      ' · активных подписок: ' +
      subStats.activeCount +
      '.</div>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">🎨 Оформление</div>' +
      '<div class="field-hint">«Системная» следует теме устройства, а внутри Telegram — теме Telegram. Выбор сохраняется на этом устройстве.</div>' +
      '<div class="theme-switch" role="group" aria-label="Тема оформления">' +
      themeOptionHtml('auto', 'Системная') +
      themeOptionHtml('light', 'Светлая') +
      themeOptionHtml('dark', 'Тёмная') +
      '</div>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">👥 Владельцы карт</div>' +
      '<div class="field-hint">Владельцы: ' +
      esc(
        ownersList()
          .map(function (o) {
            return o.label;
          })
          .join(', '),
      ) +
      '. Здесь можно переименовать владельцев и переназначить карты.</div>' +
      '<button type="button" class="btn btn-ghost" data-action="open-owners-editor">✏️ Редактировать владельцев</button>' +
      '</div>' +
      renderTelegramSyncHtml() +
      renderYandexSyncHtml() +
      renderGoogleDriveHtml() +
      renderReceiptIntegrationHtml() +
      '<div class="section-card">' +
      '<div class="section-title">📦 Резервная копия и перенос</div>' +
      '<div class="field-hint">Полный бэкап: карты, подписки, настройки и история. ' +
      (APP_MODE === 'local'
        ? 'Файл JSON или зашифрованный .enc сохранится в «Загрузки».'
        : 'Файл придёт документом в чат с ботом (как команда /export).') +
      ' Автобэкап — каждый понедельник в 11:00 МСК. Импорт полностью заменит текущие данные.</div>' +
      '<div class="field-hint">Последний бэкап: ' +
      esc(lastBackupText) +
      (s.last_backup_error ? ' · ошибка: ' + esc(s.last_backup_error) : '') +
      '</div>' +
      '<button type="button" class="btn btn-primary" data-action="download-backup">' +
      (APP_MODE === 'local' ? '💾 Скачать бэкап' : '📤 Отправить бэкап в чат') +
      '</button>' +
      '<button type="button" class="btn btn-ghost" data-action="pick-import">📥 Восстановить из JSON / .enc</button>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">⏰ Расписание уведомлений</div>' +
      '<div class="field-hint">Ежедневная проверка идёт в выбранное время МСК: напоминания за 3/2/1 день и в день платежа (Яндекс Сплит — за 2/1 день и в день платежа), для Кубышки — за 1 день и в день возврата, лимиты Т-Банка, минимальный платёж и отчёт по доходности за 2 дня до конца месяца.</div>' +
      '<div class="field"><label for="notify-hour">Время уведомлений (МСК)</label><select id="notify-hour">' +
      hourOptions +
      '</select></div>' +
      '<div class="checkbox-row"><input type="checkbox" id="notify-report"' +
      (reportEnabled ? ' checked' : '') +
      '><label for="notify-report">Ежемесячный отчёт по доходности</label></div>' +
      '<button type="button" class="btn btn-ghost" data-action="save-notify-settings">💾 Сохранить расписание</button>' +
      '<button type="button" class="btn btn-ghost" data-action="send-test">🔔 Отправить тестовое уведомление</button>' +
      '</div>' +
      renderTelegramNotifyHtml() +
      (vaultSupport()
        ? '<div class="section-card">' +
          '<div class="section-title">🔐 Безопасность и доступ</div>' +
          '<div class="field-hint">Локальные данные зашифрованы: cardminder-vault-v1 (AES-256-GCM + PBKDF2-SHA256, 310 000 итераций). Парольная фраза на устройстве не хранится.</div>' +
          '<div class="field-hint">Быстрый вход: <b>' +
          (state.deviceUnlock && state.deviceUnlock.enabled
            ? 'включён (' + esc(deviceUnlockMethodLabel(state.deviceUnlock.method)) + ')'
            : 'выключен') +
          '</b></div>' +
          (state.deviceUnlock && state.deviceUnlock.enabled
            ? '<button type="button" class="btn btn-ghost" data-action="disable-device-unlock">🔓 Выключить быстрый вход</button>'
            : '<button type="button" class="btn btn-ghost" data-action="enable-device-unlock">🔓 Включить быстрый вход</button>') +
          '<button type="button" class="btn btn-ghost" data-action="change-passphrase">🔑 Сменить парольную фразу</button>' +
          '<button type="button" class="btn btn-ghost" data-action="lock-vault">🔒 Заблокировать сейчас</button>' +
          '<button type="button" class="btn btn-ghost danger" data-action="logout-cardminder">🚪 Выйти из CardMinder (сменить пользователя)</button>' +
          '</div>'
        : '') +
      '<div class="section-card" id="owner-cloud-access-card">' +
      '<div class="section-title">☁️ Облако владельца</div>' +
      '<div class="field-hint">' +
      (APP_MODE === 'local'
        ? 'Сейчас включён приватный локальный режим. Если вы владелец бота и хотите вернуться в облако tgcloud, проверьте доступ — локальный флаг для вашего Telegram-аккаунта будет сброшен. Для остальных пользователей облако недоступно, и приложение останется в приватном локальном режиме.'
        : 'Сейчас используется облачный профиль tgcloud владельца. Проверка переподключит облако и сбросит локальный флаг для вашего Telegram-аккаунта.') +
      '</div>' +
      '<button type="button" class="btn btn-ghost" data-action="check-owner-cloud-access"' +
      (state.busy ? ' disabled' : '') +
      '>☁️ Проверить облачный доступ владельца</button>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">' +
      (APP_MODE === 'local' ? 'ℹ️ О приложении' : 'ℹ️ О боте') +
      '</div>' +
      '<div class="field-hint">CardMinder 2.5 — кредитные карты и «кредитная карусель», счета, операции, подписки, аналитика и QR-чеки.' +
      (APP_MODE === 'local'
        ? ' 📱 Локальный зашифрованный сейф (AES-256-GCM) — данные только на этом устройстве; синхронизация с Яндекс/Google Диском или iCloud Drive доступна в «Настройках».'
        : ' ☁️ Telegram Mini App: бот @cardminderbot, владелец ' +
          esc(d.owner_id) +
          '. Данные шифруются локально (AES-256-GCM), в облако передаются только зашифрованные файлы.') +
      '<br>Часовой пояс: Europe/Moscow (UTC+3)<br>Последний запуск cron: ' +
      esc(lastRunText) +
      '<br>Cron: уведомления — 09/10/12 МСК; автобэкап — понедельник 11:00 МСК.</div>' +
      '<button type="button" class="btn btn-ghost" data-action="show-onboarding">❓ Как это работает</button>' +
      '</div>' +
      '<div class="section-card donate-card" id="donate-card">' +
      '<div class="section-title">💛 Поддержать развитие CardMinder</div>' +
      '<div class="field-hint">Приложение полностью бесплатное. Добровольный донат помогает развивать проект.</div>' +
      '<button type="button" class="btn btn-ghost donate-btn" data-action="open-donate">Поддержать</button>' +
      '</div>'
    );
  }

  /* ---------------- Финансовый трекер: счета, операции, аналитика ---------------- */

  function todayMonthKey() {
    return todayStr().slice(0, 7);
  }

  function normalizeMonthKey(value) {
    const m = String(value == null ? '' : value).trim();
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : todayMonthKey();
  }

  function shiftMonthKey(month, delta) {
    const m = normalizeMonthKey(month || todayMonthKey());
    let y = Number(m.slice(0, 4));
    let mo = Number(m.slice(5, 7)) + Number(delta || 0);
    while (mo < 1) {
      mo += 12;
      y -= 1;
    }
    while (mo > 12) {
      mo -= 12;
      y += 1;
    }
    return String(y).padStart(4, '0') + '-' + String(mo).padStart(2, '0');
  }

  function isPreloadedMonth(month) {
    const current = todayMonthKey();
    return month === current || month === shiftMonthKey(current, -1);
  }

  function summarizeTransactionsClient(list) {
    const items = Array.isArray(list) ? list : [];
    let income = 0;
    let expense = 0;
    const expenseMap = new Map();
    const incomeMap = new Map();
    items.forEach(function (tx) {
      if (!tx) return;
      const amount = Number(tx.amount) || 0;
      if (tx.type !== 'expense' && tx.type !== 'income') return;
      const map = tx.type === 'expense' ? expenseMap : incomeMap;
      if (tx.type === 'expense') expense = round2(expense + amount);
      else income = round2(income + amount);
      const cat = tx.category || 'Прочее';
      const prev = map.get(cat) || { category: cat, amount: 0, count: 0 };
      prev.amount = round2(prev.amount + amount);
      prev.count += 1;
      map.set(cat, prev);
    });
    const sortCats = function (map) {
      return Array.from(map.values()).sort(function (a, b) {
        return b.amount - a.amount || a.category.localeCompare(b.category, 'ru');
      });
    };
    return {
      income: income,
      expense: expense,
      net: round2(income - expense),
      count: items.filter(function (t) {
        return t && (t.type === 'expense' || t.type === 'income');
      }).length,
      expense_by_category: sortCats(expenseMap),
      income_by_category: sortCats(incomeMap),
    };
  }

  function getMonthTransactions(month) {
    const m = normalizeMonthKey(month);
    if (Array.isArray(state.txByMonth[m])) return state.txByMonth[m];
    if (state.data && isPreloadedMonth(m)) {
      const all = Array.isArray(state.data.transactions) ? state.data.transactions : [];
      return all.filter(function (t) {
        return t && String(t.date || '').slice(0, 7) === m;
      });
    }
    return null;
  }

  function getMonthSummary(month) {
    const m = normalizeMonthKey(month);
    if (state.txSummaryByMonth[m]) return state.txSummaryByMonth[m];
    const list = getMonthTransactions(m);
    return list ? summarizeTransactionsClient(list) : null;
  }

  function loadTransactionsMonth(month) {
    const m = normalizeMonthKey(month);
    if (!state.data) return Promise.resolve(null);
    if (getMonthTransactions(m) !== null) return Promise.resolve(getMonthTransactions(m));
    if (state.txLoadingMonth === m) return Promise.resolve(null);
    state.txLoadingMonth = m;
    if (state.tab === 'operations' || state.tab === 'analytics') render();
    return callEndpoint('getTransactionsMonth', { month: m })
      .then(function (res) {
        const list = res && Array.isArray(res.transactions) ? res.transactions : [];
        state.txByMonth[m] = list;
        state.txSummaryByMonth[m] =
          res && res.summary ? res.summary : summarizeTransactionsClient(list);
        if (res && Array.isArray(res.months)) state.txMonths = res.months;
        if (state.txLoadingMonth === m) state.txLoadingMonth = '';
        if (state.tab === 'operations' || state.tab === 'analytics') render();
        return list;
      })
      .catch(function (err) {
        if (state.txLoadingMonth === m) state.txLoadingMonth = '';
        haptic('error');
        toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
        if (state.tab === 'operations' || state.tab === 'analytics') render();
        return null;
      });
  }

  function setMoneyMonth(target, value) {
    const m = normalizeMonthKey(value);
    if (target === 'analytics') state.analyticsMonth = m;
    else state.operationsMonth = m;
    haptic('selection');
    render();
    loadTransactionsMonth(m);
  }

  function shiftMoneyMonth(target, delta) {
    const current = target === 'analytics' ? state.analyticsMonth : state.operationsMonth;
    setMoneyMonth(target, shiftMonthKey(current || todayMonthKey(), delta));
  }

  function renderMonthNav(target, month) {
    return (
      '<div class="month-nav">' +
      '<button type="button" class="icon-btn month-nav-btn" data-action="shift-money-month" data-target="' +
      esc(target) +
      '" data-delta="-1" aria-label="Предыдущий месяц">‹</button>' +
      '<input class="month-input" type="month" data-month-target="' +
      esc(target) +
      '" value="' +
      esc(month) +
      '" aria-label="Выбрать месяц">' +
      '<button type="button" class="icon-btn month-nav-btn" data-action="shift-money-month" data-target="' +
      esc(target) +
      '" data-delta="1" aria-label="Следующий месяц">›</button>' +
      '</div>'
    );
  }

  function findAccount(id) {
    const list = state.data && Array.isArray(state.data.accounts) ? state.data.accounts : [];
    return (
      list.find(function (a) {
        return a && Number(a.id) === Number(id);
      }) || null
    );
  }

  function accountIcon(type) {
    if (type === 'cash') return '💵';
    if (type === 'savings') return '🏦';
    return '💳';
  }

  function categoryIcon(category, type) {
    const map = {
      Продукты: '🛒',
      'Кафе и рестораны': '☕',
      Транспорт: '🚌',
      'АЗС и авто': '⛽',
      'Дом и ЖКХ': '🏠',
      Здоровье: '💊',
      Маркетплейсы: '📦',
      Подписки: '🔁',
      Развлечения: '🎬',
      Прочее: '🧾',
      Зарплата: '💼',
      'Кэшбэк и проценты': '💸',
      Переводы: '↔️',
    };
    return map[category] || (type === 'income' ? '💰' : '🧾');
  }

  function txSourceLabel(tx) {
    if (tx.type === 'expense' && tx.card_id != null) {
      const card = getCard(tx.card_id);
      return card ? '💳 ' + card.name : '💳 Карта удалена';
    }
    if (tx.type === 'income') {
      if (tx.card_id != null) {
        const card = getCard(tx.card_id);
        return card ? '💳 ' + card.name : 'Карта удалена';
      }
      const acc = tx.account_id != null ? findAccount(tx.account_id) : null;
      return acc ? '→ ' + acc.name : 'Счёт удалён';
    }
    if (tx.type === 'transfer') {
      const fromCard = tx.from_card_id != null ? getCard(tx.from_card_id) : null;
      const fromAcc = tx.account_id != null ? findAccount(tx.account_id) : null;
      const toCard = tx.to_card_id != null ? getCard(tx.to_card_id) : null;
      const toAcc = tx.to_account_id != null ? findAccount(tx.to_account_id) : null;
      const fromName = fromCard
        ? '💳 ' + fromCard.name
        : fromAcc
          ? fromAcc.name
          : 'Счёт удалён';
      const toName = toCard
        ? (tx.from_card_id != null ? '💳 ' : '') + toCard.name
        : toAcc
          ? (tx.from_card_id != null ? '🏦 ' : '') + toAcc.name
          : 'Счёт удалён';
      return fromName + ' → ' + toName;
    }
    const acc = tx.account_id != null ? findAccount(tx.account_id) : null;
    return acc ? acc.name : 'Счёт удалён';
  }

  function txBadgeLabel(tx) {
    if (tx.type === 'income' && tx.card_id != null) {
      const card = getCard(tx.card_id);
      return 'Погашение: ' + (card ? card.name : 'карта удалена');
    }
    if (tx.type === 'transfer') {
      if (tx.from_card_id != null) {
        const fromCard = getCard(tx.from_card_id);
        const toCard = tx.to_card_id != null ? getCard(tx.to_card_id) : null;
        const toAcc = tx.to_account_id != null ? findAccount(tx.to_account_id) : null;
        const fromLabel = fromCard ? '💳 ' + fromCard.name : '💳 карта удалена';
        if (toAcc) return fromLabel + ' → 🏦 ' + toAcc.name;
        if (toCard) return fromLabel + ' → 💳 ' + toCard.name;
        return fromLabel + ' → получатель удалён';
      }
      return txSourceLabel(tx);
    }
    return '';
  }

  function renderTransactionItem(tx) {
    const isIncome = tx.type === 'income';
    const isTransfer = tx.type === 'transfer';
    const sign = isIncome ? '+' : tx.type === 'expense' ? '−' : '';
    const amountClass = isIncome ? 'income' : tx.type === 'expense' ? 'expense' : 'transfer';
    const title = tx.merchant || (isTransfer ? 'Перевод' : tx.category || 'Операция');
    const badge = txBadgeLabel(tx);
    const metaParts = [tx.category || ''];
    if (!isTransfer) metaParts.push(txSourceLabel(tx));
    if (tx.note) metaParts.push(tx.note);
    return (
      '<div class="tx-item">' +
      '<div class="tx-ico">' +
      categoryIcon(tx.category, tx.type) +
      '</div>' +
      '<div class="tx-main"><div class="tx-title">' +
      esc(title) +
      (tx.merchant && tx.category ? ' <span class="tx-cat-inline">· ' + esc(tx.category) + '</span>' : '') +
      '</div>' +
      (badge ? '<div class="tx-badge">' + esc(badge) + '</div>' : '') +
      '<div class="tx-meta">' +
      esc(metaParts.filter(Boolean).join(' · ')) +
      '</div></div>' +
      '<div class="tx-right"><div class="tx-amount ' +
      amountClass +
      '">' +
      sign +
      fmtMoney(Number(tx.amount) || 0) +
      '</div>' +
      (tx.receipt_json
        ? '<button type="button" class="icon-btn tx-receipt-btn" data-action="open-receipt" data-id="' +
          esc(String(tx.id)) +
          '" data-month="' +
          esc(String(tx.date || '').slice(0, 7)) +
          '" aria-label="Открыть чек">🧾</button>'
        : '') +
      '<button type="button" class="icon-btn tx-edit" data-action="edit-transaction" data-id="' +
      esc(String(tx.id)) +
      '" data-month="' +
      esc(String(tx.date || '').slice(0, 7)) +
      '" aria-label="Редактировать операцию">✏️</button>' +
      '<button type="button" class="icon-btn danger tx-del" data-action="delete-transaction" data-id="' +
      esc(String(tx.id)) +
      '" data-month="' +
      esc(String(tx.date || '').slice(0, 7)) +
      '" aria-label="Удалить операцию">🗑</button></div>' +
      '</div>'
    );
  }

  function renderTransactionsListHtml(list) {
    if (!list.length) {
      return (
        '<div class="section-card"><div class="section-subtitle" style="margin:0">За этот месяц операций пока нет. Нажмите «+ Операция», чтобы добавить расход, доход или перевод.</div></div>'
      );
    }
    const groups = new Map();
    list.forEach(function (tx) {
      const date = String(tx.date || '').slice(0, 10) || '—';
      if (!groups.has(date)) groups.set(date, []);
      groups.get(date).push(tx);
    });
    return Array.from(groups.entries())
      .sort(function (a, b) {
        return a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0;
      })
      .map(function (entry) {
        return (
          '<div class="tx-day"><div class="tx-day-title">' +
          esc(formatDateRu(entry[0])) +
          '</div><div class="tx-list">' +
          entry[1].map(renderTransactionItem).join('') +
          '</div></div>'
        );
      })
      .join('');
  }

  function renderOperationsHtml() {
    const month = normalizeMonthKey(state.operationsMonth);
    state.operationsMonth = month;
    const list = getMonthTransactions(month);
    const loading = list === null;
    const summary = getMonthSummary(month) || summarizeTransactionsClient([]);
    const body = loading
      ? '<div class="loader"><div class="spinner"></div><div>Загрузка операций…</div></div>'
      : renderTransactionsListHtml(list || []);
    return (
      '<div class="money-topbar">' +
      renderMonthNav('operations', month) +
      '<button type="button" class="payments-quick-btn" data-action="add-transaction">+ Операция</button>' +
      '</div>' +
      '<div class="money-summary-grid">' +
      '<div class="money-stat income"><span>Доходы</span><b>' +
      fmtMoney(summary.income) +
      '</b></div>' +
      '<div class="money-stat expense"><span>Расходы</span><b>' +
      fmtMoney(summary.expense) +
      '</b></div>' +
      '<div class="money-stat ' +
      (summary.net >= 0 ? 'income' : 'expense') +
      '"><span>Итого за месяц</span><b>' +
      (summary.net >= 0 ? '+' : '−') +
      fmtMoney(Math.abs(summary.net)) +
      '</b></div>' +
      '</div>' +
      '<div class="money-hint">' +
      esc(formatMonthRu(month)) +
      ' · операций: ' +
      esc(summary.count) +
      '. Расход с кредитной карты увеличивает её долг, расход со счёта — уменьшает баланс; переводы двигают деньги между счетами и картами.</div>' +
      body
    );
  }

  function renderAccountsHtml() {
    const d = state.data;
    const accounts = Array.isArray(d.accounts) ? d.accounts : [];
    const total = round2(
      accounts.reduce(function (sum, a) {
        return sum + (Number(a.balance) || 0);
      }, 0),
    );
    const primary = accounts.find(function (a) {
      return a && a.type === 'savings' && a.is_primary_savings;
    });
    const items = accounts
      .map(function (a) {
        return (
          '<div class="account-card">' +
          '<div class="account-main"><div class="account-ico">' +
          accountIcon(a.type) +
          '</div><div class="account-info"><div class="account-name">' +
          esc(a.name) +
          (a.is_primary_savings
            ? ' <span class="account-badge">основной НС</span>'
            : '') +
          '</div><div class="account-type">' +
          esc(a.type_label || a.type) +
          ' · RUB</div></div></div>' +
          '<div class="account-right"><div class="account-balance' +
          (Number(a.balance) < 0 ? ' negative' : '') +
          '">' +
          fmtMoney(Number(a.balance) || 0) +
          '</div><div class="account-actions">' +
          '<button type="button" class="btn btn-ghost account-btn" data-action="edit-account" data-id="' +
          esc(a.id) +
          '">✏️</button>' +
          '<button type="button" class="btn btn-ghost danger account-btn" data-action="delete-account" data-id="' +
          esc(a.id) +
          '">🗑</button>' +
          '</div></div></div>'
        );
      })
      .join('');
    return (
      '<div class="money-topbar">' +
      '<div class="money-topbar-title">🏦 Счета</div>' +
      '<button type="button" class="payments-quick-btn" data-action="add-account">+ Счёт</button>' +
      '</div>' +
      '<div class="money-summary-grid">' +
      '<div class="money-stat"><span>Всего на счетах</span><b>' +
      fmtMoney(total) +
      '</b></div>' +
      '<div class="money-stat"><span>Счетов</span><b>' +
      accounts.length +
      '</b></div>' +
      '<div class="money-stat"><span>Основной НС</span><b>' +
      (primary ? esc(primary.name) : 'не выбран') +
      '</b></div>' +
      '</div>' +
      '<div class="money-hint">Дебетовые карты, наличные и накопительные счета. Основной накопительный счёт используется в расчёте кассового разрыва CardMinder.</div>' +
      (accounts.length
        ? '<div class="accounts-list">' + items + '</div>'
        : '<div class="section-card"><div class="section-subtitle" style="margin:0">Счетов пока нет. Добавьте дебетовую карту, наличные или накопительный счёт.</div></div>')
    );
  }

  function categoryBreakdownHtml(title, cats, total, kind) {
    const list = Array.isArray(cats) ? cats : [];
    if (!list.length) return '';
    const max = Math.max.apply(
      null,
      list.map(function (c) {
        return Number(c.amount) || 0;
      }).concat([1]),
    );
    return (
      '<div class="section-card category-card"><div class="section-title">' +
      esc(title) +
      '</div>' +
      list
        .map(function (c) {
          const amount = Number(c.amount) || 0;
          const pct = total > 0 ? Math.round((amount / total) * 100) : 0;
          const width = Math.max(3, Math.round((amount / max) * 100));
          return (
            '<div class="cat-row"><div class="cat-head"><span class="cat-name">' +
            categoryIcon(c.category, kind) +
            ' ' +
            esc(c.category) +
            '</span><span class="cat-amount">' +
            fmtMoney(amount) +
            ' · ' +
            pct +
            '%</span></div>' +
            '<div class="cat-bar"><span class="cat-fill ' +
            (kind === 'income' ? 'income' : 'expense') +
            '" style="width:' +
            width +
            '%"></span></div></div>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  function renderAnalyticsHtml() {
    const d = state.data;
    const month = normalizeMonthKey(state.analyticsMonth);
    state.analyticsMonth = month;
    const list = getMonthTransactions(month);
    const loading = list === null;
    const summary = getMonthSummary(month) || summarizeTransactionsClient([]);
    const subStats = subscriptionStatsOf(d);
    let analysisBody = '<div class="loader"><div class="spinner"></div><div>Загрузка аналитики…</div></div>';
    if (!loading) {
      const hasData = summary.income > 0 || summary.expense > 0;
      analysisBody =
        '<div class="money-summary-grid">' +
        '<div class="money-stat income"><span>Доходы</span><b>' +
        fmtMoney(summary.income) +
        '</b></div>' +
        '<div class="money-stat expense"><span>Расходы</span><b>' +
        fmtMoney(summary.expense) +
        '</b></div>' +
        '<div class="money-stat ' +
        (summary.net >= 0 ? 'income' : 'expense') +
        '"><span>Баланс месяца</span><b>' +
        (summary.net >= 0 ? '+' : '−') +
        fmtMoney(Math.abs(summary.net)) +
        '</b></div>' +
        '</div>' +
        (hasData
          ? categoryBreakdownHtml(
              'Расходы по категориям',
              summary.expense_by_category,
              summary.expense,
              'expense',
            ) +
            categoryBreakdownHtml(
              'Доходы по категориям',
              summary.income_by_category,
              summary.income,
              'income',
            )
          : '<div class="section-card"><div class="section-subtitle" style="margin:0">За ' +
            esc(formatMonthRu(month)) +
            ' пока нет доходов и расходов.</div><button type="button" class="btn btn-ghost" data-action="add-transaction">+ Добавить операцию</button></div>');
    }
    return (
      '<div class="money-topbar">' +
      renderMonthNav('analytics', month) +
      '<button type="button" class="payments-quick-btn" data-action="add-transaction">+ Операция</button>' +
      '</div>' +
      analysisBody +
      '<div class="section-card analytics-subs-head"><div class="section-title">🔁 Подписки</div>' +
      '<div class="field-hint">Активных: ' +
      esc(subStats.activeCount) +
      ' из ' +
      esc(subStats.total) +
      '. Расход в месяц по RUB: ' +
      esc(fmtMoney((d.subscription_summary && d.subscription_summary.monthly_load) || 0)) +
      '.</div>' +
      '<button type="button" class="btn btn-ghost" data-action="add-subscription">+ Подписка</button></div>' +
      renderSubscriptionsSection()
    );
  }

  function isAppLockedOrEmpty() {
    return Boolean(state.setup || state.vaultGate || !state.data);
  }

  function openSecondaryMenuModal() {
    const locked = isAppLockedOrEmpty();
    const unlockedItems = locked
      ? ''
      : '<button type="button" class="secondary-menu-item" data-modal-action="open-secondary" data-tab="debt"><b>📊 Сводка</b><span>Накопления, профит карусели, платежи и календарь</span></button>' +
        '<button type="button" class="secondary-menu-item" data-modal-action="open-secondary" data-tab="timeline"><b>🔔 Уведомления</b><span>Лента напоминаний и экспорт .ics</span></button>';
    const settingsHint = locked
      ? 'Доступ к облаку владельца, справка, сброс локальных данных'
      : 'Резервная копия и перенос, сейф, синхронизация, владельцы';
    openModal(
      '<div class="modal-header"><div class="modal-title">Разделы CardMinder</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
        (locked
          ? '<div class="field-hint">Сейф пока не разблокирован. Настройки, справка и сброс локальных данных доступны сразу.</div>'
          : '') +
        '<div class="secondary-menu">' +
        unlockedItems +
        '<button type="button" class="secondary-menu-item" data-modal-action="open-secondary" data-tab="backup"><b>⚙️ Настройки</b><span>' +
        settingsHint +
        '</span></button>' +
        '<button type="button" class="secondary-menu-item" data-modal-action="menu-help"><b>❓ Справка</b><span>Приватный режим, шифрование, перенос между устройствами</span></button>' +
        '<button type="button" class="secondary-menu-item" data-modal-action="local-reset-open"><b>🗑 Сброс локальных данных</b><span>Удалить локальный сейф и настройки на этом устройстве</span></button>' +
        '</div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>',
    );
  }

  function openSafeSettingsModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">⚙️ Настройки</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      privateModeBannerHtml() +
      '<div class="field-hint">Сейф пока не разблокирован — полные настройки синхронизации и резервных копий откроются после входа. В локальном режиме для переноса между устройствами подключите свой Яндекс или Google Диск в настройках после разблокировки.</div>' +
      '<div class="section-card">' +
      '<div class="section-title">☁️ Облако владельца</div>' +
      '<div class="field-hint">Облачный профиль tgcloud доступен только владельцу бота. Кнопка ниже сбрасывает локальный режим для вашего Telegram-аккаунта и проверяет доступ к облаку.</div>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="check-owner-cloud-access"' +
      (state.busy ? ' disabled' : '') +
      '>☁️ Проверить облачный доступ владельца</button>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">🗑 Локальные данные</div>' +
      '<div class="field-hint">Удаляет только зашифрованный локальный сейф, быстрый вход и локальные токены на этом устройстве. Облачные данные владельца не затрагиваются.</div>' +
      '<button type="button" class="btn btn-ghost danger" data-modal-action="local-reset-open"' +
      (state.busy ? ' disabled' : '') +
      '>🗑 Сброс локальных данных</button>' +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-modal-action="close">Закрыть</button></div>';
    openModal(html);
  }

  function openHelpModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">❓ Справка CardMinder</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      (APP_MODE === 'local' ? privateModeBannerHtml() : '') +
      '<div class="field-hint"><b>Приватный локальный режим.</b> Данные шифруются на устройстве (AES-256-GCM, ключ из вашей парольной фразы) и не отправляются на сервер. Он включается автоматически для участников сообщества, у которых нет доступа к облаку владельца.</div>' +
      '<div class="field-hint"><b>Перенос между устройствами.</b> В локальном режиме подключите свой Яндекс Диск или Google Диск: «☰» → «Настройки» → «Яндекс Диск» / «Google Диск» (после разблокировки сейфа). Файл сейфа шифруется до загрузки.</div>' +
      '<div class="field-hint"><b>Облако Telegram.</b> Облачный профиль tgcloud доступен только владельцу бота. Если вы владелец и случайно включили локальный режим, нажмите «Проверить облачный доступ владельца» в настройках — локальный флаг сбросится, приложение попробует загрузить облако.</div>' +
      '<div class="field-hint"><b>Сброс локальных данных.</b> Удаляет локальный сейф и сохранённые локальные токены на этом устройстве. Облачные файлы на Яндекс/Google Диске и данные владельца в tgcloud не удаляются.</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-modal-action="close">Понятно</button></div>';
    openModal(html);
  }

  function openLocalResetConfirmModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">🗑 Сброс локальных данных</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="error-box">Это действие необратимо. На этом устройстве будут удалены зашифрованный локальный сейф, сохранённый быстрый вход, локальные токены Яндекс/Google Диска и кэш. Облачные данные владельца в tgcloud и файлы на вашем Яндекс/Google Диске не затрагиваются.</div>' +
      '<div class="field-hint">После сброса откроется экран создания новой парольной фразы. Старый JSON-бэкап при необходимости импортируется в «Настройки» → «Восстановить из JSON / .enc».</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-danger" data-modal-action="local-reset-do">🗑 Да, удалить локальные данные</button></div>';
    openModal(html);
  }

  async function performLocalReset(btn) {
    if (state.busy) return;
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Сброс…';
    }
    try {
      await ensureLocalBackend();
      if (
        window.CardMinderBackend &&
        window.CardMinderBackend.vault &&
        typeof window.CardMinderBackend.vault.reset === 'function'
      ) {
        await window.CardMinderBackend.vault.reset();
      }
      closeModal();
      state.data = null;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      state.deviceUnlock = null;
      state.sync = null;
      state.googleDrive = null;
      state.pendingImport = null;
      state.pendingSyncInput = null;
      state.onboardingChecked = false;
      try {
        localStorage.removeItem('cardminder_state_cache_local_v2');
        localStorage.removeItem('cardminder_owner_filter');
        localStorage.removeItem(PAYMENTS_VIEW_STORAGE_KEY);
      } catch (err) {
        debugLog('performLocalReset', err);
      }
      haptic('success');
      if (APP_MODE === 'local' && vaultSupport()) {
        await openVaultGate();
        toast('🗑 Локальные данные сброшены — создайте новую парольную фразу');
      } else {
        toast('🗑 Локальные данные на устройстве сброшены');
        if (!state.vaultGate) render();
      }
    } catch (err) {
      haptic('error');
      toast(
        '⚠️ ' + (err && err.message ? err.message : String(err)),
        'error',
      );
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel || '🗑 Да, удалить локальные данные';
      }
    } finally {
      state.busy = false;
    }
  }

  async function checkOwnerCloudAccess(btn) {
    if (state.busy) return;
    if (!tg || !tg.Serverless || typeof tg.Serverless.call !== 'function') {
      toast('☁️ Проверка облачного доступа доступна в Telegram Mini App', 'error');
      return;
    }
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Проверка…';
    }
    const prevMode = APP_MODE;
    const prevVaultGate = state.vaultGate;
    const prevSetup = state.setup;
    const prevData = state.data;
    const prevError = state.error;
    const prevOffline = state.offline;
    const prevCachedAt = state.cachedAt;
    setTelegramLocalModeFlag(false);
    APP_MODE = 'telegram';
    try {
      let data;
      try {
        data = await callEndpoint('getState', {});
      } catch (err) {
        if (isTelegramMiniApp(tg) && isOwnerAccessDeniedError(err)) {
          await enterTelegramLocalMode({ remember: true });
          haptic('selection');
          toast('🔒 Облако доступно только владельцу — включён приватный локальный режим');
          return;
        }
        APP_MODE = prevMode;
        state.vaultGate = prevVaultGate;
        state.setup = prevSetup;
        state.data = prevData;
        state.error = prevError;
        state.offline = prevOffline;
        state.cachedAt = prevCachedAt;
        if (prevMode === 'local') setTelegramLocalModeFlag(true);
        setAppModeUi();
        toast(
          '⚠️ Не удалось проверить облачный доступ: ' +
            (err && err.message ? err.message : String(err)),
          'error',
        );
        return;
      }
      state.data = data;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      state.loading = false;
      state.vaultGate = false;
      state.setup = false;
      state.deviceUnlock = null;
      state.sync = null;
      state.googleDrive = null;
      state.deepLinkHandled = false;
      state.pendingImport = null;
      state.pendingSyncInput = null;
      try {
        localStorage.removeItem('cardminder_state_cache_local_v2');
      } catch (err) {
        debugLog('checkOwnerCloudAccess', err);
      }
      saveStateCache(data);
      queueTelegramNotifications();
      closeModal();
      setAppModeUi();
      render();
      haptic('success');
      toast('☁️ Облако владельца доступно — включён облачный режим Telegram');
    } catch (err) {
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn && document.body.contains(btn)) {
        btn.disabled = false;
        btn.textContent = oldLabel || '☁️ Проверить облачный доступ владельца';
      }
    }
  }

  function txCardsOptionsHtml(selected, label, excludeCardId) {
    const cards = (Array.isArray(state.data.cards) ? state.data.cards : []).filter(function (c) {
      return c && (excludeCardId == null || Number(c.id) !== Number(excludeCardId));
    });
    if (!cards.length) return '';
    let html = '<optgroup label="' + esc(label) + '">';
    cards.forEach(function (c) {
      const value = 'card:' + c.id;
      const active = selected === value ? ' selected' : '';
      html +=
        '<option value="' +
        esc(value) +
        '"' +
        active +
        '>💳 ' +
        esc(c.name) +
        (Number(c.debt) > 0 ? ' · долг ' + fmtMoney(Number(c.debt)) : '') +
        '</option>';
    });
    return html + '</optgroup>';
  }

  function txAccountsOptionsHtml(selected, excludeAccountId, label) {
    const accounts = Array.isArray(state.data.accounts) ? state.data.accounts : [];
    const list = accounts.filter(function (a) {
      return a && (excludeAccountId == null || Number(a.id) !== Number(excludeAccountId));
    });
    if (!list.length) return '';
    let html = '<optgroup label="' + esc(label) + '">';
    list.forEach(function (a) {
      const value = 'account:' + a.id;
      const active = selected === value ? ' selected' : '';
      html +=
        '<option value="' +
        esc(value) +
        '"' +
        active +
        '>' +
        accountIcon(a.type) +
        ' ' +
        esc(a.name) +
        ' · ' +
        fmtMoney(Number(a.balance) || 0) +
        '</option>';
    });
    return html + '</optgroup>';
  }

  function txSourceOptionsHtml(type, selected) {
    if (type === 'transfer') {
      let transferHtml = '';
      transferHtml += txCardsOptionsHtml(selected, 'Кредитные карты (списание)');
      transferHtml += txAccountsOptionsHtml(selected, null, 'Счёт списания');
      return transferHtml || '<option value="">Нет карт и счетов</option>';
    }
    let html = '';
    if (type === 'income') {
      html += txCardsOptionsHtml(selected, 'Кредитные карты (погашение долга)');
      html += txAccountsOptionsHtml(selected, null, 'Счета');
    } else {
      html += txCardsOptionsHtml(selected, 'Кредитные карты');
      html += txAccountsOptionsHtml(selected, null, 'Счёт списания');
    }
    if (!html) html = '<option value="">Нет доступных карт и счетов</option>';
    return html;
  }

  function txDestinationOptionsHtml(selected, excludeAccountId, excludeCardId) {
    let html = txAccountsOptionsHtml(selected, excludeAccountId, 'Счёт зачисления');
    html += txCardsOptionsHtml(selected, 'Кредитная карта (погашение долга)', excludeCardId);
    if (!html) html = '<option value="">Нет доступных счетов и карт</option>';
    return html;
  }

  function txSourceExcludes(source) {
    const acc = /^account:(\d+)$/.exec(String(source || ''));
    const card = /^card:(\d+)$/.exec(String(source || ''));
    return {
      excludeAccountId: acc ? Number(acc[1]) : null,
      excludeCardId: card ? Number(card[1]) : null,
    };
  }

  function txCategoryOptionsHtml(type, selected) {
    if (type === 'transfer') return '<option value="Перевод" selected>Перевод</option>';
    const list = type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    const current = selected && list.indexOf(selected) >= 0 ? selected : list[0];
    return list
      .map(function (cat) {
        return (
          '<option value="' +
          esc(cat) +
          '"' +
          (cat === current ? ' selected' : '') +
          '>' +
          esc(cat) +
          '</option>'
        );
      })
      .join('');
  }

  function transactionSourceLabel(type) {
    if (type === 'income') return 'Счёт / Карта зачисления';
    if (type === 'transfer') return 'Откуда (счёт или кредитная карта)';
    return 'Карта или счёт';
  }

  function transactionSourceHint(type) {
    if (type === 'income') {
      return 'Для дохода выберите счёт (баланс увеличится) или кредитную карту (долг уменьшится — погашение).';
    }
    if (type === 'transfer') {
      return 'Перевод со счёта или кредитной карты на другой счёт либо карту. С карты — долг вырастет, лимит вывода в грейс спишется.';
    }
    return 'Для расхода выберите кредитную карту (долг вырастет) или счёт (баланс уменьшится).';
  }

  function syncTransactionTypeFields() {
    const form = modalRoot && modalRoot.querySelector('#transaction-form');
    if (!form) return;
    const typeEl = form.querySelector('#tx-type');
    const type = typeEl ? String(typeEl.value || 'expense') : 'expense';
    const catSel = form.querySelector('#tx-category');
    if (catSel) catSel.innerHTML = txCategoryOptionsHtml(type, '');
    const catField = form.querySelector('#tx-category-field');
    if (catField) catField.classList.toggle('hidden', type === 'transfer');
    const sourceLabel = form.querySelector('#tx-source-label');
    if (sourceLabel) sourceLabel.textContent = transactionSourceLabel(type);
    const sourceSel = form.querySelector('#tx-source');
    if (sourceSel) {
      const current = sourceSel.value || '';
      sourceSel.innerHTML = txSourceOptionsHtml(type, current);
    }
    const toField = form.querySelector('#tx-to-field');
    const toSel = form.querySelector('#tx-to');
    if (toField) toField.classList.toggle('hidden', type !== 'transfer');
    if (toSel) {
      toSel.disabled = type !== 'transfer';
      if (type === 'transfer') {
        const current = toSel.value || '';
        const source = sourceSel ? sourceSel.value || '' : '';
        const ex = txSourceExcludes(source);
        toSel.innerHTML = txDestinationOptionsHtml(
          current,
          ex.excludeAccountId,
          ex.excludeCardId,
        );
      } else {
        toSel.innerHTML = '<option value="">—</option>';
      }
    }
    const hint = form.querySelector('#tx-source-hint');
    if (hint) hint.textContent = transactionSourceHint(type);
  }

  function syncTransferDestinationForSource() {
    const form = modalRoot && modalRoot.querySelector('#transaction-form');
    if (!form) return;
    const typeEl = form.querySelector('#tx-type');
    if (!typeEl || typeEl.value !== 'transfer') return;
    const sourceSel = form.querySelector('#tx-source');
    const toSel = form.querySelector('#tx-to');
    if (!toSel) return;
    const current = toSel.value || '';
    const source = sourceSel ? sourceSel.value || '' : '';
    const ex = txSourceExcludes(source);
    const nextHtml = txDestinationOptionsHtml(
      current,
      ex.excludeAccountId,
      ex.excludeCardId,
    );
    toSel.innerHTML = nextHtml;
    if (current && !toSel.value) toSel.value = '';
  }

  let qrDecoderPromise = null;

  function hasReceiptApiToken() {
    const settings = state.data && state.data.settings;
    if (!settings || typeof settings !== 'object') return false;
    if (settings.receipt_api_token_set === true) return true;
    // Совместимость со старым кэшем состояния, где ещё мог остаться сам токен.
    return (
      typeof settings.receipt_api_token === 'string' && Boolean(settings.receipt_api_token.trim())
    );
  }

  function hasReceiptPhotoSupport() {
    return Boolean(
      hasSyncSupport() &&
        window.CardMinderBackend.sync &&
        typeof window.CardMinderBackend.sync.uploadReceiptPhoto === 'function' &&
        typeof window.CardMinderBackend.sync.downloadReceiptPhoto === 'function',
    );
  }

  function canAttachReceiptPhoto() {
    return hasReceiptPhotoSupport() && Boolean(state.sync && state.sync.hasToken);
  }

  function stopReceiptScanner() {
    const scan = state.receiptScan;
    const video = modalRoot.querySelector('#receipt-scanner-video');
    if (scan) {
      scan.cancelled = true;
      if (scan.timer) clearTimeout(scan.timer);
      try {
        if (scan.stream && typeof scan.stream.getTracks === 'function') {
          scan.stream.getTracks().forEach(function (track) {
            try {
              track.stop();
            } catch (err) {
              /* noop */
            }
          });
        }
      } catch (err) {
        /* noop */
      }
      state.receiptScan = null;
    }
    if (video) {
      try {
        video.pause();
      } catch (err) {
        /* noop */
      }
      try {
        video.srcObject = null;
      } catch (err) {
        /* noop */
      }
    }
    const panel = modalRoot.querySelector('#receipt-scanner-panel');
    if (panel) panel.classList.add('hidden');
  }

  function setScannerStatus(text) {
    const el = modalRoot.querySelector('#receipt-scanner-status');
    if (el) el.textContent = String(text || '');
  }

  function loadQrDecoderScript() {
    if (typeof window !== 'undefined' && typeof window.CardMinderDecodeQr === 'function') {
      return Promise.resolve(true);
    }
    if (qrDecoderPromise) return qrDecoderPromise;
    qrDecoderPromise = new Promise(function (resolve) {
      try {
        const script = document.createElement('script');
        script.src =
          (typeof window !== 'undefined' && window.CARDMINDER_QR_DECODER_URL) ||
          './qr-decoder.js';
        script.async = true;
        script.onload = function () {
          resolve(typeof window.CardMinderDecodeQr === 'function');
        };
        script.onerror = function () {
          qrDecoderPromise = null;
          resolve(false);
        };
        document.head.appendChild(script);
      } catch (err) {
        qrDecoderPromise = null;
        resolve(false);
      }
    });
    return qrDecoderPromise;
  }

  function renderPendingReceiptPreview() {
    const box = modalRoot.querySelector('#receipt-pending-preview');
    if (!box) return;
    const r = state.pendingReceipt;
    if (!r) {
      box.innerHTML = '';
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    let statusText = '';
    if (state.receiptDetailsLoading) statusText = '⏳ Загружаем товары чека…';
    else if (state.receiptDetailsError) statusText = '⚠️ ' + state.receiptDetailsError;
    else if (Array.isArray(r.items) && r.items.length) {
      statusText = '✓ Товаров в чеке: ' + r.items.length;
    } else if (!hasReceiptApiToken()) {
      statusText = 'Токен проверки чеков не задан — сохранены сумма, дата и реквизиты.';
    } else {
      statusText = 'Товары чека не загружены.';
    }
    const req = [];
    if (r.fn) req.push('ФН ' + r.fn);
    if (r.fd) req.push('ФД ' + r.fd);
    if (r.fp) req.push('ФП ' + r.fp);
    box.innerHTML =
      '<div class="receipt-preview-head"><b>🧾 Чек распознан</b>' +
      '<button type="button" class="inline-edit" data-modal-action="receipt-clear">Убрать чек</button></div>' +
      '<div class="receipt-preview-meta">' +
      (r.amount != null ? fmtMoney(Number(r.amount) || 0) : '—') +
      (r.date ? ' · ' + esc(formatDateRu(r.date)) : '') +
      (r.time ? ' ' + esc(r.time) : '') +
      '</div>' +
      (req.length ? '<div class="receipt-preview-req">' + esc(req.join(' · ')) + '</div>' : '') +
      (r.merchant ? '<div class="receipt-preview-merchant">' + esc(r.merchant) + '</div>' : '') +
      '<div class="receipt-preview-status">' +
      esc(statusText) +
      '</div>';
  }

  async function fetchPendingReceiptDetails(qrRaw) {
    const current = state.pendingReceipt;
    if (!hasReceiptApiToken() || !current || current.qr_raw !== qrRaw) {
      renderPendingReceiptPreview();
      return;
    }
    state.receiptDetailsLoading = true;
    state.receiptDetailsError = '';
    renderPendingReceiptPreview();
    try {
      const res = await callEndpoint('fetchReceiptDetails', { qr_raw: qrRaw });
      if (!state.pendingReceipt || state.pendingReceipt.qr_raw !== qrRaw) return;
      state.receiptDetailsLoading = false;
      const receipt = state.pendingReceipt;
      if (res && res.merchant) {
        receipt.merchant = String(res.merchant).slice(0, 120);
        const merchantInput = modalRoot.querySelector('#tx-merchant');
        if (merchantInput && !merchantInput.value.trim()) merchantInput.value = receipt.merchant;
      }
      if (res && Array.isArray(res.items)) receipt.items = res.items;
      if (
        res &&
        res.category_suggestion &&
        EXPENSE_CATEGORIES.indexOf(res.category_suggestion) >= 0
      ) {
        const catSelect = modalRoot.querySelector('#tx-category');
        if (catSelect) catSelect.value = res.category_suggestion;
      }
      renderPendingReceiptPreview();
    } catch (err) {
      if (!state.pendingReceipt || state.pendingReceipt.qr_raw !== qrRaw) return;
      state.receiptDetailsLoading = false;
      state.receiptDetailsError = (
        err && err.message
          ? err.message
          : 'Не удалось загрузить товары — сумма и дата уже подставлены'
      ).slice(0, 300);
      renderPendingReceiptPreview();
    }
  }

  function applyParsedReceipt(parsed) {
    state.pendingReceipt = {
      qr_raw: parsed.qr_raw || '',
      fn: parsed.fn || '',
      fd: parsed.fd || '',
      fp: parsed.fp || '',
      n: parsed.n != null ? parsed.n : null,
      date: parsed.date || '',
      time: parsed.time || '',
      amount: parsed.amount != null ? parsed.amount : null,
      merchant: '',
      items: [],
      yadisk_path: '',
    };
    state.receiptDetailsLoading = false;
    state.receiptDetailsError = '';
    const amountEl = modalRoot.querySelector('#tx-amount');
    if (amountEl && parsed.amount != null) amountEl.value = String(parsed.amount);
    const dateEl = modalRoot.querySelector('#tx-date');
    if (dateEl && parsed.date) dateEl.value = parsed.date;
    const qrTextEl = modalRoot.querySelector('#receipt-qr-text');
    if (qrTextEl) qrTextEl.value = '';
    renderPendingReceiptPreview();
    haptic('success');
    toast(
      '🧾 Чек распознан: ' +
        fmtMoney(Number(parsed.amount) || 0) +
        ' · ' +
        formatDateRu(parsed.date),
    );
    fetchPendingReceiptDetails(parsed.qr_raw);
  }

  function handleScannedQrText(raw, fromCamera) {
    const parsed = parseReceiptQr(raw);
    if (!parsed.valid) {
      if (fromCamera) return false;
      toast('⚠️ Строка не похожа на QR чека ФНС', 'error');
      return false;
    }
    stopReceiptScanner();
    applyParsedReceipt(parsed);
    return true;
  }

  async function openReceiptScanner() {
    const panel = modalRoot.querySelector('#receipt-scanner-panel');
    const video = modalRoot.querySelector('#receipt-scanner-video');
    const canvas = modalRoot.querySelector('#receipt-scanner-canvas');
    if (!panel || !video) return;
    stopReceiptScanner();
    panel.classList.remove('hidden');
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setScannerStatus('Камера недоступна — вставьте строку QR или выберите фото с QR.');
      return;
    }
    const scan = {
      cancelled: false,
      stream: null,
      timer: null,
      detector: null,
      video: video,
      canvas: canvas,
    };
    state.receiptScan = scan;
    setScannerStatus('Запрашиваем доступ к камере…');
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    } catch (err) {
      if (state.receiptScan === scan) {
        setScannerStatus(
          'Не удалось открыть камеру. Разрешите доступ или используйте вставку строки/фото.',
        );
      }
      return;
    }
    if (state.receiptScan !== scan || scan.cancelled) {
      try {
        stream.getTracks().forEach(function (track) {
          track.stop();
        });
      } catch (err) {
        /* noop */
      }
      return;
    }
    scan.stream = stream;
    try {
      video.srcObject = stream;
      await video.play();
    } catch (err) {
      setScannerStatus('Не удалось запустить камеру. Вставьте строку QR или выберите фото.');
      return;
    }
    if (typeof window.BarcodeDetector === 'function') {
      try {
        scan.detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch (err) {
        scan.detector = null;
      }
    }
    if (!scan.detector) {
      const loaded = await loadQrDecoderScript();
      if (!loaded && state.receiptScan === scan) {
        setScannerStatus(
          'JS-декодер QR недоступен — используйте вставку строки QR или фото.',
        );
      }
    }
    if (state.receiptScan !== scan || scan.cancelled) return;
    setScannerStatus('Наведите камеру на QR-код чека…');
    const tick = async function () {
      if (state.receiptScan !== scan || scan.cancelled) return;
      try {
        if (video.readyState >= 2 && video.videoWidth > 0) {
          let rawText = '';
          if (scan.detector) {
            const codes = await scan.detector.detect(video);
            if (codes && codes.length && codes[0].rawValue) {
              rawText = String(codes[0].rawValue);
            }
          }
          if (!rawText && scan.canvas) {
            if (typeof window.CardMinderDecodeQr !== 'function' && scan.detector) {
              if (!scan.fallbackRequested) {
                scan.fallbackRequested = true;
                await loadQrDecoderScript();
              }
            }
            if (state.receiptScan !== scan || scan.cancelled) return;
            if (typeof window.CardMinderDecodeQr === 'function') {
              const vw = video.videoWidth || 640;
              const vh = video.videoHeight || 480;
              const scale = Math.min(1, 720 / Math.max(vw, vh));
              const w = Math.max(1, Math.round(vw * scale));
              const h = Math.max(1, Math.round(vh * scale));
              scan.canvas.width = w;
              scan.canvas.height = h;
              const ctx = scan.canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, w, h);
                const imageData = ctx.getImageData(0, 0, w, h);
                rawText = window.CardMinderDecodeQr(imageData, { maxAttempts: 1 }) || '';
              }
            }
          }
          if (rawText) {
            const handled = handleScannedQrText(rawText, true);
            if (handled) return;
            setScannerStatus('QR найден, но это не строка чека ФНС. Наведите на QR чека…');
          }
        }
      } catch (err) {
        debugLog('receiptScannerTick', err);
      }
      if (state.receiptScan === scan && !scan.cancelled) {
        scan.timer = setTimeout(tick, 180);
      }
    };
    scan.timer = setTimeout(tick, 250);
  }

  async function handleReceiptImageFile(file) {
    if (!file || !/^image\//.test(String(file.type || ''))) {
      toast('Выберите изображение с QR-кодом чека', 'error');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      toast('Фото слишком большое (максимум 15 МБ)', 'error');
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise(function (resolve, reject) {
        const image = new Image();
        image.onload = function () {
          resolve(image);
        };
        image.onerror = function () {
          reject(new Error('Не удалось открыть изображение'));
        };
        image.src = url;
      });
      const w0 = img.naturalWidth || img.width;
      const h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) throw new Error('Некорректное изображение');
      const scale = Math.min(1, 1600 / Math.max(w0, h0));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas недоступен');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let rawText = '';
      if (typeof window.BarcodeDetector === 'function') {
        try {
          const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          const codes = await detector.detect(canvas);
          if (codes && codes.length && codes[0].rawValue) rawText = String(codes[0].rawValue);
        } catch (err) {
          rawText = '';
        }
      }
      if (!rawText) {
        const loaded = await loadQrDecoderScript();
        if (loaded) {
          toast('⏳ Распознаём QR-код…');
          await new Promise(function (resolve) {
            setTimeout(resolve, 20);
          });
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          rawText = window.CardMinderDecodeQr(imageData) || '';
        }
      }
      if (!rawText) {
        toast(
          'Не удалось найти QR-код на изображении — попробуйте фото чётче или вставьте строку QR',
          'error',
        );
        return;
      }
      handleScannedQrText(rawText, false);
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : 'Не удалось распознать QR'), 'error');
    } finally {
      try {
        URL.revokeObjectURL(url);
      } catch (err) {
        /* noop */
      }
    }
  }

  function pickReceiptImageFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    input.addEventListener('change', function () {
      const file = input.files && input.files[0];
      input.remove();
      if (file) handleReceiptImageFile(file);
    });
    document.body.appendChild(input);
    input.click();
  }

  async function pasteReceiptQrFromClipboard() {
    const input = modalRoot.querySelector('#receipt-qr-text');
    let text = '';
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.readText === 'function'
      ) {
        text = await navigator.clipboard.readText();
      }
    } catch (err) {
      text = '';
    }
    text = String(text == null ? '' : text).trim();
    if (!text) {
      if (input) input.focus();
      toast('Буфер обмена пуст или недоступен — вставьте строку QR в поле вручную', 'error');
      return;
    }
    if (input) input.value = text;
    handleScannedQrText(text, false);
  }

  function findTransactionById(id, month) {
    const target = String(id);
    const m = normalizeMonthKey(month);
    const list = getMonthTransactions(m);
    if (Array.isArray(list)) {
      const hit = list.find(function (t) {
        return t && String(t.id) === target;
      });
      if (hit) return hit;
    }
    const all = state.data && Array.isArray(state.data.transactions) ? state.data.transactions : [];
    return (
      all.find(function (t) {
        return t && String(t.id) === target;
      }) || null
    );
  }

  function updateTransactionInCache(tx, month) {
    if (!tx) return;
    const m = normalizeMonthKey(month);
    const patch = function (list) {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        if (list[i] && String(list[i].id) === String(tx.id)) list[i] = tx;
      }
    };
    if (Array.isArray(state.txByMonth[m])) patch(state.txByMonth[m]);
    if (state.data && Array.isArray(state.data.transactions)) patch(state.data.transactions);
    delete state.txSummaryByMonth[m];
  }

  function openReceiptModalById(id, month) {
    const tx = findTransactionById(id, month);
    if (!tx) {
      toast('Операция не найдена', 'error');
      return;
    }
    openReceiptModal(tx);
  }

  function openReceiptModal(tx) {
    const receipt = tx && tx.receipt_json && typeof tx.receipt_json === 'object' ? tx.receipt_json : {};
    const items = Array.isArray(receipt.items) ? receipt.items : [];
    const month = String(tx.date || '').slice(0, 7) || todayMonthKey();
    const row = function (label, value) {
      return (
        '<div class="receipt-info-row"><span>' +
        esc(label) +
        '</span><b>' +
        esc(value || '—') +
        '</b></div>'
      );
    };
    const itemsHtml = items.length
      ? '<div class="receipt-items">' +
        items
          .map(function (it) {
            const name = it && it.name ? it.name : 'Позиция';
            const qty = it && it.quantity != null ? Number(it.quantity) : null;
            const price = it && it.price != null ? Number(it.price) : null;
            const sum = it && it.sum != null ? Number(it.sum) : null;
            const meta = [];
            if (qty != null && Number.isFinite(qty)) meta.push(qty + ' шт.');
            if (price != null && Number.isFinite(price)) meta.push(fmtMoney(price) + '/шт.');
            return (
              '<div class="receipt-item"><div class="receipt-item-main"><div class="receipt-item-name">' +
              esc(name) +
              '</div>' +
              (meta.length ? '<div class="receipt-item-meta">' + esc(meta.join(' · ')) + '</div>' : '') +
              '</div><div class="receipt-item-sum">' +
              (sum != null && Number.isFinite(sum) ? fmtMoney(sum) : '') +
              '</div></div>'
            );
          })
          .join('') +
        '</div>'
      : '<div class="field-hint" id="receipt-details-status">Позиции чека пока не загружены.</div>';
    const hasToken = hasReceiptApiToken();
    const loadDetailsBtn =
      !items.length && receipt.qr_raw && hasToken
        ? '<button type="button" class="btn btn-ghost" data-modal-action="receipt-load-details" data-id="' +
          esc(String(tx.id)) +
          '" data-month="' +
          esc(month) +
          '">🔄 Загрузить товары по чеку</button>'
        : '';
    const canAttach = canAttachReceiptPhoto();
    const uploadDisabled = canAttach ? '' : ' disabled';
    let photoHint = '';
    if (!hasReceiptPhotoSupport()) {
      photoHint = 'Доступно в PWA/APK с подключённым Яндекс Диском.';
    } else if (!state.sync || !state.sync.hasToken) {
      photoHint = 'Подключите Яндекс Диск в Настройках, чтобы прикрепить фото чека.';
    } else {
      photoHint =
        'Фото сжимается до 1600px (JPEG) и сохраняется на Яндекс Диск: ' +
        (receipt.yadisk_path || 'app:/receipts/' + month + '/' + tx.id + '.jpg');
    }
    const photoHtml =
      '<div class="section-title receipt-photo-title">☁️ Фото чека</div>' +
      '<div class="field-hint">' +
      esc(photoHint) +
      '</div>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="receipt-upload-photo" data-id="' +
      esc(String(tx.id)) +
      '" data-month="' +
      esc(month) +
      '"' +
      uploadDisabled +
      '>☁️ Прикрепить фото чека (Яндекс Диск)</button>' +
      (receipt.yadisk_path
        ? '<button type="button" class="btn btn-ghost" data-modal-action="receipt-show-photo" data-path="' +
          esc(receipt.yadisk_path) +
          '">👁 Просмотреть фото</button>'
        : '') +
      '<div id="receipt-photo-box" class="receipt-photo-box"></div>';
    const title = tx.merchant || receipt.merchant || tx.category || 'Чек';
    openModal(
      '<div class="modal-header"><div class="modal-title">🧾 Чек · ' +
        esc(title) +
        '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
        '<div class="receipt-info">' +
        row('Магазин', tx.merchant || receipt.merchant || '') +
        row('Сумма', fmtMoney(Number(tx.amount) || 0)) +
        row(
          'Дата и время',
          formatDateRu(tx.date) + (receipt.time ? ' ' + receipt.time : ''),
        ) +
        row('Категория', tx.category || '') +
        '</div>' +
        '<div class="receipt-info receipt-requisites">' +
        row('ФН', receipt.fn || '') +
        row('ФД', receipt.fd || '') +
        row('ФП', receipt.fp || '') +
        row('Признак расчёта', receipt.n != null ? String(receipt.n) : '') +
        '</div>' +
        (receipt.qr_raw
          ? '<details class="receipt-qr-details"><summary>Строка QR</summary><code class="receipt-qr-raw">' +
            esc(receipt.qr_raw) +
            '</code></details>'
          : '') +
        '<div class="section-title receipt-items-title">🛒 Позиции</div>' +
        itemsHtml +
        loadDetailsBtn +
        '<div class="receipt-photo-section">' +
        photoHtml +
        '</div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>',
    );
  }

  async function loadReceiptDetailsForTransaction(id, month) {
    if (state.receiptDetailsBusy) return;
    const tx = findTransactionById(id, month);
    if (!tx || !tx.receipt_json || !tx.receipt_json.qr_raw) {
      toast('В операции нет строки QR чека', 'error');
      return;
    }
    if (!hasReceiptApiToken()) {
      toast('Укажите токен проверки чеков в Настройках', 'error');
      return;
    }
    state.receiptDetailsBusy = true;
    const statusEl = modalRoot.querySelector('#receipt-details-status');
    if (statusEl) statusEl.textContent = '⏳ Загружаем товары чека…';
    const btn = modalRoot.querySelector('[data-modal-action="receipt-load-details"]');
    if (btn) btn.disabled = true;
    const m = month || String(tx.date || '').slice(0, 7);
    try {
      const res = await callEndpoint('fetchReceiptDetails', {
        qr_raw: tx.receipt_json.qr_raw,
      });
      const receipt = { ...tx.receipt_json };
      if (res && res.merchant) receipt.merchant = res.merchant;
      if (res && Array.isArray(res.items)) receipt.items = res.items;
      if (res && res.total != null && receipt.amount == null) receipt.amount = res.total;
      const upd = await callEndpoint('updateTransactionReceipt', {
        id: String(tx.id),
        month: m,
        receipt_json: receipt,
      });
      const updatedTx = upd && upd.transaction ? upd.transaction : { ...tx, receipt_json: receipt };
      updateTransactionInCache(updatedTx, m);
      haptic('success');
      toast('🧾 Товары чека загружены');
      await refresh();
      openReceiptModal(findTransactionById(id, m) || updatedTx);
    } catch (err) {
      haptic('error');
      const msg = err && err.message ? err.message : String(err);
      if (statusEl) statusEl.textContent = '⚠️ ' + msg;
      toast('⚠️ ' + msg, 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.receiptDetailsBusy = false;
    }
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        const result = String(reader.result || '');
        const idx = result.indexOf(',');
        resolve(idx >= 0 ? result.slice(idx + 1) : '');
      };
      reader.onerror = function () {
        reject(new Error('Не удалось прочитать изображение'));
      };
      reader.readAsDataURL(blob);
    });
  }

  async function compressReceiptPhoto(file) {
    if (!file || !/^image\//.test(String(file.type || ''))) {
      throw new Error('Выберите изображение');
    }
    if (file.size > 20 * 1024 * 1024) throw new Error('Фото слишком большое (максимум 20 МБ)');
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise(function (resolve, reject) {
        const image = new Image();
        image.onload = function () {
          resolve(image);
        };
        image.onerror = function () {
          reject(new Error('Не удалось открыть фото'));
        };
        image.src = url;
      });
      const w0 = img.naturalWidth || img.width;
      const h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) throw new Error('Некорректное изображение');
      const scale = Math.min(1, 1600 / Math.max(w0, h0));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas недоступен');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(function (resolve) {
        canvas.toBlob(resolve, 'image/jpeg', 0.8);
      });
      if (!blob) throw new Error('Не удалось сжать фото');
      const base64 = await blobToBase64(blob);
      return { base64: base64, mime: 'image/jpeg' };
    } finally {
      try {
        URL.revokeObjectURL(url);
      } catch (err) {
        /* noop */
      }
    }
  }

  function pickReceiptPhotoFile(id, month) {
    if (!canAttachReceiptPhoto()) {
      toast('☁️ Подключите Яндекс Диск в Настройках', 'error');
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    input.addEventListener('change', function () {
      const file = input.files && input.files[0];
      input.remove();
      if (file) uploadReceiptPhotoAction(file, id, month);
    });
    document.body.appendChild(input);
    input.click();
  }

  async function uploadReceiptPhotoAction(file, id, month) {
    if (state.receiptPhotoBusy) return;
    if (!canAttachReceiptPhoto()) {
      toast('☁️ Подключите Яндекс Диск в Настройках', 'error');
      return;
    }
    const tx = findTransactionById(id, month);
    if (!tx) {
      toast('Операция не найдена', 'error');
      return;
    }
    state.receiptPhotoBusy = true;
    const box = modalRoot.querySelector('#receipt-photo-box');
    if (box) box.innerHTML = '<div class="field-hint">⏳ Сжимаем и загружаем фото…</div>';
    const m = month || String(tx.date || '').slice(0, 7);
    try {
      const compressed = await compressReceiptPhoto(file);
      const up = await window.CardMinderBackend.sync.uploadReceiptPhoto({
        tx_id: String(id),
        month: m,
        base64: compressed.base64,
        mime: compressed.mime,
      });
      const receipt = {
        ...(tx.receipt_json || {}),
        yadisk_path: (up && (up.yadisk_path || up.path)) || '',
      };
      const upd = await callEndpoint('updateTransactionReceipt', {
        id: String(id),
        month: m,
        receipt_json: receipt,
      });
      const updatedTx = upd && upd.transaction ? upd.transaction : { ...tx, receipt_json: receipt };
      updateTransactionInCache(updatedTx, m);
      haptic('success');
      toast('☁️ Фото чека загружено на Яндекс Диск');
      await refresh();
      openReceiptModal(findTransactionById(id, m) || updatedTx);
    } catch (err) {
      haptic('error');
      const msg = err && err.message ? err.message : String(err);
      if (box) box.innerHTML = '<div class="field-hint">⚠️ ' + esc(msg) + '</div>';
      toast('⚠️ ' + msg, 'error');
    } finally {
      state.receiptPhotoBusy = false;
    }
  }

  async function showReceiptPhotoAction(path) {
    if (
      !hasReceiptPhotoSupport() ||
      typeof window.CardMinderBackend.sync.downloadReceiptPhoto !== 'function'
    ) {
      toast('Фото доступно только в PWA/APK', 'error');
      return;
    }
    const box = modalRoot.querySelector('#receipt-photo-box');
    if (box) box.innerHTML = '<div class="field-hint">⏳ Загружаем фото с Яндекс Диска…</div>';
    try {
      const res = await window.CardMinderBackend.sync.downloadReceiptPhoto({
        yadisk_path: path,
      });
      const base64 = String((res && res.base64) || '').trim();
      if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        throw new Error('Повреждённые данные фото чека');
      }
      if (box) {
        box.innerHTML =
          '<img class="receipt-photo-img" src="data:image/jpeg;base64,' +
          base64 +
          '" alt="Фото чека">';
      }
    } catch (err) {
      haptic('error');
      const msg = err && err.message ? err.message : String(err);
      if (box) box.innerHTML = '<div class="field-hint">⚠️ ' + esc(msg) + '</div>';
      toast('⚠️ ' + msg, 'error');
    }
  }

  async function saveReceiptTokenAction(btn) {
    if (state.busy) return;
    const input = document.getElementById('receipt-api-token');
    const value = String(input ? input.value : '').trim();
    if (!value) {
      toast('Введите токен проверки чеков', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', { receipt_api_token: value });
      haptic('success');
      toast('🧾 Токен проверки чеков сохранён');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function clearReceiptTokenAction(btn) {
    if (state.busy) return;
    if (!window.confirm('Очистить токен проверки чеков?')) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', { receipt_api_token: '' });
      haptic('success');
      toast('🧾 Токен проверки чеков очищен');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  function openYandexTokenLink() {
    const clientId = yandexClientId();
    if (!clientId) {
      toast('⚠️ Не указан Client ID приложения Яндекс OAuth', 'error');
      return;
    }
    const url = buildYandexTokenAuthUrl(clientId);
    openExternalUrl(url);
    haptic('selection');
  }

  function openYandexManualTokenModal() {
    if (!pendingYandexManualToken) return;
    const html =
      '<div class="modal-header"><div class="modal-title">☁️ Ваш OAuth-токен Яндекс Диска</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">Яндекс вернул токен в адресную строку. Скопируйте его и вставьте в Telegram Mini App → «Настройки» → «Синхронизация и бэкапы» → «OAuth-токен Яндекс Диска».</div>' +
      '<div class="field"><label for="yandex-manual-token">Токен</label><textarea id="yandex-manual-token" rows="3" readonly autocomplete="off" spellcheck="false">' +
      esc(pendingYandexManualToken) +
      '</textarea></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-modal-action="copy-yandex-manual-token">📋 Скопировать токен</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>';
    openModal(html);
  }

  function maybeShowYandexManualTokenModal() {
    if (yandexManualTokenModalShown || !pendingYandexManualToken) return;
    if (modalRoot.innerHTML.trim()) return;
    yandexManualTokenModalShown = true;
    openYandexManualTokenModal();
  }

  async function copyYandexManualToken(btn) {
    const token = pendingYandexManualToken;
    if (!token) return;
    const area = modalRoot.querySelector('#yandex-manual-token');
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(token);
        copied = true;
      }
    } catch (err) {
      copied = false;
    }
    if (!copied && area) {
      try {
        area.focus();
        area.select();
        copied = Boolean(document.execCommand && document.execCommand('copy'));
      } catch (err) {
        copied = false;
      }
    }
    if (copied) {
      haptic('success');
      if (btn) btn.textContent = '✓ Токен скопирован';
      toast('📋 Токен скопирован — вставьте его в Telegram Mini App');
    } else {
      if (area) {
        area.focus();
        area.select();
      }
      haptic('error');
      toast('⚠️ Не удалось скопировать — выделите токен и скопируйте вручную', 'error');
    }
  }

  async function setSyncBackupMode(mode, btn) {
    if (state.busy) return;
    const nextMode = mode === 'yandex_disk' ? 'yandex_disk' : 'telegram';
    const current = state.data && state.data.settings ? state.data.settings.yandex_backup_mode : '';
    if ((current === 'yandex_disk' ? 'yandex_disk' : 'telegram') === nextMode) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    let saved = false;
    try {
      await callEndpoint('saveSettings', { yandex_backup_mode: nextMode });
      haptic('success');
      toast(
        nextMode === 'yandex_disk'
          ? '☁️ Выбрана автовыгрузка на Яндекс Диск'
          : '☁️ Выбран режим «Облако Telegram + бэкапы в чат»',
      );
      saved = true;
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
    if (saved) await refresh();
  }

  async function saveYandexBackupTokenAction(btn) {
    if (state.busy) return;
    const input = document.getElementById('yandex-backup-token');
    const value = String(input ? input.value : '').trim();
    if (!value) {
      toast('Введите OAuth-токен Яндекс Диска', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    let saved = false;
    try {
      await callEndpoint('saveSettings', { yandex_backup_token: value });
      if (input) input.value = '';
      haptic('success');
      toast('☁️ Токен Яндекс Диска сохранён');
      saved = true;
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
    if (saved) await refresh();
  }

  async function clearYandexBackupTokenAction(btn) {
    if (state.busy) return;
    if (!window.confirm('Очистить OAuth-токен Яндекс Диска?')) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    let cleared = false;
    try {
      await callEndpoint('saveSettings', { yandex_backup_token: '' });
      haptic('success');
      toast('☁️ Токен Яндекс Диска очищен');
      cleared = true;
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
    if (cleared) await refresh();
  }

  async function syncYandexBackupNowAction(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('syncBackupToYandex', {});
      haptic('success');
      toast(
        '☁️ Бэкап выгружен на Яндекс Диск' +
          (res && res.cards != null ? ' · карт: ' + res.cards : ''),
      );
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
    await refresh();
  }

  function openTransactionModal(existing) {
    if (!state.data) return;
    stopReceiptScanner();
    state.pendingReceipt = null;
    state.receiptDetailsLoading = false;
    state.receiptDetailsError = '';
    const editing = Boolean(existing && existing.id);
    const accounts = Array.isArray(state.data.accounts) ? state.data.accounts : [];
    const cards = Array.isArray(state.data.cards) ? state.data.cards : [];
    const rawType = editing ? String(existing.type || 'expense') : 'expense';
    const initialType =
      rawType === 'income' || rawType === 'transfer' || rawType === 'expense' ? rawType : 'expense';
    let defaultSource = '';
    if (editing) {
      if (initialType === 'transfer') {
        if (existing.from_card_id != null) defaultSource = 'card:' + existing.from_card_id;
        else if (existing.account_id != null) defaultSource = 'account:' + existing.account_id;
      } else if (existing.card_id != null) {
        defaultSource = 'card:' + existing.card_id;
      } else if (existing.account_id != null) {
        defaultSource = 'account:' + existing.account_id;
      }
    }
    if (!defaultSource) {
      defaultSource =
        cards.length > 0
          ? 'card:' + cards[0].id
          : accounts.length > 0
            ? 'account:' + accounts[0].id
            : '';
    }
    let defaultTo = '';
    if (editing && initialType === 'transfer') {
      if (existing.to_card_id != null) defaultTo = 'card:' + existing.to_card_id;
      else if (existing.to_account_id != null) defaultTo = 'account:' + existing.to_account_id;
    }
    const excludes = txSourceExcludes(defaultSource);
    const noSources = !accounts.length && !cards.length;
    const amountValue = editing && existing.amount != null ? String(existing.amount) : '';
    const dateValue = editing && existing.date ? String(existing.date).slice(0, 10) : todayStr();
    const merchantValue = editing ? String(existing.merchant || '') : '';
    const noteValue = editing ? String(existing.note || '') : '';
    const categoryValue = editing ? String(existing.category || '') : '';
    const typeOptions = TRANSACTION_TYPES_UI.map(function (t) {
      return (
        '<option value="' +
        t.value +
        '"' +
        (t.value === initialType ? ' selected' : '') +
        '>' +
        esc(t.label) +
        '</option>'
      );
    }).join('');
    const toOptions =
      initialType === 'transfer'
        ? txDestinationOptionsHtml(defaultTo, excludes.excludeAccountId, excludes.excludeCardId)
        : '<option value="">—</option>';
    const editAttrs = editing
      ? ' data-id="' +
        esc(String(existing.id)) +
        '" data-month="' +
        esc(String(existing.date || '').slice(0, 7)) +
        '"'
      : '';
    const receiptPreserveHint =
      editing && existing.receipt_json
        ? '<div class="field-hint">🧾 Привязанный чек сохранится автоматически; новый QR заменит его.</div>'
        : '';
    openModal(
      '<div class="modal-header"><div class="modal-title">' +
        (editing ? '✏️ Редактировать операцию' : '🧾 Новая операция') +
        '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
        '<form id="transaction-form" class="modal-form"' +
        editAttrs +
        '>' +
        '<div class="field-row"><div class="field"><label for="tx-type">Тип</label><select id="tx-type" name="type">' +
        typeOptions +
        '</select></div>' +
        '<div class="field"><label for="tx-amount">Сумма, ₽</label><input id="tx-amount" name="amount" type="number" step="0.01" min="0.01" inputmode="decimal" placeholder="0,00" value="' +
        esc(amountValue) +
        '" required></div></div>' +
        '<div class="field-row"><div class="field"><label for="tx-date">Дата</label><input id="tx-date" name="date" type="date" value="' +
        esc(dateValue) +
        '" required></div>' +
        '<div class="field' +
        (initialType === 'transfer' ? ' hidden' : '') +
        '" id="tx-category-field"><label for="tx-category">Категория</label><select id="tx-category" name="category">' +
        txCategoryOptionsHtml(initialType, categoryValue) +
        '</select></div></div>' +
        '<div class="field"><label for="tx-source" id="tx-source-label">' +
        esc(transactionSourceLabel(initialType)) +
        '</label><select id="tx-source" name="source"' +
        (noSources ? ' disabled' : '') +
        '>' +
        txSourceOptionsHtml(initialType, defaultSource) +
        '</select></div>' +
        '<div class="field' +
        (initialType === 'transfer' ? '' : ' hidden') +
        '" id="tx-to-field"><label for="tx-to">Куда (счёт или кредитная карта)</label><select id="tx-to" name="to_source"' +
        (initialType === 'transfer' ? '' : ' disabled') +
        '>' +
        toOptions +
        '</select></div>' +
        (noSources
          ? '<div class="field-hint">Сначала добавьте счёт во вкладке «Счета» или карту во вкладке «Карты».</div>'
          : '<div class="field-hint" id="tx-source-hint">' +
            esc(transactionSourceHint(initialType)) +
            '</div>') +
        '<div class="receipt-scan-card">' +
        '<div class="receipt-scan-head"><b>🧾 Чек</b><span class="field-hint">QR чека ФНС подставит сумму и дату</span></div>' +
        receiptPreserveHint +
        '<div class="receipt-scan-actions">' +
        '<button type="button" class="btn btn-ghost" data-modal-action="receipt-scan-camera">📷 Сканировать QR чека</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="receipt-pick-file">🖼 Фото с QR</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="receipt-paste-clipboard">📋 Вставить из буфера</button>' +
        '</div>' +
        '<div class="receipt-paste-row"><input id="receipt-qr-text" type="text" autocomplete="off" spellcheck="false" placeholder="Вставить строку QR: t=...&amp;s=..."><button type="button" class="btn btn-ghost receipt-paste-btn" data-modal-action="receipt-parse-paste">Распознать</button></div>' +
        '<div id="receipt-scanner-panel" class="receipt-scanner hidden">' +
        '<video id="receipt-scanner-video" playsinline muted></video>' +
        '<canvas id="receipt-scanner-canvas" class="hidden"></canvas>' +
        '<div id="receipt-scanner-status" class="receipt-scanner-status"></div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="receipt-scan-stop">⏹ Остановить камеру</button>' +
        '</div>' +
        '<div id="receipt-pending-preview" class="receipt-preview hidden"></div>' +
        '</div>' +
        '<div class="field"><label for="tx-merchant">Магазин / место</label><input id="tx-merchant" name="merchant" type="text" maxlength="120" placeholder="Необязательно" value="' +
        esc(merchantValue) +
        '"></div>' +
        '<div class="field"><label for="tx-note">Заметка</label><input id="tx-note" name="note" type="text" maxlength="500" placeholder="Необязательно" value="' +
        esc(noteValue) +
        '"></div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
        '<button type="submit" class="btn btn-primary"' +
        (noSources ? ' disabled' : '') +
        '>' +
        (editing ? '💾 Сохранить изменения' : '💾 Сохранить') +
        '</button></div>' +
        '</form>',
    );
  }

  function openAccountModal(id) {
    const acc = id != null ? findAccount(id) : null;
    const editing = Boolean(acc);
    const type = editing ? acc.type : 'debit';
    const typeOptions = ACCOUNT_TYPES.map(function (t) {
      return (
        '<option value="' +
        t.value +
        '"' +
        (t.value === type ? ' selected' : '') +
        '>' +
        t.icon +
        ' ' +
        esc(t.label) +
        '</option>'
      );
    }).join('');
    openModal(
      '<div class="modal-header"><div class="modal-title">' +
        (editing ? '✏️ Счёт' : '🏦 Новый счёт') +
        '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
        '<form id="account-form" class="modal-form"' +
        (editing ? ' data-id="' + esc(acc.id) + '"' : '') +
        '>' +
        '<div class="field"><label for="account-name">Название</label><input id="account-name" name="name" type="text" maxlength="80" value="' +
        esc(editing ? acc.name : '') +
        '" placeholder="Например, Дебетовая карта" required></div>' +
        '<div class="field-row"><div class="field"><label for="account-type">Тип</label><select id="account-type" name="type">' +
        typeOptions +
        '</select></div>' +
        '<div class="field"><label for="account-balance">Баланс, ₽</label><input id="account-balance" name="balance" type="number" step="0.01" inputmode="decimal" value="' +
        esc(editing ? acc.balance : '') +
        '" placeholder="0"></div></div>' +
        '<div class="checkbox-row' +
        (type === 'savings' ? '' : ' hidden') +
        '" id="account-primary-row"><input type="checkbox" id="account-primary" name="is_primary_savings"' +
        (editing && acc.is_primary_savings ? ' checked' : '') +
        '><label for="account-primary">Основной накопительный счёт (учитывать в кассовом разрыве)</label></div>' +
        '<div class="field-hint">Баланс можно редактировать вручную; операции меняют его автоматически.</div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
        '<button type="submit" class="btn btn-primary">💾 Сохранить</button></div>' +
        '</form>',
    );
  }

  function clearMoneyMonthCache(month) {
    const m = normalizeMonthKey(month);
    delete state.txByMonth[m];
    delete state.txSummaryByMonth[m];
  }

  async function submitTransactionForm(form) {
    if (state.busy) return;
    const fd = new FormData(form);
    const type = String(fd.get('type') || 'expense');
    const amount = parseDecimal(fd.get('amount'));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('Укажите сумму больше нуля', 'error');
      return;
    }
    const date = String(fd.get('date') || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      toast('Укажите дату операции', 'error');
      return;
    }
    const source = String(fd.get('source') || '').trim();
    const pendingReceipt = state.pendingReceipt;
    const merchantValue =
      String(fd.get('merchant') || '').trim() ||
      (pendingReceipt && pendingReceipt.merchant ? pendingReceipt.merchant : '');
    const payload = {
      type: type,
      amount: round2(amount),
      currency: 'RUB',
      category: type === 'transfer' ? 'Перевод' : String(fd.get('category') || '').trim(),
      merchant: merchantValue,
      note: String(fd.get('note') || '').trim(),
      date: date,
    };
    const editId = String(form.dataset.id || '').trim();
    const editMonth = String(form.dataset.month || '').trim();
    if (editId) {
      payload.id = editId;
      if (editMonth) payload.month = editMonth;
    }
    if (pendingReceipt) {
      payload.receipt_json = {
        ...pendingReceipt,
        merchant: merchantValue,
      };
    }
    if (type === 'transfer') {
      if (source.indexOf('account:') === 0) {
        payload.account_id = Number(source.slice(8));
      } else if (source.indexOf('card:') === 0) {
        payload.from_card_id = Number(source.slice(5));
      } else {
        toast('Выберите счёт или кредитную карту списания', 'error');
        return;
      }
      const toSource = String(fd.get('to_source') || '').trim();
      if (toSource.indexOf('account:') === 0) {
        payload.to_account_id = Number(toSource.slice(8));
        if (
          payload.account_id != null &&
          Number(payload.to_account_id) === Number(payload.account_id)
        ) {
          toast('Счета перевода должны различаться', 'error');
          return;
        }
      } else if (toSource.indexOf('card:') === 0) {
        payload.to_card_id = Number(toSource.slice(5));
        if (
          payload.from_card_id != null &&
          Number(payload.to_card_id) === Number(payload.from_card_id)
        ) {
          toast('Нельзя перевести на ту же кредитную карту', 'error');
          return;
        }
      } else {
        toast('Выберите счёт или кредитную карту получателя', 'error');
        return;
      }
    } else if (source.indexOf('card:') === 0) {
      payload.card_id = Number(source.slice(5));
    } else if (source.indexOf('account:') === 0) {
      payload.account_id = Number(source.slice(8));
    } else {
      toast('Выберите карту или счёт', 'error');
      return;
    }
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveTransaction', payload);
      if (editMonth) clearMoneyMonthCache(editMonth);
      clearMoneyMonthCache(date.slice(0, 7));
      closeModal();
      haptic('success');
      toast(editId ? '✅ Операция обновлена' : '✅ Операция добавлена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function submitAccountForm(form) {
    if (state.busy) return;
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim();
    if (!name) {
      toast('Укажите название счёта', 'error');
      return;
    }
    const type = String(fd.get('type') || 'debit');
    const rawBalance = String(fd.get('balance') == null ? '' : fd.get('balance')).trim();
    const balance = rawBalance === '' ? 0 : parseDecimal(rawBalance);
    if (!Number.isFinite(balance)) {
      toast('Некорректный баланс счёта', 'error');
      return;
    }
    const payload = {
      name: name,
      type: type,
      balance: round2(balance),
      currency: 'RUB',
      is_primary_savings: type === 'savings' && fd.has('is_primary_savings'),
    };
    if (form.dataset.id) payload.id = Number(form.dataset.id);
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveAccount', payload);
      closeModal();
      haptic('success');
      toast('✅ Счёт сохранён');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function deleteTransactionAction(id, month) {
    if (state.busy) return;
    if (!window.confirm('Удалить операцию? Баланс счёта или долг карты будут пересчитаны.')) return;
    state.busy = true;
    try {
      await callEndpoint('deleteTransaction', { id: String(id), month: month || '' });
      clearMoneyMonthCache(month || todayMonthKey());
      haptic('success');
      toast('🗑 Операция удалена, баланс пересчитан');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  async function deleteAccountAction(id) {
    if (state.busy) return;
    const acc = findAccount(id);
    if (!acc) return;
    if (!window.confirm('Удалить счёт «' + acc.name + '»?')) return;
    state.busy = true;
    try {
      await callEndpoint('deleteAccount', { id: Number(id) });
      haptic('success');
      toast('🗑 Счёт удалён');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  function renderCarouselProfitCard(d) {
    const s = d.savings || {};
    const carouselProfit =
      d.carousel_profit && typeof d.carousel_profit === 'object'
        ? d.carousel_profit
        : calculateCarouselProfit(d.cards || [], s);
    const carouselBalance = Number(s.balance != null ? s.balance : s.amount) || 0;
    const carouselRate = Number(s.rate) || 0;
    const carouselTotalDebt = Number(carouselProfit.total_grace_debt) || 0;
    const carouselVisible = carouselRate > 0 && carouselTotalDebt > 0;
    const carouselLimited = carouselBalance > 0 && carouselTotalDebt > carouselBalance;
    return (
      '<div class="carousel-profit-card" id="carousel-profit-card"' +
      (carouselVisible ? '' : ' hidden') +
      '>' +
      '<div class="carousel-profit-head">' +
      '<span class="carousel-profit-label">Профит от карусели</span>' +
      '<span class="carousel-profit-rate" id="cp-rate">ставка НС ' +
      esc(carouselRate) +
      '%</span>' +
      '</div>' +
      '<div class="carousel-profit-value" id="cp-monthly">~' +
      fmtMoney(Number(carouselProfit.monthly_profit) || 0) +
      '/мес</div>' +
      '<div class="carousel-profit-sub" id="cp-detail">В грейсе: ' +
      fmtMoney(carouselTotalDebt) +
      ' • До дат погашения набежит: ~' +
      fmtMoney(Math.round(Number(carouselProfit.until_due_profit) || 0)) +
      '</div>' +
      '<div class="carousel-profit-note" id="cp-note"' +
      (carouselLimited ? '' : ' hidden') +
      '>На НС ' +
      fmtMoney(carouselBalance) +
      ' — меньше долга в грейсе, профит считается только с доступной суммы.</div>' +
      '</div>'
    );
  }

  /* ---------------- Модалки ---------------- */

  function openModal(innerHtml, opts) {
    const modalClass =
      opts && opts.modalClass
        ? ' ' + String(opts.modalClass).replace(/[^a-z0-9_-]/gi, '')
        : '';
    modalRoot.innerHTML =
      '<div class="modal-backdrop" data-modal-action="backdrop"><div class="modal' +
      modalClass +
      '" role="dialog" aria-modal="true">' +
      innerHtml +
      '</div></div>';
    updateBackButton();
  }

  function closeModal() {
    stopReceiptScanner();
    state.pendingReceipt = null;
    state.receiptDetailsLoading = false;
    state.receiptDetailsError = '';
    if (state.pendingFileUrl) {
      try {
        URL.revokeObjectURL(state.pendingFileUrl);
      } catch (err) {
        debugLog('closeModal', err);
      }
      state.pendingFileUrl = null;
    }
    state.pendingShareFile = null;
    if (state.newDeviceRestore) {
      state.newDeviceRestore = null;
      try {
        if (
          window.CardMinderBackend &&
          window.CardMinderBackend.sync &&
          typeof window.CardMinderBackend.sync.cancelNewDevice === 'function'
        ) {
          window.CardMinderBackend.sync.cancelNewDevice();
        }
      } catch (err) {
        debugLog('closeModal', err);
      }
    }
    modalRoot.innerHTML = '';
    state.editId = null;
    state.editOpts = null;
    if (pendingYandexManualToken) {
      pendingYandexManualToken = null;
      clearYandexOAuthHash();
    }
    updateBackButton();
  }

  function getCard(id) {
    if (!state.data) return null;
    return (
      (state.data.cards || []).find(function (c) {
        return Number(c.id) === Number(id);
      }) || null
    );
  }

  function limitRowHtml(day, amount) {
    return (
      '<div class="dated-row">' +
      '<input type="number" min="1" max="31" inputmode="numeric" name="limit_day" placeholder="День" value="' +
      (day == null || day === '' ? '' : esc(day)) +
      '">' +
      '<input type="number" step="0.01" inputmode="decimal" name="limit_amount" placeholder="Сумма лимита" value="' +
      (amount == null || amount === '' ? '' : esc(amount)) +
      '">' +
      '<button type="button" class="icon-btn danger" data-modal-action="remove-row" aria-label="Удалить">✕</button>' +
      '</div>'
    );
  }

  function datedRowHtml(kind, date, amount) {
    return (
      '<div class="dated-row">' +
      '<input type="date" name="' +
      kind +
      '_date" value="' +
      esc(date || '') +
      '">' +
      '<input type="number" step="0.01" inputmode="decimal" name="' +
      kind +
      '_amount" placeholder="Сумма" value="' +
      (amount == null || amount === '' ? '' : esc(amount)) +
      '">' +
      '<button type="button" class="icon-btn danger" data-modal-action="remove-row" aria-label="Удалить">✕</button>' +
      '</div>'
    );
  }

  function openQuickEditModal(id) {
    const card = getCard(id);
    if (!card) return;
    const dateValue =
      card.type === 'fixed_cycle'
        ? card.next_due_date || card.due_date_effective || ''
        : card.due_date_effective || card.due_date || '';
    const dateLabel =
      card.type === 'fixed_cycle'
        ? 'Ближайший дедлайн'
        : card.type === 'kubyshka'
          ? 'Дата возврата'
          : isTrancheCardType(card.type)
            ? 'Дата ближайшего транша'
            : card.type === 'installment_schedule'
              ? 'Дата ближайшего списания'
              : 'Дедлайн';
    const html =
      '<div class="modal-header"><div class="modal-title">⚡ Быстрое редактирование</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="modal-info"><div><b>' +
      esc(card.name) +
      '</b> · ' +
      esc(card.owner_label) +
      '</div><div>Сейчас: долг <b>' +
      fmtMoney(card.debt) +
      '</b>, дедлайн <b>' +
      (card.due_date_effective ? formatDateRu(card.due_date_effective) : '—') +
      '</b></div></div>' +
      '<form id="quick-form" class="modal-form" data-id="' +
      card.id +
      '">' +
      '<div class="field"><label>Долг, ₽</label><input name="debt" type="number" step="0.01" inputmode="decimal" min="0" value="' +
      esc(card.debt) +
      '"></div>' +
      '<div class="field"><label>' +
      esc(dateLabel) +
      '</label><input name="due_date" type="date" value="' +
      esc(dateValue) +
      '"></div>' +
      '<div class="field-hint">Можно изменить только долг или только дату. Для смены типа, траншей/графика и грейса — «✏️ Изменить / Взять».</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-primary">💾 Сохранить</button></div>' +
      '</form>';
    openModal(html);
  }

  function openSpendModal(id, opts) {
    const card = getCard(id);
    if (!card || !state.data) return;
    const prefillAmount = opts && opts.amount != null ? opts.amount : '';
    const prefillOp = opts && opts.operationType ? opts.operationType : 'purchase';
    let extra = '';
    if (card.type === 'floating_grace') {
      extra =
        '<div class="field"><label>Дата траты</label><input name="spend_date" type="date" value="' +
        esc(todayStr()) +
        '"><div class="field-hint">Если карта ждёт новую трату или указана дата — дедлайн = дата траты + ' +
        (Number(card.grace_days) || 100) +
        ' дн.' +
        (Number(card.grace_start_day) > 0
          ? ' (или ' + esc(card.grace_start_day) + '-е число месяца траты + грейс)'
          : '') +
        '.</div></div>';
    } else if (card.type === 'tranche_grace') {
      extra =
        '<div class="field"><label>Дата транша (опционально)</label><input name="tranche_date" type="date"><div class="field-hint">Если не указать — транш попадёт на ближайшее 25-е число.</div></div>';
    } else if (card.type === 'tranche_monthly') {
      extra =
        '<div class="field"><label>Дата покупки</label><input name="spend_date" type="date" value="' +
        esc(todayStr()) +
        '"><div class="field-hint">Транш создастся на дату покупки + срок по правилу карты.</div></div>';
    } else if (card.type === 'fixed_cycle') {
      extra =
        '<div class="field-hint">Трата увеличит текущий долг вне выписки; в день выписки (раз в месяц) он автоматически перейдёт в новую выписку к оплате.</div>';
    } else if (card.type === 'installment_schedule' && card.installment_rule) {
      extra =
        '<div class="field"><label>Дата покупки</label><input name="spend_date" type="date" value="' +
        esc(todayStr()) +
        '"><div class="field-hint">Для рассрочки по правилу платежи добавятся в график автоматически.</div></div>';
    }
    const cashInfo =
      Number(card.cash_allowance_limit) > 0
        ? '<div>💸 Вывод в грейс: осталось <b>' +
          fmtMoney(card.cash_allowance_remaining) +
          '</b> из <b>' +
          fmtMoney(card.cash_allowance_limit) +
          '</b></div>'
        : '';
    const html =
      '<div class="modal-header"><div class="modal-title">+ Трата / увеличить долг</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="modal-info"><div><b>' +
      esc(card.name) +
      '</b> · ' +
      esc(card.owner_label) +
      '</div><div>Текущий долг: <b>' +
      fmtMoney(card.debt) +
      '</b></div>' +
      cashInfo +
      '</div>' +
      '<form id="spend-form" class="modal-form" data-id="' +
      card.id +
      '">' +
      '<div class="field"><label>Сумма траты, ₽</label><input name="amount" type="number" step="0.01" inputmode="decimal" required placeholder="например 5000" value="' +
      esc(prefillAmount) +
      '"></div>' +
      '<div class="field"><label>Тип операции</label><select name="operation_type">' +
      '<option value="purchase"' +
      (prefillOp === 'purchase' ? ' selected' : '') +
      '>Покупка (обычная трата)</option>' +
      '<option value="atm"' +
      (prefillOp === 'atm' ? ' selected' : '') +
      '>Снятие наличных</option>' +
      '<option value="transfer"' +
      (prefillOp === 'transfer' ? ' selected' : '') +
      '>Перевод</option>' +
      '</select><div class="field-hint">Снятие наличных и переводы могут расходовать бесплатный лимит вывода в грейс.</div></div>' +
      '<div class="field"><label for="spend-category">Категория расхода</label><select id="spend-category" name="category">' +
      txCategoryOptionsHtml('expense', 'Прочее') +
      '</select><div class="field-hint">Трата автоматически появится в ленте «Операции».</div></div>' +
      extra +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-primary">➕ Добавить</button></div>' +
      '</form>';
    openModal(html);
  }

  function buildPickerCardHtml(entry, top) {
    const card = entry.card;
    const meta = [];
    if (entry.due_date) {
      meta.push('Дедлайн: ' + formatDateRu(entry.due_date));
    }
    if (entry.profit > 0) {
      meta.push('Профит на НС: +' + fmtMoney(entry.profit));
    }
    if (entry.risk_gap && entry.gap_detail) {
      meta.push('⚠ ' + esc(entry.gap_detail));
    }
    const extensionDays = Number(card.grace_extension_days) || 0;
    const extensionCost =
      card.grace_extension_cost != null && Number(card.grace_extension_cost) > 0
        ? Number(card.grace_extension_cost)
        : null;
    const extensionDue = graceExtensionDueDate(card, entry.due_date || card.due_date_effective);
    if (extensionDays > 0) {
      meta.push(
        '+' +
          extensionDays +
          ' дн. при платном продлении' +
          (extensionDue ? ' (до ' + formatDateRu(extensionDue) + ')' : '') +
          (extensionCost ? ' · ' + fmtMoney(extensionCost) : ''),
      );
    }
    return (
      '<div class="picker-card' +
      (top ? ' top' : '') +
      (entry.risk_gap ? ' risk' : '') +
      '">' +
      (top ? '<div class="picker-card-badge">⭐ Топ-1</div>' : '') +
      '<div class="picker-card-top"><div class="picker-card-name">' +
      esc(card.name) +
      ' · ' +
      esc(card.owner_label) +
      '</div><div class="picker-card-free">' +
      (entry.free_days != null ? esc(entry.free_days) + ' дн. без %' : '—') +
      '</div></div>' +
      (meta.length
        ? '<div class="picker-card-meta">' + meta.join(' · ') + '</div>'
        : '') +
      '<button type="button" class="btn btn-primary picker-card-btn" data-modal-action="select-picker-card" data-id="' +
      card.id +
      '">Записать трату этой картой</button>' +
      '</div>'
    );
  }

  function buildPickerIneligibleHtml(entries) {
    const rows = entries
      .map(function (entry) {
        return (
          '<div class="picker-ineligible-row"><span class="picker-ineligible-name">' +
          esc(entry.card.name) +
          ' · ' +
          esc(entry.card.owner_label) +
          '</span><span class="picker-ineligible-reason">' +
          esc(entry.reason) +
          '</span></div>'
        );
      })
      .join('');
    return (
      '<details class="picker-ineligible"><summary>Не подходят (' +
      entries.length +
      ')</summary>' +
      rows +
      '</details>'
    );
  }

  function renderPaymentPickerResults() {
    const container = modalRoot && modalRoot.querySelector('#picker-results');
    if (!container) return;
    const cards = (state.data && state.data.cards) || [];
    if (!cards.length) {
      container.innerHTML =
        '<div class="field-hint">Карт пока нет — добавьте карту через «+ Карта».</div>';
      return;
    }
    const rawAmount = String(state.pickerAmount || '').trim();
    const parsed = parseDecimal(rawAmount);
    const amountNum = Number.isFinite(parsed) && parsed > 0 ? round2(parsed) : 0;
    const savings = (state.data && state.data.savings) || {};
    const subscriptions = (state.data && state.data.subscriptions) || [];
    const settings = (state.data && state.data.settings) || {};
    const result = rankCardsForPayment(cards, {
      amount: amountNum,
      opType: state.pickerOpType,
      savingsBalance:
        Number(savings.balance != null ? savings.balance : savings.amount) || 0,
      savingsRate: Number(savings.rate) || 0,
      today: todayStr(),
      subscriptions: subscriptions,
      settings: settings,
    });
    const eligibleHtml = result.eligible.length
      ? result.eligible
          .map(function (entry, idx) {
            return buildPickerCardHtml(entry, idx === 0);
          })
          .join('')
      : '<div class="field-hint">Подходящих карт нет — измените сумму или тип операции.</div>';
    const ineligibleHtml = result.ineligible.length
      ? buildPickerIneligibleHtml(result.ineligible)
      : '';
    container.innerHTML = eligibleHtml + ineligibleHtml;
  }

  function updatePickerSegmentedUi() {
    const buttons = modalRoot.querySelectorAll('.picker-seg-btn');
    Array.prototype.forEach.call(buttons, function (btn) {
      const active = btn.dataset.op === state.pickerOpType;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function openPaymentPickerModal() {
    if (!state.data) return;
    state.pickerAmount = '';
    state.pickerOpType = 'purchase';
    if (tg && typeof tg.expand === 'function') {
      try {
        tg.expand();
      } catch (err) {
        debugLog('picker expand', err);
      }
    }
    const opButtons = [
      ['purchase', 'Покупка'],
      ['transfer', 'Перевод'],
      ['atm', 'Наличные'],
    ]
      .map(function (item) {
        const active = state.pickerOpType === item[0];
        return (
          '<button type="button" class="picker-seg-btn' +
          (active ? ' active' : '') +
          '" data-modal-action="picker-op" data-op="' +
          item[0] +
          '" aria-pressed="' +
          (active ? 'true' : 'false') +
          '">' +
          item[1] +
          '</button>'
        );
      })
      .join('');
    const html =
      '<div class="modal-header"><div class="modal-title">💳 Какой картой платить?</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field"><label>Сумма, ₽</label>' +
      '<input id="picker-amount" type="text" inputmode="decimal" autocomplete="off" placeholder="например 5000"></div>' +
      '<div class="picker-chips">' +
      '<button type="button" class="picker-chip" data-modal-action="picker-chip" data-amount="1000">+1 000</button>' +
      '<button type="button" class="picker-chip" data-modal-action="picker-chip" data-amount="5000">+5 000</button>' +
      '<button type="button" class="picker-chip" data-modal-action="picker-chip" data-amount="10000">+10 000</button>' +
      '</div>' +
      '<div class="picker-segmented" role="group" aria-label="Тип операции">' +
      opButtons +
      '</div>' +
      '<div id="picker-results" class="picker-results"></div>';
    openModal(html, { modalClass: 'payment-picker' });
    const input = modalRoot.querySelector('#picker-amount');
    if (input) {
      try {
        input.focus();
      } catch (err) {
        debugLog('picker focus', err);
      }
    }
    renderPaymentPickerResults();
  }

  function openPayModal(id, opts) {
    const card = getCard(id);
    if (!card) return;
    const initialMode = opts && opts.mode === 'partial' ? 'partial' : 'full';
    let targetHtml = '';
    if (
      (isTrancheCardType(card.type) || card.type === 'installment_schedule') &&
      Array.isArray(card.next_items) &&
      card.next_items.length
    ) {
      const options = card.next_items
        .map(function (it) {
          return (
            '<option value="' +
            esc(it.date) +
            '">' +
            formatDateRu(it.date) +
            ' — ' +
            fmtMoney(it.amount) +
            '</option>'
          );
        })
        .join('');
      targetHtml =
        '<div class="field"><label>Куда направить частичный платёж</label>' +
        '<select name="target_date"><option value="">Автоматически (ближайший)</option>' +
        options +
        '</select><div class="field-hint">При частичном погашении выбранный транш/списание закроется первым.</div></div>';
    }
    const accounts = state.data && Array.isArray(state.data.accounts) ? state.data.accounts : [];
    const primaryAccount =
      accounts.find(function (a) {
        return a && a.type === 'savings' && a.is_primary_savings;
      }) || null;
    const accountOptions =
      '<option value="">Не списывать со счёта / извне</option>' +
      accounts
        .map(function (a) {
          return (
            '<option value="' +
            esc(a.id) +
            '"' +
            (primaryAccount && Number(primaryAccount.id) === Number(a.id) ? ' selected' : '') +
            '>' +
            accountIcon(a.type) +
            ' ' +
            esc(a.name) +
            ' · ' +
            fmtMoney(Number(a.balance) || 0) +
            '</option>'
          );
        })
        .join('');
    const html =
      '<div class="modal-header"><div class="modal-title">Погашение</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="modal-info"><div><b>' +
      esc(card.name) +
      '</b> · ' +
      esc(card.owner_label) +
      '</div><div>Долг: <b>' +
      fmtMoney(card.debt) +
      '</b></div><div>Дедлайн: <b>' +
      (card.due_date_effective ? formatDateRu(card.due_date_effective) : '—') +
      '</b></div></div>' +
      '<form id="pay-form" class="modal-form" data-id="' +
      card.id +
      '">' +
      '<div class="choice-list">' +
      '<label class="choice"><input type="radio" name="mode" value="full"' +
      (initialMode === 'full' ? ' checked' : '') +
      '><span>✅ Погасить полностью — ' +
      fmtMoney(card.debt) +
      '</span></label>' +
      '<label class="choice"><input type="radio" name="mode" value="partial"' +
      (initialMode === 'partial' ? ' checked' : '') +
      '><span>Частично (с автопереносом даты)</span></label>' +
      '</div>' +
      '<div id="partial-fields" class="' +
      (initialMode === 'partial' ? '' : 'hidden') +
      '">' +
      '<div class="field"><label>Сумма платежа, ₽</label><input name="amount" type="number" step="0.01" inputmode="decimal" placeholder="например 5000"></div>' +
      '<div class="field-hint" style="margin-top:6px">Для фиксированного цикла и «конца месяца − запас» дата автоматически перенесётся на следующий период.</div>' +
      '</div>' +
      targetHtml +
      '<div class="field"><label>Перенести дедлайн на (опционально)</label><input name="next_date" type="date"></div>' +
      '<div class="field"><label for="pay-account">Списать со счёта</label><select id="pay-account" name="account_id">' +
      accountOptions +
      '</select><div class="field-hint">Если выбран счёт — его баланс уменьшится и в «Операциях» появится перевод «счёт → карта». Если «извне» — доход (пополнение карты).</div></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-success">✅ Подтвердить</button></div>' +
      '</form>';
    openModal(html);
    if (initialMode === 'partial') {
      const amountInput = modalRoot.querySelector('input[name="amount"]');
      if (amountInput) amountInput.focus();
    }
  }

  function renderTypeFields(type, card, opts) {
    const c = card || {};
    if (type === 'fixed_cycle') {
      const reminders = Array.isArray(c.limit_reminders) ? c.limit_reminders : [];
      const stDay = Number(c.statement_day) || 10;
      const limitRows = reminders.length
        ? reminders
            .map(function (r) {
              return limitRowHtml(r.day, r.amount);
            })
            .join('')
        : limitRowHtml('', '');
      return (
        '<div class="field-row">' +
        '<div class="field"><label>День выписки</label><input name="statement_day" type="number" inputmode="numeric" min="1" max="31" value="' +
        stDay +
        '"></div>' +
        '<div class="field"><label>День платежа</label><input name="due_day" type="number" inputmode="numeric" min="1" max="31" value="' +
        (Number(c.due_day) || 3) +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Циклов в грейсе</label><input name="grace_cycles" type="number" inputmode="numeric" min="1" max="240" value="' +
        (Number(c.grace_cycles) || 1) +
        '"></div>' +
        '<div class="field"><label>Доп. дней к дедлайну</label><input name="extra_days" type="number" inputmode="numeric" min="0" max="3650" value="' +
        (Number(c.extra_days) || 0) +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Доп. календарных месяцев</label><input name="grace_calendar_months" type="number" inputmode="numeric" min="0" max="240" value="' +
        (Number(c.grace_calendar_months) || 0) +
        '"></div>' +
        '<div class="field"><label>Мин. платёж, % (опц.)</label><input name="min_payment_percent" type="number" min="0" max="100" step="0.01" inputmode="numeric" placeholder="например 5" value="' +
        esc(c.min_payment_percent != null ? c.min_payment_percent : '') +
        '"></div></div>' +
        '<div class="field"><label>День напоминания о мин. платеже (опц.)</label><input name="min_payment_reminder_day" type="number" inputmode="numeric" min="1" max="31" placeholder="день месяца" value="' +
        (Number(c.min_payment_reminder_day) || '') +
        '"></div>' +
        '<div class="field"><label>Ближайший дедлайн</label><input name="next_due_date" type="date" value="' +
        esc(c.next_due_date || '') +
        '"></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Сумма выписки, ₽</label><input name="statement_amount" type="number" step="0.01" inputmode="decimal" value="' +
        esc(c.statement_amount != null ? c.statement_amount : c.debt != null ? c.debt : '') +
        '"></div>' +
        '<div class="field"><label>Текущий долг вне выписки, ₽</label><input name="current_amount" type="number" step="0.01" inputmode="decimal" value="' +
        esc(c.current_amount != null ? c.current_amount : 0) +
        '"></div></div>' +
        '<div class="field-hint">Общий долг = выписка + текущий долг вне выписки. В день выписки текущий долг автоматически переходит в новую выписку. Циклы/дни задают длину грейса (1 цикл = базовый месяц).</div>' +
        '<div class="section-heading">Напоминания об обновлении лимита переводов</div>' +
        '<div class="field-hint">В день выписки уведомление приходит всегда (строка с этим днём добавляется автоматически). Дополнительные строки — день месяца и сумма лимита для доп. снятий; сумму можно не указывать.</div>' +
        '<div class="dated-rows" data-kind="limit">' +
        limitRows +
        '</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="add-row" data-kind="limit">+ Добавить напоминание о лимите</button>'
      );
    }
    if (isEndOfMonthCardType(type)) {
      return (
        '<div class="field-row">' +
        '<div class="field"><label>Запас дней до конца месяца</label><input name="offset_days" type="number" inputmode="numeric" min="0" max="30" value="' +
        (c.offset_days == null ? 1 : Number(c.offset_days)) +
        '"></div>' +
        '<div class="field"><label>Текущий дедлайн</label><input name="due_date" type="date" value="' +
        esc(c.due_date || '') +
        '"></div></div>' +
        '<div class="field-hint">Дедлайн = последний день месяца − запас (28/29/30/31). Фактический срок банка — последний день месяца. При смене запаса дедлайн пересчитается, если не менять дату вручную.</div>'
      );
    }
    if (type === 'floating_grace') {
      return (
        '<div class="field-row">' +
        '<div class="field"><label>Грейс, дней</label><input name="grace_days" type="number" inputmode="numeric" min="1" max="3650" value="' +
        (Number(c.grace_days) || 100) +
        '"></div>' +
        '<div class="field"><label>Дедлайн</label><input name="due_date" type="date" value="' +
        esc(c.due_date || '') +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Старт грейса, день месяца (опц.)</label><input name="grace_start_day" type="number" inputmode="numeric" min="1" max="31" placeholder="от даты покупки" value="' +
        (Number(c.grace_start_day) || '') +
        '"></div>' +
        '<div class="field"><label>День мин. платежа (опц.)</label><input name="min_payment_day" type="number" inputmode="numeric" min="1" max="31" placeholder="день месяца" value="' +
        (Number(c.min_payment_day) || '') +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Мин. платёж, % (опц.)</label><input name="min_payment_percent" type="number" min="0" max="100" step="0.01" inputmode="numeric" placeholder="например 5" value="' +
        esc(c.min_payment_percent != null ? c.min_payment_percent : '') +
        '"></div>' +
        '<div class="field"><label>Мин. сумма платежа, ₽ (опц.)</label><input name="min_payment_min" type="number" step="0.01" inputmode="decimal" placeholder="0" value="' +
        (Number(c.min_payment_min) > 0 ? esc(c.min_payment_min) : '') +
        '"></div></div>' +
        '<div class="field"><label>Новая дата снятия (опционально)</label><input name="spend_date" type="date" value=""><div class="field-hint">Если указать — дедлайн автоматически = дата снятия + грейс (или 1-е число месяца снятия + грейс для ВТБ). При полном погашении карта переходит в «Ожидает новой траты».</div></div>' +
        (Number(c.debt) <= 0.005
          ? '<div class="field-hint">Сейчас карта ожидает новой траты: укажите сумму долга и дату снятия.</div>'
          : '')
      );
    }
    if (isTrancheCardType(type)) {
      const tranches = Array.isArray(c.tranches) ? c.tranches : [];
      const rows = tranches.length
        ? tranches
            .map(function (t) {
              return datedRowHtml('tranches', t.date, t.amount);
            })
            .join('')
        : datedRowHtml('tranches', '', '');
      const isMonthly = type === 'tranche_monthly';
      const monthlyRule = isMonthly
        ? '<div class="section-heading">Правило помесячного транша</div>' +
          '<div class="field-row">' +
          '<div class="field"><label>Месяцев трат</label><input name="spend_window_months" type="number" inputmode="numeric" min="0" max="24" value="' +
          (c.spend_window_months != null ? Number(c.spend_window_months) : 1) +
          '"></div>' +
          '<div class="field"><label>Месяцев на погашение</label><input name="repay_months" type="number" inputmode="numeric" min="0" max="120" value="' +
          (c.repay_months != null ? Number(c.repay_months) : 3) +
          '"></div></div>' +
          '<div class="field-row">' +
          '<div class="field"><label>Дней трат (для 30+90)</label><input name="spend_window_days" type="number" inputmode="numeric" min="0" max="365" value="' +
          (Number(c.spend_window_days) || 0) +
          '"></div>' +
          '<div class="field"><label>Дней на погашение</label><input name="repay_days" type="number" inputmode="numeric" min="0" max="3650" value="' +
          (Number(c.repay_days) || 0) +
          '"></div></div>' +
          '<div class="checkbox-row"><input type="checkbox" name="calendar_months" id="tranche-calendar-months"' +
          (c.calendar_months === false ? '' : ' checked') +
          '><label for="tranche-calendar-months">Календарные месяцы</label></div>'
        : '';
      return (
        monthlyRule +
        '<div class="field-row">' +
        '<div class="field"><label>День напоминания о мин. платеже</label><input name="min_payment_reminder_day" type="number" inputmode="numeric" min="1" max="31" value="' +
        (Number(c.min_payment_reminder_day) || 27) +
        '"></div>' +
        '<div class="field"><label>Мин. платёж, % от долга</label><input name="min_payment_percent" type="number" min="0" max="100" step="0.01" inputmode="numeric" value="' +
        esc(c.min_payment_percent != null ? c.min_payment_percent : 5) +
        '"></div></div>' +
        '<div class="field"><label>Минимальная сумма платежа, ₽ (опц.)</label><input name="min_payment_min" type="number" step="0.01" inputmode="decimal" placeholder="0" value="' +
        (Number(c.min_payment_min) > 0 ? esc(c.min_payment_min) : '') +
        '"></div>' +
        '<div class="section-heading">Активные транши (дата — сумма)</div>' +
        '<div class="dated-rows" data-kind="tranches">' +
        rows +
        '</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="add-row" data-kind="tranches">+ Добавить транш</button>' +
        '<div class="field-hint">' +
        (isMonthly
          ? 'Дата транша = дата покупки + месяцев трат + месяцев на погашение (или дней). Транши можно добавлять и вручную.'
          : 'Дедлайны траншей обычно 25-го числа каждого месяца. После 26-го числа бот напомнит проверить минимальный платёж.') +
        '</div>'
      );
    }
    if (type === 'kubyshka') {
      const defaultDays = Number(c.default_days) || 6;
      return (
        '<div class="quick-buttons">' +
        '<button type="button" class="btn btn-primary" data-modal-action="kubyshka-6">⚡ Взять на ' +
        defaultDays +
        ' дн.</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="focus-due">📅 Выбрать дату</button>' +
        '</div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Срок по умолчанию, дней</label><input name="default_days" type="number" inputmode="numeric" min="1" max="365" value="' +
        defaultDays +
        '"></div>' +
        '<div class="field"><label>Дата возврата</label><input name="due_date" type="date" value="' +
        esc(c.due_date || '') +
        '"></div></div>' +
        '<div class="field-hint">Пустая дата — Кубышка не активна. Кнопка «Взять на N дн.» ставит дату от сегодня; можно выбрать любую дату вручную.</div>'
      );
    }
    if (type === 'installment_schedule') {
      const schedule = Array.isArray(c.schedule) ? c.schedule : [];
      const rule = c.installment_rule && typeof c.installment_rule === 'object' ? c.installment_rule : {};
      const rows = schedule.length
        ? schedule.map(function (s) {
            return datedRowHtml('schedule', s.date, s.amount);
          }).join('')
        : datedRowHtml('schedule', '', '');
      const makeRuleHtml =
        '<div class="section-heading">Правило рассрочки (опционально)</div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Интервал</label><select name="installment_interval">' +
        '<option value=""' +
        (!rule.interval ? ' selected' : '') +
        '>Вручную по графику</option>' +
        '<option value="monthly"' +
        (rule.interval === 'monthly' ? ' selected' : '') +
        '>Раз в месяц</option>' +
        '<option value="days14"' +
        (rule.interval === 'days14' ? ' selected' : '') +
        '>Каждые 14 дней</option>' +
        '</select></div>' +
        '<div class="field"><label>Платежей</label><input name="installment_count" type="number" inputmode="numeric" min="1" max="60" value="' +
        (Number(rule.count) || 6) +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Первый взнос, %</label><input name="installment_first_percent" type="number" min="0" max="100" step="0.01" inputmode="numeric" value="' +
        (Number(rule.first_payment_percent) || 0) +
        '"></div>' +
        '<div class="field"><label>Дата первой покупки (опц.)</label><input name="installment_start_date" type="date" value="' +
        esc(rule.start_date || '') +
        '"></div></div>' +
        '<div class="field"><label>Сдвиг каждого платежа, дней (опц.)</label><input name="installment_due_offset_days" type="number" inputmode="numeric" min="0" max="365" value="' +
        (Number(rule.due_offset_days) || 0) +
        '"><div class="field-hint">Например 15 для Халвы. Если график пуст, он сгенерируется из суммы долга по правилу; новые траты добавляют платежи по этому же правилу.</div></div>';
      return (
        makeRuleHtml +
        '<div class="section-heading">График списаний (дата — сумма)</div>' +
        '<div class="dated-rows" data-kind="schedule">' +
        rows +
        '</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="add-row" data-kind="schedule">+ Добавить списание</button>' +
        '<div class="quick-buttons">' +
        '<button type="button" class="btn btn-ghost" data-modal-action="sync-schedule-debt">🔄 Долг по графику</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="distribute-schedule-local">🔀 Распределить разницу</button>' +
        '</div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Вне графика (проценты/комиссия), ₽</label><input name="off_schedule_amount" type="number" step="0.01" inputmode="decimal" placeholder="если выделено отдельно" value="' +
        (Number(c.off_schedule_amount) > 0 ? esc(c.off_schedule_amount) : '') +
        '"></div>' +
        '<div class="field"><label>Комментарий вне графика</label><input name="off_schedule_note" type="text" maxlength="200" placeholder="проценты/комиссия" value="' +
        esc(c.off_schedule_note || '') +
        '"></div></div>' +
        '<div class="field-hint">Например, 1-е и 16-е числа месяца. Ближайшее списание определяет дедлайн и сумму к оплате. Разницу между долгом и графиком можно распределить по будущим платежам или выделить отдельной строкой «вне графика».</div>'
      );
    }
    return '';
  }

  function renderCashAllowanceFields(card) {
    const ca =
      card && card.cash_allowance && typeof card.cash_allowance === 'object'
        ? card.cash_allowance
        : {};
    const resetType = ca.reset_type === 'billing' ? 'billing' : 'calendar';
    const channels =
      ca.allowed_channels === 'atm' || ca.allowed_channels === 'transfer'
        ? ca.allowed_channels
        : 'both';
    const monthlyVal =
      ca.monthly_limit != null && Number(ca.monthly_limit) > 0 ? ca.monthly_limit : '';
    const firstVal =
      ca.first_month_limit != null && Number(ca.first_month_limit) > 0
        ? ca.first_month_limit
        : '';
    const cashLimitChips = CASH_ALLOWANCE_LIMIT_PRESETS.map(function (preset) {
      const active = Number(monthlyVal) === preset.value;
      return (
        '<button type="button" class="cash-limit-chip' +
        (active ? ' active' : '') +
        '" data-modal-action="cash-limit-chip" data-amount="' +
        preset.value +
        '" aria-pressed="' +
        (active ? 'true' : 'false') +
        '">' +
        esc(preset.label) +
        '</button>'
      );
    }).join('');
    return (
      '<div class="section-heading">💸 Бесплатный вывод в грейс</div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Лимит в месяц, ₽ (0 — нет)</label><input name="cash_monthly_limit" type="number" min="0" step="0.01" inputmode="decimal" placeholder="например 50000" value="' +
      esc(monthlyVal) +
      '"></div>' +
      '<div class="field"><label>Лимит 1-го месяца, ₽ (опц.)</label><input name="cash_first_month_limit" type="number" min="0" step="0.01" inputmode="decimal" placeholder="например 100000" value="' +
      esc(firstVal) +
      '"></div></div>' +
      '<div class="cash-limit-chips" role="group" aria-label="Быстрый выбор лимита вывода в грейс">' +
      cashLimitChips +
      '</div>' +
      '<div class="field-hint">Т-Банк: 50 000 ₽ — База, 100 000 ₽ — Pro, 200 000 ₽ — Premium (в расчётный период).</div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Сброс лимита</label><select name="cash_reset_type">' +
      '<option value="calendar"' +
      (resetType === 'calendar' ? ' selected' : '') +
      '>1-го числа месяца</option>' +
      '<option value="billing"' +
      (resetType === 'billing' ? ' selected' : '') +
      '>В день выписки</option>' +
      '</select></div>' +
      '<div class="field"><label>Каналы</label><select name="cash_allowed_channels">' +
      '<option value="both"' +
      (channels === 'both' ? ' selected' : '') +
      '>Снятие + переводы</option>' +
      '<option value="atm"' +
      (channels === 'atm' ? ' selected' : '') +
      '>Только снятие наличных</option>' +
      '<option value="transfer"' +
      (channels === 'transfer' ? ' selected' : '') +
      '>Только переводы</option>' +
      '</select></div></div>' +
      '<div class="field-hint">Лимит списывается при добавлении расхода типа «Снятие наличных» или «Перевод» (если канал разрешён) и автоматически сбрасывается по выбранному периоду. Превышение не блокирует операцию — показывается предупреждение.</div>'
    );
  }

  function renderGracePenaltyFields(card) {
    const c = card || {};
    const rateVal =
      c.interest_rate_purchase != null
        ? c.interest_rate_purchase
        : DEFAULT_INTEREST_RATE;
    const graceType = c.grace_type === 'fair' ? 'fair' : 'unfair';
    const frozen = c.is_frozen === true;
    const extensionDays = Number(c.grace_extension_days) > 0 ? Number(c.grace_extension_days) : '';
    const extensionCost = Number(c.grace_extension_cost) > 0 ? c.grace_extension_cost : '';
    return (
      '<div class="section-heading">💸 Грейс и просрочка</div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Ставка на покупки, % годовых</label><input name="interest_rate_purchase" type="number" min="0" max="365" step="0.01" inputmode="decimal" placeholder="29.9" value="' +
      esc(rateVal) +
      '"></div>' +
      '<div class="field"><label>Тип грейса</label><select name="grace_type">' +
      '<option value="unfair"' +
      (graceType === 'unfair' ? ' selected' : '') +
      '>Нечестный (с даты покупки)</option>' +
      '<option value="fair"' +
      (graceType === 'fair' ? ' selected' : '') +
      '>Честный (на остаток выписки)</option>' +
      '</select></div></div>' +
      '<div class="checkbox-row"><input type="checkbox" name="is_frozen" id="card-is-frozen"' +
      (frozen ? ' checked' : '') +
      '><label for="card-is-frozen">Карта на заморозке / погашение грейса (новые траты нежелательны)</label></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Продление грейса, дней (опц.)</label><input name="grace_extension_days" type="number" inputmode="numeric" min="0" max="3650" placeholder="например 40" value="' +
      esc(extensionDays) +
      '"></div>' +
      '<div class="field"><label>Стоимость продления, ₽ (опц.)</label><input name="grace_extension_cost" type="number" min="0" step="0.01" inputmode="decimal" placeholder="например 1200" value="' +
      esc(extensionCost) +
      '"></div></div>' +
      '<div class="field-hint">«Цена пропуска грейса» — оценка процентов при непогашении выписки вовремя. Нечестный грейс начисляет проценты с даты покупки, честный — на остаток выписки (30 дней). Если банк предлагает платное продление (например, Альфа-Банк 60 → 100 дней: +40 дн.), укажите дни и стоимость — подсказка появится на карточке и в пикере.</div>'
    );
  }

  function newCardDefaults(owner) {
    const list = ownersList();
    const filterOwner = state.ownerFilter;
    const validFilter = list.some(function (o) {
      return o.key === filterOwner;
    });
    const chosenOwner =
      owner || (validFilter ? filterOwner : (list[0] && list[0].key) || 'me');
    return {
      owner: chosenOwner,
      name: '',
      type: 'floating_grace',
      debt: '',
      credit_limit: '',
      reminder_days: '',
      note: '',
      due_date: '',
      grace_days: 100,
      statement_day: 10,
      due_day: 3,
      next_due_date: '',
      offset_days: 1,
      limit_reminders: [],
      tranches: [],
      min_payment_reminder_day: 27,
      default_days: 6,
      schedule: [],
      grace_cycles: 1,
      extra_days: 0,
      grace_calendar_months: 0,
      grace_start_day: '',
      grace_extension_days: '',
      grace_extension_cost: '',
      min_payment_day: '',
      min_payment_percent: '',
      min_payment_min: '',
      spend_window_months: 1,
      repay_months: 3,
      spend_window_days: 0,
      repay_days: 0,
      calendar_months: true,
      installment_rule: null,
      cash_allowance: {
        monthly_limit: 0,
        reset_type: 'calendar',
        allowed_channels: 'both',
        first_month_limit: null,
      },
    };
  }

  function updateTypeFields() {
    const typeEl = modalRoot.querySelector('#card-type');
    const container = modalRoot.querySelector('#type-fields');
    if (!typeEl || !container) return;
    const original = state.editId ? getCard(state.editId) : null;
    container.innerHTML = renderTypeFields(typeEl.value, original, state.editOpts || {});
  }

  function templateItemsHtml(list) {
    return list
      .map(function (tpl) {
        return (
          '<button type="button" class="template-item" data-modal-action="pick-template" data-key="' +
          esc(tpl.key) +
          '"><b>' +
          esc(tpl.label) +
          '</b><span>' +
          esc(tpl.hint) +
          '</span></button>'
        );
      })
      .join('');
  }

  function renderTemplateList() {
    const listEl = modalRoot.querySelector('#template-list');
    if (!listEl) return;
    const list = filterCardTemplates(state.templateQuery, state.templateGroup);
    if (list.length) {
      listEl.innerHTML = templateItemsHtml(list);
    } else {
      listEl.innerHTML =
        '<div class="template-empty">' +
        '<div class="template-empty-title">Ничего не найдено</div>' +
        '<div class="template-empty-hint">Попробуйте изменить запрос или выбрать другой фильтр.</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="reset-template-filter">Сбросить фильтр</button>' +
        '</div>';
    }
    const groupBtns = modalRoot.querySelectorAll('[data-modal-action="set-template-group"]');
    Array.prototype.forEach.call(groupBtns, function (btn) {
      const active = btn.dataset.group === state.templateGroup;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const clearBtn = modalRoot.querySelector('[data-modal-action="clear-template-search"]');
    if (clearBtn) {
      const hasQuery = Boolean(state.templateQuery);
      clearBtn.hidden = !hasQuery;
      clearBtn.classList.toggle('hidden', !hasQuery);
    }
  }

  function openTemplatePickerModal() {
    // Повторное открытие всегда начинается с чистого поиска и фильтра «Все».
    state.templateQuery = '';
    state.templateGroup = 'all';
    const groupChips = TEMPLATE_GROUPS.map(function (group) {
      const active = group.key === state.templateGroup;
      return (
        '<button type="button" class="template-chip' +
        (active ? ' active' : '') +
        '" data-modal-action="set-template-group" data-group="' +
        esc(group.key) +
        '" aria-pressed="' +
        (active ? 'true' : 'false') +
        '">' +
        esc(group.label) +
        '</button>'
      );
    }).join('');
    const html =
      '<div class="modal-header"><div class="modal-title">➕ Добавить карту</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">Выберите шаблон карты или начните с пустой карты. Все поля (название, долг, даты) можно изменить перед сохранением.</div>' +
      '<div class="template-search-wrap">' +
      '<input id="template-search" class="template-search-input" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Поиск банка или шаблона..." aria-label="Поиск банка или шаблона" value="">' +
      '<button type="button" class="template-search-clear" data-modal-action="clear-template-search" aria-label="Очистить поиск" hidden>×</button>' +
      '</div>' +
      '<div class="template-chips" role="group" aria-label="Фильтр шаблонов">' +
      groupChips +
      '</div>' +
      '<div class="template-list" id="template-list">' +
      templateItemsHtml(CARD_TEMPLATES) +
      '</div>' +
      '<div class="modal-actions single"><button type="button" class="btn btn-ghost" data-modal-action="pick-template" data-key="blank">Пустая карта</button></div>';
    openModal(html, { modalClass: 'modal-picker' });
  }

  function openEditModal(id, opts) {
    const existing = id ? getCard(id) : null;
    if (id && !existing) return;
    const card = existing || newCardDefaults(opts && opts.owner);
    if (!existing && opts && opts.template) {
      Object.assign(card, JSON.parse(JSON.stringify(opts.template)));
    }
    state.editId = id || null;
    state.editOpts = opts || {};

    const ownerOptions = ownersList()
      .map(function (owner) {
        const key = owner.key;
        const label = owner.label || key;
        return (
          '<option value="' +
          esc(key) +
          '"' +
          (card.owner === key ? ' selected' : '') +
          '>' +
          esc(label) +
          '</option>'
        );
      })
      .join('');

    const typeOptions = TYPE_OPTIONS.map(function (o) {
      return (
        '<option value="' +
        o.value +
        '"' +
        (card.type === o.value ? ' selected' : '') +
        '>' +
        esc(o.label) +
        '</option>'
      );
    }).join('');

    const title = id ? 'Редактировать карту' : 'Новая карта';
    const submitLabel = id ? '💾 Сохранить' : '➕ Добавить';
    const deleteBtn = id
      ? '<button type="button" class="btn btn-danger" data-modal-action="delete-card" data-id="' +
        id +
        '">🗑 Удалить карту</button>'
      : '';

    const html =
      '<div class="modal-header"><div class="modal-title">' +
      title +
      '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<form id="card-form" class="modal-form" data-id="' +
      (id || '') +
      '">' +
      '<div class="field"><label>Название</label><input name="name" type="text" maxlength="120" required placeholder="например Альфа-Банк *0000" value="' +
      esc(card.name || '') +
      '"></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Владелец</label><select name="owner">' +
      ownerOptions +
      '</select></div>' +
      '<div class="field"><label>Долг, ₽</label><input name="debt" type="number" step="0.01" inputmode="decimal" placeholder="0" value="' +
      (card.debt === '' || card.debt == null ? '' : esc(card.debt)) +
      '"></div>' +
      '</div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Кредитный лимит, ₽ (опц.)</label><input name="credit_limit" type="number" step="0.01" inputmode="decimal" placeholder="например 250000" value="' +
      (Number(card.credit_limit) > 0 ? esc(card.credit_limit) : '') +
      '"></div>' +
      '<div class="field"><label>Дни напоминаний</label><input name="reminder_days" type="text" placeholder="3,2,1,0" value="' +
      esc(
        Array.isArray(card.reminder_days) && card.reminder_days.length
          ? card.reminder_days.join(',')
          : '',
      ) +
      '"></div>' +
      '</div>' +
      '<div class="field-hint">Дни напоминаний через запятую (например 3,2,1,0 или 1,0). Пусто — по умолчанию: обычные 3,2,1,0, Сплит 2,1,0, Кубышка 1,0.</div>' +
      '<div class="field"><label>Тип правила</label><select id="card-type" name="type">' +
      typeOptions +
      '</select></div>' +
      '<div id="type-fields">' +
      renderTypeFields(card.type, card, state.editOpts) +
      '</div>' +
      renderCashAllowanceFields(card) +
      renderGracePenaltyFields(card) +
      '<div class="field"><label>Заметка (опционально)</label><input name="note" type="text" maxlength="300" value="' +
      esc(card.note || '') +
      '"></div>' +
      deleteBtn +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-primary">' +
      submitLabel +
      '</button></div>' +
      '</form>';
    openModal(html);
    if (opts && opts.quickKubyshka) {
      const dueInput = modalRoot.querySelector('input[name="due_date"]');
      if (dueInput && !dueInput.value) {
        dueInput.value = addDaysClient(todayStr(), Number(card.default_days) || 6);
      }
    }
    if (opts && opts.focusField) {
      const field = modalRoot.querySelector('[name="' + opts.focusField + '"]');
      if (field) {
        field.focus();
        try {
          field.select && field.select();
          field.scrollIntoView({ block: 'center', behavior: 'smooth' });
        } catch (err) {
          debugLog('openEditModal', err);
        }
      }
    }
  }

  function collectLimitRows(form) {
    const rows = form.querySelectorAll('.dated-rows[data-kind="limit"] .dated-row');
    const result = [];
    Array.prototype.forEach.call(rows, function (row) {
      const dayEl = row.querySelector('input[name="limit_day"]');
      const amountEl = row.querySelector('input[name="limit_amount"]');
      const day = Number(dayEl ? dayEl.value : '');
      if (!Number.isInteger(day) || day < 1 || day > 31) return;
      const rawAmount = amountEl ? amountEl.value.trim() : '';
      let amount = null;
      if (rawAmount !== '') {
        const parsed = parseDecimal(rawAmount);
        if (Number.isFinite(parsed) && parsed > 0) amount = round2(parsed);
      }
      result.push({ day: day, amount: amount });
    });
    return result;
  }

  function collectDatedRows(form, kind) {
    const rows = form.querySelectorAll('.dated-rows[data-kind="' + kind + '"] .dated-row');
    const result = [];
    Array.prototype.forEach.call(rows, function (row) {
      const dateEl = row.querySelector('input[name="' + kind + '_date"]');
      const amountEl = row.querySelector('input[name="' + kind + '_amount"]');
      const date = dateEl ? dateEl.value.trim() : '';
      const amount = amountEl ? parseDecimal(amountEl.value) : NaN;
      if (date && Number.isFinite(amount) && amount > 0) {
        result.push({ date: date, amount: round2(amount) });
      }
    });
    return result;
  }

  async function submitPayForm(form) {
    if (state.busy) return;
    const id = Number(form.dataset.id);
    const fd = new FormData(form);
    const mode = fd.get('mode') === 'partial' ? 'partial' : 'full';
    const payload = { id: id, mode: mode };
    if (mode === 'partial') {
      const amount = parseDecimal(fd.get('amount'));
      if (!Number.isFinite(amount) || amount <= 0) {
        toast('Укажите сумму частичного платежа', 'error');
        return;
      }
      payload.amount = round2(amount);
    }
    const nextDate = String(fd.get('next_date') || '').trim();
    if (nextDate) payload.next_date = nextDate;
    const targetDate = String(fd.get('target_date') || '').trim();
    if (targetDate) payload.target_date = targetDate;
    const accountRaw = String(fd.get('account_id') || '').trim();
    if (accountRaw) {
      const accountId = Number(accountRaw);
      if (!Number.isInteger(accountId) || accountId <= 0) {
        toast('Некорректный счёт списания', 'error');
        return;
      }
      payload.account_id = accountId;
    }

    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('payCard', payload);
      closeModal();
      haptic('success');
      toast(
        mode === 'full'
          ? '✅ Погашено полностью: ' + fmtMoney(res.paid)
          : '✅ Частичный платёж: ' + fmtMoney(res.paid),
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function submitCardForm(form) {
    if (state.busy) return;
    const id = form.dataset.id ? Number(form.dataset.id) : null;
    const fd = new FormData(form);
    const type = String(fd.get('type') || '');
    const rawDebt = String(fd.get('debt') == null ? '' : fd.get('debt')).trim();
    const debt = rawDebt === '' ? 0 : parseDecimal(rawDebt);
    if (!Number.isFinite(debt) || debt < 0) {
      toast('Некорректная сумма долга', 'error');
      return;
    }
    const rawLimit = String(fd.get('credit_limit') == null ? '' : fd.get('credit_limit')).trim();
    let creditLimit = 0;
    if (rawLimit !== '') {
      creditLimit = parseDecimal(rawLimit);
      if (!Number.isFinite(creditLimit) || creditLimit < 0) {
        toast('Некорректный кредитный лимит', 'error');
        return;
      }
      creditLimit = round2(creditLimit);
    }
    const payload = {
      name: String(fd.get('name') || '').trim(),
      owner: String(fd.get('owner') || (ownersList()[0] && ownersList()[0].key) || 'me'),
      type: type,
      credit_limit: creditLimit,
      reminder_days: String(fd.get('reminder_days') || '').trim(),
      note: String(fd.get('note') || '').trim(),
      interest_rate_purchase: String(fd.get('interest_rate_purchase') || '').trim(),
      grace_type: String(fd.get('grace_type') || 'unfair').trim(),
      is_frozen: fd.has('is_frozen'),
      grace_extension_days: String(fd.get('grace_extension_days') || '').trim(),
      grace_extension_cost: String(fd.get('grace_extension_cost') || '').trim(),
    };
    if (
      rawDebt !== '' ||
      (type !== 'tranche_grace' &&
        type !== 'tranche_monthly' &&
        type !== 'installment_schedule')
    ) {
      payload.debt = round2(debt);
    }
    if (id) payload.id = id;

    if (type === 'fixed_cycle') {
      payload.statement_day = Number(fd.get('statement_day'));
      payload.due_day = Number(fd.get('due_day'));
      const nextDue = String(fd.get('next_due_date') || '').trim();
      if (nextDue) payload.next_due_date = nextDue;
      const stRaw = String(fd.get('statement_amount') || '').trim();
      const curRaw = String(fd.get('current_amount') || '').trim();
      let stVal = stRaw === '' ? 0 : parseDecimal(stRaw);
      let curVal = curRaw === '' ? 0 : parseDecimal(curRaw);
      if (
        stRaw === '' &&
        rawDebt !== '' &&
        (curRaw === '' || curVal === 0)
      ) {
        // Пользователь заполнил только верхнее поле «Долг» — считаем его суммой выписки.
        stVal = debt;
        curVal = 0;
      }
      if (
        !Number.isFinite(stVal) ||
        stVal < 0 ||
        !Number.isFinite(curVal) ||
        curVal < 0
      ) {
        toast('Некорректная сумма выписки или текущего долга', 'error');
        return;
      }
      payload.statement_amount = round2(stVal);
      payload.current_amount = round2(curVal);
      payload.debt = round2(stVal + curVal);
      payload.limit_reminders = collectLimitRows(form);
      payload.grace_cycles = String(fd.get('grace_cycles') || '1').trim();
      payload.extra_days = String(fd.get('extra_days') || '0').trim();
      payload.grace_calendar_months = String(fd.get('grace_calendar_months') || '0').trim();
      payload.min_payment_percent = String(fd.get('min_payment_percent') || '').trim();
      payload.min_payment_reminder_day = String(fd.get('min_payment_reminder_day') || '').trim();
    } else if (isEndOfMonthCardType(type)) {
      payload.offset_days = Number(fd.get('offset_days'));
      const dueVal = String(fd.get('due_date') || '').trim();
      const orig = id ? getCard(id) : null;
      if (dueVal && (!orig || dueVal !== orig.due_date)) payload.due_date = dueVal;
    } else if (type === 'floating_grace') {
      payload.grace_days = Number(fd.get('grace_days'));
      payload.due_date = String(fd.get('due_date') || '').trim();
      payload.grace_start_day = String(fd.get('grace_start_day') || '').trim();
      payload.min_payment_day = String(fd.get('min_payment_day') || '').trim();
      payload.min_payment_percent = String(fd.get('min_payment_percent') || '').trim();
      payload.min_payment_min = String(fd.get('min_payment_min') || '').trim();
      const spend = String(fd.get('spend_date') || '').trim();
      if (spend) payload.spend_date = spend;
    } else if (isTrancheCardType(type)) {
      payload.min_payment_reminder_day = Number(fd.get('min_payment_reminder_day'));
      payload.min_payment_percent = String(fd.get('min_payment_percent') || '5').trim();
      payload.min_payment_min = String(fd.get('min_payment_min') || '').trim();
      payload.tranches = collectDatedRows(form, 'tranches');
      if (type === 'tranche_monthly') {
        payload.spend_window_months = String(fd.get('spend_window_months') ?? '0').trim() || '0';
        payload.repay_months = String(fd.get('repay_months') ?? '0').trim() || '0';
        payload.spend_window_days = String(fd.get('spend_window_days') ?? '0').trim() || '0';
        payload.repay_days = String(fd.get('repay_days') ?? '0').trim() || '0';
        payload.calendar_months = Boolean(fd.get('calendar_months'));
      }
    } else if (type === 'kubyshka') {
      payload.default_days = Number(fd.get('default_days'));
      payload.due_date = String(fd.get('due_date') || '').trim();
    } else if (type === 'installment_schedule') {
      payload.schedule = collectDatedRows(form, 'schedule');
      const offRaw = String(fd.get('off_schedule_amount') || '').trim();
      payload.off_schedule_amount = offRaw === '' ? '' : round2(parseDecimal(offRaw));
      payload.off_schedule_note = String(fd.get('off_schedule_note') || '').trim();
      const interval = String(fd.get('installment_interval') || '').trim();
      if (interval) {
        payload.installment_rule = {
          interval: interval,
          count: Number(fd.get('installment_count') || 6),
          first_payment_percent: Number(fd.get('installment_first_percent') || 0),
          start_date: String(fd.get('installment_start_date') || '').trim(),
          due_offset_days: Number(fd.get('installment_due_offset_days') || 0),
        };
      } else {
        payload.installment_rule = null;
      }
    }

    if (fd.has('cash_monthly_limit')) {
      const cashFirstRaw = String(fd.get('cash_first_month_limit') || '').trim();
      payload.cash_allowance = {
        monthly_limit: String(fd.get('cash_monthly_limit') || '').trim() || '0',
        reset_type: String(fd.get('cash_reset_type') || 'calendar').trim(),
        allowed_channels: String(fd.get('cash_allowed_channels') || 'both').trim(),
        first_month_limit: cashFirstRaw === '' ? null : cashFirstRaw,
      };
    }

    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveCard', payload);
      closeModal();
      haptic('success');
      toast(id ? '✅ Карта обновлена' : '✅ Карта добавлена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function submitQuickEditForm(form) {
    if (state.busy) return;
    const id = Number(form.dataset.id);
    const fd = new FormData(form);
    const rawDebt = String(fd.get('debt') == null ? '' : fd.get('debt')).trim();
    const debt = rawDebt === '' ? 0 : parseDecimal(rawDebt);
    if (!Number.isFinite(debt) || debt < 0) {
      toast('Некорректная сумма долга', 'error');
      return;
    }
    const dueDate = String(fd.get('due_date') || '').trim();
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('quickEdit', {
        id: id,
        debt: round2(debt),
        due_date: dueDate,
      });
      closeModal();
      haptic('success');
      toast('✅ Долг и дата обновлены');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function submitSpendForm(form) {
    if (state.busy) return;
    const id = Number(form.dataset.id);
    const fd = new FormData(form);
    const amount = parseDecimal(fd.get('amount'));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('Укажите сумму траты больше нуля', 'error');
      return;
    }
    const payload = {
      id: id,
      amount: round2(amount),
      category: String(fd.get('category') || 'Прочее').trim() || 'Прочее',
    };
    const spendDate = String(fd.get('spend_date') || '').trim();
    if (spendDate) payload.spend_date = spendDate;
    const trancheDate = String(fd.get('tranche_date') || '').trim();
    if (trancheDate) payload.tranche_date = trancheDate;
    const operationType = String(fd.get('operation_type') || 'purchase').trim();
    if (operationType) payload.operation_type = operationType;
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('addSpending', payload);
      closeModal();
      haptic(res && res.cash_allowance_exceeded ? 'warning' : 'success');
      const baseMsg =
        '➕ Долг увеличен на ' + fmtMoney(res.amount) + ' · новый долг ' + fmtMoney(res.card.debt);
      if (res && res.cash_allowance_exceeded) {
        toast(
          '⚠️ ' +
            baseMsg +
            ' · бесплатный лимит вывода в грейс превышен (осталось ' +
            fmtMoney(res.cash_allowance_remaining || 0) +
            ')',
          'error',
        );
      } else {
        toast(baseMsg);
      }
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function reconcileSplitAction(id, action, btn) {
    if (state.busy) return;
    if (
      action === 'distribute' &&
      !window.confirm('Распределить разницу по будущим платежам графика?')
    ) {
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('reconcileSplit', { id: id, action: action });
      haptic('success');
      toast(
        action === 'distribute'
          ? '🔀 Разница распределена по графику'
          : '💼 Разница выделена как «вне графика»',
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function handleDeleteCard(id) {
    const card = getCard(id);
    if (!card) return;
    if (!window.confirm('Удалить карту «' + card.name + '»? Это действие нельзя отменить.')) {
      return;
    }
    if (state.busy) return;
    state.busy = true;
    try {
      await callEndpoint('deleteCard', { id: Number(id) });
      closeModal();
      haptic('success');
      toast('🗑 Карта удалена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  async function quickKubyshka(id) {
    const card = getCard(id);
    if (!card || state.busy) return;
    state.busy = true;
    try {
      await callEndpoint('saveCard', {
        id: Number(id),
        action: 'start_kubyshka',
        default_days: Number(card.default_days) || 6,
      });
      haptic('success');
      toast('🏦 Кубышка взята на ' + (Number(card.default_days) || 6) + ' дн.');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  async function saveSavings(btn) {
    if (state.busy) return;
    const rateEl = document.getElementById('savings-rate');
    const overrideEl = document.getElementById('savings-override');
    const rate = parseDecimal(rateEl ? rateEl.value : '');
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      toast('Ставка должна быть от 0 до 100%', 'error');
      return;
    }
    const overrideRaw = overrideEl ? overrideEl.value.trim() : '';
    let savingsOverride = null;
    if (overrideRaw !== '') {
      const val = parseDecimal(overrideRaw);
      if (!Number.isFinite(val) || val < 0) {
        toast('Некорректная сумма на счёте', 'error');
        return;
      }
      savingsOverride = round2(val);
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', {
        rate: rate,
        savings_override: savingsOverride,
      });
      haptic('success');
      toast('💾 Ставка сохранена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  function openBackupExportModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">💾 Экспорт бэкапа</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="error-box">JSON-файл содержит все карты, суммы и историю <b>в открытом виде</b>. Не пересылайте его в мессенджерах и не храните в облаке без защиты. Для хранения и переноса лучше скачать зашифрованный сейф.</div>' +
      '<div class="field-hint">Зашифрованный файл <b>.enc</b> — это конверт <b>cardminder-vault-v1</b>; для его открытия понадобится ваша парольная фраза.</div>' +
      '<button type="button" class="btn btn-primary" data-modal-action="export-backup-encrypted">🔐 Скачать зашифрованный сейф (.enc)</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="share-backup-encrypted">📤 Сохранить в Файлы / iCloud (.enc)</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="export-backup-json">📄 Скачать JSON (не зашифрован)</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="share-backup-json">📤 Сохранить в Файлы / iCloud</button>' +
      '<div class="field-hint">На iPhone кнопка «Сохранить в Файлы / iCloud» открывает системное меню «Поделиться»: выберите «Сохранить в Файлы» → iCloud Drive. Если меню недоступно, файл скачается обычным способом.</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button></div>';
    openModal(html);
  }

  async function exportJsonBackupStandalone(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('exportBackupFile', {});
      const saved = await deliverFile(
        res.filename || 'cardminder-backup.json',
        res.mime || 'application/json',
        res.content || '',
      );
      if (saved.cancelled) return;
      if (saved.fallback) {
        openFileShareModal(
          saved.filename || res.filename || 'cardminder-backup.json',
          saved.mime || res.mime || 'application/json',
          saved.content || res.content || '',
          'Файл бэкапа готов. Нажмите «Скачать / открыть» или «Поделиться», чтобы сохранить JSON.',
        );
        return;
      }
      if (!saved.saved) throw new Error(saved.message || 'Не удалось сохранить файл');
      haptic('success');
      toast(
        (saved.shared ? '📤 Бэкап передан: ' : '💾 Бэкап сохранён: ') +
          (res.filename || 'cardminder-backup.json') +
          ' (' +
          (res.cards != null ? res.cards : 15) +
          ' карт)',
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function shareJsonBackup(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('exportBackupFile', {});
      const filename = res.filename || 'cardminder-backup.json';
      const result = await shareBackupFile(filename, res.content || '');
      if (result.cancelled) return;
      if (!result.shared && !result.downloaded) {
        throw new Error(result.message || 'Не удалось сохранить файл');
      }
      haptic('success');
      toast(
        (result.shared ? '📤 Бэкап передан в «Файлы» / iCloud: ' : '💾 Бэкап сохранён: ') +
          filename +
          ' (' +
          (res.cards != null ? res.cards : 15) +
          ' карт)',
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function shareEncryptedBackup(btn) {
    if (state.busy) return;
    if (
      !vaultSupport() ||
      typeof window.CardMinderBackend.vault.exportEncrypted !== 'function'
    ) {
      toast('⚠️ Зашифрованный экспорт недоступен', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await window.CardMinderBackend.vault.exportEncrypted();
      const filename = res.filename || 'cardminder-vault.enc';
      const result = await shareBackupFile(filename, res.content || '');
      if (result.cancelled) return;
      if (!result.shared && !result.downloaded) {
        throw new Error(result.message || 'Не удалось сохранить файл');
      }
      haptic('success');
      toast(
        (result.shared
          ? '📤 Зашифрованный сейф передан в «Файлы» / iCloud: '
          : '🔐 Зашифрованный сейф сохранён: ') + filename,
      );
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function downloadEncryptedBackup(btn) {
    if (state.busy) return;
    if (
      !vaultSupport() ||
      typeof window.CardMinderBackend.vault.exportEncrypted !== 'function'
    ) {
      toast('⚠️ Зашифрованный экспорт недоступен', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await window.CardMinderBackend.vault.exportEncrypted();
      const saved = await deliverFile(
        res.filename || 'cardminder-vault.enc',
        res.mime || 'application/octet-stream',
        res.content || '',
      );
      if (saved.cancelled) return;
      if (saved.fallback) {
        openFileShareModal(
          saved.filename || res.filename || 'cardminder-vault.enc',
          saved.mime || res.mime || 'application/octet-stream',
          saved.content || res.content || '',
          'Зашифрованный сейф готов. Нажмите «Скачать / открыть» или «Поделиться».',
        );
        return;
      }
      if (!saved.saved) throw new Error(saved.message || 'Не удалось сохранить файл');
      haptic('success');
      toast(
        (saved.shared ? '🔐 Зашифрованный сейф передан: ' : '🔐 Зашифрованный сейф сохранён: ') +
          (res.filename || 'cardminder-vault.enc'),
      );
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function downloadBackup(btn) {
    if (state.busy) return;
    if (APP_MODE === 'local' && vaultSupport()) {
      openBackupExportModal();
      return;
    }
    if (APP_MODE === 'local') {
      await exportJsonBackupStandalone(btn);
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const data = await callEndpoint('exportData', {});
      haptic('success');
      toast(
        '📤 Бэкап отправлен в чат с ботом (' +
          (data.cards != null ? data.cards : 15) +
          ' карт)',
      );
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function exportIcs(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    const scope = normalizeIcsScope(btn && btn.dataset ? btn.dataset.scope : 'all');
    const scopeLabel =
      scope === 'cards'
        ? 'карты'
        : scope === 'subscriptions'
          ? 'подписки'
          : 'все уведомления';
    const payload = { horizon: state.timelineHorizon, scope: scope };
    try {
      if (APP_MODE === 'local') {
        const res = await callEndpoint('exportIcsFile', payload);
        const defaultFilename =
          'cardminder-' +
          (scope === 'all' ? 'notifications' : scope) +
          '-' +
          state.timelineHorizon +
          'd.ics';
        const saved = await deliverFile(
          res.filename || defaultFilename,
          res.mime || 'text/calendar',
          res.content || '',
          { iosCalendar: true, allowShare: false },
        );
        if (saved.cancelled) return;
        if (saved.calendarOpened) {
          haptic('success');
          toast('📅 Открываем добавление в Календарь…');
          return;
        }
        if (saved.fallback) {
          openFileShareModal(
            saved.filename || res.filename || defaultFilename,
            saved.mime || res.mime || 'text/calendar',
            saved.content || res.content || '',
            'Файл .ics готов. Нажмите «Скачать / открыть» или «Поделиться» и выберите «Календарь» / «Файлы».',
          );
          return;
        }
        if (!saved.saved) throw new Error(saved.message || 'Не удалось сохранить файл');
        haptic('success');
        toast(
          (saved.shared ? '📅 .ics передан (' : '📅 .ics сохранён (') +
            scopeLabel +
            ' · ' +
            (res.events != null ? res.events : 0) +
            ' событий на ' +
            (res.horizon || state.timelineHorizon) +
            ' дн.)',
        );
      } else {
        const res = await callEndpoint('exportIcs', payload);
        haptic('success');
        toast(
          '📅 .ics отправлен в чат (' +
            scopeLabel +
            ' · ' +
            (res.events != null ? res.events : 0) +
            ' событий на ' +
            (res.horizon || state.timelineHorizon) +
            ' дн.)',
        );
      }
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function saveNotifySettings(btn) {
    if (state.busy) return;
    const hourEl = document.getElementById('notify-hour');
    const reportEl = document.getElementById('notify-report');
    const hour = hourEl ? Number(hourEl.value) : 10;
    const reportEnabled = reportEl ? Boolean(reportEl.checked) : true;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', {
        notification_hour_msk: hour,
        report_enabled: reportEnabled,
      });
      haptic('success');
      toast('💾 Настройки уведомлений сохранены');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function sendTest(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('testNotify', {});
      haptic('success');
      toast(
        APP_MODE === 'local'
          ? '🔔 Тестовое уведомление показано'
          : '🔔 Тестовое уведомление отправлено',
      );
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  /* ---------------- События ---------------- */

  function handleViewClick(e) {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'refresh') {
      refresh();
    } else if (action === 'add-transaction') {
      openTransactionModal();
    } else if (action === 'edit-transaction') {
      const tx = findTransactionById(btn.dataset.id, btn.dataset.month || '');
      if (tx) openTransactionModal(tx);
      else toast('Операция не найдена', 'error');
    } else if (action === 'delete-transaction') {
      deleteTransactionAction(btn.dataset.id, btn.dataset.month || '');
    } else if (action === 'shift-money-month') {
      shiftMoneyMonth(btn.dataset.target || 'operations', Number(btn.dataset.delta) || 0);
    } else if (action === 'add-account') {
      openAccountModal(null);
    } else if (action === 'edit-account') {
      openAccountModal(Number(btn.dataset.id));
    } else if (action === 'delete-account') {
      deleteAccountAction(Number(btn.dataset.id));
    } else if (action === 'open-receipt') {
      openReceiptModalById(btn.dataset.id, btn.dataset.month || '');
    } else if (action === 'save-receipt-token') {
      saveReceiptTokenAction(btn);
    } else if (action === 'clear-receipt-token') {
      clearReceiptTokenAction(btn);
    } else if (action === 'set-sync-mode') {
      setSyncBackupMode(btn.dataset.mode || 'telegram', btn);
    } else if (action === 'open-yandex-token-link') {
      openYandexTokenLink();
    } else if (action === 'save-yandex-backup-token') {
      saveYandexBackupTokenAction(btn);
    } else if (action === 'clear-yandex-backup-token') {
      clearYandexBackupTokenAction(btn);
    } else if (action === 'sync-yandex-backup-now') {
      syncYandexBackupNowAction(btn);
    } else if (action === 'set-owner') {
      state.ownerFilter = btn.dataset.owner || 'all';
      try {
        localStorage.setItem('cardminder_owner_filter', state.ownerFilter);
      } catch (err) {
        debugLog('handleViewClick', err);
      }
      haptic('selection');
      render();
    } else if (action === 'set-horizon') {
      state.timelineHorizon = Number(btn.dataset.days) || 90;
      haptic('selection');
      render();
    } else if (action === 'set-theme') {
      setThemePreference(btn.dataset.themeValue);
    } else if (action === 'export-ics') {
      exportIcs(btn);
    } else if (action === 'save-notify-settings') {
      saveNotifySettings(btn);
    } else if (action === 'undo-payment') {
      undoLastPayment(btn.dataset.historyId, btn);
    } else if (action === 'add-spend') {
      openSpendModal(Number(btn.dataset.id));
    } else if (action === 'quick-edit') {
      openQuickEditModal(Number(btn.dataset.id));
    } else if (action === 'set-payments-view') {
      state.paymentsView = normalizePaymentsView(btn.dataset.view);
      try {
        localStorage.setItem(PAYMENTS_VIEW_STORAGE_KEY, state.paymentsView);
      } catch (err) {
        debugLog('handleViewClick', err);
      }
      haptic('selection');
      render();
      if (viewEl) viewEl.scrollTop = 0;
    } else if (action === 'toggle-urgent') {
      state.urgentOnly = !state.urgentOnly;
      haptic('selection');
      render();
    } else if (action === 'show-onboarding') {
      openOnboardingModal();
    } else if (action === 'check-owner-cloud-access') {
      checkOwnerCloudAccess(btn);
    } else if (action === 'open-donate') {
      openDonateLink();
    } else if (action === 'split-distribute') {
      reconcileSplitAction(Number(btn.dataset.id), 'distribute', btn);
    } else if (action === 'split-separate') {
      reconcileSplitAction(Number(btn.dataset.id), 'separate', btn);
    } else if (action === 'pay') {
      openPayModal(Number(btn.dataset.id));
    } else if (action === 'edit-card') {
      openEditModal(Number(btn.dataset.id));
    } else if (action === 'edit-grace') {
      openEditModal(Number(btn.dataset.id), { focusField: 'grace_days' });
    } else if (action === 'add-card') {
      openTemplatePickerModal();
    } else if (action === 'add-subscription') {
      openSubscriptionPickerModal();
    } else if (action === 'open-payment-picker') {
      openPaymentPickerModal();
    } else if (action === 'edit-subscription') {
      openSubscriptionEditModal(Number(btn.dataset.id));
    } else if (action === 'advance-subscription') {
      advanceSubscriptionAction(Number(btn.dataset.id), btn);
    } else if (action === 'toggle-subscription-paused') {
      toggleSubscriptionPaused(Number(btn.dataset.id), btn);
    } else if (action === 'delete-subscription') {
      deleteSubscriptionAction(Number(btn.dataset.id));
    } else if (action === 'kubyshka-quick') {
      quickKubyshka(Number(btn.dataset.id));
    } else if (action === 'save-savings') {
      saveSavings(btn);
    } else if (action === 'download-backup') {
      downloadBackup(btn);
    } else if (action === 'pick-import') {
      importInput.click();
    } else if (action === 'send-test') {
      sendTest(btn);
    } else if (action === 'tg-notify-test') {
      sendTelegramTest(btn);
    } else if (action === 'vault-create') {
      createVaultFromUi(btn);
    } else if (action === 'vault-new-device-restore') {
      state.newDeviceRestore = null;
      openNewDeviceRestoreModal('');
    } else if (action === 'vault-unlock') {
      unlockVaultFromUi(btn);
    } else if (action === 'vault-forgot') {
      showVaultRecoveryScreen('info');
    } else if (action === 'vault-reset-confirm') {
      showVaultRecoveryScreen('confirm');
    } else if (action === 'vault-back-unlock') {
      openVaultGate();
    } else if (action === 'vault-reset-do') {
      resetVaultFromUi(btn);
    } else if (action === 'vault-device-unlock') {
      vaultUnlockWithDeviceFromUi(btn);
    } else if (action === 'enable-device-unlock') {
      enableDeviceUnlockFromUi(btn);
    } else if (action === 'disable-device-unlock') {
      disableDeviceUnlockFromUi(btn);
    } else if (action === 'vault-reload') {
      window.location.reload();
    } else if (action === 'change-passphrase') {
      openChangePassModal();
    } else if (action === 'lock-vault') {
      lockVaultNow();
    } else if (action === 'logout-cardminder') {
      openLogoutCardMinderModal();
    } else if (action === 'open-owners-editor') {
      openOwnersEditorModal();
    } else if (action === 'yandex-oauth') {
      startYandexOAuth();
    } else if (action === 'yandex-token-modal') {
      openYandexTokenModal();
    } else if (action === 'yandex-sync-now') {
      runYandexSync({});
    } else if (action === 'yandex-backups') {
      openYandexBackupsModal();
    } else if (action === 'yandex-logout') {
      logoutYandexFromUi(btn);
    } else if (action === 'google-oauth') {
      startGoogleOAuth();
    } else if (action === 'google-manual-modal') {
      openGoogleTokenModal('', '');
    } else if (action === 'google-backup') {
      runGoogleBackup(btn);
    } else if (action === 'google-backups') {
      openGoogleBackupsModal();
    } else if (action === 'google-logout') {
      clearGoogleDriveFromUi(btn);
    }
  }

  function handleModalClick(e) {
    const el = e.target.closest('[data-modal-action]');
    if (!el) return;
    const action = el.dataset.modalAction;
    if (action === 'backdrop') {
      if (e.target === el) closeModal();
    } else if (action === 'close') {
      closeModal();
    } else if (action === 'open-secondary') {
      const tab = el.dataset.tab || '';
      if (tab === 'backup' && isAppLockedOrEmpty()) {
        openSafeSettingsModal();
        return;
      }
      closeModal();
      if (tab) switchTab(tab);
    } else if (action === 'menu-help') {
      closeModal();
      openHelpModal();
    } else if (action === 'local-reset-open') {
      openLocalResetConfirmModal();
    } else if (action === 'local-reset-do') {
      performLocalReset(el);
    } else if (action === 'check-owner-cloud-access') {
      checkOwnerCloudAccess(el);
    } else if (action === 'receipt-scan-camera') {
      openReceiptScanner();
    } else if (action === 'receipt-pick-file') {
      pickReceiptImageFile();
    } else if (action === 'receipt-paste-clipboard') {
      pasteReceiptQrFromClipboard();
    } else if (action === 'receipt-parse-paste') {
      const input = modalRoot.querySelector('#receipt-qr-text');
      handleScannedQrText(input ? input.value : '', false);
    } else if (action === 'receipt-scan-stop') {
      stopReceiptScanner();
      setScannerStatus('Сканирование остановлено. Вставьте строку QR или выберите фото.');
    } else if (action === 'receipt-clear') {
      stopReceiptScanner();
      state.pendingReceipt = null;
      state.receiptDetailsLoading = false;
      state.receiptDetailsError = '';
      renderPendingReceiptPreview();
      haptic('selection');
    } else if (action === 'receipt-load-details') {
      loadReceiptDetailsForTransaction(el.dataset.id || '', el.dataset.month || '');
    } else if (action === 'receipt-upload-photo') {
      pickReceiptPhotoFile(el.dataset.id || '', el.dataset.month || '');
    } else if (action === 'receipt-show-photo') {
      showReceiptPhotoAction(el.dataset.path || '');
    } else if (action === 'cash-limit-chip') {
      const presetValue = Number(el.dataset.amount) || 0;
      const limitInput = modalRoot.querySelector('input[name="cash_monthly_limit"]');
      if (limitInput) limitInput.value = presetValue > 0 ? String(presetValue) : '';
      const limitChips = modalRoot.querySelectorAll('.cash-limit-chip');
      Array.prototype.forEach.call(limitChips, function (chip) {
        const active = Number(chip.dataset.amount) === presetValue;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      haptic('selection');
    } else if (action === 'sub-currency-chip') {
      const currency = normalizeCurrency(el.dataset.currency);
      const currencyInput = modalRoot.querySelector('#subscription-form input[name="currency"]');
      if (currencyInput) currencyInput.value = currency;
      const currencyChips = modalRoot.querySelectorAll('.currency-chip');
      Array.prototype.forEach.call(currencyChips, function (chip) {
        const active = normalizeCurrency(chip.dataset.currency) === currency;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      haptic('selection');
    } else if (action === 'close-onboarding') {
      markOnboardingSeen();
      closeModal();
    } else if (action === 'pick-subscription-template') {
      const key = el.dataset.key;
      if (key === 'custom') {
        openSubscriptionEditModal(null, {});
      } else {
        const tpl = SUBSCRIPTION_TEMPLATES.find(function (t) {
          return t.key === key;
        }) || null;
        openSubscriptionEditModal(null, tpl ? { template: tpl } : {});
      }
    } else if (action === 'clear-subscription-search') {
      state.subscriptionQuery = '';
      const input = modalRoot.querySelector('#subscription-search');
      if (input) {
        input.value = '';
        input.focus();
      }
      renderSubscriptionTemplateList();
      haptic('selection');
    } else if (action === 'reset-subscription-search') {
      state.subscriptionQuery = '';
      const input = modalRoot.querySelector('#subscription-search');
      if (input) input.value = '';
      renderSubscriptionTemplateList();
      haptic('selection');
    } else if (action === 'sub-trial-1m' || action === 'sub-trial-3m') {
      const form = modalRoot.querySelector('#subscription-form');
      if (!form) return;
      const check = modalRoot.querySelector('#subscription-is-trial');
      if (check) check.checked = true;
      const dateInput = modalRoot.querySelector('input[name="next_date"]');
      if (dateInput) {
        dateInput.value = addMonthsClampedClient(todayStr(), action === 'sub-trial-3m' ? 3 : 1);
      }
      haptic('selection');
    } else if (action === 'sub-trial-custom') {
      const check = modalRoot.querySelector('#subscription-is-trial');
      if (check) check.checked = true;
      const dateInput = modalRoot.querySelector('input[name="next_date"]');
      if (dateInput) {
        dateInput.focus();
        try {
          dateInput.showPicker && dateInput.showPicker();
        } catch (err) {
          debugLog('handleModalClick', err);
        }
      }
      haptic('selection');
    } else if (action === 'remove-row') {
      const row = el.closest('.dated-row');
      if (row) row.remove();
    } else if (action === 'add-row') {
      const kind = el.dataset.kind;
      const container = modalRoot.querySelector('.dated-rows[data-kind="' + kind + '"]');
      if (container) {
        container.insertAdjacentHTML(
          'beforeend',
          kind === 'limit' ? limitRowHtml('', '') : datedRowHtml(kind, '', ''),
        );
        haptic('selection');
      }
    } else if (action === 'clear-template-search') {
      state.templateQuery = '';
      const input = modalRoot.querySelector('#template-search');
      if (input) {
        input.value = '';
        input.focus();
      }
      renderTemplateList();
      haptic('selection');
    } else if (action === 'set-template-group') {
      const group = el.dataset.group;
      if (TEMPLATE_GROUPS.some(function (g) { return g.key === group; })) {
        state.templateGroup = group;
        renderTemplateList();
        haptic('selection');
      }
    } else if (action === 'reset-template-filter') {
      state.templateQuery = '';
      state.templateGroup = 'all';
      const input = modalRoot.querySelector('#template-search');
      if (input) input.value = '';
      renderTemplateList();
      haptic('selection');
    } else if (action === 'pick-template') {
      const key = el.dataset.key;
      const tpl = key && key !== 'blank' ? findCardTemplate(key) : null;
      openEditModal(null, tpl ? { template: tpl.card } : {});
    } else if (action === 'kubyshka-6') {
      const dueInput = modalRoot.querySelector('input[name="due_date"]');
      const daysInput = modalRoot.querySelector('input[name="default_days"]');
      const days = Number(daysInput && daysInput.value) || 6;
      if (dueInput) {
        dueInput.value = addDaysClient(todayStr(), days);
        haptic('success');
      }
    } else if (action === 'focus-due') {
      const dueInput = modalRoot.querySelector('input[name="due_date"]');
      if (dueInput) {
        dueInput.focus();
        try {
          dueInput.showPicker && dueInput.showPicker();
        } catch (err) {
          debugLog('handleModalClick', err);
        }
      }
    } else if (action === 'sync-schedule-debt') {
      const form = modalRoot.querySelector('#card-form');
      if (!form) return;
      const rows = collectDatedRows(form, 'schedule');
      const sum = round2(
        rows.reduce(function (acc, row) {
          return acc + row.amount;
        }, 0),
      );
      const debtInput = form.querySelector('input[name="debt"]');
      if (debtInput) {
        debtInput.value = String(sum);
        const offInput = form.querySelector('input[name="off_schedule_amount"]');
        if (offInput) offInput.value = '';
        haptic('success');
        toast('Долг по графику: ' + fmtMoney(sum));
      }
    } else if (action === 'distribute-schedule-local') {
      const form = modalRoot.querySelector('#card-form');
      if (!form) return;
      const rows = form.querySelectorAll('.dated-rows[data-kind="schedule"] .dated-row');
      const items = [];
      Array.prototype.forEach.call(rows, function (row) {
        const dateEl = row.querySelector('input[name="schedule_date"]');
        const amountEl = row.querySelector('input[name="schedule_amount"]');
        const amount = amountEl ? parseDecimal(amountEl.value) : NaN;
        if (dateEl && dateEl.value && Number.isFinite(amount) && amount > 0) {
          items.push({ amountEl: amountEl, amount: amount });
        }
      });
      const debtInput = form.querySelector('input[name="debt"]');
      const debtVal = debtInput ? parseDecimal(debtInput.value) : NaN;
      if (!items.length) {
        toast('Добавьте хотя бы одно списание в график', 'error');
        return;
      }
      if (!Number.isFinite(debtVal) || debtVal <= 0) {
        toast('Укажите долг больше нуля', 'error');
        return;
      }
      const sum = items.reduce(function (acc, it) {
        return acc + it.amount;
      }, 0);
      const factor = debtVal / sum;
      let newSum = 0;
      items.forEach(function (it, idx) {
        let val = round2(it.amount * factor);
        if (idx === items.length - 1) val = round2(debtVal - newSum);
        else newSum = round2(newSum + val);
        it.amountEl.value = String(val);
      });
      const offInput = form.querySelector('input[name="off_schedule_amount"]');
      if (offInput) offInput.value = '';
      haptic('success');
      toast('Разница распределена по графику — нажмите «Сохранить»');
    } else if (action === 'confirm-import') {
      runImport();
    } else if (action === 'delete-card') {
      handleDeleteCard(el.dataset.id);
    } else if (action === 'vault-change-submit') {
      changePassFromModal(el);
    } else if (action === 'vault-change-no-old') {
      openSetNewPassModal();
    } else if (action === 'vault-set-new-submit') {
      setNewPassFromModal(el);
    } else if (action === 'add-owner-row') {
      addOwnerRow();
    } else if (action === 'remove-owner-row') {
      removeOwnerRow(el);
    } else if (action === 'save-owners') {
      saveOwnersFromModal(el);
    } else if (action === 'owner-reassign-back') {
      const draft = state.pendingOwnersSave;
      state.pendingOwnersSave = null;
      openOwnersEditorModal(draft, 'Выберите категорию для переноса карт удаляемых владельцев или верните владельца.');
    } else if (action === 'confirm-owner-reassign') {
      confirmOwnerReassign(el);
    } else if (action === 'yandex-token-save') {
      saveYandexTokenFromModal(el);
    } else if (action === 'yandex-token-clear') {
      clearYandexToken(el);
    } else if (action === 'copy-yandex-manual-token') {
      copyYandexManualToken(el);
    } else if (action === 'google-oauth-submit-manual') {
      submitManualGoogleOAuth(el);
    } else if (action === 'google-oauth-reopen') {
      closeModal();
      startGoogleOAuth();
    } else if (action === 'google-restore-file') {
      const fileId = el.dataset.fileId || '';
      closeModal();
      runGoogleRestore(fileId);
    } else if (action === 'google-restore-main') {
      closeModal();
      runGoogleRestore('');
    } else if (action === 'new-device-oauth') {
      try {
        sessionStorage.setItem(NEW_DEVICE_OAUTH_FLAG, '1');
      } catch (err) {
        debugLog('handleModalClick', err);
      }
      startYandexOAuth();
    } else if (action === 'new-device-download') {
      const tokenEl = modalRoot.querySelector('#new-device-token');
      runNewDeviceDownload(tokenEl ? tokenEl.value : '', el);
    } else if (action === 'new-device-restore') {
      runNewDeviceRestore(el);
    } else if (action === 'new-device-cancel') {
      try {
        if (
          window.CardMinderBackend &&
          window.CardMinderBackend.sync &&
          typeof window.CardMinderBackend.sync.cancelNewDevice === 'function'
        ) {
          window.CardMinderBackend.sync.cancelNewDevice();
        }
      } catch (err) {
        debugLog('handleModalClick', err);
      }
      state.newDeviceRestore = null;
      closeModal();
    } else if (action === 'sync-conflict-download') {
      closeModal();
      runYandexSync({ conflictChoice: 'download' });
    } else if (action === 'sync-conflict-upload') {
      closeModal();
      runYandexSync({ conflictChoice: 'upload' });
    } else if (action === 'sync-passphrase-submit') {
      submitSyncPassphrase(el);
    } else if (action === 'logout-cardminder-confirm') {
      performLogoutCardMinder(el);
    } else if (action === 'sync-restore-backup') {
      const path = el.dataset.path || '';
      closeModal();
      if (path) runYandexRestore(path);
    } else if (action === 'export-backup-encrypted') {
      closeModal();
      downloadEncryptedBackup();
    } else if (action === 'export-backup-json') {
      closeModal();
      exportJsonBackupStandalone();
    } else if (action === 'share-backup-encrypted') {
      closeModal();
      shareEncryptedBackup();
    } else if (action === 'share-backup-json') {
      closeModal();
      shareJsonBackup();
    } else if (action === 'share-pending-file') {
      const pending = state.pendingShareFile;
      if (!pending || !pending.file || typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
        toast('⚠️ «Поделиться» недоступно на этом устройстве', 'error');
        return;
      }
      if (el) el.disabled = true;
      navigator
        .share({ files: [pending.file], title: pending.filename })
        .then(function () {
          haptic('success');
          closeModal();
          toast('📤 Файл передан');
        })
        .catch(function (err) {
          if (el) el.disabled = false;
          if (err && err.name === 'AbortError') return;
          toast('⚠️ Не удалось открыть «Поделиться»', 'error');
        });
    } else if (action === 'picker-chip') {
      const add = parseDecimal(el.dataset.amount || '0');
      const cur = parseDecimal(String(state.pickerAmount || '').trim());
      const base = Number.isFinite(cur) && cur > 0 ? cur : 0;
      state.pickerAmount = String(round2(base + (Number.isFinite(add) ? add : 0)));
      const input = modalRoot.querySelector('#picker-amount');
      if (input) input.value = state.pickerAmount;
      haptic('selection');
      renderPaymentPickerResults();
    } else if (action === 'picker-op') {
      const op = el.dataset.op;
      if (op === 'purchase' || op === 'transfer' || op === 'atm') {
        state.pickerOpType = op;
        updatePickerSegmentedUi();
        haptic('selection');
        renderPaymentPickerResults();
      }
    } else if (action === 'select-picker-card') {
      const id = Number(el.dataset.id);
      const rawAmount = String(state.pickerAmount || '').trim();
      const parsedAmount = parseDecimal(rawAmount);
      const amountVal =
        Number.isFinite(parsedAmount) && parsedAmount > 0 ? round2(parsedAmount) : '';
      haptic('selection');
      closeModal();
      openSpendModal(id, { amount: amountVal, operationType: state.pickerOpType });
    }
  }

  function handleModalInput(e) {
    const target = e.target;
    if (target && target.id === 'template-search') {
      state.templateQuery = target.value || '';
      renderTemplateList();
    } else if (target && target.id === 'subscription-search') {
      state.subscriptionQuery = target.value || '';
      renderSubscriptionTemplateList();
    } else if (target && target.id === 'picker-amount') {
      state.pickerAmount = target.value || '';
      renderPaymentPickerResults();
    } else if (target && target.name === 'cash_monthly_limit') {
      const val = Number(String(target.value || '').replace(',', '.'));
      const chips = modalRoot.querySelectorAll('.cash-limit-chip');
      Array.prototype.forEach.call(chips, function (chip) {
        const active = Number(chip.dataset.amount) === val;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
  }

  function handleModalChange(e) {
    const target = e.target;
    if (target && target.name === 'mode') {
      const partial = modalRoot.querySelector('#partial-fields');
      if (partial) partial.classList.toggle('hidden', target.value !== 'partial');
    }
    if (target && target.id === 'card-type') {
      updateTypeFields();
    }
    if (target && target.id === 'subscription-period') {
      updateSubscriptionPeriodFields();
    }
    if (target && target.id === 'tx-type') {
      syncTransactionTypeFields();
    }
    if (target && target.id === 'tx-source') {
      syncTransferDestinationForSource();
    }
    if (target && target.id === 'account-type') {
      const row = modalRoot.querySelector('#account-primary-row');
      if (row) row.classList.toggle('hidden', target.value !== 'savings');
      const check = modalRoot.querySelector('#account-primary');
      if (check && target.value !== 'savings') check.checked = false;
    }
  }

  function handleModalSubmit(e) {
    const form = e.target;
    if (!form || !form.id) return;
    if (form.id === 'pay-form') {
      e.preventDefault();
      submitPayForm(form);
    } else if (form.id === 'spend-form') {
      e.preventDefault();
      submitSpendForm(form);
    } else if (form.id === 'quick-form') {
      e.preventDefault();
      submitQuickEditForm(form);
    } else if (form.id === 'subscription-form') {
      e.preventDefault();
      submitSubscriptionForm(form);
    } else if (form.id === 'card-form') {
      e.preventDefault();
      submitCardForm(form);
    } else if (form.id === 'transaction-form') {
      e.preventDefault();
      submitTransactionForm(form);
    } else if (form.id === 'account-form') {
      e.preventDefault();
      submitAccountForm(form);
    }
  }

  async function init() {
    // Меню ☰ и его модальные действия доступны ещё до загрузки Telegram-скрипта.
    const menuBtn = document.getElementById('menu-btn');
    if (menuBtn) {
      menuBtn.addEventListener('click', function () {
        openSecondaryMenuModal();
      });
    }
    modalRoot.addEventListener('click', handleModalClick);
    const loadedTg = await waitForTelegramScript(2500);
    tg = loadedTg || getTg();
    // Внутри Telegram Mini App (есть валидный initData/WebApp):
    // владелец получает облако tgcloud; остальные — приватный локальный режим
    // (флаг cardminder_tg_local_mode_<userId> запоминается после первого отказа).
    if (isTelegramMiniApp(tg)) {
      APP_MODE = isTelegramLocalModePreferred() ? 'local' : 'telegram';
    } else if (ANDROID_BRIDGE || IS_PWA) {
      APP_MODE = 'local';
    } else {
      APP_MODE = 'telegram';
    }
    initTelegram();
    setupAutoLock();
    window.CardMinderHandleBack = function () {
      if (modalRoot.innerHTML.trim()) {
        closeModal();
        return true;
      }
      if (state.tab !== 'cards') {
        switchTab('cards');
        return true;
      }
      return false;
    };
    document.getElementById('refresh-btn').addEventListener('click', function () {
      refresh();
    });
    tabbarEl.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-tab]');
      if (btn) switchTab(btn.dataset.tab);
    });
    viewEl.addEventListener('click', handleViewClick);
    window.addEventListener('resize', syncPaymentsTopbarHeight);
    if (window.visualViewport && window.visualViewport.addEventListener) {
      window.visualViewport.addEventListener('resize', syncPaymentsTopbarHeight);
    }
    viewEl.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'card-search') {
        const val = e.target.value || '';
        const len = val.length;
        state.searchQuery = val;
        const scroll = viewEl.scrollTop;
        render();
        const input = document.getElementById('card-search');
        if (input) {
          input.focus();
          try {
            input.setSelectionRange(len, len);
          } catch (err) {
            debugLog('init', err);
          }
        }
        viewEl.scrollTop = scroll;
        return;
      }
      if (e.target && (e.target.id === 'savings-rate' || e.target.id === 'savings-override')) {
        updateSavingsPreview();
      }
    });
    viewEl.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'tg-notify-toggle') {
        setTelegramNotifyEnabled(Boolean(e.target.checked));
      }
      if (e.target && e.target.getAttribute && e.target.getAttribute('data-month-target')) {
        setMoneyMonth(e.target.getAttribute('data-month-target'), e.target.value);
      }
    });
    modalRoot.addEventListener('input', handleModalInput);
    modalRoot.addEventListener('change', handleModalChange);
    modalRoot.addEventListener('submit', handleModalSubmit);
    window.addEventListener('message', handleGoogleOAuthMessage);
    window.addEventListener('storage', handleGoogleOAuthStorage);
    window.addEventListener('storage', handleThemeStorageChange);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target && e.target.id === 'receipt-qr-text') {
        e.preventDefault();
        handleScannedQrText(e.target.value, false);
        return;
      }
      if (e.key === 'Escape' && modalRoot.innerHTML.trim()) closeModal();
    });

    // Pull-to-refresh (мобильные Telegram WebView)
    let pullStartY = null;
    let pullDelta = 0;
    let pulling = false;
    const resetPull = function () {
      if (!pullEl) return;
      pullEl.classList.remove('visible', 'ready');
      pullEl.style.transform = '';
      pullEl.textContent = 'Потяните для обновления';
    };
    viewEl.addEventListener(
      'touchstart',
      function (e) {
        if (state.setup || modalRoot.innerHTML.trim()) return;
        if (viewEl.scrollTop <= 0 && e.touches && e.touches.length === 1) {
          pullStartY = e.touches[0].clientY;
          pullDelta = 0;
          pulling = false;
        } else {
          pullStartY = null;
        }
      },
      { passive: true },
    );
    viewEl.addEventListener(
      'touchmove',
      function (e) {
        if (pullStartY == null || !e.touches || e.touches.length !== 1) return;
        const dy = e.touches[0].clientY - pullStartY;
        if (dy > 0 && viewEl.scrollTop <= 0) {
          pullDelta = dy;
          if (dy > 8) {
            pulling = true;
            if (e.cancelable) e.preventDefault();
            if (pullEl) {
              const offset = Math.min(84, dy * 0.55);
              pullEl.classList.add('visible');
              pullEl.classList.toggle('ready', dy >= 70);
              pullEl.style.transform =
                'translateX(-50%) translateY(' + (offset - 60) + 'px)';
              pullEl.textContent =
                dy >= 70 ? 'Отпустите для обновления' : 'Потяните для обновления';
            }
          }
        } else if (dy < 0) {
          pullStartY = null;
        }
      },
      { passive: false },
    );
    viewEl.addEventListener(
      'touchend',
      function () {
        if (pullStartY != null && pulling && pullDelta >= 70) {
          if (pullEl) pullEl.textContent = 'Обновление…';
          haptic('selection');
          refresh().finally(function () {
            resetPull();
          });
        } else {
          resetPull();
        }
        pullStartY = null;
        pullDelta = 0;
        pulling = false;
      },
      { passive: true },
    );

    importInput.addEventListener('change', async function () {
      const file = importInput.files && importInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (err) {
          toast('Файл не является корректным JSON', 'error');
          return;
        }
        if (!parsed || typeof parsed !== 'object') {
          toast('Файл не похож на бэкап CardMinder', 'error');
          return;
        }
        if (parsed.format === 'cardminder-vault-v1') {
          await handleEncryptedImport(file.name || 'backup.enc', text);
          return;
        }
        openImportPreviewModal(parsed, file.name || 'backup.json');
      } catch (err) {
        haptic('error');
        toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      } finally {
        importInput.value = '';
      }
    });

    maybeShowYandexManualTokenModal();
    if (APP_MODE === 'local') {
      setAppModeUi();
      ensureLocalBackend()
        .then(function () {
          if (vaultSupport()) openVaultGate();
          else refresh();
        })
        .catch(function () {
          refresh();
        });
    } else {
      setAppModeUi();
      if (vaultSupport()) openVaultGate();
      else refresh();
    }
  }

  const ONBOARDING_KEY = 'cardminder_onboarding_seen_v1';

  function isOnboardingSeen() {
    try {
      return localStorage.getItem(ONBOARDING_KEY) === '1';
    } catch (err) {
      return true;
    }
  }

  function markOnboardingSeen() {
    try {
      localStorage.setItem(ONBOARDING_KEY, '1');
    } catch (err) {
      debugLog('markOnboardingSeen', err);
    }
  }

  function maybeShowOnboarding() {
    if (state.onboardingChecked) return;
    state.onboardingChecked = true;
    if (isOnboardingSeen()) return;
    if (modalRoot.innerHTML.trim()) return;
    openOnboardingModal();
  }

  function openOnboardingModal() {
    const features = [
      [
        '1. 💳 Умный выбор карты и кредитная карусель',
        'Подбор самой выгодной карты перед покупкой («Какой картой платить сегодня?»), расчёт цены пропуска грейса и счётчик пассивного дохода на накопительном счёте.',
      ],
      [
        '2. 🧾 Единый учёт счетов, операций и подписок',
        '4 вкладки — Карты, Операции, Счета и Аналитика; сквозная бухгалтерия: траты, пополнения и переводы с кредиток на накопительный счёт; подписки в разных валютах.',
      ],
      [
        '3. 📷 Сканер QR-чеков и архив',
        'Распознавание кассовых чеков камерой, по фото или по строке QR; загрузка товаров и сохранение фото чеков на Яндекс Диск.',
      ],
      [
        '4. 🔐 Приватность и кроссплатформенность',
        'Нативный Telegram Mini App, зашифрованный офлайн-сейф (AES-256-GCM) в PWA и Android, синхронизация с Яндекс/Google Диском или iCloud Drive (подключение — в разделе «Настройки»).',
      ],
    ];
    const featuresHtml = features
      .map(function (f) {
        return '<div class="rule-item"><b>' + f[0] + '</b><br>' + f[1] + '</div>';
      })
      .join('');
    const html =
      '<div class="modal-header"><div class="modal-title">👋 Добро пожаловать в CardMinder 2.5</div>' +
      '<button type="button" class="modal-close" data-modal-action="close-onboarding" aria-label="Закрыть">✕</button></div>' +
      '<div class="field-hint">Ключевые возможности:</div>' +
      '<div class="rules-list">' +
      featuresHtml +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-modal-action="close-onboarding">Понятно, начать</button></div>';
    openModal(html);
  }

  function openImportPreviewModal(parsed, filename) {
    const data = parsed && parsed.backup && !Array.isArray(parsed.cards) ? parsed.backup : parsed;
    if (!data || !Array.isArray(data.cards)) {
      toast('В файле нет массива cards — это не бэкап CardMinder', 'error');
      return;
    }
    const cardsCount = Array.isArray(data && data.cards) ? data.cards.length : 0;
    const historyCount = Array.isArray(data && data.history) ? data.history.length : 0;
    const savingsCount = Array.isArray(data && data.savings_history)
      ? data.savings_history.length
      : 0;
    const rate =
      data && data.settings && Number.isFinite(Number(data.settings.rate))
        ? Number(data.settings.rate)
        : null;
    const names = Array.isArray(data && data.cards)
      ? data.cards
          .slice(0, 8)
          .map(function (c) {
            return '<li>' + esc((c && c.name) || '—') + '</li>';
          })
          .join('')
      : '';
    state.pendingImport = parsed;
    state.pendingImportName = filename;
    const html =
      '<div class="modal-header"><div class="modal-title">Импорт из JSON</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">✕</button></div>' +
      '<div class="modal-info"><div>Файл: <b>' +
      h`${filename}` +
      '</b></div><div>Карт: <b>' +
      cardsCount +
      '</b> · история: <b>' +
      historyCount +
      '</b> · месяцев доходности: <b>' +
      savingsCount +
      '</b></div>' +
      (rate != null ? '<div>Ставка в бэкапе: <b>' + esc(rate) + '%</b></div>' : '') +
      (names ? '<div>Карты: <ul class="items-list">' + names + '</ul></div>' : '') +
      '</div>' +
      '<div class="error-box">Импорт полностью заменит текущие карты, настройки, историю платежей и доходности. При ошибке данные автоматически вернутся как были.</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="confirm-import">📥 Импортировать</button></div>';
    openModal(html);
  }

  async function runImport() {
    if (state.busy || state.pendingImport == null) return;
    const parsed = state.pendingImport;
    state.busy = true;
    const btn = modalRoot.querySelector('[data-modal-action="confirm-import"]');
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('importData', { backup: parsed });
      state.pendingImport = null;
      closeModal();
      haptic('success');
      toast('✅ Импортировано карт: ' + (res.cards || 0));
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function undoLastPayment(historyId, btn) {
    if (state.busy) return;
    if (!window.confirm('Отменить платёж и вернуть прежние долг/дату/график карты?')) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('undoPayment', { history_id: historyId || undefined });
      haptic('success');
      toast('↩ Платёж отменён');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('⚠️ ' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  init();

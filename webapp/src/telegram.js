// Telegram Mini App окружение: безопасная загрузка telegram-web-app.js,
// класс is-tg-miniapp, safe-area, BackButton и initData для уведомлений.

export const TELEGRAM_SCRIPT_URL = 'https://telegram.org/js/telegram-web-app.js';

export function getTg() {
  return (window.Telegram && window.Telegram.WebApp) || null;
}

export function hasTelegramLaunchData() {
  const raw = String((window.location && window.location.hash) || '') +
    '&' +
    String((window.location && window.location.search) || '');
  return /(?:^|[?&#&])tgWebApp(?:Data|Version|Platform|StartParam|ThemeParams)=/.test(raw);
}

/**
 * iOS-мост Telegram: WebView с window.TelegramWebviewProxy — это Telegram,
 * даже если tgWebAppData потерялся при редиректе (301 без слэша и т.п.).
 */
export function hasIosTelegramBridge() {
  return Boolean(window.TelegramWebviewProxy);
}

export function shouldLoadTelegramScript() {
  if (window.CardMinderAndroid) return false;
  if (hasTelegramLaunchData()) return true;
  if (hasIosTelegramBridge()) return true;
  if (window.CARDMINDER_PWA) return false;
  // Обычная веб-версия Telegram Mini App: скрипт может понадобиться и без явных tg-параметров.
  return true;
}

export function waitForTelegramScript(timeoutMs = 2500) {
  const existing = getTg();
  if (existing) return Promise.resolve(existing);
  let pending = window.CARDMINDER_TG_SCRIPT;
  if (!pending && shouldLoadTelegramScript()) {
    pending = new Promise(function (resolve) {
      try {
        const script = document.createElement('script');
        script.src = TELEGRAM_SCRIPT_URL;
        script.async = true;
        script.onload = function () {
          resolve(true);
        };
        script.onerror = function () {
          resolve(false);
        };
        document.head.appendChild(script);
        setTimeout(function () {
          resolve(false);
        }, timeoutMs);
      } catch (err) {
        resolve(false);
      }
    });
    window.CARDMINDER_TG_SCRIPT = pending;
  }
  if (!pending) return Promise.resolve(null);
  return Promise.race([
    pending,
    new Promise(function (resolve) {
      setTimeout(function () {
        resolve(false);
      }, timeoutMs);
    }),
  ]).then(
    function () {
      return getTg();
    },
    function () {
      return getTg();
    },
  );
}

export function isTelegramMiniApp(webApp) {
  if (!webApp) return false;
  try {
    if (typeof webApp.initData === 'string' && webApp.initData) return true;
    const unsafe = webApp.initDataUnsafe;
    if (unsafe && (unsafe.user || unsafe.auth_date || unsafe.query_id)) return true;
    if (webApp.platform && webApp.platform !== 'unknown') return true;
  } catch (err) {
    /* ignore */
  }
  return false;
}

export function getInitData(webApp) {
  try {
    return webApp && typeof webApp.initData === 'string' ? webApp.initData : '';
  } catch (err) {
    return '';
  }
}

export function applyTelegramMiniAppUi(webApp, options = {}) {
  if (!isTelegramMiniApp(webApp)) return false;
  document.body.classList.add('is-tg-miniapp');
  syncTelegramSafeAreas(webApp);
  try {
    webApp.ready && webApp.ready();
    webApp.expand && webApp.expand();
    webApp.disableVerticalSwipes && webApp.disableVerticalSwipes();
  } catch (err) {
    /* WebApp может быть частично доступен */
  }
  if (webApp.BackButton && typeof webApp.BackButton.onClick === 'function') {
    try {
      webApp.BackButton.onClick(function () {
        if (typeof options.onBack === 'function') options.onBack();
      });
    } catch (err) {
      /* ignore */
    }
  }
  if (webApp.onEvent) {
    try {
      webApp.onEvent('themeChanged', function () {
        if (typeof options.onTheme === 'function') options.onTheme();
      });
      webApp.onEvent('viewportChanged', function () {
        syncTelegramSafeAreas(webApp);
      });
      webApp.onEvent('safeAreaChanged', function () {
        syncTelegramSafeAreas(webApp);
      });
      webApp.onEvent('contentSafeAreaChanged', function () {
        syncTelegramSafeAreas(webApp);
      });
    } catch (err) {
      /* ignore */
    }
  }
  return true;
}

export function syncTelegramSafeAreas(webApp) {
  if (!webApp) return;
  const root = document.documentElement;
  const sa = webApp.safeAreaInset || {};
  const csa = webApp.contentSafeAreaInset || {};
  const sides = ['top', 'right', 'bottom', 'left'];
  sides.forEach(function (side) {
    const value = Number(sa[side] || 0) + Number(csa[side] || 0);
    if (Number.isFinite(value) && value > 0) {
      root.style.setProperty('--tg-viewport-safe-area-inset-' + side, Math.round(value) + 'px');
    }
  });
}

export function setTelegramBackButtonVisible(webApp, visible) {
  if (!webApp || !webApp.BackButton) return;
  try {
    if (visible) webApp.BackButton.show && webApp.BackButton.show();
    else webApp.BackButton.hide && webApp.BackButton.hide();
  } catch (err) {
    /* ignore */
  }
}

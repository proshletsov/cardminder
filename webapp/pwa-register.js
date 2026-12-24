// Регистрация Service Worker PWA CardMinder.
// Работает в подпапке GitHub Pages: все пути относительные (./).
// При обновлении сборки SW активируется сразу и страница перезагружается один раз.
// В Telegram Desktop SW не регистрируем (и снимаем ранее зарегистрированный):
// WebView Telegram Desktop нестабильно работает с Service Worker.
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;

  function isTelegramDesktop() {
    try {
      var tg = window.Telegram && window.Telegram.WebApp;
      if (tg && String(tg.platform || '').toLowerCase() === 'tdesktop') return true;
      var raw = String((window.location && window.location.hash) || '') +
        '&' +
        String((window.location && window.location.search) || '');
      return /[?&#]tgWebAppPlatform=tdesktop(?:&|#|$)/i.test(raw);
    } catch (err) {
      return false;
    }
  }

  function unregisterAll() {
    try {
      if (typeof navigator.serviceWorker.getRegistrations !== 'function') return;
      navigator.serviceWorker
        .getRegistrations()
        .then(function (regs) {
          return Promise.all(
            (regs || []).map(function (reg) {
              try {
                return reg.unregister().catch(function () {});
              } catch (err) {
                return Promise.resolve(false);
              }
            }),
          );
        })
        .catch(function () {});
    } catch (err) {
      /* ignore */
    }
  }

  if (isTelegramDesktop()) {
    unregisterAll();
    return;
  }

  var hadController = Boolean(navigator.serviceWorker.controller);
  var reloading = false;
  var started = false;

  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  function startRegistration() {
    if (started) return;
    // Платформа могла появиться из асинхронно загруженного telegram-web-app.js.
    if (isTelegramDesktop()) {
      unregisterAll();
      return;
    }
    started = true;
    navigator.serviceWorker
      .register('./sw.js', { scope: './', updateViaCache: 'none' })
      .then(function (reg) {
        // Проверяем обновление при каждом возврате в приложение (только онлайн).
        var refresh = function () {
          if (typeof navigator.onLine === 'boolean' && !navigator.onLine) return;
          reg.update().catch(function () {});
        };
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') refresh();
        });
        window.addEventListener('online', refresh);
        refresh();
      })
      .catch(function (err) {
        console.warn('Service Worker не зарегистрирован', err);
      });
  }

  // Регистрируем как можно раньше, чтобы precache успел завершиться до ухода в офлайн.
  if (document.readyState === 'complete') startRegistration();
  else window.addEventListener('load', startRegistration);
})();

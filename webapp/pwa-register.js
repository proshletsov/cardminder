// Регистрация Service Worker PWA CardMinder.
// Работает в подпапке GitHub Pages: все пути относительные (./).
// При обновлении сборки SW активируется сразу и страница перезагружается один раз.
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;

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

// Регистрация Service Worker PWA CardMinder.
// Работает в подпапке GitHub Pages: все пути относительные (./).
// При обновлении сборки SW активируется сразу и страница перезагружается один раз.
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;

  window.addEventListener('load', function () {
    var hadController = Boolean(navigator.serviceWorker.controller);
    var reloading = false;

    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });

    navigator.serviceWorker
      .register('./sw.js', { scope: './', updateViaCache: 'none' })
      .then(function (reg) {
        // Проверяем обновление при каждом возврате в приложение.
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') {
            reg.update().catch(function () {});
          }
        });
        reg.update().catch(function () {});
      })
      .catch(function (err) {
        console.warn('Service Worker не зарегистрирован', err);
      });
  });
})();

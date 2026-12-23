# CardMinder

Контроль беспроцентных периодов кредитных карт, накопительных счетов (Кубышек) и рассрочек (Яндекс Сплит).

Приложение работает **без собственного сервера**:

- **Android APK** — WebView + общее JS-ядро и офлайн-бэкенд (`backend.bundle.js`), локальные уведомления через `AlarmManager`.
- **PWA для iPhone** — та же статическая сборка `webapp/`, публикуется на GitHub Pages (в подпапке репозитория) и устанавливается на экран «Домой».
- **Хранение** — только на устройстве в зашифрованном виде; синхронизация с Яндекс Диском через REST API и токен, который хранится локально.
- **Владельцы карт** — редактируемый список категорий внутри зашифрованного сейфа (добавление, переименование, удаление с переносом карт).

## Структура

```
webapp/                  # PWA/Mini App: index.html, style.css, app.js
  manifest.webmanifest   # PWA-манифест (относительные пути ./)
  pwa-register.js        # регистрация и авто-обновление Service Worker
  sw.template.js         # шаблон SW, версия кэша подставляется при сборке
  icons/                 # иконки PWA и apple-touch-icon
scripts/
  build-pwa.mjs          # сборка dist-pwa/ для GitHub Pages
  build-offline-bundle.mjs # сборка backend.bundle.js (общее ядро)
  build-apk.sh           # сборка Android APK (WebView без Gradle)
  verify-pwa.mjs         # публичные проверки структуры и секретов
  test-offline.mjs       # тесты офлайн-бэкенда
  test-pwa.mjs           # тесты PWA-сборки и SW
standalone/              # локальный SDK и общая точка входа офлайн-бэкенда
tgcloud/lib/             # общая бизнес-логика (карты, даты, .ics, хранилище)
tgcloud/endpoints/       # операции, вызываемые из webapp
android/                 # Android-оболочка (Java, ресурсы, манифест)
.github/workflows/       # автодеплой PWA на GitHub Pages
```

## Сборка и проверки

```bash
npm ci

# Публичные проверки (используются в CI)
npm run check:pwa

# Сборка PWA в dist-pwa/
npm run build:pwa
# или с явной версией кэша SW:
node scripts/build-pwa.mjs --out dist-pwa --version 2026-12-23.1

# Только офлайн-бандл / только Android APK
npm run build:bundle
npm run apk
```

## GitHub Pages

Workflow `.github/workflows/deploy-pages.yml` на каждый push в `main`:

1. устанавливает зависимости и запускает `npm run check:pwa`;
2. собирает `dist-pwa/` (`node scripts/build-pwa.mjs`);
3. публикует на GitHub Pages.

Сборка полностью использует относительные пути `./`, поэтому корректно работает в подпапке `https://<user>.github.io/<repo>/`. Версия кэша Service Worker меняется при каждой сборке, старые кэши удаляются при активации нового SW.

В настройках репозитория: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Безопасность

- В репозитории нет токенов, паролей, ключей подписи, реальных данных владельца и Telegram-конфигурации — они исключены через `.gitignore`.
- Токен Яндекс Диска вводится на устройстве (кнопка «Войти через Яндекс» — OAuth implicit flow с публичным Client ID по умолчанию, либо вручную) и хранится только локально в зашифрованном виде; в репозитории его нет.
- Синхронизация: `app:/vault.enc`; перед перезаписью облака автоматически создаётся копия в `app:/backups/` (ротация 12); при одновременных изменениях показывается выбор версии, без тихой перезаписи.
- Данные в локальном хранилище и облаке шифруются на устройстве: формат `cardminder-vault-v1`, AES-256-GCM, ключ из парольной фразы через PBKDF2-SHA256 (310 000 итераций, своя соль). В PWA сейф хранится в IndexedDB, в Android — в зашифрованном файле через мост.
- Быстрая разблокировка без ввода фразы: Android — обёртка мастер-ключа в Android Keystore (WebView работает на HTTPS-origin `appassets.androidplatform.net`); iPhone PWA — WebAuthn PRF (Face ID / отпечаток) с fallback на неизвлекаемый CryptoKey в IndexedDB. Если защищённое хранилище недоступно или ключ сброшен, всегда остаётся вход по парольной фразе.
- Для сборки Android APK ключ подписи ищется вне репозитория в `/root/.config/cardminder/` (в репозиторий не попадает).

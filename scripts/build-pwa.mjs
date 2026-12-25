// Сборка статической PWA CardMinder для GitHub Pages (подпапка /<repo>/).
// Запуск: node scripts/build-pwa.mjs [--out dist-pwa] [--version <id>]
// Всё использует относительные пути ./ — manifest, иконки, SW, скрипты.
// При каждой сборке версия кэша SW уникальна (commit/timestamp или --version).

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { finalizeHtmlCsp } from './csp-finalize.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function argValue(name) {
  const idx = args.indexOf(name);
  if (idx < 0) return null;
  const value = args[idx + 1];
  if (!value || value.startsWith('--')) throw new Error(`Не задано значение для ${name}`);
  return value;
}

const outDir = path.resolve(ROOT, argValue('--out') || 'dist-pwa');
const builtAt = new Date();
const explicitVersion = argValue('--version') || process.env.PWA_VERSION || null;
const version =
  explicitVersion ||
  `${(process.env.GITHUB_SHA || 'local').slice(0, 7)}-${builtAt.getTime().toString(36)}`;

function copyFile(srcRel, destRel = srcRel) {
  const src = path.join(ROOT, srcRel);
  const dest = path.join(outDir, destRel);
  if (!fs.existsSync(src)) throw new Error(`Нет исходного файла: ${srcRel}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function shortHash(buffer) {
  return createHash('sha256').update(buffer).digest('hex').slice(0, 10);
}

function copyHashed(srcRel, baseName, ext) {
  const src = path.join(ROOT, srcRel);
  if (!fs.existsSync(src)) throw new Error(`Нет исходного файла: ${srcRel}`);
  const buf = fs.readFileSync(src);
  const name = `${baseName}.${shortHash(buf)}${ext}`;
  fs.writeFileSync(path.join(outDir, name), buf);
  return name;
}

function buildBackendBundle() {
  const tmpOut = path.join(outDir, 'backend.bundle.tmp.js');
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts/build-offline-bundle.mjs'), '--out', tmpOut],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (res.status !== 0) {
    throw new Error(`Сборка backend.bundle.js не удалась:\n${res.stdout}\n${res.stderr}`);
  }
  const buf = fs.readFileSync(tmpOut);
  fs.rmSync(tmpOut, { force: true });
  const name = `backend.${shortHash(buf)}.js`;
  fs.writeFileSync(path.join(outDir, name), buf);
  return name;
}

function readPrivateGoogleClientId() {
  try {
    const cfg = fs.readFileSync(path.join(ROOT, 'tgcloud', 'lib', 'config.js'), 'utf8');
    const m = /GOOGLE_OAUTH_CLIENT_ID\s*=\s*envValue\([^)]*\)\s*\|\|\s*'([^']+)'/.exec(cfg);
    return m && m[1] ? m[1] : '';
  } catch (err) {
    return '';
  }
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function transformIndexHtml(html, assets) {
  let out = html;

  // Маркер PWA выставляется до Telegram-условия в <head>.
  if (!out.includes('CARDMINDER_PWA = true')) {
    out = out.replace(
      /<head([^>]*)>/,
      '<head$1>\n    <script>window.CARDMINDER_PWA = true;</script>',
    );
  }

  // URL эндпоинта обезличенных уведомлений передаётся только при сборке (env),
  // чтобы не коммитить приватный адрес в публичный репозиторий.
  if (!out.includes('CARDMINDER_REMINDER_URL')) {
    const reminderUrl = String(process.env.REMINDER_ENDPOINT_URL || '').trim();
    const safeJson = JSON.stringify(reminderUrl).replace(/</g, '\\u003c');
    out = out.replace(
      /(<script>window\.CARDMINDER_PWA = true;<\/script>)/,
      `$1\n    <script>window.CARDMINDER_REMINDER_URL = ${safeJson};</script>`,
    );
  }

  // Публичный Google OAuth Client ID (не секрет) передаётся при сборке.
  const googleClientId =
    String(process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim() || readPrivateGoogleClientId();
  if (googleClientId) {
    const safeId = JSON.stringify(googleClientId).replace(/</g, '\\u003c');
    out = out.replace(
      /window\.CARDMINDER_GOOGLE_CLIENT_ID = '';/,
      `window.CARDMINDER_GOOGLE_CLIENT_ID = ${safeId};`,
    );
  }

  // Все локальные ссылки/скрипты — явно относительные ./ для подпапки Pages.
  // Имена ассетов хешированы, чтобы старый SW/HTTP-кэш не мог отдать прежнюю версию.
  out = out.replace(/href="style\.css"/g, `href="./${assets.style}"`);
  out = out.replace(/src="app\.js"/g, `src="./${assets.app}"`);

  // PWA meta/иконки/manifest.
  if (!out.includes('manifest.webmanifest')) {
    const pwaHead = [
      '    <link rel="manifest" href="./manifest.webmanifest" />',
      '    <link rel="apple-touch-icon" sizes="180x180" href="./icons/apple-touch-icon.png" />',
      '    <link rel="icon" type="image/png" sizes="192x192" href="./icons/icon-192.png" />',
      '    <meta name="apple-mobile-web-app-capable" content="yes" />',
      '    <meta name="mobile-web-app-capable" content="yes" />',
      '    <meta name="apple-mobile-web-app-status-bar-style" content="black" />',
      '    <meta name="apple-mobile-web-app-title" content="CardMinder" />',
      '    <meta name="cardminder-version" content="' + version + '" />',
    ].join('\n');
    out = out.replace(/\s*<\/head>/, `\n${pwaHead}\n  </head>`);
  }

  // Офлайн-бэкенд подключается лениво из app.js по URL (не блокирует старт).
  // Регистрация SW — синхронно (маленький скрипт).
  if (!out.includes('CARDMINDER_BACKEND_URL')) {
    const re = new RegExp(`(<script src="\\./${escapeRegExp(assets.app)}"></script>)`);
    const qrScript = assets.qr
      ? `<script>window.CARDMINDER_QR_DECODER_URL = "./${assets.qr}";</script>\n    `
      : '';
    out = out.replace(
      re,
      `<script>window.CARDMINDER_BACKEND_URL = "./${assets.backend}";</script>\n    ${qrScript}<script src="./${assets.pwaRegister}"></script>\n    $1`,
    );
  }
  if (!out.includes(assets.pwaRegister)) {
    const re = new RegExp(`(<script src="\\./${escapeRegExp(assets.app)}"></script>)`);
    out = out.replace(re, `<script src="./${assets.pwaRegister}"></script>\n    $1`);
  }
  return out;
}

function buildServiceWorker(precacheUrls) {
  const tplPath = path.join(ROOT, 'webapp/sw.template.js');
  let sw = fs.readFileSync(tplPath, 'utf8');
  if (!sw.includes('__CACHE_VERSION__') || !sw.includes('__PRECACHE__')) {
    throw new Error('sw.template.js: нет плейсхолдеров __CACHE_VERSION__/__PRECACHE__');
  }
  sw = sw.replace(/__CACHE_VERSION__/g, version.replace(/[^a-zA-Z0-9._-]/g, '_'));
  sw = sw.replace(/__PRECACHE__/g, JSON.stringify(precacheUrls, null, 2));
  fs.writeFileSync(path.join(outDir, 'sw.js'), sw);
}

// 1. Чистим выходную папку.
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 2. Исходники приложения и иконки (webapp/* → корень dist-pwa).
// CSS/JS-ассеты получают хеш в имени файла против устаревшего кэша iOS/SW.
copyFile('webapp/index.html', 'index.html');
copyFile('webapp/oauth-google.html', 'oauth-google.html');
copyFile('webapp/manifest.webmanifest', 'manifest.webmanifest');
copyFile('webapp/icons/apple-touch-icon.png', 'icons/apple-touch-icon.png');
copyFile('webapp/icons/icon-192.png', 'icons/icon-192.png');
copyFile('webapp/icons/icon-512.png', 'icons/icon-512.png');
copyFile('webapp/icons/icon-maskable-512.png', 'icons/icon-maskable-512.png');
const assets = {
  style: copyHashed('webapp/style.min.css', 'style', '.css'),
  app: copyHashed('webapp/app.js', 'app', '.js'),
  pwaRegister: copyHashed('webapp/pwa-register.js', 'pwa-register', '.js'),
  qr: copyHashed('webapp/qr-decoder.js', 'qr-decoder', '.js'),
  backend: '',
};

// 3. Офлайн-бэкенд (общее ядро с Android APK) с хешем в имени.
assets.backend = buildBackendBundle();

// 4. index.html: подпапочные относительные пути + PWA-теги + offline-бэкенд.
const indexPath = path.join(outDir, 'index.html');
const sourceIndex = fs.readFileSync(path.join(ROOT, 'webapp/index.html'), 'utf8');
fs.writeFileSync(
  indexPath,
  finalizeHtmlCsp(transformIndexHtml(sourceIndex, assets), {
    connectUrls: [process.env.REMINDER_ENDPOINT_URL || ''],
  }),
);

// 5. SW с уникальной версией и полным precache-списком.
const precacheUrls = [
  './',
  './index.html',
  './oauth-google.html',
  `./${assets.style}`,
  `./${assets.app}`,
  `./${assets.backend}`,
  `./${assets.pwaRegister}`,
  `./${assets.qr}`,
  './manifest.webmanifest',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];
buildServiceWorker(precacheUrls);

// 6. version.json и .nojekyll.
fs.writeFileSync(
  path.join(outDir, 'version.json'),
  JSON.stringify(
    {
      app: 'cardminder',
      version,
      built_at: builtAt.toISOString(),
      commit: process.env.GITHUB_SHA || null,
    },
    null,
    2,
  ) + '\n',
);
fs.writeFileSync(path.join(outDir, '.nojekyll'), '');

console.log(`PWA сборка: ${path.relative(ROOT, outDir) || '.'}`);
console.log(`Версия кэша: ${version}`);
console.log(`Файлов: ${fs.readdirSync(outDir).length} + icons/`);

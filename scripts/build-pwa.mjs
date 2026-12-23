// Сборка статической PWA CardMinder для GitHub Pages (подпапка /<repo>/).
// Запуск: node scripts/build-pwa.mjs [--out dist-pwa] [--version <id>]
// Всё использует относительные пути ./ — manifest, иконки, SW, скрипты.
// При каждой сборке версия кэша SW уникальна (commit/timestamp или --version).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

function buildBackendBundle() {
  const out = path.join(outDir, 'backend.bundle.js');
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts/build-offline-bundle.mjs'), '--out', out],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (res.status !== 0) {
    throw new Error(`Сборка backend.bundle.js не удалась:\n${res.stdout}\n${res.stderr}`);
  }
}

function transformIndexHtml(html) {
  let out = html;

  // Маркер PWA выставляется до Telegram-условия в <head>.
  if (!out.includes('CARDMINDER_PWA = true')) {
    out = out.replace(
      /<head([^>]*)>/,
      '<head$1>\n    <script>window.CARDMINDER_PWA = true;</script>',
    );
  }

  // Все локальные ссылки/скрипты — явно относительные ./ для подпапки Pages.
  // style.css версионируется, чтобы iOS/Safari не отдавал старый кэш после обновления.
  out = out.replace(
    /href="style\.css"/g,
    'href="./style.css?v=' + encodeURIComponent(version) + '"',
  );
  out = out.replace(/src="standalone-config\.js"/g, 'src="./standalone-config.js"');
  out = out.replace(/src="app\.js"/g, 'src="./app.js"');

  // PWA meta/иконки/manifest.
  if (!out.includes('manifest.webmanifest')) {
    const pwaHead = [
      '    <link rel="manifest" href="./manifest.webmanifest" />',
      '    <link rel="apple-touch-icon" sizes="180x180" href="./icons/apple-touch-icon.png" />',
      '    <link rel="icon" type="image/png" sizes="192x192" href="./icons/icon-192.png" />',
      '    <meta name="apple-mobile-web-app-capable" content="yes" />',
      '    <meta name="mobile-web-app-capable" content="yes" />',
      '    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
      '    <meta name="apple-mobile-web-app-title" content="CardMinder" />',
    ].join('\n');
    out = out.replace(/\s*<\/head>/, `\n${pwaHead}\n  </head>`);
  }

  // Офлайн-бэкенд и регистрация SW — только в PWA-сборке (в APK их подключает build-apk.sh).
  if (!out.includes('backend.bundle.js')) {
    out = out.replace(
      /(<script src="\.\/app\.js"><\/script>)/,
      '<script src="./backend.bundle.js"></script>\n    <script src="./pwa-register.js"></script>\n    $1',
    );
  }
  if (!out.includes('pwa-register.js')) {
    out = out.replace(
      /(<script src="\.\/app\.js"><\/script>)/,
      '<script src="./pwa-register.js"></script>\n    $1',
    );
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
const staticFiles = [
  ['webapp/index.html', 'index.html'],
  ['webapp/style.css', 'style.css'],
  ['webapp/app.js', 'app.js'],
  ['webapp/standalone-config.js', 'standalone-config.js'],
  ['webapp/pwa-register.js', 'pwa-register.js'],
  ['webapp/manifest.webmanifest', 'manifest.webmanifest'],
  ['webapp/icons/apple-touch-icon.png', 'icons/apple-touch-icon.png'],
  ['webapp/icons/icon-192.png', 'icons/icon-192.png'],
  ['webapp/icons/icon-512.png', 'icons/icon-512.png'],
  ['webapp/icons/icon-maskable-512.png', 'icons/icon-maskable-512.png'],
];
for (const [src, dest] of staticFiles) copyFile(src, dest);

// 3. index.html: подпапочные относительные пути + PWA-теги + offline-бэкенд.
const indexPath = path.join(outDir, 'index.html');
const sourceIndex = fs.readFileSync(path.join(ROOT, 'webapp/index.html'), 'utf8');
fs.writeFileSync(indexPath, transformIndexHtml(sourceIndex));

// 4. Офлайн-бэкенд (общее ядро с Android APK).
buildBackendBundle();

// 5. SW с уникальной версией и полным precache-списком.
const precacheUrls = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './standalone-config.js',
  './backend.bundle.js',
  './pwa-register.js',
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

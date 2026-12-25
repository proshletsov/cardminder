// Сборка и минификация ассетов UI:
//   webapp/src/*.js  -> webapp/app.js (минифицированный IIFE-бандл)
//   webapp/src/qr-decoder.js -> webapp/qr-decoder.js (ленивый jsQR-fallback)
//   webapp/style.css -> webapp/style.min.css (минифицированный CSS)
// Запуск: node scripts/build-app.mjs [--out <dir>] [--check]
//   --check: собрать во временные файлы и сравнить с коммиченными (не перезаписывает).

import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function argValue(name) {
  const idx = args.indexOf(name);
  if (idx < 0) return null;
  const value = args[idx + 1];
  if (!value || value.startsWith('--')) throw new Error(`Не задано значение для ${name}`);
  return value;
}

const outRoot = path.resolve(ROOT, argValue('--out') || 'webapp');
const checkOnly = args.includes('--check');
const jsEntry = path.join(ROOT, 'webapp', 'src', 'main.js');
const jsOut = path.join(outRoot, 'app.js');
const cssEntry = path.join(ROOT, 'webapp', 'style.css');
const cssOut = path.join(outRoot, 'style.min.css');
const qrEntry = path.join(ROOT, 'webapp', 'src', 'qr-decoder.js');
const qrOut = path.join(outRoot, 'qr-decoder.js');

async function buildJs(dest) {
  await build({
    entryPoints: [jsEntry],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    charset: 'utf8',
    minify: true,
    banner: { js: '"use strict";' },
    outfile: dest,
    legalComments: 'none',
    treeShaking: true,
  });
}

async function buildQr(dest) {
  await build({
    entryPoints: [qrEntry],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    charset: 'utf8',
    minify: true,
    outfile: dest,
    legalComments: 'none',
    treeShaking: true,
  });
}

async function buildCss(dest) {
  await build({
    entryPoints: [cssEntry],
    minify: true,
    charset: 'utf8',
    outfile: dest,
  });
}

function sameContent(a, b) {
  if (!fs.existsSync(a)) return false;
  return fs.readFileSync(a, 'utf8') === fs.readFileSync(b, 'utf8');
}

if (checkOnly) {
  const tmpDir = '/tmp/opencode';
  const tmpJs = path.join(tmpDir, 'cardminder-app-check-' + process.pid + '.js');
  const tmpCss = path.join(tmpDir, 'cardminder-css-check-' + process.pid + '.css');
  const tmpQr = path.join(tmpDir, 'cardminder-qr-check-' + process.pid + '.js');
  await buildJs(tmpJs);
  await buildCss(tmpCss);
  await buildQr(tmpQr);
  const jsOk = sameContent(jsOut, tmpJs);
  const cssOk = sameContent(cssOut, tmpCss);
  const qrOk = sameContent(qrOut, tmpQr);
  fs.rmSync(tmpJs, { force: true });
  fs.rmSync(tmpCss, { force: true });
  fs.rmSync(tmpQr, { force: true });
  if (!jsOk || !cssOk || !qrOk) {
    console.error(
      `check: ${
        !jsOk ? path.relative(ROOT, jsOut) + ' ' : ''
      }${!cssOk ? path.relative(ROOT, cssOut) + ' ' : ''}${
        !qrOk ? path.relative(ROOT, qrOut) + ' ' : ''
      }устарел относительно src/ — запустите npm run build:app`,
    );
    process.exit(1);
  }
  console.log(
    `check: ${path.relative(ROOT, jsOut)}, ${path.relative(ROOT, cssOut)} и ${path.relative(ROOT, qrOut)} актуальны`,
  );
} else {
  fs.mkdirSync(outRoot, { recursive: true });
  await buildJs(jsOut);
  await buildCss(cssOut);
  await buildQr(qrOut);
  const jsKb = Math.round(fs.statSync(jsOut).size / 1024);
  const cssKb = Math.round(fs.statSync(cssOut).size / 1024);
  const qrKb = Math.round(fs.statSync(qrOut).size / 1024);
  console.log(`App bundle: ${path.relative(ROOT, jsOut)} (${jsKb} KB)`);
  console.log(`CSS minify: ${path.relative(ROOT, cssOut)} (${cssKb} KB)`);
  console.log(`QR fallback: ${path.relative(ROOT, qrOut)} (${qrKb} KB, lazy)`);
}

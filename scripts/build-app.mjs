// Сборка ядра UI: webapp/src/*.js -> webapp/app.js (IIFE-бандл для PWA/APK).
// Запуск: node scripts/build-app.mjs [--out webapp/app.js] [--check]
//   --check: собрать во временный файл и сравнить с --out (не перезаписывает).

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

const outfile = path.resolve(ROOT, argValue('--out') || 'webapp/app.js');
const checkOnly = args.includes('--check');
const entry = path.join(ROOT, 'webapp', 'src', 'main.js');

async function buildAppBundle(dest) {
  await build({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    charset: 'utf8',
    banner: { js: '"use strict";' },
    outfile: dest,
    legalComments: 'inline',
    treeShaking: true,
  });
}

if (checkOnly) {
  const tmp = path.join('/tmp/opencode', 'cardminder-app-check-' + process.pid + '.js');
  await buildAppBundle(tmp);
  const fresh = fs.readFileSync(tmp, 'utf8');
  fs.rmSync(tmp, { force: true });
  const current = fs.existsSync(outfile) ? fs.readFileSync(outfile, 'utf8') : null;
  if (current === null) {
    console.error(`check: нет ${path.relative(ROOT, outfile)} — запустите npm run build:app`);
    process.exit(1);
  }
  if (current !== fresh) {
    console.error(
      `check: ${path.relative(ROOT, outfile)} устарел относительно src/ — запустите npm run build:app`,
    );
    process.exit(1);
  }
  console.log(`check: ${path.relative(ROOT, outfile)} актуален`);
} else {
  await buildAppBundle(outfile);
  const kb = Math.round(fs.statSync(outfile).size / 1024);
  console.log(`App bundle: ${path.relative(ROOT, outfile)} (${kb} KB)`);
}

// Сборка офлайн-бэкенда CardMinder (backend.bundle.js) для Android WebView.
// Использование: node scripts/build-offline-bundle.mjs --out /path/to/backend.bundle.js
// Без --out пишет в android/build/assets/www/backend.bundle.js.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outfile = path.resolve(
  ROOT,
  outIdx >= 0 && args[outIdx + 1]
    ? args[outIdx + 1]
    : 'android/build/assets/www/backend.bundle.js',
);

const libDir = path.join(ROOT, 'tgcloud', 'lib') + path.sep;
const realConfig = path.join(ROOT, 'tgcloud', 'lib', 'config.js');
const localConfig = path.join(ROOT, 'standalone', 'local-config.js');

const localAliases = {
  name: 'cardminder-local-aliases',
  setup(b) {
    b.onResolve({ filter: /^sdk$/ }, () => ({
      path: path.join(ROOT, 'standalone', 'local-sdk.js'),
    }));
    b.onResolve({ filter: /^\.\/seed\.js$/ }, (args_) => {
      if (args_.importer && args_.importer.startsWith(libDir)) {
        return { path: path.join(ROOT, 'standalone', 'local-seed.js') };
      }
      return null;
    });
    b.onResolve({ filter: /config\.js$/ }, (args_) => {
      if (!args_.importer) return null;
      const resolved = path.resolve(path.dirname(args_.importer), args_.path);
      if (resolved === realConfig) return { path: localConfig };
      return null;
    });
  },
};

await build({
  entryPoints: [path.join(ROOT, 'standalone', 'local-backend-entry.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  minify: true,
  charset: 'utf8',
  outfile,
  legalComments: 'none',
  plugins: [localAliases],
});

console.log(`Offline backend bundle: ${outfile}`);

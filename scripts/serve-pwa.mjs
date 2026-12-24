// Минимальный статический HTTP-сервер для dist-pwa (E2E-тесты Playwright).
// Запуск: node scripts/serve-pwa.mjs [--port 4173] [--dir dist-pwa]

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
}
const port = Number(argValue('--port')) || 4173;
const dir = path.resolve(ROOT, argValue('--dir') || 'dist-pwa');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

const server = http.createServer(function (req, res) {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.normalize(path.join(dir, urlPath));
  if (!filePath.startsWith(dir)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(filePath, function (err, buf) {
    if (err) {
      res.writeHead(404).end('Not found: ' + urlPath);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    // sw.js отдаём без HTTP-кэша, чтобы обновления подхватывались сразу.
    const noCache = filePath.endsWith('/sw.js');
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': noCache ? 'no-store' : 'no-cache',
    });
    res.end(buf);
  });
});

server.listen(port, '127.0.0.1', function () {
  console.log(`serve-pwa: http://127.0.0.1:${port} -> ${path.relative(ROOT, dir)}`);
});

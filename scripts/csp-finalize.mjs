// Финализация Content-Security-Policy для собранного index.html:
// - подставляет sha256-хэши всех inline <script> (вместо unsafe-inline);
// - добавляет origin внешнего reminder-эндпоинта в connect-src (если задан).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function originOf(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return '';
    return url.origin;
  } catch (err) {
    return '';
  }
}

export function finalizeHtmlCsp(html, options = {}) {
  let out = String(html || '');
  const origins = new Set();
  for (const raw of Array.isArray(options.connectUrls) ? options.connectUrls : []) {
    const origin = originOf(raw);
    if (origin) origins.add(origin);
  }
  const extraConnect = Array.from(origins).join(' ');
  out = out.replace(/\s*__CSP_CONNECT_EXTRA__/g, extraConnect ? ' ' + extraConnect : '');

  const hashes = [];
  out = out.replace(/<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi, (match, body) => {
    const hash = crypto.createHash('sha256').update(body, 'utf8').digest('base64');
    hashes.push(`'sha256-${hash}'`);
    return match;
  });
  const uniqueHashes = Array.from(new Set(hashes)).join(' ');
  out = out.replace(/__CSP_SCRIPT_HASHES__/g, uniqueHashes);
  return out;
}

const isMain = (() => {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch (err) {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  let htmlPath = '';
  let connectUrl = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--connect-url') {
      connectUrl = args[i + 1] || '';
      i++;
    } else if (!htmlPath) {
      htmlPath = args[i];
    }
  }
  if (!htmlPath) {
    console.error('Использование: node scripts/csp-finalize.mjs <index.html> [--connect-url URL]');
    process.exit(1);
  }
  const full = path.resolve(htmlPath);
  const html = fs.readFileSync(full, 'utf8');
  fs.writeFileSync(full, finalizeHtmlCsp(html, { connectUrls: [connectUrl] }));
}

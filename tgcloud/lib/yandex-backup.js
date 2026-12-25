// Серверная автовыгрузка JSON-бэкапа CardMinder на Яндекс Диск.
// Файл: app:/backups/cardminder-tg-sync.json (виден в Приложения/CardMinder/backups/).
// Токен берётся из настроек владельца (KV), передаётся только в заголовке
// Authorization: OAuth <token> к cloud-api.yandex.net, не логируется и не
// возвращается клиенту. Ссылка на загрузку (href) проверяется по allowlist
// HTTPS-хостов Яндекса (включая региональные шарды uploader*.dst.yandex.net).

import { fetch as sdkFetch, EndpointError } from 'sdk';
import { buildBackup } from './cards.js';
import { getSettings, mutateSettings } from './store.js';

export const YANDEX_API_BASE = 'https://cloud-api.yandex.net/v1/disk';
export const YANDEX_TG_SYNC_BACKUP_PATH = 'app:/backups/cardminder-tg-sync.json';
export const MAX_YANDEX_BACKUP_TOKEN_LENGTH = 512;
export const YANDEX_BACKUP_MODES = ['telegram', 'yandex_disk'];

function bad(description, code) {
  return new EndpointError(description, { code });
}

export function normalizeYandexBackupMode(value) {
  return value === 'yandex_disk' ? 'yandex_disk' : 'telegram';
}

function safeErrorText(err, token) {
  let text = String(
    (err && (err.description || err.message)) || err || 'Ошибка выгрузки на Яндекс Диск',
  );
  const secret = String(token || '').trim();
  if (secret) text = text.split(secret).join('***');
  return text.slice(0, 300);
}

/** Тот же проверенный набор HTTPS-хостов Яндекса, что в standalone/yandex-sync.js. */
export function assertYandexHttpsUrl(href) {
  let url;
  try {
    url = new URL(String(href || ''));
  } catch (err) {
    throw bad('Яндекс Диск вернул некорректную ссылку', 'INVALID_URL');
  }
  if (url.protocol !== 'https:') {
    throw bad('Яндекс Диск вернул небезопасную ссылку', 'INVALID_URL');
  }
  const host = url.hostname.toLowerCase();
  const allowed =
    host === 'yandex.ru' ||
    host.endsWith('.yandex.ru') ||
    host === 'yandex.net' ||
    host.endsWith('.yandex.net') ||
    host === 'yadi.sk' ||
    host.endsWith('.yadi.sk');
  if (!allowed) {
    throw bad('Яндекс Диск вернул ссылку на посторонний домен', 'INVALID_URL');
  }
  return url.href;
}

function validateToken(token) {
  const trimmed = String(token == null ? '' : token).trim();
  if (!trimmed) throw bad('Не указан OAuth-токен Яндекс Диска', 'NO_TOKEN');
  if (trimmed.length > MAX_YANDEX_BACKUP_TOKEN_LENGTH) {
    throw bad('Токен Яндекс Диска слишком длинный', 'INVALID_TOKEN');
  }
  if (/[\r\n\0]/.test(trimmed)) {
    throw bad('Токен Яндекс Диска содержит недопустимые символы', 'INVALID_TOKEN');
  }
  return trimmed;
}

async function yandexRequest(fetchFn, url, options) {
  let res;
  try {
    res = await fetchFn(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      ...(options || {}),
    });
  } catch (err) {
    throw bad('Нет связи с Яндекс Диском', 'NETWORK');
  }
  if (res && res.ok) return res;
  const status = Number(res && res.status) || 0;
  let detail = '';
  try {
    const text = res && typeof res.text === 'function' ? await res.text() : '';
    if (text) {
      try {
        const parsed = JSON.parse(text);
        detail = String(
          (parsed && (parsed.description || parsed.message || parsed.error)) || '',
        );
      } catch (err) {
        detail = String(text).slice(0, 200);
      }
    }
  } catch (err) {
    detail = '';
  }
  if (status === 401 || status === 403) {
    throw bad(
      'Яндекс Диск: токен недействителен или нет доступа (' + status + ')',
      'YANDEX_AUTH',
    );
  }
  if (status === 429) {
    throw bad('Яндекс Диск: слишком много запросов', 'YANDEX_RATE_LIMIT');
  }
  throw bad(
    'Не удалось сохранить бэкап на Яндекс Диск' +
      (detail ? ': ' + detail.slice(0, 200) : status ? ' (' + status + ')' : ''),
    'YANDEX_API_ERROR',
  );
}

/** Загружает готовый JSON-бэкап в app:/backups/cardminder-tg-sync.json (overwrite=true). */
export async function uploadBackupToYandex(token, jsonText, fetchFn) {
  const trimmed = validateToken(token);
  const content = String(jsonText == null ? '' : jsonText);
  if (!content) throw bad('Пустой JSON-бэкап', 'EMPTY_BACKUP');
  const f = fetchFn || sdkFetch;
  if (typeof f !== 'function') throw bad('fetch недоступен', 'NO_FETCH');
  const uploadMetaUrl =
    YANDEX_API_BASE +
    '/resources/upload?path=' +
    encodeURIComponent(YANDEX_TG_SYNC_BACKUP_PATH) +
    '&overwrite=true';
  const metaRes = await yandexRequest(f, uploadMetaUrl, {
    method: 'GET',
    headers: { Authorization: 'OAuth ' + trimmed, Accept: 'application/json' },
  });
  let meta = null;
  try {
    meta = JSON.parse((await metaRes.text()) || '{}');
  } catch (err) {
    meta = null;
  }
  if (!meta || typeof meta.href !== 'string' || !meta.href) {
    throw bad('Яндекс Диск не вернул ссылку на загрузку', 'YANDEX_API_BAD_RESPONSE');
  }
  const href = assertYandexHttpsUrl(meta.href);
  const method = String(meta.method || 'PUT').toUpperCase() === 'POST' ? 'POST' : 'PUT';
  await yandexRequest(f, href, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: content,
  });
  return { ok: true, path: YANDEX_TG_SYNC_BACKUP_PATH };
}

async function writeLastSync(status) {
  try {
    await mutateSettings((current) => ({
      next: { ...current, yandex_backup_last_sync: status },
      result: null,
    }));
  } catch (err) {
    console.warn(
      'yandex-backup: не удалось сохранить статус последней выгрузки',
      err && err.message ? err.message : String(err),
    );
  }
}

/**
 * Ручная/фоновая выгрузка актуального JSON-бэкапа на Яндекс Диск.
 * Требует включённый режим yandex_disk и сохранённый токен.
 */
export async function syncBackupToYandex(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const settings = await getSettings();
  const mode = normalizeYandexBackupMode(settings.yandex_backup_mode);
  if (mode !== 'yandex_disk') {
    throw bad(
      'Автовыгрузка на Яндекс Диск выключена — выберите соответствующий режим',
      'MODE_DISABLED',
    );
  }
  const token = typeof settings.yandex_backup_token === 'string'
    ? settings.yandex_backup_token.trim()
    : '';
  const checkedToken = validateToken(token);
  const backup = await buildBackup();
  const json = JSON.stringify(backup, null, 2);
  const at = new Date().toISOString();
  try {
    const uploaded = await uploadBackupToYandex(checkedToken, json, opts.fetch);
    const summary = {
      at,
      ok: true,
      path: uploaded.path,
      cards: backup.cards.length,
      subscriptions: backup.subscriptions.length,
      accounts: backup.accounts.length,
      transactions: backup.transactions.length,
    };
    await writeLastSync(summary);
    return { ok: true, synced: true, ...summary };
  } catch (err) {
    const message = safeErrorText(err, checkedToken);
    await writeLastSync({
      at,
      ok: false,
      path: YANDEX_TG_SYNC_BACKUP_PATH,
      error: message,
    });
    if (err instanceof EndpointError) {
      throw bad(message, err.parameters && err.parameters.code ? err.parameters.code : 'YANDEX_BACKUP_ERROR');
    }
    throw bad(message, 'YANDEX_BACKUP_ERROR');
  }
}

/**
 * Для cron-задач (runDaily/autoBackup): выгружает бэкап, если включён Вариант Б
 * и задан токен; иначе тихо пропускает. Ошибки не выбрасывает — пишет статус.
 */
export async function maybeSyncBackupToYandex(options) {
  const opts = options && typeof options === 'object' ? options : {};
  let settings;
  try {
    settings = await getSettings();
  } catch (err) {
    return { ok: false, skipped: true, reason: 'SETTINGS_ERROR' };
  }
  const mode = normalizeYandexBackupMode(settings.yandex_backup_mode);
  const token = typeof settings.yandex_backup_token === 'string'
    ? settings.yandex_backup_token.trim()
    : '';
  if (mode !== 'yandex_disk') {
    return { ok: true, skipped: true, reason: 'MODE_TELEGRAM' };
  }
  if (!token) {
    return { ok: true, skipped: true, reason: 'NO_TOKEN' };
  }
  try {
    const res = await syncBackupToYandex({ fetch: opts.fetch });
    return { ...res, skipped: false };
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      code: (err && err.parameters && err.parameters.code) || 'YANDEX_BACKUP_ERROR',
      error: safeErrorText(err, token),
    };
  }
}

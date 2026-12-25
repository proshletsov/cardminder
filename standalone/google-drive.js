// Google Drive REST API v3 для облачного бэкапа сейфа CardMinder.
// Работает только с appDataFolder (scope drive.appdata). На Google Диск
// отправляется исключительно зашифрованный конверт cardminder-vault-v1.

export const GOOGLE_DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
export const GOOGLE_DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
export const GOOGLE_DRIVE_VAULT_NAME = 'cardminder-vault.enc';
export const GOOGLE_DRIVE_BACKUP_PREFIX = 'cardminder-backup-';
export const GOOGLE_DRIVE_BACKUP_KEEP = 12;

export class GoogleDriveError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'GoogleDriveError';
    this.code = code || 'GOOGLE_DRIVE_ERROR';
    this.status = status || 0;
  }
}

function getFetchFn(fetchFn) {
  const fn = fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!fn) throw new GoogleDriveError('fetch недоступен', 'NO_FETCH');
  return fn;
}

function sleep(ms) {
  return new Promise(function (resolve) {
    if (typeof setTimeout === 'function') setTimeout(resolve, ms);
    else resolve();
  });
}

function isVaultEnvelopeText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed[0] !== '{') return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Boolean(parsed && parsed.format === 'cardminder-vault-v1');
  } catch (err) {
    return false;
  }
}

export function sortGoogleDriveBackups(files) {
  return (Array.isArray(files) ? files : [])
    .filter(
      (f) =>
        f &&
        typeof f.name === 'string' &&
        f.name.startsWith(GOOGLE_DRIVE_BACKUP_PREFIX) &&
        /\.enc$/i.test(f.name),
    )
    .slice()
    .sort((a, b) => {
      const am = String(a.modifiedTime || a.createdTime || a.name || '');
      const bm = String(b.modifiedTime || b.createdTime || b.name || '');
      return bm.localeCompare(am);
    });
}

export function findGoogleDriveVaultFile(files) {
  const list = Array.isArray(files) ? files : [];
  return list.find((f) => f && f.name === GOOGLE_DRIVE_VAULT_NAME) || null;
}

async function fetchWithRetry(fetchFn, url, options) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchFn(url, options);
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await sleep(300 * (attempt + 1));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await sleep(300 * (attempt + 1));
        continue;
      }
      throw new GoogleDriveError('Нет связи с Google Диском', 'NETWORK');
    }
  }
  throw lastErr || new GoogleDriveError('Нет связи с Google Диском', 'NETWORK');
}

async function driveRequest(token, url, options, fetchFn) {
  const f = getFetchFn(fetchFn);
  const trimmed = String(token || '').trim();
  if (!trimmed) {
    throw new GoogleDriveError('Подключите Google Диск', 'NO_TOKEN');
  }
  const headers = Object.assign(
    { Authorization: 'Bearer ' + trimmed },
    (options && options.headers) || {},
  );
  let res;
  try {
    res = await fetchWithRetry(f, url, {
      ...(options || {}),
      headers,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    if (err instanceof GoogleDriveError) throw err;
    throw new GoogleDriveError('Нет связи с Google Диском', 'NETWORK');
  }
  const status = Number(res && res.status) || 0;
  const text = await res.text().catch(() => '');
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (err) {
    parsed = null;
  }
  if (res && res.ok) return { status, text, parsed };
  const detail =
    parsed && parsed.error
      ? String(parsed.error.message || parsed.error.status || parsed.error)
      : text.slice(0, 200);
  if (status === 401) {
    throw new GoogleDriveError(
      'Требуется повторная авторизация Google Диска',
      'REAUTH',
      status,
    );
  }
  if (status === 404) {
    const err = new GoogleDriveError(detail || 'Файл не найден в Google Диске', 'NOT_FOUND', status);
    err.notFound = true;
    throw err;
  }
  if (status === 403) {
    throw new GoogleDriveError(
      detail || 'Google Диск: нет доступа (проверьте scope drive.appdata)',
      'FORBIDDEN',
      status,
    );
  }
  if (status === 429) {
    throw new GoogleDriveError('Google Диск: слишком много запросов', 'RATE_LIMIT', status);
  }
  if (status >= 500) {
    throw new GoogleDriveError('Google Диск временно недоступен (' + status + ')', 'SERVER', status);
  }
  throw new GoogleDriveError(detail || 'Ошибка Google Диска (' + status + ')', 'API', status);
}

export async function listGoogleDriveFiles(token, fetchFn) {
  const fields = encodeURIComponent('files(id,name,createdTime,modifiedTime,size,md5Checksum)');
  const q = encodeURIComponent('trashed = false');
  const url =
    GOOGLE_DRIVE_API_BASE +
    '/files?spaces=appDataFolder&q=' +
    q +
    '&fields=' +
    fields +
    '&pageSize=1000&orderBy=' +
    encodeURIComponent('modifiedTime desc');
  const r = await driveRequest(token, url, { method: 'GET' }, fetchFn);
  return r.parsed && Array.isArray(r.parsed.files) ? r.parsed.files : [];
}

export async function validateGoogleDriveToken(token, fetchFn) {
  const fields = encodeURIComponent('files(id)');
  const url =
    GOOGLE_DRIVE_API_BASE +
    '/files?spaces=appDataFolder&pageSize=1&fields=' +
    fields;
  const r = await driveRequest(token, url, { method: 'GET' }, fetchFn);
  return r.parsed && Array.isArray(r.parsed.files);
}

export async function downloadGoogleDriveFile(token, fileId, fetchFn) {
  const id = String(fileId || '').trim();
  if (!id) throw new GoogleDriveError('Не указан файл Google Диска', 'NO_FILE_ID');
  const url =
    GOOGLE_DRIVE_API_BASE + '/files/' + encodeURIComponent(id) + '?alt=media';
  const r = await driveRequest(token, url, { method: 'GET' }, fetchFn);
  return r.text;
}

function makeBoundary() {
  return 'cardminder-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export async function uploadGoogleDriveFile(
  token,
  { fileId, name, content, mimeType, fetchFn } = {},
) {
  const fileName = String(name || GOOGLE_DRIVE_VAULT_NAME);
  const bodyContent = String(content == null ? '' : content);
  const type = String(mimeType || 'application/json');
  const boundary = makeBoundary();
  const metadata = fileId
    ? { name: fileName }
    : { name: fileName, parents: ['appDataFolder'] };
  const multipart =
    '--' +
    boundary +
    '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    '\r\n--' +
    boundary +
    '\r\nContent-Type: ' +
    type +
    '\r\n\r\n' +
    bodyContent +
    '\r\n--' +
    boundary +
    '--';
  const fields = encodeURIComponent('id,name,createdTime,modifiedTime,size,md5Checksum');
  const url = fileId
    ? GOOGLE_DRIVE_UPLOAD_BASE +
      '/files/' +
      encodeURIComponent(fileId) +
      '?uploadType=multipart&fields=' +
      fields
    : GOOGLE_DRIVE_UPLOAD_BASE + '/files?uploadType=multipart&fields=' + fields;
  const r = await driveRequest(
    token,
    url,
    {
      method: fileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'multipart/related; boundary=' + boundary,
      },
      body: multipart,
    },
    fetchFn,
  );
  const data = r.parsed && typeof r.parsed === 'object' ? r.parsed : {};
  return {
    id: String(data.id || fileId || ''),
    name: String(data.name || fileName),
    modifiedTime: data.modifiedTime || null,
    createdTime: data.createdTime || null,
    size: data.size != null ? Number(data.size) : bodyContent.length,
    md5Checksum: data.md5Checksum || null,
  };
}

export async function copyGoogleDriveFile(token, fileId, name, fetchFn) {
  const id = String(fileId || '').trim();
  if (!id) throw new GoogleDriveError('Не указан файл для копии', 'NO_FILE_ID');
  const fields = encodeURIComponent('id,name,createdTime,modifiedTime,size,md5Checksum');
  const url = GOOGLE_DRIVE_API_BASE + '/files/' + encodeURIComponent(id) + '/copy?fields=' + fields;
  const body = JSON.stringify({
    name: String(name || 'cardminder-backup.enc'),
    parents: ['appDataFolder'],
  });
  const r = await driveRequest(
    token,
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    },
    fetchFn,
  );
  const data = r.parsed && typeof r.parsed === 'object' ? r.parsed : {};
  return {
    id: String(data.id || ''),
    name: String(data.name || name || ''),
    modifiedTime: data.modifiedTime || null,
    createdTime: data.createdTime || null,
    size: data.size != null ? Number(data.size) : null,
    md5Checksum: data.md5Checksum || null,
  };
}

export async function deleteGoogleDriveFile(token, fileId, fetchFn) {
  const id = String(fileId || '').trim();
  if (!id) return false;
  const url = GOOGLE_DRIVE_API_BASE + '/files/' + encodeURIComponent(id);
  try {
    await driveRequest(token, url, { method: 'DELETE' }, fetchFn);
    return true;
  } catch (err) {
    if (err && err.notFound) return false;
    throw err;
  }
}

export function makeGoogleBackupName(nowMs = Date.now()) {
  const stamp = new Date(Number(nowMs) || Date.now())
    .toISOString()
    .replace(/[-:.]/g, '');
  return GOOGLE_DRIVE_BACKUP_PREFIX + stamp + '.enc';
}

/**
 * Сохраняет текущий зашифрованный сейф в appDataFolder:
 * - если main-файл уже есть, сначала создаёт его копию cardminder-backup-*.enc;
 * - обновляет/создаёт cardminder-vault.enc;
 * - удаляет старые backup-копии сверх keep.
 */
export async function backupGoogleDriveVault(
  token,
  { content, keep, nowMs, fetchFn } = {},
) {
  const vaultContent = String(content == null ? '' : content);
  if (!isVaultEnvelopeText(vaultContent)) {
    throw new GoogleDriveError('Локальный сейф не является cardminder-vault-v1', 'VAULT_FORMAT');
  }
  const keepCount =
    Number.isInteger(Number(keep)) && Number(keep) > 0
      ? Number(keep)
      : GOOGLE_DRIVE_BACKUP_KEEP;
  const files = await listGoogleDriveFiles(token, fetchFn);
  const main = findGoogleDriveVaultFile(files);
  let backup = null;
  if (main) {
    const backupName = makeGoogleBackupName(nowMs);
    backup = await copyGoogleDriveFile(token, main.id, backupName, fetchFn);
  }
  const uploaded = await uploadGoogleDriveFile(
    token,
    {
      fileId: main ? main.id : '',
      name: GOOGLE_DRIVE_VAULT_NAME,
      content: vaultContent,
      fetchFn,
    },
  );
  let backups = sortGoogleDriveBackups(files);
  if (backup && backup.id) {
    backups = sortGoogleDriveBackups([backup].concat(backups));
  }
  const kept = backups.slice(0, keepCount);
  const removed = [];
  for (const old of backups.slice(keepCount)) {
    if (!old || !old.id) continue;
    try {
      await deleteGoogleDriveFile(token, old.id, fetchFn);
      removed.push(old.id);
    } catch (err) {
      /* ротация не должна ломать сохранённый бэкап */
    }
  }
  return {
    ok: true,
    file: uploaded,
    backup,
    backups: kept,
    removed,
    created: !main,
  };
}

export async function listGoogleDriveBackups(token, fetchFn) {
  const files = await listGoogleDriveFiles(token, fetchFn);
  return sortGoogleDriveBackups(files);
}

export async function restoreGoogleDriveVault(token, { fileId, fetchFn } = {}) {
  let targetId = String(fileId || '').trim();
  let targetName = '';
  if (!targetId) {
    const files = await listGoogleDriveFiles(token, fetchFn);
    const main = findGoogleDriveVaultFile(files);
    if (!main) {
      throw new GoogleDriveError(
        'В Google Диске ещё нет резервной копии сейфа',
        'NOT_FOUND',
      );
    }
    targetId = main.id;
    targetName = main.name;
  }
  const content = await downloadGoogleDriveFile(token, targetId, fetchFn);
  if (!isVaultEnvelopeText(content)) {
    throw new GoogleDriveError('Файл Google Диска не похож на cardminder-vault-v1', 'VAULT_FORMAT');
  }
  return { ok: true, content: String(content).trim(), file: { id: targetId, name: targetName } };
}

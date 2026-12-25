// Google OAuth 2.0: сборка URL, разбор callback, обмен code/refresh через tgcloud.
// Публичный модуль без client secret; секрет передаётся только из приватного
// tgcloud/lib/config.js в серверный эндпоинт (или не используется вообще в
// браузерном implicit-потоке для PWA/APK).

export const GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

export class GoogleOAuthError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'GoogleOAuthError';
    this.code = code || 'GOOGLE_OAUTH_ERROR';
    this.status = status || 0;
  }
}

function getFetchFn(fetchFn) {
  const fn = fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!fn) throw new GoogleOAuthError('fetch недоступен', 'NO_FETCH');
  return fn;
}

function parseQueryOrHash(text, out) {
  const raw = String(text || '').replace(/^[?#]/, '');
  if (!raw) return;
  let params;
  try {
    params = new URLSearchParams(raw);
  } catch (err) {
    return;
  }
  for (const [key, value] of params.entries()) {
    if (out[key] == null || out[key] === '' || out[key] === 0) out[key] = value;
  }
}

/**
 * Разбирает callback URL Google OAuth или вставленный пользователем текст.
 * Поддерживает:
 * - implicit: #access_token=...&expires_in=...&state=...
 * - authorization_code: ?code=...&state=...
 * - полный URL, query/hash-строку, голый code/access_token.
 */
export function parseGoogleOAuthInput(input) {
  const out = {
    code: '',
    access_token: '',
    token_type: '',
    expires_in: 0,
    scope: '',
    state: '',
    error: '',
    error_description: '',
  };
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return normalizeGoogleOAuthPayload(input);
  }
  const text = String(input || '').trim();
  if (!text) return normalizeGoogleOAuthPayload(out);
  // Полный URL или относительный callback URL.
  if (/^(https?:\/\/|\/|#|\?)/i.test(text) || text.includes('access_token=') || text.includes('code=')) {
    let urlText = text;
    if (urlText.startsWith('#')) urlText = 'https://callback.local/' + urlText;
    else if (urlText.startsWith('?')) urlText = 'https://callback.local/' + urlText;
    else if (urlText.startsWith('/')) urlText = 'https://callback.local' + urlText;
    try {
      const u = new URL(urlText);
      parseQueryOrHash(u.search, out);
      parseQueryOrHash(u.hash, out);
    } catch (err) {
      /* ниже попробуем как строку параметров */
    }
    if (!out.code && !out.access_token && !out.error) {
      const hashPos = text.indexOf('#');
      if (hashPos >= 0) parseQueryOrHash(text.slice(hashPos + 1), out);
      const qPos = text.indexOf('?');
      if (qPos >= 0) parseQueryOrHash(text.slice(qPos + 1).split('#')[0], out);
    }
  } else if (text.includes('&') || text.includes('=')) {
    parseQueryOrHash(text, out);
  } else {
    // Голый токен/код: access_token Google начинается с ya29., код — с 4/.
    if (/^ya29\./i.test(text)) out.access_token = text;
    else out.code = text;
  }
  return normalizeGoogleOAuthPayload(out);
}

function normalizeGoogleOAuthPayload(payload) {
  const src = payload && typeof payload === 'object' ? payload : {};
  const expiresRaw = Number(src.expires_in);
  return {
    code: String(src.code || '').trim(),
    access_token: String(src.access_token || src.accessToken || '').trim(),
    token_type: String(src.token_type || src.tokenType || '').trim(),
    expires_in: Number.isFinite(expiresRaw) && expiresRaw > 0 ? Math.round(expiresRaw) : 0,
    scope: String(src.scope || '').trim(),
    state: String(src.state || '').trim(),
    error: String(src.error || '').trim(),
    error_description: String(src.error_description || src.errorDescription || '').trim(),
  };
}

function encodeQuery(params) {
  return Object.keys(params)
    .filter((key) => params[key] != null)
    .map((key) => encodeURIComponent(key) + '=' + encodeURIComponent(String(params[key])))
    .join('&');
}

export function buildGoogleImplicitAuthUrl({ clientId, redirectUri, state, loginHint } = {}) {
  const id = String(clientId || '').trim();
  const redirect = String(redirectUri || '').trim();
  if (!id) throw new GoogleOAuthError('Не указан Google OAuth Client ID', 'NO_CLIENT_ID');
  if (!redirect) throw new GoogleOAuthError('Не указан redirect_uri', 'NO_REDIRECT_URI');
  const params = {
    client_id: id,
    redirect_uri: redirect,
    response_type: 'token',
    scope: GOOGLE_DRIVE_SCOPE,
    include_granted_scopes: 'true',
    state: String(state || ''),
  };
  if (loginHint) params.login_hint = String(loginHint);
  return GOOGLE_OAUTH_AUTH_URL + '?' + encodeQuery(params);
}

export function buildGoogleCodeAuthUrl({ clientId, redirectUri, state, loginHint } = {}) {
  const id = String(clientId || '').trim();
  const redirect = String(redirectUri || '').trim();
  if (!id) throw new GoogleOAuthError('Не указан Google OAuth Client ID', 'NO_CLIENT_ID');
  if (!redirect) throw new GoogleOAuthError('Не указан redirect_uri', 'NO_REDIRECT_URI');
  const params = {
    client_id: id,
    redirect_uri: redirect,
    response_type: 'code',
    scope: GOOGLE_DRIVE_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: String(state || ''),
  };
  if (loginHint) params.login_hint = String(loginHint);
  return GOOGLE_OAUTH_AUTH_URL + '?' + encodeQuery(params);
}

async function tokenRequest({ params, clientId, clientSecret, fetchFn }) {
  const f = getFetchFn(fetchFn);
  if (!clientId || !clientSecret) {
    throw new GoogleOAuthError('Google OAuth не настроен на сервере', 'NOT_CONFIGURED');
  }
  const body = encodeQuery({
    ...(params || {}),
    client_id: clientId,
    client_secret: clientSecret,
  });
  let res;
  try {
    res = await f(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    throw new GoogleOAuthError('Нет связи с Google OAuth', 'NETWORK');
  }
  const status = Number(res && res.status) || 0;
  const text = await res.text().catch(() => '');
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (err) {
    parsed = null;
  }
  if (!res || !res.ok) {
    const rawErr = parsed && parsed.error ? String(parsed.error) : 'HTTP_' + status;
    const desc =
      parsed && parsed.error_description
        ? String(parsed.error_description)
        : parsed && parsed.error
          ? String(parsed.error)
          : 'Ошибка Google OAuth (' + status + ')';
    const code =
      rawErr === 'invalid_grant'
        ? 'GOOGLE_REAUTH'
        : rawErr === 'invalid_client'
          ? 'GOOGLE_CLIENT_CONFIG'
          : 'GOOGLE_TOKEN_ERROR';
    throw new GoogleOAuthError(desc, code, status);
  }
  const data = parsed && typeof parsed === 'object' ? parsed : {};
  const expires = Number(data.expires_in);
  return {
    access_token: String(data.access_token || ''),
    token_type: String(data.token_type || 'Bearer'),
    expires_in: Number.isFinite(expires) && expires > 0 ? Math.round(expires) : 3600,
    scope: String(data.scope || ''),
    refresh_token: data.refresh_token ? String(data.refresh_token) : undefined,
  };
}

export async function exchangeGoogleCode({ code, redirectUri, clientId, clientSecret, fetchFn }) {
  const trimmed = String(code || '').trim();
  if (!trimmed) throw new GoogleOAuthError('Пустой код авторизации', 'NO_CODE');
  if (!redirectUri) throw new GoogleOAuthError('Не указан redirect_uri', 'NO_REDIRECT_URI');
  const tokens = await tokenRequest({
    params: {
      grant_type: 'authorization_code',
      code: trimmed,
      redirect_uri: String(redirectUri),
    },
    clientId,
    clientSecret,
    fetchFn,
  });
  if (!tokens.access_token) throw new GoogleOAuthError('Google не вернул access_token', 'NO_ACCESS_TOKEN');
  if (!tokens.refresh_token) {
    // Для code-потока refresh_token обязателен для автообновления; но не валим
    // обмен, если Google его не прислал — покажем в UI статус «требуется повторная авторизация».
    tokens.refresh_token = undefined;
  }
  return tokens;
}

export async function refreshGoogleAccessToken({ refreshToken, clientId, clientSecret, fetchFn }) {
  const trimmed = String(refreshToken || '').trim();
  if (!trimmed) throw new GoogleOAuthError('Нет refresh_token Google', 'NO_REFRESH_TOKEN');
  const tokens = await tokenRequest({
    params: {
      grant_type: 'refresh_token',
      refresh_token: trimmed,
    },
    clientId,
    clientSecret,
    fetchFn,
  });
  if (!tokens.access_token) throw new GoogleOAuthError('Google не вернул access_token', 'NO_ACCESS_TOKEN');
  return tokens;
}

export function googleTokenExpired(expiresAt, nowMs = Date.now(), skewMs = 60000) {
  const at = Number(expiresAt);
  if (!Number.isFinite(at) || at <= 0) return false;
  return Number(nowMs) + Math.max(0, Number(skewMs) || 0) >= at;
}

function parseProxyInput(rawInput) {
  let input = rawInput;
  if (typeof input === 'string') {
    const text = input.trim();
    if (!text) input = {};
    else {
      try {
        input = JSON.parse(text);
      } catch (err) {
        throw new GoogleOAuthError('Некорректный JSON в теле запроса', 'BAD_JSON');
      }
    }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new GoogleOAuthError('Ожидается JSON-объект', 'BAD_BODY');
  }
  return input;
}

/**
 * Stateless-логика OAuth-прокси (без sdk): используется tgcloud-эндпоинтом и
 * тестируется на mock fetch. Секреты передаются только в options.
 */
export async function handleGoogleOAuthAction(rawInput, options = {}) {
  const input = parseProxyInput(rawInput);
  const action = String(input.action || '').trim();
  const clientId = options.clientId != null ? options.clientId : '';
  const clientSecret = options.clientSecret != null ? options.clientSecret : '';
  const redirectUri = options.redirectUri != null ? options.redirectUri : '';
  const fetchFn = options.fetchFn || options.fetch || null;
  const allowedRedirects = Array.isArray(options.allowedRedirectUris)
    ? options.allowedRedirectUris.filter(Boolean)
    : [redirectUri].filter(Boolean);
  if (!clientId || !clientSecret) {
    throw new GoogleOAuthError('Google OAuth не настроен', 'GOOGLE_NOT_CONFIGURED');
  }
  if (action === 'config') {
    return {
      ok: true,
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: GOOGLE_DRIVE_SCOPE,
    };
  }
  if (action === 'exchange') {
    const requestedRedirect = String(input.redirect_uri || redirectUri).trim();
    if (!allowedRedirects.includes(requestedRedirect)) {
      throw new GoogleOAuthError('Недопустимый redirect_uri', 'BAD_REDIRECT_URI');
    }
    const tokens = await exchangeGoogleCode({
      code: input.code,
      redirectUri: requestedRedirect,
      clientId,
      clientSecret,
      fetchFn,
    });
    return {
      ok: true,
      access_token: tokens.access_token,
      token_type: tokens.token_type,
      expires_in: tokens.expires_in,
      scope: tokens.scope,
      refresh_token: tokens.refresh_token || '',
    };
  }
  if (action === 'refresh') {
    const tokens = await refreshGoogleAccessToken({
      refreshToken: input.refresh_token,
      clientId,
      clientSecret,
      fetchFn,
    });
    return {
      ok: true,
      access_token: tokens.access_token,
      token_type: tokens.token_type,
      expires_in: tokens.expires_in,
      scope: tokens.scope,
    };
  }
  throw new GoogleOAuthError('Неизвестное действие', 'BAD_ACTION');
}

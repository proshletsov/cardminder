// POST /api/googleOAuth — stateless OAuth-прокси Google для Telegram Mini App.
// Секреты (client_id/client_secret) берутся из приватного tgcloud/lib/config.js.
// Файл сейфа и пользовательские данные через эндпоинт не передаются.
// Действия: config (публичный client_id), exchange (code -> tokens), refresh
// (refresh_token -> новый access_token). Ничего не сохраняется на сервере.

import { fetch as sdkFetch, EndpointError } from 'sdk';
import {
  GOOGLE_OAUTH_CLIENT_ID,
  GOOGLE_OAUTH_CLIENT_SECRET,
  GOOGLE_OAUTH_REDIRECT_URI,
} from '../lib/config.js';
import { GoogleOAuthError, handleGoogleOAuthAction } from '../lib/google-oauth.js';

const ALLOWED_REDIRECT_URIS = [
  GOOGLE_OAUTH_REDIRECT_URI,
  'https://proshletsov.github.io/cardminder/',
].filter(Boolean);

export async function handleGoogleOAuthRequest(rawInput, options = {}) {
  const fetchFn =
    options.fetch || options.fetchFn || sdkFetch || (typeof fetch === 'function' ? fetch : null);
  try {
    return await handleGoogleOAuthAction(rawInput, {
      clientId:
        options.clientId != null ? options.clientId : GOOGLE_OAUTH_CLIENT_ID,
      clientSecret:
        options.clientSecret != null
          ? options.clientSecret
          : GOOGLE_OAUTH_CLIENT_SECRET,
      redirectUri:
        options.redirectUri != null ? options.redirectUri : GOOGLE_OAUTH_REDIRECT_URI,
      allowedRedirectUris: options.allowedRedirectUris || ALLOWED_REDIRECT_URIS,
      fetchFn,
    });
  } catch (err) {
    if (err instanceof EndpointError) throw err;
    const code =
      err instanceof GoogleOAuthError
        ? err.code
        : err && err.code
          ? err.code
          : 'GOOGLE_OAUTH_ERROR';
    throw new EndpointError(err && err.message ? err.message : 'Ошибка Google OAuth', {
      code,
    });
  }
}

export default async function (input, ctx) {
  // Доступен любому авторизованному пользователю бота (не только владельцу):
  // платформа проверяет initData, эндпоинт лишь убеждается, что user.id есть.
  // Секреты и пользовательские данные через эндпоинт не сохраняются.
  const userId = Number(ctx?.initData?.user?.id);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new EndpointError('Требуется авторизация Telegram', { code: 'UNAUTHORIZED' });
  }
  return handleGoogleOAuthRequest(input);
}

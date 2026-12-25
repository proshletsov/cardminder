// Unit-тесты Google OAuth-прокси (tgcloud endpoint + lib) на mock fetch.
// Секреты в тесте только фиктивные; реальный config.js не используется в запросах.
// Запуск: node scripts/test-google-oauth.mjs

import assert from 'node:assert/strict';
import * as oauth from '../tgcloud/lib/google-oauth.js';

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(actual, expected, `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}
function errCode(err) {
  return err && (err.code || (err.parameters && err.parameters.code) || '');
}

const FAKE_ID = 'test-client-id.apps.googleusercontent.com';
const FAKE_SECRET = 'GOC' + 'SPX-TEST-FAKE-SECRET-FOR-UNIT-TESTS';
const REDIRECT = 'https://proshletsov.github.io/cardminder/oauth-google.html';

function jsonResponse(status, payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  };
}

/* 1. URL авторизации и разбор callback */
const codeUrl = new URL(
  oauth.buildGoogleCodeAuthUrl({ clientId: FAKE_ID, redirectUri: REDIRECT, state: 'st1' }),
);
eq(codeUrl.origin + codeUrl.pathname, 'https://accounts.google.com/o/oauth2/v2/auth', 'code auth URL');
eq(codeUrl.searchParams.get('client_id'), FAKE_ID, 'code URL client_id');
eq(codeUrl.searchParams.get('redirect_uri'), REDIRECT, 'code URL redirect_uri');
eq(codeUrl.searchParams.get('response_type'), 'code', 'code URL response_type');
eq(codeUrl.searchParams.get('access_type'), 'offline', 'code URL access_type=offline');
eq(codeUrl.searchParams.get('prompt'), 'consent', 'code URL prompt=consent');
eq(codeUrl.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.appdata', 'code URL scope');
eq(codeUrl.searchParams.get('state'), 'st1', 'code URL state');

const tokenUrl = new URL(
  oauth.buildGoogleImplicitAuthUrl({ clientId: FAKE_ID, redirectUri: REDIRECT, state: 'st2' }),
);
eq(tokenUrl.searchParams.get('response_type'), 'token', 'implicit URL response_type=token');
eq(tokenUrl.searchParams.get('state'), 'st2', 'implicit URL state');

let parsed = oauth.parseGoogleOAuthInput(
  REDIRECT + '#access_token=ya29.TEST&token_type=Bearer&expires_in=3599&scope=drive.appdata&state=abc',
);
eq(parsed.access_token, 'ya29.TEST', 'callback hash access_token');
eq(parsed.token_type, 'Bearer', 'callback hash token_type');
eq(parsed.expires_in, 3599, 'callback hash expires_in');
eq(parsed.state, 'abc', 'callback hash state');
parsed = oauth.parseGoogleOAuthInput(REDIRECT + '?code=4/test-code&state=xyz');
eq(parsed.code, '4/test-code', 'callback query code');
eq(parsed.state, 'xyz', 'callback query state');
parsed = oauth.parseGoogleOAuthInput('4/raw-code');
eq(parsed.code, '4/raw-code', 'raw code parse');
parsed = oauth.parseGoogleOAuthInput('ya29.RAWTOKEN');
eq(parsed.access_token, 'ya29.RAWTOKEN', 'raw access token parse');
parsed = oauth.parseGoogleOAuthInput('https://callback/?error=access_denied&error_description=Denied');
eq(parsed.error, 'access_denied', 'callback error parse');
eq(parsed.error_description, 'Denied', 'callback error_description parse');

/* 2. Обмен code через lib на mock fetch */
const requests = [];
let nextTokenResponse = {
  access_token: 'ya29.ACCESS-ONE',
  token_type: 'Bearer',
  expires_in: 3599,
  refresh_token: '1//REFRESH-ONE',
  scope: 'https://www.googleapis.com/auth/drive.appdata',
};
const mockFetch = async (url, opts) => {
  requests.push({ url: String(url), opts });
  return jsonResponse(200, nextTokenResponse);
};
const exchanged = await oauth.exchangeGoogleCode({
  code: '4/test-code',
  redirectUri: REDIRECT,
  clientId: FAKE_ID,
  clientSecret: FAKE_SECRET,
  fetchFn: mockFetch,
});
eq(exchanged.access_token, 'ya29.ACCESS-ONE', 'exchange access_token');
eq(exchanged.refresh_token, '1//REFRESH-ONE', 'exchange refresh_token');
eq(exchanged.expires_in, 3599, 'exchange expires_in');
eq(requests[0].url, 'https://oauth2.googleapis.com/token', 'token endpoint URL');
eq(requests[0].opts.method, 'POST', 'token request POST');
ok(
  String(requests[0].opts.headers['Content-Type']).startsWith('application/x-www-form-urlencoded'),
  'token request content-type',
);
const form = new URLSearchParams(requests[0].opts.body);
eq(form.get('grant_type'), 'authorization_code', 'exchange grant_type');
eq(form.get('code'), '4/test-code', 'exchange code');
eq(form.get('redirect_uri'), REDIRECT, 'exchange redirect_uri');
eq(form.get('client_id'), FAKE_ID, 'exchange client_id');
eq(form.get('client_secret'), FAKE_SECRET, 'exchange client_secret отправлен в Google');
ok(!JSON.stringify(exchanged).includes(FAKE_SECRET), 'ответ обмена не содержит client_secret');

/* 3. Refresh через lib */
nextTokenResponse = {
  access_token: 'ya29.ACCESS-TWO',
  token_type: 'Bearer',
  expires_in: 1800,
  scope: 'https://www.googleapis.com/auth/drive.appdata',
};
const refreshed = await oauth.refreshGoogleAccessToken({
  refreshToken: '1//REFRESH-ONE',
  clientId: FAKE_ID,
  clientSecret: FAKE_SECRET,
  fetchFn: mockFetch,
});
eq(refreshed.access_token, 'ya29.ACCESS-TWO', 'refresh access_token');
eq(refreshed.refresh_token, undefined, 'refresh не возвращает новый refresh_token');
const refreshForm = new URLSearchParams(requests[1].opts.body);
eq(refreshForm.get('grant_type'), 'refresh_token', 'refresh grant_type');
eq(refreshForm.get('refresh_token'), '1//REFRESH-ONE', 'refresh refresh_token');

/* 4. Обработка ошибок без утечки секрета */
const badFetch = async () =>
  jsonResponse(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
const badExchange = await oauth
  .exchangeGoogleCode({
    code: 'bad',
    redirectUri: REDIRECT,
    clientId: FAKE_ID,
    clientSecret: FAKE_SECRET,
    fetchFn: badFetch,
  })
  .then(() => null)
  .catch((err) => err);
ok(badExchange && badExchange.code === 'GOOGLE_REAUTH', 'invalid_grant -> GOOGLE_REAUTH');
ok(!String(badExchange.message).includes(FAKE_SECRET), 'ошибка не содержит secret');
const noCode = await oauth
  .exchangeGoogleCode({ code: '', redirectUri: REDIRECT, clientId: FAKE_ID, clientSecret: FAKE_SECRET, fetchFn: mockFetch })
  .then(() => null)
  .catch((err) => err);
ok(noCode && noCode.code === 'NO_CODE', 'пустой code отклонён');
const netErr = await oauth
  .exchangeGoogleCode({
    code: 'x',
    redirectUri: REDIRECT,
    clientId: FAKE_ID,
    clientSecret: FAKE_SECRET,
    fetchFn: async () => {
      throw new TypeError('network');
    },
  })
  .then(() => null)
  .catch((err) => err);
ok(netErr && netErr.code === 'NETWORK', 'сетевая ошибка -> NETWORK');

/* 5. Endpoint handler: config / exchange / refresh, без secret в config */
const cfgRes = await oauth.handleGoogleOAuthAction(
  { action: 'config' },
  { clientId: FAKE_ID, clientSecret: FAKE_SECRET, redirectUri: REDIRECT },
);
eq(cfgRes.client_id, FAKE_ID, 'config client_id');
eq(cfgRes.redirect_uri, REDIRECT, 'config redirect_uri');
eq(cfgRes.scope, 'https://www.googleapis.com/auth/drive.appdata', 'config scope');
ok(!JSON.stringify(cfgRes).includes(FAKE_SECRET), 'config не содержит client_secret');

nextTokenResponse = {
  access_token: 'ya29.ENDPOINT-ACCESS',
  token_type: 'Bearer',
  expires_in: 3599,
  refresh_token: '1//ENDPOINT-REFRESH',
  scope: 'https://www.googleapis.com/auth/drive.appdata',
};
const epEx = await oauth.handleGoogleOAuthAction(
  { action: 'exchange', code: '4/ep-code', redirect_uri: REDIRECT },
  { clientId: FAKE_ID, clientSecret: FAKE_SECRET, redirectUri: REDIRECT, fetch: mockFetch },
);
eq(epEx.ok, true, 'endpoint exchange ok');
eq(epEx.access_token, 'ya29.ENDPOINT-ACCESS', 'endpoint exchange access_token');
eq(epEx.refresh_token, '1//ENDPOINT-REFRESH', 'endpoint exchange refresh_token');
ok(!JSON.stringify(epEx).includes(FAKE_SECRET), 'endpoint exchange не содержит secret');

const badRedirect = await oauth
  .handleGoogleOAuthAction(
    { action: 'exchange', code: '4/ep-code', redirect_uri: 'https://evil.example/cb' },
    { clientId: FAKE_ID, clientSecret: FAKE_SECRET, redirectUri: REDIRECT, fetch: mockFetch },
  )
  .then(() => null)
  .catch((err) => err);
ok(badRedirect && errCode(badRedirect) === 'BAD_REDIRECT_URI', 'запрещённый redirect_uri отклонён');

const epErr = await oauth
  .handleGoogleOAuthAction(
    { action: 'exchange', code: '4/ep-code', redirect_uri: REDIRECT },
    { clientId: FAKE_ID, clientSecret: FAKE_SECRET, redirectUri: REDIRECT, fetch: badFetch },
  )
  .then(() => null)
  .catch((err) => err);
ok(epErr && errCode(epErr) === 'GOOGLE_REAUTH', 'endpoint invalid_grant -> GOOGLE_REAUTH');
ok(!String(epErr.message).includes(FAKE_SECRET) && !JSON.stringify(epErr.parameters || {}).includes(FAKE_SECRET), 'ошибка endpoint не содержит secret');

nextTokenResponse = {
  access_token: 'ya29.ENDPOINT-REFRESHED',
  token_type: 'Bearer',
  expires_in: 3599,
  scope: 'https://www.googleapis.com/auth/drive.appdata',
};
const epRef = await oauth.handleGoogleOAuthAction(
  { action: 'refresh', refresh_token: '1//ENDPOINT-REFRESH' },
  { clientId: FAKE_ID, clientSecret: FAKE_SECRET, redirectUri: REDIRECT, fetch: mockFetch },
);
eq(epRef.ok, true, 'endpoint refresh ok');
eq(epRef.access_token, 'ya29.ENDPOINT-REFRESHED', 'endpoint refresh access_token');
const badAction = await oauth
  .handleGoogleOAuthAction({ action: 'drop-all' }, { clientId: FAKE_ID, clientSecret: FAKE_SECRET, fetch: mockFetch })
  .then(() => null)
  .catch((err) => err);
ok(badAction && errCode(badAction) === 'BAD_ACTION', 'неизвестное действие отклонено');

/* 6. Ошибки входных данных прокси */
const badJson = await oauth
  .handleGoogleOAuthAction('{not json', { clientId: FAKE_ID, clientSecret: FAKE_SECRET, redirectUri: REDIRECT })
  .then(() => null)
  .catch((err) => err);
ok(badJson && errCode(badJson) === 'BAD_JSON', 'битый JSON -> BAD_JSON');
const badBody = await oauth
  .handleGoogleOAuthAction([], { clientId: FAKE_ID, clientSecret: FAKE_SECRET, redirectUri: REDIRECT })
  .then(() => null)
  .catch((err) => err);
ok(badBody && errCode(badBody) === 'BAD_BODY', 'массив вместо объекта -> BAD_BODY');
const notConfigured = await oauth
  .handleGoogleOAuthAction({ action: 'config' }, { clientId: '', clientSecret: '' })
  .then(() => null)
  .catch((err) => err);
ok(notConfigured && errCode(notConfigured) === 'GOOGLE_NOT_CONFIGURED', 'без client_id/secret -> GOOGLE_NOT_CONFIGURED');

console.log(`ALL GOOGLE OAUTH TESTS PASSED (${checks} assertions)`);

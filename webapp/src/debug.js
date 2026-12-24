// Флаг отладки и логирование подавленных ошибок.
// Включение: ?debug=1 в URL или localStorage.cardminder_debug === '1'.

const STORAGE_KEY = 'cardminder_debug';

function detectDebug() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (window.localStorage.getItem(STORAGE_KEY) === '1') return true;
    }
    if (typeof window !== 'undefined' && window.location) {
      if (/[?&]debug=1(?:&|$)/.test(window.location.search)) return true;
    }
  } catch (err) {
    /* хранилище может быть недоступно */
  }
  return false;
}

const enabled = detectDebug();

export function debugEnabled() {
  return enabled;
}

// Логирует только при включённом debug. Используется вместо «тихого» catch.
export function debugLog(context, err) {
  if (!enabled) return;
  try {
    console.debug('[CardMinder]', context, err === undefined ? '' : err);
  } catch (e) {
    /* console может отсутствовать */
  }
}

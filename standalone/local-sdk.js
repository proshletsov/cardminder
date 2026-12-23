// Браузерный sdk-адаптер для локального бэкенда внутри Android WebView.
// KV хранится в нативном файле через мост CardMinderAndroid (kvLoad/kvSave),
// fallback — localStorage. Уведомления показываются сразу через notifyNow.

const LOCAL_STORAGE_KEY = 'cardminder_local_kv_v1';

let mem = null;

function bridge() {
  try {
    if (typeof window !== 'undefined' && window.CardMinderAndroid) return window.CardMinderAndroid;
  } catch (err) {
    /* noop */
  }
  return null;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function readRaw() {
  const b = bridge();
  if (b && typeof b.kvLoad === 'function') {
    try {
      return String(b.kvLoad() || '{}');
    } catch (err) {
      return '{}';
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(LOCAL_STORAGE_KEY) || '{}';
    }
  } catch (err) {
    /* noop */
  }
  return '{}';
}

function writeRaw(text) {
  const b = bridge();
  if (b && typeof b.kvSave === 'function') {
    const ok = b.kvSave(text);
    if (ok === false) throw new Error('Не удалось сохранить локальные данные');
    return;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_STORAGE_KEY, text);
      return;
    }
  } catch (err) {
    /* noop */
  }
  throw new Error('Локальное хранилище недоступно');
}

function load() {
  if (mem) return mem;
  mem = new Map();
  try {
    const parsed = JSON.parse(readRaw() || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) mem.set(key, value);
    }
  } catch (err) {
    /* повреждённый файл — начинаем с пустого KV */
  }
  return mem;
}

function persist() {
  writeRaw(JSON.stringify(Object.fromEntries(load().entries())));
}

function currentValue(key) {
  const map = load();
  return map.has(key) ? clone(map.get(key)) : null;
}

export const kv = {
  async get(key, _opts) {
    return currentValue(key);
  },
  async getMany(keys, _opts) {
    return (Array.isArray(keys) ? keys : []).map((key) => currentValue(key));
  },
  async set(key, value, _opts) {
    load().set(key, clone(value));
    persist();
    return true;
  },
  async delete(key) {
    const map = load();
    const existed = map.delete(key);
    if (existed) persist();
    return existed;
  },
  async compareAndSwap(key, expected, value, _opts) {
    const current = currentValue(key);
    if (JSON.stringify(current) === JSON.stringify(expected)) {
      load().set(key, clone(value));
      persist();
      return { ok: true, value: clone(value) };
    }
    return { ok: false, value: current };
  },
};

export class InputFile {
  constructor(bytes, filename, opts = {}) {
    this.bytes = bytes;
    this.filename = filename;
    this.type = opts.type;
  }
}

export class EndpointError extends Error {
  constructor(description, parameters = {}) {
    super(description);
    this.description = description;
    this.parameters = parameters;
    this.type = 'ENDPOINT_ERROR';
  }
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function htmlToPlain(text) {
  return decodeEntities(
    String(text || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

let messageSeq = 0;

export const api = {
  async sendMessage(params = {}) {
    messageSeq += 1;
    const text = String(params.text || '');
    const plain = htmlToPlain(text);
    const b = bridge();
    if (b && typeof b.notifyNow === 'function') {
      try {
        b.notifyNow(plain || 'CardMinder');
      } catch (err) {
        /* noop */
      }
    }
    return { message_id: messageSeq, chat: { id: params.chat_id ?? null } };
  },
  async sendDocument(params = {}) {
    messageSeq += 1;
    return { message_id: messageSeq, chat: { id: params.chat_id ?? null } };
  },
  async answerCallbackQuery() {
    return true;
  },
  async editMessageReplyMarkup() {
    return true;
  },
  async editMessageText() {
    return true;
  },
  async setChatMenuButton() {
    return true;
  },
  async setMyCommands() {
    return true;
  },
};

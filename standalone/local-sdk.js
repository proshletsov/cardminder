// Браузерный sdk-адаптер для локального бэкенда внутри Android WebView.
// KV хранится в нативном файле через мост CardMinderAndroid (kvLoad/kvSave),
// fallback — localStorage. Уведомления показываются сразу через notifyNow.

const LOCAL_STORAGE_KEY = 'cardminder_local_kv_v1';
const IDB_NAME = 'cardminder-pwa';
const IDB_STORE = 'kv';
const IDB_RECORD_KEY = 'local_kv_v1';

let mem = null;
let loadPromise = null;
let writeChain = Promise.resolve();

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

function hasIndexedDB() {
  try {
    return typeof indexedDB !== 'undefined' && Boolean(indexedDB);
  } catch (err) {
    return false;
  }
}

function idbOpen() {
  return new Promise(function (resolve, reject) {
    let req;
    try {
      req = indexedDB.open(IDB_NAME, 1);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = function () {
      try {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      } catch (err) {
        /* noop */
      }
    };
    req.onsuccess = function () {
      resolve(req.result);
    };
    req.onerror = function () {
      reject(req.error || new Error('IndexedDB open failed'));
    };
    req.onblocked = function () {
      reject(new Error('IndexedDB blocked'));
    };
  });
}

function idbRead() {
  return idbOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(IDB_RECORD_KEY);
        req.onsuccess = function () {
          resolve(req.result == null ? '{}' : String(req.result));
        };
        req.onerror = function () {
          reject(req.error || new Error('IndexedDB read failed'));
        };
        tx.oncomplete = function () {
          try {
            db.close();
          } catch (err) {
            /* noop */
          }
        };
      } catch (err) {
        try {
          db.close();
        } catch (closeErr) {
          /* noop */
        }
        reject(err);
      }
    });
  });
}

function idbWrite(text) {
  return idbOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const req = store.put(text, IDB_RECORD_KEY);
        req.onsuccess = function () {
          resolve(true);
        };
        req.onerror = function () {
          reject(req.error || new Error('IndexedDB write failed'));
        };
        tx.oncomplete = function () {
          try {
            db.close();
          } catch (err) {
            /* noop */
          }
        };
      } catch (err) {
        try {
          db.close();
        } catch (closeErr) {
          /* noop */
        }
        reject(err);
      }
    });
  });
}

async function readRawAsync() {
  const b = bridge();
  if (b && typeof b.kvLoad === 'function') {
    try {
      return String(b.kvLoad() || '{}');
    } catch (err) {
      return '{}';
    }
  }
  if (hasIndexedDB()) {
    try {
      return await idbRead();
    } catch (err) {
      console.warn('IndexedDB read failed, fallback localStorage', err);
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

async function writeRawAsync(text) {
  const b = bridge();
  if (b && typeof b.kvSave === 'function') {
    const ok = b.kvSave(text);
    if (ok === false) throw new Error('Не удалось сохранить локальные данные');
    return;
  }
  if (hasIndexedDB()) {
    try {
      await idbWrite(text);
      return;
    } catch (err) {
      console.warn('IndexedDB write failed, fallback localStorage', err);
    }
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

function parseKv(text) {
  const map = new Map();
  try {
    const parsed = JSON.parse(text || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) map.set(key, value);
    }
  } catch (err) {
    /* повреждённый файл — начинаем с пустого KV */
  }
  return map;
}

function ensureLoaded() {
  if (mem) return Promise.resolve(mem);
  if (!loadPromise) {
    loadPromise = readRawAsync().then(function (text) {
      mem = parseKv(text);
      return mem;
    });
  }
  return loadPromise;
}

async function persist() {
  const map = await ensureLoaded();
  const text = JSON.stringify(Object.fromEntries(map.entries()));
  const run = writeChain.then(function () {
    return writeRawAsync(text);
  });
  writeChain = run.catch(function () {
    /* ошибка уже вернётся вызывающему */
  });
  return run;
}

export const kv = {
  async get(key, _opts) {
    const map = await ensureLoaded();
    return map.has(key) ? clone(map.get(key)) : null;
  },
  async getMany(keys, _opts) {
    const map = await ensureLoaded();
    return (Array.isArray(keys) ? keys : []).map(function (key) {
      return map.has(key) ? clone(map.get(key)) : null;
    });
  },
  async set(key, value, _opts) {
    const map = await ensureLoaded();
    map.set(key, clone(value));
    await persist();
    return true;
  },
  async delete(key) {
    const map = await ensureLoaded();
    const existed = map.delete(key);
    if (existed) await persist();
    return existed;
  },
  async compareAndSwap(key, expected, value, _opts) {
    const map = await ensureLoaded();
    const current = map.has(key) ? clone(map.get(key)) : null;
    if (JSON.stringify(current) === JSON.stringify(expected)) {
      map.set(key, clone(value));
      await persist();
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

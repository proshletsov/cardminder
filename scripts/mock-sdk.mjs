// Локальный mock SDK для юнит-проверок и failure-injection без облака.

const mem = new Map();
let failOnce = null;
let beforeCasOnce = null;
let mockFetchImpl = null;

/** Подменяет sdk/fetch для тестов эндпоинтов, обращающихся во внешний API. */
export function setMockFetch(fn) {
  mockFetchImpl = typeof fn === 'function' ? fn : null;
}

/** Однократный отказ KV-операции: op = 'get' | 'getMany' | 'set' | 'delete' | 'compareAndSwap'. */
export function failNext(op, predicate) {
  failOnce = { op, predicate: predicate || (() => true) };
}

export function failNextCas(predicate) {
  failOnce = { op: 'compareAndSwap', predicate };
}

export function failNextGet(predicate) {
  failOnce = { op: 'get', predicate };
}

/** Перед следующим compareAndSwap для ключа имитирует запись другого клиента. */
export function beforeNextCas(key, handler) {
  beforeCasOnce = { key, handler };
}

function maybeFail(op, key) {
  if (failOnce && failOnce.op === op && (!failOnce.predicate || failOnce.predicate(key))) {
    failOnce = null;
    throw new Error(`mock KV ${op} failure`);
  }
}

export const sentMessages = [];
export const sentDocuments = [];
export const editedMessages = [];

export class InputFile {
  constructor(bytes, filename, opts = {}) {
    this.bytes = bytes;
    this.filename = filename;
    this.type = opts.type;
  }
}

function copy(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export const kv = {
  _mem: mem,
  _reset() {
    mem.clear();
    sentMessages.length = 0;
    sentDocuments.length = 0;
    editedMessages.length = 0;
    failOnce = null;
    beforeCasOnce = null;
    mockFetchImpl = null;
  },
  _dump() {
    return Object.fromEntries([...mem.entries()].map(([k, v]) => [k, copy(v)]));
  },
  async get(key) {
    maybeFail('get', key);
    return mem.has(key) ? copy(mem.get(key)) : null;
  },
  async getMany(keys) {
    maybeFail('getMany', keys && keys.join(','));
    return keys.map((key) => (mem.has(key) ? copy(mem.get(key)) : null));
  },
  async set(key, value) {
    maybeFail('set', key);
    mem.set(key, copy(value));
    return true;
  },
  async add(key, value, opts) {
    maybeFail('add', key);
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('mock KV add: некорректные опции');
    }
    if (mem.has(key)) return false;
    mem.set(key, copy(value));
    return true;
  },
  async delete(key) {
    maybeFail('delete', key);
    return mem.delete(key);
  },
  async compareAndSwap(key, expected, value) {
    maybeFail('compareAndSwap', key);
    if (beforeCasOnce && beforeCasOnce.key === key) {
      const hook = beforeCasOnce;
      beforeCasOnce = null;
      const current = mem.has(key) ? copy(mem.get(key)) : null;
      const updated = hook.handler(current);
      if (updated !== undefined) mem.set(key, copy(updated));
    }
    const current = mem.has(key) ? mem.get(key) : null;
    if (JSON.stringify(current) === JSON.stringify(expected)) {
      mem.set(key, copy(value));
      return { ok: true, value: copy(value) };
    }
    return { ok: false, value: current === null ? null : copy(current) };
  },
};

export const api = {
  async sendMessage(params) {
    sentMessages.push(params);
    return { message_id: sentMessages.length, chat: { id: params.chat_id } };
  },
  async answerCallbackQuery() {
    return true;
  },
  async editMessageReplyMarkup() {
    return true;
  },
  async editMessageText(params) {
    editedMessages.push(params);
    return true;
  },
  async sendDocument(params) {
    sentDocuments.push(params);
    return { message_id: sentMessages.length + 1, chat: { id: params.chat_id } };
  },
  async setChatMenuButton() {
    return true;
  },
  async setMyCommands() {
    return true;
  },
  async setMyName() {
    return true;
  },
  async setMyShortDescription() {
    return true;
  },
  async setMyDescription() {
    return true;
  },
};

export const fetch = function (input, init) {
  if (!mockFetchImpl) return Promise.reject(new TypeError('fetch недоступен'));
  return Promise.resolve(mockFetchImpl(input, init));
};

export class EndpointError extends Error {
  constructor(description, parameters = {}) {
    super(description);
    this.description = description;
    this.parameters = parameters;
    this.type = 'ENDPOINT_ERROR';
  }
}

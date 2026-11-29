/**
 * DomTrans — online mode: translation cache.
 *
 * A small in-memory LRU sits in front of IndexedDB, so translations survive
 * the service worker going to sleep and the browser restarting: a menu that
 * was translated yesterday costs no request today. Entries expire after 30
 * days and the database is trimmed to the newest `maxEntries`. If IndexedDB
 * can't be opened, the cache quietly works from memory only.
 */

const STORE = 'translations';
const DAY_MS = 24 * 60 * 60 * 1000;
const PRUNE_EVERY_WRITES = 500;

export class TranslationCache {
  /** @type {Map<string, string>} key → translation, least recently used first */
  #memory = new Map();
  /** @type {Promise<IDBDatabase | null> | null} */
  #db = null;
  #writesSincePrune = 0;
  #memoryLimit;
  #maxEntries;
  #ttlMs;
  #dbName;
  #idb;
  #now;

  /**
   * @param {object} [options]
   * @param {number} [options.memoryLimit]
   * @param {number} [options.maxEntries]  Entries kept in IndexedDB.
   * @param {number} [options.ttlMs]
   * @param {string} [options.dbName]
   * @param {IDBFactory | undefined} [options.indexedDB]
   * @param {() => number} [options.now]
   */
  constructor({
    memoryLimit = 2000,
    maxEntries = 20_000,
    ttlMs = 30 * DAY_MS,
    dbName = 'domtrans-online-cache',
    indexedDB = globalThis.indexedDB,
    now = Date.now,
  } = {}) {
    this.#memoryLimit = memoryLimit;
    this.#maxEntries = maxEntries;
    this.#ttlMs = ttlMs;
    this.#dbName = dbName;
    this.#idb = indexedDB;
    this.#now = now;
  }

  /** Changes how long entries are kept; applies to reads and pruning from now on. */
  setTtl(ms) {
    this.#ttlMs = ms;
  }

  /**
   * @param {string[]} keys
   * @returns {Promise<Map<string, string>>} the keys that were found
   */
  async getMany(keys) {
    const found = new Map();
    const missing = [];
    for (const key of new Set(keys)) {
      const value = this.#memory.get(key);
      if (value === undefined) {
        missing.push(key);
      } else {
        this.#remember(key, value); // refresh its LRU position
        found.set(key, value);
      }
    }
    if (!missing.length) return found;

    const db = await this.#open();
    if (!db) return found;
    try {
      const store = db.transaction(STORE, 'readonly').objectStore(STORE);
      const rows = await Promise.all(missing.map((key) => promisify(store.get(key))));
      const oldest = this.#now() - this.#ttlMs;
      rows.forEach((row, i) => {
        if (row && typeof row.v === 'string' && row.at >= oldest) {
          this.#remember(missing[i], row.v);
          found.set(missing[i], row.v);
        }
      });
    } catch {
      // Treat as cache misses.
    }
    return found;
  }

  /** @param {Array<[string, string]>} entries */
  async putMany(entries) {
    if (!entries.length) return;
    for (const [key, value] of entries) this.#remember(key, value);

    const db = await this.#open();
    if (!db) return;
    try {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const at = this.#now();
      for (const [k, v] of entries) store.put({ k, v, at });
      await transactionDone(tx);
    } catch {
      return;
    }

    this.#writesSincePrune += entries.length;
    if (this.#writesSincePrune >= PRUNE_EVERY_WRITES) {
      this.#writesSincePrune = 0;
      await this.#prune(db).catch(() => {});
    }
  }

  #remember(key, value) {
    this.#memory.delete(key);
    this.#memory.set(key, value);
    if (this.#memory.size > this.#memoryLimit) this.#memory.delete(this.#memory.keys().next().value);
  }

  #open() {
    if (!this.#idb) return Promise.resolve(null);
    return (this.#db ??= new Promise((resolve) => {
      let req;
      try {
        req = this.#idb.open(this.#dbName, 1);
      } catch {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE, { keyPath: 'k' }).createIndex('at', 'at');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    }));
  }

  /** Deletes expired entries, then the oldest ones beyond maxEntries. */
  async #prune(db) {
    const tx = db.transaction(STORE, 'readwrite');
    const index = tx.objectStore(STORE).index('at');
    const expired = IDBKeyRange.upperBound(this.#now() - this.#ttlMs, true);
    await deleteWhile(index.openCursor(expired), () => true);

    const excess = (await promisify(index.count())) - this.#maxEntries;
    if (excess > 0) {
      let deleted = 0;
      await deleteWhile(index.openCursor(), () => deleted++ < excess);
    }
    await transactionDone(tx);
  }
}

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Walks a cursor, deleting each record while `keepGoing()` is true. */
function deleteWhile(cursorRequest, keepGoing) {
  return new Promise((resolve, reject) => {
    cursorRequest.onerror = () => reject(cursorRequest.error);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || !keepGoing()) {
        resolve();
        return;
      }
      cursor.delete();
      cursor.continue();
    };
  });
}

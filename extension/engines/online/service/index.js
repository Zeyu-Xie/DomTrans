/**
 * DomTrans — online mode, service-worker side. Puts the cache, the shared
 * request queue and the back-off together behind three calls: translate() for
 * the content scripts, status() for the popup and configure() for the
 * settings (the "online" section of the configuration).
 */
import { Backoff } from './backoff.js';
import { TranslationCache } from './cache.js';
import { LineMismatchError, MAX_ENCODED_CHARS, encodedSize, translateTexts } from './google-client.js';
import { RequestQueue } from './request-queue.js';

const MAX_TEXTS_PER_CALL = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const LANG_CODE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

/**
 * @param {object} config  The "online" section of the configuration (shared/settings.js).
 * @param {object} [deps]  Replaceable for tests.
 * @param {chrome.storage.StorageArea | null} [deps.sessionStorage]
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {IDBFactory} [deps.indexedDB]
 */
export function createOnlineService(
  config,
  {
    sessionStorage = globalThis.chrome?.storage?.session ?? null,
    fetchImpl = (...args) => fetch(...args),
    indexedDB = globalThis.indexedDB,
  } = {}
) {
  const backoff = new Backoff({ storage: sessionStorage });
  const cache = new TranslationCache({ indexedDB });
  const queue = new RequestQueue({
    send: (texts, tl) => translateTexts(texts, tl, { fetchImpl }),
    shouldSplit: (err) => err instanceof LineMismatchError,
    backoff,
    sizeOf: encodedSize,
    maxRequestSize: MAX_ENCODED_CHARS,
  });

  /** Applies the "online" configuration section. New values take effect from the next request on. */
  function configure({ minIntervalMs, backoffBaseSec, backoffMaxMin, cacheDays }) {
    queue.setMinInterval(minIntervalMs);
    backoff.configure({ baseMs: backoffBaseSec * 1000, maxMs: backoffMaxMin * 60_000 });
    cache.setTtl(cacheDays * DAY_MS);
  }
  configure(config);

  /**
   * @param {unknown} texts
   * @param {unknown} tl
   * @returns {Promise<Array<string | null>>} one entry per text; null where there is no translation
   */
  async function translate(texts, tl) {
    if (!Array.isArray(texts) || texts.length > MAX_TEXTS_PER_CALL || typeof tl !== 'string' || !LANG_CODE.test(tl)) {
      throw new TypeError('bad request');
    }
    await backoff.load();

    const normalized = texts.map((t) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim() : ''));
    const keys = normalized.map((t) => `${tl}\u0001${t}`);
    const cached = await cache.getMany(keys.filter((_, i) => normalized[i]));

    const fresh = [];
    const results = await Promise.all(
      normalized.map(async (text, i) => {
        if (!text) return null;
        const hit = cached.get(keys[i]);
        if (hit !== undefined) return hit;
        const translation = await queue.enqueue(text, tl);
        if (translation) fresh.push([keys[i], translation]);
        return translation;
      })
    );
    await cache.putMany(fresh);
    return results;
  }

  /** @returns {Promise<{ pausedForMs: number, pending: number }>} */
  async function status() {
    await backoff.load();
    return { pausedForMs: backoff.remainingMs(), pending: queue.size };
  }

  return { translate, status, configure };
}

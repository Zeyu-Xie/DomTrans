/**
 * DomTrans — online mode: exponential back-off shared by every request.
 *
 * Each failure, whatever its kind, doubles the pause: 30 s, 1 min, 2 min, …
 * up to 15 min. One successful request resets it. The state is kept in
 * chrome.storage.session, so it survives Chrome stopping the idle service
 * worker, which would otherwise reset the pause and let requests through
 * again after 30 seconds.
 */

const DEFAULT_BASE_MS = 30_000;
const DEFAULT_MAX_MS = 15 * 60_000;

export class Backoff {
  #failures = 0;
  #until = 0;
  #loading = null;
  #baseMs;
  #maxMs;
  #storage;
  #key;
  #now;

  /**
   * @param {object} [options]
   * @param {number} [options.baseMs]
   * @param {number} [options.maxMs]
   * @param {chrome.storage.StorageArea | null} [options.storage]  Where to keep the state; null keeps it in memory only.
   * @param {string} [options.storageKey]
   * @param {() => number} [options.now]
   */
  constructor({ baseMs = DEFAULT_BASE_MS, maxMs = DEFAULT_MAX_MS, storage = null, storageKey = 'onlineBackoff', now = Date.now } = {}) {
    this.#baseMs = baseMs;
    this.#maxMs = maxMs;
    this.#storage = storage;
    this.#key = storageKey;
    this.#now = now;
  }

  /** Changes the pauses; applies from the next failure on. */
  configure({ baseMs, maxMs }) {
    this.#baseMs = baseMs;
    this.#maxMs = maxMs;
  }

  /** Reads the saved state. Safe to call many times; only the first call reads. */
  load() {
    return (this.#loading ??= this.#read());
  }

  /** How long requests must still wait; 0 when they may go. */
  remainingMs() {
    return Math.max(0, this.#until - this.#now());
  }

  get failures() {
    return this.#failures;
  }

  /** @returns {Promise<number>} the pause that was started, in ms */
  async recordFailure() {
    await this.load();
    this.#failures += 1;
    const delay = Math.min(this.#baseMs * 2 ** (this.#failures - 1), this.#maxMs);
    this.#until = this.#now() + delay;
    await this.#write();
    return delay;
  }

  async recordSuccess() {
    await this.load();
    if (!this.#failures && !this.#until) return;
    this.#failures = 0;
    this.#until = 0;
    await this.#write();
  }

  async #read() {
    if (!this.#storage) return;
    try {
      const saved = (await this.#storage.get(this.#key))[this.#key];
      if (saved && Number.isFinite(saved.failures) && Number.isFinite(saved.until)) {
        this.#failures = saved.failures;
        this.#until = saved.until;
      }
    } catch {
      // Storage unavailable: start fresh.
    }
  }

  async #write() {
    if (!this.#storage) return;
    try {
      await this.#storage.set({ [this.#key]: { failures: this.#failures, until: this.#until } });
    } catch {
      // Not fatal: the in-memory state still applies while the worker runs.
    }
  }
}

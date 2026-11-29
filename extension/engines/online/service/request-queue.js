/**
 * DomTrans — online mode: the one request queue for the whole browser.
 *
 * Every tab and frame funnels its texts through here, and at most one request
 * is on the way at any time, at most one per `minIntervalMs`:
 *
 *  - a text that is already queued or on its way is shared, not sent twice;
 *  - each request carries as many waiting texts (same target language) as fit
 *    in one URL;
 *  - when `shouldSplit(error)` says a batch can't be matched up (Google merged
 *    lines), the batch is split in half and both halves go first in the
 *    queue, still one request per interval, instead of one request per text;
 *  - any other failure starts the back-off and empties the queue. While
 *    backing off, new texts are refused at once instead of piling up.
 */

/**
 * @typedef {object} Job
 * @property {string} key
 * @property {string} text
 * @property {string} tl
 * @property {Promise<string | null>} promise
 * @property {(value: string | null) => void} resolve
 */

export class RequestQueue {
  /** @type {Job[]} waiting, oldest first */
  #waiting = [];
  /** @type {Job[][]} halves of a split batch, sent before anything else */
  #splitBatches = [];
  /** @type {Map<string, Job>} every job that is waiting or on its way */
  #jobs = new Map();
  #sending = false;
  #timer = null;
  #lastSentAt = -Infinity;
  #o;

  /**
   * @param {object} options
   * @param {(texts: string[], tl: string) => Promise<string[]>} options.send
   * @param {{ remainingMs(): number, recordFailure(): Promise<unknown>, recordSuccess(): Promise<unknown> }} options.backoff
   * @param {(error: unknown) => boolean} [options.shouldSplit]
   * @param {(text: string) => number} options.sizeOf  Size a text adds to a request.
   * @param {number} options.maxRequestSize
   * @param {number} [options.minIntervalMs]
   * @param {number} [options.maxWaiting]  Texts beyond this are refused.
   * @param {() => number} [options.now]
   * @param {(fn: () => void, ms: number) => unknown} [options.setTimer]
   */
  constructor({
    send,
    backoff,
    shouldSplit = () => false,
    sizeOf,
    maxRequestSize,
    minIntervalMs = 1000,
    maxWaiting = 1000,
    now = Date.now,
    setTimer = (fn, ms) => setTimeout(fn, ms),
  }) {
    this.#o = { send, backoff, shouldSplit, sizeOf, maxRequestSize, minIntervalMs, maxWaiting, now, setTimer };
  }

  /** Changes the spacing between requests; applies from the next request on. */
  setMinInterval(ms) {
    this.#o.minIntervalMs = ms;
  }

  /** Number of texts waiting or on their way. */
  get size() {
    return this.#jobs.size;
  }

  /**
   * @param {string} text  Non-empty, whitespace already collapsed.
   * @param {string} tl
   * @returns {Promise<string | null>} the translation, or null if the text was refused or its request failed
   */
  enqueue(text, tl) {
    const key = `${tl}\u0001${text}`;
    const existing = this.#jobs.get(key);
    if (existing) return existing.promise;

    const { backoff, sizeOf, maxRequestSize, maxWaiting } = this.#o;
    if (backoff.remainingMs() > 0 || this.#waiting.length >= maxWaiting || sizeOf(text) > maxRequestSize) {
      return Promise.resolve(null);
    }

    let resolve;
    const promise = new Promise((r) => (resolve = r));
    const job = { key, text, tl, promise, resolve };
    this.#jobs.set(key, job);
    this.#waiting.push(job);
    this.#schedule();
    return promise;
  }

  #schedule() {
    if (this.#sending || this.#timer !== null || !this.#hasWork()) return;
    const { now, minIntervalMs, backoff, setTimer } = this.#o;
    const t = now();
    const wait = Math.max(this.#lastSentAt + minIntervalMs - t, backoff.remainingMs(), 0);
    // Even with no wait, go through a timer so texts from several tabs that
    // arrive at the same moment end up in the same request.
    this.#timer = setTimer(() => {
      this.#timer = null;
      this.#sendNext();
    }, wait);
  }

  async #sendNext() {
    if (this.#sending || !this.#hasWork()) return;
    const { backoff, send, shouldSplit, now } = this.#o;
    if (backoff.remainingMs() > 0) {
      this.#dropAll();
      return;
    }

    const batch = this.#nextBatch();
    this.#sending = true;
    this.#lastSentAt = now();
    try {
      const translations = await send(batch.map((job) => job.text), batch[0].tl);
      await backoff.recordSuccess();
      batch.forEach((job, i) => this.#settle(job, translations[i]));
    } catch (err) {
      if (batch.length > 1 && shouldSplit(err)) {
        const half = Math.ceil(batch.length / 2);
        this.#splitBatches.unshift(batch.slice(0, half), batch.slice(half));
      } else {
        await backoff.recordFailure();
        batch.forEach((job) => this.#settle(job, null));
        this.#dropAll();
      }
    } finally {
      this.#sending = false;
      this.#schedule();
    }
  }

  /** The halves of a split batch first; otherwise the oldest waiting texts for one target language. */
  #nextBatch() {
    if (this.#splitBatches.length) return this.#splitBatches.shift();

    const { sizeOf, maxRequestSize } = this.#o;
    const tl = this.#waiting[0].tl;
    const batch = [];
    const rest = [];
    let size = 0;
    for (const job of this.#waiting) {
      const s = sizeOf(job.text);
      if (job.tl === tl && (!batch.length || size + s <= maxRequestSize)) {
        batch.push(job);
        size += s;
      } else {
        rest.push(job);
      }
    }
    this.#waiting = rest;
    return batch;
  }

  #hasWork() {
    return this.#splitBatches.length > 0 || this.#waiting.length > 0;
  }

  #settle(job, value) {
    this.#jobs.delete(job.key);
    job.resolve(typeof value === 'string' && value ? value : null);
  }

  #dropAll() {
    for (const job of [...this.#splitBatches.flat(), ...this.#waiting]) this.#settle(job, null);
    this.#splitBatches = [];
    this.#waiting = [];
  }
}

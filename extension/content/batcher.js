/*
 * DomTrans — Batcher: collects items and hands them over together.
 *
 * A batch is released once no new item has arrived for `delayMs`, or at the
 * latest `maxWaitMs` after its first item, so a page that never stops
 * changing still gets translated. With `pauseWhenHidden`, nothing is released
 * while the tab is in the background; whatever is waiting goes out as soon as
 * the tab is shown again.
 */
(() => {
  'use strict';

  const NS = globalThis.DomTrans;
  if (NS.Batcher) return;

  class Batcher {
    /** @type {Set<unknown>} */
    #items = new Set();
    #firstAt = 0;
    #timer = 0;
    #heldWhileHidden = false;
    #options;
    #onFlush;
    #doc;

    #onVisibilityChange = () => {
      if (this.#heldWhileHidden && !this.#isHidden()) {
        this.#heldWhileHidden = false;
        this.#release();
      }
    };

    /**
     * @param {{ delayMs: number, maxWaitMs: number, pauseWhenHidden: boolean, maxItems?: number }} options
     * @param {(items: unknown[]) => void} onFlush
     * @param {Document} [doc]
     */
    constructor({ delayMs, maxWaitMs, pauseWhenHidden, maxItems = 2000 }, onFlush, doc = document) {
      this.#options = { delayMs, maxWaitMs: Math.max(maxWaitMs, delayMs), pauseWhenHidden, maxItems };
      this.#onFlush = onFlush;
      this.#doc = doc;
      if (pauseWhenHidden) doc.addEventListener('visibilitychange', this.#onVisibilityChange);
    }

    get size() {
      return this.#items.size;
    }

    add(item) {
      if (!this.#items.size) this.#firstAt = Date.now();
      this.#items.add(item);
      if (this.#items.size > this.#options.maxItems) {
        this.#items.delete(this.#items.values().next().value); // drop the oldest
      }
      if (!this.#heldWhileHidden) this.#schedule();
    }

    /** Drops everything that is waiting. */
    clear() {
      clearTimeout(this.#timer);
      this.#timer = 0;
      this.#items.clear();
      this.#heldWhileHidden = false;
    }

    dispose() {
      this.clear();
      this.#doc.removeEventListener('visibilitychange', this.#onVisibilityChange);
    }

    #schedule() {
      const { delayMs, maxWaitMs } = this.#options;
      const untilDeadline = this.#firstAt + maxWaitMs - Date.now();
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.#release(), Math.max(0, Math.min(delayMs, untilDeadline)));
    }

    #release() {
      clearTimeout(this.#timer);
      this.#timer = 0;
      if (!this.#items.size) return;
      if (this.#options.pauseWhenHidden && this.#isHidden()) {
        this.#heldWhileHidden = true;
        return;
      }
      const batch = [...this.#items];
      this.#items.clear();
      this.#onFlush(batch);
    }

    #isHidden() {
      return this.#doc.visibilityState === 'hidden';
    }
  }

  NS.Batcher = Batcher;
})();

/*
 * DomTrans — ViewportGate: holds text nodes back until the element that holds
 * them is on screen, or within `margin` of it.
 *
 * A closed menu, a collapsed panel or a list far down the page is therefore
 * never sent anywhere. As soon as it becomes visible, even through CSS alone
 * with no DOM change at all, its text is released.
 */
(() => {
  'use strict';

  const NS = globalThis.DomTrans;
  if (NS.ViewportGate) return;

  class ViewportGate {
    /** @type {Map<Element, Set<Text>>} */
    #waiting = new Map();
    #observer;
    #onVisible;
    #maxElements;

    /**
     * @param {{ margin?: string, maxElements?: number }} options
     * @param {(nodes: Text[]) => void} onVisible
     */
    constructor({ margin = '200px', maxElements = 2000 } = {}, onVisible) {
      this.#onVisible = onVisible;
      this.#maxElements = maxElements;
      this.#observer = new IntersectionObserver((entries) => this.#handle(entries), { rootMargin: margin });
    }

    /** @param {Text} node */
    add(node) {
      this.#addTo(node.parentElement, node);
    }

    /** Forgets everything that is waiting. */
    clear() {
      this.#observer.disconnect();
      this.#waiting.clear();
    }

    dispose() {
      this.clear();
    }

    /** @param {IntersectionObserverEntry[]} entries */
    #handle(entries) {
      const released = [];
      for (const entry of entries) {
        const el = entry.target;
        const nodes = this.#waiting.get(el);
        if (!nodes) continue;
        if (entry.isIntersecting) {
          this.#forget(el);
          released.push(...nodes);
        } else if (isBoxless(entry)) {
          // An element with display: contents never intersects anything;
          // watch the nearest ancestor that has a box instead.
          this.#forget(el);
          for (const n of nodes) this.#addTo(el.parentElement, n);
        }
      }
      if (released.length) this.#onVisible(released);
    }

    #addTo(el, node) {
      if (!el) return;
      let nodes = this.#waiting.get(el);
      if (!nodes) {
        if (this.#waiting.size >= this.#maxElements) this.#makeRoom();
        nodes = new Set();
        this.#waiting.set(el, nodes);
        this.#observer.observe(el);
      }
      nodes.add(node);
    }

    #forget(el) {
      this.#waiting.delete(el);
      this.#observer.unobserve(el);
    }

    /** Drops elements that left the page; if that isn't enough, the oldest ones. */
    #makeRoom() {
      for (const el of this.#waiting.keys()) {
        if (!el.isConnected) this.#forget(el);
      }
      while (this.#waiting.size >= this.#maxElements) {
        this.#forget(this.#waiting.keys().next().value);
      }
    }
  }

  /** True only for elements that generate no box at all (display: contents). Hidden elements are not boxless. */
  function isBoxless(entry) {
    const { width, height } = entry.boundingClientRect;
    if (width || height || !entry.target.isConnected) return false;
    return getComputedStyle(entry.target).display === 'contents';
  }

  NS.ViewportGate = ViewportGate;
})();

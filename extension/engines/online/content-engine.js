/*
 * DomTrans — online mode, page side.
 *
 * Texts are handed to the service worker (engines/online/service), which owns
 * the single request queue, the cache and the back-off for the whole browser.
 * Nothing in the page talks to the network. The scheduling policy below asks
 * the controller to send as little as possible.
 */
(() => {
  'use strict';

  const NS = globalThis.DomTrans;
  const { MODES, MESSAGES } = globalThis.DomTransShared;

  /** See SchedulingPolicy in content/contract.js. */
  const POLICY = Object.freeze({
    batchDelayMs: 300, // let a menu or list finish rendering, then send it in one go
    batchMaxWaitMs: 1500,
    onlyVisible: true, // closed menus and off-screen lists cost nothing
    pauseWhenHidden: true, // background tabs send nothing
    skipMostlyNumeric: true, // live prices and clocks would be a new request on every tick
  });

  /** @returns {Engine} See content/contract.js. */
  function createOnlineEngine() {
    return {
      id: MODES.ONLINE,
      policy: POLICY,

      async translate(texts, target) {
        const res = await chrome.runtime.sendMessage({ type: MESSAGES.ONLINE_TRANSLATE, texts, tl: target });
        const list = res && res.ok && Array.isArray(res.translations) ? res.translations : [];
        return texts.map((_, i) => (typeof list[i] === 'string' && list[i] ? list[i] : null));
      },

      // Whether Google is currently rate-limiting is known only to the service
      // worker; the popup asks it directly.
      status: () => ({ state: 'ready' }),

      dispose() {},
    };
  }

  NS.contract.registerEngine(MODES.ONLINE, createOnlineEngine);
})();

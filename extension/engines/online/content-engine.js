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

  /**
   * The scheduling comes from the configuration (section "online"). Its
   * defaults send as little as possible: batches wait for the page to settle,
   * only visible text is sent, background tabs send nothing, and prices and
   * clocks, which would be a new request on every tick, are skipped.
   *
   * @returns {Engine} See content/contract.js.
   */
  function createOnlineEngine({ options }) {
    return {
      id: MODES.ONLINE,
      policy: NS.contract.policyFrom(options),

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

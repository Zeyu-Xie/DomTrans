/*
 * DomTrans — the contract between the page controller (content.js) and the
 * translation engines (engines/<mode>/content-engine.js).
 *
 * Each engine registers a factory here. The controller only ever talks to an
 * engine through the interface below, and the engines never call each other,
 * so the two modes share nothing beyond this file and content/text.js.
 *
 * @typedef {object} SchedulingPolicy  How the controller should feed text to an engine.
 * @property {number}  batchDelayMs      Send a batch once no new text has appeared for this long…
 * @property {number}  batchMaxWaitMs    …but no later than this after the first text of the batch.
 * @property {boolean} onlyVisible       Hold text back until it is on (or near) the screen…
 * @property {number}  visibleMarginPx   …or within this many pixels of it.
 * @property {boolean} pauseWhenHidden   Hold batches while the tab is in the background.
 * @property {boolean} skipMostlyNumeric Ignore text that is mostly digits (prices, clocks, counters).
 *
 * @typedef {object} TranslateContext
 * @property {string} pageLang  The page's own language before Chrome translated it, '' if unknown.
 *
 * @typedef {object} EngineStatus  Shown in the popup; `state` values are engine-specific.
 * @property {string} state
 *
 * @typedef {object} Engine
 * @property {string} id
 * @property {SchedulingPolicy} policy
 * @property {(texts: string[], target: string, context: TranslateContext) => Promise<Array<string|null|symbol>>} translate
 *   Resolves to one entry per text: the translation; null to leave the text as it is; or DEFER
 *   when the engine can't translate yet but will call host.onReady() once it can. If the
 *   promise rejects, every text is treated as null.
 * @property {() => EngineStatus} status
 * @property {() => void} dispose  Stop all work and release resources.
 *
 * @typedef {object} EngineHost  What the controller gives an engine factory.
 * @property {() => void} onReady  Call when text that was DEFERred can be retried.
 * @property {object} options  The engine's own section of the configuration (CONFIG_SCHEMA in shared/settings.js).
 *
 * @typedef {(host: EngineHost) => Engine} EngineFactory
 */
(() => {
  'use strict';

  const NS = (globalThis.DomTrans ??= {});
  if (NS.contract) return;

  /** @type {Map<string, EngineFactory>} */
  const factories = new Map();

  NS.contract = Object.freeze({
    /** Returned by Engine.translate for a text that should be retried after host.onReady(). */
    DEFER: Symbol('DomTrans.DEFER'),

    /** @param {string} id  @param {EngineFactory} factory */
    registerEngine(id, factory) {
      if (factories.has(id)) throw new Error(`DomTrans: engine "${id}" is already registered`);
      factories.set(id, factory);
    },

    /** @param {string} id  @param {EngineHost} host  @returns {Engine} */
    createEngine(id, host) {
      const factory = factories.get(id);
      if (!factory) throw new Error(`DomTrans: unknown engine "${id}"`);
      return factory(host);
    },

    /** The SchedulingPolicy fields of an engine's configuration section. */
    policyFrom(options) {
      const { batchDelayMs, batchMaxWaitMs, onlyVisible, visibleMarginPx, pauseWhenHidden, skipMostlyNumeric } = options;
      return Object.freeze({ batchDelayMs, batchMaxWaitMs, onlyVisible, visibleMarginPx, pauseWhenHidden, skipMostlyNumeric });
    },
  });
})();

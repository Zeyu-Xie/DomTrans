/*
 * DomTrans — on-device mode (Chrome's built-in Translator API, Chrome 138+ on
 * desktop). Everything happens in the page; nothing is sent over the network
 * and there is no rate limit.
 *
 * Translator needs to know the source language. It is taken from the page's
 * own <html lang> (before Chrome rewrote it); text long enough to be detected
 * reliably is checked with Chrome's LanguageDetector, when available, so a
 * stray English sentence on a Swedish page isn't fed to a Swedish model.
 *
 * Chrome only lets a site start using a model right after the user clicked or
 * typed on the page (see model-slot.js). Text that arrives before that is
 * DEFERred; the next click on the page creates the model, and the controller
 * then retries the deferred text.
 */
(() => {
  'use strict';

  const NS = globalThis.DomTrans;
  const { MODES } = globalThis.DomTransShared;
  const { DEFER } = NS.contract;
  const { ModelSlot } = NS.local;

  /** A model that failed to load (e.g. download interrupted) is tried again after this long. */
  const RETRY_FAILED_AFTER_MS = 60_000;
  /** Slot states in which the model may still become ready. */
  const WAITING = new Set(['idle', 'checking', 'needs-gesture', 'creating']);
  /** Events that can carry user activation (pointerup covers touch, where pointerdown doesn't). */
  const GESTURE_EVENTS = ['pointerdown', 'pointerup', 'keydown'];

  /** DomTrans passes Google Translate's language codes; Chrome's models use BCP 47. */
  function toModelLang(code) {
    if (!code) return '';
    const parts = String(code).replace(/_/g, '-').toLowerCase().split('-');
    const base = parts[0];
    if (base === 'zh') return /hant|tw|hk|mo/.test(parts.slice(1).join('-')) ? 'zh-Hant' : 'zh';
    return { iw: 'he', nb: 'no', nn: 'no', tl: 'fil' }[base] ?? base;
  }

  const hasUserActivation = () => globalThis.navigator?.userActivation?.isActive === true;

  /** Calls onGesture() from inside the next click or key press on the page that grants user activation. */
  class GestureWaiter {
    #armed = false;
    #onGesture;
    #target;
    #handler = (event) => {
      if (!event.isTrusted || !hasUserActivation()) return;
      this.disarm();
      this.#onGesture();
    };

    constructor(onGesture, target = globalThis) {
      this.#onGesture = onGesture;
      this.#target = target;
    }

    arm() {
      if (this.#armed) return;
      this.#armed = true;
      for (const type of GESTURE_EVENTS) this.#target.addEventListener(type, this.#handler, { capture: true, passive: true });
    }

    disarm() {
      if (!this.#armed) return;
      this.#armed = false;
      for (const type of GESTURE_EVENTS) this.#target.removeEventListener(type, this.#handler, { capture: true });
    }
  }

  async function detectLanguage(detector, text, minConfidence) {
    try {
      const [best] = await detector.detect(text);
      if (best && best.detectedLanguage !== 'und' && best.confidence >= minConfidence) {
        return toModelLang(best.detectedLanguage);
      }
    } catch {
      // Detection is only a refinement; fall back to the page language.
    }
    return '';
  }

  async function translateOne(translator, text) {
    try {
      const out = await translator.translate(text);
      return typeof out === 'string' && out ? out : null;
    } catch {
      return null;
    }
  }

  /** Stand-in when the browser has no Translator API (older Chrome, mobile, other browsers). */
  function createUnsupportedEngine(policy) {
    return {
      id: MODES.LOCAL,
      policy,
      translate: async (texts) => texts.map(() => null),
      status: () => ({ state: 'unsupported-browser' }),
      dispose() {},
    };
  }

  /**
   * Scheduling and language detection come from the configuration (section
   * "local"). By default nothing waits to be visible, since translating costs
   * no requests, but hidden tabs still pause so no CPU goes to a tab nobody
   * is looking at. Text shorter than detectMinChars is assumed to be in the
   * page's language: detecting a word or two is guesswork.
   *
   * @returns {Engine} See content/contract.js.
   */
  function createLocalEngine(host, apis = globalThis) {
    const { options } = host;
    const policy = NS.contract.policyFrom(options);
    const minDetectChars = options.detectMinChars;
    const minConfidence = options.detectConfidencePct / 100;

    const { Translator, LanguageDetector } = apis;
    if (typeof Translator?.create !== 'function') return createUnsupportedEngine(policy);

    /** @type {Map<string, ModelSlot>} `${source}>${target}` → slot */
    const translators = new Map();
    /** @type {ModelSlot | null} */
    let detector = null;
    /** Page language guessed from its text, when the page doesn't declare one. */
    let inferredPageLang = '';
    /** What the popup reports: the model that was needed last, or a problem. */
    let focus = null;
    let disposed = false;

    const gesture = new GestureWaiter(() => {
      for (const slot of allSlots()) if (slot.state === 'needs-gesture') slot.start();
    });

    function allSlots() {
      return detector ? [...translators.values(), detector] : [...translators.values()];
    }

    function onSlotChange(slot) {
      if (disposed) return;
      if (slot.state === 'needs-gesture') gesture.arm();
      else if (slot.state === 'ready') host.onReady();
    }

    function translatorSlot(source, target) {
      const key = `${source}>${target}`;
      let slot = translators.get(key);
      if (slot && slot.state === 'failed' && Date.now() - slot.failedAt > RETRY_FAILED_AFTER_MS) {
        slot.dispose();
        slot = null;
      }
      if (!slot) {
        slot = new ModelSlot(Translator, { sourceLanguage: source, targetLanguage: target }, onSlotChange);
        translators.set(key, slot);
      }
      return slot;
    }

    async function detectorSlot() {
      if (typeof LanguageDetector?.create !== 'function') return null;
      detector ??= new ModelSlot(LanguageDetector, {}, onSlotChange);
      await detector.prepare(hasUserActivation);
      return detector;
    }

    /**
     * The source language of each text: a language code; DEFER if it can't be
     * known until the language detector is ready; null if it can't be known.
     */
    async function sourcesFor(texts, pageLang) {
      const det = await detectorSlot();
      const detect = det && det.state === 'ready' ? (text) => detectLanguage(det.instance, text, minConfidence) : null;

      let fallback = toModelLang(pageLang) || inferredPageLang;
      if (!fallback && detect) {
        const sample = texts.join('\n');
        if (sample.length >= minDetectChars) fallback = inferredPageLang = await detect(sample);
      }
      const unknown = det && WAITING.has(det.state) ? DEFER : null;
      if (!fallback && unknown === DEFER) focus = { slot: det, source: '' };

      return Promise.all(
        texts.map(async (text) => {
          if (detect && text.length >= minDetectChars) {
            const lang = await detect(text);
            if (lang) return lang;
          }
          return fallback || unknown;
        })
      );
    }

    async function translate(texts, target, { pageLang = '' } = {}) {
      const tl = toModelLang(target);
      const results = new Array(texts.length).fill(null);
      const sources = await sourcesFor(texts, pageLang);
      if (disposed) return results;

      /** @type {Map<string, number[]>} source language → indices of its texts */
      const groups = new Map();
      sources.forEach((source, i) => {
        if (source === DEFER) results[i] = DEFER;
        else if (source && source !== tl) {
          if (!groups.has(source)) groups.set(source, []);
          groups.get(source).push(i);
        }
      });
      if (sources.every((s) => s === null)) focus = { problem: 'unknown-source', target: tl };

      await Promise.all(
        [...groups].map(async ([source, indices]) => {
          const slot = translatorSlot(source, tl);
          await slot.prepare(hasUserActivation);
          if (disposed) return;
          focus = { slot, source, target: tl };
          if (slot.state === 'ready') {
            await Promise.all(indices.map(async (i) => (results[i] = await translateOne(slot.instance, texts[i]))));
          } else if (WAITING.has(slot.state)) {
            for (const i of indices) results[i] = DEFER;
          }
        })
      );
      return results;
    }

    function status() {
      if (!focus) return { state: 'idle' };
      const { slot, source = '', target = '' } = focus;
      if (focus.problem) return { state: focus.problem, target };
      switch (slot.state) {
        case 'ready':
          return { state: 'ready', source, target };
        case 'needs-gesture':
          return { state: 'needs-gesture', source, target };
        case 'creating':
          return slot.progress !== null && slot.progress < 1
            ? { state: 'downloading', progress: slot.progress, source, target }
            : { state: 'preparing', source, target };
        case 'unsupported':
          return { state: 'unsupported-pair', source, target };
        case 'failed':
          return { state: 'failed', source, target };
        default:
          return { state: 'preparing', source, target };
      }
    }

    function dispose() {
      disposed = true;
      gesture.disarm();
      for (const slot of allSlots()) slot.dispose();
      translators.clear();
      detector = null;
    }

    return { id: MODES.LOCAL, policy, translate, status, dispose };
  }

  NS.contract.registerEngine(MODES.LOCAL, (host) => createLocalEngine(host));
  NS.local.toModelLang = toModelLang; // exposed for tests
})();

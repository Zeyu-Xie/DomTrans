/*
 * DomTrans — page controller (content script, loaded after the engines).
 *
 * Does nothing until Chrome's own page translation is on (Chrome marks <html>
 * with class "translated-ltr" / "translated-rtl"). While it is on, text that
 * appears later — menus, pop-ups, lazily loaded lists, text that changes — is
 * filtered, batched and handed to the engine of the selected mode; the result
 * replaces the text in place. When the user picks "Show original", everything
 * this script changed is put back.
 *
 * How text is translated is entirely up to the engine (engines/online or
 * engines/local); this file only knows the interface in content/contract.js.
 * The engine also tells the controller how to feed it (its SchedulingPolicy).
 * Saved changes on the settings page apply at once: the session is rebuilt.
 */
(() => {
  'use strict';

  const NS = globalThis.DomTrans;
  if (!NS || NS.controllerLoaded) return;
  NS.controllerLoaded = true;

  const root = document.documentElement;
  if (!(root instanceof HTMLElement)) return; // XML / SVG documents

  const { DEFAULTS, MESSAGES, CONFIG_KEY, DEFAULT_CONFIG, sanitizeSettings, sanitizeConfig } = globalThis.DomTransShared;
  const { DEFER, createEngine } = NS.contract;
  const { normalizeLang, parentAllowed, splitText, isTranslatableText, isMostlyNumeric, isInTargetScript, forEachTextNode } =
    NS.text;
  const { Batcher, ViewportGate } = NS;

  // ---- tuning (the rest is in the configuration, see shared/settings.js) ---
  const RETRANSLATE_WINDOW_MS = 10_000; // config.general.retranslateLimit applies within this window
  const CACHE_LIMIT = 5000;
  const RECORD_LIMIT = 4000;
  const OPEN_LIMIT = 2000;

  // ---- page state -----------------------------------------------------------
  let settings = { ...DEFAULTS };
  let config = DEFAULT_CONFIG;
  /** @type {Session | null} running while Chrome translation is on and DomTrans is enabled */
  let session = null;
  let dead = false;
  let langBeforeTranslate = null; // normalized <html lang> before Chrome rewrote it; null = unknown
  let translatedCount = 0;
  /** @type {Map<Text, { original: string, translated: string }>} every text this script changed */
  const records = new Map();

  function isChromeTranslated() {
    const c = root.classList;
    return c.contains('translated-ltr') || c.contains('translated-rtl');
  }

  /**
   * Which language to translate into:
   *  1. the language chosen in the popup, if not "auto";
   *  2. otherwise the <html lang> Chrome wrote when it translated the page;
   *  3. otherwise the browser's UI language (Chrome's default translate target).
   */
  function resolveTarget() {
    if (settings.targetLang && settings.targetLang !== 'auto') {
      return normalizeLang(settings.targetLang) || 'en';
    }
    const now = normalizeLang(root.getAttribute('lang'));
    if (now && (langBeforeTranslate === null || now !== langBeforeTranslate)) return now;
    return normalizeLang(chrome.i18n.getUILanguage()) || 'en';
  }

  // ---- applying and undoing translations -----------------------------------
  function applyTranslation(node, original, translatedCore) {
    if (!translatedCore || !node.isConnected || node.nodeValue !== original) return;
    const { lead, core, trail } = splitText(original);
    if (translatedCore === core) return;

    const translated = lead + translatedCore + trail;
    records.set(node, { original, translated });
    node.nodeValue = translated;
    translatedCount++;

    if (records.size > RECORD_LIMIT) {
      for (const n of records.keys()) if (!n.isConnected) records.delete(n);
    }
  }

  /** Puts back every text this script changed. Returns the nodes that are still on the page. */
  function restoreAll() {
    const restored = [];
    for (const [node, rec] of records) {
      if (node.nodeValue !== rec.translated) continue; // the page changed it since
      node.nodeValue = rec.original;
      if (node.isConnected) restored.push(node);
    }
    records.clear();
    return restored;
  }

  // ---- a translation session: one engine, one target language ---------------
  /** The part of the configuration a session for `mode` depends on, as a comparable string. */
  const configFingerprint = (mode, cfg) => JSON.stringify([cfg.general, cfg[mode]]);

  /**
   * Owns everything that depends on the engine: its scheduling (batcher,
   * viewport gate), the per-page cache and the requests on their way.
   * Replaced as a whole when the mode or its configuration changes.
   */
  class Session {
    #cache = new Map(); // `${target}\u0001${core}` → translation
    #inflight = new Map(); // same key → Promise<string | null | DEFER>
    #open = new Set(); // nodes handed to the engine and not translated (yet): queued, on their way, deferred or given up
    #deferred = new Set(); // the open nodes the engine asked to retry once it is ready
    #attempts = new WeakMap(); // node → recent attempt timestamps
    #batcher;
    #gate;
    #disposed = false;

    constructor(mode, target, cfg) {
      this.mode = mode;
      this.target = target;
      this.fingerprint = configFingerprint(mode, cfg);
      this.general = cfg.general;
      this.engine = createEngine(mode, { onReady: () => this.#retryDeferred(), options: cfg[mode] });

      const p = this.engine.policy;
      this.policy = p;
      this.#batcher = new Batcher(
        { delayMs: p.batchDelayMs, maxWaitMs: p.batchMaxWaitMs, pauseWhenHidden: p.pauseWhenHidden },
        (nodes) => this.#translateBatch(nodes)
      );
      this.#gate = p.onlyVisible
        ? new ViewportGate({ margin: `${p.visibleMarginPx}px` }, (nodes) => nodes.forEach((n) => this.#batcher.add(n)))
        : null;
    }

    /** Looks at a text node that appeared or changed, and queues it if it needs translating. */
    consider(node, { retry = false } = {}) {
      const core = this.#coreToTranslate(node);
      if (!core) return;

      // Seen before (e.g. a menu that is rebuilt every time it opens):
      // replace right away, before the browser paints, with no request.
      const hit = this.#cache.get(this.#key(core));
      if (hit !== undefined) {
        this.#apply(node, node.nodeValue, hit);
        return;
      }
      if (!retry && this.#tooManyAttempts(node)) return;
      this.#markOpen(node);
      if (this.#gate) this.#gate.add(node);
      else this.#batcher.add(node);
    }

    /**
     * Stops all queued work and returns the nodes that were handed to the
     * engine but not translated, so they can be tried again (another mode or
     * target language). The cache stays: it is keyed by target language.
     */
    takeOpenNodes() {
      const nodes = [...this.#open].filter((n) => n.isConnected);
      this.#batcher.clear();
      this.#gate?.clear();
      this.#deferred.clear();
      this.#open.clear();
      return nodes;
    }

    /** New target language. Call takeOpenNodes() first. */
    setTarget(target) {
      this.target = target;
    }

    dispose() {
      this.#disposed = true;
      this.takeOpenNodes();
      this.#batcher.dispose();
      this.#gate?.dispose();
      this.engine.dispose();
    }

    /** The text to translate, or '' if this node should be left alone. */
    #coreToTranslate(node) {
      const value = node.nodeValue;
      if (!value || !node.isConnected) return '';
      const rec = records.get(node);
      if (rec && value === rec.translated) return ''; // our own translation
      if (!parentAllowed(node.parentElement)) return '';
      const { core } = splitText(value);
      if (!isTranslatableText(core, this.general.maxTextChars) || isInTargetScript(core, this.target)) return '';
      if (this.policy.skipMostlyNumeric && isMostlyNumeric(core)) return '';
      return core;
    }

    #key(core, target = this.target) {
      return `${target}\u0001${core}`;
    }

    #tooManyAttempts(node) {
      const now = Date.now();
      const recent = (this.#attempts.get(node) || []).filter((t) => now - t < RETRANSLATE_WINDOW_MS);
      const blocked = recent.length >= this.general.retranslateLimit;
      if (!blocked) recent.push(now);
      this.#attempts.set(node, recent);
      return blocked;
    }

    async #translateBatch(nodes) {
      if (this.#disposed) return;
      const target = this.target;

      /** @type {Map<string, Array<{ node: Text, value: string }>>} core → nodes showing it */
      const groups = new Map();
      for (const node of nodes) {
        const core = this.#coreToTranslate(node); // the page may have changed it meanwhile
        if (!core) continue;
        const value = node.nodeValue;
        const hit = this.#cache.get(this.#key(core, target));
        if (hit !== undefined) {
          this.#apply(node, value, hit);
          continue;
        }
        if (!groups.has(core)) groups.set(core, []);
        groups.get(core).push({ node, value });
      }
      if (!groups.size) return;

      // Don't ask twice for text that is already on its way.
      const cores = [...groups.keys()];
      const toRequest = cores.filter((core) => !this.#inflight.has(this.#key(core, target)));
      if (toRequest.length) {
        const request = this.#request(toRequest, target);
        toRequest.forEach((core, i) => {
          const key = this.#key(core, target);
          const promise = request.then((list) => list[i]);
          this.#inflight.set(key, promise);
          promise.then(() => this.#inflight.delete(key));
        });
      }
      const pending = cores.map((core) => this.#inflight.get(this.#key(core, target)));

      await Promise.all(
        cores.map(async (core, i) => {
          const result = await pending[i];
          if (this.#disposed || this.target !== target) return; // switched off or retargeted meanwhile
          for (const { node, value } of groups.get(core)) {
            if (typeof result === 'string') this.#apply(node, value, result);
            else if (result === DEFER) this.#deferred.add(node);
          }
        })
      );
    }

    /** Asks the engine; caches what comes back. Never rejects. */
    async #request(texts, target) {
      let out;
      try {
        out = await this.engine.translate(texts, target, { pageLang: langBeforeTranslate || '' });
      } catch {
        if (!chrome.runtime || !chrome.runtime.id) teardown(); // the extension was reloaded or removed
        return texts.map(() => null);
      }
      return texts.map((text, i) => {
        const result = Array.isArray(out) ? out[i] : null;
        if (typeof result === 'string' && result) {
          this.#cachePut(this.#key(text, target), result);
          return result;
        }
        return result === DEFER ? DEFER : null;
      });
    }

    #cachePut(key, value) {
      this.#cache.set(key, value);
      if (this.#cache.size > CACHE_LIMIT) this.#cache.delete(this.#cache.keys().next().value);
    }

    #apply(node, original, translation) {
      applyTranslation(node, original, translation);
      this.#open.delete(node);
      this.#deferred.delete(node);
    }

    #markOpen(node) {
      this.#open.add(node);
      if (this.#open.size > OPEN_LIMIT) {
        const oldest = this.#open.values().next().value;
        this.#open.delete(oldest);
        this.#deferred.delete(oldest);
      }
    }

    #retryDeferred() {
      if (this.#disposed || !this.#deferred.size) return;
      const nodes = [...this.#deferred];
      this.#deferred.clear();
      for (const node of nodes) this.consider(node, { retry: true });
    }
  }

  // ---- observers ------------------------------------------------------------
  const contentObserver = new MutationObserver((mutations) => {
    if (!session) return;
    for (const m of mutations) {
      if (m.type === 'childList') {
        for (const n of m.addedNodes) forEachTextNode(n, (t) => session.consider(t));
      } else if (m.type === 'characterData' && m.target.nodeType === Node.TEXT_NODE) {
        session.consider(m.target);
      }
    }
  });

  const rootObserver = new MutationObserver(update);

  function start() {
    session = new Session(settings.mode, resolveTarget(), config);
    contentObserver.observe(root, { childList: true, subtree: true, characterData: true });
  }

  function stop() {
    contentObserver.disconnect();
    session.dispose();
    session = null;
    restoreAll();
  }

  /**
   * New mode or target language: undo our translations, then translate again
   * both those nodes and the ones the old setup never finished.
   */
  function redo(change) {
    const nodes = new Set([...restoreAll(), ...session.takeOpenNodes()]);
    contentObserver.takeRecords(); // drop the mutations we just caused
    change();
    for (const node of nodes) session.consider(node, { retry: true });
  }

  function update() {
    if (dead) return;
    const translated = isChromeTranslated();
    if (!translated) langBeforeTranslate = normalizeLang(root.getAttribute('lang'));

    const shouldRun = settings.enabled && translated;
    if (!shouldRun) {
      if (session) stop();
      return;
    }
    if (!session) {
      start();
    } else if (session.mode !== settings.mode || session.fingerprint !== configFingerprint(settings.mode, config)) {
      redo(() => {
        session.dispose();
        session = new Session(settings.mode, resolveTarget(), config);
      });
    } else {
      const target = resolveTarget();
      if (target !== session.target) redo(() => session.setTarget(target));
    }
  }

  function teardown() {
    if (dead) return;
    dead = true;
    contentObserver.disconnect();
    rootObserver.disconnect();
    session?.dispose();
    session = null;
  }

  // ---- wiring ---------------------------------------------------------------
  rootObserver.observe(root, { attributes: true, attributeFilter: ['class', 'lang'] });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || dead) return;
    const next = { ...settings };
    for (const key of Object.keys(DEFAULTS)) {
      if (key in changes) next[key] = changes[key].newValue;
    }
    settings = sanitizeSettings(next);
    if (CONFIG_KEY in changes) config = sanitizeConfig(changes[CONFIG_KEY].newValue);
    update();
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== MESSAGES.STATUS) return false;
    sendResponse({
      enabled: settings.enabled,
      mode: settings.mode,
      chromeTranslated: isChromeTranslated(),
      active: Boolean(session),
      target: session ? session.target : null,
      count: translatedCount,
      engine: session ? session.engine.status() : null,
    });
    return false;
  });

  chrome.storage.sync
    .get({ ...DEFAULTS, [CONFIG_KEY]: null })
    .then((stored) => {
      settings = sanitizeSettings(stored);
      config = sanitizeConfig(stored[CONFIG_KEY]);
    })
    .catch(() => {})
    .finally(update);

  // First look at the page: remember its own language before Chrome touches it.
  if (!isChromeTranslated()) langBeforeTranslate = normalizeLang(root.getAttribute('lang'));
})();

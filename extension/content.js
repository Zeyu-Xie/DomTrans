/*
 * DomTrans — content script
 *
 * Does nothing until Chrome's own page translation is on (Chrome marks <html>
 * with class "translated-ltr" / "translated-rtl"). While it is on, text that
 * appears later — menus, pop-ups, lazily loaded lists, text that changes — is
 * translated in place. When the user picks "Show original", everything this
 * script changed is put back.
 */
(() => {
  'use strict';

  if (globalThis.__domtransLoaded) return;
  globalThis.__domtransLoaded = true;

  const root = document.documentElement;
  if (!(root instanceof HTMLElement)) return; // XML / SVG documents

  // ---- tuning -------------------------------------------------------------
  const BATCH_WINDOW_MS = 60; // collect nodes for this long, then send one request
  const MAX_TEXT_CHARS = 2000; // skip giant text nodes
  const RETRANSLATE_LIMIT = 3; // per text node, within the window below
  const RETRANSLATE_WINDOW_MS = 10000; // stops e.g. live tickers from flooding requests
  const CACHE_LIMIT = 5000;
  const RECORD_LIMIT = 4000;

  // Chrome itself skips these, and so do we.
  const SKIP_SELECTOR = [
    'head', 'script', 'style', 'noscript', 'template', 'textarea',
    'code', 'pre', 'kbd', 'samp', 'var', 'svg', 'math',
    'iframe', 'object', 'embed', 'canvas',
    '.notranslate', '.skiptranslate',
  ].join(',');

  const HAS_LETTER = /\p{L}/u;
  // Text that is already written only in the target language's script is left alone.
  const ALREADY_IN_TARGET = {
    zh: /^(?:\p{Script=Han}|\P{L})+$/u,
    ja: /^(?:\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\P{L})+$/u,
    ko: /^(?:\p{Script=Hangul}|\P{L})+$/u,
  };

  const DEFAULTS = { enabled: true, targetLang: 'auto' };

  // ---- state --------------------------------------------------------------
  let settings = { ...DEFAULTS };
  let active = false;
  let dead = false;
  let langBeforeTranslate = null; // normalized <html lang> before Chrome rewrote it; null = unknown
  let currentTarget = null;
  let translatedCount = 0;

  const cache = new Map(); // `${tl}\u0001${core}` -> translation
  const inflight = new Map(); // same key -> Promise<string|null>
  const records = new Map(); // Text node -> { original, translated }
  const recentAttempts = new WeakMap(); // Text node -> timestamps
  const pending = new Set();
  let batchTimer = 0;

  // ---- language helpers ---------------------------------------------------
  function normalizeLang(code) {
    if (!code) return '';
    const parts = String(code).trim().replace(/_/g, '-').toLowerCase().split('-');
    const base = parts[0];
    if (base === 'zh') return /hant|tw|hk|mo/.test(parts.slice(1).join('-')) ? 'zh-TW' : 'zh-CN';
    if (base === 'nb' || base === 'nn') return 'no';
    if (base === 'he') return 'iw';
    if (base === 'fil') return 'tl';
    return /^[a-z]{2,3}$/.test(base) ? base : '';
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

  function isChromeTranslated() {
    const c = root.classList;
    return c.contains('translated-ltr') || c.contains('translated-rtl');
  }

  // ---- deciding what to translate -----------------------------------------
  function isChromeOutput(el) {
    // Chrome wraps its own translations in <font style="vertical-align: inherit;">
    return el.tagName === 'FONT' && el.style.verticalAlign === 'inherit';
  }

  function parentAllowed(parent) {
    if (!parent) return false;
    if (isChromeOutput(parent)) return false;
    if (parent.closest(SKIP_SELECTOR)) return false;
    if (parent.isContentEditable) return false;
    if (parent.translate === false) return false; // translate="no", inherited
    return true;
  }

  function splitText(value) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(value);
    return { lead: m[1], core: m[2].replace(/\s+/g, ' '), trail: m[3] };
  }

  function tooManyAttempts(node) {
    const now = Date.now();
    const list = (recentAttempts.get(node) || []).filter((t) => now - t < RETRANSLATE_WINDOW_MS);
    const blocked = list.length >= RETRANSLATE_LIMIT;
    if (!blocked) list.push(now);
    recentAttempts.set(node, list);
    return blocked;
  }

  function considerTextNode(node, target) {
    const value = node.nodeValue;
    if (!value) return;

    const rec = records.get(node);
    if (rec && value === rec.translated) return; // our own translation

    if (!parentAllowed(node.parentElement)) return;

    const { core } = splitText(value);
    if (!core || core.length > MAX_TEXT_CHARS || !HAS_LETTER.test(core)) return;

    const sameScript = ALREADY_IN_TARGET[target.slice(0, 2)];
    if (sameScript && sameScript.test(core)) return;

    // Seen before (e.g. a menu that is rebuilt every time it opens):
    // replace right away, before the browser paints, with no request.
    const hit = cache.get(cacheKey(target, core));
    if (hit !== undefined) {
      applyTranslation(node, value, hit);
      return;
    }

    if (tooManyAttempts(node)) return;
    pending.add(node);
    if (!batchTimer) batchTimer = setTimeout(flushBatch, BATCH_WINDOW_MS);
  }

  function collectFrom(node, target) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.isConnected) considerTextNode(node, target);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || !node.isConnected) return;
    if (isChromeOutput(node) || node.closest(SKIP_SELECTOR)) return;

    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        return isChromeOutput(n) || n.matches(SKIP_SELECTOR)
          ? NodeFilter.FILTER_REJECT // skip the whole subtree
          : NodeFilter.FILTER_SKIP;
      },
    });
    for (let t = walker.nextNode(); t; t = walker.nextNode()) considerTextNode(t, target);
  }

  // ---- translating ----------------------------------------------------------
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

  async function flushBatch() {
    batchTimer = 0;
    const nodes = [...pending];
    pending.clear();
    if (!active || dead) return;

    const target = resolveTarget();
    const groups = new Map(); // core text -> [{ node, value }]
    for (const node of nodes) {
      if (!node.isConnected) continue;
      const value = node.nodeValue;
      const { core } = splitText(value);
      if (!core) continue;
      const hit = cache.get(cacheKey(target, core));
      if (hit !== undefined) {
        applyTranslation(node, value, hit);
        continue;
      }
      if (!groups.has(core)) groups.set(core, []);
      groups.get(core).push({ node, value });
    }
    if (!groups.size) return;

    // Don't ask twice for text that is already on its way.
    const toRequest = [...groups.keys()].filter((core) => !inflight.has(cacheKey(target, core)));
    if (toRequest.length) {
      const request = requestTranslations(toRequest, target);
      toRequest.forEach((core, i) => {
        const key = cacheKey(target, core);
        const p = request.then((list) => (list ? list[i] : null));
        inflight.set(key, p);
        p.then(() => inflight.delete(key));
      });
    }

    await Promise.all(
      [...groups].map(async ([core, items]) => {
        const translation = await inflight.get(cacheKey(target, core));
        if (typeof translation !== 'string' || !translation) return;
        if (!active || resolveTarget() !== target) return; // user switched off / changed language meanwhile
        for (const { node, value } of items) applyTranslation(node, value, translation);
      })
    );
  }

  async function requestTranslations(texts, target) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'domtrans:translate', texts, tl: target });
      if (!res || !res.ok || !Array.isArray(res.translations)) return null;
      res.translations.forEach((t, i) => {
        if (typeof t === 'string' && t) cachePut(cacheKey(target, texts[i]), t);
      });
      return res.translations;
    } catch {
      if (!chrome.runtime || !chrome.runtime.id) teardown(); // extension was reloaded or removed
      return null;
    }
  }

  function cacheKey(tl, core) {
    return `${tl}\u0001${core}`;
  }

  function cachePut(key, value) {
    cache.set(key, value);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  }

  // ---- observers ------------------------------------------------------------
  const contentObserver = new MutationObserver((mutations) => {
    if (!active) return;
    const target = resolveTarget();
    for (const m of mutations) {
      if (m.type === 'childList') {
        for (const n of m.addedNodes) collectFrom(n, target);
      } else if (m.type === 'characterData') {
        const n = m.target;
        if (n.nodeType === Node.TEXT_NODE && n.isConnected) considerTextNode(n, target);
      }
    }
  });

  const rootObserver = new MutationObserver(update);

  function start() {
    active = true;
    currentTarget = resolveTarget();
    contentObserver.observe(root, { childList: true, subtree: true, characterData: true });
  }

  function stop() {
    active = false;
    contentObserver.disconnect();
    clearTimeout(batchTimer);
    batchTimer = 0;
    pending.clear();
    restoreAll();
  }

  /** Put back every text this script changed ("Show original"). */
  function restoreAll() {
    for (const [node, rec] of records) {
      if (node.nodeValue === rec.translated) node.nodeValue = rec.original;
    }
    records.clear();
  }

  /** Target language changed while translating: undo ours and redo in the new language. */
  function retarget(target) {
    const redo = [];
    for (const [node, rec] of records) {
      if (node.nodeValue === rec.translated) {
        node.nodeValue = rec.original;
        if (node.isConnected) redo.push(node);
      }
    }
    records.clear();
    contentObserver.takeRecords(); // drop the mutations we just caused
    currentTarget = target;
    for (const node of redo) considerTextNode(node, target);
  }

  function update() {
    if (dead) return;
    const translated = isChromeTranslated();
    if (!translated) langBeforeTranslate = normalizeLang(root.getAttribute('lang'));

    const shouldRun = settings.enabled && translated;
    if (shouldRun && !active) start();
    else if (!shouldRun && active) stop();
    else if (active) {
      const target = resolveTarget();
      if (target !== currentTarget) retarget(target);
    }
  }

  function teardown() {
    if (dead) return;
    dead = true;
    active = false;
    contentObserver.disconnect();
    rootObserver.disconnect();
    clearTimeout(batchTimer);
    pending.clear();
  }

  // ---- wiring ---------------------------------------------------------------
  rootObserver.observe(root, { attributes: true, attributeFilter: ['class', 'lang'] });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const key of Object.keys(DEFAULTS)) {
      if (key in changes) settings[key] = changes[key].newValue ?? DEFAULTS[key];
    }
    update();
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'domtrans:status') return false;
    sendResponse({
      enabled: settings.enabled,
      chromeTranslated: isChromeTranslated(),
      active,
      target: active ? resolveTarget() : null,
      count: translatedCount,
    });
    return false;
  });

  chrome.storage.sync
    .get(DEFAULTS)
    .then((stored) => {
      settings = { ...DEFAULTS, ...stored };
    })
    .catch(() => {})
    .finally(update);

  // First look at the page: remember its own language before Chrome touches it.
  if (!isChromeTranslated()) langBeforeTranslate = normalizeLang(root.getAttribute('lang'));
})();

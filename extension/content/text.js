/*
 * DomTrans — deciding which text is worth translating. Pure helpers with no
 * state; used by the controller for every engine.
 */
(() => {
  'use strict';

  const NS = globalThis.DomTrans;
  if (NS.text) return;

  /** Text longer than this is left alone. */
  const MAX_TEXT_CHARS = 2000;

  /** Text that has digits but fewer letters than this counts as "mostly numeric". */
  const MIN_LETTERS_BESIDE_DIGITS = 4;

  // Chrome itself skips these, and so do we.
  const SKIP_SELECTOR = [
    'head', 'script', 'style', 'noscript', 'template', 'textarea',
    'code', 'pre', 'kbd', 'samp', 'var', 'svg', 'math',
    'iframe', 'object', 'embed', 'canvas',
    '.notranslate', '.skiptranslate',
  ].join(',');

  const HAS_LETTER = /\p{L}/u;
  const LETTERS = /\p{L}/gu;
  const DIGITS = /\p{Nd}/gu;

  // Text written only in the target language's own script is already translated.
  const ONLY_TARGET_SCRIPT = {
    zh: /^(?:\p{Script=Han}|\P{L})+$/u,
    ja: /^(?:\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\P{L})+$/u,
    ko: /^(?:\p{Script=Hangul}|\P{L})+$/u,
  };

  /** Normalizes a language tag to the codes Google Translate uses ('zh-CN', 'iw', 'no' …); '' if invalid. */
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

  /** Chrome wraps its own translations in <font style="vertical-align: inherit;">. */
  function isChromeOutput(el) {
    return el.tagName === 'FONT' && el.style.verticalAlign === 'inherit';
  }

  /** May text directly inside this element be changed? */
  function parentAllowed(parent) {
    if (!parent) return false;
    if (isChromeOutput(parent)) return false;
    if (parent.closest(SKIP_SELECTOR)) return false;
    if (parent.isContentEditable) return false;
    if (parent.translate === false) return false; // translate="no", inherited
    return true;
  }

  /** Splits text into leading whitespace, the text itself (inner whitespace collapsed) and trailing whitespace. */
  function splitText(value) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(value);
    return { lead: m[1], core: m[2].replace(/\s+/g, ' '), trail: m[3] };
  }

  const count = (text, re) => (text.match(re) || []).length;

  /** Has the text any letter at all, and is it short enough to translate? */
  function isTranslatableText(core) {
    return core.length > 0 && core.length <= MAX_TEXT_CHARS && HAS_LETTER.test(core);
  }

  /**
   * Prices, clocks and counters ("123,45 SEK", "17:29 (+1,4 %)") change all the
   * time and gain nothing from translation, but each new value would be a new
   * request.
   */
  function isMostlyNumeric(core) {
    const digits = count(core, DIGITS);
    if (!digits) return false;
    const letters = count(core, LETTERS);
    return letters < MIN_LETTERS_BESIDE_DIGITS || digits >= letters;
  }

  /** Is the text written only in the script of the target language (Chinese, Japanese, Korean)? */
  function isInTargetScript(core, target) {
    const re = ONLY_TARGET_SCRIPT[String(target).slice(0, 2)];
    return Boolean(re && re.test(core));
  }

  /** Calls fn for every text node in `node` (itself included) that isn't inside Chrome's output or a skipped element. */
  function forEachTextNode(node, fn) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.isConnected) fn(node);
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
    for (let t = walker.nextNode(); t; t = walker.nextNode()) fn(t);
  }

  NS.text = Object.freeze({
    normalizeLang,
    parentAllowed,
    splitText,
    isTranslatableText,
    isMostlyNumeric,
    isInTargetScript,
    forEachTextNode,
  });
})();

/*
 * DomTrans — settings and message names shared by every part of the extension.
 *
 * This is a classic script so that one file works everywhere: content scripts
 * list it in manifest.json, the popup loads it with <script>, and the service
 * worker imports it for its side effect. Its only effect is to define
 * globalThis.DomTransShared.
 */
(() => {
  'use strict';

  if (globalThis.DomTransShared) return;

  /** The two translation engines the user can choose between. */
  const MODES = Object.freeze({
    /** Google Translate's free web endpoint, through the service worker's shared queue. */
    ONLINE: 'online',
    /** Chrome's built-in on-device Translator API; nothing leaves the browser. */
    LOCAL: 'local',
  });

  const DEFAULTS = Object.freeze({
    enabled: true,
    targetLang: 'auto',
    mode: MODES.ONLINE,
  });

  const MESSAGES = Object.freeze({
    /** popup → content script (main frame): what is happening on this page? */
    STATUS: 'domtrans:status',
    /** content script → service worker: translate these texts online. */
    ONLINE_TRANSLATE: 'domtrans:online:translate',
    /** popup → service worker: is the online queue paused or busy? */
    ONLINE_STATUS: 'domtrans:online:status',
  });

  const VALID_MODES = new Set(Object.values(MODES));

  /** Settings as stored in chrome.storage.sync, with defaults filled in and invalid values replaced. */
  function sanitizeSettings(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : DEFAULTS.enabled,
      targetLang: typeof s.targetLang === 'string' && s.targetLang ? s.targetLang : DEFAULTS.targetLang,
      mode: VALID_MODES.has(s.mode) ? s.mode : DEFAULTS.mode,
    };
  }

  globalThis.DomTransShared = Object.freeze({ MODES, DEFAULTS, MESSAGES, sanitizeSettings });
})();

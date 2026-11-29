/*
 * DomTrans — settings and message names shared by every part of the extension.
 *
 * This is a classic script so that one file works everywhere: content scripts
 * list it in manifest.json, the popup and the settings page load it with
 * <script>, and the service worker imports it for its side effect. Its only
 * effect is to define globalThis.DomTransShared.
 *
 * There are two kinds of settings, both in chrome.storage.sync:
 *  - quick settings (on/off, engine, target language), changed in the popup
 *    and applied at once; stored as top-level keys;
 *  - the configuration (timings, limits, features), changed on the settings
 *    page and applied when saved; stored under CONFIG_KEY, holding only the
 *    values that differ from the defaults, so improved defaults reach users
 *    who never changed them.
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

  /** Quick settings. */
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

  const CONFIG_KEY = 'config';

  const number = (defaultValue, min, max, unit, extra = {}) =>
    Object.freeze({ type: 'number', default: defaultValue, min, max, unit, ...extra });
  const boolean = (defaultValue) => Object.freeze({ type: 'boolean', default: defaultValue });

  /** How the page controller feeds an engine (see SchedulingPolicy in content/contract.js). */
  const scheduling = (d) => ({
    batchDelayMs: number(d.batchDelayMs, 0, 5000, 'ms'),
    batchMaxWaitMs: number(d.batchMaxWaitMs, 0, 10_000, 'ms', { atLeast: 'batchDelayMs' }),
    onlyVisible: boolean(d.onlyVisible),
    visibleMarginPx: number(200, 0, 3000, 'px', { requires: 'onlyVisible' }),
    pauseWhenHidden: boolean(true),
    skipMostlyNumeric: boolean(d.skipMostlyNumeric),
  });

  /**
   * Every configurable value, by section, in the order the settings page
   * shows them. `general` belongs to the page controller; `online` and
   * `local` to their engines. A number field has a whole-number range and a
   * unit; `atLeast` names a field in the same section it may not be below;
   * `requires` names a boolean field that must be on for it to matter.
   */
  const CONFIG_SCHEMA = Object.freeze({
    general: Object.freeze({
      maxTextChars: number(2000, 100, 10_000, 'chars'),
      retranslateLimit: number(3, 1, 20, 'times'),
    }),
    online: Object.freeze({
      minIntervalMs: number(1000, 200, 60_000, 'ms'),
      ...scheduling({ batchDelayMs: 300, batchMaxWaitMs: 1500, onlyVisible: true, skipMostlyNumeric: true }),
      backoffBaseSec: number(30, 5, 600, 's'),
      backoffMaxMin: number(15, 1, 120, 'min'),
      cacheDays: number(30, 1, 365, 'days'),
    }),
    local: Object.freeze({
      ...scheduling({ batchDelayMs: 50, batchMaxWaitMs: 300, onlyVisible: false, skipMostlyNumeric: false }),
      detectMinChars: number(24, 5, 1000, 'chars'),
      detectConfidencePct: number(70, 10, 100, 'percent'),
    }),
  });

  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  /** Quick settings as stored, with defaults filled in and invalid values replaced. */
  function sanitizeSettings(raw) {
    const s = isObject(raw) ? raw : {};
    return {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : DEFAULTS.enabled,
      targetLang: typeof s.targetLang === 'string' && s.targetLang ? s.targetLang : DEFAULTS.targetLang,
      mode: Object.values(MODES).includes(s.mode) ? s.mode : DEFAULTS.mode,
    };
  }

  function sanitizeValue(field, value) {
    if (field.type === 'boolean') return typeof value === 'boolean' ? value : field.default;
    if (typeof value !== 'number' || !Number.isFinite(value)) return field.default;
    return Math.min(field.max, Math.max(field.min, Math.round(value)));
  }

  /**
   * The full configuration: stored overrides on top of the defaults, every
   * value within its range. Accepts anything (missing, outdated or damaged
   * storage) and returns a frozen object.
   */
  function sanitizeConfig(stored) {
    const src = isObject(stored) ? stored : {};
    const config = {};
    for (const [section, fields] of Object.entries(CONFIG_SCHEMA)) {
      const given = isObject(src[section]) ? src[section] : {};
      const values = {};
      for (const [key, field] of Object.entries(fields)) values[key] = sanitizeValue(field, given[key]);
      for (const [key, field] of Object.entries(fields)) {
        if (field.atLeast) values[key] = Math.max(values[key], values[field.atLeast]);
      }
      config[section] = Object.freeze(values);
    }
    return Object.freeze(config);
  }

  /** What to store for a configuration: only the values that differ from the defaults. */
  function configOverrides(config) {
    const overrides = {};
    for (const [section, fields] of Object.entries(CONFIG_SCHEMA)) {
      for (const [key, field] of Object.entries(fields)) {
        const value = config?.[section]?.[key];
        if (value !== undefined && value !== field.default) (overrides[section] ??= {})[key] = value;
      }
    }
    return overrides;
  }

  globalThis.DomTransShared = Object.freeze({
    MODES,
    DEFAULTS,
    MESSAGES,
    CONFIG_KEY,
    CONFIG_SCHEMA,
    DEFAULT_CONFIG: sanitizeConfig({}),
    sanitizeSettings,
    sanitizeConfig,
    configOverrides,
  });
})();

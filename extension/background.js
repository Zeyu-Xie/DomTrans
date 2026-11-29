/*
 * DomTrans — service worker.
 *
 * Only online mode has work to do here: its shared request queue, cache and
 * back-off live in engines/online/service. On-device mode runs entirely in the
 * page and never messages the worker.
 */
import './shared/settings.js';
import { createOnlineService } from './engines/online/service/index.js';

const { MESSAGES, CONFIG_KEY, DEFAULT_CONFIG, sanitizeConfig } = globalThis.DomTransShared;

const online = createOnlineService(DEFAULT_CONFIG.online);

// Apply the saved configuration before handling any message, and follow it when it is saved again.
const configLoaded = chrome.storage.sync
  .get(CONFIG_KEY)
  .then((stored) => online.configure(sanitizeConfig(stored[CONFIG_KEY]).online))
  .catch(() => {}); // keep the defaults

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && CONFIG_KEY in changes) online.configure(sanitizeConfig(changes[CONFIG_KEY].newValue).online);
});

/** @type {Record<string, (msg: any) => Promise<object>>} */
const handlers = {
  [MESSAGES.ONLINE_TRANSLATE]: async (msg) => ({ ok: true, translations: await online.translate(msg.texts, msg.tl) }),
  [MESSAGES.ONLINE_STATUS]: async () => ({ ok: true, ...(await online.status()) }),
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = msg && Object.hasOwn(handlers, msg.type) ? handlers[msg.type] : null;
  if (!handler) return false;
  configLoaded
    .then(() => handler(msg))
    .then(sendResponse, (err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true; // answer asynchronously
});

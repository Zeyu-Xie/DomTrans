/*
 * DomTrans — service worker.
 *
 * Only online mode has work to do here: its shared request queue, cache and
 * back-off live in engines/online/service. On-device mode runs entirely in the
 * page and never messages the worker.
 */
import './shared/settings.js';
import { createOnlineService } from './engines/online/service/index.js';

const { MESSAGES } = globalThis.DomTransShared;
const online = createOnlineService();

/** @type {Record<string, (msg: any) => Promise<object>>} */
const handlers = {
  [MESSAGES.ONLINE_TRANSLATE]: async (msg) => ({ ok: true, translations: await online.translate(msg.texts, msg.tl) }),
  [MESSAGES.ONLINE_STATUS]: async () => ({ ok: true, ...(await online.status()) }),
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = msg && Object.hasOwn(handlers, msg.type) ? handlers[msg.type] : null;
  if (!handler) return false;
  handler(msg).then(sendResponse, (err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true; // answer asynchronously
});

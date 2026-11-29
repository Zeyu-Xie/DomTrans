'use strict';

const { DEFAULTS, MODES, MESSAGES, sanitizeSettings } = globalThis.DomTransShared;

// Google Translate language codes offered in the menu.
const LANGS = [
  'zh-CN', 'zh-TW', 'en', 'sv', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'nl',
  'da', 'no', 'fi', 'pl', 'ru', 'uk', 'tr', 'ar', 'iw', 'hi', 'th', 'vi', 'id',
  'ms', 'el', 'cs', 'hu', 'ro',
];
// Codes Intl.DisplayNames understands better.
const DISPLAY_CODE = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', iw: 'he', no: 'nb', tl: 'fil' };
// While the popup is open, keep the status current (download progress, back-off countdown).
const REFRESH_MS = 1000;

const msg = (key, subs) => chrome.i18n.getMessage(key, subs) || key;
const uiLang = chrome.i18n.getUILanguage();
const names = new Intl.DisplayNames([uiLang, 'en'], { type: 'language' });
const langName = (code) => {
  try {
    return names.of(DISPLAY_CODE[code] || code) || code;
  } catch {
    return code;
  }
};

const $ = (id) => document.getElementById(id);
const modeInputs = () => [...document.querySelectorAll('input[name="mode"]')];
const selectedMode = () => modeInputs().find((input) => input.checked)?.value ?? DEFAULTS.mode;

async function init() {
  document.documentElement.lang = uiLang;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = msg(el.dataset.i18n);

  const select = $('targetLang');
  select.append(new Option(msg('popupTargetAuto'), 'auto'));
  for (const code of LANGS) select.append(new Option(langName(code), code));

  const settings = sanitizeSettings(await chrome.storage.sync.get(DEFAULTS));
  $('enabled').checked = settings.enabled;
  select.value = LANGS.includes(settings.targetLang) ? settings.targetLang : 'auto';
  for (const input of modeInputs()) input.checked = input.value === settings.mode;
  showNote(settings.mode);

  $('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
  select.addEventListener('change', (e) => save({ targetLang: e.target.value }));
  for (const input of modeInputs()) {
    input.addEventListener('change', () => {
      showNote(input.value);
      save({ mode: input.value });
    });
  }

  await refreshStatus();
  setInterval(refreshStatus, REFRESH_MS);
}

async function save(values) {
  await chrome.storage.sync.set(values);
  setTimeout(refreshStatus, 50);
}

function showNote(mode) {
  $('note').textContent = msg(mode === MODES.LOCAL ? 'popupNoteLocal' : 'popupNoteOnline');
}

/** Asks the content script in the active tab's main frame what is going on. */
async function pageStatus() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id === undefined) return null;
    return await chrome.tabs.sendMessage(tab.id, { type: MESSAGES.STATUS }, { frameId: 0 });
  } catch {
    return null; // no content script here (chrome:// page, or the tab was opened before install)
  }
}

async function refreshStatus() {
  const status = await pageStatus();
  const box = $('status');
  const count = $('countText');

  if (!status) {
    box.dataset.state = 'unknown';
    $('statusText').textContent = msg('popupStatusUnavailable');
    count.hidden = true;
  } else {
    if (!status.enabled) {
      box.dataset.state = 'off';
      $('statusText').textContent = msg('popupStatusDisabled');
    } else if (status.active) {
      box.dataset.state = 'active';
      $('statusText').textContent = msg('popupStatusActive', [langName(status.target)]);
    } else {
      box.dataset.state = 'idle';
      $('statusText').textContent = msg('popupStatusIdle');
    }
    count.hidden = !(status.count > 0);
    if (status.count > 0) count.textContent = msg('popupCount', [String(status.count)]);
  }

  showEngineDetail(await describeEngine(selectedMode(), status));
}

/** @returns {Promise<{ text: string, tone?: 'warn' } | null>} */
async function describeEngine(mode, status) {
  if (mode === MODES.ONLINE) {
    const res = await chrome.runtime.sendMessage({ type: MESSAGES.ONLINE_STATUS }).catch(() => null);
    if (res && res.ok && res.pausedForMs > 0) {
      return { text: msg('popupOnlinePaused', [String(Math.ceil(res.pausedForMs / 1000))]), tone: 'warn' };
    }
    return null;
  }

  // On-device: only the page knows how its models are doing.
  const engine = status && status.mode === MODES.LOCAL ? status.engine : null;
  if (!engine) return null;
  const pair = () => [langName(engine.source), langName(engine.target)];
  switch (engine.state) {
    case 'ready':
      return { text: msg('popupLocalReady', pair()) };
    case 'preparing':
      return { text: msg('popupLocalPreparing') };
    case 'downloading':
      return { text: msg('popupLocalDownloading', [String(Math.round(engine.progress * 100))]) };
    case 'needs-gesture':
      return { text: msg('popupLocalNeedsGesture'), tone: 'warn' };
    case 'unsupported-pair':
      return { text: msg('popupLocalUnsupportedPair', pair()), tone: 'warn' };
    case 'unknown-source':
      return { text: msg('popupLocalUnknownSource'), tone: 'warn' };
    case 'failed':
      return { text: msg('popupLocalFailed'), tone: 'warn' };
    case 'unsupported-browser':
      return { text: msg('popupLocalUnsupportedBrowser'), tone: 'warn' };
    default:
      return null;
  }
}

function showEngineDetail(detail) {
  const el = $('engineText');
  el.hidden = !detail;
  el.textContent = detail ? detail.text : '';
  if (detail && detail.tone) el.dataset.tone = detail.tone;
  else delete el.dataset.tone;
}

init();

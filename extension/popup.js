'use strict';

const DEFAULTS = { enabled: true, targetLang: 'auto' };

// Google Translate language codes offered in the menu.
const LANGS = [
  'zh-CN', 'zh-TW', 'en', 'sv', 'ja', 'ko', 'de', 'fr', 'es', 'pt', 'it', 'nl',
  'da', 'no', 'fi', 'pl', 'ru', 'uk', 'tr', 'ar', 'iw', 'hi', 'th', 'vi', 'id',
  'ms', 'el', 'cs', 'hu', 'ro',
];
// Codes Intl.DisplayNames understands better.
const DISPLAY_CODE = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', iw: 'he', no: 'nb', tl: 'fil' };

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

async function init() {
  document.documentElement.lang = uiLang;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = msg(el.dataset.i18n);

  const select = $('targetLang');
  select.append(new Option(msg('popupTargetAuto'), 'auto'));
  for (const code of LANGS) select.append(new Option(langName(code), code));

  const settings = await chrome.storage.sync.get(DEFAULTS);
  $('enabled').checked = settings.enabled !== false;
  select.value = LANGS.includes(settings.targetLang) ? settings.targetLang : 'auto';

  $('enabled').addEventListener('change', async (e) => {
    await chrome.storage.sync.set({ enabled: e.target.checked });
    setTimeout(refreshStatus, 50);
  });
  select.addEventListener('change', async (e) => {
    await chrome.storage.sync.set({ targetLang: e.target.value });
    setTimeout(refreshStatus, 50);
  });

  await refreshStatus();
}

async function refreshStatus() {
  const box = $('status');
  const text = $('statusText');
  const count = $('countText');
  count.hidden = true;

  let status = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id !== undefined) {
      status = await chrome.tabs.sendMessage(tab.id, { type: 'domtrans:status' }, { frameId: 0 });
    }
  } catch {
    status = null; // no content script here (chrome:// page, or the tab was opened before install)
  }

  if (!status) {
    box.dataset.state = 'unknown';
    text.textContent = msg('popupStatusUnavailable');
    return;
  }

  if (!status.enabled) {
    box.dataset.state = 'off';
    text.textContent = msg('popupStatusDisabled');
  } else if (status.active) {
    box.dataset.state = 'active';
    text.textContent = msg('popupStatusActive', [langName(status.target)]);
  } else {
    box.dataset.state = 'idle';
    text.textContent = msg('popupStatusIdle');
  }

  if (status.count > 0) {
    count.hidden = false;
    count.textContent = msg('popupCount', [String(status.count)]);
  }
}

init();

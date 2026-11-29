/*
 * DomTrans end-to-end test.
 *
 * Loads the extension into a real Chromium, opens test/test-page.html and
 * checks every behaviour. Two things are simulated, because a headless browser
 * can't do them:
 *   - Chrome's own page translation: the test adds class="translated-ltr" and
 *     rewrites <html lang>, exactly what Chrome does when it translates.
 *   - Google Translate: requests go to a local mock that answers in Google's
 *     format, returning "[<target>]<original>" so results are easy to check.
 *     Text containing FEL500 makes the mock answer HTTP 500.
 *
 * On-device mode is checked as far as a test browser allows: it has the
 * Translator API but can't download language models, so the tests check that
 * switching to it restores online translations and sends nothing to Google.
 * The on-device engine itself is covered by test/unit/local-engine.test.mjs.
 *
 * Run:  npm install && npx playwright install chromium && npm test
 * Show the browser window:  HEADED=1 npm test
 */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT_SRC = path.resolve(here, '../extension');
const TEST_PAGE = path.join(here, 'test-page.html');
const GOOGLE = 'https://translate.googleapis.com/translate_a/single';

// ---------------------------------------------------------------------------
// Mock server: serves the test page and a fake Google Translate endpoint.
// ---------------------------------------------------------------------------
const requests = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/translate_a/single') {
    const q = url.searchParams.get('q') ?? '';
    const tl = url.searchParams.get('tl');
    requests.push({ q, tl, at: Date.now() });
    if (q.includes('FEL500')) {
      res.writeHead(500, { 'access-control-allow-origin': '*' }).end();
      return;
    }
    const lines = q.split('\n');
    let out = lines.map((l) => `[${tl}]${l}`);
    // Simulate Google merging lines, to exercise the one-by-one fallback.
    if (q.includes('SAMMANFOGA') && lines.length > 1) out = [out.join(' ')];
    const segments = out.map((t, i) => [t + (i < out.length - 1 ? '\n' : ''), lines[i] ?? '', null, null, 10]);
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify([segments, null, 'sv']));
    return;
  }
  if (url.pathname === '/' || url.pathname === '/test-page.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(await fs.readFile(TEST_PAGE));
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// ---------------------------------------------------------------------------
// Copy of the extension that talks to the mock instead of Google.
// ---------------------------------------------------------------------------
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'domtrans-test-'));
const extDir = path.join(tmp, 'extension');
await fs.cp(EXT_SRC, extDir, { recursive: true });
const clientPath = path.join(extDir, 'engines/online/service/google-client.js');
const client = await fs.readFile(clientPath, 'utf8');
assert.ok(client.includes(GOOGLE), 'google-client.js endpoint not found');
await fs.writeFile(clientPath, client.replace(GOOGLE, `${BASE}/translate_a/single`));
const manifestPath = path.join(extDir, 'manifest.json');
const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
manifest.host_permissions.push('http://127.0.0.1/*');
await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

const context = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chromium' }),
  headless: !process.env.HEADED,
  locale: 'en-US',
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, '--lang=en-US'],
});

let [worker] = context.serviceWorkers();
if (!worker) worker = await context.waitForEvent('serviceworker');
const extId = new URL(worker.url()).host;

const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e));
await page.goto(`${BASE}/test-page.html`);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What Chrome does when it translates: class on <html>, then rewrite lang. */
const chromeTranslate = (lang = 'zh-CN', rewriteLang = true) =>
  page.evaluate(
    ([lang, rewriteLang]) => {
      const h = document.documentElement;
      h.classList.add('translated-ltr');
      if (rewriteLang) h.setAttribute('lang', lang);
    },
    [lang, rewriteLang]
  );

/** What Chrome does on "Show original". */
const chromeShowOriginal = () =>
  page.evaluate(() => {
    const h = document.documentElement;
    h.classList.remove('translated-ltr');
    h.setAttribute('lang', 'sv');
  });

const texts = (selector) =>
  page.evaluate((s) => [...document.querySelectorAll(s)].map((e) => e.textContent.trim()), selector);

const waitForPrefix = (selector, prefix, timeout = 6000) =>
  page.waitForFunction(
    ([s, p]) => {
      const els = [...document.querySelectorAll(s)];
      return els.length > 0 && els.every((e) => e.textContent.trim().startsWith(p));
    },
    [selector, prefix],
    { timeout }
  );

const closeMenu = () => page.evaluate(() => document.getElementById('menu')?.remove());
const openMenu = () => page.click('#btn-menu');
/** Online mode only translates what is on screen; text added above can push the menu down. */
const scrollToMenu = () => page.evaluate(() => document.getElementById('menu')?.scrollIntoView({ block: 'center' }));

/**
 * Scrolls to the top and adds HTML there, so it is on screen. (Online mode
 * holds off-screen text back until it is scrolled into view.)
 */
const addOnScreen = (html) =>
  page.evaluate((h) => {
    window.scrollTo(0, 0);
    document.querySelector('main').insertAdjacentHTML('afterbegin', h);
  }, html);

const waitUntil = async (condition, timeout = 6000) => {
  const end = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(50);
  }
};

/** Same message popup.js sends, sent from the extension's service worker to the test page. */
const pageStatus = () =>
  worker.evaluate(async () => {
    for (const tab of await chrome.tabs.query({})) {
      try {
        const res = await chrome.tabs.sendMessage(tab.id, { type: 'domtrans:status' }, { frameId: 0 });
        if (res) return res;
      } catch {}
    }
    return null;
  });

const openPopup = async () => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  return popup;
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------------------------------------------------------------------------
// Tests (run in order; later ones build on earlier state)
// ---------------------------------------------------------------------------
test('on-device is the default engine and comes first in the popup', async () => {
  const popup = await openPopup();
  assert.deepEqual(await popup.$$eval('input[name="mode"]', (inputs) => inputs.map((i) => i.value)), ['local', 'online']);
  assert.equal(await popup.isChecked('input[name="mode"][value="local"]'), true);
  assert.equal((await pageStatus()).mode, 'local');

  // Most tests below are about online mode, which talks to the mock Google.
  await popup.check('input[name="mode"][value="online"]');
  await popup.close();
  await page.bringToFront();
  for (let i = 0; i < 40 && (await pageStatus()).mode !== 'online'; i++) await sleep(50);
  assert.equal((await pageStatus()).mode, 'online');
});

test('does nothing while Chrome translation is off', async () => {
  await openMenu();
  await sleep(400);
  assert.deepEqual(await texts('#menu li'), ['Inställningar', 'Mitt konto', 'Kontoöversikt', 'Byt lösenord', 'Logga ut']);
  assert.equal(requests.length, 0);
  await closeMenu();
});

test('translates a menu opened after Chrome translated the page (one batched request)', async () => {
  await chromeTranslate('zh-CN');
  await openMenu();
  await waitForPrefix('#menu li', '[zh-CN]');
  assert.deepEqual(await texts('#menu li'), [
    '[zh-CN]Inställningar', '[zh-CN]Mitt konto', '[zh-CN]Kontoöversikt', '[zh-CN]Byt lösenord', '[zh-CN]Logga ut',
  ]);
  assert.equal(requests.length, 1, 'all menu items should go out in one request');
  assert.equal(requests[0].q.split('\n').length, 5);
});

test('a rebuilt menu is translated instantly from cache, before the next paint', async () => {
  const before = requests.length;
  const result = await page.evaluate(async () => {
    const btn = document.getElementById('btn-menu');
    btn.click(); // close
    btn.click(); // open again: brand-new nodes
    await new Promise((r) => requestAnimationFrame(r));
    return [...document.querySelectorAll('#menu li')].map((li) => li.textContent);
  });
  assert.ok(result.every((t) => t.startsWith('[zh-CN]')), JSON.stringify(result));
  assert.equal(requests.length, before, 'no network request expected');
  await closeMenu();
});

test('translates content that appears after a delay (toast)', async () => {
  await page.click('#btn-toast');
  await page.waitForSelector('#toast');
  await waitForPrefix('#toast', '[zh-CN]');
});

test('translates lazily loaded list items', async () => {
  await page.click('#btn-more');
  await waitForPrefix('#feed li', '[zh-CN]');
  assert.equal((await texts('#feed li')).length, 5);
});

test('translates text that is replaced after load', async () => {
  await page.click('#btn-status');
  await waitForPrefix('#status-label', '[zh-CN]Ordern är genomförd');
});

test('translates a text node whose value changes in place (characterData)', async () => {
  await page.evaluate(() => {
    document.querySelector('#feed li').firstChild.nodeValue = 'Kursen har ändrats';
  });
  await waitForPrefix('#feed li:first-child', '[zh-CN]Kursen har ändrats');
});

test('leaves code, textarea, contenteditable and .notranslate alone', async () => {
  await page.click('#btn-form');
  await waitForPrefix('.form-title', '[zh-CN]');
  await sleep(300);
  assert.deepEqual(await texts('.form-code'), ['const svar = "Hej världen";']);
  assert.equal(await page.inputValue('.form-textarea'), 'Hej då');
  assert.deepEqual(await texts('.form-editable'), ['Redigerbar rad']);
  assert.deepEqual(await texts('.form-notranslate'), ['Klassen notranslate skyddar den här raden']);
});

test('respects translate="no"', async () => {
  await page.click('#btn-protected');
  await sleep(500);
  assert.deepEqual(await texts('.protected-text'), ['Den här rutan har translate="no" och ska inte översättas.']);
});

test("skips text Chrome already translated (<font style=\"vertical-align: inherit\">)", async () => {
  const before = requests.length;
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.id = 'chrome-output';
    p.innerHTML = '<font style="vertical-align: inherit;"><font style="vertical-align: inherit;">Already translated by Chrome</font></font>';
    document.querySelector('main').append(p);
  });
  await sleep(400);
  assert.deepEqual(await texts('#chrome-output'), ['Already translated by Chrome']);
  assert.equal(requests.length, before);
});

test('splits the batch if Google merges lines', async () => {
  await addOnScreen('<div id="merge-test"><p>SAMMANFOGA första raden</p><p>SAMMANFOGA andra raden</p></div>');
  await waitForPrefix('#merge-test p', '[zh-CN]');
  assert.deepEqual(await texts('#merge-test p'), ['[zh-CN]SAMMANFOGA första raden', '[zh-CN]SAMMANFOGA andra raden']);
});

test('sends at most one request per second, however fast new text appears', async () => {
  const before = requests.length;
  await page.evaluate(async () => {
    const box = document.createElement('div');
    box.id = 'burst';
    document.querySelector('main').prepend(box);
    for (const word of ['ett', 'två', 'tre']) {
      const p = document.createElement('p');
      p.textContent = `Snabb uppdatering nummer ${word}`;
      box.append(p);
      await new Promise((r) => setTimeout(r, 450));
    }
  });
  await waitForPrefix('#burst p', '[zh-CN]');
  const sent = requests.slice(before);
  assert.ok(sent.length >= 1 && sent.length <= 3, `${sent.length} requests`);
  for (let i = 1; i < sent.length; i++) {
    assert.ok(sent[i].at - sent[i - 1].at >= 950, `two requests only ${sent[i].at - sent[i - 1].at} ms apart`);
  }
});

test('skips mostly-numeric text (prices, clocks)', async () => {
  const before = requests.length;
  await addOnScreen('<p id="price">123,45 SEK</p><p id="clock">17:29 idag</p>');
  await sleep(1500);
  assert.deepEqual(await texts('#price, #clock'), ['123,45 SEK', '17:29 idag']);
  assert.equal(requests.length, before);
});

test('holds hidden content back until it is shown', async () => {
  const before = requests.length;
  await addOnScreen('<div id="later" hidden><p>Den här texten syns först senare</p></div>');
  await sleep(1500);
  assert.equal(requests.length, before, 'hidden text must not be sent');
  await page.evaluate(() => (document.getElementById('later').hidden = false));
  await waitForPrefix('#later p', '[zh-CN]');
});

test('holds off-screen content back until it is scrolled into view', async () => {
  const before = requests.length;
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelector('main').insertAdjacentHTML(
      'beforeend',
      '<div id="far-away" style="margin-top: 3000px"><p>Längst ner på sidan</p></div>'
    );
  });
  await sleep(1500);
  assert.equal(requests.length, before, 'off-screen text must not be sent');
  await page.evaluate(() => document.getElementById('far-away').scrollIntoView());
  await waitForPrefix('#far-away p', '[zh-CN]');
  await page.evaluate(() => {
    document.getElementById('far-away').remove();
    window.scrollTo(0, 0);
  });
});

test('follows a change of target language while translated', async () => {
  await openMenu(); // cached zh-CN
  await waitForPrefix('#menu li', '[zh-CN]');
  await page.evaluate(() => document.documentElement.setAttribute('lang', 'de'));
  await waitForPrefix('#menu li', '[de]');
  assert.deepEqual((await texts('#menu li'))[0], '[de]Inställningar');
});

test('"Show original" restores everything DomTrans changed', async () => {
  await chromeShowOriginal();
  await sleep(100);
  assert.deepEqual(await texts('#menu li'), ['Inställningar', 'Mitt konto', 'Kontoöversikt', 'Byt lösenord', 'Logga ut']);
  assert.deepEqual(await texts('.form-title'), ['Formuläret har laddats']);
  assert.deepEqual(await texts('#merge-test p'), ['SAMMANFOGA första raden', 'SAMMANFOGA andra raden']);
  await closeMenu();
  const before = requests.length;
  await openMenu();
  await sleep(400);
  assert.deepEqual((await texts('#menu li'))[0], 'Inställningar');
  assert.equal(requests.length, before);
  await closeMenu();
});

test('uses the browser UI language when Chrome does not rewrite <html lang>', async () => {
  await chromeTranslate(null, false); // class only, lang stays "sv"
  await openMenu();
  await waitForPrefix('#menu li', '[en]');
  await closeMenu();
  await chromeShowOriginal();
});

test('popup: switching off stops translation; a fixed target language is used', async () => {
  const popup = await openPopup();
  // UI is localized and the language list is filled.
  assert.ok((await popup.textContent('[data-i18n="popupEnable"]')).length > 0);
  assert.ok((await popup.$$eval('#targetLang option', (o) => o.length)) > 20);
  assert.equal(await popup.isChecked('#enabled'), true);
  assert.equal(await popup.isChecked('input[name="mode"][value="online"]'), true, 'shows the engine chosen earlier');

  await popup.setChecked('#enabled', false);
  await sleep(200);
  await page.bringToFront();
  await chromeTranslate('zh-CN');
  await openMenu();
  await sleep(500);
  assert.deepEqual((await texts('#menu li'))[0], 'Inställningar', 'should stay untranslated while switched off');
  await closeMenu();

  await popup.bringToFront();
  await popup.setChecked('#enabled', true);
  await popup.selectOption('#targetLang', 'ja');
  await sleep(200);
  await page.bringToFront();
  await openMenu();
  await waitForPrefix('#menu li', '[ja]');
  await closeMenu();

  await popup.bringToFront();
  await popup.selectOption('#targetLang', 'auto');
  await popup.close();
  await chromeShowOriginal();
});

test('answers the status request the popup sends', async () => {
  await chromeTranslate('zh-CN');
  await openMenu();
  await waitForPrefix('#menu li', '[zh-CN]');
  const status = await pageStatus();
  assert.ok(status, 'no status response');
  assert.equal(status.active, true);
  assert.equal(status.mode, 'online');
  assert.deepEqual(status.engine, { state: 'ready' });
  assert.equal(status.chromeTranslated, true);
  assert.equal(status.target, 'zh-CN');
  assert.ok(status.count > 10, `count was ${status.count}`);
});

test('keeps online translations in IndexedDB, so they outlive the service worker', async () => {
  const stored = await worker.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('domtrans-online-cache');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction('translations').objectStore('translations').count();
          count.onsuccess = () => {
            resolve(count.result);
            db.close();
          };
          count.onerror = () => reject(count.error);
        };
      })
  );
  assert.ok(stored >= 10, `${stored} entries stored`);
});

test('popup: the gear button opens the settings page', async () => {
  const popup = await openPopup();
  const [settings] = await Promise.all([context.waitForEvent('page'), popup.click('#openSettings')]);
  await settings.waitForLoadState();
  assert.equal(new URL(settings.url()).pathname, '/options.html');
  await settings.close();
  if (!popup.isClosed()) await popup.close();
  await page.bringToFront();
});

const storedConfig = () => worker.evaluate(async () => (await chrome.storage.sync.get('config')).config ?? null);

test('settings: Save applies a change to open pages and stores only what differs', async () => {
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${extId}/options.html`);
  assert.equal(await settings.isDisabled('#save'), true, 'nothing to save yet');
  assert.equal(await settings.isChecked('#opt-online-skipMostlyNumeric'), true);

  await settings.uncheck('#opt-online-skipMostlyNumeric');
  assert.equal(await settings.isDisabled('#save'), false);
  await settings.click('#save');
  await settings.waitForFunction(() => document.getElementById('save').disabled);
  assert.deepEqual(await storedConfig(), { online: { skipMostlyNumeric: false } });

  // The open page follows at once: a price is now translated.
  await page.bringToFront();
  await addOnScreen('<p id="price-2">99,50 SEK</p>');
  await waitForPrefix('#price-2', '[zh-CN]');
  await settings.close();
});

test('settings: out-of-range values are refused and nothing is saved', async () => {
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${extId}/options.html`);
  await settings.fill('#opt-online-batchDelayMs', '999999');
  await settings.fill('#opt-online-batchMaxWaitMs', '100'); // below the wait it may not undercut
  await settings.click('#save');
  await settings.waitForSelector('#opt-online-batchDelayMs-error:not([hidden])');
  assert.match(await settings.textContent('#opt-online-batchDelayMs-error'), /0.*5000/);
  assert.deepEqual(await storedConfig(), { online: { skipMostlyNumeric: false } }, 'storage unchanged');

  await settings.fill('#opt-online-batchDelayMs', '300');
  await settings.click('#save');
  await settings.waitForSelector('#opt-online-batchMaxWaitMs-error:not([hidden])');
  assert.deepEqual(await storedConfig(), { online: { skipMostlyNumeric: false } }, 'storage still unchanged');
  await settings.close();
});

test('settings: Restore defaults removes every saved value at once', async () => {
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${extId}/options.html`);
  await settings.fill('#opt-general-maxTextChars', '500');
  await settings.click('#save');
  await settings.waitForFunction(() => document.getElementById('save').disabled);
  assert.deepEqual(await storedConfig(), { general: { maxTextChars: 500 }, online: { skipMostlyNumeric: false } });

  await settings.click('#reset');
  await settings.waitForFunction(() => document.getElementById('opt-general-maxTextChars').value === '2000');
  assert.equal(await storedConfig(), null);
  assert.equal(await settings.isChecked('#opt-online-skipMostlyNumeric'), true);
  assert.equal(await settings.isDisabled('#save'), true);
  await settings.close();

  await page.bringToFront();
  await scrollToMenu();
  await waitForPrefix('#menu li', '[zh-CN]');
});

test('popup: on-device mode restores online translations and sends nothing to Google', async () => {
  await scrollToMenu();
  await waitForPrefix('#menu li', '[zh-CN]');
  const before = requests.length;

  const popup = await openPopup();
  await popup.check('input[name="mode"][value="local"]');
  await sleep(300);
  await page.bringToFront();

  // The test browser can't download on-device models, so the menu goes back
  // to Swedish and stays that way.
  await page.waitForFunction(() => document.querySelector('#menu li').textContent === 'Inställningar');
  await closeMenu();
  await openMenu();
  await sleep(800);
  assert.equal((await texts('#menu li'))[0], 'Inställningar');
  assert.equal(requests.length, before, 'on-device mode must not call Google');

  const status = await pageStatus();
  assert.equal(status.mode, 'local');
  assert.ok(
    ['needs-gesture', 'preparing', 'downloading', 'failed', 'unsupported-pair', 'unsupported-browser'].includes(status.engine.state),
    `engine state ${status.engine.state}`
  );
  // (The popup's own status line can't be checked here: opened as a tab, the
  // popup is itself the active tab, so it has no page to ask.)

  // Back to online: the service worker's cache still has the menu, so no request.
  await popup.check('input[name="mode"][value="online"]');
  await popup.close();
  await page.bringToFront();
  await waitForPrefix('#menu li', '[zh-CN]');
  assert.equal(requests.length, before, 'expected the menu to come from the service worker cache');
  await closeMenu();
});

test('a failed request pauses online translation, and the popup says so', async () => {
  const before = requests.length;
  await addOnScreen('<p id="fail-1">FEL500 det här anropet misslyckas</p>');
  await waitUntil(() => requests.length > before);
  await sleep(1200);
  const afterFailure = requests.length;

  await addOnScreen('<p id="fail-2">Den här texten kommer under pausen</p>');
  await sleep(2500);
  assert.equal(requests.length, afterFailure, 'no request while backing off');
  assert.deepEqual(await texts('#fail-2'), ['Den här texten kommer under pausen']);

  const popup = await openPopup();
  await popup.waitForFunction(() => !document.getElementById('engineText').hidden);
  assert.match(await popup.textContent('#engineText'), /\d+/);
  await popup.close();
  await page.bringToFront();
});

test('never sent two requests less than a second apart', async () => {
  for (let i = 1; i < requests.length; i++) {
    const gap = requests[i].at - requests[i - 1].at;
    assert.ok(gap >= 950, `requests ${i - 1} and ${i} were ${gap} ms apart`);
  }
});

test('no errors were thrown in the page', async () => {
  assert.deepEqual(pageErrors.map(String), []);
});

// ---------------------------------------------------------------------------
let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}\n      ${String(err && err.message).split('\n').join('\n      ')}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed, ${requests.length} mock translation requests`);

await context.close();
server.close();
await fs.rm(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

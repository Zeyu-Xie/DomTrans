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
    requests.push({ q, tl });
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
const bgPath = path.join(extDir, 'background.js');
const bg = await fs.readFile(bgPath, 'utf8');
assert.ok(bg.includes(GOOGLE), 'background.js endpoint not found');
await fs.writeFile(bgPath, bg.replace(GOOGLE, `${BASE}/translate_a/single`));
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

const waitForPrefix = (selector, prefix, timeout = 3000) =>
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

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------------------------------------------------------------------------
// Tests (run in order; later ones build on earlier state)
// ---------------------------------------------------------------------------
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

test('falls back to one request per text if Google merges lines', async () => {
  await page.evaluate(() => {
    const div = document.createElement('div');
    div.id = 'merge-test';
    div.innerHTML = '<p>SAMMANFOGA första raden</p><p>SAMMANFOGA andra raden</p>';
    document.querySelector('main').append(div);
  });
  await waitForPrefix('#merge-test p', '[zh-CN]');
  assert.deepEqual(await texts('#merge-test p'), ['[zh-CN]SAMMANFOGA första raden', '[zh-CN]SAMMANFOGA andra raden']);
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
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  // UI is localized and the language list is filled.
  assert.ok((await popup.textContent('[data-i18n="popupEnable"]')).length > 0);
  assert.ok((await popup.$$eval('#targetLang option', (o) => o.length)) > 20);
  assert.equal(await popup.isChecked('#enabled'), true);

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
  // Same message popup.js sends, sent from the extension's service worker.
  const status = await worker.evaluate(async () => {
    for (const tab of await chrome.tabs.query({})) {
      try {
        const res = await chrome.tabs.sendMessage(tab.id, { type: 'domtrans:status' }, { frameId: 0 });
        if (res) return res;
      } catch {}
    }
    return null;
  });
  assert.ok(status, 'no status response');
  assert.equal(status.active, true);
  assert.equal(status.chromeTranslated, true);
  assert.equal(status.target, 'zh-CN');
  assert.ok(status.count > 10, `count was ${status.count}`);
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

# DomTrans – Translate Dynamic Content (Chrome extension)

When Chrome's built-in translation is on, menus, pop-ups, notifications and lazily loaded lists that appear **after** the page has loaded often stay untranslated. DomTrans does exactly one thing: while Chrome translation is on, it automatically translates that newly appearing text. No side-by-side text, no floating panels, no other features.

## How it works

1. **Piggybacks on Chrome translation**: when Chrome translates a page, it adds the class `translated-ltr` / `translated-rtl` to `<html>` and changes `lang` to the target language. DomTrans only watches these two attributes; when no translation is detected, it doesn't observe the page or send any requests, so the overhead is close to zero.
2. **Only fills in new content**: once translation is on, a `MutationObserver` watches for newly inserted nodes and changed text. Text that appears within 60 ms is batched into a single request and handed to the background script, which calls Google Translate (`translate.googleapis.com`); the translation replaces the text in place.
3. **Doesn't compete with Chrome**: Chrome's own translations (wrapped in `<font style="vertical-align: inherit">`) are skipped; if Chrome translates a piece of text first, DomTrans discards its own result.
4. **Cache**: when the same menu is opened again (React/Vue rebuild the nodes every time), the text is replaced straight from the cache before the browser paints, so there's no flicker and no new request.
5. **Reversible**: when you click Chrome's "Show original", all text DomTrans changed is restored.
6. **What it leaves alone**: `translate="no"`, `.notranslate`, input fields, text areas, editable regions, `code`/`pre`, `script`/`style`. The same piece of text is translated at most 3 times within 10 seconds (so constantly changing text such as live quotes can't flood requests). If Google responds with rate limiting (429), DomTrans pauses automatically for 30 seconds.

Target language: follows Chrome by default (reads the `<html lang>` that Chrome rewrites; if the page has no `lang` of its own, the browser UI language is used). You can also pin a specific language in the toolbar pop-up.

## File structure

```
DomTrans/
├── extension/              ← the extension itself: this is the folder you load and package
│   ├── manifest.json       Manifest V3
│   ├── content.js          watches new DOM, batch translation, restore
│   ├── background.js       calls Google Translate (batching, cache, concurrency limit, rate-limit cooldown)
│   ├── popup.html/css/js   toolbar pop-up: status, on/off switch, target language
│   ├── _locales/           UI strings in English and Chinese
│   └── icons/
├── test/
│   ├── test-page.html      manual test page (Swedish, covers the various dynamic scenarios)
│   └── e2e.test.mjs        automated tests (17 cases)
├── store/                  store icon, screenshot, promo image and listing copy (listing.md)
├── dist/domtrans-1.0.0.zip packaged file, ready to upload
├── scripts/package.sh      re-packages the extension
├── PRIVACY.md              privacy policy (required for the store)
└── package.json
```

---

## 1. Install in your own Chrome

1. Open `chrome://extensions/` in the address bar.
2. Turn on **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the **`DomTrans/extension`** folder (note: the inner `extension` folder, not the outer `DomTrans`).
4. Click the puzzle-piece icon in the toolbar and pin DomTrans so you can see its status.
5. **Reload any pages that were already open** before the extension takes effect on them (Chrome doesn't inject scripts into pages opened before installation).

After changing the code: click the reload button on the DomTrans card in `chrome://extensions/`, then reload the web page.

## 2. How to test

### 1. Manual testing with the test page (recommended first)

Run in a terminal:

```bash
cd ~/Desktop/DomTrans
python3 -m http.server 8000 --directory test
```

Open <http://localhost:8000/test-page.html> in the browser and follow the steps in the blue box at the top of the page. Expected results:

| Action                                                      | Expected                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Without translating, click "Öppna menyn"                    | The menu is in Swedish; DomTrans does nothing                                         |
| Right-click → "Translate to English", then click "Öppna menyn" | The menu turns English within about 1 second                                       |
| Close the menu and open it again                            | It's English instantly (cache)                                                        |
| "Visa ett meddelande" (notification appears after 0.8 s)    | The notification turns English after it appears                                       |
| "Ladda fler nyheter" (load more)                            | The new list items turn English                                                       |
| "Uppdatera status" (text is replaced)                       | The new status text turns English                                                     |
| "Visa formulär"                                             | The heading turns English; the code, text area, editable region and notranslate line stay unchanged |
| "Visa skyddad ruta" (`translate="no"`)                      | Stays in Swedish                                                                      |
| Click "Show original" in Chrome's translate bubble          | The content DomTrans translated is restored to Swedish too                            |
| Click the DomTrans icon in the toolbar                      | Shows "Chrome translation is on…" and "N new text blocks translated on this page"     |

> If Chrome doesn't offer to translate on its own, right-click the page → "Translate to English" always works.

### 2. Testing on real websites

Open the website where you originally ran into the problem (for example a Swedish bank or brokerage dashboard), translate the page with Chrome, then open the menus that used to stay untranslated. Click the toolbar icon to see how many text blocks were translated on the page.

### 3. Troubleshooting

- **Check network requests**: `chrome://extensions/` → DomTrans → "Inspect views: Service Worker" → Network shows the requests sent to `translate.googleapis.com` and their responses.
- **Check the page side**: press F12 on the web page → Console, and pick "DomTrans" in the context drop-down at the top left to see content script errors.
- **Pop-up says "DomTrans isn't running on this page"**: reload the page; `chrome://` pages, the Chrome Web Store and similar pages never allow extensions to run.
- **Some menus still aren't translated**: if a menu lives in Shadow DOM (Web Components) or a `<canvas>`, or has `translate="no"`, DomTrans won't handle it (Chrome doesn't translate these either).

### 4. Automated tests (optional)

Requires Node.js 18+:

```bash
cd ~/Desktop/DomTrans
npm install
npx playwright install chromium
npm test            # runs headless
npm run test:headed # opens a browser window so you can watch
```

The tests load the extension into Playwright's bundled Chromium (official Chrome builds no longer allow loading extensions from the command line), open the test page and check each behaviour in the table above, plus: opening the menu sends only 1 request, cache hits send no requests, lines merged by Google are automatically retried one by one, switching the target language, the pop-up's switch and language selection, and the status API.

A headless browser can't do two things, so the tests simulate them: Chrome's translation (adding `translated-ltr` to `<html>` and changing `lang`, exactly as Chrome does) and Google Translate (a local mock that turns text into `[zh-CN]original text`). So **the real-world behaviour still has to be confirmed manually with steps 1 and 2**.

Expected output ends with: `17/17 passed`.

---

## 3. Publishing to the Chrome Web Store

### Step 0: Preparation (one-time)

1. **Register a developer account**: open <https://chrome.google.com/webstore/devconsole>, sign in with a Google account, accept the developer agreement and pay the one-time registration fee (US$5). Use an email address you check regularly; it can't be changed after registration.
2. The account needs **2-Step Verification** turned on, otherwise you can't publish.
3. On the **Account** page of the dashboard, fill in the publisher name and contact email and complete email verification. If you're asked to declare yourself a "trader / non-trader" (an EU requirement), a free extension published by an individual is usually **Non-trader**.

### Step 1: Host the privacy policy

The store requires a publicly accessible privacy policy URL. Replace `<your email>` in `PRIVACY.md` with a real email address, then put it online in any of these ways:

- **GitHub**: create a public repository, upload `PRIVACY.md` and use the file page's URL; or turn on GitHub Pages.
- **GitHub Gist**: create a public gist at <https://gist.github.com> and paste the content.
- **Google Docs**: paste the content, then "Share → Publish to the web" and use the published URL.

### Step 2: Package

`dist/domtrans-1.0.0.zip` is already packaged and can be uploaded directly. When you change the code later, first bump `version` in `extension/manifest.json` (for example to `1.0.1`), then run:

```bash
cd ~/Desktop/DomTrans
sh scripts/package.sh
```

`manifest.json` must be at the root of the zip (the script takes care of this). Don't include `test/` or `node_modules/` in it.

### Step 3: Upload and fill in the details

1. In the dashboard, click **Add new item** and upload the zip.
2. Fill in each tab in turn. All the copy is in **`store/listing.md`**, ready to copy and paste:
   - **Store listing**: detailed description (one in English, one in Chinese), category, language, icon `store/store-icon-128.png`, screenshot `store/screenshot-1280x800.png`, small promo tile `store/promo-small-440x280.png`.
   - **Privacy practices**: single purpose, a justification for each permission, "No" for remote code, tick "Website content" under data usage, the three certifications, and the privacy policy URL.
   - **Distribution**: free; for visibility, start with **Unlisted** (only people with the link can install it) to test it yourself, or go straight to **Public**.
   - **Test instructions**: paste the steps for the reviewer.
3. Click **Submit for review**.

### Step 4: Wait for review

- Most extensions are reviewed within a few days, sometimes a few weeks. DomTrans needs to run a content script on every website (because Chrome translation can be used on any site), and this kind of "broad host permission" usually gets a more thorough review, so **a few extra days for the first submission is normal**.
- When submitting, you can untick "Publish automatically after review" and publish manually once it's approved.
- If it's rejected, the email states the reason; fix it and resubmit. Common reasons: unclear permission justifications, a privacy policy that doesn't match the data usage declaration, screenshots that don't match the functionality.

### Step 5: Future updates

Change the code → bump the version in `manifest.json` → `sh scripts/package.sh` → upload the new zip on the extension's **Package** page in the dashboard → submit for review. Existing users are updated automatically.

### About the name and branding

Don't start the name with "Google" or "Chrome", and don't use Google's icons, otherwise it may be judged as impersonating an official product. The current name "DomTrans – Translate Dynamic Content" meets the requirements.

---

## Only want it on some websites?

Change `content_scripts.matches` in `extension/manifest.json` to specific sites, for example:

```json
"matches": ["https://*.avanza.se/*"]
```

That's lighter for personal use; for the version published for other people, keeping all websites is recommended.

## Known limitations

- It uses Google Translate's free public endpoint (`translate_a/single?client=gtx`, used by many translation extensions), not the paid official API: heavy use may be temporarily rate-limited (the extension pauses automatically for 30 seconds), and Google may change it in the future.
- Only text nodes are translated, not attributes such as `placeholder` or `title`.
- Text inside Shadow DOM and `<canvas>` can't be handled.
- Right after installing or updating, already-open pages need to be reloaded.

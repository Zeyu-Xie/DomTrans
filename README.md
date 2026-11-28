# DomTrans – Translate Dynamic Content

A Chrome extension that fills a gap in Chrome's built-in page translation.

When you translate a page with Chrome, text that appears **later** — drop-down menus, dialogs, notifications, lazily loaded lists, text that changes — often stays in the original language. DomTrans translates that new text automatically, but only while Chrome's translation is on. It has no side-by-side view, no floating panel and no other features.

- [How it works](#how-it-works)
- [Repository layout](#repository-layout)
- [Requirements](#requirements)
- [Install for development](#install-for-development)
- [Testing](#testing)
- [Packaging](#packaging)
- [Publishing to the Chrome Web Store](#publishing-to-the-chrome-web-store)
- [Known limitations](#known-limitations)

## How it works

1. **It waits for Chrome.** When Chrome translates a page, it adds the class `translated-ltr` or `translated-rtl` to `<html>`. Until that class appears, DomTrans doesn't observe the page or send any requests.
2. **It only handles new text.** While the page is translated, a `MutationObserver` watches for added nodes and changed text. Text that appears within 60 ms is collected into one batch. The background service worker sends the batch to Google Translate (`translate.googleapis.com`), with at most 4 requests in flight, and the translation replaces the text in place.
3. **It doesn't compete with Chrome.** Text that Chrome translated itself (wrapped in `<font style="vertical-align: inherit">`) is skipped. If Chrome changes a piece of text before DomTrans's result arrives, that result is discarded.
4. **It caches.** Menus that are rebuilt every time they open (common in React and Vue) are translated from the cache before the browser paints, so there's no flicker and no new request.
5. **It can be undone.** Clicking Chrome's "Show original" restores everything DomTrans changed.
6. **It follows language changes.** If the target language changes while the page is translated, DomTrans restores its own changes and translates them again into the new language.
7. **It leaves some content alone:**
   - anything with `translate="no"` (including descendants), `.notranslate` or `.skiptranslate`;
   - editable content: `textarea`, `contenteditable` regions and form field values;
   - code and non-text elements: `code`, `pre`, `kbd`, `samp`, `var`, `script`, `style`, `svg`, `math` and `canvas`;
   - text with no letters, text longer than 2,000 characters, and Chinese, Japanese or Korean text that is already in the target language's script.
8. **It protects the endpoint.** The same text node is translated at most 3 times in 10 seconds, so live tickers can't flood requests. If Google answers with HTTP 429 or 503, DomTrans pauses for 30 seconds.

**Target language**, in order of priority:

1. the language chosen in the toolbar pop-up, if it isn't "Auto";
2. otherwise the `lang` that Chrome writes on `<html>` when it translates the page, if it differs from the page's own `lang`;
3. otherwise the browser's UI language.

The extension's own interface is available in English (default) and Simplified Chinese (`extension/_locales/`).

## Repository layout

```
DomTrans/
├── extension/              The extension itself: load and package this folder
│   ├── manifest.json       Manifest V3
│   ├── content.js          Watches the page, batches text, applies and restores translations
│   ├── background.js       Calls Google Translate (batching, cache, concurrency limit, rate-limit pause)
│   ├── popup.html/css/js   Toolbar pop-up: status, on/off switch, target language
│   ├── _locales/           UI strings (en, zh_CN)
│   └── icons/
├── test/
│   ├── test-page.html      Manual test page in Swedish, covering the dynamic cases
│   └── e2e.test.mjs        Automated end-to-end tests (17 cases)
├── store/                  Chrome Web Store assets and copy (listing.md)
├── scripts/package.sh      Builds the zip for the store
├── PRIVACY.md              Privacy policy (needed for the store)
├── package.json            npm scripts and the Playwright dev dependency
├── package-lock.json
├── LICENSE                 GPL-3.0
└── dist/                   Created by the packaging script; ignored by git
```

## Requirements

- **To use the extension:** Chrome 105 or later.
- **To serve the test page and build the zip:** `python3` and `zip`. Both are normally already installed on macOS and Linux.
- **To run the automated tests:** Node.js 18 or later.

## Install for development

1. Clone the repository:
   ```bash
   git clone https://github.com/Zeyu-Xie/DomTrans.git
   cd DomTrans
   ```
2. Open `chrome://extensions/` and turn on **Developer mode** (top-right corner).
3. Click **Load unpacked** and select the **`extension`** folder inside the repository, not the repository root.
4. Pin DomTrans to the toolbar (puzzle-piece icon) so you can see its status.
5. Reload any tabs that were already open. Chrome doesn't inject the extension into pages opened before it was installed.

After you change the code, click the reload button on the DomTrans card in `chrome://extensions/`, then reload the page you are testing.

## Testing

### Manual test page

Start a local server from the repository root:

```bash
npm run serve
# same as: python3 -m http.server 8000 --directory test
```

Open <http://localhost:8000/test-page.html> and follow the steps in the blue box at the top of the page. Expected results:

| Action | Expected result |
| --- | --- |
| Before translating, click "Öppna menyn" | The menu stays in Swedish; DomTrans does nothing |
| Right-click → "Translate to English", then open the menu | The menu turns English within about 1 second |
| Click "Öppna menyn" twice (close, then open again) | The menu is English instantly (from the cache) |
| "Visa ett meddelande" (a notification appears after 0.8 s) | The notification turns English after it appears |
| "Ladda fler nyheter" (load more) | The new list items turn English |
| "Uppdatera status" (the status text is replaced) | The new status text turns English |
| "Visa formulär" | The heading turns English; the code, text area, editable line and `notranslate` line stay in Swedish |
| "Visa skyddad ruta" (`translate="no"`) | Stays in Swedish |
| The input, text area and editable box at the bottom of the page | Never changed |
| "Show original" in Chrome's translate bubble | Everything DomTrans translated goes back to Swedish |
| Click the DomTrans toolbar icon | Shows "Chrome translation is on…" and the number of translated text blocks |

If Chrome doesn't offer to translate on its own, right-click the page and choose "Translate to English".

### Real websites

Open a site where menus used to stay untranslated (for example a Swedish bank or brokerage dashboard), translate the page with Chrome, and open those menus. The toolbar pop-up shows how many text blocks DomTrans translated on the page.

### Automated tests

```bash
npm ci                          # installs Playwright from package-lock.json
npx playwright install chromium # downloads Playwright's Chromium (first time only)
npm test                        # headless
npm run test:headed             # with a visible browser window
```

The tests load the extension into Playwright's Chromium, because official Chrome builds no longer load unpacked extensions from the command line. To use another Chromium-based browser, set its path in `CHROME_PATH`. The tests open the test page and check:

- the cases in the table above;
- that opening the menu sends exactly one request and that cache hits send none;
- text changed in place, text already translated by Chrome, and the one-by-one fallback when Google merges lines;
- switching the target language, falling back to the browser's UI language when Chrome doesn't change `lang`, the pop-up's switch and language setting, and the status message the pop-up reads;
- that the page throws no errors.

A headless browser can't run Chrome's translation or reach Google, so two things are simulated:

- **Chrome's translation:** the test adds `translated-ltr` to `<html>` and changes `lang`, as Chrome does.
- **Google Translate:** a local mock server returns `[<target>]<original text>`, for example `[zh-CN]Inställningar`.

The last line of the output should start with `17/17 passed`. Because of the simulation, also check real behaviour with the manual steps above.

### Troubleshooting

- **Network requests:** `chrome://extensions/` → DomTrans → "Inspect views: service worker" → **Network** shows the requests to `translate.googleapis.com` and their responses.
- **Content script errors:** on the web page, open DevTools → **Console** and choose "DomTrans" in the context drop-down at the top left.
- **The pop-up says DomTrans isn't running on this page:** reload the page. Extensions can't run on `chrome://` pages, the Chrome Web Store, or `file://` pages.
- **A menu still isn't translated:** DomTrans can't reach text inside Shadow DOM or a `<canvas>`, and it respects `translate="no"`. Chrome doesn't translate those either.

## Packaging

```bash
npm run package
# same as: sh scripts/package.sh
```

The script zips the contents of `extension/` into `dist/domtrans-<version>.zip`, with `manifest.json` at the root of the zip as the store requires. The version comes from `extension/manifest.json`. The `version` in `package.json` isn't used by the store.

`dist/` is ignored by git, so build the zip before each upload.

## Publishing to the Chrome Web Store

### One-time setup

1. **Register a developer account** at the [developer dashboard](https://chrome.google.com/webstore/devconsole): accept the developer agreement and pay the one-time US$5 registration fee. The account's email address can't be changed later.
2. **Turn on 2-Step Verification** for that Google account. It is required to publish or update an extension.
3. **Fill in the Account page:**
   - The **publisher name** appears under the extension's title.
   - The **contact email** must be verified and appears in the listing's contact information.
   - Declare whether you are a **trader or non-trader** (an EU requirement). Traders must give a legal name, address and phone number, which are shown publicly on the listing. Someone publishing a free extension as an individual is usually a non-trader, but you are responsible for choosing correctly.
4. **Publish the privacy policy.** Replace `<your email>` in `PRIVACY.md` with a real address. Then put the policy at a public URL: for example, its file page in this GitHub repository after you push, GitHub Pages, or a public gist.

### Submitting

1. Build the zip with `npm run package`.
2. In the dashboard, click **Add new item** and upload `dist/domtrans-<version>.zip`.
3. Fill in each tab, copying the text from [`store/listing.md`](store/listing.md):
   - **Store listing:** English and Chinese descriptions, category, icon (`store/store-icon-128.png`), screenshot (`store/screenshot-1280x800.png`) and small promo tile (`store/promo-small-440x280.png`).
   - **Privacy practices:** single purpose, a justification for each permission, "No" for remote code, "Website content" as the only data type, the three certifications, and the privacy policy URL.
   - **Distribution:** free, all regions. For visibility, choose **Public**, **Unlisted** (installable only via the link) or **Private** (trusted testers only). All three go through the same review.
   - **Test instructions:** the steps for the reviewer.
4. Click **Submit for review**. In the confirmation dialog you can choose not to publish automatically, and publish manually once the review passes.

### Review

Reviews usually take a few days, but can take longer. DomTrans runs a content script on every site, because Chrome's translation can be used on any site. Extensions with this kind of broad host access usually get a more thorough review, so the first submission may take longer.

If the item is rejected, the email gives the reason. Fix it and resubmit. Common reasons are unclear permission justifications, a privacy policy that doesn't match the data usage declaration, and screenshots that don't match the extension.

### Updating

1. Increase `version` in `extension/manifest.json`, for example to `1.0.1`.
2. Run `npm run package`.
3. Upload the new zip on the item's **Package** tab and submit it for review.

Installed copies update automatically after the new version is published.

### Name and branding

Don't start the extension's name with "Google" or "Chrome", and don't use Google's logos: the listing could be rejected as impersonating an official product. The current name, "DomTrans – Translate Dynamic Content", is fine.

## Running on specific sites only

To run DomTrans on chosen sites only, change `content_scripts.matches` in `extension/manifest.json`, for example:

```json
"matches": ["https://*.avanza.se/*"]
```

This is lighter for personal use. Keep all sites in the version you publish.

## Known limitations

- DomTrans uses Google Translate's free public endpoint (`translate_a/single?client=gtx`), not the paid Cloud Translation API. Heavy use can be rate-limited, which pauses DomTrans for 30 seconds, and Google may change the endpoint at any time.
- Only text nodes are translated. Attributes such as `placeholder`, `title` and `alt` are not.
- Text inside Shadow DOM or a `<canvas>` can't be handled.
- After installing or updating the extension, reload tabs that were already open.

## Privacy

DomTrans sends text to Google Translate only after Chrome has translated the page, and only text that appears or changes afterwards. It collects nothing and has no server of its own. See [PRIVACY.md](PRIVACY.md).

## License

[GPL-3.0](LICENSE)

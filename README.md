# DomTrans – Translate Dynamic Content

A Chrome extension that fills a gap in Chrome's built-in page translation.

When you translate a page with Chrome, text that appears **later** — drop-down menus, dialogs, notifications, lazily loaded lists, text that changes — often stays in the original language. DomTrans translates that new text automatically, but only while Chrome's translation is on. You choose the engine in the toolbar pop-up: Google Translate (online), or Chrome's own on-device model, which sends nothing over the network. It has no side-by-side view, no floating panel and no other features.

- [How it works](#how-it-works)
  - [Two translation engines](#two-translation-engines)
  - [Settings](#settings)
- [Repository layout](#repository-layout)
- [Requirements](#requirements)
- [Install for development](#install-for-development)
- [Testing](#testing)
- [Packaging](#packaging)
- [Publishing to the Chrome Web Store](#publishing-to-the-chrome-web-store)
- [Known limitations](#known-limitations)

## How it works

1. **It waits for Chrome.** When Chrome translates a page, it adds the class `translated-ltr` or `translated-rtl` to `<html>`. Until that class appears, DomTrans doesn't observe the page or send any requests.
2. **It only handles new text.** While the page is translated, a `MutationObserver` watches for added nodes and changed text. New text is batched and handed to the translation engine you chose (see below); the result replaces the text in place.
3. **It doesn't compete with Chrome.** Text that Chrome translated itself (wrapped in `<font style="vertical-align: inherit">`) is skipped. If Chrome changes a piece of text before DomTrans's result arrives, that result is discarded.
4. **It caches.** Menus that are rebuilt every time they open (common in React and Vue) are translated from the page's cache before the browser paints, so there's no flicker and no new request.
5. **It can be undone.** Clicking Chrome's "Show original" restores everything DomTrans changed.
6. **It follows changes.** If the target language or the engine changes while the page is translated, DomTrans restores its own changes and translates them again, together with any text the previous engine hadn't finished.
7. **It leaves some content alone:**
   - anything with `translate="no"` (including descendants), `.notranslate` or `.skiptranslate`;
   - editable content: `textarea`, `contenteditable` regions and form field values;
   - code and non-text elements: `code`, `pre`, `kbd`, `samp`, `var`, `script`, `style`, `svg`, `math` and `canvas`;
   - text with no letters, text longer than 2,000 characters, and Chinese, Japanese or Korean text that is already in the target language's script.
8. **It limits retries.** The same text node is translated at most 3 times in 10 seconds, so live tickers can't keep the engine busy.

### Two translation engines

Choose the engine in the toolbar pop-up. The page controller (`content.js`) is the same for both. Each engine lives in its own folder under `extension/engines/`, implements the small interface in `extension/content/contract.js`, and shares no code with the other. Each engine also tells the controller how to feed it (how long to batch, whether to wait for text to be visible, and so on).

**Google (online)** uses Google Translate's free web endpoint (`translate.googleapis.com/translate_a/single?client=gtx`). Google limits that endpoint per IP address, and once it does, Chrome's own page translation on the same connection can stop working too. So this mode sends as little as possible (the numbers are defaults; see [Settings](#settings)):

- **One request per second, for the whole browser.** Every tab and frame goes through one queue in the service worker. Text that is already queued or on its way is shared, and each request carries as many waiting texts as fit in one URL.
- **Fewer, larger batches.** The page waits until new text has stopped appearing for 300 ms (at most 1.5 s) before sending it.
- **Only what you can see.** Text is held back until it is on screen or within 200 px of it, so closed menus and lists far down the page cost nothing. It goes out as soon as it becomes visible, even when that happens through CSS alone.
- **Nothing from background tabs.** Batches wait while the tab is hidden.
- **No prices or clocks.** Text that is mostly digits (`123,45 SEK`, `17:29 idag`) is skipped: each new value would otherwise be a new request.
- **Back-off on any failure.** An HTTP error, a timeout, a redirect (Google sends blocked clients to a captcha page) or an unreadable answer pauses online translation for 30 s, then 1, 2, 4… up to 15 minutes; the next success resets it. The pause survives the service worker being restarted, and the pop-up shows the countdown.
- **A lasting cache.** Translations are kept in IndexedDB for 30 days, so a menu translated yesterday costs no request today.
- If Google merges the lines of a batch, the batch is split in half and sent again, still at most one request per second.

**On-device (Chrome)** is the default. It uses Chrome's built-in [Translator API](https://developer.chrome.com/docs/ai/translator-api) (Chrome 138 or later, desktop only). Nothing is sent over the network and there is no limit.

- The source language is the page's own `lang`, as it was before Chrome changed it. For text of 24 characters or more, Chrome's Language Detector API checks it when available; it also covers pages that declare no language.
- Chrome lets a site start using a language model only right after the user clicked or typed on that page, and treats every model as not yet downloaded on a site until that site has used it once. DomTrans therefore starts the model on the first click or key press on the page, and translates anything that appeared before then right afterwards. The pop-up says when a click is needed and shows the download progress the first time a language pair is used.
- If the device can't translate a language pair, the pop-up says so: pick another language or switch to Google (online).

### Settings

The toolbar pop-up has only the quick controls: on/off, engine, target language, plus one status line. They apply at once.

Everything else is on the settings page (the gear in the pop-up, or "Extension options" in `chrome://extensions/`): the maximum text length and retry limit; for each engine, how long to batch, whether to wait for text to be on screen and how far ahead, pausing in background tabs and skipping mostly-numeric text; for online mode, the request interval, the back-off and how long translations are cached; for on-device mode, the language-detection thresholds.

- **Save** checks every value against its range and applies the changes, including to pages that are already open. Out-of-range values are marked and nothing is saved.
- **Restore defaults** removes every saved value at once.
- Only values that differ from the defaults are stored, so better defaults in a later version reach everyone who didn't change them.

All settings, with their defaults, ranges and units, are defined once in `extension/shared/settings.js` (`CONFIG_SCHEMA`); the settings page is generated from it.

**Target language**, in order of priority:

1. the language chosen in the toolbar pop-up, if it isn't "Auto";
2. otherwise the `lang` that Chrome writes on `<html>` when it translates the page, if it differs from the page's own `lang`;
3. otherwise the browser's UI language.

The extension's own interface is available in English (default) and Simplified Chinese (`extension/_locales/`).

## Repository layout

```
DomTrans/
├── extension/                    The extension itself: load and package this folder
│   ├── manifest.json             Manifest V3
│   ├── content.js                Page controller: watches the page, applies and restores translations (any engine)
│   ├── content/
│   │   ├── contract.js           The interface between the controller and the engines
│   │   ├── text.js               Which text is worth translating
│   │   ├── batcher.js            Batches new text; holds it while the tab is hidden
│   │   └── viewport-gate.js      Holds text back until it is on screen
│   ├── engines/
│   │   ├── online/               Google (online) mode
│   │   │   ├── content-engine.js   Page side: hands text to the service worker
│   │   │   └── service/            Service-worker side: shared queue, back-off, cache, Google client
│   │   └── local/                On-device mode (runs in the page only)
│   │       ├── model-slot.js       Getting one Chrome model ready (availability, click, download)
│   │       └── content-engine.js   Translator + Language Detector
│   ├── background.js             Service worker: routes messages to the online service
│   ├── shared/
│   │   ├── settings.js           Settings (CONFIG_SCHEMA: every setting's default and range) and message names
│   │   └── base.css              Colours and controls shared by the pop-up and the settings page
│   ├── popup.html/css/js         Toolbar pop-up: status, on/off switch, engine, target language
│   ├── options.html/css/js       Settings page (generated from CONFIG_SCHEMA), with Save and Restore defaults
│   ├── _locales/                 UI strings (en, zh_CN)
│   └── icons/
├── test/
│   ├── test-page.html            Manual test page in Swedish, covering the dynamic cases
│   ├── e2e.test.mjs              End-to-end tests in a real Chromium (29 cases)
│   └── unit/                     Unit tests for each part, no browser needed (node --test)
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
| Click the DomTrans toolbar icon | Shows "Translating new content → English" and the number of translated text blocks |

If Chrome doesn't offer to translate on its own, right-click the page and choose "Translate to English".

### Real websites

Open a site where menus used to stay untranslated (for example a Swedish bank or brokerage dashboard), translate the page with Chrome, and open those menus. The toolbar pop-up shows how many text blocks DomTrans translated on the page.

To try on-device mode, choose **On-device (Chrome)** in the pop-up, translate a page with Chrome and click anywhere on the page once. The first time a language pair is used, Chrome downloads its model; the pop-up shows the progress.

### Automated tests

```bash
npm ci                          # installs Playwright from package-lock.json
npx playwright install chromium # downloads Playwright's Chromium (first time only)
npm test                        # unit tests, then end-to-end tests (headless)
npm run test:unit               # unit tests only: no browser, no install needed
npm run test:e2e                # end-to-end tests only
npm run test:headed             # end-to-end tests with a visible browser window
```

The **unit tests** (`test/unit/`) cover the settings (defaults, ranges, repairing damaged values, storing only what differs), the online request queue (one request per interval, sharing, splitting, back-off), the back-off itself, the Google client, the cache, the batcher, the text filters, and the on-device engine against fake `Translator` and `LanguageDetector` APIs that behave like Chrome's (including the click requirement and download progress).

The tests load the extension into Playwright's Chromium, because official Chrome builds no longer load unpacked extensions from the command line. To use another Chromium-based browser, set its path in `CHROME_PATH`. The tests open the test page and check:

- the cases in the table above;
- that opening the menu sends exactly one request and that cache hits send none;
- text changed in place, text already translated by Chrome, and splitting a batch when Google merges lines;
- that requests are never less than a second apart, that hidden and off-screen text is only sent once it is visible, and that prices and clocks are skipped;
- that a failed request pauses online translation and the pop-up shows it, and that translations are stored in IndexedDB;
- switching the target language, falling back to the browser's UI language when Chrome doesn't change `lang`, the pop-up's switch and language setting, and the status message the pop-up reads;
- the settings page: the gear opens it, Save applies a change to an open page and stores only what differs, out-of-range values are refused, and Restore defaults clears everything;
- switching to on-device mode, which restores online translations and sends nothing to Google, and switching back, which is served from the cache;
- that the page throws no errors.

A headless browser can't run Chrome's translation or reach Google, so two things are simulated:

- **Chrome's translation:** the test adds `translated-ltr` to `<html>` and changes `lang`, as Chrome does.
- **Google Translate:** a local mock server returns `[<target>]<original text>`, for example `[zh-CN]Inställningar`.

The test browser has the Translator API but can't download language models, so on-device translation itself is covered by the unit tests. The last line of the output should start with `29/29 passed`. Because of the simulation, also check real behaviour with the manual steps above.

### Troubleshooting

- **Network requests (online mode):** `chrome://extensions/` → DomTrans → "Inspect views: service worker" → **Network** shows the requests to `translate.googleapis.com` and their responses. If Google answers with errors, the pop-up shows that online translation is paused and for how long.
- **On-device mode does nothing:** open the pop-up on that tab. It says whether a click on the page is needed, whether a model is downloading, or whether the language pair isn't supported on this device.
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

1. Increase `version` in `extension/manifest.json`, for example to `1.1.1`.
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

- Online mode uses Google Translate's free public endpoint (`translate_a/single?client=gtx`), not the paid Cloud Translation API. It sends at most one request per second, but Google can still rate-limit it, which pauses online translation (30 s, growing to 15 minutes while it keeps failing). Google may change the endpoint at any time.
- On-device mode needs Chrome 138 or later on desktop, supports fewer languages than Google Translate (for example, no Malay), and needs one click on each site before it can start. Its translations can read differently from Chrome's own translation of the rest of the page.
- Only text nodes are translated. Attributes such as `placeholder`, `title` and `alt` are not.
- Text inside Shadow DOM or a `<canvas>` can't be handled.
- After installing or updating the extension, reload tabs that were already open.

## Privacy

DomTrans only handles text that appears or changes after Chrome has translated the page. In online mode that text is sent to Google Translate; in on-device mode it never leaves the browser. It collects nothing and has no server of its own. See [PRIVACY.md](PRIVACY.md).

## License

[GPL-3.0](LICENSE)

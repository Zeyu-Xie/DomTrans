# DomTrans Privacy Policy

Last updated: 2026-11-29

DomTrans is a Chrome extension that, while Chrome's built-in page translation is on, also translates text that appears on the page later (menus, pop-ups, newly loaded lists). In its toolbar pop-up you choose how that text is translated: **Google (online)** or **On-device (Chrome)**.

## What data is handled

- Only after you have translated the current page with Chrome does DomTrans read **newly added text** on that page.
- **Google (online) mode:** that text is sent over HTTPS to Google Translate (`translate.googleapis.com`) and the translation replaces it in the page. Requests contain only the text and the target language code — no page URL, cookies or account information.
- **On-device mode:** the text is translated by Chrome's built-in translation model on your device. DomTrans sends it nowhere. (The first time a language pair is used, Chrome itself downloads the language model; that download contains none of your page content.)
- Content that was already on the page is translated by Chrome itself; DomTrans does not read or send it.
- Input fields, text areas, editable regions, code blocks and anything the site marks as not-to-be-translated (`translate="no"`, `notranslate`) are never read or sent.

## What data is stored

- Your settings (on/off, target language, translation mode, and anything you change on the settings page) are kept in Chrome's `chrome.storage.sync` and synced with your Google account if Chrome sync is on.
- In Google (online) mode, translations (the original text and its translation) are cached in the extension's own storage on your device (IndexedDB) for up to 30 days, so the same text is not sent twice. The cache never leaves your device and is deleted when you remove the extension.
- Whether Google is currently limiting requests (a failure count and a time) is kept in `chrome.storage.session`, which Chrome clears when it closes.
- Each tab also keeps translations in memory while it is open.

## What DomTrans does not do

- The developer runs no server and does not collect, store, sell or share any user data.
- No analytics, advertising or tracking code.
- No remote code is executed.

## Third parties

In Google (online) mode, text sent to Google Translate is processed by Google under its privacy policy: https://policies.google.com/privacy

## Contact

Questions: xie.zeyu20@gmail.com

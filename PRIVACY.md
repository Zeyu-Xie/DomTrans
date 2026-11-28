# DomTrans Privacy Policy

Last updated: 2026-11-28

DomTrans is a Chrome extension that, while Chrome's built-in page translation is on, also translates text that appears on the page later (menus, pop-ups, newly loaded lists).

## What data is handled

- Only after you have translated the current page with Chrome does DomTrans read **newly added text** on that page.
- That text is sent over HTTPS to Google Translate (`translate.googleapis.com`) and the translation replaces it in the page. Requests contain only the text and the target language code — no page URL, cookies or account information.
- Content that was already on the page is translated by Chrome itself; DomTrans does not read or send it.
- Input fields, text areas, editable regions, code blocks and anything the site marks as not-to-be-translated (`translate="no"`, `notranslate`) are never read or sent.

## What data is stored

- Your two settings (on/off, target language) are kept in Chrome's `chrome.storage.sync` and synced with your Google account if Chrome sync is on.
- Translations are cached in memory only, to avoid translating the same text twice; the cache is cleared when the tab closes or the browser is idle, and is never written to disk.

## What DomTrans does not do

- The developer runs no server and does not collect, store, sell or share any user data.
- No analytics, advertising or tracking code.
- No remote code is executed.

## Third parties

Text sent to Google Translate is processed by Google under its privacy policy: https://policies.google.com/privacy

## Contact

Questions: xie.zeyu20@gmail.com

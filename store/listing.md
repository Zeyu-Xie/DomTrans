# Chrome Web Store listing details (copy and paste)

Developer dashboard: https://chrome.google.com/webstore/devconsole

---

## 1. Store listing tab

**Name**: comes from `_locales` via `manifest.json`; it isn't entered in the dashboard.
- English: DomTrans – Translate Dynamic Content
- Chinese: DomTrans – 动态内容补译

**Category**: Productivity → Tools

**Language**: English (default) + Chinese (Simplified). Switch the language drop-down at the top of the dashboard and paste each of the two detailed descriptions below.

### Detailed description (English)

```
Chrome's built-in page translation often misses content that appears after the page has loaded: drop-down menus, dialogs, tooltips, lazily loaded lists. You open a menu and it's still in the original language, so you have to translate the page again.

DomTrans fixes exactly that, and nothing else:

• Works only while Chrome's translation is on. Translate a page with Chrome as usual; anything that appears afterwards is translated automatically. On pages Chrome hasn't translated, DomTrans does nothing.
• Replaces text in place, so it looks like Chrome's own translation — no side-by-side text, no pop-ups.
• Re-opening the same menu is instant: translations are cached, no repeat requests.
• Chrome's "Show original" also restores everything DomTrans translated.
• Respects translate="no" / notranslate, and never touches input fields, text areas, editable regions or code blocks.
• Two engines, switchable in the pop-up:
  – Google (online): at most one request per second for the whole browser, only for text you can see, nothing from background tabs, and an automatic pause if Google limits requests. Translations are cached on your device, so the same text is never sent twice.
  – On-device (Chrome 138+ on desktop): uses Chrome's built-in translation model. Nothing leaves your browser and there are no limits.
• Toolbar pop-up: an on/off switch, the engine, a "Translate into" choice (defaults to Chrome's language), and a count of what was translated on the page.
• Settings page for the details: timings, request interval, visible-only, background tabs, cache, and more. Save applies them at once; Restore defaults undoes everything.

Privacy: only text that appears after Chrome has translated the page is handled. In online mode it is sent to Google Translate (translate.googleapis.com); in on-device mode it never leaves the browser. No URLs are collected; no analytics, ads or developer servers.
```

### Detailed description (Chinese / zh_CN)

This is the copy for the Chinese (Simplified) store listing, matching the extension's `zh_CN` locale. It says the same as the English description above.

```
Chrome 自带的网页翻译有个老问题：很多网站的下拉菜单、弹窗、提示框、滚动加载的列表是在你点击之后才插入页面的，Chrome 经常漏翻这些新内容，只能手动再翻译一次。

DomTrans 只解决这一件事：

• 只在 Chrome 翻译开启时工作。你照常用 Chrome 翻译网页，之后新出现的文字由 DomTrans 自动补译。没开 Chrome 翻译的页面，它什么都不做。
• 原地替换，保持 Chrome 原生翻译的观感，不加双语对照、不弹浮窗。
• 再次打开同一个菜单时直接使用缓存，瞬间完成，不重复请求。
• 点 Chrome 的“显示原文”，补译过的内容会一起恢复。
• 尊重网站的 translate="no" / notranslate 标记；不改动输入框、文本框、可编辑区域和代码块。
• 两种翻译引擎，可在弹窗中切换：
  – Google（在线）：整个浏览器每秒最多一个请求，只翻译看得见的内容，后台标签页不发请求，被 Google 限流时自动暂停。译文缓存在本机，同样的文字不会重复发送。
  – 本机（需要桌面版 Chrome 138+）：使用 Chrome 内置的翻译模型，文字不离开浏览器，也没有次数限制。
• 工具栏弹窗：一个开关、翻译引擎选择、一个“翻译成”选项（默认与 Chrome 一致），并显示本页已补译多少段。
• 设置页可调整细节：等待时间、请求间隔、只翻译可见内容、后台标签页、缓存等。点“保存”立即生效，点“恢复默认设置”一键还原。

隐私：只处理 Chrome 翻译开启后新出现的文字。在线模式下这些文字会发送到 Google 翻译（translate.googleapis.com）；本机模式下文字不离开浏览器。不收集网址，没有统计、广告或开发者服务器。
```

**Graphic assets** (all in the `store/` folder)
| Item | File | Size |
|---|---|---|
| Store icon | `store-icon-128.png` | 128×128 |
| Screenshot (at least 1, at most 5) | `screenshot-1280x800.png` | 1280×800 |
| Small promo tile | `promo-small-440x280.png` | 440×280 |
| Marquee promo tile (optional) | — | 1400×560 |

> The screenshot is a mock-up (side-by-side comparison + a rendering of the real pop-up). Before publishing, consider adding 1–2 screenshots (1280×800) from your own testing on real websites; reviewers and users both trust real screenshots more.

---

## 2. Privacy practices tab

**Single purpose**

```
When Chrome's built-in page translation is on, DomTrans translates text that appears on the page afterwards (menus, pop-ups, lazily loaded content) so the whole page stays translated.
```

**Permission justification**

`storage`
```
Saves the user's settings (on/off, target language, translation mode and the values on the settings page) and, in online mode, whether Google is currently limiting requests so DomTrans can pause.
```

Host permission `https://translate.googleapis.com/*`
```
In Google (online) mode, the background service worker sends newly appeared page text to Google Translate and receives the translation. This is the extension's only network request; in on-device mode it makes none.
```

Content script on `http://*/*` and `https://*/*` (the dashboard may show this as "Host permission" or "Content scripts")
```
Chrome's page translation can be used on any website, so the content script must be able to run on any site. It stays idle until Chrome marks the page as translated (class "translated-ltr"/"translated-rtl" on <html>); only then does it watch for newly added text and translate it in place (through Google Translate or Chrome's on-device Translator API, as the user chooses).
```

**Remote code**: choose **No, I am not using remote code**.
(The extension only receives translation data in JSON format from Google Translate; it doesn't load or execute any external JS.)

**Data usage** — tick:
- ☑ **Website content** (text, etc.)
- Leave every other category unticked (no personally identifiable information, health, financial, authentication information, personal communications, location, web history or user activity is collected).

Then tick the three certifications:
- ☑ I do not sell or transfer user data to third parties, outside of the approved use cases
- ☑ I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- ☑ I do not use or transfer user data to determine creditworthiness or for lending purposes

> Sending text to Google Translate is a transfer that is necessary for the single purpose, so it is an approved use.

**Privacy policy URL**: put `PRIVACY.md` at a public URL (see "Step 1: Host the privacy policy" in the README) and enter it here.

---

## 3. Distribution tab

- Payments: Free
- Visibility: start with **Unlisted** or **Private** (testers only) to try it yourself, and switch to **Public** once you're happy; you can also go straight to Public.
- Regions: All regions

---

## 4. Test instructions tab (for the reviewer)

```
No account or credentials are needed.

1. Open any website in a foreign language that has drop-down menus (for example a Swedish or German news or shopping site).
2. Translate the page with Chrome's built-in translation (right-click > "Translate to English").
3. Open a drop-down menu or anything else that appears after the click. Its text is translated within about one second. Without DomTrans it usually stays in the original language.
4. Click "Show original" in Chrome's translate bubble: the content DomTrans translated is restored too.
The toolbar pop-up shows whether DomTrans is translating on the tab and how many text blocks were translated.
5. Optional: in the pop-up, choose "On-device (Chrome)" (Chrome 138+ on desktop), translate the page again and click once anywhere on the page; new content is then translated by Chrome's built-in model without any network request. The first use of a language pair downloads a model, which the pop-up shows.
```

If you put `test/test-page.html` at a public URL (for example on GitHub Pages), you can replace step 1 with that URL so the reviewer can reproduce it more easily.

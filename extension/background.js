/*
 * DomTrans — background service worker
 *
 * Receives batches of text from the content script and translates them with
 * Google Translate's public endpoint. Runs here (not in the page) so the
 * request is not blocked by the page's CORS / CSP rules.
 */
'use strict';

const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const MAX_ENCODED_CHARS_PER_REQUEST = 6000; // keeps the GET URL well under server limits
const MAX_CONCURRENT_REQUESTS = 4;
const REQUEST_TIMEOUT_MS = 10000;
const RATE_LIMIT_COOLDOWN_MS = 30000;
const CACHE_LIMIT = 5000;
const LANG_CODE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

const cache = new Map(); // `${tl}\u0001${text}` -> translation (in memory, lost when the worker sleeps)
let cooldownUntil = 0;

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'domtrans:translate') return false;

  const { texts, tl } = msg;
  if (!Array.isArray(texts) || typeof tl !== 'string' || !LANG_CODE.test(tl)) {
    sendResponse({ ok: false, error: 'bad request' });
    return false;
  }

  translateTexts(texts, tl).then(
    (translations) => sendResponse({ ok: true, translations }),
    (err) => sendResponse({ ok: false, error: String((err && err.message) || err) })
  );
  return true; // keep the message channel open for the async response
});

/** Translate a list of strings. Returns an array of the same length (null = failed). */
async function translateTexts(texts, tl) {
  const results = new Array(texts.length).fill(null);
  const misses = [];

  texts.forEach((raw, index) => {
    const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    if (!text) return;
    const hit = cache.get(cacheKey(tl, text));
    if (hit !== undefined) results[index] = hit;
    else misses.push({ index, text });
  });

  await Promise.all(
    chunkByEncodedLength(misses).map(async (chunk) => {
      const out = await translateChunk(chunk.map((c) => c.text), tl);
      chunk.forEach((c, i) => {
        const t = out[i];
        if (typeof t === 'string' && t) {
          results[c.index] = t;
          cachePut(cacheKey(tl, c.text), t);
        }
      });
    })
  );

  return results;
}

/**
 * Several texts go out in one request, separated by "\n". Google keeps the line
 * breaks, so the answer splits back into the same number of lines. If the line
 * count ever differs, fall back to one request per text so nothing is misaligned.
 */
async function translateChunk(texts, tl) {
  let joined;
  try {
    joined = await limited(() => callGoogle(texts.join('\n'), tl));
  } catch {
    return texts.map(() => null);
  }

  if (texts.length === 1) return [flatten(joined)];

  const lines = joined.split('\n').map((s) => s.trim());
  if (lines.length === texts.length) return lines;

  return Promise.all(
    texts.map((t) =>
      limited(() => callGoogle(t, tl))
        .then(flatten)
        .catch(() => null)
    )
  );
}

async function callGoogle(q, tl) {
  if (Date.now() < cooldownUntil) throw new Error('rate limited, cooling down');

  const url =
    `${ENDPOINT}?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, {
    credentials: 'omit',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (res.status === 429 || res.status === 503) {
    cooldownUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
    throw new Error(`rate limited (HTTP ${res.status})`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  // Response shape: [[["translation","original",...], ["translation2","original2",...]], null, "sv", ...]
  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('unexpected response');
  return data[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('');
}

function chunkByEncodedLength(items) {
  const chunks = [];
  let current = [];
  let size = 0;
  for (const item of items) {
    const len = encodeURIComponent(item.text).length + 3; // + "%0A" separator
    if (current.length && size + len > MAX_ENCODED_CHARS_PER_REQUEST) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += len;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

// --- small helpers ---------------------------------------------------------

let running = 0;
const waiting = [];

/** Run fn with at most MAX_CONCURRENT_REQUESTS network calls in flight. */
function limited(fn) {
  return new Promise((resolve, reject) => {
    waiting.push({ fn, resolve, reject });
    pump();
  });
}

function pump() {
  while (running < MAX_CONCURRENT_REQUESTS && waiting.length) {
    const { fn, resolve, reject } = waiting.shift();
    running++;
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        running--;
        pump();
      });
  }
}

function flatten(s) {
  return s.replace(/\s*\n\s*/g, ' ').trim();
}

function cacheKey(tl, text) {
  return `${tl}\u0001${text}`;
}

function cachePut(key, value) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
}

/**
 * DomTrans — online mode: a minimal client for Google Translate's free web
 * endpoint (client=gtx). It is unofficial: there is no key and no SLA, and
 * Google limits it per IP address. Callers must go through RequestQueue.
 */

export const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';

/** Keeps the GET URL well below what Google accepts. */
export const MAX_ENCODED_CHARS = 6000;

const TIMEOUT_MS = 10_000;

/** The request failed: network error, timeout, redirect, HTTP error or an unreadable answer. */
export class TranslateRequestError extends Error {
  /** @param {string} message  @param {{ status?: number }} [details] */
  constructor(message, { status = 0 } = {}) {
    super(message);
    this.name = 'TranslateRequestError';
    this.status = status;
  }
}

/** Google answered, but merged or split lines, so the answer can't be matched to the texts. */
export class LineMismatchError extends Error {
  constructor(expected, actual) {
    super(`expected ${expected} lines, got ${actual}`);
    this.name = 'LineMismatchError';
  }
}

/** Size a text adds to a request once URL-encoded, including the "\n" (%0A) that separates it from the next. */
export function encodedSize(text) {
  return encodeURIComponent(text).length + 3;
}

/**
 * Translates several texts with one request. They are joined with "\n";
 * Google keeps line breaks, so the answer splits back into one line per text.
 *
 * @param {string[]} texts  Non-empty, without line breaks.
 * @param {string} tl  Target language, in Google's codes.
 * @param {{ fetchImpl?: typeof fetch, endpoint?: string, timeoutMs?: number }} [options]
 * @returns {Promise<string[]>}
 * @throws {TranslateRequestError | LineMismatchError}
 */
export async function translateTexts(texts, tl, { fetchImpl = fetch, endpoint = ENDPOINT, timeoutMs = TIMEOUT_MS } = {}) {
  const joined = await request(texts.join('\n'), tl, { fetchImpl, endpoint, timeoutMs });
  if (texts.length === 1) return [joined.replace(/\s*\n\s*/g, ' ').trim()];

  const lines = joined.split('\n').map((line) => line.trim());
  if (lines.length !== texts.length) throw new LineMismatchError(texts.length, lines.length);
  return lines;
}

async function request(q, tl, { fetchImpl, endpoint, timeoutMs }) {
  const url = `${endpoint}?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(q)}`;

  let res;
  try {
    // redirect: 'error' — when Google blocks a client it redirects to a captcha
    // page; that must count as a failure, not be followed.
    res = await fetchImpl(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new TranslateRequestError(`request failed: ${(err && err.message) || err}`);
  }
  if (!res.ok) throw new TranslateRequestError(`HTTP ${res.status}`, { status: res.status });

  let data;
  try {
    data = await res.json();
  } catch {
    throw new TranslateRequestError('the answer is not JSON', { status: res.status });
  }
  // Shape: [[["translation","original",…], ["translation 2","original 2",…]], null, "sv", …]
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new TranslateRequestError('unexpected answer', { status: res.status });
  }
  return data[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('');
}

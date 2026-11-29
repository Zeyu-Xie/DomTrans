import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ENDPOINT,
  LineMismatchError,
  TranslateRequestError,
  encodedSize,
  translateTexts,
} from '../../extension/engines/online/service/google-client.js';

/** A fetch that answers like Google: one segment per line, keeping the "\n". */
function googleLike({ merge = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const q = new URL(url).searchParams.get('q');
    let lines = q.split('\n').map((l) => `<${l}>`);
    if (merge) lines = [lines.join(' ')];
    const segments = lines.map((t, i) => [t + (i < lines.length - 1 ? '\n' : ''), '', null]);
    return new Response(JSON.stringify([segments, null, 'sv']), { status: 200 });
  };
  return { calls, fetchImpl };
}

test('sends one GET with the texts joined by line breaks and splits the answer back', async () => {
  const { calls, fetchImpl } = googleLike();
  assert.deepEqual(await translateTexts(['Hej', 'Hej då'], 'zh-CN', { fetchImpl }), ['<Hej>', '<Hej då>']);

  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url.origin + url.pathname, ENDPOINT);
  assert.equal(url.searchParams.get('client'), 'gtx');
  assert.equal(url.searchParams.get('tl'), 'zh-CN');
  assert.equal(url.searchParams.get('q'), 'Hej\nHej då');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'error', 'a redirect to a captcha page must fail, not be followed');
});

test('a single text comes back on one line', async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify([[['Rad ett\n', ''], ['rad två', '']]]), { status: 200 });
  assert.deepEqual(await translateTexts(['x'], 'en', { fetchImpl }), ['Rad ett rad två']);
});

test('merged lines raise LineMismatchError', async () => {
  const { fetchImpl } = googleLike({ merge: true });
  await assert.rejects(translateTexts(['a', 'b'], 'en', { fetchImpl }), LineMismatchError);
});

test('HTTP errors, network errors and odd answers raise TranslateRequestError', async () => {
  const cases = [
    [async () => new Response('', { status: 429 }), 429],
    [async () => new Response('<html>sorry</html>', { status: 200 }), 200],
    [async () => new Response('{"a":1}', { status: 200 }), 200],
    [async () => { throw new TypeError('Failed to fetch'); }, 0],
  ];
  for (const [fetchImpl, status] of cases) {
    await assert.rejects(translateTexts(['a'], 'en', { fetchImpl }), (err) => {
      assert.ok(err instanceof TranslateRequestError, err.name);
      assert.equal(err.status, status);
      return true;
    });
  }
});

test('encodedSize counts URL-encoded characters plus the separator', () => {
  assert.equal(encodedSize('abc'), 6);
  assert.equal(encodedSize('å'), 9); // %C3%A5 + %0A
});

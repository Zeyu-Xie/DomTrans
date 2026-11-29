import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Backoff } from '../../extension/engines/online/service/backoff.js';
import { LineMismatchError } from '../../extension/engines/online/service/google-client.js';
import { RequestQueue } from '../../extension/engines/online/service/request-queue.js';
import { FakeClock } from './helpers.mjs';

/** A queue with a fake clock and a fake `send` that records each request. */
function setup({ send, minIntervalMs = 1000, maxRequestSize = 100, maxWaiting = 1000 } = {}) {
  const clock = new FakeClock();
  const sent = [];
  const backoff = new Backoff({ now: clock.read });
  const queue = new RequestQueue({
    send: async (texts, tl) => {
      sent.push({ texts: [...texts], tl, at: clock.now });
      return send ? send(texts, tl) : texts.map((t) => `[${tl}]${t}`);
    },
    backoff,
    shouldSplit: (err) => err instanceof LineMismatchError,
    sizeOf: (text) => text.length,
    maxRequestSize,
    minIntervalMs,
    maxWaiting,
    now: clock.read,
    setTimer: clock.setTimer,
  });
  return { clock, sent, backoff, queue };
}

test('sends one request per interval; texts that waited share the next one', async () => {
  const { clock, sent, queue } = setup();
  const a = queue.enqueue('a', 'en');
  await clock.advance(0);
  const b = queue.enqueue('b', 'en');
  const c = queue.enqueue('c', 'en');
  await clock.advance(999);
  assert.equal(sent.length, 1, 'second request must wait for the interval');
  await clock.advance(1);

  assert.deepEqual(sent.map((r) => [r.texts, r.at]), [[['a'], 0], [['b', 'c'], 1000]]);
  assert.deepEqual(await Promise.all([a, b, c]), ['[en]a', '[en]b', '[en]c']);
  assert.equal(queue.size, 0);
});

test('a text already queued or on its way is not sent twice', async () => {
  let answer;
  const { clock, sent, queue } = setup({ send: (texts) => new Promise((r) => (answer = () => r(texts.map((t) => `<${t}>`)))) });
  const first = queue.enqueue('Hej', 'en');
  assert.equal(queue.enqueue('Hej', 'en'), first, 'shared while waiting');
  await clock.advance(0);
  assert.equal(sent.length, 1);
  assert.equal(queue.enqueue('Hej', 'en'), first, 'shared while the request is on its way');
  answer();
  assert.equal(await first, '<Hej>');
  await clock.advance(2000);
  assert.equal(sent.length, 1);
});

test('one request holds one target language and no more than fits in a URL', async () => {
  const { clock, sent, queue } = setup({ maxRequestSize: 10 });
  queue.enqueue('aaaa', 'en');
  queue.enqueue('bbbb', 'de');
  queue.enqueue('cccc', 'en');
  queue.enqueue('dddd', 'en'); // 4 + 4 + 4 > 10
  await clock.advance(3000);
  assert.deepEqual(
    sent.map((r) => [r.tl, r.texts]),
    [['en', ['aaaa', 'cccc']], ['de', ['bbbb']], ['en', ['dddd']]]
  );
});

test('refuses at once a text too large for any request', async () => {
  const { clock, sent, queue } = setup({ maxRequestSize: 5 });
  assert.equal(await queue.enqueue('x'.repeat(6), 'en'), null);
  await clock.advance(1000);
  assert.equal(sent.length, 0);
});

test('when Google merges lines, the batch is split in half, still one request per interval', async () => {
  const { clock, sent, queue, backoff } = setup({
    send: (texts, tl) => {
      if (texts.length > 1) throw new LineMismatchError(texts.length, 1);
      return texts.map((t) => `[${tl}]${t}`);
    },
  });
  const results = ['a', 'b', 'c'].map((t) => queue.enqueue(t, 'en'));
  await clock.advance(5000);

  assert.deepEqual(sent.map((r) => [r.texts, r.at]), [
    [['a', 'b', 'c'], 0],
    [['a', 'b'], 1000],
    [['a'], 2000],
    [['b'], 3000],
    [['c'], 4000],
  ]);
  assert.deepEqual(await Promise.all(results), ['[en]a', '[en]b', '[en]c']);
  assert.equal(backoff.failures, 0, 'a merge is not a failure');
});

test('a failure backs off, drops everything waiting and refuses new texts until the pause is over', async () => {
  let fail = true;
  const { clock, sent, queue, backoff } = setup({
    send: (texts, tl) => {
      if (fail) throw new Error('HTTP 429');
      return texts.map((t) => `[${tl}]${t}`);
    },
  });
  const a = queue.enqueue('a', 'en');
  await clock.advance(0);
  const b = queue.enqueue('b', 'en'); // waiting when the failure comes in
  assert.equal(await a, null);
  assert.equal(await b, null);
  assert.equal(backoff.remainingMs(), 30_000);

  assert.equal(await queue.enqueue('c', 'en'), null, 'refused while paused');
  await clock.advance(29_999);
  assert.equal(sent.length, 1, 'nothing sent while paused');

  fail = false;
  await clock.advance(1);
  const d = queue.enqueue('d', 'en');
  await clock.advance(0);
  assert.equal(await d, '[en]d');
  assert.equal(backoff.failures, 0, 'a success resets the back-off');
});

test('a new interval applies from the next request on', async () => {
  const { clock, sent, queue } = setup();
  queue.enqueue('a', 'en');
  await clock.advance(0);
  queue.setMinInterval(3000);
  queue.enqueue('b', 'en');
  await clock.advance(2999);
  assert.equal(sent.length, 1);
  await clock.advance(1);
  assert.deepEqual(sent.map((r) => r.at), [0, 3000]);
});

test('refuses texts once too many are waiting', async () => {
  const { clock, queue } = setup({ maxWaiting: 2 });
  queue.enqueue('a', 'en');
  queue.enqueue('b', 'en');
  assert.equal(await queue.enqueue('c', 'en'), null);
  await clock.advance(0);
});

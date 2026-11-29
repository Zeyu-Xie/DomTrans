import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadClassic, sleep } from './helpers.mjs';

const { DomTrans } = loadClassic(['content/contract.js', 'content/batcher.js']);
const { Batcher } = DomTrans;

function fakeDocument() {
  const listeners = new Set();
  return {
    visibilityState: 'visible',
    addEventListener: (type, fn) => type === 'visibilitychange' && listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    setVisibility(state) {
      this.visibilityState = state;
      for (const fn of listeners) fn();
    },
    listenerCount: () => listeners.size,
  };
}

function collect(options, doc = fakeDocument()) {
  const batches = [];
  const batcher = new Batcher(options, (items) => batches.push([...items]), doc);
  return { batcher, batches, doc };
}

test('sends one batch once new items stop arriving', async () => {
  const { batcher, batches } = collect({ delayMs: 40, maxWaitMs: 1000, pauseWhenHidden: false });
  batcher.add('a');
  await sleep(15);
  batcher.add('b');
  batcher.add('a'); // duplicates are kept once
  await sleep(25);
  assert.equal(batches.length, 0, 'still waiting for things to settle');
  await sleep(40);
  assert.deepEqual(batches, [['a', 'b']]);
});

test('does not wait longer than maxWaitMs while items keep coming', async () => {
  const { batcher, batches } = collect({ delayMs: 40, maxWaitMs: 100, pauseWhenHidden: false });
  const started = Date.now();
  for (let i = 0; i < 12 && !batches.length; i++) {
    batcher.add(i);
    await sleep(20);
  }
  assert.equal(batches.length, 1);
  assert.ok(Date.now() - started < 200, 'the batch went out around maxWaitMs');
});

test('holds batches while the tab is hidden and sends them when it is shown', async () => {
  const doc = fakeDocument();
  const { batcher, batches } = collect({ delayMs: 10, maxWaitMs: 50, pauseWhenHidden: true }, doc);
  doc.setVisibility('hidden');
  batcher.add('a');
  await sleep(40);
  batcher.add('b');
  await sleep(40);
  assert.equal(batches.length, 0);
  doc.setVisibility('visible');
  assert.deepEqual(batches, [['a', 'b']]);

  batcher.dispose();
  assert.equal(doc.listenerCount(), 0);
});

test('drops the oldest items beyond maxItems, and clear() drops everything', async () => {
  const { batcher, batches } = collect({ delayMs: 10, maxWaitMs: 10, pauseWhenHidden: false, maxItems: 2 });
  batcher.add('a');
  batcher.add('b');
  batcher.add('c');
  await sleep(30);
  assert.deepEqual(batches, [['b', 'c']]);

  batcher.add('d');
  batcher.clear();
  await sleep(30);
  assert.equal(batches.length, 1);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TranslationCache } from '../../extension/engines/online/service/cache.js';

// Node has no IndexedDB, so these tests cover the in-memory tier and the
// fallback. The IndexedDB tier is checked in the end-to-end test.

test('returns what was stored and nothing else', async () => {
  const cache = new TranslationCache({ indexedDB: undefined });
  await cache.putMany([['en\u0001Hej', 'Hi'], ['en\u0001Tack', 'Thanks']]);
  const found = await cache.getMany(['en\u0001Hej', 'en\u0001Tack', 'en\u0001Nej', 'en\u0001Hej']);
  assert.deepEqual([...found], [['en\u0001Hej', 'Hi'], ['en\u0001Tack', 'Thanks']]);
});

test('keeps the most recently used entries when memory is full', async () => {
  const cache = new TranslationCache({ indexedDB: undefined, memoryLimit: 2 });
  await cache.putMany([['a', '1'], ['b', '2']]);
  await cache.getMany(['a']); // a is now the most recent
  await cache.putMany([['c', '3']]); // pushes out b
  assert.deepEqual([...(await cache.getMany(['a', 'b', 'c'])).keys()], ['a', 'c']);
});

test('works from memory when IndexedDB cannot be opened', async () => {
  const brokenIdb = { open() { throw new Error('denied'); } };
  const cache = new TranslationCache({ indexedDB: brokenIdb });
  await cache.putMany([['k', 'v']]);
  assert.equal((await cache.getMany(['k'])).get('k'), 'v');
});

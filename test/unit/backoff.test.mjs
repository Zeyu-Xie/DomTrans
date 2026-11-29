import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Backoff } from '../../extension/engines/online/service/backoff.js';
import { memoryStorage } from './helpers.mjs';

test('each failure doubles the pause, up to the maximum; a success resets it', async () => {
  let now = 0;
  const backoff = new Backoff({ baseMs: 30_000, maxMs: 15 * 60_000, now: () => now });

  const pauses = [];
  for (let i = 0; i < 7; i++) pauses.push(await backoff.recordFailure());
  assert.deepEqual(pauses, [30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
  assert.equal(backoff.remainingMs(), 900_000);

  now += 400_000;
  assert.equal(backoff.remainingMs(), 500_000);

  await backoff.recordSuccess();
  assert.equal(backoff.remainingMs(), 0);
  assert.equal(await backoff.recordFailure(), 30_000);
});

test('configure() changes the pauses from the next failure on', async () => {
  const backoff = new Backoff({ now: () => 0 });
  assert.equal(await backoff.recordFailure(), 30_000);
  backoff.configure({ baseMs: 5_000, maxMs: 60_000 });
  assert.equal(await backoff.recordFailure(), 10_000);
  assert.equal(await backoff.recordFailure(), 20_000);
  await backoff.recordFailure();
  assert.equal(await backoff.recordFailure(), 60_000, 'capped by the new maximum');
});

test('survives a service worker restart through storage', async () => {
  const storage = memoryStorage();
  let now = 1_000;
  const before = new Backoff({ storage, now: () => now });
  await before.recordFailure();
  await before.recordFailure();

  now += 10_000;
  const after = new Backoff({ storage, now: () => now }); // a fresh worker
  await after.load();
  assert.equal(after.failures, 2);
  assert.equal(after.remainingMs(), 50_000);
  assert.equal(await after.recordFailure(), 120_000, 'keeps doubling from the saved count');
});

test('works without storage, and when storage throws', async () => {
  const broken = { get: async () => { throw new Error('no'); }, set: async () => { throw new Error('no'); } };
  for (const storage of [null, broken]) {
    const backoff = new Backoff({ storage });
    await backoff.load();
    assert.equal(await backoff.recordFailure(), 30_000);
    assert.ok(backoff.remainingMs() > 0);
  }
});

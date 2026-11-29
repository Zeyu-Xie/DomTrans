import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadClassic, plain } from './helpers.mjs';

const { DomTransShared: S } = loadClassic(['shared/settings.js']);

test('every setting has a default within its range, and the defaults are frozen', () => {
  for (const [section, fields] of Object.entries(S.CONFIG_SCHEMA)) {
    for (const [key, field] of Object.entries(fields)) {
      const value = S.DEFAULT_CONFIG[section][key];
      assert.equal(value, field.default, `${section}.${key}`);
      if (field.type === 'number') assert.ok(value >= field.min && value <= field.max, `${section}.${key}`);
    }
  }
  assert.ok(Object.isFrozen(S.DEFAULT_CONFIG) && Object.isFrozen(S.DEFAULT_CONFIG.online));
});

test('sanitizeConfig keeps valid overrides and repairs everything else', () => {
  const config = S.sanitizeConfig({
    online: { minIntervalMs: 2500, batchDelayMs: 999_999, onlyVisible: 'yes', cacheDays: 7.6 },
    local: { batchDelayMs: 800, batchMaxWaitMs: 100 },
    general: null,
    unknown: { x: 1 },
  });
  assert.equal(config.online.minIntervalMs, 2500);
  assert.equal(config.online.batchDelayMs, 5000, 'clamped to the maximum');
  assert.equal(config.online.onlyVisible, true, 'wrong type → default');
  assert.equal(config.online.cacheDays, 8, 'rounded');
  assert.equal(config.local.batchMaxWaitMs, 800, 'never below batchDelayMs');
  assert.deepEqual(plain(config.general), plain(S.DEFAULT_CONFIG.general));
  assert.equal(config.unknown, undefined);

  for (const damaged of [undefined, null, 'x', 42, []]) {
    assert.deepEqual(plain(S.sanitizeConfig(damaged)), plain(S.DEFAULT_CONFIG));
  }
});

test('configOverrides stores only what differs from the defaults', () => {
  const values = plain(S.DEFAULT_CONFIG);
  assert.deepEqual(plain(S.configOverrides(values)), {});
  values.online.skipMostlyNumeric = false;
  values.local.detectMinChars = 40;
  assert.deepEqual(plain(S.configOverrides(values)), { online: { skipMostlyNumeric: false }, local: { detectMinChars: 40 } });
  assert.deepEqual(plain(S.sanitizeConfig(S.configOverrides(values))), values, 'round trip');
});

test('sanitizeSettings fills in the quick settings', () => {
  assert.deepEqual(plain(S.sanitizeSettings({ mode: 'local', enabled: 'no' })), { enabled: true, targetLang: 'auto', mode: 'local' });
  assert.deepEqual(plain(S.sanitizeSettings({ mode: 'other' })), plain(S.DEFAULTS));
});

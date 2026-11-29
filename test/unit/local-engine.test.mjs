import assert from 'node:assert/strict';
import { test } from 'node:test';

import { flush, loadClassic, plain } from './helpers.mjs';

const FILES = ['shared/settings.js', 'content/contract.js', 'engines/local/model-slot.js', 'engines/local/content-engine.js'];

/**
 * The on-device engine running against fake Translator / LanguageDetector
 * APIs that behave like Chrome's: create() needs user activation unless the
 * model is "available".
 */
function setup({ availability = 'available', activation = false, detector = null, withTranslator = true, createFails = null, options = {} } = {}) {
  const userActivation = { isActive: activation };
  const listeners = new Map();
  const created = [];
  const destroyed = [];
  const progressListeners = [];
  let releaseCreate = null;

  const availabilityOf = (s, t) => (typeof availability === 'function' ? availability(s, t) : availability);
  const Translator = {
    async availability({ sourceLanguage, targetLanguage }) {
      return availabilityOf(sourceLanguage, targetLanguage);
    },
    create(options) {
      const pair = `${options.sourceLanguage}>${options.targetLanguage}`;
      if (availabilityOf(options.sourceLanguage, options.targetLanguage) !== 'available' && !userActivation.isActive) {
        return Promise.reject(Object.assign(new Error('Requires a user gesture'), { name: 'NotAllowedError' }));
      }
      if (createFails) return Promise.reject(createFails);
      options.monitor?.({ addEventListener: (type, fn) => type === 'downloadprogress' && progressListeners.push(fn) });
      created.push(pair);
      const instance = {
        translate: async (text) => `[${pair}]${text}`,
        destroy: () => destroyed.push(pair),
      };
      if (availabilityOf(options.sourceLanguage, options.targetLanguage) === 'available') return Promise.resolve(instance);
      return new Promise((resolve) => (releaseCreate = () => resolve(instance))); // a download
    },
  };

  const globals = {
    navigator: { userActivation },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
  };
  if (withTranslator) globals.Translator = Translator;
  if (detector) globals.LanguageDetector = detector;

  const ctx = loadClassic(FILES, globals);
  let readyCalls = 0;
  const engine = ctx.DomTrans.contract.createEngine('local', {
    onReady: () => readyCalls++,
    options: { ...ctx.DomTransShared.DEFAULT_CONFIG.local, ...options },
  });

  return {
    engine,
    DEFER: ctx.DomTrans.contract.DEFER,
    toModelLang: ctx.DomTrans.local.toModelLang,
    created,
    destroyed,
    readyCalls: () => readyCalls,
    armedListeners: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    /** A real click on the page: it grants user activation. */
    click({ trusted = true } = {}) {
      userActivation.isActive = trusted;
      for (const fn of [...(listeners.get('pointerdown') ?? [])]) fn({ type: 'pointerdown', isTrusted: trusted });
    },
    progress: (loaded) => progressListeners.forEach((fn) => fn({ loaded })),
    finishDownload: () => releaseCreate?.(),
  };
}

const translate = async (engine, texts, target, pageLang) => [...(await engine.translate(texts, target, { pageLang }))];

function fakeDetector(detect) {
  return {
    availability: async () => 'available',
    create: async () => ({ detect: async (text) => detect(text), destroy() {} }),
  };
}

test('translates on the device, using the page language as the source', async () => {
  const { engine, created } = setup();
  assert.deepEqual(await translate(engine, ['Hej världen', 'Tack'], 'en', 'sv'), ['[sv>en]Hej världen', '[sv>en]Tack']);
  assert.deepEqual(created, ['sv>en']);
  assert.deepEqual(plain(engine.status()), { state: 'ready', source: 'sv', target: 'en' });
});

test("maps DomTrans's Google codes to the BCP 47 codes Chrome's models use", async () => {
  const { engine, created, toModelLang } = setup();
  await translate(engine, ['Hej'], 'zh-TW', 'sv');
  await translate(engine, ['Hej'], 'zh-CN', 'sv');
  await translate(engine, ['Hej'], 'iw', 'nb');
  assert.deepEqual(created, ['sv>zh-Hant', 'sv>zh', 'no>he']);
  assert.equal(toModelLang('tl'), 'fil');
});

test('leaves text alone when it is already in the target language', async () => {
  const { engine, created } = setup();
  assert.deepEqual(await translate(engine, ['Settings'], 'en', 'en'), [null]);
  assert.deepEqual(created, []);
});

test('defers until the user clicks when Chrome requires a gesture, then asks for a retry', async () => {
  const t = setup({ availability: 'downloadable' });
  assert.deepEqual(await translate(t.engine, ['Hej'], 'en', 'sv'), [t.DEFER]);
  assert.equal(t.engine.status().state, 'needs-gesture');
  assert.ok(t.armedListeners() > 0, 'waits for a click');

  t.click({ trusted: false }); // synthetic events carry no user activation
  assert.equal(t.created.length, 0);

  t.click();
  assert.equal(t.engine.status().state, 'preparing');
  t.progress(0.42);
  assert.deepEqual(plain(t.engine.status()), { state: 'downloading', progress: 0.42, source: 'sv', target: 'en' });

  t.finishDownload();
  await flush();
  assert.equal(t.readyCalls(), 1, 'the controller is told to retry');
  assert.equal(t.armedListeners(), 0, 'stops listening once the gesture was used');
  assert.deepEqual(await translate(t.engine, ['Hej'], 'en', 'sv'), ['[sv>en]Hej']);
});

test('starts the download at once when the user has just interacted with the page', async () => {
  const t = setup({ availability: 'downloadable', activation: true });
  assert.deepEqual(await translate(t.engine, ['Hej'], 'en', 'sv'), [t.DEFER], "doesn't wait for the download");
  assert.deepEqual(t.created, ['sv>en']);
  t.finishDownload();
  await flush();
  assert.equal(t.readyCalls(), 1);
});

test('reports a language pair the device cannot translate', async () => {
  const { engine } = setup({ availability: (s, tl) => (tl === 'ms' ? 'unavailable' : 'available') });
  assert.deepEqual(await translate(engine, ['Hej'], 'ms', 'sv'), [null]);
  assert.deepEqual(plain(engine.status()), { state: 'unsupported-pair', source: 'sv', target: 'ms' });
});

test('detects the language of longer text, and of the page when it declares none', async () => {
  const detector = fakeDetector((text) =>
    text.startsWith('This') ? [{ detectedLanguage: 'en', confidence: 0.98 }] : [{ detectedLanguage: 'sv', confidence: 0.9 }]
  );
  const { engine } = setup({ detector });
  assert.deepEqual(await translate(engine, ['This sentence is clearly written in English', 'Kort'], 'zh-CN', 'sv'), [
    '[en>zh]This sentence is clearly written in English',
    '[sv>zh]Kort',
  ]);
  // No <html lang>: the page language is guessed from the text.
  assert.deepEqual(await translate(engine, ['Det här är en svensk mening', 'Ja'], 'en', ''), [
    '[sv>en]Det här är en svensk mening',
    '[sv>en]Ja',
  ]);
});

test('ignores detections that are not confident', async () => {
  const detector = fakeDetector(() => [{ detectedLanguage: 'en', confidence: 0.4 }]);
  const { engine } = setup({ detector });
  assert.deepEqual(await translate(engine, ['Det här är en ganska lång svensk mening'], 'zh-CN', 'sv'), [
    '[sv>zh]Det här är en ganska lång svensk mening',
  ]);
});

test('takes its scheduling and detection thresholds from the configuration', async () => {
  const detector = fakeDetector(() => [{ detectedLanguage: 'en', confidence: 0.5 }]);
  const strict = setup({ detector });
  assert.deepEqual(await translate(strict.engine, ['Short text'], 'zh-CN', 'sv'), ['[sv>zh]Short text'], 'too short and not confident enough');

  const loose = setup({ detector, options: { detectMinChars: 5, detectConfidencePct: 40, onlyVisible: true, batchDelayMs: 10 } });
  assert.deepEqual(await translate(loose.engine, ['Short text'], 'zh-CN', 'sv'), ['[en>zh]Short text']);
  assert.equal(loose.engine.policy.onlyVisible, true);
  assert.equal(loose.engine.policy.batchDelayMs, 10);
});

test('gives up when the page language is unknown and there is no detector', async () => {
  const { engine } = setup();
  assert.deepEqual(await translate(engine, ['Hej'], 'en', ''), [null]);
  assert.equal(engine.status().state, 'unknown-source');
});

test('a model that fails to load is reported as failed', async () => {
  const { engine } = setup({ createFails: new Error('download failed') });
  assert.deepEqual(await translate(engine, ['Hej'], 'en', 'sv'), [null]);
  assert.equal(engine.status().state, 'failed');
});

test('without the Translator API every text is left alone', async () => {
  const { engine } = setup({ withTranslator: false });
  assert.deepEqual(await translate(engine, ['Hej'], 'en', 'sv'), [null]);
  assert.deepEqual(plain(engine.status()), { state: 'unsupported-browser' });
});

test('dispose() destroys the models and stops waiting for clicks', async () => {
  const t = setup({ availability: (s) => (s === 'sv' ? 'available' : 'downloadable') });
  await translate(t.engine, ['Hej'], 'en', 'sv');
  await translate(t.engine, ['Hallo'], 'en', 'de');
  assert.ok(t.armedListeners() > 0);
  t.engine.dispose();
  assert.deepEqual(t.destroyed, ['sv>en']);
  assert.equal(t.armedListeners(), 0);
});

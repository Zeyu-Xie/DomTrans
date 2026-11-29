import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadClassic, plain } from './helpers.mjs';

const { DomTrans } = loadClassic(['content/contract.js', 'content/text.js']);
const { normalizeLang, splitText, isTranslatableText, isMostlyNumeric, isInTargetScript } = DomTrans.text;

test('isMostlyNumeric: prices, clocks and counters are skipped; sentences with numbers are not', () => {
  for (const text of ['123,45 SEK', '17:29 idag', '+1,42 % i år', '3 st', '(14,39% i år)', '1 234 kr']) {
    assert.equal(isMostlyNumeric(text), true, text);
  }
  for (const text of ['Ordern är genomförd', 'för 3 minuter sedan', 'Nyheter (del 2)', 'OMXS30 Stockholm']) {
    assert.equal(isMostlyNumeric(text), false, text);
  }
});

test('normalizeLang maps tags to Google Translate codes', () => {
  const cases = { 'zh-Hans': 'zh-CN', zh_TW: 'zh-TW', 'zh-HK': 'zh-TW', nb: 'no', he: 'iw', fil: 'tl', 'sv-SE': 'sv', '': '', '123': '' };
  for (const [input, expected] of Object.entries(cases)) assert.equal(normalizeLang(input), expected, input);
});

test('splitText keeps outer whitespace and collapses inner whitespace', () => {
  assert.deepEqual(plain(splitText('  Hej\n   världen \t')), { lead: '  ', core: 'Hej världen', trail: ' \t' });
});

test('isTranslatableText needs a letter and no more than the maximum length', () => {
  assert.equal(isTranslatableText('Hej', 2000), true);
  assert.equal(isTranslatableText('12:30', 2000), false);
  assert.equal(isTranslatableText('', 2000), false);
  assert.equal(isTranslatableText('a'.repeat(2001), 2000), false);
  assert.equal(isTranslatableText('a'.repeat(2001), 5000), true);
});

test('isInTargetScript recognizes text already written in the target script', () => {
  assert.equal(isInTargetScript('设置 123', 'zh-CN'), true);
  assert.equal(isInTargetScript('設定', 'ja'), true);
  assert.equal(isInTargetScript('설정', 'ko'), true);
  assert.equal(isInTargetScript('Inställningar', 'zh-CN'), false);
  assert.equal(isInTargetScript('Hej', 'en'), false);
});

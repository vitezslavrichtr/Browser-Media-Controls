'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { keymap: K, defaults: D } = require('./load');

const ev = (o) => Object.assign({ key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, o);

test('letters follow the typed character (layout aware)', () => {
  assert.equal(K.comboFromEvent(ev({ key: 'k', code: 'KeyK' })), 'KeyK');
  // Czech QWERTZ: the key labelled Z sits where US has Y.
  assert.equal(K.comboFromEvent(ev({ key: 'z', code: 'KeyY' })), 'KeyZ');
  assert.equal(K.comboFromEvent(ev({ key: 'N', code: 'KeyN', shiftKey: true })), 'Shift+KeyN');
});

test('non-letters use the physical key (Czech number row types diacritics)', () => {
  assert.equal(K.comboFromEvent(ev({ key: 'ě', code: 'Digit2' })), 'Digit2');
  assert.equal(K.comboFromEvent(ev({ key: 'ú', code: 'BracketLeft' })), 'BracketLeft');
  assert.equal(K.comboFromEvent(ev({ key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: true })), 'Ctrl+ArrowLeft');
  assert.equal(K.comboFromEvent(ev({ key: 'Shift', code: 'ShiftLeft', shiftKey: true })), null);
});

test('normalizeCombo', () => {
  assert.equal(K.normalizeCombo('shift+arrowLeft'), 'Shift+ArrowLeft');
  assert.equal(K.normalizeCombo('k'), 'KeyK');
  assert.equal(K.normalizeCombo('Shift+Ctrl+k'), 'Ctrl+Shift+KeyK');
  assert.equal(K.normalizeCombo('5'), 'Digit5');
  assert.equal(K.normalizeCombo('ctrl+'), null);
});

test('default keymap has no conflicts', () => {
  const lookup = K.buildLookup(D.effectiveKeymap(D.mergeSettings({})));
  assert.deepEqual(lookup.conflicts, []);
  assert.equal(lookup.get('ArrowRight'), 'seek-fwd-small');
  assert.equal(lookup.get('Shift+KeyN'), 'marker-prev');
  assert.equal(lookup.get('Digit5'), 'jump-5');
});

test('overrides replace and disable bindings', () => {
  const s = D.mergeSettings({ keymap: { 'toggle-play': ['Space'], 'seek-fwd-small': [] } });
  const lookup = K.buildLookup(D.effectiveKeymap(s));
  assert.equal(lookup.get('Space'), 'toggle-play');
  assert.equal(lookup.get('KeyK'), undefined);
  assert.equal(lookup.get('ArrowRight'), undefined);
});

test('conflicts are reported', () => {
  const lookup = K.buildLookup({ a: ['KeyK'], b: ['KeyK'] });
  assert.equal(lookup.get('KeyK'), 'a');
  assert.equal(lookup.conflicts.length, 1);
});

test('labels', () => {
  assert.equal(K.labelForCombo('Shift+ArrowLeft'), 'Shift + ←');
  assert.equal(K.labelForCombo('KeyK'), 'K');
  assert.equal(K.labelForCombo('BracketRight'), ']');
  assert.equal(K.labelForCombo('Digit0'), '0');
});

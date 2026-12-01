'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { time: T } = require('./load');

test('formatTime', () => {
  assert.equal(T.formatTime(0), '0:00');
  assert.equal(T.formatTime(75), '1:15');
  assert.equal(T.formatTime(3725), '1:02:05');
  assert.equal(T.formatTime(59.99), '0:59');
  assert.equal(T.formatTime(-90), '-1:30');
  assert.equal(T.formatTime(12.34, { tenths: true }), '0:12.3');
  assert.equal(T.formatTime(Infinity), '--:--');
  assert.equal(T.formatTime(NaN), '--:--');
});

test('formatDelta', () => {
  assert.equal(T.formatDelta(5), '+5 s');
  assert.equal(T.formatDelta(-30), '-30 s');
  assert.equal(T.formatDelta(0.04), '+0.04 s');
  assert.equal(T.formatDelta(-90), '-1:30');
  assert.equal(T.formatDelta(300), '+5:00');
});

test('computeBounds', () => {
  assert.deepEqual(T.computeBounds([], 120), { start: 0, end: 120, span: 120, live: false });
  assert.deepEqual(T.computeBounds([[100, 160]], Infinity), { start: 100, end: 160, span: 60, live: true });
  assert.deepEqual(T.computeBounds([[0, 10], [20, 50]], 50), { start: 0, end: 50, span: 50, live: false });
  assert.equal(T.computeBounds([], NaN), null);
  assert.equal(T.computeBounds([], Infinity), null);
});

test('planSeek clamps to the available range', () => {
  const vod = T.computeBounds([], 600);
  assert.deepEqual(T.planSeek(100, { delta: 5 }, vod), { target: 105, clamped: null });
  assert.deepEqual(T.planSeek(2, { delta: -5 }, vod), { target: 0, clamped: 'start' });
  assert.deepEqual(T.planSeek(598, { delta: 30 }, vod), { target: 600 - T.VOD_END_MARGIN, clamped: 'end' });
  const live = T.computeBounds([[1000, 1060]], Infinity);
  assert.deepEqual(T.planSeek(1050, { delta: 30 }, live), { target: 1060 - T.LIVE_EDGE_MARGIN, clamped: 'end' });
  assert.deepEqual(T.planSeek(1050, { delta: -300 }, live), { target: 1000, clamped: 'start' });
  assert.deepEqual(T.planSeek(1050, { absolute: 1010 }, live), { target: 1010, clamped: null });
  assert.deepEqual(T.planSeek(10, { delta: 5 }, null), { target: 15, clamped: null });
});

test('planSeek keeps a tiny window seekable', () => {
  const tiny = T.computeBounds([[0, 2]], Infinity);
  const r = T.planSeek(0, { delta: 10 }, tiny);
  assert.equal(r.clamped, 'end');
  assert.equal(r.target, 1);
});

test('findGapJump only jumps small holes', () => {
  const buf = [[0, 6], [6.5, 12]];
  assert.equal(T.findGapJump(buf, 5.99, 2), 6.5);
  assert.equal(T.findGapJump(buf, 6.2, 2), 6.5);
  assert.equal(T.findGapJump(buf, 3, 2), null, 'data ahead -> no jump');
  assert.equal(T.findGapJump([[0, 6], [10, 12]], 6, 2), null, 'gap too large');
  assert.equal(T.findGapJump([], 1, 2), null);
});

test('parseTimeInput', () => {
  assert.deepEqual(T.parseTimeInput('1:05:30'), { kind: 'abs', value: 3930 });
  assert.deepEqual(T.parseTimeInput('83:12'), { kind: 'abs', value: 4992 });
  assert.deepEqual(T.parseTimeInput('45'), { kind: 'abs', value: 2700 });
  assert.deepEqual(T.parseTimeInput('1h20m'), { kind: 'abs', value: 4800 });
  assert.deepEqual(T.parseTimeInput('1h 20m 5s'), { kind: 'abs', value: 4805 });
  assert.deepEqual(T.parseTimeInput('90s'), { kind: 'abs', value: 90 });
  assert.deepEqual(T.parseTimeInput('+90s'), { kind: 'rel', value: 90 });
  assert.deepEqual(T.parseTimeInput('-2m'), { kind: 'rel', value: -120 });
  assert.deepEqual(T.parseTimeInput('+5'), { kind: 'rel', value: 300 });
  assert.deepEqual(T.parseTimeInput('-1:30'), { kind: 'rel', value: -90 });
  assert.deepEqual(T.parseTimeInput('50%'), { kind: 'pct', value: 50 });
  assert.deepEqual(T.parseTimeInput('2,5m'), { kind: 'abs', value: 150 });
  for (const bad of ['', 'abc', '1:75', '150%', '-50%', '+', null]) {
    assert.equal(T.parseTimeInput(bad), null, String(bad));
  }
});

test('resolveTimeInput is relative to the start of the available range', () => {
  const b = T.computeBounds([[1000, 4600]], Infinity);
  assert.equal(T.resolveTimeInput({ kind: 'abs', value: 60 }, 2000, b), 1060);
  assert.equal(T.resolveTimeInput({ kind: 'rel', value: -30 }, 2000, b), 1970);
  assert.equal(T.resolveTimeInput({ kind: 'pct', value: 50 }, 2000, b), 2800);
  assert.equal(T.resolveTimeInput({ kind: 'abs', value: 60 }, 0, null), 60);
  assert.equal(T.resolveTimeInput(null, 0, b), null);
});

test('median and round', () => {
  assert.equal(T.median([3, 1, 2]), 2);
  assert.equal(T.median([4, 1, 2, 3]), 2.5);
  assert.equal(T.median([]), null);
  assert.equal(T.round(1.23456, 2), 1.23);
});

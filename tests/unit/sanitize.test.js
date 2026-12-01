'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitize: S } = require('./load');

test('query strings and fragments are dropped', () => {
  const r = S.sanitizeUrl('https://cdn.example.com/live/ch1/manifest.mpd?token=SECRET#x');
  assert.equal(r.host, 'cdn.example.com');
  assert.equal(r.path, '/live/ch1/manifest.mpd');
  assert.equal(r.ext, 'mpd');
  assert.ok(!JSON.stringify(r).includes('SECRET'));
});

test('ids and tokens are replaced, segment numbers grouped', () => {
  assert.equal(S.sanitizeUrl('https://a.b/seg-123456.m4s').path, '/seg-{n}.m4s');
  assert.equal(S.sanitizeUrl('https://a.b/seg-123457.m4s').key, S.sanitizeUrl('https://a.b/seg-123456.m4s').key);
  assert.equal(S.sanitizeUrl('https://a.b/u/123e4567-e89b-12d3-a456-426614174000/x').path, '/u/{uuid}/x');
  assert.equal(S.sanitizeUrl('https://a.b/s/0123456789abcdef0123/x').path, '/s/{hex}/x');
  assert.equal(S.sanitizeUrl('https://a.b/t/eyJhbGciOiJIUzI1NiJ9abc123xyz/x').path, '/t/{tok}/x');
  assert.equal(S.sanitizeUrl('https://a.b/QualityLevels(500000)/Fragments(video=1234567)').path,
    '/QualityLevels({n})/Fragments(video={n})');
  assert.equal(S.sanitizeUrl('https://a.b/channel/12/42').path, '/channel/12/42');
});

test('blob, data and invalid URLs', () => {
  assert.equal(S.sanitizeUrl('blob:https://a.b/123').key, 'blob:');
  assert.equal(S.sanitizeUrl('data:text/plain,hi').key, 'data:');
  assert.equal(S.sanitizeUrl('http://[bad').key, '{invalid}');
  assert.equal(S.sanitizeUrl('/rel/9999', 'https://x.y/').key, 'x.y/rel/{n}');
});

test('describeElement', () => {
  assert.equal(S.describeElement({ tagName: 'DIV', id: 'player', className: 'a b c d' }), 'div#player.a.b.c');
  assert.equal(S.describeElement(null), '');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { defaults: D } = require('./load');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'manifest.json'), 'utf8'));

test('manifest content scripts match CONTENT_JS', () => {
  assert.deepEqual(manifest.content_scripts[0].js, D.CONTENT_JS);
  assert.deepEqual(manifest.content_scripts[0].matches, D.BUILTIN_MATCHES);
});

test('all referenced files exist', () => {
  const root = path.join(__dirname, '..', '..');
  for (const f of [...D.CONTENT_JS, ...D.MAIN_DIAG_JS, manifest.background.service_worker,
    manifest.action.default_popup, manifest.options_ui.page, ...Object.values(manifest.icons)]) {
    assert.ok(fs.existsSync(path.join(root, f)), f);
  }
});

test('mergeSettings sanitises input', () => {
  const s = D.mergeSettings({ steps: { small: -3, medium: 'x' }, coalesceMs: 99999, interceptKeys: 0,
    blocking: { enabled: 1, hosts: ['ok.example.com', 'bad host', 'javascript:alert(1)'] },
    sites: ['https://example.com', 'ftp://x', 'https://evil.com/path'], unknown: 1 });
  assert.equal(s.steps.small, 0.1);
  assert.equal(s.steps.medium, 30);
  assert.equal(s.steps.large, 300);
  assert.equal(s.coalesceMs, 2000);
  assert.equal(s.interceptKeys, false);
  assert.equal(s.blocking.enabled, true);
  assert.deepEqual(s.blocking.hosts, ['ok.example.com']);
  assert.deepEqual(s.sites, ['https://example.com']);
  assert.equal('unknown' in s, false);
});

test('mergeSettings does not share state with defaults', () => {
  const a = D.mergeSettings({});
  a.steps.small = 99;
  a.blocking.hosts.push('x.com');
  assert.equal(D.mergeSettings({}).steps.small, 5);
  assert.deepEqual(D.mergeSettings({}).blocking.hosts, []);
});

test('site profiles and match patterns', () => {
  assert.equal(D.siteProfileFor('www.magentatv.cz').id, 'magenta-cz');
  assert.equal(D.siteProfileFor('magentatv.cz').id, 'magenta-cz');
  assert.equal(D.siteProfileFor('notmagentatv.cz'), null);
  const s = D.mergeSettings({ sites: ['https://example.com'] });
  assert.deepEqual(D.matchesFor(s), ['*://*.magentatv.cz/*', 'https://example.com/*']);
  assert.deepEqual(D.matchesFor(s, []), ['*://*.magentatv.cz/*']);
  assert.deepEqual(D.initiatorDomainsFor(s), ['magentatv.cz', 'example.com']);
  for (const h of D.TRACKER_PRESET) assert.ok(D.isValidHost(h), h);
});

test('MAIN-world diagnostics bundle is up to date and self-contained', () => {
  const { build, OUT } = require('../../tools/build-diag-bundle.js');
  const file = path.join(__dirname, '..', '..', OUT);
  assert.equal(fs.readFileSync(file, 'utf8'), build(), 'run: npm run build:diag');
  assert.deepEqual(D.MAIN_DIAG_JS, [OUT]);
  // No file may be shared between the isolated and MAIN registrations.
  assert.deepEqual(D.MAIN_DIAG_JS.filter((f) => D.CONTENT_JS.includes(f)), []);
});

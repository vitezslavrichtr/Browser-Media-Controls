'use strict';
// End-to-end tests: the unpacked extension in Chromium against local fixture
// pages served as tv.magentatv.cz. Run: npm run test:e2e
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const H = require('./harness');

const OUT = path.join(__dirname, '..', '.out');
let env;

before(async () => { env = await H.launch(); });
after(async () => { if (env) await env.close(); });

const t = (page) => page.evaluate(() => document.querySelector('video').currentTime);
const near = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg || 'value'}: expected ${expected} ±${tol}, got ${actual}`);

/** Pause at `time`, wait for the seek, reset the fixture's counters. */
async function prep(page, time) {
  await page.bringToFront();
  await page.evaluate((x) => {
    const v = document.querySelector('video');
    v.pause();
    v.currentTime = x;
  }, time);
  await H.waitIdle(page);
  await page.evaluate(() => { window.seekingCount = 0; window.siteKeyHits = 0; });
}

async function press(page, keys, gap) {
  for (const k of [].concat(keys)) {
    await page.keyboard.press(k);
    await H.sleep(gap || 40);
  }
}

const settle = () => H.sleep(800); // > coalesce delay + seek

describe('progressive video (vod.html)', () => {
  let page;
  before(async () => { page = await H.openFixture(env, 'vod.html'); await H.sleep(300); });
  after(async () => { await page.close(); });
  afterEach(async () => {
    await H.resetSettings(env.sw);
    await page.evaluate(() => { window.autoPlayAfterSeek = false; window.revertSeeks = false; });
  });

  it('attaches to the video and recognises Magenta TV', async () => {
    const st = await H.status(env.sw, page);
    assert.equal(st.hasVideo, true);
    assert.equal(st.site, 'magenta-cz');
    assert.equal(st.primary, true);
    assert.equal(st.live, false);
    near(st.span, 180, 0.1, 'span');
  });

  it('merges repeated presses into one precise seek and keeps the key from the page', async () => {
    await prep(page, 30);
    await press(page, ['ArrowRight', 'ArrowRight', 'ArrowRight']);
    await settle();
    near(await t(page), 45, 0.01, 'position');
    const c = await page.evaluate(() => ({ seeks: window.seekingCount, site: window.siteKeyHits }));
    assert.equal(c.seeks, 1, 'exactly one real seek');
    assert.equal(c.site, 0, 'page handler must not run');
  });

  it('medium/large steps and clamping at the end', async () => {
    await prep(page, 100);
    await press(page, 'Shift+ArrowLeft');
    await settle();
    near(await t(page), 70, 0.01, 'medium back');
    await press(page, 'Control+ArrowRight');
    await settle();
    const end = await t(page);
    assert.ok(end > 179.5 && end < 180, 'clamped just before the end, got ' + end);
  });

  it('frame stepping moves by one frame', async () => {
    await prep(page, 50);
    await press(page, 'Period');
    await H.sleep(300);
    near(await t(page), 50.04, 0.002, 'next frame');
    await press(page, ['Comma', 'Comma'], 250);
    await H.sleep(300);
    near(await t(page), 49.96, 0.002, 'two frames back');
    assert.equal(await page.evaluate(() => document.querySelector('video').paused), true);
  });

  it('go-to box: absolute and relative times', async () => {
    await prep(page, 0);
    await press(page, 'KeyG');
    await page.keyboard.type('1:30');
    await page.keyboard.press('Enter');
    await settle();
    near(await t(page), 90, 0.01, 'go to 1:30');
    await press(page, 'KeyG');
    await page.keyboard.type('-30s');
    await page.keyboard.press('Enter');
    await settle();
    near(await t(page), 60, 0.01, 'go to -30s');
    assert.equal(await page.evaluate(() => window.siteKeyHits), 0, 'typing in the box does not reach the page');
  });

  it('digit keys jump to a fraction; undo toggles back', async () => {
    await prep(page, 20);
    await H.sleep(300);
    await press(page, 'Digit5');
    await settle();
    near(await t(page), 90, 0.05, '50 %');
    await press(page, 'KeyU');
    await settle();
    near(await t(page), 20, 0.05, 'undo');
    await press(page, 'KeyU');
    await settle();
    near(await t(page), 90, 0.05, 'redo');
  });

  it('markers: add and jump between them', async () => {
    await prep(page, 30);
    await press(page, 'KeyB');
    await prep(page, 80);
    await press(page, 'KeyB');
    await prep(page, 0);
    await press(page, 'KeyN');
    await settle();
    near(await t(page), 30, 0.11, 'next marker');
    await press(page, 'KeyN');
    await settle();
    near(await t(page), 80, 0.11, 'next marker 2');
    await press(page, 'Shift+KeyN');
    await settle();
    near(await t(page), 30, 0.11, 'previous marker');
    assert.equal((await H.status(env.sw, page)).markers, 2);
    await H.command(env.sw, page, { action: 'clear-markers' });
  });

  it('typing in a text field is never intercepted', async () => {
    await prep(page, 10);
    const before = (await H.status(env.sw, page)).seekCount;
    await page.focus('#text');
    await press(page, 'ArrowRight');
    await settle();
    assert.equal((await H.status(env.sw, page)).seekCount, before, 'BMC did not seek');
    assert.equal(await page.evaluate(() => window.siteKeyHits), 1, 'the key reached the page');
    await page.evaluate(() => document.activeElement.blur());
  });

  it('keeps the paused state when the page auto-plays after a seek', async () => {
    await prep(page, 40);
    await page.evaluate(() => { window.autoPlayAfterSeek = true; });
    await press(page, 'ArrowRight');
    await H.sleep(1500);
    assert.equal(await page.evaluate(() => document.querySelector('video').paused), true, 'still paused');

    await H.setSettings(env.sw, { keepPauseState: false });
    await press(page, 'ArrowRight');
    await H.sleep(1200);
    assert.equal(await page.evaluate(() => document.querySelector('video').paused), false, 'control: page auto-play wins when disabled');
    await page.evaluate(() => document.querySelector('video').pause());
  });

  it('keeps the chosen speed across a source reload', async () => {
    await prep(page, 30);
    await press(page, ['BracketRight', 'BracketRight']);
    assert.equal(await page.evaluate(() => document.querySelector('video').playbackRate), 1.5);
    await page.evaluate(() => window.reloadSource());
    await page.waitForFunction(() => document.querySelector('video').readyState >= 1);
    await H.sleep(300);
    assert.equal(await page.evaluate(() => document.querySelector('video').playbackRate), 1.5, 'speed after reload');
    await press(page, 'Backslash');
    assert.equal(await page.evaluate(() => document.querySelector('video').playbackRate), 1);
  });

  it('detects a page that moves the playhead back after a seek', async () => {
    await prep(page, 60);
    const before = (await H.status(env.sw, page)).reverts;
    await page.evaluate(() => { window.revertSeeks = true; });
    await press(page, 'ArrowRight');
    await H.sleep(1500);
    near(await t(page), 60, 0.2, 'page reverted');
    assert.equal((await H.status(env.sw, page)).reverts, before + 1);
  });

  it('applies changed step sizes immediately', async () => {
    await H.setSettings(env.sw, { steps: { small: 2, medium: 30, large: 300 } });
    await prep(page, 10);
    await press(page, 'ArrowRight');
    await settle();
    near(await t(page), 12, 0.01, 'small step of 2 s');
  });

  it('offers to resume and seeks to the saved position', async () => {
    await prep(page, 100);
    await page.evaluate(async () => {
      const v = document.querySelector('video');
      await v.play();
      await new Promise((r) => setTimeout(r, 300));
      v.pause();
    });
    const saved = await t(page);
    await H.sleep(300);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('video').readyState >= 1);
    await H.sleep(500);
    assert.equal((await H.status(env.sw, page)).hasSavedPosition, true);
    await press(page, 'KeyR');
    await settle();
    near(await t(page), saved, 0.3, 'resumed');
  });

  it('overlay follows the page into fullscreen and back', async () => {
    const cdp = await env.context.newCDPSession(page);
    await cdp.send('Runtime.evaluate', { expression: "document.getElementById('player').requestFullscreen()", userGesture: true, awaitPromise: true });
    await H.sleep(300);
    await prep(page, 20);
    await press(page, 'ArrowRight');
    await H.sleep(200);
    const parentId = () => page.evaluate(() => {
      const h = document.querySelector('bmc-overlay');
      return h && h.parentElement ? h.parentElement.id || h.parentElement.tagName : null;
    });
    assert.equal(await parentId(), 'player');
    await cdp.send('Runtime.evaluate', { expression: 'document.exitFullscreen()', userGesture: true, awaitPromise: true });
    await H.sleep(300);
    assert.equal(await parentId(), 'HTML');
    await cdp.detach();
  });

  it('timeline panel renders (screenshot in tests/.out)', async () => {
    await prep(page, 42);
    await press(page, 'KeyT');
    await H.sleep(400);
    fs.mkdirSync(OUT, { recursive: true });
    await page.screenshot({ path: path.join(OUT, 'panel.png') });
    await press(page, 'KeyT');
    assert.deepEqual(page.errors.filter((e) => !/favicon/.test(e)), []);
  });
});

describe('guide page with a small preview (small.html)', () => {
  it('leaves arrow keys to the page', async () => {
    const page = await H.openFixture(env, 'small.html');
    await H.sleep(300);
    await page.bringToFront();
    await press(page, 'ArrowRight');
    await settle();
    const c = await page.evaluate(() => ({ site: window.siteKeyHits, seeks: window.seekingCount }));
    assert.equal(c.site, 1);
    assert.equal(c.seeks, 0);
    await page.close();
  });
});

describe('segmented MSE stream (dvr.html)', () => {
  afterEach(async () => { await H.resetSettings(env.sw); });

  it('live window: bounds, live-edge clamping and start clamping', async () => {
    const page = await H.openFixture(env, 'dvr.html');
    await page.waitForFunction(() => window.playerReady || window.playerError);
    const st = await H.status(env.sw, page);
    assert.equal(st.live, true);
    near(st.span, 60, 0.1, 'window');
    await prep(page, 30);
    await press(page, 'End');
    await settle();
    near(await t(page), 57, 0.05, 'live edge minus margin');
    await press(page, 'Home');
    await settle();
    near(await t(page), 0, 0.05, 'start');
    await press(page, 'ArrowLeft');
    await settle();
    near(await t(page), 0, 0.05, 'clamped at start');
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  it('stall guard skips a small hole in the buffered stream', async () => {
    const page = await H.openFixture(env, 'dvr.html', 'live=0&gap=0.5');
    await page.waitForFunction(() => window.playerReady || window.playerError);
    const ranges = await page.evaluate(() => {
      const b = document.querySelector('video').buffered;
      return Array.from({ length: b.length }, (_, i) => [b.start(i), b.end(i)]);
    });
    assert.equal(ranges.length, 2, 'fixture has a hole: ' + JSON.stringify(ranges));
    await prep(page, 2.5);
    await page.evaluate(() => document.querySelector('video').play());
    await page.waitForFunction(() => document.querySelector('video').currentTime > 5.5, null, { timeout: 8000 });
    assert.ok((await H.status(env.sw, page)).gapJumps >= 1);
    await page.close();
  });

  it('control: without the stall guard playback stays stuck at the hole', async () => {
    await H.setSettings(env.sw, { stallGuard: false });
    const page = await H.openFixture(env, 'dvr.html', 'live=0&gap=0.5');
    await page.waitForFunction(() => window.playerReady || window.playerError);
    await prep(page, 2.5);
    await page.evaluate(() => document.querySelector('video').play());
    await H.sleep(4500);
    const pos = await t(page);
    assert.ok(pos < 4.6, 'stuck near the hole, got ' + pos);
    await page.close();
  });
});

describe('diagnostics', () => {
  after(async () => { await H.resetSettings(env.sw); });

  it('report describes the segmented stream and never contains tokens', async () => {
    await H.setSettings(env.sw, { diagnostics: true });
    await H.sleep(500);
    const page = await H.openFixture(env, 'dvr.html');
    await page.waitForFunction(() => window.playerReady || window.playerError);
    await prep(page, 10);
    await press(page, ['ArrowRight', 'ArrowRight']);
    await settle();
    await page.evaluate(() => document.querySelector('video').play());
    await H.sleep(2500);
    const res = await H.command(env.sw, page, { action: 'note', text: 'test note' });
    assert.equal(res.ok, true);
    const frames = await H.reports(env.sw, page);
    assert.equal(frames.length, 1);
    const r = frames[0].report;
    const json = JSON.stringify(frames);
    assert.ok(!json.includes('SECRET123'), 'query tokens must not appear in the report');
    assert.equal(r.main.installed, true, 'MAIN-world hooks active');
    assert.deepEqual(r.main.hooksFailed, []);
    const sb = r.main.mse.perSourceBuffer[0];
    assert.match(sb.mime, /vp09/);
    near(sb.segmentSeconds.median, 4, 0.05, 'segment duration from MSE appends');
    const mpd = r.main.manifests.recent[0];
    assert.equal(mpd.summary.format, 'dash');
    assert.equal(mpd.summary.segmentDurations.median, 4);
    assert.ok(r.main.network.endpoints.some((e) => /\/media\/dash\/seg-\{n\}\.m4s$/.test(e.key)), 'segments grouped');
    assert.equal(r.findings.bmcSeeks.count, 1, 'two presses merged into one seek');
    assert.equal(r.notes[0].text, 'test note');
    assert.ok(r.events.items.some((e) => e.ev === 'seeked'));
    assert.deepEqual(page.errors, []);
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'sample-report.json'), JSON.stringify(frames, null, 1));
    await page.close();
  });
});

describe('request blocking', () => {
  after(async () => { await H.resetSettings(env.sw); });

  it('blocks only the listed hosts, only while enabled', async () => {
    const page = await H.openFixture(env, 'block.html');
    assert.equal(await page.evaluate(() => window.ping('blocked.example')), 'ok');
    await H.setSettings(env.sw, { blocking: { enabled: true, hosts: ['blocked.example'] } });
    await H.sleep(500);
    assert.equal(await page.evaluate(() => window.ping('blocked.example')), 'blocked');
    assert.equal(await page.evaluate(() => window.ping('allowed.example')), 'ok');
    await H.setSettings(env.sw, { blocking: { enabled: false, hosts: ['blocked.example'] } });
    await H.sleep(500);
    assert.equal(await page.evaluate(() => window.ping('blocked.example')), 'ok');
    await page.close();
  });
});

describe('extension pages', () => {
  it('options and popup render without errors', async () => {
    const id = new URL(env.sw.url()).host;
    for (const p of ['src/options/options.html', 'src/popup/popup.html']) {
      const page = await env.context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      await page.goto(`chrome-extension://${id}/${p}`);
      await H.sleep(600);
      if (p.includes('options')) {
        const rows = await page.locator('#keys tbody tr').count();
        assert.ok(rows > 30, 'shortcut table rendered');
      }
      assert.deepEqual(errors, [], p);
      await page.close();
    }
  });
});

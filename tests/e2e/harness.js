'use strict';
// Shared E2E harness: local fixture server + Chromium with the unpacked extension.
// Fixture pages are served as http://tv.magentatv.cz:<port>/pages/... (host
// mapped to 127.0.0.1) so the extension's real match patterns apply.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { ensure } = require('../fixtures/make-media');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  console.error('Playwright is required for E2E tests: npm i -D playwright && npx playwright install chromium');
  process.exit(1);
}

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(__dirname, '..', 'fixtures');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.m4s': 'video/iso.segment',
  '.mpd': 'application/dash+xml',
  '.js': 'text/javascript'
};

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === '/ping') {
      res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('pong');
      return;
    }
    let file = null;
    if (url.pathname.startsWith('/pages/')) file = path.join(FIX, 'pages', path.basename(url.pathname));
    else if (url.pathname.startsWith('/media/')) {
      const rel = path.normalize(decodeURIComponent(url.pathname.slice('/media/'.length)));
      if (!rel.startsWith('..')) file = path.join(FIX, 'media', rel);
    }
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    const size = fs.statSync(file).size;
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    const m = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      res.writeHead(206, {
        'content-type': type,
        'content-length': end - start + 1,
        'content-range': `bytes ${start}-${end}/${size}`,
        'accept-ranges': 'bytes',
        'cache-control': 'no-store'
      });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function launch(opts) {
  const o = Object.assign({ extension: true, headless: true }, opts);
  ensure();
  const server = await startServer();
  const port = server.address().port;
  const args = [
    '--host-resolver-rules=MAP *.magentatv.cz 127.0.0.1,MAP *.example 127.0.0.1',
    '--no-proxy-server',
    '--autoplay-policy=no-user-gesture-required'
  ];
  if (o.extension) args.push(`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`);
  const context = await chromium.launchPersistentContext('', {
    headless: o.headless,
    channel: 'chromium',
    args,
    viewport: { width: 1280, height: 720 }
  });
  let sw = null;
  if (o.extension) sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const base = `http://tv.magentatv.cz:${port}`;
  return {
    context,
    sw,
    port,
    base,
    async close() {
      await context.close();
      server.close();
    }
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setSettings(sw, partial) {
  await sw.evaluate(async (p) => {
    const cur = (await chrome.storage.sync.get('settings')).settings || {};
    await chrome.storage.sync.set({ settings: Object.assign(cur, p) });
  }, partial);
  await sleep(150);
}

async function resetSettings(sw) {
  await sw.evaluate(() => chrome.storage.sync.remove('settings'));
  await sleep(150);
}

// The extension's CSP forbids eval, so each helper is its own closure.
async function status(sw, page) {
  return sw.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
    if (!tab) return null;
    const B = self.BMC.bridge;
    const { frames } = await B.frameStatuses(tab.id);
    const f = B.pickFrame(frames.filter((x) => x.status.hasVideo)) || B.pickFrame(frames);
    return f ? f.status : null;
  }, page.url());
}

async function reports(sw, page) {
  return sw.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
    return tab ? self.BMC.bridge.collectReports(tab.id) : null;
  }, page.url());
}

async function command(sw, page, cmd) {
  return sw.evaluate(async ({ url, cmd }) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
    return tab ? self.BMC.bridge.runCommand(tab.id, cmd) : null;
  }, { url: page.url(), cmd });
}

/** Open a fixture page and wait until its video has metadata. */
async function openFixture(env, name, query) {
  const page = await env.context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.errors = errors;
  await page.goto(`${env.base}/pages/${name}${query ? '?' + query : ''}`);
  await page.waitForFunction(() => {
    const v = document.querySelector('video');
    return !v || v.readyState >= 1 || window.playerError;
  });
  return page;
}

async function waitIdle(page) {
  await page.waitForFunction(() => {
    const v = document.querySelector('video');
    return v && !v.seeking && v.readyState >= 2;
  });
}

module.exports = { launch, sleep, setSettings, resetSettings, status, reports, command, openFixture, waitIdle, ROOT };

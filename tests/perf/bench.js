'use strict';
// Measures the extension's own overhead on a page with a playing video.
//
// Configurations: no extension | BMC (default settings) | BMC + diagnostics.
// For each: fresh browser, open the fixture, then read Chrome's per-page
// Performance metrics (CDP Performance.getMetrics):
//   load     – metrics right after the video can play (includes content-script startup)
//   idle     – deltas over 20 s of playback without interaction
//   seeking  – deltas over 20 seek key presses (BMC configs; page handler otherwise)
// Each configuration runs RUNS times; medians are reported.
//
// Usage: node tests/perf/bench.js [--runs N] [--page vod.html|dvr.html]
const H = require('../e2e/harness');

const args = process.argv.slice(2);
const RUNS = Number(args[args.indexOf('--runs') + 1]) || 3;
const PAGE = args.includes('--page') ? args[args.indexOf('--page') + 1] : 'dvr.html';
const IDLE_MS = 20000;
const PRESSES = 20;

const KEYS = ['ScriptDuration', 'TaskDuration', 'LayoutCount', 'RecalcStyleCount', 'JSHeapUsedSize', 'JSEventListeners', 'Nodes'];

async function metrics(cdp) {
  const { metrics: list } = await cdp.send('Performance.getMetrics');
  const out = {};
  for (const m of list) out[m.name] = m.value;
  return out;
}

const delta = (a, b) => Object.fromEntries(KEYS.map((k) => [k, b[k] - a[k]]));

async function runOnce(config) {
  const env = await H.launch({ extension: config !== 'none' });
  try {
    if (config === 'diagnostics') {
      await H.setSettings(env.sw, { diagnostics: true });
      await H.sleep(500);
    }
    const page = await env.context.newPage();
    const cdp = await env.context.newCDPSession(page);
    await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
    await page.goto(`${env.base}/pages/${PAGE}`);
    await page.waitForFunction(() => {
      const v = document.querySelector('video');
      return v && v.readyState >= 3 && (window.playerReady !== false);
    });
    await page.evaluate(() => document.querySelector('video').play());
    await H.sleep(1500);
    const load = await metrics(cdp);
    const i0 = await metrics(cdp);
    await H.sleep(IDLE_MS);
    const i1 = await metrics(cdp);
    await page.bringToFront();
    const s0 = await metrics(cdp);
    for (let i = 0; i < PRESSES; i++) {
      await page.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight');
      await H.sleep(500);
    }
    await H.sleep(800);
    const s1 = await metrics(cdp);
    return { load, idle: delta(i0, i1), seeking: delta(s0, s1) };
  } finally {
    await env.close();
  }
}

function median(values) {
  const a = values.slice().sort((x, y) => x - y);
  return a[a.length >> 1];
}

function summarize(runs) {
  const pick = (phase) => Object.fromEntries(KEYS.map((k) => [k, median(runs.map((r) => r[phase][k]))]));
  return { load: pick('load'), idle: pick('idle'), seeking: pick('seeking') };
}

function fmt(phase, k, v) {
  if (k === 'JSHeapUsedSize') return (v / 1048576).toFixed(2) + ' MB';
  if (k.endsWith('Duration')) return (v * 1000).toFixed(1) + ' ms';
  return String(Math.round(v));
}

(async () => {
  const configs = ['none', 'bmc', 'diagnostics'];
  const results = {};
  for (const c of configs) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      process.stderr.write(`${c} run ${i + 1}/${RUNS}\n`);
      runs.push(await runOnce(c));
    }
    results[c] = summarize(runs);
  }
  const lines = [];
  lines.push(`Page: ${PAGE}, ${RUNS} run(s) per configuration, medians. Idle = ${IDLE_MS / 1000} s playback; seeking = ${PRESSES} key presses.`);
  lines.push('');
  for (const phase of ['load', 'idle', 'seeking']) {
    lines.push(`### ${phase}`);
    lines.push('');
    lines.push('| metric | no extension | BMC | BMC + diagnostics |');
    lines.push('|---|---:|---:|---:|');
    for (const k of KEYS) {
      lines.push(`| ${k} | ${configs.map((c) => fmt(phase, k, results[c][phase][k])).join(' | ')} |`);
    }
    lines.push('');
  }
  console.log(lines.join('\n'));
  console.log('\nraw:', JSON.stringify(results));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

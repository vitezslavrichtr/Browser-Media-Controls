# Performance of the extension itself

BMC must never be the reason a page is slow. This is measured with `npm run bench`
(`tests/perf/bench.js`): a fresh Chromium per run, the MSE fixture page with a playing
segmented stream, and Chrome's per-page metrics (`Performance.getMetrics`). Each
configuration ran 3 times; medians are shown. The numbers come from headless Chromium in
a Linux container and are meant for comparing the columns, not as absolute values.

## Results (dvr.html, 1 Dec 2026)

### Page load (until the video can play)

| metric | no extension | BMC | BMC + diagnostics |
|---|---:|---:|---:|
| ScriptDuration | 1.5 ms | 7.3 ms | 11.8 ms |
| TaskDuration | 47.2 ms | 57.6 ms | 67.7 ms |
| Layouts / style recalcs | 2 / 3 | 2 / 3 | 2 / 3 |
| JS heap | 1.93 MB | 2.51 MB | 2.95 MB |
| JS event listeners | 47 | 69 | 114 |
| DOM nodes | 194 | 194 | 194 |

BMC costs about 6 ms of script once per page (creating the content-script context and
parsing it) and about 0.6 MB of heap. It adds **no DOM nodes** until its UI is first used.

### 20 s of playback without interaction

| metric | no extension | BMC | BMC + diagnostics |
|---|---:|---:|---:|
| ScriptDuration | 0.0 ms | 1.5 ms | 3.3 ms |
| TaskDuration | 13.1 ms | 15.0 ms | 17.9 ms |
| Layouts / style recalcs | 0 / 0 | 0 / 0 | 0 / 0 |
| Heap growth | 0.00 MB | 0.01 MB | 0.04 MB |

About 0.008 % of one CPU core while idle, with no layout or style work. The only active
listener during playback is a `timeupdate` handler (about 4 per second) that stores the
position and saves the resume point at most every 15 s.

### 20 seek key presses

| metric | no extension* | BMC | BMC + diagnostics |
|---|---:|---:|---:|
| ScriptDuration | 0.0 ms | 15.7 ms | 17.8 ms |
| Layouts / style recalcs | 0 / 1 | 21 / 28 | 21 / 28 |

\* The fixture page has no key handling of its own, so without the extension the presses do
nothing. About 0.8 ms of script per press, including the on-screen feedback.

## Leak check

200 mixed key presses (seek, panel on/off, frame steps, speed, markers) on the VOD fixture,
with a forced GC before each reading:

| after | listeners | DOM nodes | JS heap |
|---|---:|---:|---:|
| start | 39 | 175 | 1.51 MB |
| 50 presses | 77 | 260 | 1.90 MB |
| 100 presses | 77 | 260 | 1.90 MB |
| 150 presses | 77 | 260 | 1.91 MB |
| 200 presses | 77 | 260 | 1.91 MB |

The jump after the first presses is the overlay being created once. After that nothing grows.

## Design rules that keep it cheap

- No MutationObserver and no polling. Videos are found through capture-phase media events.
- The overlay is created only when first needed and lives in a closed shadow root on `<html>`,
  so the page's own `<body>` MutationObservers are not triggered by it.
- Layout listeners (resize/scroll/ResizeObserver) exist only while something is visible.
  Panel rendering is limited to one update per animation frame and only while the panel is open.
- All listeners on a video are bound through an `AbortController` and removed together when the
  active video changes.
- The MAIN-world diagnostics hooks are registered only while diagnostics are on. Normal browsing
  never loads them.
- Request blocking uses `declarativeNetRequest` (evaluated by the browser, no JavaScript per request).

# Technical assessment – Browser Media Controls × Magenta TV (CZ)

*1 December 2026 · extension version 0.1.0*

## 1. Starting point

- The GitHub repository `Browser-Media-Controls` was **empty** (no commits, no branches).
  After confirming with the owner, the extension was designed and built from scratch,
  so there was no earlier functionality to preserve.
- Magenta TV cannot be opened from the development environment (network policy), and it
  needs the owner's login and Widevine DRM anyway. **Nothing in this project relies on
  undocumented Magenta TV behaviour.** Instead the work is split into two phases:
  1. **Phase 1 (this delivery):** a player-independent playback layer that works with any
     HTML5 `<video>`, plus a diagnostics toolkit that measures how Magenta TV's player and
     web app actually behave in the owner's Chrome.
  2. **Phase 2:** Magenta-specific improvements based on the measured report.

## 2. How the extension integrates with Magenta TV

| Aspect | Implementation |
|---|---|
| Detection | Content scripts match `*://*.magentatv.cz/*` (the bare domain and all subdomains) in every frame. Other sites can be enabled per origin from the popup (optional host permission). |
| Player access | Through the standard `HTMLMediaElement` API of the page's `<video>`. Every browser player (Shaka, hls.js, dash.js, Kaltura, Bitmovin, …) renders into a `<video>` element through Media Source Extensions (MSE) and Encrypted Media Extensions (EME), so BMC does not depend on Magenta's internal JavaScript, which can change at any time. |
| Finding the video | Capture-phase listeners for media events on `document`. There is no MutationObserver and no polling; open shadow roots are scanned only on demand. |
| Keyboard | A `window` capture listener registered at `document_start`, so it runs before the page's handlers. A key is taken over only while a large ("primary") video is on screen and the user is not typing. Arrow keys therefore keep working in the TV guide. |
| UI | A closed Shadow DOM on `<html>` (outside `<body>`), created on first use and moved into the fullscreen element while the page is fullscreen. |

If the diagnostics report shows that the player lives in an iframe served from another
domain, that domain can be enabled with one click in the popup.

## 3. The 60-second playback segments

### What is certain (browser mechanics)

- In an MSE player the browser can only show media the player has **downloaded and
  appended**. A seek outside the buffered data makes the player fetch the segment that
  contains the target, and nothing can be shown until enough of it has arrived.
- Inside buffered data Chrome seeks **frame-exactly**. The end-to-end tests confirm this:
  frame stepping lands within 2 ms, and coalesced seeks land exactly on the target.
- The segment length is decided by the server/packager. **An extension cannot change it.**

### Possible causes, and how the report tells them apart

Without measurements on the real site, these are hypotheses. Each one leaves a
distinct trace in the diagnostics report.

| # | Hypothesis | Evidence in the report | What BMC can do |
|---|---|---|---|
| H1 | Long media segments (≈60 s): each seek downloads a large segment, so seeking is slow or coarse | `main.mse.perSourceBuffer[].segmentSeconds`, `segmentBytes`; manifest `segmentDurations` / HLS `targetDuration`; `findings.bmcSeeks.latencyMs` | Merges presses into one seek (done). Shows where the player really lands. Phase 2: if the player library is reachable, tune its buffer/prefetch. |
| H2 | The **site UI** only moves in 60 s steps or rounds to minutes, while the stream itself is fine | BMC seeks with `snapSec ≈ 0` and low latency | **Already solved:** ±5 s / ±30 s / ±5 min steps, frame steps, go-to-time, fine scrubbing. |
| H3 | Archive delivered as a live/"start-over" style stream whose seekable window grows in steps or is refreshed every 60 s | `findings.seekableEndSteps`; manifest `type: dynamic`, `minimumUpdatePeriod`, `timeShiftBufferDepth`; `manifests.fetches[].interval` | BMC clamps to the real seekable window and shows it in the timeline. Positions the server has not published yet cannot be reached; phase 2 may use the site's own "restart at time" mechanism if one exists. |
| H4 | The player rebuilds the source (new MediaSource / URL) every N seconds | `main.mse.attachmentInterval`; `findings.perVideo[].loadStartInterval`, `emptied` | Keeps your speed (`defaultPlaybackRate` + re-apply) and paused/playing state across rebuilds (done). Phase 2: targeted fix once the trigger is known. |
| H5 | The position display is derived from the EPG at one-minute resolution | The BMC timeline shows exact seconds while the site's clock jumps | BMC's timeline and popup show the exact position (done). |
| H6 | Licence renewal or key rotation every 60 s causes stalls | `main.eme.licenseUpdateInterval`; `waitingforkey` events | Diagnose only; the cure is server-side. |
| H7 | A periodic heartbeat or poll (concurrency check, analytics) triggers heavy work every 60 s | `main.network.polling[].everySec ≈ 60`, Long Animation Frame spikes | Opt-in request blocking for non-essential endpoints (done). Phase 2: targeted patches. |

The stall guard (skipping small holes in the buffer) is relevant to H1, H3 and H4: when
segments are joined imperfectly, playback can freeze on a hole a fraction of a second
long. The tests show that Chrome does **not** skip such a hole on its own (a 0.5 s hole
stops playback for good), while BMC continues within about a second.

## 4. Performance

### What the report measures on Magenta TV

- **Initial load:** navigation timing, FCP/LCP, number and origin of scripts, third-party hosts.
- **Player initialisation:** SPA route change → MSE attachment → first `playing` event (timelines in the report).
- **Responsiveness:** Long Animation Frames *with script attribution* (which file and function
  blocked the main thread, including forced layout time) and slow interactions (Event Timing, ≥ 100 ms).
- **Overhead sources:** MutationObservers per creator (callback count and time, `subtree`
  usage), event listeners added vs. removed per type (leak indicator), active `setInterval`s
  with their creator, `requestAnimationFrame` rate, DOM size and JS heap every 10 s.
- **Network:** requests per endpoint and host, polling detection, segment download times.

### What an extension can improve (in order of safety)

1. **Not adding overhead itself.** Measured (see [PERFORMANCE.md](PERFORMANCE.md)): about 6 ms of
   start-up script per page, about 1.5 ms of script per 20 s of playback, no layout or style
   work while idle, no growth of listeners, nodes or heap over 200 interactions.
2. **Blocking non-essential third-party requests** with `declarativeNetRequest` (no JavaScript
   cost). This is opt-in and scoped to requests made by Magenta TV. A preset of common
   analytics hosts is offered, but it should be enabled only for hosts the report shows are loaded.
3. **Targeted fixes for measured hot spots** (phase 2), for example throttling a page interval
   that re-renders the guide every second, or disabling an expensive CSS effect. These are only
   worth doing once the report names the culprit; blind patches risk breaking the app.
4. **Browser settings** that commonly slow streaming apps: hardware acceleration off,
   Memory Saver discarding the tab, heavy cosmetic-filter ad blockers.

### What an extension cannot do

Change server or CDN response times, DRM licence latency, segment length, or the size of the
app's own JavaScript bundle.

## 5. Implemented in phase 1

| Area | Feature | Verified by |
|---|---|---|
| Seeking | Steps ±5 s / ±30 s / ±5 min (configurable); repeated presses merged into **one** seek | e2e: 3 presses → 1 seek, exact target |
| | Frame stepping; frame rate measured with `requestVideoFrameCallback` (25 fps fallback) | e2e: ±40 ms within 2 ms |
| | Go to time (`1:05:30`, `45` = minutes, `+90s`, `-2m`, `50%`), digit jumps, Home/End (live edge minus 3 s) | e2e + unit tests |
| | Clamping to the real seekable window (live/DVR and archive) | e2e (MSE live window) |
| | Timeline panel: buffered ranges, pending target, markers, hover time, drag to scrub (Shift = 10× finer), mouse wheel | e2e screenshot |
| Archive navigation | Undo last jump (toggles back and forth), markers per programme (B / N / Shift+N), resume prompt | e2e |
| Consistency | Restores paused/playing state when the page changes it right after a seek | e2e (with control case) |
| | Keeps the chosen speed when the page or a source reload resets it; never fights a rate of 0 (used by players while buffering) | e2e (source reload) |
| | Detects pages that move the playhead back after a seek and reports how far the player "snapped" | e2e |
| Transitions | Stall guard: skips holes ≤ 2 s in the buffer when playback is stuck | e2e (with control case) |
| Integration | Media Session (hardware media keys / Windows media flyout seek), PiP (removes `disablePictureInPicture` on request), global Chrome shortcuts | manual |
| Diagnostics | Player event timeline, MSE/manifest/EME/network/main-thread/observer/listener/timer instrumentation, sanitised JSON report | e2e (report content, no tokens) |
| Performance | Opt-in request blocking (declarativeNetRequest) | e2e |

## 6. Limitations and risks

- If the site makes the `<video>` element itself fullscreen (rather than a container), no
  page UI can be drawn on top of it. Keyboard shortcuts still work. The test page uses
  container fullscreen, which is the common case.
- Bound keys (for example ← →) are taken from the site while a large video is on screen.
  The popup can switch page shortcuts off, and every key can be remapped.
- The Media Session seek handlers replace the site's own handlers (this can be switched off).
- Programme identity for resume and markers is URL + duration. If Magenta TV reuses one URL
  for different programmes of the same length, they would share positions. The report will show the URL structure.
- The diagnostics mode wraps page APIs (fetch, XHR, MutationObserver, timers, listeners). Every
  wrapper calls the original and is defensive, but it is intended for measuring sessions only.

## 7. Next steps

1. The owner installs the extension and records a diagnostics report on Magenta TV (see [DIAGNOSTICS.md](DIAGNOSTICS.md)).
2. Analyse the report: confirm which hypotheses H1–H7 apply, and identify the main-thread and network hot spots.
3. Phase 2 implementation: a Magenta adapter (player library bridge if available), targeted performance fixes, a tuned blocking list, and before/after comparison with a second report.

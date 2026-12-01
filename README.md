# Browser Media Controls

A Chrome extension that makes watching **Magenta TV (CZ)**, archived programmes and live TV,
faster and more precise: exact seeking, flexible archive navigation, consistent playback
state, and a diagnostics mode that measures what makes the site slow. It works with any HTML5
video and can be enabled on other sites from its popup.

- **No dependencies, no build step.** Plain JavaScript, Manifest V3.
- **Lightweight.** About 6 ms of start-up per page and about 0.008 % of one CPU core during
  playback (see [docs/PERFORMANCE.md](docs/PERFORMANCE.md)).
- Background and findings: [docs/TECHNICAL-ASSESSMENT.md](docs/TECHNICAL-ASSESSMENT.md).

## Install (Windows 11, Chrome)

1. Get the code: `git clone` this repository, or download the branch as a ZIP and unpack it.
2. Open `chrome://extensions`, switch on **Developer mode** (top right).
3. Click **Load unpacked** and select the repository folder (the one with `manifest.json`).
4. Pin the extension (puzzle icon → pin) and reload any open Magenta TV tab.

After pulling an update, click the ↻ button on the extension card and reload the Magenta TV tab.

## Keyboard shortcuts

Active while a large video is on screen and you are not typing. All keys can be changed
in **Settings & shortcuts** (popup footer).

| Action | Key | Czech keyboard |
|---|---|---|
| Play / pause | K | |
| Back / forward 5 s | ← / → | |
| Back / forward 30 s | Shift+← / Shift+→, J / L | |
| Back / forward 5 min | Ctrl+← / Ctrl+→ | |
| Previous / next frame (pauses) | , / . | |
| Start of available range / live edge | Home / End | |
| Jump to 0 %, 10 % … 90 % | 0 … 9 | number row without Shift (é, +, ě, …) |
| Go to time (`1:05:30`, `45` = min, `+90s`, `-2m`, `50%`) | G | |
| Undo last jump (press again to go back) | U | |
| Add marker / next / previous | B / N / Shift+N | |
| Resume saved position | R | |
| Slower / faster / normal speed | [ / ] / \ | ú / ) / the key next to Enter |
| Timeline panel | T | |
| Mute / picture-in-picture | M / P | |

Pressing a seek key several times quickly adds the steps up and performs **one** seek.
Streaming players download data for every seek, so this keeps navigation fast.

Global shortcuts that also work when Chrome is in the background can be assigned at
`chrome://extensions/shortcuts`.

## Features

- **Precise seeking:** configurable steps, frame stepping, go-to-time, digit jumps, clamping to
  the real seekable window (archive and live/DVR).
- **Timeline panel (T):** exact position, buffered ranges, pending target, markers, hover time.
  Drag to scrub (hold Shift for 10× finer movement), mouse wheel for small steps.
- **Archive navigation:** undo-jump toggle, markers per programme, resume prompt.
- **Consistent playback:** keeps paused/playing state after seeks, keeps the chosen speed when
  the player resets it, skips small holes in the stream when playback is stuck, and detects when
  the page moves the playhead back after a seek.
- **Media keys / Windows media flyout:** seek forward/back use BMC's precise steps.
- **Diagnostics mode:** a sanitised JSON report of the player and page behaviour
  ([docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md)).
- **Optional request blocking:** blocks hosts you choose, only for requests made by Magenta TV.

## Development

```
npm test              # unit tests (Node ≥ 20, no dependencies)
npm run test:e2e      # end-to-end: loads the extension into Chromium (needs Playwright + ffmpeg)
npm run bench         # overhead benchmark: no extension vs BMC vs BMC + diagnostics
npm run build:diag    # regenerate src/page/diag-main.js after editing src/page/diag-hooks.js
npm run lint          # syntax check of all extension scripts
```

The end-to-end tests serve local fixture pages as `tv.magentatv.cz` (host mapped to 127.0.0.1)
so the real match patterns apply. Fixtures cover a progressive video with typical site
behaviour (coarse 60 s arrow jump, auto-play after seek, seek reverts, source reload), an MSE
segmented live/DVR stream (optionally with a hole in the buffer), a TV-guide page with a small
preview, and request blocking.

### Layout

```
manifest.json
src/shared/       defaults & settings, time math, key combos, URL sanitiser, manifest parser, tab bridge
src/content/      video tracker, playback controller, overlay UI, position store, diagnostics recorder, entry point
src/page/         MAIN-world diagnostics hooks (diag-hooks.js → generated diag-main.js)
src/background/   service worker (settings sync, script registration, blocking rules, commands)
src/popup/        toolbar popup
src/options/      settings page
tests/            unit, e2e, perf, fixtures
tools/            icon generator, diagnostics bundler, syntax check
```

### How it fits together

- **Content script** (isolated world, all Magenta frames, `document_start`): finds the active
  `<video>` with capture-phase media events, handles keys at `window` capture, and drives the video
  through the standard HTMLMediaElement API. It exposes `BMC.content.{status, handle, report}` to
  the popup and service worker through `chrome.scripting.executeScript`.
- **Service worker:** keeps registrations in line with the settings. It registers the
  MAIN-world diagnostics bundle only while diagnostics are on, registers content scripts for
  user-enabled sites, and maintains the `declarativeNetRequest` blocking rules. It holds no state.
- **Diagnostics:** the content-side recorder logs media events and state samples. The MAIN-world
  bundle hooks MSE/EME/fetch/XHR/observers/timers and uses PerformanceObservers. The two talk
  through DOM CustomEvents that carry JSON strings.

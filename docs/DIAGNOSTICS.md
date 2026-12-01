# Recording a diagnostics report on Magenta TV

The report shows how Magenta TV's player loads and navigates archived programmes
(segment length, manifest refreshes, source rebuilds, seek latency) and where the web app
spends its time. It takes about 10 minutes.

## Steps

1. Click the extension icon → tick **Diagnostics mode**.
2. Reload the Magenta TV tab (the popup has a **Reload tab** button). The popup should say
   *"Recording. Use the site normally, then save the report."*
3. Do the following, **adding a note in the popup** whenever something behaves oddly
   (for example "jumped back to the full minute" or "picture froze"):
   1. Open the TV guide and scroll it for a few seconds.
   2. Open an **archived programme** and let it play for **3 minutes** without touching anything
      (this covers several 60-second cycles).
   3. Use **Magenta's own controls**: jump forward once, then back once.
   4. Use **BMC**: press → three times, then Shift+→, then G, type `30:00`, Enter, then U.
   5. Pause for 10 seconds, then resume.
   6. Switch to a live channel for 1 minute, then back to the archive.
4. In the popup click **Save report**. The file is called
   `bmc-report-<site>-<time>.json`.
5. Untick **Diagnostics mode** and reload the tab. Normal use has no measuring overhead.
6. Send the file. Either attach it in the chat, or upload it to the repository branch
   (GitHub → *Add file → Upload files* → folder `diagnostics/`).

## What the report contains

| Section | Content |
|---|---|
| `frames[].report.findings` | Pre-computed observations: source rebuild intervals, stalls, seekable-window steps, buffer ahead, dropped frames, BMC seek latency/snap/reverts |
| `events`, `samples` | Media element event timeline, and a state sample every 2 s (position, seekable/buffered ranges, dropped frames) |
| `main.mse` | Every SourceBuffer append: bytes, seconds added, time taken (→ segment length) |
| `main.manifests` | Structure of DASH/HLS manifests (type, segment durations, refresh period, DRM system), with no URLs or keys |
| `main.eme` | Key system and licence exchange timing |
| `main.network` | Requests per endpoint/host, polling detection, segment download times |
| `main.mainThread` | Long Animation Frames with the responsible script/function, and slow interactions |
| `main.mutationObservers`, `listeners`, `timers`, `samples` | Page overhead and leak indicators (DOM size, heap, listeners over time) |
| `main.libraries` | Detected player library/framework and analytics tools |

## Privacy

- URLs are reduced to **host + path**. Query strings and fragments (where tokens and session ids
  live) are dropped, and id-like path segments are replaced with placeholders (`{n}`, `{uuid}`, `{tok}`).
- No cookies, headers, request bodies, licence data, page text, programme titles or account data are recorded.
- The report does contain page *paths* (for example the route name of the archive page) and the
  names of third-party hosts the site contacts. Open the JSON in any text editor to check it before sending.
- Everything stays in your browser until you save or copy the report.

/*
 * Browser Media Controls – talking to the content script of a tab.
 * Used by the popup and the service worker. Every frame of a tab runs its own
 * content script; we ask all frames for their status and send commands only to
 * the frame that holds the video the user is watching.
 */
(function (BMC) {
  'use strict';

  async function inject(tabId, allFrames, func, args, frameIds) {
    const target = frameIds ? { tabId, frameIds } : { tabId, allFrames };
    try {
      return await chrome.scripting.executeScript({ target, func, args: args || [] });
    } catch (e) {
      if (allFrames && !frameIds) {
        // Some frames may be off-limits; retry the top frame alone.
        return chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func, args: args || [] });
      }
      throw e;
    }
  }

  /** @returns {Promise<{frames: Array<{frameId:number, status:object}>, error?: string}>} */
  async function frameStatuses(tabId) {
    try {
      const results = await inject(tabId, true, () => {
        const c = globalThis.BMC && globalThis.BMC.content;
        return c ? c.status() : null;
      });
      return { frames: (results || []).filter((r) => r && r.result).map((r) => ({ frameId: r.frameId, status: r.result })) };
    } catch (e) {
      return { frames: [], error: e && e.message };
    }
  }

  function frameScore(f) {
    const s = f.status;
    let score = 0;
    if (s.hasVideo) score += 100;
    if (s.primary) score += 50;
    if (s.hasVideo && !s.paused) score += 20;
    if (s.top) score += 1;
    return score;
  }

  function pickFrame(frames) {
    if (!frames || !frames.length) return null;
    return frames.slice().sort((a, b) => frameScore(b) - frameScore(a))[0];
  }

  async function runCommand(tabId, cmd) {
    const { frames, error } = await frameStatuses(tabId);
    const best = pickFrame(frames.filter((f) => f.status.hasVideo)) || pickFrame(frames);
    if (!best) return { ok: false, reason: error || 'not-running' };
    const results = await inject(tabId, false, (c) => {
      const api = globalThis.BMC && globalThis.BMC.content;
      return api ? api.handle(c) : { ok: false, reason: 'not-running' };
    }, [cmd], [best.frameId]);
    return results && results[0] ? results[0].result : { ok: false };
  }

  async function collectReports(tabId) {
    const results = await inject(tabId, true, async () => {
      const c = globalThis.BMC && globalThis.BMC.content;
      return c ? c.report() : null;
    });
    return (results || []).filter((r) => r && r.result).map((r) => ({ frameId: r.frameId, report: r.result }));
  }

  BMC.bridge = { frameStatuses, pickFrame, runCommand, collectReports };
})(globalThis.BMC = globalThis.BMC || {});

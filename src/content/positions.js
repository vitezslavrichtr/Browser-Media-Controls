/*
 * Browser Media Controls – remembered positions and markers per programme.
 *
 * A programme is identified by the page URL (without query string) plus its
 * duration rounded to the minute. Magenta TV's URL scheme is not documented,
 * so the duration is included to avoid mixing up programmes that share a URL.
 * Live streams (infinite duration) are never stored.
 */
(function (BMC) {
  'use strict';

  const SAVE_INTERVAL_MS = 15000;
  const MIN_DURATION = 120;

  class PositionStore {
    constructor() {
      this.lastSave = 0;
      this.cache = new Map();
    }

    keyFor(video) {
      const d = video && video.duration;
      if (!Number.isFinite(d) || d < MIN_DURATION) return null;
      return location.origin + location.pathname + location.hash + '|' + Math.round(d / 60);
    }

    async load(key) {
      if (!key) return { pos: null, markers: [] };
      if (this.cache.has(key)) return this.cache.get(key);
      let r = {};
      try { r = await chrome.storage.local.get(['pos:' + key, 'mk:' + key]); } catch (e) { /* orphaned */ }
      const entry = { pos: r['pos:' + key] || null, markers: r['mk:' + key] || [] };
      this.cache.set(key, entry);
      return entry;
    }

    /** Save the position, throttled unless `force`. */
    save(video, force) {
      const key = this.keyFor(video);
      if (!key) return;
      const now = Date.now();
      if (!force && now - this.lastSave < SAVE_INTERVAL_MS) return;
      this.lastSave = now;
      const t = video.currentTime;
      const entry = this.cache.get(key);
      if (entry) entry.pos = { t, at: now };
      try {
        chrome.storage.local.set({ ['pos:' + key]: { t, at: now } }).catch(() => {});
      } catch (e) { /* extension was reloaded; this content script is orphaned */ }
    }

    async setMarkers(key, markers) {
      if (!key) return;
      const sorted = Array.from(new Set(markers.map((m) => Math.round(m * 10) / 10))).sort((a, b) => a - b);
      const entry = await this.load(key);
      entry.markers = sorted;
      try {
        if (sorted.length) await chrome.storage.local.set({ ['mk:' + key]: sorted });
        else await chrome.storage.local.remove('mk:' + key);
      } catch (e) { /* orphaned */ }
      return sorted;
    }
  }

  BMC.PositionStore = PositionStore;
})(globalThis.BMC = globalThis.BMC || {});

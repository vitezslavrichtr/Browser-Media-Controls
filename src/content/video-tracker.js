/*
 * Browser Media Controls – finds the video the user is watching.
 *
 * Performance notes: no MutationObserver and no polling. Media events do not
 * bubble, but they do run the capture phase, so a handful of capture listeners
 * on `document` see every <video> in the document as soon as it loads or
 * plays. Open shadow roots are only walked on demand (when a shortcut is used
 * and nothing was found), never continuously.
 */
(function (BMC) {
  'use strict';

  const DISCOVERY_EVENTS = ['loadstart', 'loadedmetadata', 'play', 'playing', 'emptied'];
  const MIN_AREA = 2000; // px²; smaller videos are thumbnails/ads/tracking pixels
  const DEEP_SCAN_INTERVAL_MS = 2000;

  function visibleArea(r) {
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    return w * h;
  }

  function containsDeep(ancestor, node) {
    let n = node;
    while (n) {
      if (ancestor === n || ancestor.contains(n)) return true;
      const root = n.getRootNode && n.getRootNode();
      n = root && root.host ? root.host : null;
    }
    return false;
  }

  function score(v) {
    if (!v.isConnected) return 0;
    if (document.pictureInPictureElement === v) return 1e12;
    const r = v.getBoundingClientRect();
    const area = visibleArea(r);
    if (area < MIN_AREA) return 0;
    let s = area;
    if (!v.paused && !v.ended) s *= 4;
    if (v.readyState >= 1) s *= 2;
    if (v.currentSrc || v.srcObject) s *= 1.5;
    return s;
  }

  class VideoTracker {
    constructor() {
      this.known = new Set();
      this.active = null;
      this.listeners = [];
      this.roots = new WeakSet();
      this.lastDeepScan = -Infinity;
      this._onEvent = this._onEvent.bind(this);
    }

    start() {
      this._listen(document);
      const initialScan = () => this.scan(false);
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialScan, { once: true });
      } else {
        initialScan();
      }
    }

    /** fn(newActive, previous) */
    onChange(fn) { this.listeners.push(fn); }

    _listen(root) {
      if (this.roots.has(root)) return;
      this.roots.add(root);
      for (const t of DISCOVERY_EVENTS) root.addEventListener(t, this._onEvent, true);
    }

    _onEvent(e) {
      const v = e.target;
      if (!(v instanceof HTMLVideoElement)) return;
      this.known.add(v);
      if (v !== this.active || e.type === 'emptied') this.evaluate();
    }

    /** Collect videos from the document (and, if deep, from open shadow roots). */
    scan(deep) {
      for (const v of document.getElementsByTagName('video')) this.known.add(v);
      if (deep && document.documentElement) this._scanShadow(document.documentElement);
      return this.evaluate();
    }

    _scanShadow(root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let n = walker.currentNode;
      while (n) {
        if (n.shadowRoot) {
          this._listen(n.shadowRoot);
          for (const v of n.shadowRoot.querySelectorAll('video')) this.known.add(v);
          this._scanShadow(n.shadowRoot);
        }
        n = walker.nextNode();
      }
    }

    evaluate() {
      let best = null;
      let bestScore = 0;
      for (const v of this.known) {
        if (!v.isConnected) { this.known.delete(v); continue; }
        const s = score(v);
        if (s > bestScore) { best = v; bestScore = s; }
      }
      if (best !== this.active) {
        const prev = this.active;
        this.active = best;
        for (const fn of this.listeners) {
          try { fn(best, prev); } catch (err) { console.error('[BMC]', err); }
        }
      }
      return best;
    }

    /**
     * The active video, re-evaluating only when needed. The deep scan (which
     * walks the whole DOM for open shadow roots) runs at most every 2 s, so
     * holding an arrow key on a page without video (e.g. the TV guide) stays cheap.
     */
    get() {
      if (this.active && this.active.isConnected && score(this.active) > 0) return this.active;
      const found = this.evaluate();
      if (found) return found;
      const now = performance.now();
      if (now - this.lastDeepScan < DEEP_SCAN_INTERVAL_MS) return null;
      this.lastDeepScan = now;
      return this.scan(true);
    }

    /**
     * Whether the video is the main thing on screen. Keyboard shortcuts are only
     * taken over for the primary video, so arrow keys keep working in the TV
     * guide or lists that merely show a small preview.
     */
    isPrimary(v) {
      if (!v) return false;
      if (document.pictureInPictureElement === v) return true;
      const fs = document.fullscreenElement;
      if (fs && containsDeep(fs, v)) return true;
      return visibleArea(v.getBoundingClientRect()) >= 0.25 * innerWidth * innerHeight;
    }

    all() { return Array.from(this.known).filter((v) => v.isConnected); }
  }

  BMC.VideoTracker = VideoTracker;
})(globalThis.BMC = globalThis.BMC || {});

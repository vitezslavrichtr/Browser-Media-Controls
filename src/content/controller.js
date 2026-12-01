/*
 * Browser Media Controls – playback controller for the active <video>.
 *
 * Responsibilities
 *  - Coalesced seeking: repeated seek commands within `coalesceMs` accumulate
 *    into one target and produce a single real seek. With segmented streaming
 *    (DASH/HLS over MSE) every seek can abort and re-request segments, so
 *    issuing one seek instead of five is the main responsiveness win.
 *  - Seek verification: measures where the player actually landed (snap) and
 *    how long the seek took, and detects when the page moves the playhead back.
 *  - Pause-state consistency, speed pinning, small-gap stall recovery,
 *    frame stepping, undo-jump, markers / resume, Media Session integration.
 */
(function (BMC) {
  'use strict';

  const T = BMC.time;
  const UNDO_MIN_JUMP = 10;          // s – jumps shorter than this are not "jumps"
  const REVERT_CHECK_MS = 1200;      // window in which a page counter-seek counts as a revert
  const PAUSE_GUARD_MS = 800;        // window in which an unrequested play() after our seek is undone
  const USER_INPUT_WINDOW_MS = 1500; // page-UI changes this soon after user input are respected
  const RATE_REAPPLY_LIMIT = 3;
  const RATE_REAPPLY_WINDOW_MS = 10000;
  const STALL_CHECK_MS = 1000;
  const MAX_LOG = 50;
  const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

  function pushCapped(arr, item) {
    arr.push(item);
    if (arr.length > MAX_LOG) arr.shift();
  }

  function snapFps(fps) {
    for (const f of COMMON_FPS) if (Math.abs(f - fps) / f < 0.03) return f;
    return Math.round(fps * 100) / 100;
  }

  class PlaybackController {
    /**
     * @param {{getSettings: function():object, overlay: object, positions: object,
     *          labelFor: function(string):string}} ctx
     */
    constructor(ctx) {
      this.getSettings = ctx.getSettings;
      this.overlay = ctx.overlay;
      this.positions = ctx.positions;
      this.labelFor = ctx.labelFor || (() => '');
      this.video = null;
      this.ac = null;
      this.panelAc = null;
      this.panelVisible = false;
      this.pending = null;
      this.inflight = null;
      this.timer = 0;
      this.revertTimer = 0;
      this.stallTimer = 0;
      this.expectSeeking = 0;
      this.expectUntil = 0;
      this.lastTime = 0;
      this.lastOwnSeek = null;
      this.undoPos = null;
      this.desiredRate = null;
      this.rateReapplies = [];
      this.pauseGuard = null;
      this.lastUserInput = 0;
      this.fps = null;
      this.measuring = false;
      this.programKey = null;
      this.markers = [];
      this.savedPos = null;
      this.stats = {
        seekCount: 0,
        seeks: [],
        reverts: [],
        externalSeeks: 0,
        gapJumps: [],
        pauseFixes: 0,
        rateReapplies: 0,
        rateResets: 0,
        loadStarts: 0
      };
      document.addEventListener('pointerdown', () => this.noteUserInput(), { capture: true, passive: true });
    }

    noteUserInput() { this.lastUserInput = performance.now(); }

    // ------------------------------------------------------------------ binding

    attach(video) {
      if (video === this.video) return;
      this.detach();
      this.video = video;
      if (!video) return;
      this.ac = new AbortController();
      const opts = { signal: this.ac.signal };
      const on = (type, fn) => video.addEventListener(type, fn, opts);
      this.lastTime = video.currentTime;
      on('timeupdate', () => this._onTimeUpdate());
      on('seeking', () => this._onSeeking());
      on('seeked', () => this._onSeeked());
      on('play', () => this._onPlay());
      on('playing', () => this._onPlaying());
      on('pause', () => this._onPause());
      on('ratechange', () => this._onRateChange());
      on('loadstart', () => this._onLoadStart());
      on('loadedmetadata', () => this._onMetadata());
      on('durationchange', () => this._onMetadata());
      on('waiting', () => this._onWaiting());
      this.overlay.setTarget(video);
      this._onMetadata();
      this._setupMediaSession();
      if (this.panelVisible) this._bindPanel();
      if (!video.paused) this._measureFps();
    }

    detach() {
      if (this.ac) this.ac.abort();
      this._unbindPanel();
      clearTimeout(this.timer);
      clearTimeout(this.revertTimer);
      clearTimeout(this.stallTimer);
      if (this.video && this.getSettings().rememberPosition) this.positions.save(this.video, true);
      this.ac = null;
      this.video = null;
      this.pending = null;
      this.inflight = null;
      this.expectSeeking = 0;
      this.fps = null;
      this.programKey = null;
      this.markers = [];
      this.savedPos = null;
      this.overlay.setTarget(null);
    }

    // ------------------------------------------------------------------ seeking

    /** Current position including a not-yet-committed seek target. */
    position() {
      if (this.pending) return this.pending.target;
      return this.video ? this.video.currentTime : 0;
    }

    bounds() {
      const v = this.video;
      return v ? T.computeBounds(T.rangesFrom(v.seekable), v.duration) : null;
    }

    seekBy(delta, label) {
      if (!this.video) return;
      // Without an explicit label the OSD shows the merged total of all presses.
      this._schedule(T.planSeek(this.position(), { delta }, this.bounds()), { label: label || null, relative: !label });
    }

    seekTo(t, opts) {
      if (!this.video || !Number.isFinite(t)) return;
      this._schedule(T.planSeek(this.position(), { absolute: t }, this.bounds()), opts || {});
    }

    seekToFraction(f, label) {
      const b = this.bounds();
      if (!b) return;
      this.seekTo(b.start + b.span * f, { label: label || Math.round(f * 100) + ' %' });
    }

    seekToEnd() {
      const b = this.bounds();
      if (!b) return;
      this.seekTo(b.end, { label: b.live ? 'Live edge' : 'End', immediate: true });
    }

    frameStep(dir) {
      const v = this.video;
      if (!v) return;
      this.pauseGuard = null;
      if (!v.paused) v.pause();
      const fps = this.fps || this.getSettings().fpsFallback;
      const plan = T.planSeek(this.position(), { delta: dir / fps }, this.bounds());
      this._schedule(plan, { label: dir > 0 ? 'Next frame' : 'Previous frame', immediate: true, tenths: true });
    }

    /**
     * Timeline dragging: while dragging only the pending target moves (no
     * network-heavy seeks); releasing commits exactly one seek.
     */
    scrub(t, final) {
      const v = this.video;
      if (!v || t == null) return;
      const plan = T.planSeek(this.position(), { absolute: t }, this.bounds());
      if (final) {
        this._schedule(plan, { label: 'Seek', immediate: true });
        return;
      }
      clearTimeout(this.timer);
      if (!this.pending) {
        const base = this.inflight || { target: v.currentTime, wasPaused: v.paused };
        this.pending = { target: plan.target, anchor: base.target, wasPaused: base.wasPaused, at: performance.now() };
      } else {
        this.pending.target = plan.target;
      }
      this._renderPanel();
    }

    scrubCancel() {
      clearTimeout(this.timer);
      this.pending = null;
      this._renderPanel();
    }

    undo() {
      if (this.undoPos == null) { this._osd('Nothing to undo', 'Undo works after a jump of ' + UNDO_MIN_JUMP + ' s or more'); return; }
      this.seekTo(this.undoPos, { label: 'Back to', immediate: true });
    }

    _schedule(plan, opts) {
      const v = this.video;
      if (!v) return;
      if (!this.pending) {
        const base = this.inflight || { target: v.currentTime, wasPaused: v.paused };
        this.pending = { target: plan.target, anchor: base.target, wasPaused: base.wasPaused, at: performance.now() };
      } else {
        this.pending.target = plan.target;
      }
      this._seekOsd(plan, opts);
      clearTimeout(this.timer);
      const delay = opts.immediate ? 0 : this.getSettings().coalesceMs;
      if (delay <= 0) this._commit();
      else this.timer = setTimeout(() => this._commit(), delay);
      this._renderPanel();
    }

    _commit() {
      clearTimeout(this.timer);
      this.timer = 0;
      const p = this.pending;
      this.pending = null;
      const v = this.video;
      if (!p || !v) return;
      if (Math.abs(p.target - p.anchor) >= UNDO_MIN_JUMP) this.undoPos = p.anchor;
      this.inflight = { target: p.target, wasPaused: p.wasPaused, at: performance.now() };
      this.stats.seekCount++;
      this._setTime(p.target);
    }

    /** Set currentTime and remember that the resulting `seeking` event is ours. */
    _setTime(t) {
      const v = this.video;
      if (v.readyState >= 1) {
        this.expectSeeking++;
        this.expectUntil = performance.now() + 3000;
      }
      v.currentTime = t;
    }

    _onSeeking() {
      const v = this.video;
      const now = performance.now();
      if (this.expectSeeking > 0 && now < this.expectUntil) {
        this.expectSeeking--;
        return;
      }
      this.expectSeeking = 0;
      // Seek started by the page, the browser or the site's own controls.
      this.stats.externalSeeks++;
      const to = v.currentTime;
      const own = this.lastOwnSeek;
      if (own && now - own.at < REVERT_CHECK_MS && Math.abs(to - own.actual) > 3 &&
          now - this.lastUserInput > USER_INPUT_WINDOW_MS) {
        pushCapped(this.stats.reverts, { target: T.round(own.actual, 2), pageMovedTo: T.round(to, 2), kind: 'page-seek' });
        this._osd('The page moved the playhead after the seek', T.formatTime(to - this._origin()), 'warn');
      }
      if (Math.abs(to - this.lastTime) >= UNDO_MIN_JUMP) this.undoPos = this.lastTime;
    }

    _onSeeked() {
      const v = this.video;
      const f = this.inflight;
      this.lastTime = v.currentTime;
      this._updatePositionState();
      if (!f) return;
      this.inflight = null;
      const now = performance.now();
      const actual = v.currentTime;
      const rec = { target: T.round(f.target, 3), actual: T.round(actual, 3), snap: T.round(actual - f.target, 3), ms: Math.round(now - f.at) };
      pushCapped(this.stats.seeks, rec);
      this.lastOwnSeek = { actual, at: now };
      if (Math.abs(rec.snap) > 1) {
        this._osd('Player landed ' + T.formatDelta(rec.snap) + ' from the target', 'at ' + T.formatTime(actual - this._origin()), 'warn');
      }
      if (this.getSettings().keepPauseState) this._enforcePauseState(f.wasPaused);

      // A reload/reset without a seek event (e.g. source swapped) is caught here.
      clearTimeout(this.revertTimer);
      const ext = this.stats.externalSeeks;
      this.revertTimer = setTimeout(() => {
        if (this.video !== v || this.pending || this.inflight || this.stats.externalSeeks !== ext) return;
        if (performance.now() - this.lastUserInput < REVERT_CHECK_MS + 300) return;
        const elapsed = (performance.now() - now) / 1000;
        const ct = v.currentTime;
        const maxExpected = actual + (v.paused ? 0 : elapsed * Math.max(1, v.playbackRate)) + 1;
        if (ct < actual - 3 || ct > maxExpected + 3) {
          pushCapped(this.stats.reverts, { target: T.round(actual, 2), pageMovedTo: T.round(ct, 2), kind: 'no-seek-event' });
          this._osd('The page moved the playhead after the seek', T.formatTime(ct - this._origin()), 'warn');
        }
      }, REVERT_CHECK_MS);
    }

    _enforcePauseState(wasPaused) {
      const v = this.video;
      if (wasPaused && !v.paused) {
        v.pause();
        this.stats.pauseFixes++;
      } else if (!wasPaused && v.paused && !v.ended) {
        v.play().catch(() => {});
        this.stats.pauseFixes++;
      }
      this.pauseGuard = { wasPaused, until: performance.now() + PAUSE_GUARD_MS };
    }

    // ----------------------------------------------------------- media events

    _onTimeUpdate() {
      const v = this.video;
      if (!v.seeking) this.lastTime = v.currentTime;
      if (!v.paused && this.getSettings().rememberPosition) this.positions.save(v, false);
    }

    _onPlay() {
      const g = this.pauseGuard;
      const now = performance.now();
      if (g && g.wasPaused && now < g.until && now - this.lastUserInput > 300) {
        this.pauseGuard = null;
        this.video.pause();
        this.stats.pauseFixes++;
      }
      this._updatePositionState();
    }

    _onPlaying() {
      this._measureFps();
      this._setupMediaSession();
      this._updatePositionState();
    }

    _onPause() {
      if (this.getSettings().rememberPosition) this.positions.save(this.video, true);
      this._updatePositionState();
    }

    _onRateChange() {
      const v = this.video;
      const r = v.playbackRate;
      this._updatePositionState();
      // Rate 0 is used by some players (e.g. Shaka) while buffering – never fight it.
      if (this.desiredRate == null || r === this.desiredRate || r === 0) return;
      const now = performance.now();
      if (now - this.lastUserInput < USER_INPUT_WINDOW_MS || !this.getSettings().keepSpeed) {
        this.desiredRate = r === 1 ? null : r; // the user changed it in the site's UI
        return;
      }
      this.rateReapplies = this.rateReapplies.filter((t) => now - t < RATE_REAPPLY_WINDOW_MS);
      if (this.rateReapplies.length >= RATE_REAPPLY_LIMIT) {
        this.desiredRate = r === 1 ? null : r;
        this._osd('Speed ' + r + '× was set by the page', 'BMC stopped re-applying your speed', 'warn');
        return;
      }
      this.rateReapplies.push(now);
      this.stats.rateReapplies++;
      v.playbackRate = this.desiredRate;
    }

    _onLoadStart() {
      this.stats.loadStarts++;
      this.fps = null;
      this.inflight = null;
      this.expectSeeking = 0;
    }

    _onMetadata() {
      const v = this.video;
      if (!v) return;
      if (this.desiredRate && v.playbackRate !== this.desiredRate && v.playbackRate !== 0 && v.readyState >= 1) {
        v.playbackRate = this.desiredRate;
        this.stats.rateResets++;
      }
      this._updatePositionState();
      this._loadProgramme();
      this._renderPanel();
    }

    _onWaiting() {
      if (!this.getSettings().stallGuard) return;
      clearTimeout(this.stallTimer);
      this.stallTimer = setTimeout(() => this._checkStall(), STALL_CHECK_MS);
    }

    _checkStall() {
      const v = this.video;
      if (!v || v.paused || v.seeking || v.readyState >= 3) return;
      const from = v.currentTime;
      const to = T.findGapJump(T.rangesFrom(v.buffered), from, this.getSettings().stallMaxGap);
      if (to == null) return;
      this._setTime(to + 0.01);
      pushCapped(this.stats.gapJumps, { from: T.round(from, 2), to: T.round(to, 2), at: Math.round(performance.now()) });
      this._osd('Skipped a ' + T.round(to - from, 2) + ' s hole in the stream', 'playback was stuck');
    }

    _measureFps() {
      const v = this.video;
      if (this.fps || this.measuring || !v || typeof v.requestVideoFrameCallback !== 'function') return;
      this.measuring = true;
      const deltas = [];
      let last = null;
      let n = 0;
      const cb = (now, meta) => {
        if (v !== this.video) { this.measuring = false; return; }
        if (last != null && meta.mediaTime > last) deltas.push(meta.mediaTime - last);
        last = meta.mediaTime;
        if (++n < 30 && !v.paused) { v.requestVideoFrameCallback(cb); return; }
        this.measuring = false;
        const d = T.median(deltas);
        if (deltas.length >= 8 && d > 1 / 241 && d < 1 / 9) this.fps = snapFps(1 / d);
      };
      v.requestVideoFrameCallback(cb);
    }

    // ------------------------------------------------------------ play / speed

    togglePlay() {
      const v = this.video;
      if (!v) return;
      this.pauseGuard = null;
      if (v.paused || v.ended) {
        v.play().catch((e) => this._osd('Playback was blocked', e && e.name, 'warn'));
        this._osd('▶ Play');
      } else {
        v.pause();
        this._osd('❚❚ Pause');
      }
      if (this.pending) this.pending.wasPaused = v.paused;
      if (this.inflight) this.inflight.wasPaused = v.paused;
    }

    setRate(r) {
      const v = this.video;
      if (!v) return;
      const s = this.getSettings();
      const rate = T.clamp(Math.round(r * 100) / 100, s.minSpeed, s.maxSpeed);
      this.desiredRate = rate === 1 ? null : rate;
      this.rateReapplies = [];
      // defaultPlaybackRate survives load(), so a source reload keeps the speed.
      v.defaultPlaybackRate = rate;
      v.playbackRate = rate;
      this._osd('Speed ' + rate + '×');
      this._renderPanel();
    }

    changeRate(dir) {
      const v = this.video;
      if (!v) return;
      const step = this.getSettings().speedStep;
      const base = this.desiredRate || (v.playbackRate > 0 ? v.playbackRate : 1);
      this.setRate(base + dir * step);
    }

    toggleMute() {
      const v = this.video;
      if (!v) return;
      v.muted = !v.muted;
      this._osd(v.muted ? 'Muted' : 'Sound on');
    }

    async togglePip() {
      const v = this.video;
      if (!v) return;
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else {
          if (v.disablePictureInPicture) v.disablePictureInPicture = false;
          await v.requestPictureInPicture();
        }
      } catch (e) {
        this._osd('Picture-in-picture is not available', e && e.message, 'warn');
      }
    }

    // ---------------------------------------------------- markers and resume

    async _loadProgramme() {
      const v = this.video;
      const key = this.positions.keyFor(v);
      if (key === this.programKey) return;
      this.programKey = key;
      this.savedPos = null;
      if (!key) return;
      let entry;
      try { entry = await this.positions.load(key); } catch (e) { return; }
      if (this.video !== v || this.programKey !== key) return;
      this.markers = entry.markers.slice();
      this.savedPos = entry.pos;
      const pos = entry.pos;
      if (this.getSettings().rememberPosition && pos && pos.t > 30 && pos.t < v.duration - 60 &&
          Math.abs(pos.t - v.currentTime) > 30) {
        const key = this.labelFor('resume');
        this.overlay.prompt('Continue from ' + T.formatTime(pos.t) + '?' + (key ? '  Press ' + key : ''), 8000);
      }
      this._renderPanel();
    }

    resume() {
      const p = this.savedPos;
      if (!p) { this._osd('No saved position for this programme'); return; }
      this.overlay.hidePrompt();
      this.seekTo(p.t, { label: 'Resume', immediate: true });
    }

    async addMarker() {
      if (!this.video) return;
      const t = this.position();
      const next = this.markers.concat(t);
      this.markers = this.programKey ? await this.positions.setMarkers(this.programKey, next) : next.sort((a, b) => a - b);
      this._osd('Marker added', T.formatTime(t - this._origin()) + ' · ' + this.markers.length + ' total');
      this._renderPanel();
    }

    async clearMarkers() {
      this.markers = [];
      if (this.programKey) await this.positions.setMarkers(this.programKey, []);
      this._osd('Markers cleared');
      this._renderPanel();
    }

    jumpMarker(dir) {
      const t = this.position();
      const target = dir > 0
        ? this.markers.find((m) => m > t + 0.5)
        : this.markers.slice().reverse().find((m) => m < t - 1.5);
      if (target == null) { this._osd(this.markers.length ? 'No more markers' : 'No markers yet', this.markers.length ? '' : 'Add one with ' + this.labelFor('marker-add')); return; }
      this.seekTo(target, { label: 'Marker', immediate: true });
    }

    // -------------------------------------------------------------- panel/OSD

    togglePanel(force) {
      this.panelVisible = force != null ? Boolean(force) : !this.panelVisible;
      if (this.panelVisible) {
        this.overlay.showPanel();
        this._bindPanel();
        this._renderPanel();
      } else {
        this.overlay.hidePanel();
        this._unbindPanel();
      }
    }

    _bindPanel() {
      this._unbindPanel();
      if (!this.video) return;
      this.panelAc = new AbortController();
      const render = () => this._renderPanel();
      for (const t of ['timeupdate', 'progress', 'durationchange', 'seeking', 'seeked', 'ratechange', 'play', 'pause', 'waiting', 'playing']) {
        this.video.addEventListener(t, render, { signal: this.panelAc.signal });
      }
    }

    _unbindPanel() {
      if (this.panelAc) this.panelAc.abort();
      this.panelAc = null;
    }

    _renderPanel() {
      if (!this.panelVisible || !this.video) return;
      this.overlay.renderPanel(() => this.panelState());
    }

    panelState() {
      const v = this.video;
      if (!v) return null;
      return {
        position: v.currentTime,
        pending: this.pending ? this.pending.target : null,
        bounds: this.bounds(),
        buffered: T.rangesFrom(v.buffered),
        rate: v.playbackRate,
        paused: v.paused,
        waiting: !v.paused && v.readyState < 3,
        markers: this.markers,
        fps: this.fps,
        canUndo: this.undoPos != null
      };
    }

    _origin() {
      const b = this.bounds();
      return b ? b.start : 0;
    }

    _seekOsd(plan, opts) {
      const p = this.pending;
      const b = this.bounds();
      const origin = b ? b.start : 0;
      let where = T.formatTime(p.target - origin, { tenths: Boolean(opts.tenths) });
      if (b && b.live) where += '  (live ' + T.formatTime(-(b.end - p.target)) + ')';
      let sub = '';
      if (plan.clamped === 'start') sub = 'start of the available range';
      else if (plan.clamped === 'end') sub = b && b.live ? 'live edge' : 'end of the programme';
      const label = opts.relative ? T.formatDelta(p.target - p.anchor) : opts.label;
      this._osd((label ? label + '  →  ' : '') + where, sub);
    }

    _osd(text, sub, kind) {
      if (!this.getSettings().osd && kind !== 'warn') return;
      this.overlay.osd(text, sub, kind);
    }

    // ------------------------------------------------------------ media session

    _setupMediaSession() {
      if (!this.getSettings().mediaSession || !('mediaSession' in navigator)) return;
      const ms = navigator.mediaSession;
      const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch (e) { /* unsupported */ } };
      const step = () => this.getSettings().steps.medium;
      set('seekbackward', (d) => this.seekBy(-((d && d.seekOffset) || step())));
      set('seekforward', (d) => this.seekBy((d && d.seekOffset) || step()));
      set('seekto', (d) => {
        if (!d || !Number.isFinite(d.seekTime)) return;
        this.seekTo(d.seekTime, { label: 'Seek', immediate: !d.fastSeek });
      });
    }

    _updatePositionState() {
      const v = this.video;
      if (!v || !this.getSettings().mediaSession || !('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
      const d = v.duration;
      if (!Number.isFinite(d) || d <= 0 || !(v.playbackRate > 0)) return;
      try {
        navigator.mediaSession.setPositionState({ duration: d, playbackRate: v.playbackRate, position: T.clamp(v.currentTime, 0, d) });
      } catch (e) { /* ignore */ }
    }

    // ------------------------------------------------------------------ status

    status() {
      const v = this.video;
      if (!v) return { hasVideo: false };
      const b = this.bounds();
      const seeks = this.stats.seeks;
      return {
        hasVideo: true,
        position: v.currentTime,
        origin: b ? b.start : 0,
        span: b ? b.span : null,
        live: b ? b.live : !Number.isFinite(v.duration),
        duration: Number.isFinite(v.duration) ? v.duration : null,
        rate: v.playbackRate,
        paused: v.paused,
        muted: v.muted,
        fps: this.fps,
        markers: this.markers.length,
        hasSavedPosition: Boolean(this.savedPos),
        seekCount: this.stats.seekCount,
        medianSeekMs: T.median(seeks.map((s) => s.ms)),
        medianSnap: T.median(seeks.map((s) => Math.abs(s.snap))),
        reverts: this.stats.reverts.length,
        gapJumps: this.stats.gapJumps.length
      };
    }
  }

  BMC.PlaybackController = PlaybackController;
})(globalThis.BMC = globalThis.BMC || {});

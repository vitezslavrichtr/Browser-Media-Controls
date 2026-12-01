/*
 * Browser Media Controls – diagnostics recorder (isolated world).
 *
 * Active only while diagnostics are enabled. Records a timeline of media
 * element events and a 2-second state sample of the active video (position,
 * seekable/buffered ranges, dropped frames, …). Combined with the MAIN-world
 * hooks (src/page/diag-main.js) this shows how the site's player loads and
 * navigates the stream – e.g. whether the stream is rebuilt every N seconds,
 * whether the seekable window grows in fixed steps, and how long seeks take.
 */
(function (BMC) {
  'use strict';

  const T = BMC.time;
  const S = BMC.sanitize;

  const MEDIA_EVENTS = [
    'loadstart', 'loadedmetadata', 'loadeddata', 'durationchange', 'canplay', 'play', 'playing', 'pause',
    'waiting', 'stalled', 'seeking', 'seeked', 'ratechange', 'emptied', 'ended', 'error', 'abort',
    'resize', 'encrypted', 'waitingforkey', 'enterpictureinpicture', 'leavepictureinpicture'
  ];
  const SAMPLE_MS = 2000;

  class Ring {
    constructor(max) { this.max = max; this.items = []; this.dropped = 0; }
    push(x) {
      this.items.push(x);
      if (this.items.length > this.max) { this.items.shift(); this.dropped++; }
    }
    toJSON() { return { dropped: this.dropped, items: this.items }; }
  }

  const now = () => Math.round(performance.now());
  const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : String(v));
  const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : String(v));
  const ranges = (tr, max) => T.rangesFrom(tr).slice(0, max || 8).map(([s, e]) => [r1(s), r1(e)]);

  function srcKind(v) {
    if (v.srcObject) return 'srcObject';
    const src = v.currentSrc || v.src || '';
    if (!src) return '';
    if (src.startsWith('blob:')) return 'blob (MediaSource)';
    return S.sanitizeUrl(src).key;
  }

  function stat(values) {
    const a = values.filter(Number.isFinite).sort((x, y) => x - y);
    if (!a.length) return null;
    const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
    return { count: a.length, min: r3(a[0]), median: r3(q(0.5)), p90: r3(q(0.9)), max: r3(a[a.length - 1]) };
  }

  function intervals(times) {
    const out = [];
    for (let i = 1; i < times.length; i++) out.push((times[i] - times[i - 1]) / 1000);
    return out;
  }

  class DiagRecorder {
    constructor(tracker, ctl) {
      this.tracker = tracker;
      this.ctl = ctl;
      this.events = new Ring(800);
      this.samples = new Ring(600);
      this.notes = [];
      this.ids = new WeakMap();
      this.nextId = 1;
      this.ac = null;
      this.timer = 0;
      this.mainInstalled = false;
      this.startedAt = now();
    }

    start() {
      this.ac = new AbortController();
      const opts = { capture: true, signal: this.ac.signal };
      for (const t of MEDIA_EVENTS) document.addEventListener(t, (e) => this._onEvent(e), opts);
      document.addEventListener('visibilitychange', () => this._mark('visibility', document.visibilityState), opts);
      document.addEventListener('fullscreenchange', () => this._mark('fullscreen', Boolean(document.fullscreenElement)), opts);
      this.timer = setInterval(() => this._sample(), SAMPLE_MS);
      this._requestMain(1500).then((data) => { this.mainInstalled = Boolean(data && data.installed); });
    }

    stop() {
      if (this.ac) this.ac.abort();
      clearInterval(this.timer);
    }

    onActive(v) { if (v) this._mark('active-video', this._id(v)); }

    note(text) {
      const n = { t: now(), text: String(text || '').slice(0, 500), ct: this.ctl.video ? r3(this.ctl.video.currentTime) : null };
      this.notes.push(n);
      this.events.push({ t: n.t, ev: 'note', text: n.text });
    }

    _id(v) {
      let id = this.ids.get(v);
      if (!id) { id = this.nextId++; this.ids.set(v, id); }
      return id;
    }

    _mark(ev, value) { this.events.push({ t: now(), ev, value }); }

    _onEvent(e) {
      const v = e.target;
      if (!(v instanceof HTMLMediaElement)) return;
      const rec = { t: now(), ev: e.type, v: this._id(v), ct: r3(v.currentTime), rs: v.readyState };
      switch (e.type) {
        case 'durationchange': rec.d = r3(v.duration); break;
        case 'ratechange': rec.rate = v.playbackRate; break;
        case 'error': rec.err = v.error ? v.error.code + ' ' + String(v.error.message || '').slice(0, 160) : null; break;
        case 'loadstart': case 'emptied': rec.src = srcKind(v); break;
        case 'resize': rec.size = v.videoWidth + 'x' + v.videoHeight; break;
        case 'seeking': case 'seeked': case 'waiting': case 'stalled': case 'playing':
          rec.buf = ranges(v.buffered, 5);
          rec.sk = ranges(v.seekable, 3);
          break;
        default: break;
      }
      this.events.push(rec);
    }

    _sample() {
      const v = this.tracker.active;
      if (!v || !v.isConnected) return;
      const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
      this.samples.push({
        t: now(),
        v: this._id(v),
        ct: r3(v.currentTime),
        p: v.paused ? 1 : 0,
        r: v.playbackRate,
        rs: v.readyState,
        ns: v.networkState,
        d: r3(v.duration),
        sk: ranges(v.seekable, 3),
        bf: ranges(v.buffered, 6),
        df: q ? q.droppedVideoFrames : null,
        tf: q ? q.totalVideoFrames : null,
        size: v.videoWidth + 'x' + v.videoHeight,
        vis: document.visibilityState === 'visible' ? 1 : 0
      });
    }

    _describeVideo(v) {
      const parents = [];
      let p = v.parentElement;
      for (let i = 0; p && i < 4; i++, p = p.parentElement) parents.push(S.describeElement(p));
      const r = v.getBoundingClientRect();
      return {
        id: this._id(v),
        el: S.describeElement(v),
        parents,
        inShadowDom: v.getRootNode() !== document,
        box: Math.round(r.width) + 'x' + Math.round(r.height),
        size: v.videoWidth + 'x' + v.videoHeight,
        src: srcKind(v),
        duration: r3(v.duration),
        readyState: v.readyState,
        networkState: v.networkState,
        paused: v.paused,
        muted: v.muted,
        autoplay: v.autoplay,
        controls: v.controls,
        preload: v.preload,
        crossOrigin: v.crossOrigin,
        encrypted: Boolean(v.mediaKeys),
        disablePictureInPicture: Boolean(v.disablePictureInPicture),
        primary: this.tracker.isPrimary(v)
      };
    }

    /** Pre-computed observations so the raw timeline does not have to be read by hand. */
    _findings() {
      const ev = this.events.items;
      const byVideo = new Map();
      for (const e of ev) {
        if (!e.v) continue;
        if (!byVideo.has(e.v)) byVideo.set(e.v, []);
        byVideo.get(e.v).push(e);
      }
      const perVideo = [];
      for (const [id, list] of byVideo) {
        const times = (type) => list.filter((e) => e.ev === type).map((e) => e.t);
        const loadStarts = times('loadstart');
        const durations = list.filter((e) => e.ev === 'durationchange').map((e) => e.d);
        const waiting = list.filter((e) => e.ev === 'waiting');
        const seekingTimes = new Set(times('seeking'));
        // A stall = `waiting` that is not part of a seek.
        const stalls = waiting.filter((w) => !list.some((e) => e.ev === 'seeking' && Math.abs(e.t - w.t) < 400));
        perVideo.push({
          video: id,
          loadStarts: loadStarts.length,
          loadStartInterval: stat(intervals(loadStarts)),
          emptied: times('emptied').length,
          durationChanges: durations.length,
          durationChangeInterval: stat(intervals(times('durationchange'))),
          durationValues: durations.slice(-12),
          stalls: stalls.length,
          stallPositions: stalls.slice(-30).map((w) => w.ct),
          stallPositionsMod60: stalls.slice(-30).map((w) => (Number.isFinite(w.ct) ? r1(w.ct % 60) : null)),
          seeks: seekingTimes.size,
          errors: list.filter((e) => e.ev === 'error').map((e) => e.err)
        });
      }

      // Seekable window evolution of the active video.
      const smp = this.samples.items;
      const endSteps = [];
      const startSteps = [];
      for (let i = 1; i < smp.length; i++) {
        const a = smp[i - 1];
        const b = smp[i];
        if (a.v !== b.v || !a.sk.length || !b.sk.length) continue;
        const de = b.sk[b.sk.length - 1][1] - a.sk[a.sk.length - 1][1];
        const ds = b.sk[0][0] - a.sk[0][0];
        if (Math.abs(de) > 0.5) endSteps.push(r1(de));
        if (Math.abs(ds) > 0.5) startSteps.push(r1(ds));
      }
      const ahead = smp.map((s) => {
        const ct = Number(s.ct);
        const range = s.bf.find(([a, b]) => ct >= a - 0.2 && ct <= b + 0.2);
        return range ? range[1] - ct : 0;
      });
      const last = smp[smp.length - 1];
      const seeks = this.ctl.stats.seeks;
      return {
        recordingForSec: Math.round((now() - this.startedAt) / 1000),
        perVideo,
        seekableEndSteps: { values: endSteps.slice(-40), stat: stat(endSteps) },
        seekableStartSteps: { values: startSteps.slice(-40), stat: stat(startSteps) },
        bufferAheadSec: stat(ahead),
        droppedFrames: last && last.tf ? { dropped: last.df, total: last.tf, ratio: r3(last.df / last.tf) } : null,
        bmcSeeks: {
          count: this.ctl.stats.seekCount,
          latencyMs: stat(seeks.map((s) => s.ms)),
          snapSec: stat(seeks.map((s) => Math.abs(s.snap))),
          reverts: this.ctl.stats.reverts.length,
          pauseFixes: this.ctl.stats.pauseFixes,
          rateReapplies: this.ctl.stats.rateReapplies,
          gapJumps: this.ctl.stats.gapJumps.length,
          externalSeeks: this.ctl.stats.externalSeeks
        },
        fps: this.ctl.fps
      };
    }

    _requestMain(timeoutMs) {
      return new Promise((resolve) => {
        const id = 'r' + Math.random().toString(36).slice(2);
        let timer = 0;
        const onRes = (e) => {
          let msg;
          try { msg = JSON.parse(e.detail); } catch (err) { return; }
          if (!msg || msg.id !== id) return;
          document.removeEventListener('__bmc_diag_res', onRes);
          clearTimeout(timer);
          resolve(msg.data);
        };
        document.addEventListener('__bmc_diag_res', onRes);
        timer = setTimeout(() => {
          document.removeEventListener('__bmc_diag_res', onRes);
          resolve({ installed: false, hint: 'Page hooks are not active. Reload the tab after enabling diagnostics.' });
        }, timeoutMs);
        document.dispatchEvent(new CustomEvent('__bmc_diag_req', { detail: id }));
      });
    }

    async collect() {
      const main = await this._requestMain(3000);
      this.mainInstalled = Boolean(main && main.installed);
      let top = true;
      try { top = window === window.top; } catch (e) { top = false; }
      return {
        frame: {
          top,
          url: S.sanitizeUrl(location.href).key,
          iframes: Array.from(document.querySelectorAll('iframe')).slice(0, 30).map((f) => ({
            host: f.src ? S.sanitizeUrl(f.src).host || f.src.split(':')[0] : '(no src)',
            box: f.clientWidth + 'x' + f.clientHeight
          }))
        },
        now: now(),
        activeVideo: this.tracker.active ? this._id(this.tracker.active) : null,
        videos: this.tracker.all().map((v) => this._describeVideo(v)),
        findings: this._findings(),
        controller: this.ctl.stats,
        notes: this.notes,
        events: this.events,
        samples: this.samples,
        main
      };
    }
  }

  BMC.DiagRecorder = DiagRecorder;
})(globalThis.BMC = globalThis.BMC || {});

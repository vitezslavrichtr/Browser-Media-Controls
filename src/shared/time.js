/*
 * Browser Media Controls – time formatting/parsing and timeline math.
 * Pure functions only (unit-tested in Node).
 */
(function (BMC) {
  'use strict';

  /** Margin kept from the live edge so a seek does not land where no data exists yet. */
  const LIVE_EDGE_MARGIN = 3;
  /** Margin kept from the end of a finite programme so a seek does not end playback. */
  const VOD_END_MARGIN = 0.25;

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  /** 75 -> "1:15", 3725 -> "1:02:05"; opts.tenths adds ".d". */
  function formatTime(sec, opts) {
    if (!Number.isFinite(sec)) return '--:--';
    const neg = sec < 0;
    const totalTenths = Math.floor(Math.abs(sec) * 10 + 1e-6);
    const whole = Math.floor(totalTenths / 10);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    let out = h > 0 ? h + ':' + pad2(m) + ':' + pad2(s) : m + ':' + pad2(s);
    if (opts && opts.tenths) out += '.' + (totalTenths % 10);
    return (neg ? '-' : '') + out;
  }

  /** Signed, compact delta for on-screen feedback: "+5 s", "-1:30", "+0.04 s". */
  function formatDelta(sec) {
    if (!Number.isFinite(sec)) return '';
    const sign = sec < 0 ? '-' : '+';
    const a = Math.abs(sec);
    if (a < 60) {
      const txt = a >= 10 || Number.isInteger(a) ? String(Math.round(a)) : String(Math.round(a * 100) / 100);
      return sign + txt + ' s';
    }
    return sign + formatTime(a);
  }

  /** TimeRanges -> [[start, end], ...] (safe for detached/erroring SourceBuffers). */
  function rangesFrom(tr) {
    const out = [];
    if (!tr) return out;
    try {
      for (let i = 0; i < tr.length; i++) out.push([tr.start(i), tr.end(i)]);
    } catch (e) { /* SourceBuffer removed from its MediaSource */ }
    return out;
  }

  /**
   * Seekable bounds of a media element.
   * Uses `seekable` when it has ranges (live/DVR/MSE), else [0, duration].
   */
  function computeBounds(seekable, duration) {
    let start;
    let end;
    if (seekable && seekable.length) {
      start = seekable[0][0];
      end = seekable[seekable.length - 1][1];
    } else if (Number.isFinite(duration) && duration > 0) {
      start = 0;
      end = duration;
    } else {
      return null;
    }
    if (!(end >= start)) return null;
    return { start, end, span: end - start, live: !Number.isFinite(duration) };
  }

  /**
   * Compute a seek target from a base position.
   * @param {number} base current (or pending) position
   * @param {{delta?: number, absolute?: number}} move
   * @param {?{start:number,end:number,live:boolean}} bounds
   * @returns {{target:number, clamped:null|'start'|'end'}}
   */
  function planSeek(base, move, bounds) {
    let target = move.absolute != null ? move.absolute : base + (move.delta || 0);
    if (!Number.isFinite(target)) target = base;
    if (!bounds) return { target: Math.max(0, target), clamped: target < 0 ? 'start' : null };
    const margin = bounds.live ? LIVE_EDGE_MARGIN : VOD_END_MARGIN;
    const lo = bounds.start;
    const hi = Math.max(lo, bounds.end - Math.min(margin, bounds.span / 2));
    if (target < lo) return { target: lo, clamped: 'start' };
    if (target > hi) return { target: hi, clamped: 'end' };
    return { target, clamped: null };
  }

  /**
   * When playback is stuck at `t`, find the start of the next buffered range if
   * it lies within `maxGap` seconds (a hole in the buffered data).
   * Returns null when there is still data ahead of `t` or no range is close.
   */
  function findGapJump(buffered, t, maxGap) {
    for (const [s, e] of buffered) {
      if (t >= s - 0.05 && t < e - 0.3) return null;
    }
    for (const [s] of buffered) {
      if (s > t && s - t <= maxGap) return s;
    }
    return null;
  }

  /** Index of the buffered range containing t (with tolerance), or -1. */
  function rangeIndexAt(ranges, t, tol) {
    const eps = tol || 0;
    for (let i = 0; i < ranges.length; i++) {
      if (t >= ranges[i][0] - eps && t <= ranges[i][1] + eps) return i;
    }
    return -1;
  }

  const UNIT_RE = /^(?:(\d+(?:\.\d+)?)\s*h(?:od)?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in)?)?\s*(?:(\d+(?:\.\d+)?)\s*s(?:ec|ek)?)?$/;

  /**
   * Parse the "Go to" input.
   *   "1:05:30", "83:12"     absolute h:m:s / m:s
   *   "45"                   bare number = minutes
   *   "1h20m", "90s", "2m"   units h / m / s
   *   "+90s", "-2m", "+5"    relative (bare number = minutes)
   *   "50%"                  fraction of the available range
   * @returns {?{kind:'abs'|'rel'|'pct', value:number}}
   */
  function parseTimeInput(str) {
    if (typeof str !== 'string') return null;
    let s = str.trim().toLowerCase().replace(/,/g, '.');
    if (!s) return null;
    let sign = 0;
    if (s[0] === '+' || s[0] === '-' || s[0] === '−') {
      sign = s[0] === '+' ? 1 : -1;
      s = s.slice(1).trim();
      if (!s) return null;
    }
    if (/^\d+(\.\d+)?\s*%$/.test(s)) {
      if (sign) return null;
      const pct = parseFloat(s);
      return pct <= 100 ? { kind: 'pct', value: pct } : null;
    }
    let seconds = null;
    if (/^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(s)) {
      const parts = s.split(':').map(Number);
      for (let i = 1; i < parts.length; i++) if (parts[i] >= 60) return null;
      seconds = parts.reduce((acc, p) => acc * 60 + p, 0);
    } else if (/^\d+(\.\d+)?$/.test(s)) {
      seconds = parseFloat(s) * 60;
    } else {
      const m = UNIT_RE.exec(s);
      if (!m || (m[1] == null && m[2] == null && m[3] == null)) return null;
      seconds = (parseFloat(m[1] || 0) * 3600) + (parseFloat(m[2] || 0) * 60) + parseFloat(m[3] || 0);
    }
    if (!Number.isFinite(seconds)) return null;
    return sign ? { kind: 'rel', value: sign * seconds } : { kind: 'abs', value: seconds };
  }

  /**
   * Turn a parsed input into a media time. Absolute times and percentages are
   * measured from the start of the available range (`origin`), so "0:00" is the
   * first second the player can seek to even when media time starts elsewhere.
   */
  function resolveTimeInput(parsed, current, bounds) {
    if (!parsed) return null;
    const origin = bounds ? bounds.start : 0;
    if (parsed.kind === 'rel') return current + parsed.value;
    if (parsed.kind === 'pct') return bounds ? origin + bounds.span * parsed.value / 100 : null;
    return origin + parsed.value;
  }

  function median(values) {
    const a = values.filter(Number.isFinite).slice().sort((x, y) => x - y);
    if (!a.length) return null;
    const mid = a.length >> 1;
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  }

  function round(v, digits) {
    if (!Number.isFinite(v)) return v;
    const f = Math.pow(10, digits == null ? 3 : digits);
    return Math.round(v * f) / f;
  }

  BMC.time = {
    LIVE_EDGE_MARGIN,
    VOD_END_MARGIN,
    clamp,
    formatTime,
    formatDelta,
    rangesFrom,
    computeBounds,
    planSeek,
    findGapJump,
    rangeIndexAt,
    parseTimeInput,
    resolveTimeInput,
    median,
    round
  };
})(globalThis.BMC = globalThis.BMC || {});

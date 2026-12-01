/*
 * Browser Media Controls – MAIN-world diagnostics hooks (source file).
 *
 * Not loaded directly: `npm run build:diag` bundles this file together with
 * src/shared/sanitize.js and src/shared/manifest-summary.js into
 * src/page/diag-main.js. (Chrome injects each extension file only once per
 * frame, so files already used by the isolated content script cannot be
 * registered again for the MAIN world – hence one self-contained bundle.)
 * Inside the bundle `globalThis` is a private object, so nothing is added to
 * the page's window.
 *
 * The bundle is registered with chrome.scripting.registerContentScripts
 * ({world: 'MAIN'}) ONLY while the user has diagnostics switched on, and
 * injected at document_start so the hooks are in place before the site's own
 * scripts run. Normal browsing never loads it.
 *
 * What it measures (all aggregated, URLs reduced to host + sanitised path):
 *  - Media Source Extensions: SourceBuffer appends (bytes, seconds added,
 *    append time), removals, MediaSource attachments, live seekable range.
 *  - Streaming manifests fetched by the player (DASH/HLS structural summary).
 *  - EME: key system, license exchanges.
 *  - Network: Resource Timing per endpoint, polling detection, segment fetches.
 *  - Main-thread work: Long Animation Frames with script attribution, slow
 *    interactions (Event Timing), paint/LCP/navigation timing.
 *  - Page overhead: MutationObservers (count, callback time, by creator),
 *    event listeners added/removed per type, timers/intervals/rAF rate,
 *    DOM size and JS heap over time, SPA route changes, workers, websockets.
 *
 * Safety rules: originals are always called with the original arguments and
 * `this`; bookkeeping is wrapped in try/catch so it can never break the page;
 * wrappers are Proxies so they keep native names/length/toString.
 */
(function () {
  'use strict';

  const NS = globalThis.BMC; // the bundle's private namespace (see header)
  const FLAG = Symbol.for('bmc.diag.installed');
  if (!NS || !NS.sanitize || !NS.manifest || window[FLAG]) return;
  try { Object.defineProperty(window, FLAG, { value: true }); } catch (e) { return; }

  const S = NS.sanitize;
  const M = NS.manifest;

  // Originals captured before the page can replace them.
  const perfNow = performance.now.bind(performance);
  const nativeSetInterval = window.setInterval.bind(window);
  const addListener = EventTarget.prototype.addEventListener;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const CustomEv = window.CustomEvent;
  const stringify = JSON.stringify;
  const PO = window.PerformanceObserver;

  const now = () => Math.round(perfNow());
  const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : v);
  const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v);
  const failed = [];

  function push(arr, item, max) {
    arr.push(item);
    if (arr.length > max) arr.splice(0, arr.length - max);
  }

  function inc(map, key, by) { map.set(key, (map.get(key) || 0) + (by == null ? 1 : by)); }

  function stat(values) {
    const a = values.filter(Number.isFinite).sort((x, y) => x - y);
    if (!a.length) return null;
    const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
    const mean = a.reduce((s, v) => s + v, 0) / a.length;
    return { count: a.length, min: r3(a[0]), median: r3(q(0.5)), p90: r3(q(0.9)), max: r3(a[a.length - 1]), mean: r3(mean) };
  }

  function wrap(obj, name, makeApply, label) {
    try {
      const orig = obj[name];
      if (typeof orig !== 'function') return;
      const desc = Object.getOwnPropertyDescriptor(obj, name);
      Object.defineProperty(obj, name, {
        value: new Proxy(orig, { apply: makeApply(orig) }),
        writable: true,
        configurable: true,
        enumerable: desc ? desc.enumerable : false
      });
    } catch (e) {
      failed.push(label || name);
    }
  }

  /** "fnName @ host/path.js:123" of the first page frame on the stack. */
  function callerSource() {
    const stack = new Error().stack || '';
    const lines = stack.split('\n');
    for (let i = 1; i < lines.length; i++) {
      const l = lines[i];
      if (l.includes('chrome-extension://')) continue;
      const m = /at (?:(.+?) \()?((?:https?|file):\/\/[^\s)]+?):(\d+):\d+\)?$/.exec(l.trim());
      if (m) {
        const fn = m[1] && !m[1].startsWith('new ') ? m[1].slice(0, 40) : (m[1] || '');
        return (fn ? fn + ' @ ' : '') + S.sanitizeUrl(m[2]).key + ':' + m[3];
      }
    }
    return '(unknown)';
  }

  const installedAt = now();

  // ------------------------------------------------------------------ MSE

  const mse = {
    attachments: [],
    sourceBuffers: [],
    appends: [],
    removes: [],
    endOfStream: 0,
    durationSets: [],
    liveSeekableRanges: [],
    appendErrors: 0
  };
  const sbIds = new WeakMap();
  let nextSb = 1;
  const sbId = (sb) => {
    let id = sbIds.get(sb);
    if (!id) { id = nextSb++; sbIds.set(sb, id); }
    return id;
  };
  function sbState(sb) {
    try {
      const b = sb.buffered;
      let total = 0;
      for (let i = 0; i < b.length; i++) total += b.end(i) - b.start(i);
      return { total, end: b.length ? b.end(b.length - 1) : 0, ranges: b.length };
    } catch (e) {
      return { total: 0, end: 0, ranges: 0 };
    }
  }

  if (window.MediaSource && window.SourceBuffer) {
    const MS = window.MediaSource;
    wrap(URL, 'createObjectURL', (orig) => (t, self, args) => {
      try { if (args[0] instanceof MS) push(mse.attachments, now(), 100); } catch (e) { /* ignore */ }
      return Reflect.apply(t, self, args);
    }, 'URL.createObjectURL');

    wrap(MS.prototype, 'addSourceBuffer', (orig) => (t, ms, args) => {
      const sb = Reflect.apply(t, ms, args);
      try { push(mse.sourceBuffers, { id: sbId(sb), t: now(), mime: String(args[0]).slice(0, 80) }, 40); } catch (e) { /* ignore */ }
      return sb;
    }, 'MediaSource.addSourceBuffer');

    wrap(SourceBuffer.prototype, 'appendBuffer', (orig) => (t, sb, args) => {
      let rec = null;
      try {
        const data = args[0];
        const before = sbState(sb);
        rec = { t: now(), sb: sbId(sb), bytes: data ? data.byteLength : 0, before };
      } catch (e) { /* ignore */ }
      const ret = Reflect.apply(t, sb, args);
      if (rec) {
        try {
          addListener.call(sb, 'updateend', () => {
            try {
              const after = sbState(sb);
              push(mse.appends, {
                t: rec.t,
                sb: rec.sb,
                bytes: rec.bytes,
                ms: now() - rec.t,
                added: r3(after.total - rec.before.total),
                end: r3(after.end),
                ranges: after.ranges
              }, 600);
            } catch (e) { /* ignore */ }
          }, { once: true });
        } catch (e) { /* ignore */ }
      }
      return ret;
    }, 'SourceBuffer.appendBuffer');

    wrap(SourceBuffer.prototype, 'remove', (orig) => (t, sb, args) => {
      try { push(mse.removes, { t: now(), sb: sbId(sb), start: r1(args[0]), end: r1(args[1]) }, 200); } catch (e) { /* ignore */ }
      return Reflect.apply(t, sb, args);
    }, 'SourceBuffer.remove');

    wrap(MS.prototype, 'endOfStream', (orig) => (t, ms, args) => {
      mse.endOfStream++;
      return Reflect.apply(t, ms, args);
    }, 'MediaSource.endOfStream');

    wrap(MS.prototype, 'setLiveSeekableRange', (orig) => (t, ms, args) => {
      try { push(mse.liveSeekableRanges, { t: now(), start: r1(args[0]), end: r1(args[1]) }, 120); } catch (e) { /* ignore */ }
      return Reflect.apply(t, ms, args);
    }, 'MediaSource.setLiveSeekableRange');

    try {
      const desc = Object.getOwnPropertyDescriptor(MS.prototype, 'duration');
      if (desc && desc.set) {
        Object.defineProperty(MS.prototype, 'duration', {
          configurable: true,
          enumerable: desc.enumerable,
          get: desc.get,
          set: new Proxy(desc.set, {
            apply(t, ms, args) {
              try { push(mse.durationSets, { t: now(), value: r3(Number(args[0])) }, 120); } catch (e) { /* ignore */ }
              return Reflect.apply(t, ms, args);
            }
          })
        });
      }
    } catch (e) { failed.push('MediaSource.duration'); }
  }

  // ------------------------------------------------------------------ EME

  const eme = { requests: [], generateRequests: 0, updates: [], closes: 0 };
  if (window.Navigator && Navigator.prototype.requestMediaKeySystemAccess) {
    wrap(Navigator.prototype, 'requestMediaKeySystemAccess', (orig) => (t, nav, args) => {
      const p = Reflect.apply(t, nav, args);
      try {
        const rec = { t: now(), keySystem: String(args[0]).slice(0, 60), ok: null };
        push(eme.requests, rec, 20);
        p.then(() => { rec.ok = true; }, (e) => { rec.ok = false; rec.error = e && e.name; });
      } catch (e) { /* ignore */ }
      return p;
    }, 'requestMediaKeySystemAccess');
  }
  if (window.MediaKeySession) {
    wrap(MediaKeySession.prototype, 'generateRequest', (orig) => (t, s, args) => {
      eme.generateRequests++;
      return Reflect.apply(t, s, args);
    }, 'MediaKeySession.generateRequest');
    wrap(MediaKeySession.prototype, 'update', (orig) => (t, s, args) => {
      push(eme.updates, now(), 100);
      return Reflect.apply(t, s, args);
    }, 'MediaKeySession.update');
    wrap(MediaKeySession.prototype, 'close', (orig) => (t, s, args) => {
      eme.closes++;
      return Reflect.apply(t, s, args);
    }, 'MediaKeySession.close');
  }

  // ------------------------------------------------------------ manifests

  const manifests = { entries: [], fetches: new Map() };
  function recordManifest(url, kind, text) {
    try {
      const key = S.sanitizeUrl(url).key;
      const times = manifests.fetches.get(key) || [];
      push(times, now(), 200);
      manifests.fetches.set(key, times);
      const summary = M.summarizeManifest(text, kind);
      push(manifests.entries, { t: now(), key, kind, chars: text.length, summary }, 30);
    } catch (e) { /* ignore */ }
  }

  wrap(window, 'fetch', (orig) => (t, self, args) => {
    const p = Reflect.apply(t, self, args);
    try {
      const req = args[0];
      const url = typeof req === 'string' ? req : (req && req.url) || String(req);
      p.then((res) => {
        try {
          const kind = M.detectManifest(url, res.headers.get('content-type'), null);
          if (kind) res.clone().text().then((txt) => recordManifest(res.url || url, kind, txt), () => {});
        } catch (e) { /* ignore */ }
      }, () => {});
    } catch (e) { /* ignore */ }
    return p;
  }, 'fetch');

  if (window.XMLHttpRequest) {
    const xhrUrls = new WeakMap();
    wrap(XMLHttpRequest.prototype, 'open', (orig) => (t, xhr, args) => {
      try { xhrUrls.set(xhr, String(args[1])); } catch (e) { /* ignore */ }
      return Reflect.apply(t, xhr, args);
    }, 'XMLHttpRequest.open');
    wrap(XMLHttpRequest.prototype, 'send', (orig) => (t, xhr, args) => {
      try {
        addListener.call(xhr, 'load', () => {
          try {
            const url = xhr.responseURL || xhrUrls.get(xhr) || '';
            const kind = M.detectManifest(url, xhr.getResponseHeader('content-type'), null);
            if (!kind) return;
            const rt = xhr.responseType;
            let txt = null;
            if (rt === '' || rt === 'text') txt = xhr.responseText;
            else if (rt === 'arraybuffer' && xhr.response) txt = new TextDecoder().decode(xhr.response);
            else if (rt === 'document' && xhr.responseXML) txt = new XMLSerializer().serializeToString(xhr.responseXML);
            if (txt) recordManifest(url, kind, txt);
          } catch (e) { /* ignore */ }
        });
      } catch (e) { /* ignore */ }
      return Reflect.apply(t, xhr, args);
    }, 'XMLHttpRequest.send');
  }

  // --------------------------------------------------- performance timeline

  const net = { endpoints: new Map(), hosts: new Map(), total: 0, bytes: 0, segments: [] };
  const SEGMENT_EXT = new Set(['m4s', 'm4v', 'm4a', 'mp4', 'ts', 'aac', 'webm', 'cmfv', 'cmfa', 'mp4a', 'mp4v', 'vtt']);
  function onResource(e) {
    const u = S.sanitizeUrl(e.name);
    let key = u.key;
    if (!net.endpoints.has(key) && net.endpoints.size >= 800) key = u.host + '/{other}';
    let r = net.endpoints.get(key);
    if (!r) {
      r = { key, host: u.host, ext: u.ext, count: 0, ms: 0, maxMs: 0, bytes: 0, types: {}, starts: [] };
      net.endpoints.set(key, r);
    }
    const bytes = e.transferSize || 0;
    r.count++;
    r.ms += e.duration;
    r.maxMs = Math.max(r.maxMs, e.duration);
    r.bytes += bytes;
    r.types[e.initiatorType] = (r.types[e.initiatorType] || 0) + 1;
    push(r.starts, Math.round(e.startTime), 300);
    const h = net.hosts.get(u.host) || { host: u.host, count: 0, bytes: 0, ms: 0 };
    h.count++;
    h.bytes += bytes;
    h.ms += e.duration;
    net.hosts.set(u.host, h);
    net.total++;
    net.bytes += bytes;
    if (SEGMENT_EXT.has(u.ext) || /Fragments\(/.test(u.path)) {
      push(net.segments, { t: Math.round(e.startTime), ms: Math.round(e.duration), bytes: e.encodedBodySize || bytes, key }, 300);
    }
    if (u.ext === 'mpd' || u.ext === 'm3u8') {
      const times = manifests.fetches.get(key) || [];
      if (!times.length || Math.abs(times[times.length - 1] - e.startTime) > 50) push(times, Math.round(e.startTime), 200);
      manifests.fetches.set(key, times);
    }
  }

  const loaf = { supported: false, count: 0, totalMs: 0, blockingMs: 0, scripts: new Map(), worst: [] };
  const longtasks = { count: 0, totalMs: 0 };
  const interactions = { slow: [], byType: new Map() };
  const paint = {};
  let lcp = null;

  function observe(type, cb, extra) {
    try {
      if (!PO || !(PO.supportedEntryTypes || []).includes(type)) return false;
      new PO((list) => {
        for (const e of list.getEntries()) {
          try { cb(e); } catch (err) { /* ignore */ }
        }
      }).observe(Object.assign({ type, buffered: true }, extra || {}));
      return true;
    } catch (e) {
      failed.push('PerformanceObserver:' + type);
      return false;
    }
  }

  const sanitizeInvoker = (s) => String(s || '').replace(/(https?:\/\/[^\s'"]+)/g, (u) => S.sanitizeUrl(u).key).slice(0, 90);

  observe('resource', onResource);
  loaf.supported = observe('long-animation-frame', (e) => {
    loaf.count++;
    loaf.totalMs += e.duration;
    loaf.blockingMs += e.blockingDuration || 0;
    push(loaf.worst, { t: Math.round(e.startTime), ms: Math.round(e.duration), blockingMs: Math.round(e.blockingDuration || 0) }, 40);
    for (const s of e.scripts || []) {
      const key = (s.invokerType || '?') + ' | ' + sanitizeInvoker(s.invoker) + ' | ' +
        (s.sourceURL ? S.sanitizeUrl(s.sourceURL).key : '(no source)') + (s.sourceFunctionName ? ' ' + s.sourceFunctionName.slice(0, 40) : '');
      const r = loaf.scripts.get(key) || { key, count: 0, ms: 0, maxMs: 0, layoutMs: 0 };
      r.count++;
      r.ms += s.duration;
      r.maxMs = Math.max(r.maxMs, s.duration);
      r.layoutMs += s.forcedStyleAndLayoutDuration || 0;
      loaf.scripts.set(key, r);
    }
  });
  if (!loaf.supported) {
    observe('longtask', (e) => { longtasks.count++; longtasks.totalMs += e.duration; });
  }
  observe('event', (e) => {
    inc(interactions.byType, e.name);
    if (e.duration < 100) return;
    push(interactions.slow, {
      t: Math.round(e.startTime),
      type: e.name,
      ms: Math.round(e.duration),
      inputDelay: Math.round(e.processingStart - e.startTime),
      processing: Math.round(e.processingEnd - e.processingStart),
      target: e.target ? S.describeElement(e.target) : null
    }, 60);
  }, { durationThreshold: 100 });
  observe('paint', (e) => { paint[e.name] = Math.round(e.startTime); });
  observe('largest-contentful-paint', (e) => {
    lcp = { t: Math.round(e.startTime), size: e.size, element: e.element ? S.describeElement(e.element) : null };
  });

  // ------------------------------------------------------ MutationObserver

  const mo = { created: 0, observeCalls: 0, disconnects: 0, callbacks: 0, records: 0, ms: 0, bySource: new Map() };
  const moInfo = new WeakMap();
  if (window.MutationObserver) {
    const MO = window.MutationObserver;
    try {
      window.MutationObserver = new Proxy(MO, {
        construct(target, args, newTarget) {
          let rec = null;
          let callArgs = args;
          try {
            const src = callerSource();
            rec = mo.bySource.get(src);
            if (!rec) {
              rec = { src, created: 0, observes: 0, subtree: 0, disconnects: 0, callbacks: 0, records: 0, ms: 0, maxMs: 0, targets: {} };
              if (mo.bySource.size < 300) mo.bySource.set(src, rec);
            }
            rec.created++;
            mo.created++;
            const cb = args[0];
            if (typeof cb === 'function') {
              const r = rec;
              callArgs = [function (records, observer) {
                const t0 = perfNow();
                try {
                  return cb.call(this, records, observer);
                } finally {
                  const dt = perfNow() - t0;
                  r.callbacks++;
                  r.records += records.length;
                  r.ms += dt;
                  if (dt > r.maxMs) r.maxMs = dt;
                  mo.callbacks++;
                  mo.records += records.length;
                  mo.ms += dt;
                }
              }].concat(Array.prototype.slice.call(args, 1));
            }
          } catch (e) { callArgs = args; }
          const obs = Reflect.construct(target, callArgs, newTarget);
          if (rec) moInfo.set(obs, rec);
          return obs;
        }
      });
    } catch (e) { failed.push('MutationObserver'); }
    wrap(MO.prototype, 'observe', (orig) => (t, obs, args) => {
      try {
        mo.observeCalls++;
        const rec = moInfo.get(obs);
        if (rec) {
          rec.observes++;
          const o = args[1] || {};
          if (o.subtree) rec.subtree++;
          const d = S.describeElement(args[0]) || (args[0] && args[0].nodeName) || '?';
          if (Object.keys(rec.targets).length < 6 || rec.targets[d]) rec.targets[d] = (rec.targets[d] || 0) + 1;
          rec.options = ['childList', 'attributes', 'characterData', 'subtree'].filter((k) => o[k]).join('+');
        }
      } catch (e) { /* ignore */ }
      return Reflect.apply(t, obs, args);
    }, 'MutationObserver.observe');
    wrap(MO.prototype, 'disconnect', (orig) => (t, obs, args) => {
      try {
        mo.disconnects++;
        const rec = moInfo.get(obs);
        if (rec) rec.disconnects++;
      } catch (e) { /* ignore */ }
      return Reflect.apply(t, obs, args);
    }, 'MutationObserver.disconnect');
  }

  // --------------------------------------------------------- event listeners

  const listeners = { add: new Map(), remove: new Map(), targets: new Map(), totalAdd: 0, totalRemove: 0 };
  function targetKind(x) {
    if (x === window) return 'window';
    if (x === document) return 'document';
    if (typeof Element !== 'undefined' && x instanceof Element) return 'element';
    const c = x && x.constructor;
    return (c && typeof c.name === 'string' && c.name) || 'other';
  }
  wrap(EventTarget.prototype, 'addEventListener', (orig) => (t, self, args) => {
    try {
      listeners.totalAdd++;
      inc(listeners.add, String(args[0]).slice(0, 40));
      inc(listeners.targets, targetKind(self));
    } catch (e) { /* ignore */ }
    return Reflect.apply(t, self, args);
  }, 'EventTarget.addEventListener');
  wrap(EventTarget.prototype, 'removeEventListener', (orig) => (t, self, args) => {
    try {
      listeners.totalRemove++;
      inc(listeners.remove, String(args[0]).slice(0, 40));
    } catch (e) { /* ignore */ }
    return Reflect.apply(t, self, args);
  }, 'EventTarget.removeEventListener');

  // ------------------------------------------------------------------ timers

  const timers = { timeouts: 0, buckets: { '0': 0, '<=16': 0, '<=100': 0, '<=1000': 0, '>1000': 0 }, raf: 0, intervals: new Map(), active: new Map() };
  wrap(window, 'setTimeout', (orig) => (t, self, args) => {
    try {
      timers.timeouts++;
      const d = Number(args[1]) || 0;
      timers.buckets[d <= 0 ? '0' : d <= 16 ? '<=16' : d <= 100 ? '<=100' : d <= 1000 ? '<=1000' : '>1000']++;
    } catch (e) { /* ignore */ }
    return Reflect.apply(t, self, args);
  }, 'setTimeout');
  wrap(window, 'setInterval', (orig) => (t, self, args) => {
    const id = Reflect.apply(t, self, args);
    try {
      const delay = Number(args[1]) || 0;
      const key = callerSource() + ' every ' + delay + ' ms';
      let r = timers.intervals.get(key);
      if (!r) {
        r = { key, delay, created: 0, active: 0 };
        if (timers.intervals.size < 300) timers.intervals.set(key, r);
      }
      r.created++;
      r.active++;
      timers.active.set(id, r);
    } catch (e) { /* ignore */ }
    return id;
  }, 'setInterval');
  const clearAny = (orig) => (t, self, args) => {
    try {
      const r = timers.active.get(args[0]);
      if (r) { r.active--; timers.active.delete(args[0]); }
    } catch (e) { /* ignore */ }
    return Reflect.apply(t, self, args);
  };
  wrap(window, 'clearInterval', clearAny, 'clearInterval');
  wrap(window, 'clearTimeout', clearAny, 'clearTimeout');
  wrap(window, 'requestAnimationFrame', (orig) => (t, self, args) => {
    timers.raf++;
    return Reflect.apply(t, self, args);
  }, 'requestAnimationFrame');

  // ---------------------------------------------- routes, workers, sockets

  const routes = [];
  function currentRoute() {
    const hash = location.hash && location.hash.length > 1 ? '#' + S.sanitizePath(location.hash.slice(1).split('?')[0]) : '';
    return S.sanitizePath(location.pathname) + hash;
  }
  function route(kind) {
    try {
      const path = currentRoute();
      const last = routes[routes.length - 1];
      if (last && last.path === path) return;
      push(routes, { t: now(), kind, path }, 150);
    } catch (e) { /* ignore */ }
  }
  route('initial');
  for (const m of ['pushState', 'replaceState']) {
    wrap(History.prototype, m, (orig) => (t, self, args) => {
      const ret = Reflect.apply(t, self, args);
      route(m);
      return ret;
    }, 'history.' + m);
  }
  addListener.call(window, 'popstate', () => route('popstate'));
  addListener.call(window, 'hashchange', () => route('hashchange'));

  const workers = [];
  const sockets = [];
  function wrapCtor(name, onCreate) {
    const C = window[name];
    if (typeof C !== 'function') return;
    try {
      window[name] = new Proxy(C, {
        construct(target, args, newTarget) {
          try { onCreate(args); } catch (e) { /* ignore */ }
          return Reflect.construct(target, args, newTarget);
        }
      });
    } catch (e) { failed.push(name); }
  }
  wrapCtor('Worker', (args) => push(workers, { t: now(), kind: 'Worker', src: S.sanitizeUrl(String(args[0]), location.href).key }, 40));
  wrapCtor('SharedWorker', (args) => push(workers, { t: now(), kind: 'SharedWorker', src: S.sanitizeUrl(String(args[0]), location.href).key }, 40));
  wrapCtor('WebSocket', (args) => push(sockets, { t: now(), host: S.sanitizeUrl(String(args[0])).host }, 40));

  // ----------------------------------------------------------------- samples

  const samples = [];
  let lastSample = { t: now(), timeouts: 0, raf: 0, moCallbacks: 0, moMs: 0, requests: 0 };
  function sample() {
    try {
      const t = now();
      const dt = Math.max(1, (t - lastSample.t) / 1000);
      const mem = performance.memory;
      push(samples, {
        t,
        vis: document.visibilityState === 'visible' ? 1 : 0,
        nodes: document.getElementsByTagName('*').length,
        heapMB: mem ? r1(mem.usedJSHeapSize / 1048576) : null,
        listenersNet: listeners.totalAdd - listeners.totalRemove,
        intervalsActive: timers.active.size,
        timeoutsPerSec: r1((timers.timeouts - lastSample.timeouts) / dt),
        rafPerSec: r1((timers.raf - lastSample.raf) / dt),
        moCallbacksPerSec: r1((mo.callbacks - lastSample.moCallbacks) / dt),
        moMsPerSec: r1((mo.ms - lastSample.moMs) / dt),
        requestsPerSec: r1((net.total - lastSample.requests) / dt)
      }, 400);
      lastSample = { t, timeouts: timers.timeouts, raf: timers.raf, moCallbacks: mo.callbacks, moMs: mo.ms, requests: net.total };
    } catch (e) { /* ignore */ }
  }
  nativeSetInterval(sample, 10000);

  // ------------------------------------------------------------------ report

  function detectLibs() {
    const w = window;
    const out = {};
    const checks = {
      shaka: () => w.shaka && ((w.shaka.Player && w.shaka.Player.version) || 'present'),
      hlsjs: () => w.Hls && (w.Hls.version || 'present'),
      dashjs: () => w.dashjs && (w.dashjs.Version || 'present'),
      videojs: () => w.videojs && (w.videojs.VERSION || 'present'),
      bitmovin: () => w.bitmovin && w.bitmovin.player && (w.bitmovin.player.version || 'present'),
      kalturaPlayer: () => w.KalturaPlayer && (w.KalturaPlayer.VERSION || 'present'),
      playkit: () => w.playkit && ((w.playkit.core && w.playkit.core.VERSION) || 'present'),
      theoplayer: () => w.THEOplayer && (w.THEOplayer.version || 'present'),
      jwplayer: () => w.jwplayer && (w.jwplayer.version || 'present'),
      clappr: () => w.Clappr && (w.Clappr.version || 'present'),
      flowplayer: () => w.flowplayer && (w.flowplayer.version || 'present'),
      chromecast: () => (w.cast && w.cast.framework && 'present') || undefined,
      angular: () => {
        const el = document.querySelector('[ng-version]');
        if (el) return el.getAttribute('ng-version');
        return w.getAllAngularRootElements ? 'present' : undefined;
      },
      angularjs: () => w.angular && w.angular.version && w.angular.version.full,
      zonejs: () => (w.Zone && 'present') || undefined,
      react: () => {
        if (document.querySelector('[data-reactroot]')) return 'present';
        const els = document.body ? document.body.querySelectorAll('*') : [];
        for (let i = 0; i < Math.min(els.length, 300); i++) {
          if (Object.keys(els[i]).some((k) => k.startsWith('__react'))) return 'present';
        }
        return undefined;
      },
      vue: () => (w.__VUE__ && 'present') || (document.querySelector('[data-v-app]') && 'present') || (w.Vue && w.Vue.version),
      nextjs: () => w.__NEXT_DATA__ && 'present',
      nuxt: () => w.__NUXT__ && 'present',
      jquery: () => w.jQuery && w.jQuery.fn && w.jQuery.fn.jquery,
      webpack: () => Object.keys(w).filter((k) => /^webpack(Chunk|Jsonp)/.test(k)).length || undefined,
      gtm: () => w.google_tag_manager && 'present',
      googleAnalytics: () => (w.gtag || w.ga) && 'present',
      dataLayer: () => Array.isArray(w.dataLayer) && w.dataLayer.length + ' entries',
      tealium: () => w.utag && 'present',
      adobeLaunch: () => w._satellite && 'present',
      adobeAnalytics: () => (w.s_c_il || w.AppMeasurement) && 'present',
      newRelic: () => w.NREUM && 'present',
      dynatrace: () => w.dtrum && 'present',
      datadogRum: () => w.DD_RUM && 'present',
      sentry: () => w.__SENTRY__ && 'present',
      smartlook: () => w.smartlook && 'present',
      hotjar: () => w.hj && 'present',
      gemius: () => (w.pp_gemius_hit || w.gemius_hit) && 'present',
      conviva: () => w.Conviva && 'present',
      youbora: () => (w.youbora || w.npaw) && 'present',
      oneTrust: () => w.OneTrust && 'present',
      cookiebot: () => w.Cookiebot && 'present',
      didomi: () => w.Didomi && 'present'
    };
    for (const k of Object.keys(checks)) {
      try {
        const v = checks[k]();
        if (v) out[k] = String(v).slice(0, 40);
      } catch (e) { /* ignore */ }
    }
    return out;
  }

  function videoInternals() {
    return Array.from(document.getElementsByTagName('video')).slice(0, 8).map((v) => {
      const keys = Object.keys(v).slice(0, 25).map((k) => k.replace(/[$_][a-z0-9]{6,}$/i, '$…'));
      return { el: S.describeElement(v), expandoKeys: keys };
    });
  }

  function scripts() {
    const list = Array.from(document.scripts);
    const hosts = new Map();
    for (const s of list) {
      if (s.src) inc(hosts, S.sanitizeUrl(s.src).host || '(relative)');
    }
    return {
      total: list.length,
      inline: list.filter((s) => !s.src).length,
      external: list.filter((s) => s.src).length,
      byHost: Array.from(hosts, ([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count).slice(0, 20)
    };
  }

  function navigation() {
    const e = performance.getEntriesByType('navigation')[0];
    if (!e) return null;
    const r = (v) => Math.round(v);
    return {
      type: e.type,
      ttfb: r(e.responseStart),
      responseEnd: r(e.responseEnd),
      domInteractive: r(e.domInteractive),
      domContentLoaded: r(e.domContentLoadedEventEnd),
      load: r(e.loadEventEnd),
      transferBytes: e.transferSize,
      documentBytes: e.decodedBodySize
    };
  }

  function intervalsOf(starts) {
    const out = [];
    for (let i = 1; i < starts.length; i++) out.push((starts[i] - starts[i - 1]) / 1000);
    return out;
  }

  /** Endpoints requested repeatedly at a regular interval. */
  function polling() {
    const out = [];
    for (const r of net.endpoints.values()) {
      if (r.count < 4 || r.starts.length < 4) continue;
      const iv = intervalsOf(r.starts).filter((x) => x > 0.05);
      const st = stat(iv);
      if (!st || st.median < 1) continue;
      const sd = Math.sqrt(iv.reduce((s, x) => s + Math.pow(x - st.mean, 2), 0) / iv.length);
      const cv = st.mean ? sd / st.mean : 1;
      if (cv < 0.35) {
        out.push({ key: r.key, count: r.count, everySec: st.median, regularity: r3(1 - cv), avgMs: Math.round(r.ms / r.count), bytes: r.bytes, segment: SEGMENT_EXT.has(r.ext) });
      }
    }
    return out.sort((a, b) => b.count - a.count).slice(0, 30);
  }

  function top(map, n, by) {
    return Array.from(map.values()).sort((a, b) => b[by] - a[by]).slice(0, n);
  }

  function mseReport() {
    const bySb = new Map();
    for (const a of mse.appends) {
      if (!bySb.has(a.sb)) bySb.set(a.sb, []);
      bySb.get(a.sb).push(a);
    }
    const perSourceBuffer = mse.sourceBuffers.map((sb) => {
      const list = bySb.get(sb.id) || [];
      const media = list.filter((a) => a.added > 0.05);
      return {
        id: sb.id,
        mime: sb.mime,
        appends: list.length,
        segmentSeconds: stat(media.map((a) => a.added)),
        segmentBytes: stat(media.map((a) => a.bytes)),
        appendMs: stat(list.map((a) => a.ms)),
        appendInterval: stat(intervalsOf(media.map((a) => a.t)))
      };
    });
    return {
      attachments: mse.attachments.length,
      attachmentTimes: mse.attachments.slice(-20),
      attachmentInterval: stat(intervalsOf(mse.attachments)),
      perSourceBuffer,
      recentAppends: mse.appends.slice(-150),
      removes: mse.removes.slice(-60),
      endOfStream: mse.endOfStream,
      durationSets: mse.durationSets.slice(-40),
      liveSeekableRanges: mse.liveSeekableRanges.slice(-40)
    };
  }

  function buildReport() {
    const manifestFetches = Array.from(manifests.fetches, ([key, times]) => ({
      key,
      count: times.length,
      interval: stat(intervalsOf(times))
    }));
    return {
      installed: true,
      installedAt,
      now: now(),
      hooksFailed: failed,
      page: { route: currentRoute(), visibility: document.visibilityState },
      libraries: detectLibs(),
      videoInternals: videoInternals(),
      scripts: scripts(),
      navigation: navigation(),
      paint,
      lcp,
      routes,
      mse: mseReport(),
      eme: { requests: eme.requests, generateRequests: eme.generateRequests, licenseUpdates: eme.updates.length, licenseUpdateInterval: stat(intervalsOf(eme.updates)), closes: eme.closes },
      manifests: { fetches: manifestFetches, recent: manifests.entries },
      network: {
        requests: net.total,
        transferBytes: net.bytes,
        hosts: top(net.hosts, 40, 'count'),
        endpoints: top(net.endpoints, 60, 'count').map((r) => ({
          key: r.key, count: r.count, avgMs: Math.round(r.ms / r.count), maxMs: Math.round(r.maxMs), bytes: r.bytes,
          types: r.types, interval: stat(intervalsOf(r.starts))
        })),
        polling: polling(),
        segments: { stat: { ms: stat(net.segments.map((s) => s.ms)), bytes: stat(net.segments.map((s) => s.bytes)), interval: stat(intervalsOf(net.segments.map((s) => s.t))) }, recent: net.segments.slice(-80) }
      },
      mainThread: {
        longAnimationFrames: {
          supported: loaf.supported,
          count: loaf.count,
          totalMs: Math.round(loaf.totalMs),
          blockingMs: Math.round(loaf.blockingMs),
          worst: loaf.worst.slice().sort((a, b) => b.ms - a.ms).slice(0, 15),
          topScripts: top(loaf.scripts, 30, 'ms').map((r) => ({ key: r.key, count: r.count, ms: Math.round(r.ms), maxMs: Math.round(r.maxMs), forcedLayoutMs: Math.round(r.layoutMs) }))
        },
        longTasks: longtasks,
        slowInteractions: interactions.slow,
        interactionCounts: Object.fromEntries(interactions.byType)
      },
      mutationObservers: {
        created: mo.created,
        observeCalls: mo.observeCalls,
        disconnects: mo.disconnects,
        callbacks: mo.callbacks,
        records: mo.records,
        callbackMs: Math.round(mo.ms),
        bySource: top(mo.bySource, 25, 'ms').map((r) => Object.assign({}, r, { ms: Math.round(r.ms), maxMs: Math.round(r.maxMs) }))
      },
      listeners: {
        note: 'approximate: listeners removed via {once} or AbortSignal are not counted as removed',
        totalAdd: listeners.totalAdd,
        totalRemove: listeners.totalRemove,
        byType: Array.from(listeners.add, ([type, add]) => ({ type, add, remove: listeners.remove.get(type) || 0 }))
          .sort((a, b) => (b.add - b.remove) - (a.add - a.remove)).slice(0, 40),
        byTarget: Object.fromEntries(listeners.targets)
      },
      timers: {
        timeouts: timers.timeouts,
        timeoutDelays: timers.buckets,
        animationFrames: timers.raf,
        activeIntervals: Array.from(timers.intervals.values()).filter((r) => r.active > 0).sort((a, b) => a.delay - b.delay).slice(0, 40),
        intervalsCreated: Array.from(timers.intervals.values()).reduce((s, r) => s + r.created, 0)
      },
      workers,
      webSockets: sockets,
      samples
    };
  }

  addListener.call(document, '__bmc_diag_req', (e) => {
    const id = e.detail;
    if (typeof id !== 'string') return;
    let data;
    try { data = buildReport(); } catch (err) { data = { installed: true, error: String(err && err.message) }; }
    let detail;
    try { detail = stringify({ id, data }); } catch (err) { detail = stringify({ id, data: { installed: true, error: 'serialisation failed' } }); }
    dispatch.call(document, new CustomEv('__bmc_diag_res', { detail }));
  });
})();

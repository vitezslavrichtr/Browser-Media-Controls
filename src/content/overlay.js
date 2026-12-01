/*
 * Browser Media Controls – on-screen UI (OSD, timeline panel, go-to box, prompt).
 *
 * - Lives in a closed shadow root on a custom element, so page CSS cannot
 *   style it and page scripts cannot reach into it.
 * - Mounted on <html> (outside <body>) so it does not trigger the page's
 *   MutationObservers on body subtrees; moved into the fullscreen element
 *   while the page is fullscreen.
 * - Created lazily on first use; layout listeners exist only while something
 *   is visible; panel rendering is coalesced to one update per frame.
 */
(function (BMC) {
  'use strict';

  const T = BMC.time;

  const CSS = `
:host { all: initial; }
.frame { position: fixed; pointer-events: none; font: 13px/1.35 system-ui, "Segoe UI", Roboto, Arial, sans-serif;
  color: #f4f6fb; --accent: #4ea1ff; --warn: #ffb347; --mark: #ffd23f; }
.osd { position: absolute; top: 18px; left: 50%; transform: translate(-50%, -6px); max-width: calc(100% - 32px);
  padding: 8px 14px; border-radius: 10px; background: rgba(14, 16, 22, .84); box-shadow: 0 4px 18px rgba(0,0,0,.35);
  opacity: 0; transition: opacity .14s ease, transform .14s ease; text-align: center; overflow: hidden; }
.osd.show { opacity: 1; transform: translate(-50%, 0); }
.osd.warn { background: rgba(92, 52, 6, .92); }
.osd .main { font-size: 17px; font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
.osd .sub { font-size: 12px; opacity: .82; margin-top: 2px; white-space: nowrap; }
.frame.panel-open .osd { top: 118px; }
.panel { position: absolute; left: 12px; right: 12px; top: 12px; padding: 9px 12px 8px; border-radius: 12px;
  background: rgba(14, 16, 22, .88); box-shadow: 0 6px 24px rgba(0,0,0,.4); pointer-events: auto; user-select: none; }
.row { display: flex; align-items: center; gap: 8px; min-height: 24px; }
.time { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.badges { display: flex; gap: 6px; flex-wrap: wrap; }
.badge { font-size: 11px; padding: 1px 6px; border-radius: 6px; background: rgba(255,255,255,.12); white-space: nowrap; }
.badge.warn { background: rgba(255,179,71,.25); color: var(--warn); }
.spacer { flex: 1; }
button { all: unset; cursor: pointer; width: 26px; height: 24px; border-radius: 6px; text-align: center; font-size: 14px;
  line-height: 24px; color: #f4f6fb; }
button:hover, button:focus-visible { background: rgba(255,255,255,.14); }
button:disabled { opacity: .35; cursor: default; background: none; }
.bar { position: relative; height: 22px; margin-top: 6px; cursor: pointer; touch-action: none; }
.track, .buf > i, .played { position: absolute; top: 8px; height: 6px; border-radius: 3px; }
.track { left: 0; right: 0; background: rgba(255,255,255,.16); }
.buf > i { background: rgba(255,255,255,.34); }
.played { left: 0; background: var(--accent); }
.bar:hover .track, .bar:hover .buf > i, .bar:hover .played { top: 7px; height: 8px; }
.head { position: absolute; top: 5px; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: #fff;
  box-shadow: 0 0 0 2px rgba(0,0,0,.35); }
.pending { position: absolute; top: 1px; bottom: 1px; width: 0; margin-left: -1px; border-left: 2px dashed #fff; }
.marks > i { position: absolute; top: 2px; width: 3px; height: 18px; margin-left: -1.5px; border-radius: 2px; background: var(--mark); }
.tip { position: absolute; bottom: 24px; transform: translateX(-50%); padding: 3px 7px; border-radius: 6px; font-size: 12px;
  background: rgba(0,0,0,.85); white-space: nowrap; font-variant-numeric: tabular-nums; pointer-events: none; }
.scale { display: flex; justify-content: space-between; font-size: 11px; opacity: .65; font-variant-numeric: tabular-nums; }
.hint { font-size: 11px; opacity: .6; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.goto { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(360px, calc(100% - 32px));
  padding: 14px 16px; border-radius: 12px; background: rgba(14, 16, 22, .94); box-shadow: 0 8px 32px rgba(0,0,0,.5); pointer-events: auto; }
.goto label { display: block; font-weight: 600; margin-bottom: 8px; }
.goto input { all: unset; box-sizing: border-box; width: 100%; padding: 8px 10px; border-radius: 8px; font-size: 18px;
  background: rgba(255,255,255,.1); color: #fff; font-variant-numeric: tabular-nums; }
.goto input:focus { box-shadow: 0 0 0 2px var(--accent); }
.goto .gohint { font-size: 12px; opacity: .7; margin-top: 8px; }
.goto .goerr { font-size: 12px; color: var(--warn); margin-top: 4px; min-height: 16px; }
.prompt { position: absolute; left: 50%; bottom: 18%; transform: translateX(-50%); padding: 9px 14px; border-radius: 10px;
  background: rgba(14, 16, 22, .9); box-shadow: 0 4px 18px rgba(0,0,0,.4); white-space: nowrap; font-size: 14px; }
[hidden] { display: none !important; }
@media (prefers-reduced-motion: reduce) { .osd { transition: none; } }
`;

  const HTML = `
<div class="frame">
  <div class="osd" role="status" aria-live="polite"><div class="main"></div><div class="sub"></div></div>
  <div class="panel" hidden>
    <div class="row">
      <span class="time"></span>
      <span class="badges"></span>
      <span class="spacer"></span>
      <button class="b-undo" title="Undo last jump" aria-label="Undo last jump">↶</button>
      <button class="b-goto" title="Go to time" aria-label="Go to time">⌖</button>
      <button class="b-mark" title="Add marker" aria-label="Add marker">⚑</button>
      <button class="b-clear" title="Clear markers" aria-label="Clear markers">⌫</button>
      <button class="b-close" title="Close panel" aria-label="Close panel">✕</button>
    </div>
    <div class="bar" role="slider" aria-label="Timeline">
      <div class="track"></div><div class="buf"></div><div class="played"></div>
      <div class="marks"></div><div class="pending" hidden></div><div class="head"></div><div class="tip" hidden></div>
    </div>
    <div class="scale"><span class="s0"></span><span class="s1"></span></div>
    <div class="hint"></div>
  </div>
  <form class="goto" hidden>
    <label>Go to</label>
    <input type="text" autocomplete="off" spellcheck="false" aria-label="Time">
    <div class="gohint">1:05:30 · 45 (minutes) · +90s · -2m · 50%</div>
    <div class="goerr"></div>
  </form>
  <div class="prompt" hidden></div>
</div>`;

  const SWALLOW = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel', 'touchstart', 'touchend'];
  const SWALLOW_KEYS = ['keydown', 'keyup', 'keypress'];

  class Overlay {
    constructor() {
      this.host = null;
      this.target = null;
      this.handlers = {};
      this.hintText = '';
      this.osdTimer = 0;
      this.promptTimer = 0;
      this.raf = 0;
      this.stateFn = null;
      this.layoutAc = null;
      this.resizeObs = null;
      this.drag = null;
      this.bounds = null;
      this.prevFocus = null;
    }

    setHandlers(h) { this.handlers = h || {}; }

    setHint(text) {
      this.hintText = text;
      if (this.hintEl) this.hintEl.textContent = text;
    }

    setTarget(v) {
      this.target = v;
      if (this.host && this._busy()) {
        this._observeTarget();
        this._layout();
      }
    }

    // ------------------------------------------------------------- lifecycle

    _ensure() {
      if (!this.host) this._build();
      this._mount();
    }

    _build() {
      const host = document.createElement('bmc-overlay');
      host.style.cssText = 'all: initial !important; position: fixed !important; left: 0 !important; top: 0 !important;' +
        'width: 0 !important; height: 0 !important; z-index: 2147483647 !important; pointer-events: none !important;' +
        'display: block !important;';
      const root = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = CSS;
      root.appendChild(style);
      const tpl = document.createElement('template');
      tpl.innerHTML = HTML;
      root.appendChild(tpl.content);
      const $ = (sel) => root.querySelector(sel);
      this.host = host;
      this.frame = $('.frame');
      this.osdEl = $('.osd');
      this.osdMain = $('.osd .main');
      this.osdSub = $('.osd .sub');
      this.panel = $('.panel');
      this.timeEl = $('.time');
      this.badgesEl = $('.badges');
      this.bar = $('.bar');
      this.bufEl = $('.buf');
      this.playedEl = $('.played');
      this.headEl = $('.head');
      this.pendingEl = $('.pending');
      this.marksEl = $('.marks');
      this.tipEl = $('.tip');
      this.s0 = $('.s0');
      this.s1 = $('.s1');
      this.hintEl = $('.hint');
      this.hintEl.textContent = this.hintText;
      this.undoBtn = $('.b-undo');
      this.gotoForm = $('.goto');
      this.gotoInput = $('.goto input');
      this.gotoErr = $('.goerr');
      this.promptEl = $('.prompt');

      for (const el of [this.panel, this.gotoForm]) {
        for (const t of SWALLOW) el.addEventListener(t, (e) => e.stopPropagation());
      }
      for (const t of SWALLOW_KEYS) this.gotoForm.addEventListener(t, (e) => e.stopPropagation());

      $('.b-close').addEventListener('click', () => this._call('onClose'));
      $('.b-goto').addEventListener('click', () => this._call('onOpenGoto'));
      $('.b-mark').addEventListener('click', () => this._call('onMark'));
      $('.b-clear').addEventListener('click', () => this._call('onClearMarks'));
      this.undoBtn.addEventListener('click', () => this._call('onUndo'));
      this._bindBar();
      this._bindGoto();
      document.addEventListener('fullscreenchange', () => {
        this._mount();
        this._layout();
      });
    }

    _mount() {
      const fs = document.fullscreenElement;
      const parent = fs && fs.tagName !== 'VIDEO' ? fs : document.documentElement;
      if (parent && this.host.parentNode !== parent) parent.appendChild(this.host);
    }

    _call(name, ...args) {
      const fn = this.handlers[name];
      if (typeof fn === 'function') return fn(...args);
      return undefined;
    }

    /** Is anything visible? Layout tracking only runs while it is. */
    _busy() {
      return Boolean(this.host) && (this.osdEl.classList.contains('show') || !this.panel.hidden ||
        !this.gotoForm.hidden || !this.promptEl.hidden);
    }

    _activateLayout() {
      if (this.layoutAc) return;
      this.layoutAc = new AbortController();
      const opts = { signal: this.layoutAc.signal, passive: true, capture: true };
      const relayout = () => this._layout();
      window.addEventListener('resize', relayout, opts);
      window.addEventListener('scroll', relayout, opts);
      this._observeTarget();
    }

    _observeTarget() {
      if (!this.layoutAc) return;
      if (this.resizeObs) this.resizeObs.disconnect();
      if (!this.target || typeof ResizeObserver !== 'function') return;
      this.resizeObs = new ResizeObserver(() => this._layout());
      this.resizeObs.observe(this.target);
    }

    _idleCheck() {
      if (this._busy() || !this.layoutAc) return;
      this.layoutAc.abort();
      this.layoutAc = null;
      if (this.resizeObs) this.resizeObs.disconnect();
      this.resizeObs = null;
    }

    _layout() {
      if (!this.host) return;
      let r = null;
      const v = this.target;
      if (v && v.isConnected) {
        const b = v.getBoundingClientRect();
        if (b.width > 80 && b.height > 60) {
          const left = Math.max(0, b.left);
          const top = Math.max(0, b.top);
          r = { left, top, width: Math.min(innerWidth, b.right) - left, height: Math.min(innerHeight, b.bottom) - top };
        }
      }
      if (!r || r.width < 80 || r.height < 60) r = { left: 0, top: 0, width: innerWidth, height: innerHeight };
      const s = this.frame.style;
      s.left = r.left + 'px';
      s.top = r.top + 'px';
      s.width = r.width + 'px';
      s.height = r.height + 'px';
    }

    _show() {
      this._ensure();
      this._layout();
      this._activateLayout();
    }

    // ------------------------------------------------------------------- OSD

    osd(text, sub, kind) {
      this._show();
      this.osdMain.textContent = text;
      this.osdSub.textContent = sub || '';
      this.osdSub.hidden = !sub;
      this.osdEl.className = 'osd show' + (kind ? ' ' + kind : '');
      clearTimeout(this.osdTimer);
      this.osdTimer = setTimeout(() => {
        this.osdEl.classList.remove('show');
        this._idleCheck();
      }, kind === 'warn' ? 3200 : 1500);
    }

    prompt(text, ms) {
      this._show();
      this.promptEl.textContent = text;
      this.promptEl.hidden = false;
      clearTimeout(this.promptTimer);
      this.promptTimer = setTimeout(() => this.hidePrompt(), ms || 6000);
    }

    hidePrompt() {
      if (!this.host) return;
      clearTimeout(this.promptTimer);
      this.promptEl.hidden = true;
      this._idleCheck();
    }

    // ----------------------------------------------------------------- panel

    showPanel() {
      this._show();
      this.panel.hidden = false;
      this.frame.classList.add('panel-open');
    }

    hidePanel() {
      if (!this.host) return;
      this.panel.hidden = true;
      this.frame.classList.remove('panel-open');
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this._idleCheck();
    }

    isPanelOpen() { return Boolean(this.host) && !this.panel.hidden; }

    /** Schedule a panel redraw; `stateFn` is evaluated once in the next frame. */
    renderPanel(stateFn) {
      this.stateFn = stateFn;
      if (this.raf || !this.isPanelOpen()) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        const st = this.stateFn && this.stateFn();
        if (st) this._draw(st);
      });
    }

    _draw(st) {
      const b = st.bounds;
      this.bounds = b;
      const badges = [];
      if (st.rate !== 1) badges.push([st.rate + '×', '']);
      if (st.paused) badges.push(['paused', '']);
      if (st.waiting) badges.push(['buffering…', 'warn']);
      if (b && b.live) badges.push(['live window', '']);
      if (st.fps) badges.push([st.fps + ' fps', '']);
      if (st.markers.length) badges.push([st.markers.length + ' marker' + (st.markers.length > 1 ? 's' : ''), '']);
      this.badgesEl.replaceChildren(...badges.map(([text, cls]) => {
        const s = document.createElement('span');
        s.className = 'badge' + (cls ? ' ' + cls : '');
        s.textContent = text;
        return s;
      }));
      this.undoBtn.disabled = !st.canUndo;

      if (!b || !(b.span > 0)) {
        this.timeEl.textContent = T.formatTime(st.position);
        this.s0.textContent = '';
        this.s1.textContent = '';
        return;
      }
      const pos = st.position;
      let time = T.formatTime(pos - b.start) + ' / ' + T.formatTime(b.span);
      if (b.live) time += '   live ' + T.formatTime(-(b.end - pos));
      this.timeEl.textContent = time;
      this.s0.textContent = b.live ? '-' + T.formatTime(b.span) : '0:00';
      this.s1.textContent = b.live ? 'live' : T.formatTime(b.span);

      const pct = (t) => T.clamp((t - b.start) / b.span * 100, 0, 100);
      this.playedEl.style.width = pct(pos) + '%';
      this.headEl.style.left = pct(pos) + '%';
      if (st.pending != null) {
        this.pendingEl.hidden = false;
        this.pendingEl.style.left = pct(st.pending) + '%';
      } else {
        this.pendingEl.hidden = true;
      }
      this._fill(this.bufEl, st.buffered.slice(0, 32), (el, [s, e]) => {
        el.style.left = pct(s) + '%';
        el.style.width = Math.max(0, pct(e) - pct(s)) + '%';
      });
      this._fill(this.marksEl, st.markers, (el, m) => {
        el.style.left = pct(m) + '%';
        el.title = T.formatTime(m - b.start);
      });
    }

    _fill(container, items, apply) {
      while (container.children.length < items.length) container.appendChild(document.createElement('i'));
      while (container.children.length > items.length) container.lastChild.remove();
      items.forEach((item, i) => apply(container.children[i], item));
    }

    _timeAtX(x) {
      const b = this.bounds;
      if (!b) return null;
      const r = this.bar.getBoundingClientRect();
      return b.start + T.clamp((x - r.left) / r.width, 0, 1) * b.span;
    }

    _tip(x, t) {
      const b = this.bounds;
      if (!b || t == null) { this.tipEl.hidden = true; return; }
      const r = this.bar.getBoundingClientRect();
      this.tipEl.hidden = false;
      this.tipEl.style.left = T.clamp(x - r.left, 24, r.width - 24) + 'px';
      this.tipEl.textContent = T.formatTime(t - b.start, { tenths: Boolean(this.drag && this.drag.fine) }) +
        (b.live ? '  (' + T.formatTime(-(b.end - t)) + ')' : '');
    }

    /** Drag position; holding Shift switches to 10x finer, relative movement. */
    _dragTime(e) {
      const d = this.drag;
      const b = this.bounds;
      if (!b) return null;
      const width = this.bar.getBoundingClientRect().width || 1;
      let t;
      if (e.shiftKey) {
        if (!d.fine) { d.fine = true; d.anchorX = e.clientX; d.anchorT = d.lastT; }
        t = d.anchorT + (e.clientX - d.anchorX) / width * b.span * 0.1;
      } else {
        d.fine = false;
        t = this._timeAtX(e.clientX);
      }
      t = T.clamp(t, b.start, b.end);
      d.lastT = t;
      return t;
    }

    _bindBar() {
      const bar = this.bar;
      bar.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !this.bounds) return;
        e.preventDefault();
        bar.setPointerCapture(e.pointerId);
        const t0 = this._timeAtX(e.clientX);
        this.drag = { id: e.pointerId, fine: false, anchorX: e.clientX, anchorT: t0, lastT: t0 };
        const t = this._dragTime(e);
        this._tip(e.clientX, t);
        this._call('onScrub', t, false);
      });
      bar.addEventListener('pointermove', (e) => {
        if (this.drag && e.pointerId === this.drag.id) {
          const t = this._dragTime(e);
          this._tip(e.clientX, t);
          this._call('onScrub', t, false);
        } else if (!this.drag) {
          this._tip(e.clientX, this._timeAtX(e.clientX));
        }
      });
      const end = (e, commit) => {
        if (!this.drag || e.pointerId !== this.drag.id) return;
        const t = commit ? this._dragTime(e) : null;
        this.drag = null;
        this.tipEl.hidden = true;
        if (commit) this._call('onScrub', t, true);
        else this._call('onScrubCancel');
      };
      bar.addEventListener('pointerup', (e) => end(e, true));
      bar.addEventListener('pointercancel', (e) => end(e, false));
      bar.addEventListener('pointerleave', () => { if (!this.drag) this.tipEl.hidden = true; });
      bar.addEventListener('wheel', (e) => {
        e.preventDefault();
        this._call('onWheel', e.deltaY < 0 ? 1 : -1, e.shiftKey);
      }, { passive: false });
    }

    // ------------------------------------------------------------------ go to

    _bindGoto() {
      this.gotoForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const err = this._call('onGoto', this.gotoInput.value);
        if (err) this.gotoErr.textContent = err;
        else this.closeGoto();
      });
      this.gotoInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); this.closeGoto(); }
      });
      this.gotoInput.addEventListener('input', () => { this.gotoErr.textContent = ''; });
    }

    openGoto(initial) {
      this._show();
      this.prevFocus = document.activeElement;
      this.gotoForm.hidden = false;
      this.gotoErr.textContent = '';
      this.gotoInput.value = initial || '';
      this.gotoInput.focus();
      this.gotoInput.select();
    }

    closeGoto() {
      if (!this.host || this.gotoForm.hidden) return;
      this.gotoForm.hidden = true;
      const prev = this.prevFocus;
      this.prevFocus = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        try { prev.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
      this._idleCheck();
    }
  }

  BMC.Overlay = Overlay;
})(globalThis.BMC = globalThis.BMC || {});

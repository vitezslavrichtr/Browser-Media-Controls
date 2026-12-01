/*
 * Browser Media Controls – content script entry point.
 * Wires settings, keyboard shortcuts, the video tracker, controller, overlay
 * and (optionally) the diagnostics recorder together, and exposes a small API
 * (BMC.content) used by the popup and the service worker via
 * chrome.scripting.executeScript.
 */
(function (BMC) {
  'use strict';

  if (BMC.content) return; // already initialised in this frame (manifest + dynamic registration)

  const D = BMC.defaults;
  const T = BMC.time;
  const K = BMC.keymap;

  let settings = D.mergeSettings({});
  let keymap = D.effectiveKeymap(settings);
  let lookup = K.buildLookup(keymap);
  const handledCodes = new Set();

  const tracker = new BMC.VideoTracker();
  const overlay = new BMC.Overlay();
  const positions = new BMC.PositionStore();
  const ctl = new BMC.PlaybackController({ getSettings: () => settings, overlay, positions, labelFor });
  let recorder = null;

  function labelFor(action) {
    const combos = keymap[action] || [];
    return combos.length ? K.labelForCombo(K.normalizeCombo(combos[0])) : '';
  }

  function buildHint() {
    const s = settings.steps;
    const compact = (id) => labelFor(id).replace(/ \+ /g, '+');
    // "Shift+<-" and "Shift+->" become "Shift+<-/->"
    const pair = (a, b) => {
      const la = compact(a);
      const lb = compact(b);
      if (!la || !lb) return la || lb;
      const i = la.lastIndexOf('+') + 1;
      return la.slice(0, i) === lb.slice(0, lb.lastIndexOf('+') + 1) ? la + '/' + lb.slice(i) : la + '/' + lb;
    };
    return [
      pair('seek-back-small', 'seek-fwd-small') + ' ±' + s.small + 's',
      pair('seek-back-medium', 'seek-fwd-medium') + ' ±' + s.medium + 's',
      pair('seek-back-large', 'seek-fwd-large') + ' ±' + T.formatTime(s.large),
      pair('frame-back', 'frame-fwd') + ' frame',
      compact('goto') + ' go to',
      compact('undo-seek') + ' undo',
      compact('marker-add') + ' mark',
      'Shift-drag = fine'
    ].filter((x) => !/^\s/.test(x)).join('  ·  ');
  }

  function applySettings(raw) {
    settings = D.mergeSettings(raw);
    keymap = D.effectiveKeymap(settings);
    lookup = K.buildLookup(keymap);
    overlay.setHint(buildHint());
    if (settings.diagnostics && !recorder && BMC.DiagRecorder) {
      recorder = new BMC.DiagRecorder(tracker, ctl);
      recorder.start();
    } else if (!settings.diagnostics && recorder) {
      recorder.stop();
      recorder = null;
    }
  }

  // ------------------------------------------------------------------ actions

  function gotoText(text) {
    const parsed = T.parseTimeInput(text);
    if (!parsed) return 'Not understood – try 1:05:30, 45, +90s, -2m or 50%';
    const target = T.resolveTimeInput(parsed, ctl.position(), ctl.bounds());
    if (target == null) return 'This stream has no known length';
    ctl.seekTo(target, { label: 'Go to', immediate: true });
    return null;
  }

  function run(action) {
    const s = settings.steps;
    switch (action) {
      case 'toggle-play': return ctl.togglePlay();
      case 'seek-back-small': return ctl.seekBy(-s.small);
      case 'seek-fwd-small': return ctl.seekBy(s.small);
      case 'seek-back-medium': return ctl.seekBy(-s.medium);
      case 'seek-fwd-medium': return ctl.seekBy(s.medium);
      case 'seek-back-large': return ctl.seekBy(-s.large);
      case 'seek-fwd-large': return ctl.seekBy(s.large);
      case 'frame-back': return ctl.frameStep(-1);
      case 'frame-fwd': return ctl.frameStep(1);
      case 'seek-start': return ctl.seekToFraction(0, 'Start');
      case 'seek-end': return ctl.seekToEnd();
      case 'goto': return overlay.openGoto('');
      case 'undo-seek': return ctl.undo();
      case 'marker-add': return ctl.addMarker();
      case 'marker-next': return ctl.jumpMarker(1);
      case 'marker-prev': return ctl.jumpMarker(-1);
      case 'resume': return ctl.resume();
      case 'speed-down': return ctl.changeRate(-1);
      case 'speed-up': return ctl.changeRate(1);
      case 'speed-reset': return ctl.setRate(1);
      case 'toggle-panel': return ctl.togglePanel();
      case 'mute': return ctl.toggleMute();
      case 'pip': return ctl.togglePip();
      default:
        if (/^jump-\d$/.test(action)) return ctl.seekToFraction(Number(action.slice(5)) / 10);
        return undefined;
    }
  }

  overlay.setHint(buildHint());
  overlay.setHandlers({
    onClose: () => ctl.togglePanel(false),
    onOpenGoto: () => overlay.openGoto(''),
    onMark: () => ctl.addMarker(),
    onClearMarks: () => ctl.clearMarkers(),
    onUndo: () => ctl.undo(),
    onScrub: (t, final) => ctl.scrub(t, final),
    onScrubCancel: () => ctl.scrubCancel(),
    onWheel: (dir, fine) => ctl.seekBy(dir * (fine ? 1 : settings.steps.small)),
    onGoto: (text) => gotoText(text)
  });

  // ----------------------------------------------------------------- keyboard

  const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'image', 'color', 'file']);

  function isTyping(e) {
    if (overlay.host && e.target === overlay.host) return true; // our own go-to box
    const t = typeof e.composedPath === 'function' ? e.composedPath()[0] : e.target;
    if (!t || t.nodeType !== 1) return false;
    if (t.isContentEditable) return true;
    const tag = t.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') return !NON_TEXT_INPUTS.has(String(t.type || 'text').toLowerCase());
    const role = t.getAttribute && t.getAttribute('role');
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  }

  function onKeyDown(e) {
    if (!settings.interceptKeys || e.isComposing || e.keyCode === 229 || isTyping(e)) return;
    const combo = K.comboFromEvent(e);
    const action = combo && lookup.get(combo);
    if (!action) { ctl.noteUserInput(); return; }
    const v = tracker.get();
    if (!v || !tracker.isPrimary(v)) { ctl.noteUserInput(); return; }
    ctl.attach(v);
    // Take the key away from the page so its own handler (e.g. a coarse jump)
    // does not run in addition to ours.
    e.preventDefault();
    e.stopImmediatePropagation();
    handledCodes.add(e.code);
    run(action);
  }

  function onKeyUp(e) {
    if (handledCodes.delete(e.code)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);

  // ---------------------------------------------------------------- lifecycle

  tracker.onChange((v) => {
    ctl.attach(v);
    if (recorder) recorder.onActive(v);
  });
  tracker.start();

  const saveNow = () => { if (ctl.video && settings.rememberPosition) positions.save(ctl.video, true); };
  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); });

  try {
    chrome.storage.sync.get('settings').then((r) => applySettings(r.settings)).catch(() => applySettings(null));
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.settings) applySettings(changes.settings.newValue);
    });
  } catch (e) {
    applySettings(null);
  }

  // ------------------------------------------------- API for popup / worker

  function frameInfo() {
    let top = true;
    try { top = window === window.top; } catch (e) { top = false; }
    const site = D.siteProfileFor(location.hostname);
    return { top, host: location.host, site: site ? site.id : null };
  }

  BMC.content = {
    /** Cheap status for the popup (no deep DOM scans). */
    status() {
      const v = tracker.active && tracker.active.isConnected ? tracker.active : tracker.evaluate();
      if (v) ctl.attach(v);
      return Object.assign(frameInfo(), {
        primary: v ? tracker.isPrimary(v) : false,
        videos: tracker.all().length,
        diagnostics: settings.diagnostics,
        diagRecording: Boolean(recorder),
        diagHooks: recorder ? recorder.mainInstalled : false
      }, ctl.status());
    },

    handle(cmd) {
      if (!cmd || typeof cmd.action !== 'string') return { ok: false, reason: 'bad-command' };
      if (cmd.action === 'note') {
        if (!recorder) return { ok: false, reason: 'diagnostics-off' };
        recorder.note(cmd.text);
        return { ok: true };
      }
      const v = tracker.get();
      if (!v) return { ok: false, reason: 'no-video' };
      ctl.attach(v);
      if (cmd.action === 'goto') {
        const err = gotoText(String(cmd.value || ''));
        return err ? { ok: false, reason: err } : { ok: true };
      }
      if (cmd.action === 'set-rate') { ctl.setRate(Number(cmd.value) || 1); return { ok: true }; }
      if (cmd.action === 'clear-markers') { ctl.clearMarkers(); return { ok: true }; }
      if (cmd.action === 'seek-by') { ctl.seekBy(Number(cmd.value) || 0); return { ok: true }; }
      run(cmd.action);
      return { ok: true };
    },

    async report() {
      if (recorder) return recorder.collect();
      return Object.assign(frameInfo(), { diagnostics: false, controller: ctl.stats, status: ctl.status() });
    }
  };
})(globalThis.BMC = globalThis.BMC || {});

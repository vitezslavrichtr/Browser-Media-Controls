/* Browser Media Controls – toolbar popup. */
/* global BMC */
(async function () {
  'use strict';

  const D = BMC.defaults;
  const T = BMC.time;
  const K = BMC.keymap;
  const B = BMC.bridge;
  const $ = (id) => document.getElementById(id);

  $('version').textContent = 'v' + chrome.runtime.getManifest().version;
  $('options').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  let settings = D.mergeSettings((await chrome.storage.sync.get('settings')).settings);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let url = null;
  try { url = tab && tab.url ? new URL(tab.url) : null; } catch (e) { url = null; }
  $('site').textContent = url ? url.hostname : '';

  async function saveSettings() {
    await chrome.storage.sync.set({ settings });
  }

  // ------------------------------------------------------------- controls

  const keymap = D.effectiveKeymap(settings);
  const actionLabel = (id) => (D.ACTIONS.find((a) => a.id === id) || {}).label || id;
  const stepFor = (id) => {
    const m = /^seek-(?:back|fwd)-(small|medium|large)$/.exec(id);
    return m ? T.formatDelta(settings.steps[m[1]] * (id.includes('back') ? -1 : 1)) : '';
  };
  for (const btn of document.querySelectorAll('[data-action]')) {
    const id = btn.dataset.action;
    const keys = (keymap[id] || []).map((c) => K.labelForCombo(K.normalizeCombo(c))).filter(Boolean).join(', ');
    const step = stepFor(id);
    btn.title = actionLabel(id) + (step ? ' (' + step + ')' : '') + (keys ? '  –  key: ' + keys : '');
    btn.setAttribute('aria-label', btn.title);
    btn.addEventListener('click', () => command({ action: id }));
  }

  async function command(cmd) {
    if (!tab) return { ok: false };
    let res;
    try { res = await B.runCommand(tab.id, cmd); } catch (e) { res = { ok: false, reason: e && e.message }; }
    refresh();
    return res || { ok: false };
  }

  $('goto').addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = $('goto-input').value.trim();
    if (!value) return;
    const res = await command({ action: 'goto', value });
    $('goto-error').hidden = res.ok;
    $('goto-error').textContent = res.ok ? '' : (res.reason === 'no-video' ? 'No video found in this tab.' : res.reason || 'Could not seek.');
    if (res.ok) $('goto-input').value = '';
  });

  // -------------------------------------------------------------- toggles

  for (const input of document.querySelectorAll('[data-setting]')) {
    const key = input.dataset.setting;
    input.checked = Boolean(settings[key]);
    input.addEventListener('change', async () => {
      settings[key] = input.checked;
      await saveSettings();
      renderDiag(lastStatus);
    });
  }

  // --------------------------------------------------------------- status

  let lastStatus = null;
  let busy = false;

  function renderUnsupported() {
    const httpish = url && /^https?:$/.test(url.protocol);
    const enabledHere = httpish && (D.siteProfileFor(url.hostname) || settings.sites.includes(url.origin));
    let text;
    if (!httpish) text = 'Open a web page with a video to use the controls.';
    else if (enabledHere) text = 'Reload this tab to activate Browser Media Controls.';
    else text = 'Browser Media Controls is not enabled on ' + url.hostname + '.';
    $('unsupported-text').textContent = text;
    $('enable-site').hidden = !httpish || Boolean(enabledHere);
  }

  function render(st, running) {
    $('unsupported').hidden = running;
    $('player').hidden = !running;
    if (!running) {
      renderUnsupported();
      renderDiag(null);
      return;
    }
    const has = Boolean(st && st.hasVideo);
    for (const b of document.querySelectorAll('#player button')) b.disabled = !has;
    if (!has) {
      $('time').textContent = 'No video';
      $('state').textContent = '';
      $('meta').textContent = 'Start playback on the page – the controls attach automatically.';
      $('speed').textContent = '1×';
      renderDiag(st);
      return;
    }
    const pos = st.position - st.origin;
    $('time').textContent = T.formatTime(pos) + (st.span != null ? ' / ' + T.formatTime(st.span) : '');
    $('state').textContent = st.paused ? 'paused' : st.live ? 'live window' : 'playing';
    const meta = [];
    if (st.live && st.span != null) meta.push('behind live: ' + T.formatTime(st.origin + st.span - st.position));
    if (st.fps) meta.push(st.fps + ' fps');
    if (st.seekCount) {
      meta.push(st.seekCount + ' seek' + (st.seekCount > 1 ? 's' : '') +
        (st.medianSeekMs != null ? ', median ' + Math.round(st.medianSeekMs) + ' ms' : ''));
    }
    if (st.medianSnap > 0.5) meta.push('player snaps ≈' + T.round(st.medianSnap, 1) + ' s');
    if (st.reverts) meta.push(st.reverts + ' seek revert' + (st.reverts > 1 ? 's' : ''));
    if (st.gapJumps) meta.push(st.gapJumps + ' stall fix' + (st.gapJumps > 1 ? 'es' : ''));
    if (st.markers) meta.push(st.markers + ' marker' + (st.markers > 1 ? 's' : ''));
    $('meta').textContent = meta.join(' · ');
    $('speed').textContent = (st.rate || 1) + '×';
    renderDiag(st);
  }

  function renderDiag(st) {
    const on = settings.diagnostics;
    $('diag-tools').hidden = !on;
    let text;
    if (!on) text = 'Off – no measuring overhead.';
    else if (!st) text = 'On. Open a Magenta TV page to record.';
    else if (!st.diagRecording) text = 'On – reload the tab to start recording.';
    else if (!st.diagHooks) text = 'Recording player events. Page hooks are not active yet – reload the tab.';
    else text = 'Recording. Use the site normally, then save the report.';
    $('diag-state').textContent = text;
  }

  async function refresh() {
    if (!tab || busy) return;
    busy = true;
    try {
      const { frames } = await B.frameStatuses(tab.id);
      const best = B.pickFrame(frames.filter((f) => f.status.hasVideo)) || B.pickFrame(frames);
      lastStatus = best ? best.status : null;
      render(lastStatus, frames.length > 0);
    } finally {
      busy = false;
    }
  }

  // ------------------------------------------------------- enable on site

  $('enable-site').addEventListener('click', async () => {
    if (!url) return;
    let granted = false;
    try { granted = await chrome.permissions.request({ origins: [url.origin + '/*'] }); } catch (e) { granted = false; }
    if (!granted) return;
    // The service worker also records this (the popup may close during the prompt).
    if (!settings.sites.includes(url.origin)) {
      settings.sites.push(url.origin);
      await saveSettings();
    }
    $('enable-site').hidden = true;
    $('enable-note').hidden = false;
  });

  // ----------------------------------------------------------- diagnostics

  async function buildReport() {
    const frames = await B.collectReports(tab.id);
    const ua = navigator.userAgentData;
    return {
      tool: 'Browser Media Controls diagnostics',
      reportVersion: 1,
      extensionVersion: chrome.runtime.getManifest().version,
      generatedAt: new Date().toISOString(),
      browser: ua ? { brands: ua.brands.map((b) => b.brand + ' ' + b.version).join(', '), platform: ua.platform } : { userAgent: navigator.userAgent },
      hardware: { logicalCores: navigator.hardwareConcurrency, deviceMemoryGB: navigator.deviceMemory || null },
      site: url ? url.hostname : null,
      settings: Object.assign({}, settings, { keymap: Object.keys(settings.keymap).length + ' override(s)' }),
      frames
    };
  }

  function message(text) { $('diag-msg').textContent = text; }

  $('note-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('note').value.trim();
    if (!text) return;
    const res = await command({ action: 'note', text });
    message(res.ok ? 'Note added.' : 'Could not add the note (is the tab recording?).');
    if (res.ok) $('note').value = '';
  });

  $('save').addEventListener('click', async () => {
    try {
      const json = JSON.stringify(await buildReport());
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      a.download = 'bmc-report-' + (url ? url.hostname : 'tab') + '-' + stamp + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      message('Report saved (' + Math.round(json.length / 1024) + ' kB).');
    } catch (e) {
      message('Could not build the report: ' + (e && e.message));
    }
  });

  $('copy').addEventListener('click', async () => {
    try {
      const json = JSON.stringify(await buildReport());
      await navigator.clipboard.writeText(json);
      message('Report copied (' + Math.round(json.length / 1024) + ' kB).');
    } catch (e) {
      message('Could not copy the report: ' + (e && e.message));
    }
  });

  $('reload').addEventListener('click', () => {
    if (tab) chrome.tabs.reload(tab.id);
    message('Reloading…');
    setTimeout(refresh, 1500);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.settings) {
      settings = D.mergeSettings(changes.settings.newValue);
      for (const input of document.querySelectorAll('[data-setting]')) input.checked = Boolean(settings[input.dataset.setting]);
      renderDiag(lastStatus);
    }
  });

  await refresh();
  setInterval(refresh, 700);
})();

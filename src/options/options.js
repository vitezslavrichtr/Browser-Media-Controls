/* Browser Media Controls – options page. */
/* global BMC */
(async function () {
  'use strict';

  const D = BMC.defaults;
  const K = BMC.keymap;
  const $ = (id) => document.getElementById(id);

  let settings = D.mergeSettings((await chrome.storage.sync.get('settings')).settings);
  let saveTimer = 0;
  let savedTimer = 0;

  const getPath = (obj, path) => path.split('.').reduce((o, k) => o[k], obj);
  const setPath = (obj, path, v) => {
    const keys = path.split('.');
    const last = keys.pop();
    keys.reduce((o, k) => o[k], obj)[last] = v;
  };

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      settings = D.mergeSettings(settings);
      await chrome.storage.sync.set({ settings });
      renderNumbers();
      $('saved').hidden = false;
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => { $('saved').hidden = true; }, 1200);
    }, 250);
  }

  // ------------------------------------------------------- numbers/booleans

  function renderNumbers() {
    for (const input of document.querySelectorAll('[data-num]')) {
      if (document.activeElement !== input) input.value = getPath(settings, input.dataset.num);
    }
  }
  function renderBooleans() {
    for (const input of document.querySelectorAll('[data-bool]')) input.checked = Boolean(settings[input.dataset.bool]);
  }
  for (const input of document.querySelectorAll('[data-num]')) {
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (!Number.isFinite(v)) return;
      setPath(settings, input.dataset.num, v);
      save();
    });
  }
  for (const input of document.querySelectorAll('[data-bool]')) {
    input.addEventListener('change', () => {
      settings[input.dataset.bool] = input.checked;
      save();
    });
  }

  // ------------------------------------------------------------ shortcuts

  let recording = null;

  function setCombos(actionId, combos) {
    const def = D.ACTIONS.find((a) => a.id === actionId).keys;
    const norm = Array.from(new Set(combos.map(K.normalizeCombo).filter(Boolean)));
    if (JSON.stringify(norm) === JSON.stringify(def)) delete settings.keymap[actionId];
    else settings.keymap[actionId] = norm;
  }

  function renderKeys() {
    const km = D.effectiveKeymap(settings);
    const lookup = K.buildLookup(km);
    const conflicts = new Set(lookup.conflicts.map((c) => c.combo));
    const tbody = $('keys').querySelector('tbody');
    const rows = [];
    let group = null;
    for (const a of D.ACTIONS) {
      if (a.group !== group) {
        group = a.group;
        const tr = document.createElement('tr');
        tr.className = 'group';
        const td = document.createElement('td');
        td.colSpan = 3;
        td.textContent = group;
        tr.appendChild(td);
        rows.push(tr);
      }
      const tr = document.createElement('tr');
      const name = document.createElement('td');
      name.textContent = a.label;
      const keys = document.createElement('td');
      for (const combo of km[a.id]) {
        const n = K.normalizeCombo(combo);
        const chip = document.createElement('span');
        chip.className = 'chip' + (conflicts.has(n) ? ' conflict' : '');
        chip.textContent = K.labelForCombo(n);
        const rm = document.createElement('button');
        rm.textContent = '×';
        rm.title = 'Remove';
        rm.addEventListener('click', () => {
          setCombos(a.id, km[a.id].filter((c) => K.normalizeCombo(c) !== n));
          save();
          renderKeys();
        });
        chip.appendChild(rm);
        keys.appendChild(chip);
      }
      const add = document.createElement('button');
      add.className = 'add';
      add.textContent = '+';
      add.title = 'Add a key';
      add.addEventListener('click', () => startRecording(a.id, add));
      keys.appendChild(add);
      const reset = document.createElement('td');
      if (settings.keymap[a.id]) {
        const b = document.createElement('button');
        b.className = 'reset';
        b.textContent = 'Reset';
        b.addEventListener('click', () => {
          delete settings.keymap[a.id];
          save();
          renderKeys();
        });
        reset.appendChild(b);
      }
      tr.append(name, keys, reset);
      rows.push(tr);
    }
    tbody.replaceChildren(...rows);
    $('conflicts').hidden = !conflicts.size;
    $('conflicts').textContent = conflicts.size
      ? 'Some keys are assigned twice (highlighted); only the first action will run: ' + Array.from(conflicts).map(K.labelForCombo).join(', ')
      : '';
  }

  function startRecording(actionId, button) {
    stopRecording();
    button.classList.add('recording');
    button.textContent = 'Press keys… (Esc cancels)';
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { stopRecording(); renderKeys(); return; }
      const combo = K.comboFromEvent(e);
      if (!combo) return; // only a modifier so far
      stopRecording();
      const km = D.effectiveKeymap(settings);
      // A key can only do one thing: take it away from other actions.
      for (const other of D.ACTIONS) {
        if (other.id !== actionId && km[other.id].some((c) => K.normalizeCombo(c) === combo)) {
          setCombos(other.id, km[other.id].filter((c) => K.normalizeCombo(c) !== combo));
        }
      }
      setCombos(actionId, km[actionId].concat(combo));
      save();
      renderKeys();
    };
    window.addEventListener('keydown', onKey, true);
    recording = { onKey };
  }

  function stopRecording() {
    if (!recording) return;
    window.removeEventListener('keydown', recording.onKey, true);
    recording = null;
  }

  $('reset-keys').addEventListener('click', () => {
    settings.keymap = {};
    save();
    renderKeys();
  });
  $('chrome-shortcuts').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  // -------------------------------------------------------------- blocking

  function parseHosts(text) {
    const valid = [];
    const invalid = [];
    for (let line of text.split(/[\s,]+/)) {
      line = line.trim().toLowerCase();
      if (!line || line.startsWith('#')) continue;
      line = line.replace(/^[a-z]+:\/\//, '').replace(/[/:?#].*$/, '').replace(/^\*\./, '');
      if (D.isValidHost(line)) valid.push(line);
      else invalid.push(line);
    }
    return { valid: Array.from(new Set(valid)), invalid };
  }

  function renderBlocking() {
    $('block-enabled').checked = settings.blocking.enabled;
    $('block-hosts').value = settings.blocking.hosts.join('\n');
  }

  $('block-enabled').addEventListener('change', () => {
    settings.blocking.enabled = $('block-enabled').checked;
    save();
  });
  $('block-hosts').addEventListener('input', () => {
    const { valid, invalid } = parseHosts($('block-hosts').value);
    settings.blocking.hosts = valid;
    $('block-invalid').hidden = !invalid.length;
    $('block-invalid').textContent = invalid.length ? 'Ignored (not a host name): ' + invalid.join(', ') : '';
    save();
  });
  $('block-preset').addEventListener('click', () => {
    settings.blocking.hosts = Array.from(new Set(settings.blocking.hosts.concat(D.TRACKER_PRESET)));
    renderBlocking();
    save();
  });

  // ----------------------------------------------------------------- sites

  function renderSites() {
    const ul = $('sites');
    const items = settings.sites.map((origin) => {
      const li = document.createElement('li');
      li.textContent = origin;
      const b = document.createElement('button');
      b.className = 'secondary';
      b.textContent = 'Remove';
      b.addEventListener('click', async () => {
        try { await chrome.permissions.remove({ origins: [origin + '/*'] }); } catch (e) { /* ignore */ }
        settings.sites = settings.sites.filter((o) => o !== origin);
        save();
        renderSites();
      });
      li.appendChild(b);
      return li;
    });
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = 'No other sites.';
      items.push(li);
    }
    ul.replaceChildren(...items);
  }

  // ------------------------------------------------------------------ data

  $('clear-positions').addEventListener('click', async () => {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith('pos:') || k.startsWith('mk:'));
    if (keys.length) await chrome.storage.local.remove(keys);
    $('data-msg').textContent = 'Removed ' + keys.length + ' saved item(s).';
  });
  $('reset-all').addEventListener('click', async () => {
    if (!confirm('Reset all Browser Media Controls settings to their defaults?')) return;
    await chrome.storage.sync.remove('settings');
    location.reload();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !changes.settings) return;
    const incoming = D.mergeSettings(changes.settings.newValue);
    if (JSON.stringify(incoming) === JSON.stringify(settings)) return;
    settings = incoming;
    renderNumbers();
    renderBooleans();
    renderKeys();
    renderSites();
  });

  renderNumbers();
  renderBooleans();
  renderKeys();
  renderBlocking();
  renderSites();
})();

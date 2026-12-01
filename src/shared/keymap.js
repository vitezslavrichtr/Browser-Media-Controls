/*
 * Browser Media Controls – keyboard combo handling.
 *
 * A combo is "Ctrl+Alt+Shift+Meta+<Key>" (modifiers in that order, only the
 * ones pressed). <Key> is "Key" + letter for A–Z (taken from the typed
 * character, so it follows the user's layout) and KeyboardEvent.code for
 * everything else (physical position, so digits and brackets work on the
 * Czech layout where the number row types ě, š, č, …).
 */
(function (BMC) {
  'use strict';

  const MODIFIER_KEYS = new Set([
    'Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS',
    'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
    'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'
  ]);

  const LABELS = {
    ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
    Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: '\'',
    BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`',
    Space: 'Space', Enter: 'Enter', Escape: 'Esc', Backspace: 'Backspace',
    Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn', IntlBackslash: '\\ (ISO)'
  };

  function keyPart(e) {
    const k = e.key;
    if (k && k.length === 1 && /[a-z]/i.test(k)) return 'Key' + k.toUpperCase();
    return e.code || k || '';
  }

  /** Build the canonical combo string for a keyboard event (null for bare modifiers). */
  function comboFromEvent(e) {
    const key = keyPart(e);
    if (!key || MODIFIER_KEYS.has(key) || MODIFIER_KEYS.has(e.key)) return null;
    const mods = [];
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Meta');
    mods.push(key);
    return mods.join('+');
  }

  /** Normalise a user-entered combo ("shift+arrowleft") to canonical form. */
  function normalizeCombo(str) {
    if (typeof str !== 'string' || !str.trim()) return null;
    const parts = str.split('+').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return null;
    const mods = { Ctrl: false, Alt: false, Shift: false, Meta: false };
    let key = null;
    for (const p of parts) {
      const lower = p.toLowerCase();
      if (lower === 'ctrl' || lower === 'control') mods.Ctrl = true;
      else if (lower === 'alt') mods.Alt = true;
      else if (lower === 'shift') mods.Shift = true;
      else if (lower === 'meta' || lower === 'cmd' || lower === 'win') mods.Meta = true;
      else key = p;
    }
    if (!key) return null;
    if (/^[a-z]$/i.test(key)) key = 'Key' + key.toUpperCase();
    else if (/^key[a-z]$/i.test(key)) key = 'Key' + key.slice(3).toUpperCase();
    else if (/^[0-9]$/.test(key)) key = 'Digit' + key;
    else key = key[0].toUpperCase() + key.slice(1);
    return ['Ctrl', 'Alt', 'Shift', 'Meta'].filter((m) => mods[m]).concat(key).join('+');
  }

  /**
   * Map combo -> action id. Later duplicates are reported in `conflicts`
   * and ignored (first binding wins).
   */
  function buildLookup(keymap) {
    const map = new Map();
    const conflicts = [];
    for (const action of Object.keys(keymap)) {
      for (const raw of keymap[action] || []) {
        const combo = normalizeCombo(raw);
        if (!combo) continue;
        if (map.has(combo) && map.get(combo) !== action) {
          conflicts.push({ combo, actions: [map.get(combo), action] });
          continue;
        }
        map.set(combo, action);
      }
    }
    map.conflicts = conflicts;
    return map;
  }

  /** Human readable label: "Shift+ArrowLeft" -> "Shift + ←". */
  function labelForCombo(combo) {
    if (!combo) return '';
    return combo.split('+').map((p) => {
      if (LABELS[p]) return LABELS[p];
      if (/^Key[A-Z]$/.test(p)) return p.slice(3);
      if (/^Digit\d$/.test(p)) return p.slice(5);
      if (/^Numpad/.test(p)) return 'Num ' + p.slice(6);
      return p;
    }).join(' + ');
  }

  BMC.keymap = { comboFromEvent, normalizeCombo, buildLookup, labelForCombo };
})(globalThis.BMC = globalThis.BMC || {});

/*
 * Browser Media Controls – service worker.
 *
 * Keeps browser state in line with the settings:
 *  - registers the isolated content scripts for user-added sites,
 *  - registers the MAIN-world diagnostics hooks only while diagnostics are on
 *    (so normal browsing never pays for them),
 *  - maintains the opt-in declarativeNetRequest blocking rules,
 *  - routes global keyboard commands (chrome://extensions/shortcuts).
 * It holds no state of its own and does no work while idle.
 */
/* global importScripts */
importScripts('../shared/defaults.js', '../shared/tab-bridge.js');

const D = self.BMC.defaults;
const B = self.BMC.bridge;

let queue = Promise.resolve();
function enqueue(fn) {
  queue = queue.catch(() => {}).then(fn).catch((e) => console.warn('[BMC]', e));
  return queue;
}

async function loadSettings() {
  const r = await chrome.storage.sync.get('settings');
  return D.mergeSettings(r.settings);
}

async function saveSettings(s) {
  await chrome.storage.sync.set({ settings: s });
}

async function grantedSites(sites) {
  const out = [];
  for (const origin of sites) {
    try {
      if (await chrome.permissions.contains({ origins: [origin + '/*'] })) out.push(origin);
    } catch (e) { /* invalid origin */ }
  }
  return out;
}

function sameJson(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

async function syncContentScripts(s) {
  const granted = await grantedSites(s.sites);
  const want = [];
  if (granted.length) {
    want.push({
      id: 'bmc-user-sites',
      matches: granted.map((o) => o + '/*'),
      js: D.CONTENT_JS,
      runAt: 'document_start',
      allFrames: true,
      persistAcrossSessions: true
    });
  }
  if (s.diagnostics) {
    want.push({
      id: 'bmc-diag-main',
      matches: D.matchesFor(s, granted),
      js: D.MAIN_DIAG_JS,
      runAt: 'document_start',
      allFrames: true,
      world: 'MAIN',
      persistAcrossSessions: true
    });
  }
  const existing = (await chrome.scripting.getRegisteredContentScripts()).filter((x) => x.id.startsWith('bmc-'));
  const norm = (list) => list.map((x) => ({ id: x.id, matches: x.matches, js: x.js, world: x.world || 'ISOLATED' }))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (sameJson(norm(existing), norm(want))) return;
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: existing.map((x) => x.id) });
  if (want.length) await chrome.scripting.registerContentScripts(want);
}

async function syncBlocking(s) {
  const hosts = s.blocking.enabled ? s.blocking.hosts.filter(D.isValidHost) : [];
  const initiatorDomains = D.initiatorDomainsFor(s);
  const addRules = hosts.map((host, i) => ({
    id: i + 1,
    priority: 1,
    action: { type: 'block' },
    condition: { requestDomains: [host], initiatorDomains, excludedResourceTypes: ['main_frame'] }
  }));
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const norm = (rules) => rules.map((r) => ({ id: r.id, d: r.condition.requestDomains, i: r.condition.initiatorDomains }));
  if (!sameJson(norm(existing), norm(addRules))) {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id), addRules });
  }
  try {
    await chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: hosts.length > 0 });
  } catch (e) { /* older Chrome */ }
}

async function syncAll() {
  const s = await loadSettings();
  await syncContentScripts(s);
  await syncBlocking(s);
}

/** Keep at most 400 remembered positions (oldest dropped). */
async function prunePositions() {
  const all = await chrome.storage.local.get(null);
  const positions = Object.entries(all)
    .filter(([k]) => k.startsWith('pos:'))
    .sort((a, b) => ((b[1] && b[1].at) || 0) - ((a[1] && a[1].at) || 0));
  const drop = positions.slice(400).map(([k]) => k);
  if (drop.length) await chrome.storage.local.remove(drop);
}

function originsFrom(perms) {
  return (perms.origins || [])
    .map((p) => p.replace(/\/\*$/, ''))
    .filter((o) => D.isValidOrigin(o));
}

chrome.runtime.onInstalled.addListener(() => enqueue(syncAll));
chrome.runtime.onStartup.addListener(() => {
  enqueue(syncAll);
  prunePositions().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.settings) enqueue(syncAll);
});

// Host access granted from the popup ("Enable on this site") or from Chrome's
// own site-access menu: remember the site. The popup can close while the
// permission prompt is open, so this is done here rather than in the popup.
chrome.permissions.onAdded.addListener((perms) => enqueue(async () => {
  const origins = originsFrom(perms);
  if (!origins.length) return;
  const s = await loadSettings();
  const sites = Array.from(new Set(s.sites.concat(origins)));
  if (sites.length !== s.sites.length) await saveSettings(Object.assign(s, { sites }));
  else await syncAll();
}));

chrome.permissions.onRemoved.addListener((perms) => enqueue(async () => {
  const origins = originsFrom(perms);
  const s = await loadSettings();
  const sites = s.sites.filter((o) => !origins.includes(o));
  if (sites.length !== s.sites.length) await saveSettings(Object.assign(s, { sites }));
  else await syncAll();
}));

chrome.commands.onCommand.addListener((command, tab) => {
  (async () => {
    const t = tab && tab.id != null ? tab : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (t && t.id != null) await B.runCommand(t.id, { action: command });
  })().catch(() => {});
});

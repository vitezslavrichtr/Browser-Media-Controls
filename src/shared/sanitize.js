/*
 * Browser Media Controls – URL sanitising for diagnostics reports.
 *
 * Reports must never contain tokens, session ids or query strings. URLs are
 * reduced to host + path, and path segments that look like ids/tokens are
 * replaced with placeholders. This also groups e.g. media segment requests
 * ("seg-1234.m4s", "seg-1235.m4s") under one key ("seg-{n}.m4s").
 */
(function (BMC) {
  'use strict';

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function sanitizeSegment(seg) {
    if (!seg) return seg;
    let decoded = seg;
    try { decoded = decodeURIComponent(seg); } catch (e) { /* keep raw */ }
    const m = /^(.*?)(\.[a-z][a-z0-9]{1,4})?$/i.exec(decoded);
    let name = m[1];
    const ext = m[2] || '';
    if (/^\d+$/.test(name)) return (name.length >= 3 ? '{n}' : name) + ext;
    if (UUID_RE.test(name)) return '{uuid}' + ext;
    if (/^[0-9a-f]{16,}$/i.test(name)) return '{hex}' + ext;
    if (name.length >= 24 && /^[A-Za-z0-9_\-+=~%.]+$/.test(name) && /\d/.test(name)) return '{tok}' + ext;
    name = name.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '{uuid}');
    name = name.replace(/\d{3,}/g, '{n}');
    if (name.length > 48) name = name.slice(0, 48) + '…';
    return name + ext;
  }

  function sanitizePath(pathname) {
    if (typeof pathname !== 'string') return '';
    const parts = pathname.split('/');
    if (parts.length > 12) parts.splice(12, parts.length - 12, '…');
    return parts.map(sanitizeSegment).join('/');
  }

  /**
   * @param {string} url absolute or relative URL
   * @param {string=} base base URL for relative input
   * @returns {{host:string, path:string, key:string, ext:string, scheme:string}}
   */
  function sanitizeUrl(url, base) {
    try {
      const u = new URL(url, base);
      if (u.protocol === 'blob:' || u.protocol === 'data:') {
        return { host: '', path: u.protocol, key: u.protocol, ext: '', scheme: u.protocol.slice(0, -1) };
      }
      const path = sanitizePath(u.pathname);
      const extMatch = /\.([a-z][a-z0-9]{1,4})$/i.exec(u.pathname);
      return {
        host: u.host,
        path,
        key: u.host + path,
        ext: extMatch ? extMatch[1].toLowerCase() : '',
        scheme: u.protocol.slice(0, -1)
      };
    } catch (e) {
      return { host: '', path: '{invalid}', key: '{invalid}', ext: '', scheme: '' };
    }
  }

  /** Short, privacy-safe description of an element: "div#player.vjs-tech". */
  function describeElement(el) {
    if (!el || typeof el !== 'object' || !el.tagName) return String(el && el.nodeName || '');
    let out = el.tagName.toLowerCase();
    if (el.id) out += '#' + sanitizeSegment(String(el.id)).slice(0, 32);
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3) : [];
    for (const c of cls) if (c) out += '.' + sanitizeSegment(c).slice(0, 32);
    return out;
  }

  BMC.sanitize = { sanitizeUrl, sanitizePath, sanitizeSegment, describeElement };
})(globalThis.BMC = globalThis.BMC || {});

/*
 * Browser Media Controls – streaming manifest summaries (DASH MPD / HLS m3u8).
 *
 * Used by the diagnostics hooks to describe how the player's stream is built:
 * live vs. static, segment duration, DVR window, manifest refresh period, DRM.
 * Only structural facts are extracted; URLs, tokens and ids are never kept.
 * Regex based on purpose: it must run in Node (unit tests) and must not build
 * a DOM for every manifest refresh on the page.
 */
(function (BMC) {
  'use strict';

  const DRM_IDS = {
    'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed': 'widevine',
    '9a04f079-9840-4286-ab92-e65be0885f95': 'playready',
    '94ce86fb-07ff-4f43-adb8-93d2fa968ca2': 'fairplay',
    'e2719d58-a985-b3c9-781a-b030af78d30e': 'clearkey',
    '1077efec-c0b2-4d02-ace3-3c1e52e2fb4b': 'w3c-common'
  };

  /** "PT1H2M3.5S" / "P1DT2H" -> seconds (null if not parseable). */
  function parseIsoDuration(str) {
    if (typeof str !== 'string') return null;
    const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(str.trim());
    if (!m) return null;
    return (parseFloat(m[1] || 0) * 86400) + (parseFloat(m[2] || 0) * 3600) +
      (parseFloat(m[3] || 0) * 60) + parseFloat(m[4] || 0);
  }

  function attr(tag, name) {
    const m = new RegExp('\\s' + name + '\\s*=\\s*"([^"]*)"').exec(tag);
    return m ? m[1] : null;
  }

  function stats(values) {
    const a = values.filter(Number.isFinite).sort((x, y) => x - y);
    if (!a.length) return null;
    const sum = a.reduce((s, v) => s + v, 0);
    const r = (v) => Math.round(v * 1000) / 1000;
    return { count: a.length, min: r(a[0]), max: r(a[a.length - 1]), median: r(a[a.length >> 1]), total: r(sum) };
  }

  function uniq(arr) { return Array.from(new Set(arr)); }

  function summarizeDash(text) {
    const mpdTag = (/<(?:\w+:)?MPD\b[^>]*>/.exec(text) || [''])[0];
    const out = {
      format: 'dash',
      type: attr(mpdTag, 'type') || 'static',
      profiles: attr(mpdTag, 'profiles'),
      mediaPresentationDuration: parseIsoDuration(attr(mpdTag, 'mediaPresentationDuration')),
      minimumUpdatePeriod: parseIsoDuration(attr(mpdTag, 'minimumUpdatePeriod')),
      timeShiftBufferDepth: parseIsoDuration(attr(mpdTag, 'timeShiftBufferDepth')),
      suggestedPresentationDelay: parseIsoDuration(attr(mpdTag, 'suggestedPresentationDelay')),
      minBufferTime: parseIsoDuration(attr(mpdTag, 'minBufferTime')),
      maxSegmentDuration: parseIsoDuration(attr(mpdTag, 'maxSegmentDuration')),
      availabilityStartTime: attr(mpdTag, 'availabilityStartTime'),
      periods: (text.match(/<(?:\w+:)?Period\b/g) || []).length,
      adaptationSets: [],
      representations: 0,
      segmentDurations: null,
      segmentTimeline: false,
      segmentBase: /<(?:\w+:)?SegmentBase\b/.test(text),
      segmentList: /<(?:\w+:)?SegmentList\b/.test(text),
      drm: [],
      utcTiming: uniq((text.match(/<(?:\w+:)?UTCTiming\b[^>]*>/g) || []).map((t) => attr(t, 'schemeIdUri'))),
      hasLocation: /<(?:\w+:)?Location\b/.test(text),
      bandwidth: null,
      heights: []
    };

    const asTags = text.match(/<(?:\w+:)?AdaptationSet\b[^>]*>/g) || [];
    for (const t of asTags) {
      out.adaptationSets.push(attr(t, 'contentType') || attr(t, 'mimeType') || '?');
    }

    const repTags = text.match(/<(?:\w+:)?Representation\b[^>]*>/g) || [];
    out.representations = repTags.length;
    const bws = repTags.map((t) => parseInt(attr(t, 'bandwidth'), 10)).filter(Number.isFinite);
    if (bws.length) out.bandwidth = { min: Math.min(...bws), max: Math.max(...bws) };
    out.heights = uniq(repTags.map((t) => parseInt(attr(t, 'height'), 10)).filter(Number.isFinite)).sort((a, b) => a - b);

    const durations = [];
    const tplRe = /<(?:\w+:)?SegmentTemplate\b([^>]*?)(\/>|>([\s\S]*?)<\/(?:\w+:)?SegmentTemplate>)/g;
    let m;
    while ((m = tplRe.exec(text))) {
      const tag = '<x ' + m[1] + '>';
      const timescale = parseFloat(attr(tag, 'timescale') || '1');
      const d = parseFloat(attr(tag, 'duration'));
      if (Number.isFinite(d)) durations.push(d / timescale);
      const body = m[3] || '';
      if (/<(?:\w+:)?SegmentTimeline\b/.test(body)) {
        out.segmentTimeline = true;
        const sRe = /<(?:\w+:)?S\b([^>]*)\/?>/g;
        let s;
        while ((s = sRe.exec(body))) {
          const st = '<x ' + s[1] + '>';
          const sd = parseFloat(attr(st, 'd'));
          const r = parseInt(attr(st, 'r') || '0', 10);
          if (!Number.isFinite(sd)) continue;
          const reps = Math.min(r >= 0 ? r + 1 : 1, 1000);
          for (let i = 0; i < reps; i++) durations.push(sd / timescale);
        }
      }
    }
    out.segmentDurations = stats(durations);

    const cpTags = text.match(/<(?:\w+:)?ContentProtection\b[^>]*>/g) || [];
    out.drm = uniq(cpTags.map((t) => {
      const scheme = (attr(t, 'schemeIdUri') || '').toLowerCase().replace(/^urn:uuid:/, '');
      return DRM_IDS[scheme] || (scheme.startsWith('urn:mpeg:dash:mp4protection') ? 'cenc' : scheme || '?');
    }));
    out.adaptationSets = uniq(out.adaptationSets);
    return out;
  }

  function summarizeHls(text) {
    const lines = text.split(/\r?\n/);
    const tagValue = (name) => {
      const line = lines.find((l) => l.startsWith(name));
      return line == null ? null : line.slice(name.length).replace(/^:/, '');
    };
    if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
      const variants = lines.filter((l) => l.startsWith('#EXT-X-STREAM-INF'));
      const bws = variants.map((l) => parseInt((/BANDWIDTH=(\d+)/.exec(l) || [])[1], 10)).filter(Number.isFinite);
      const heights = variants.map((l) => parseInt((/RESOLUTION=\d+x(\d+)/.exec(l) || [])[1], 10)).filter(Number.isFinite);
      return {
        format: 'hls',
        kind: 'master',
        variants: variants.length,
        bandwidth: bws.length ? { min: Math.min(...bws), max: Math.max(...bws) } : null,
        heights: uniq(heights).sort((a, b) => a - b),
        media: lines.filter((l) => l.startsWith('#EXT-X-MEDIA:')).length,
        sessionKey: lines.some((l) => l.startsWith('#EXT-X-SESSION-KEY'))
      };
    }
    const extinf = lines.filter((l) => l.startsWith('#EXTINF:')).map((l) => parseFloat(l.slice(8)));
    const keyLine = tagValue('#EXT-X-KEY');
    return {
      format: 'hls',
      kind: 'media',
      targetDuration: parseFloat(tagValue('#EXT-X-TARGETDURATION')) || null,
      playlistType: tagValue('#EXT-X-PLAYLIST-TYPE'),
      endList: lines.some((l) => l.startsWith('#EXT-X-ENDLIST')),
      mediaSequence: parseInt(tagValue('#EXT-X-MEDIA-SEQUENCE'), 10) || 0,
      segmentDurations: stats(extinf),
      programDateTime: lines.some((l) => l.startsWith('#EXT-X-PROGRAM-DATE-TIME')),
      discontinuities: lines.filter((l) => l.startsWith('#EXT-X-DISCONTINUITY')).length,
      fmp4: lines.some((l) => l.startsWith('#EXT-X-MAP')),
      encryption: keyLine ? ((/METHOD=([A-Z0-9-]+)/.exec(keyLine) || [])[1] || '?') : null,
      lowLatency: lines.some((l) => l.startsWith('#EXT-X-PART')),
      serverControl: tagValue('#EXT-X-SERVER-CONTROL')
    };
  }

  /** Detect the manifest type from URL/content type/body. */
  function detectManifest(url, contentType, text) {
    const ct = (contentType || '').toLowerCase();
    const u = (url || '').toLowerCase().split('?')[0];
    if (ct.includes('dash+xml') || u.endsWith('.mpd')) return 'dash';
    if (ct.includes('mpegurl') || u.endsWith('.m3u8')) return 'hls';
    if (typeof text === 'string') {
      const head = text.slice(0, 512);
      if (head.startsWith('#EXTM3U')) return 'hls';
      if (/<(?:\w+:)?MPD\b/.test(head)) return 'dash';
    }
    return null;
  }

  function summarizeManifest(text, kind) {
    if (typeof text !== 'string' || !text) return null;
    const k = kind || detectManifest('', '', text);
    if (k === 'dash') return summarizeDash(text);
    if (k === 'hls') return summarizeHls(text);
    return null;
  }

  BMC.manifest = { parseIsoDuration, summarizeDash, summarizeHls, summarizeManifest, detectManifest };
})(globalThis.BMC = globalThis.BMC || {});

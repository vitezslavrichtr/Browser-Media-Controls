'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { manifest: M } = require('./load');

const DASH_LIVE = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" profiles="urn:mpeg:dash:profile:isoff-live:2011"
  availabilityStartTime="1970-01-01T00:00:00Z" minimumUpdatePeriod="PT60S" timeShiftBufferDepth="PT2H"
  suggestedPresentationDelay="PT12S" minBufferTime="PT4S">
  <Period id="1" start="PT0S">
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>
      <SegmentTemplate timescale="90000" media="v-$Time$.m4s" initialization="v-init.mp4">
        <SegmentTimeline><S t="0" d="540000" r="2"/><S d="270000"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation id="v1" bandwidth="1500000" width="960" height="540"/>
      <Representation id="v2" bandwidth="5000000" width="1920" height="1080"/>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4">
      <SegmentTemplate timescale="48000" duration="288000" media="a-$Number$.m4s"/>
      <Representation id="a1" bandwidth="128000"/>
    </AdaptationSet>
  </Period>
  <UTCTiming schemeIdUri="urn:mpeg:dash:utc:http-xsdate:2014" value="https://time.example/"/>
</MPD>`;

test('parseIsoDuration', () => {
  assert.equal(M.parseIsoDuration('PT1H2M3.5S'), 3723.5);
  assert.equal(M.parseIsoDuration('PT60S'), 60);
  assert.equal(M.parseIsoDuration('P1DT2H'), 93600);
  assert.equal(M.parseIsoDuration('nope'), null);
  assert.equal(M.parseIsoDuration(null), null);
});

test('summarizeDash live with SegmentTimeline', () => {
  const s = M.summarizeDash(DASH_LIVE);
  assert.equal(s.type, 'dynamic');
  assert.equal(s.minimumUpdatePeriod, 60);
  assert.equal(s.timeShiftBufferDepth, 7200);
  assert.equal(s.suggestedPresentationDelay, 12);
  assert.equal(s.periods, 1);
  assert.deepEqual(s.adaptationSets, ['video', 'audio']);
  assert.equal(s.representations, 3);
  assert.equal(s.segmentTimeline, true);
  // 3 x 6 s + 1 x 3 s (video) + 1 x 6 s (audio template duration)
  assert.equal(s.segmentDurations.count, 5);
  assert.equal(s.segmentDurations.max, 6);
  assert.equal(s.segmentDurations.min, 3);
  assert.deepEqual(s.drm.sort(), ['cenc', 'widevine']);
  assert.deepEqual(s.heights, [540, 1080]);
  assert.deepEqual(s.bandwidth, { min: 128000, max: 5000000 });
  assert.deepEqual(s.utcTiming, ['urn:mpeg:dash:utc:http-xsdate:2014']);
});

test('summarizeDash static with prefixed tags', () => {
  const s = M.summarizeDash('<mpd:MPD type="static" mediaPresentationDuration="PT1H"><mpd:Period/><mpd:SegmentTemplate timescale="1000" duration="60000"/></mpd:MPD>');
  assert.equal(s.type, 'static');
  assert.equal(s.mediaPresentationDuration, 3600);
  assert.equal(s.segmentDurations.median, 60);
});

test('summarizeHls master and media playlists', () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nhi.m3u8\n';
  const m = M.summarizeHls(master);
  assert.equal(m.kind, 'master');
  assert.equal(m.variants, 2);
  assert.deepEqual(m.heights, [360, 1080]);

  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:60\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-PROGRAM-DATE-TIME:2026-01-01T20:00:00Z\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="x"\n#EXTINF:60.0,\na.ts\n#EXTINF:60.0,\nb.ts\n#EXTINF:12.5,\nc.ts\n#EXT-X-ENDLIST\n';
  const p = M.summarizeHls(media);
  assert.equal(p.kind, 'media');
  assert.equal(p.targetDuration, 60);
  assert.equal(p.mediaSequence, 100);
  assert.equal(p.endList, true);
  assert.equal(p.programDateTime, true);
  assert.equal(p.encryption, 'SAMPLE-AES');
  assert.deepEqual(p.segmentDurations, { count: 3, min: 12.5, max: 60, median: 60, total: 132.5 });
});

test('detectManifest and summarizeManifest', () => {
  assert.equal(M.detectManifest('https://x/a.mpd?t=1', '', ''), 'dash');
  assert.equal(M.detectManifest('https://x/a', 'application/vnd.apple.mpegurl', ''), 'hls');
  assert.equal(M.detectManifest('https://x/a', '', '#EXTM3U\n'), 'hls');
  assert.equal(M.detectManifest('https://x/a', 'application/json', '{}'), null);
  assert.equal(M.summarizeManifest(DASH_LIVE).format, 'dash');
  assert.equal(M.summarizeManifest('hello'), null);
});

'use strict';
// Generates test media with ffmpeg into tests/fixtures/media (git-ignored):
//  - progressive.webm : 180 s VP9 + Opus, 1 s GOP (for plain <video src>)
//  - dash/            : 60 s VP9 fragmented MP4, 4 s segments + manifest.mpd (for the MSE player)
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const out = path.join(__dirname, 'media');
const dash = path.join(out, 'dash');

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
}

function ensure() {
  fs.mkdirSync(dash, { recursive: true });
  const prog = path.join(out, 'progressive.webm');
  if (!fs.existsSync(prog)) {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=426x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', '180', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '200k', '-g', '25', '-keyint_min', '25',
      '-c:a', 'libopus', '-b:a', '48k', prog]);
  }
  if (!fs.existsSync(path.join(dash, 'manifest.mpd'))) {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=426x240:rate=25', '-t', '60', '-an',
      '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '200k', '-g', '25', '-keyint_min', '25',
      '-f', 'dash', '-seg_duration', '4', '-use_template', '1', '-use_timeline', '0',
      '-init_seg_name', 'init.mp4', '-media_seg_name', 'seg-$Number%05d$.m4s', '-dash_segment_type', 'mp4',
      path.join(dash, 'manifest.mpd')]);
  }
  return { progressive: prog, dash };
}

if (require.main === module) {
  const r = ensure();
  console.log('media ready:', r);
  console.log(fs.readdirSync(dash).slice(0, 6).join(' '), '...');
}
module.exports = { ensure };

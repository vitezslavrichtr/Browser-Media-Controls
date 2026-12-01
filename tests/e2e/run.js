'use strict';
// Runs the E2E suite sequentially (one shared browser).
const { spawnSync } = require('child_process');
const path = require('path');
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', path.join(__dirname, 'extension.test.js')], { stdio: 'inherit' });
process.exit(r.status == null ? 1 : r.status);

'use strict';
// Parses every extension script (classic scripts, not modules) to catch syntax errors.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) files.push(p);
  }
})(path.join(root, 'src'));

let failed = 0;
for (const f of files) {
  try {
    new vm.Script(fs.readFileSync(f, 'utf8'), { filename: f });
  } catch (e) {
    failed++;
    console.error(path.relative(root, f) + ': ' + e.message);
  }
}
JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
console.log(failed ? failed + ' file(s) with syntax errors' : files.length + ' files OK, manifest.json OK');
process.exit(failed ? 1 : 0);

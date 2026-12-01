'use strict';
// Loads the extension's classic shared scripts into Node's global BMC namespace.
const path = require('path');
const root = path.join(__dirname, '..', '..');
for (const f of ['defaults', 'time', 'keymap', 'sanitize', 'manifest-summary']) {
  require(path.join(root, 'src', 'shared', f + '.js'));
}
module.exports = globalThis.BMC;

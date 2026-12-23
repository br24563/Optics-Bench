// Loads the browser scripts, which assign to `window`, into a fresh vm context.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sandbox = {};
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const file of ['optics.js', 'scene.js']) {
  const full = path.join(__dirname, '..', 'src', file);
  vm.runInContext(fs.readFileSync(full, 'utf8'), sandbox, { filename: file });
}

module.exports = { Optics: sandbox.Optics, Scene: sandbox.Scene };

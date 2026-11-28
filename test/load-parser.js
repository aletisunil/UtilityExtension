/* Loads the blocklist parser out of the service-worker module it ships in, so
   the online check exercises the extension's own parsing and not a copy. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const self = {};
const context = { self, chrome: undefined, fetch, AbortController, setTimeout, clearTimeout, console };
vm.createContext(context);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'features', 'x-blocklist', 'background.js'), 'utf8'),
  context
);
module.exports = { parseList: self.UEXBlocklist.parseList };

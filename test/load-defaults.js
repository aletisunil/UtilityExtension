/* Loads lib/defaults.js, which is a classic script, into node. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const context = { self: {} };
vm.createContext(context);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'lib', 'defaults.js'), 'utf8'),
  context
);
module.exports = context.self.UE_DEFAULTS;

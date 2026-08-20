/* Loads the extension's plain scripts into a sandbox, the same way Chrome
   loads them into a service worker or a content script: shared global, no
   module system. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

function loadInto(sandbox, files) {
  const context = vm.createContext(sandbox);
  files.forEach(function (file) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  });
  return sandbox;
}

// A chrome.storage stand-in backed by a plain object, with working
// onChanged notification.
function fakeChrome(initial) {
  const areas = { sync: Object.assign({}, initial), local: {} };
  const listeners = [];

  function makeArea(name) {
    return {
      get(keys) {
        const wanted = typeof keys === 'string' ? [keys] : (Array.isArray(keys) ? keys : Object.keys(keys || {}));
        const out = {};
        wanted.forEach(function (k) { if (k in areas[name]) out[k] = areas[name][k]; });
        return Promise.resolve(out);
      },
      set(items) {
        const changes = {};
        Object.keys(items).forEach(function (k) {
          changes[k] = { oldValue: areas[name][k], newValue: items[k] };
          areas[name][k] = items[k];
        });
        listeners.forEach(function (fn) { fn(changes, name); });
        return Promise.resolve();
      },
      remove(key) {
        const changes = {};
        changes[key] = { oldValue: areas[name][key], newValue: undefined };
        delete areas[name][key];
        listeners.forEach(function (fn) { fn(changes, name); });
        return Promise.resolve();
      }
    };
  }

  return {
    _areas: areas,
    storage: {
      sync: makeArea('sync'),
      local: makeArea('local'),
      onChanged: { addListener: (fn) => listeners.push(fn), removeListener: () => {} }
    },
    runtime: { onMessage: { addListener: () => {} } }
  };
}

// Tiny assertion harness so the tests stay dependency-free apart from jsdom.
function suite(name) {
  let failed = 0;
  const api = {
    is(actual, expected, label) {
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      if (!ok) failed++;
      console.log((ok ? 'ok   ' : 'FAIL ') + label +
        (ok ? '' : '\n       expected ' + JSON.stringify(expected) + '\n       got      ' + JSON.stringify(actual)));
    },
    done() {
      console.log(failed === 0 ? '\n' + name + ': all passed' : '\n' + name + ': ' + failed + ' failed');
      process.exitCode = failed === 0 ? 0 : 1;
    }
  };
  return api;
}

module.exports = { loadInto, fakeChrome, suite, ROOT };

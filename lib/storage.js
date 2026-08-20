/* Settings access + live change notification. Classic script.
   Requires lib/defaults.js to have run first. */
(function (root) {
  'use strict';

  var DEFAULTS = root.UE_DEFAULTS;

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  // Fill in anything the stored value is missing, recursively, so settings
  // added in a later version appear without a migration step.
  function withDefaults(stored, defaults) {
    if (!isPlainObject(defaults)) return stored === undefined ? defaults : stored;
    var out = {};
    Object.keys(defaults).forEach(function (key) {
      out[key] = withDefaults(stored ? stored[key] : undefined, defaults[key]);
    });
    if (isPlainObject(stored)) {
      Object.keys(stored).forEach(function (key) {
        if (!(key in out)) out[key] = stored[key];
      });
    }
    return out;
  }

  function get(ns) {
    return chrome.storage.sync.get(ns).then(function (res) {
      return withDefaults(res[ns], DEFAULTS[ns]);
    });
  }

  function getAll() {
    return chrome.storage.sync.get(root.UE_NAMESPACES).then(function (res) {
      var out = {};
      root.UE_NAMESPACES.forEach(function (ns) {
        out[ns] = withDefaults(res[ns], DEFAULTS[ns]);
      });
      return out;
    });
  }

  function set(ns, patch) {
    return get(ns).then(function (current) {
      var next = Object.assign({}, current, patch);
      var write = {};
      write[ns] = next;
      return chrome.storage.sync.set(write).then(function () { return next; });
    });
  }

  // Fires with the merged namespace value whenever it changes anywhere.
  function subscribe(ns, cb) {
    function listener(changes, area) {
      if (area !== 'sync' || !changes[ns]) return;
      cb(withDefaults(changes[ns].newValue, DEFAULTS[ns]));
    }
    chrome.storage.onChanged.addListener(listener);
    return function () { chrome.storage.onChanged.removeListener(listener); };
  }

  /* Settings written by a feature that has since been removed. Nothing reads
     them again, but they keep occupying the sync quota and show up in an
     export, so they are cleared on install and on update. The namespace list
     is the whole of what this extension writes to sync, so anything else in
     there is a leftover. Resolves with the namespaces it dropped. */
  function pruneRemovedNamespaces() {
    return chrome.storage.sync.get(null).then(function (all) {
      var stale = Object.keys(all).filter(function (key) {
        return root.UE_NAMESPACES.indexOf(key) === -1;
      });
      if (!stale.length) return [];
      return chrome.storage.sync.remove(stale).then(function () { return stale; });
    });
  }

  // CleanTab wallpaper: too large for sync, kept in local under its own key.
  var WALLPAPER_KEY = 'cleantab.backgroundImage';

  function getWallpaper() {
    return chrome.storage.local.get(WALLPAPER_KEY).then(function (res) {
      return res[WALLPAPER_KEY] || null;
    });
  }

  function setWallpaper(dataUrl) {
    var write = {};
    write[WALLPAPER_KEY] = dataUrl;
    return chrome.storage.local.set(write);
  }

  function clearWallpaper() {
    return chrome.storage.local.remove(WALLPAPER_KEY);
  }

  root.UEStore = {
    DEFAULTS: DEFAULTS,
    withDefaults: withDefaults,
    get: get,
    getAll: getAll,
    set: set,
    subscribe: subscribe,
    pruneRemovedNamespaces: pruneRemovedNamespaces,
    WALLPAPER_KEY: WALLPAPER_KEY,
    getWallpaper: getWallpaper,
    setWallpaper: setWallpaper,
    clearWallpaper: clearWallpaper
  };
})(typeof self !== 'undefined' ? self : this);

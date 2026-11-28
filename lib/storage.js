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

  /* A rolling record of what a feature hid. Not a setting, so it lives in
     storage.local: sync has a small per-item quota and a list like this is
     device-local by nature. Newest first, capped, and deduped by permalink so
     the same post seen in two tabs is still one row.

     Two features keep one of these - the ad hider and the blocklist - and the
     settings page renders both the same way, so the shape is defined once. */
  var LOG_MAX = 200;

  function makeLog(key, max) {
    var cap = max || LOG_MAX;

    function get() {
      return chrome.storage.local.get(key).then(function (res) {
        return res[key] || [];
      });
    }

    /* Entries arrive oldest-first, the order the posts were hidden in. Called
       from the service worker only, which serialises the read-modify-write
       that several X tabs would otherwise race on. */
    function append(entries) {
      if (!entries || !entries.length) return Promise.resolve([]);
      return get().then(function (log) {
        var merged = entries.slice().reverse().concat(log);
        var seen = Object.create(null);
        var next = [];
        for (var i = 0; i < merged.length && next.length < cap; i++) {
          var id = merged[i].permalink;
          // Posts with no permalink - some promoted units have none - can only
          // be told apart by when they were seen, so they are all kept.
          if (id) {
            if (seen[id]) continue;
            seen[id] = true;
          }
          next.push(merged[i]);
        }
        var write = {};
        write[key] = next;
        return chrome.storage.local.set(write).then(function () { return next; });
      });
    }

    function clear() { return chrome.storage.local.remove(key); }

    // Fires with the whole list whenever it grows or is cleared.
    function subscribe(cb) {
      function listener(changes, area) {
        if (area !== 'local' || !changes[key]) return;
        cb(changes[key].newValue || []);
      }
      chrome.storage.onChanged.addListener(listener);
      return function () { chrome.storage.onChanged.removeListener(listener); };
    }

    return { key: key, max: cap, get: get, append: append, clear: clear, subscribe: subscribe };
  }

  var logs = {
    xAds: makeLog('xAds.log'),
    xBlocklist: makeLog('xBlocklist.log')
  };

  /* The fetched blocklist. Thousands of handles, refreshed on a timer and
     rebuilt from the sources rather than edited, so it is a cache and not a
     setting: storage.local, and never synced.

     Shape: { handles: [lowercase, no @], sources: [{ url, count, at, error }],
     at: when the whole thing was last rebuilt }. */
  var BLOCKLIST_KEY = 'xBlocklist.cache';

  var EMPTY_BLOCKLIST = { handles: [], sources: [], at: 0 };

  function getBlocklist() {
    return chrome.storage.local.get(BLOCKLIST_KEY).then(function (res) {
      return res[BLOCKLIST_KEY] || EMPTY_BLOCKLIST;
    });
  }

  function setBlocklist(cache) {
    var write = {};
    write[BLOCKLIST_KEY] = cache;
    return chrome.storage.local.set(write).then(function () { return cache; });
  }

  function subscribeBlocklist(cb) {
    function listener(changes, area) {
      if (area !== 'local' || !changes[BLOCKLIST_KEY]) return;
      cb(changes[BLOCKLIST_KEY].newValue || EMPTY_BLOCKLIST);
    }
    chrome.storage.onChanged.addListener(listener);
    return function () { chrome.storage.onChanged.removeListener(listener); };
  }

  root.UEStore = {
    DEFAULTS: DEFAULTS,
    withDefaults: withDefaults,
    get: get,
    getAll: getAll,
    set: set,
    subscribe: subscribe,
    pruneRemovedNamespaces: pruneRemovedNamespaces,
    logs: logs,
    BLOCKLIST_KEY: BLOCKLIST_KEY,
    getBlocklist: getBlocklist,
    setBlocklist: setBlocklist,
    subscribeBlocklist: subscribeBlocklist,
    WALLPAPER_KEY: WALLPAPER_KEY,
    getWallpaper: getWallpaper,
    setWallpaper: setWallpaper,
    clearWallpaper: clearWallpaper
  };
})(typeof self !== 'undefined' ? self : this);

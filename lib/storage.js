/* Settings access + live change notification. Classic script.
   Requires lib/defaults.js to have run first. */
(function (root) {
  'use strict';

  var DEFAULTS = root.UE_DEFAULTS;

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  /* A default handed back where nothing is stored is copied first.

     This returned the shipped value itself, so a caller that sorted or pushed
     to a list it got from get() would have edited UE_DEFAULTS for every
     reader in that context - including the worker's own rule builder. No
     caller does today, which is the kind of thing that holds until it does
     not. A stored value needs no copy: chrome.storage clones on every read. */
  function copyOf(value) {
    if (Array.isArray(value)) return value.map(copyOf);
    if (isPlainObject(value)) {
      var out = {};
      Object.keys(value).forEach(function (key) { out[key] = copyOf(value[key]); });
      return out;
    }
    return value;
  }

  // Fill in anything the stored value is missing, recursively, so settings
  // added in a later version appear without a migration step.
  function withDefaults(stored, defaults) {
    if (!isPlainObject(defaults)) return stored === undefined ? copyOf(defaults) : stored;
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

  /* Writes are serialised per namespace.

     set() is a read-modify-write, and two of them landing together would
     each read the namespace before the other wrote it, so one patch would be
     lost. The settings page issues pairs like that routinely: a debounced
     list save landing beside a checkbox change is two writes to one
     namespace inside a single storage round trip.

     Per context, which is as much as one page or the worker can promise.
     Two extension pages writing the same key at the same moment is still a
     race - chrome.storage offers nothing to lock with - but it is no longer
     a destructive one, because a patch now carries only the keys it means to
     change. The worst case is one key lost, not every list in the namespace.
     Writing surfaces are the settings page, the popup and the new tab page,
     and they write different namespaces. */
  var writes = Object.create(null);

  function queued(ns, job) {
    var prior = writes[ns] || Promise.resolve();
    var run = prior.then(job, job);
    // The chain has to survive a failed write, or every later write to this
    // namespace rejects with the first one's error.
    writes[ns] = run.then(null, function () {});
    return run;
  }

  /* The patch is merged over what is STORED, never over what get() returns.

     get() fills in every default, so merging over that put the whole of
     UE_DEFAULTS into sync storage on the first write - and withDefaults
     returns a stored list as-is, so a stored copy shadows the shipped one
     for good. Flipping one switch froze that feature's lists at the version
     you happened to have: a tracking parameter added in a later release
     could never reach you, because nothing in your copy was missing for
     withDefaults to fill in. Nothing said so; the switch looked fine.

     Storing only the keys actually written keeps every default live until
     the user changes that key themselves. Resolves with the merged value,
     the same shape get() returns. */
  function set(ns, patch) {
    return queued(ns, function () {
      return chrome.storage.sync.get(ns).then(function (res) {
        var stored = isPlainObject(res[ns]) ? res[ns] : {};
        var next = Object.assign({}, stored, patch);
        var write = {};
        write[ns] = next;
        return chrome.storage.sync.set(write).then(function () {
          return withDefaults(next, DEFAULTS[ns]);
        });
      });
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

  /* Keys whose stored value is still exactly the shipped default.

     These were written by the version of set() above that merged its patch
     over the defaults-filled value, so anyone who has ever flipped a switch
     carries a full copy of UE_DEFAULTS in sync storage - and a stored list
     shadows the shipped one, which is how a release could no longer add a
     tracking parameter or an ad label to anybody who already had the
     extension. Dropping the keys that still match the default hands those
     features back to the defaults. A key the user actually changed no longer
     matches one, so it stays.

     Runs on install and on update, beside the other two prunes. Compared by
     serialising, which asks whether the stored value is the same value and
     not merely the same shape; a default rewritten in a different key order
     would read as changed, which leaves the key stored and costs nothing.

     Resolves with the keys it dropped, named "<namespace>.<key>". */
  function sameAsDefault(stored, fallback) {
    return JSON.stringify(stored) === JSON.stringify(fallback);
  }

  function pruneDefaultedKeys() {
    return chrome.storage.sync.get(root.UE_NAMESPACES).then(function (all) {
      var dropped = [];
      var write = {};

      root.UE_NAMESPACES.forEach(function (ns) {
        var stored = all[ns];
        if (!isPlainObject(stored)) return;
        var kept = {};
        var changed = false;
        Object.keys(stored).forEach(function (key) {
          var isDefault = Object.prototype.hasOwnProperty.call(DEFAULTS[ns], key) &&
            sameAsDefault(stored[key], DEFAULTS[ns][key]);
          if (isDefault) {
            dropped.push(ns + '.' + key);
            changed = true;
            return;
          }
          kept[key] = stored[key];
        });
        if (changed) write[ns] = kept;
      });

      if (!dropped.length) return [];
      return chrome.storage.sync.set(write).then(function () { return dropped; });
    });
  }

  /* storage.local keys written by a feature that has since been removed.
     pruneRemovedNamespaces cannot find these: it works from the namespace
     list, and local holds caches and logs that are deliberately not
     namespaces, so it has nothing to compare against. They are named here
     instead and cleared on install and on update.

     Empty, and worth keeping empty-with-a-mechanism rather than deleting.
     This list held cleantab.backgroundImage for one release, which is how a
     wallpaper someone had uploaded was deleted out from under them on the
     next reload. A name goes in here only when its feature is gone for good;
     everything the extension still reads must stay out, and the suite checks
     that the wallpaper in particular survives a prune. */
  var REMOVED_LOCAL_KEYS = [];

  // Resolves with the keys it dropped.
  function pruneRemovedLocalKeys() {
    return chrome.storage.local.get(REMOVED_LOCAL_KEYS).then(function (found) {
      var stale = Object.keys(found);
      if (!stale.length) return [];
      return chrome.storage.local.remove(stale).then(function () { return stale; });
    });
  }

  /* The new tab wallpaper. A whole image held as a base64 data URL, which is
     far past the 8KB sync allows for one item, so it lives in local and does
     not follow the user between machines. */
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

  /* idField names the property entries are deduped on. It differs per log
     because what counts as "the same thing twice" differs: two sightings of
     one post, or two visits to one link. */
  function makeLog(key, max, idField) {
    var cap = max || LOG_MAX;
    var id = idField || 'permalink';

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
          var entryId = merged[i][id];
          // An entry with nothing to key on - some promoted units have no
          // permalink - can only be told apart by when it was seen, so they
          // are all kept.
          if (entryId) {
            if (seen[entryId]) continue;
            seen[entryId] = true;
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
    xBlocklist: makeLog('xBlocklist.log'),
    // Deduped by the cleaned URL: the same link opened twice is one row.
    cleanlinks: makeLog('cleanlinks.log', LOG_MAX, 'url')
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
    pruneDefaultedKeys: pruneDefaultedKeys,
    logs: logs,
    REMOVED_LOCAL_KEYS: REMOVED_LOCAL_KEYS,
    pruneRemovedLocalKeys: pruneRemovedLocalKeys,
    WALLPAPER_KEY: WALLPAPER_KEY,
    getWallpaper: getWallpaper,
    setWallpaper: setWallpaper,
    clearWallpaper: clearWallpaper,
    BLOCKLIST_KEY: BLOCKLIST_KEY,
    getBlocklist: getBlocklist,
    setBlocklist: setBlocklist,
    subscribeBlocklist: subscribeBlocklist
  };
})(typeof self !== 'undefined' ? self : this);

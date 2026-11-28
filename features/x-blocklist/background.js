/* Fetches the account blocklists and keeps the cache fresh.

   The lists are plain text, one handle per line, served from somebody else's
   server. That makes them untrusted input, so every line is validated against
   what X actually allows in a handle and anything else is dropped. Nothing
   from a list is ever executed, interpolated into a selector, or written to
   sync.

   Each source keeps its own slice of the cache. A source that fails to fetch
   holds on to the handles it last gave, so one list going down - or a flight
   with no wifi - does not empty the blocklist. */
(function (root) {
  'use strict';

  var TAG = '[UtilityExtension][x-blocklist]';
  var ALARM = 'ue:x-blocklist:refresh';
  var FETCH_TIMEOUT_MS = 20000;
  // A handle is 1-15 of [A-Za-z0-9_]. Anything else in the list is not one.
  var HANDLE = /^[A-Za-z0-9_]{1,15}$/;
  var MAX_PER_SOURCE = 100000;

  /* One handle per line. Tolerates what these lists are actually written in:
     a leading @, comment lines, a trailing comma, blank lines, CRLF, and a
     whole profile URL instead of a bare name. Returns lowercase handles, which
     is the form they are compared in - X treats handles case-insensitively. */
  function parseList(text) {
    var out = [];
    var seen = Object.create(null);
    var lines = String(text || '').split(/\r?\n/);

    for (var i = 0; i < lines.length && out.length < MAX_PER_SOURCE; i++) {
      var line = lines[i].trim();
      if (!line || line.charAt(0) === '#' || line.indexOf('//') === 0) continue;

      // A profile URL: take the first path segment.
      var url = line.match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)/i);
      if (url) line = url[1];

      // Strip a leading @ and anything trailing that is punctuation.
      line = line.replace(/^@+/, '').replace(/[,;]+$/, '').trim();
      if (!HANDLE.test(line)) continue;

      var key = line.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      out.push(key);
    }
    return out;
  }

  function fetchList(url) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);

    // No credentials and no referrer: this is a public list and the request
    // should say nothing about who is asking for it.
    return fetch(url, {
      signal: controller.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-cache'
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    }).then(function (text) {
      return parseList(text);
    }).finally(function () {
      clearTimeout(timer);
    });
  }

  /* Rebuilds the cache from the configured sources. Resolves with it.
     Serialised through one promise chain: the alarm and a manual refresh from
     the settings page can land at the same time. */
  var queue = Promise.resolve();

  function refresh() {
    queue = queue.then(doRefresh).catch(function (e) {
      console.warn(TAG + ' refresh failed:', e);
      return null;
    });
    return queue;
  }

  function doRefresh() {
    return Promise.all([
      root.UEStore.get('xBlocklist'),
      root.UEStore.getBlocklist()
    ]).then(function (both) {
      var settings = both[0];
      var previous = both[1];
      var urls = (settings.sources || []).filter(function (u) {
        return /^https?:\/\//i.test(String(u || '').trim());
      });

      function lastFor(url) {
        var rows = previous.sources || [];
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].url === url) return rows[i];
        }
        return null;
      }

      return Promise.all(urls.map(function (url) {
        return fetchList(url).then(function (handles) {
          return { url: url, handles: handles, count: handles.length, at: Date.now(), error: '' };
        }).catch(function (e) {
          var kept = lastFor(url);
          console.warn(TAG + ' could not fetch', url, e);
          return {
            url: url,
            // Keep what this source last gave rather than dropping it.
            handles: kept ? kept.handles || [] : [],
            count: kept ? kept.count || 0 : 0,
            at: kept ? kept.at || 0 : 0,
            error: String(e && e.message ? e.message : e)
          };
        });
      })).then(function (rows) {
        var seen = Object.create(null);
        var handles = [];
        rows.forEach(function (row) {
          row.handles.forEach(function (h) {
            if (seen[h]) return;
            seen[h] = true;
            handles.push(h);
          });
        });
        return root.UEStore.setBlocklist({
          handles: handles,
          sources: rows,
          at: Date.now()
        });
      });
    });
  }

  // Refresh if the cache is older than the interval, or has never been built.
  function refreshIfStale() {
    return Promise.all([
      root.UEStore.get('xBlocklist'),
      root.UEStore.getBlocklist()
    ]).then(function (both) {
      var hours = Number(both[0].refreshHours) || 12;
      var age = Date.now() - (both[1].at || 0);
      if (age < hours * 3600 * 1000) return null;
      return refresh();
    });
  }

  function scheduleAlarm() {
    return root.UEStore.get('xBlocklist').then(function (settings) {
      var minutes = Math.max(30, (Number(settings.refreshHours) || 12) * 60);
      // Replaces any existing alarm of the same name.
      chrome.alarms.create(ALARM, { periodInMinutes: minutes, delayInMinutes: 1 });
    });
  }

  function init() {
    chrome.alarms.onAlarm.addListener(function (alarm) {
      if (alarm.name === ALARM) refresh();
    });

    /* The sources or the interval changed. A new source has to be fetched
       before it does anything, and nobody should have to wait out the timer
       for that. */
    var lastKey = null;
    root.UEStore.subscribe('xBlocklist', function (settings) {
      var key = JSON.stringify([settings.sources, settings.refreshHours]);
      if (key === lastKey) return;
      var first = lastKey === null;
      lastKey = key;
      if (first) return; // the initial read below handles startup
      scheduleAlarm();
      refresh();
    });

    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg) return;

      // The settings page asking for a refresh now, and waiting for the result.
      if (msg.type === 'ue:x-blocklist:refresh') {
        refresh().then(function () { return root.UEStore.getBlocklist(); })
          .then(function (cache) { sendResponse({ ok: true, cache: cache }); })
          .catch(function (e) { sendResponse({ ok: false, error: String(e) }); });
        return true; // the response is asynchronous
      }

      // A content script reporting what it hid.
      if (msg.type === 'ue:x-blocklist:hidden') {
        queue = queue
          .then(function () { return root.UEStore.logs.xBlocklist.append(msg.entries); })
          .catch(function (e) {
            console.warn(TAG + ' could not record hidden posts:', e);
          });
      }
    });

    // Seed lastKey, then fetch if what is cached has gone stale.
    root.UEStore.get('xBlocklist').then(function (settings) {
      lastKey = JSON.stringify([settings.sources, settings.refreshHours]);
    });
    scheduleAlarm();
    refreshIfStale();
  }

  root.UEXBlocklist = { init: init, refresh: refresh, parseList: parseList };
})(self);

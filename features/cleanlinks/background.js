/* Clean links: tracking parameters taken out of a URL before the request is
   sent, on every site.

   Two halves, and the split matters.

   The cleaning is done by declarativeNetRequest, which rewrites the URL inside
   the network stack, before anything leaves the browser. The redirector next
   door takes the other route - webNavigation.onBeforeNavigate, then
   chrome.tabs.update - and that route is wrong for this feature twice over:
   the original request has already gone out by the time onBeforeNavigate
   fires, so the tracker has seen the parameters anyway, and every cleaned
   navigation costs a second page load. A redirector sends you to a different
   site, which is a visible, deliberate jump; this runs on every navigation all
   day and has to be invisible.

   The log is done by webNavigation, which only watches. onBeforeNavigate sees
   the URL as the user asked for it, before the DNR rules rewrite it, so it is
   the one place the dirty URL and the clean one can be compared. It changes
   nothing - if this listener never ran, the cleaning would be identical.

   Both halves read the same config through the same pure clean(), so what the
   log claims was removed is what the rules actually remove. */
(function (root) {
  'use strict';

  var Store = root.UEStore;
  var DNR = 'declarativeNetRequest';

  /* Rule ids are fixed and contiguous from here, so a rebuild can clear its
     own rules by id without first reading them back. */
  var FIRST_RULE_ID = 1000;

  /* Chrome caps a single regexFilter at 2KB. The global list is one rule per
     chunk of parameter names that fits well inside that. */
  var MAX_REGEX = 1600;

  /* What may appear in a parameter name. Chrome matches removeParams against
     standard form encoding, so a name needing escapes is not reliably
     removable through this API; rather than remove the wrong thing, names
     outside this set are dropped and reported to the settings page. */
  var SAFE_PARAM = /^[A-Za-z0-9_.~-]{1,64}$/;

  // A hostname, or a bare registrable domain. No scheme, no path, no wildcard.
  var SAFE_HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

  var settings = null;
  var ready = null;

  /* ------------------------------------------------------------- the lists */

  function normalizeHost(raw) {
    var host = String(raw || '').trim().toLowerCase();
    if (!host) return '';
    // Tolerate a pasted URL or a wildcard, since both are the obvious thing to
    // type and neither is what this field wants.
    host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split('/')[0];
    host = host.replace(/^\*\./, '').replace(/^www\./, '');
    return SAFE_HOST.test(host) ? host : '';
  }

  function normalizeParam(raw) {
    var name = String(raw || '').trim();
    return SAFE_PARAM.test(name) ? name : '';
  }

  function cleanList(list, normalize) {
    var seen = Object.create(null);
    var out = [];
    (list || []).forEach(function (item) {
      var value = normalize(item);
      if (!value || seen[value]) return;
      seen[value] = true;
      out.push(value);
    });
    return out;
  }

  // Names the user typed that cannot be used, so the settings page can say so
  // rather than silently ignoring them.
  function rejectedParams(config) {
    var bad = [];
    function scan(list) {
      (list || []).forEach(function (item) {
        var raw = String(item || '').trim();
        if (raw && !normalizeParam(raw) && bad.indexOf(raw) === -1) bad.push(raw);
      });
    }
    scan(config && config.global);
    (config && config.scoped || []).forEach(function (entry) { scan(entry && entry.params); });
    return bad;
  }

  /* A host is covered by an entry if it is that host or a subdomain of it.
     Compared on the registrable form, so www.youtube.com and youtube.com are
     the same site - which is what someone typing "youtube.com" means. */
  function hostCoveredBy(host, entry) {
    if (!host || !entry) return false;
    var subject = host.replace(/^www\./, '');
    return subject === entry || subject.slice(-(entry.length + 1)) === '.' + entry;
  }

  function skipsHost(host, config) {
    return cleanList(config && config.skip, normalizeHost).some(function (entry) {
      return hostCoveredBy(host, entry);
    });
  }

  // Every parameter removable on this host: the global list plus any scoped
  // entry whose hosts cover it.
  function paramsForHost(host, config) {
    var params = cleanList(config && config.global, normalizeParam);
    (config && config.scoped || []).forEach(function (entry) {
      var hosts = cleanList(entry && entry.hosts, normalizeHost);
      var covered = hosts.some(function (h) { return hostCoveredBy(host, h); });
      if (!covered) return;
      cleanList(entry && entry.params, normalizeParam).forEach(function (p) {
        if (params.indexOf(p) === -1) params.push(p);
      });
    });
    return params;
  }

  /* -------------------------------------------------------------- cleaning

     Pure. The same answer in node, in a test, and in the worker, which is why
     the suite can exercise the whole decision without a browser.

     Returns null when there is nothing to say about this URL - not an http
     scheme, unparseable, or the feature is off. Otherwise:
       { url, removed: [names], kept: [names], skipped: 'host'|null }
     with removed empty when the URL was already clean. */
  function clean(urlStr, config) {
    if (!config || config.enabled === false) return null;

    var url;
    try {
      url = new URL(String(urlStr));
    } catch (e) {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

    var host = url.hostname.toLowerCase();
    if (skipsHost(host, config)) {
      return { url: url.href, removed: [], kept: [], skipped: 'host' };
    }

    var removable = paramsForHost(host, config);
    var removed = [];
    var kept = [];

    /* Array.from, not Array.prototype.forEach.call: keys() is an iterator and
       has no length, so the forEach form reads undefined and walks nothing -
       quietly, with every list coming back empty. */
    Array.from(url.searchParams.keys()).forEach(function (key) {
      var bucket = removable.indexOf(key) === -1 ? kept : removed;
      if (bucket.indexOf(key) === -1) bucket.push(key);
    });

    removed.forEach(function (key) { url.searchParams.delete(key); });

    /* searchParams.delete leaves "?" behind on a URL whose every parameter
       went. Chrome's own transform drops it, so dropping it here keeps the
       logged URL identical to the one the browser ends up on. */
    if (removed.length && !url.searchParams.toString()) url.search = '';

    return { url: url.href, removed: removed, kept: kept, skipped: null };
  }

  /* ----------------------------------------------------------- the rules

     One rule fires only when a parameter it can remove is actually present.
     That is the point of the regexFilter: a rule that matched every request
     and removed nothing would ask Chrome to redirect a URL to itself on every
     navigation you make. */

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // "?utm_source=" or "&fbclid=", anywhere in the query.
  function presenceRegex(params) {
    return '[?&](' + params.map(escapeRe).join('|') + ')=';
  }

  /* Split a parameter list so no rule's regex outgrows Chrome's limit. Each
     chunk still removes every one of its own names in a single rewrite, so a
     link carrying five trackers is cleaned in one redirect and not five. */
  function chunkParams(params) {
    var chunks = [];
    var current = [];
    params.forEach(function (param) {
      var next = current.concat([param]);
      if (current.length && presenceRegex(next).length > MAX_REGEX) {
        chunks.push(current);
        current = [param];
        return;
      }
      current = next;
    });
    if (current.length) chunks.push(current);
    return chunks;
  }

  function removeAction(params) {
    return {
      type: 'redirect',
      redirect: { transform: { queryTransform: { removeParams: params } } }
    };
  }

  /* The dynamic rule set for one config, in the order Chrome will see it.

     The skip list is an allow rule at a higher priority rather than an
     excludedRequestDomains on every rule: allow is what DNR has for "this
     request is exempt", it reads as the exception it is, and it does not have
     to be repeated onto each rule that gets added later. */
  function rulesFrom(config) {
    if (!config || config.enabled === false) return [];

    var rules = [];
    var id = FIRST_RULE_ID;

    var skip = cleanList(config.skip, normalizeHost);
    if (skip.length) {
      rules.push({
        id: id++,
        priority: 2,
        action: { type: 'allow' },
        condition: { requestDomains: skip, resourceTypes: ['main_frame'] }
      });
    }

    chunkParams(cleanList(config.global, normalizeParam)).forEach(function (params) {
      rules.push({
        id: id++,
        priority: 1,
        action: removeAction(params),
        condition: { regexFilter: presenceRegex(params), resourceTypes: ['main_frame'] }
      });
    });

    (config.scoped || []).forEach(function (entry) {
      var hosts = cleanList(entry && entry.hosts, normalizeHost);
      var params = cleanList(entry && entry.params, normalizeParam);
      if (!hosts.length || !params.length) return;
      chunkParams(params).forEach(function (chunk) {
        rules.push({
          id: id++,
          priority: 1,
          action: removeAction(chunk),
          condition: {
            requestDomains: hosts,
            regexFilter: presenceRegex(chunk),
            resourceTypes: ['main_frame']
          }
        });
      });
    });

    return rules;
  }

  /* ------------------------------------------------------------- applying */

  /* Rules are replaced wholesale on every change.

     What to clear is read back from Chrome rather than derived from the set
     about to be written: a shorter list than last time would otherwise strand
     the tail of the longer one, and those rules would go on rewriting URLs
     with nothing in settings to explain why. Only ids at or above this
     feature's own base are touched, so a rule belonging to anything else
     survives. */
  function applyRules(config) {
    if (!chrome[DNR]) {
      console.warn('[UtilityExtension][cleanlinks] declarativeNetRequest is unavailable');
      return Promise.resolve([]);
    }
    var rules = rulesFrom(config);
    return chrome[DNR].getDynamicRules().then(function (existing) {
      var mine = existing
        .filter(function (rule) { return rule.id >= FIRST_RULE_ID; })
        .map(function (rule) { return rule.id; });
      return chrome[DNR].updateDynamicRules({ removeRuleIds: mine, addRules: rules });
    }).then(function () {
      console.log('[UtilityExtension][cleanlinks] ' + rules.length + ' rules active');
      return rules;
    }).catch(function (err) {
      console.error('[UtilityExtension][cleanlinks] could not install rules:', err);
      return [];
    });
  }

  /* ----------------------------------------------------------------- log

     Written from inside the navigation event, not batched behind a timer.

     A setTimeout in an MV3 service worker is not a promise of anything: the
     worker is suspended between events, and a pending callback goes with it.
     Batching like that does belong in a content script - it is what this log's
     sibling in x-blocklist does, where the page keeps the timer alive - but
     moving the same shape in here produced a feature that cleaned every link
     correctly and recorded none of it. Starting the write inside the event
     means the pending storage call is itself what holds the worker up.

     Chained rather than fired off in parallel, because append is a
     read-modify-write: two navigations landing together would otherwise each
     read the list before the other wrote it, and one of them would be lost. */

  var writing = Promise.resolve();

  function record(entry) {
    writing = writing.then(function () {
      return Store.logs.cleanlinks.append([entry]);
    }).catch(function (err) {
      console.warn('[UtilityExtension][cleanlinks] could not record:', err);
    });
    return writing;
  }

  function observe(details) {
    if (details.frameId !== 0) return;
    if (!settings || settings.enabled === false || settings.log === false) return;

    var result = clean(details.url, settings);
    if (!result || result.skipped || !result.removed.length) return;

    record({
      url: result.url,
      from: details.url,
      removed: result.removed,
      kept: result.kept,
      at: Date.now()
    });
  }

  /* ---------------------------------------------------------------- init */

  function load() {
    ready = Store.get('cleanlinks').then(function (value) {
      settings = value;
      return value;
    });
    return ready;
  }

  function init() {
    load().then(function (value) { return applyRules(value); });

    Store.subscribe('cleanlinks', function (value) {
      settings = value;
      applyRules(value);
    });

    chrome.webNavigation.onBeforeNavigate.addListener(
      observe,
      { url: [{ schemes: ['http', 'https'] }] }
    );

    /* The settings page asks here which of the names it was given are usable,
       rather than carrying a second copy of the rules. One definition, so the
       page cannot accept a name the rule builder will go on to drop. */
    chrome.runtime.onMessage.addListener(function (message, sender, respond) {
      if (!message || message.type !== 'ue:cleanlinks:validate') return undefined;
      respond({ rejected: rejectedParams(message.config) });
      return undefined;
    });
  }

  root.UECleanLinks = {
    init: init,
    clean: clean,
    rulesFrom: rulesFrom,
    normalizeHost: normalizeHost,
    normalizeParam: normalizeParam,
    rejectedParams: rejectedParams,
    paramsForHost: paramsForHost,
    skipsHost: skipsHost,
    FIRST_RULE_ID: FIRST_RULE_ID
  };
})(typeof self !== 'undefined' ? self : this);

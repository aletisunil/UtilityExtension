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

  /* Ids are handed out from here upwards. Nothing else in this extension
     uses dynamic rules, so an id at or above this one belongs to clean links
     and a rebuild may clear it. */
  var FIRST_RULE_ID = 1000;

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

     One rule per parameter name. Every rule's action still removes the whole
     list, so splitting the match does not split the edit: whichever rule
     fires takes every tracker off the URL in that one rewrite, and a link
     carrying five of them costs one redirect and not five.

     The regexFilter is what makes a rule fire only when there is something to
     take out. A rule that matched every request and removed nothing would ask
     Chrome to redirect a URL to itself on every navigation you make.

     This was one rule per chunk of names, with the chunk sized to keep the
     alternation inside a 1600-character budget. The budget was measured in
     the wrong unit. Chrome's 2KB cap is on the compiled regex and not on its
     source, and it is reached at around 150 characters - sixteen of these
     names. The default global list is thirty-three, so the rule holding them
     was refused; and because updateDynamicRules is atomic, that refusal took
     every other rule down with it. The feature installed nothing, cleaned
     nothing, and said so only in the worker console.

     So there is no budget now. One name reaches at most "[?&]", a
     64-character name, and "=", which no edit to the lists can push anywhere
     near the cap. The limit is not managed; it is out of reach. */

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // "?utm_source=" or "&fbclid=", anywhere in the query.
  function presenceRegex(param) {
    return '[?&]' + escapeRe(param) + '=';
  }

  function removeAction(params) {
    return {
      type: 'redirect',
      redirect: { transform: { queryTransform: { removeParams: params } } }
    };
  }

  /* The dynamic rule set for one config.

     Priorities, highest first:
       3  a host on the skip list - an allow rule, exempt from everything
       2  a host with a scoped list - its own names and the global ones
       1  anywhere else - the global names

     The skip list is an allow rule rather than an excludedRequestDomains on
     every rule: allow is what DNR has for "this request is exempt", it reads
     as the exception it is, and it does not have to be repeated onto each
     rule that gets added later.

     Scoped sits above global so that a URL on a scoped host carrying both
     kinds is cleaned in one rewrite. The scoped rules name the union of the
     two lists, so a YouTube link arriving with utm_source and si on it loses
     both to one rule. Ranked the other way the global rule would win, strip
     its half, and send the browser round again for the rest. */
  function rulesFrom(config) {
    if (!config || config.enabled === false) return [];

    var rules = [];
    var id = FIRST_RULE_ID;
    var globals = cleanList(config.global, normalizeParam);

    var skip = cleanList(config.skip, normalizeHost);
    if (skip.length) {
      rules.push({
        id: id++,
        priority: 3,
        action: { type: 'allow' },
        condition: { requestDomains: skip, resourceTypes: ['main_frame'] }
      });
    }

    (config.scoped || []).forEach(function (entry) {
      var hosts = cleanList(entry && entry.hosts, normalizeHost);
      var params = cleanList(entry && entry.params, normalizeParam);
      if (!hosts.length || !params.length) return;
      var union = globals.concat(params.filter(function (param) {
        return globals.indexOf(param) === -1;
      }));
      params.forEach(function (param) {
        rules.push({
          id: id++,
          priority: 2,
          action: removeAction(union),
          condition: {
            requestDomains: hosts,
            regexFilter: presenceRegex(param),
            resourceTypes: ['main_frame']
          }
        });
      });
    });

    /* A global name needs no second rule on a scoped host. The scoped rules
       there already name it, and if none of them fires then none of their
       names is on the URL and this rule is the right one to match. */
    globals.forEach(function (param) {
      rules.push({
        id: id++,
        priority: 1,
        action: removeAction(globals),
        condition: {
          regexFilter: presenceRegex(param),
          resourceTypes: ['main_frame']
        }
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
  /* Chrome's own ceiling on regex rules, asked of Chrome rather than
     assumed. The last limit this feature took on faith was the one above. */
  function regexRuleLimit() {
    var max = chrome[DNR] && chrome[DNR].MAX_NUMBER_OF_REGEX_RULES;
    return typeof max === 'number' && max > 0 ? max : 1000;
  }

  /* What the last rebuild came to, so the settings page can say when the
     rules did not take. A feature whose rules were refused looks exactly like
     one that is working until you open the worker console, which is how the
     2KB bug above reached a release. */
  var lastApply = { expected: 0, installed: 0, dropped: 0, error: null, rebuilt: false };
  var applying = Promise.resolve();

  /* What the rules were last built from, kept beside them.

     Dynamic rules belong to Chrome, not to this worker: they outlive it. But
     applyRules runs from init, which runs on every worker start, and it used
     to rebuild unconditionally. Measured, by logging what it found before it
     wrote: every start after the first found the same 62 rules and wrote the
     same 62 back, 3 out of 3 - 61 regex rules recompiled to arrive at the
     state it had been handed, at 5 to 9ms a time.

     None of which would matter if a worker start were rare. It is not. The
     worker is terminated after about 30 seconds idle and any navigation
     brings it back, so this was paid through a whole browsing session.

     So the rebuild asks first. Two things have to agree before it is skipped:
     this stamp, which says what the rules were built from, and the live count,
     which says they are still there - the stamp alone would call them correct
     after something else had cleared them. Either one short of the other, and
     they are rebuilt.

     storage.local, not sync: this describes what is installed on this machine
     and has no business following the user to another one. Written only after
     the rules it describes are in, so a refused write leaves the stamp
     naming the set that is actually live. */
  var STAMP_KEY = 'cleanlinks.rulesStamp';

  function applyRules(config) {
    if (!chrome[DNR]) {
      console.warn('[UtilityExtension][cleanlinks] declarativeNetRequest is unavailable');
      return Promise.resolve([]);
    }

    var rules = rulesFrom(config);
    var expected = rules.length;

    /* Over the ceiling the tail is left off, rather than letting the whole
       set be refused: an atomic failure cleans nothing at all, which is
       strictly worse than cleaning most things. A name whose rule was left
       out is still removed whenever it arrives beside a name that kept one,
       because every action names the whole list. The allow rule is counted
       here too though Chrome does not count it against this limit; being one
       rule short of the maximum costs nothing. */
    var limit = regexRuleLimit();
    var dropped = 0;
    if (rules.length > limit) {
      dropped = rules.length - limit;
      rules = rules.slice(0, limit);
      console.warn('[UtilityExtension][cleanlinks] ' + dropped + ' rules over ' +
        'Chrome\'s limit of ' + limit + ' were left out');
    }

    /* The stamp is of the rules actually being sent, after the truncation
       above, so a set cut short by the ceiling can never read as a whole one
       and go unrebuilt when the ceiling moves. */
    var stamp = JSON.stringify(rules);

    applying = Promise.all([
      chrome[DNR].getDynamicRules(),
      chrome.storage.local.get(STAMP_KEY)
    ]).then(function (both) {
      var mine = both[0].filter(function (rule) { return rule.id >= FIRST_RULE_ID; });
      var last = both[1][STAMP_KEY];

      if (last && last.stamp === stamp && mine.length === rules.length) {
        lastApply = {
          expected: expected, installed: mine.length, dropped: dropped,
          error: null, rebuilt: false
        };
        /* Said out loud, because a feature that is silently doing nothing and
           one that is silently doing the right thing read the same in a
           console, and this repo has shipped the first of those before. */
        console.log('[UtilityExtension][cleanlinks] ' + mine.length +
          ' rules already installed, left alone');
        return rules;
      }

      var write = {};
      write[STAMP_KEY] = { stamp: stamp, count: rules.length };
      return chrome[DNR].updateDynamicRules({
        removeRuleIds: mine.map(function (rule) { return rule.id; }),
        addRules: rules
      }).then(function () {
        // After the rules, never before: a stamp naming a set that was
        // refused would skip the rebuild that is owed.
        return chrome.storage.local.set(write);
      }).then(function () {
        lastApply = {
          expected: expected, installed: rules.length, dropped: dropped,
          error: null, rebuilt: true
        };
        console.log('[UtilityExtension][cleanlinks] ' + rules.length + ' rules active');
        return rules;
      });
    }).catch(function (err) {
      lastApply = {
        expected: expected,
        installed: 0,
        dropped: dropped,
        error: String((err && err.message) || err),
        rebuilt: true
      };
      console.error('[UtilityExtension][cleanlinks] could not install rules:', err);
      return [];
    });

    return applying;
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
      /* Answered once the rebuild this edit set off has settled, and with the
         rules read back out of Chrome rather than from the record of what was
         sent to it. The page has no other way to find out that its settings
         are not in force; that is what made the 2KB failure silent.

         The page asks as its write resolves, which is about when the storage
         listener here starts rebuilding, so a reply can describe the edit
         before this one. Every keystroke asks again, and the thing worth
         reporting - a list Chrome will not take - does not go away on its
         own, so the answer settles within a beat. */
      applying.then(function () {
        return chrome[DNR] ? chrome[DNR].getDynamicRules() : [];
      }).then(function (live) {
        respond({
          rejected: rejectedParams(message.config),
          expected: lastApply.expected,
          installed: live.filter(function (rule) {
            return rule.id >= FIRST_RULE_ID;
          }).length,
          dropped: lastApply.dropped,
          error: lastApply.error
        });
      });
      return true;
    });
  }

  root.UECleanLinks = {
    init: init,
    // What the last rebuild decided, including whether it rebuilt anything.
    // Read by the suite, which has no other way to tell a skipped rebuild
    // from one that happened and changed nothing.
    lastApply: function () { return lastApply; },
    STAMP_KEY: STAMP_KEY,
    clean: clean,
    rulesFrom: rulesFrom,
    applyRules: applyRules,
    normalizeHost: normalizeHost,
    normalizeParam: normalizeParam,
    rejectedParams: rejectedParams,
    paramsForHost: paramsForHost,
    skipsHost: skipsHost,
    FIRST_RULE_ID: FIRST_RULE_ID
  };
})(typeof self !== 'undefined' ? self : this);

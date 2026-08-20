/* Generic, user-configured URL redirector.
   Ships with no rules: every match/target pair is typed in by the user in
   Options. Nothing about any specific site is hardcoded here. */
(function (root) {
  'use strict';

  var M = root.UEMatch;
  var Store = root.UEStore;

  // onBeforeNavigate is on the hot path of every navigation, so settings are
  // cached in memory and refreshed from the change event rather than read
  // from storage per request.
  var settings = null;
  var ready = null;

  // Guards against a tab bouncing between source and target.
  var recent = new Map();
  var RECENT_MS = 5000;

  var MODE = { AUTO: 'auto', RELOAD: 'reload', REDIRECT: 'redirect' };

  function remember(tabId, url) {
    recent.set(tabId, { url: url, at: Date.now() });
  }

  function redirectedRecently(tabId, url) {
    var entry = recent.get(tabId);
    if (!entry) return false;
    if (Date.now() - entry.at > RECENT_MS) {
      recent.delete(tabId);
      return false;
    }
    return entry.url === url;
  }

  function load() {
    ready = Store.get('redirector').then(function (value) {
      settings = value;
      return value;
    });
    return ready;
  }

  /* ------------------------------------------------------------------ *
   * Link wrappers                                                       *
   *                                                                     *
   * Gmail, Facebook and friends rewrite outbound links to point at their *
   * own tracker, carrying the real destination in a query parameter.     *
   * Google's wrapper answers with a 302, which means webNavigation fires *
   * onBeforeNavigate for google.com/url and never for the article, so a  *
   * rule that matches the article would otherwise never run.             *
   * ------------------------------------------------------------------ */
  var WRAPPERS = [
    // Gmail, Google Docs and search results. Both parameter spellings occur.
    { host: /(^|\.)google\.[a-z.]+$/i, path: /^\/url$/, params: ['q', 'url'] },
    { host: /(^|\.)(l|lm)\.facebook\.com$/i, path: /^\/l\.php$/, params: ['u'] },
    { host: /^out\.reddit\.com$/i, path: null, params: ['url'] },
    { host: /(^|\.)safelinks\.protection\.outlook\.com$/i, path: null, params: ['url'] },
    // href.li carries the destination as the raw query string.
    { host: /^href\.li$/i, path: null, params: null }
  ];

  function unwrapOnce(urlStr) {
    var url;
    try {
      url = new URL(urlStr);
    } catch (e) {
      return null;
    }

    for (var i = 0; i < WRAPPERS.length; i++) {
      var wrapper = WRAPPERS[i];
      if (!wrapper.host.test(url.hostname)) continue;
      if (wrapper.path && !wrapper.path.test(url.pathname)) continue;

      var raw = null;
      if (wrapper.params) {
        for (var j = 0; j < wrapper.params.length && !raw; j++) {
          raw = url.searchParams.get(wrapper.params[j]);
        }
      } else {
        raw = url.search.replace(/^\?/, '');
      }
      if (!raw) continue;

      // searchParams.get already decodes once. Decoding again unconditionally
      // would corrupt any destination containing an escaped percent sign, so
      // it only happens when the first pass did not yield a URL.
      if (!/^https?:\/\//i.test(raw)) {
        try {
          raw = decodeURIComponent(raw);
        } catch (e) {
          continue;
        }
      }
      if (/^https?:\/\//i.test(raw)) return raw;
    }
    return null;
  }

  // Wrappers occasionally nest, so unwrap repeatedly within a small bound.
  function unwrapWrappers(urlStr) {
    var current = urlStr;
    for (var i = 0; i < 3; i++) {
      var next = unwrapOnce(current);
      if (!next || next === current) break;
      current = next;
    }
    return current;
  }

  /* Returns the URL to navigate to, or null.
     Guards, in order:
       - rule must be enabled and its pattern must match
       - path must have at least minPathSegments (skips section/home pages)
       - the expanded target must not point at the origin we are already on,
         otherwise a "{prefix}{url}" rule redirects its own output forever
       - the current URL must not already contain the target origin, which
         catches an already-wrapped URL such as
         https://target.tld/https://source.tld/article */
  function resolve(urlStr, rules) {
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (!rule || rule.enabled === false) continue;
      if (!M.testPattern(rule.match, urlStr)) continue;

      var minSegments = Number(rule.minPathSegments || 0);
      if (M.countPathSegments(urlStr) < minSegments) continue;

      var target = M.expandTarget(rule.target, urlStr);
      if (!target || !/^https?:\/\//i.test(target)) continue;

      var targetOrigin = M.originOf(target);
      var currentOrigin = M.originOf(urlStr);
      if (!targetOrigin || targetOrigin === currentOrigin) continue;
      if (urlStr.indexOf(targetOrigin) !== -1) continue;

      return target;
    }
    return null;
  }

  // The whole decision for one URL: unwrap, then match. Pure, so the Gmail
  // path is testable without a browser.
  function decide(urlStr, config) {
    var rules = (config && config.rules) || [];
    if (!rules.length) return null;
    var candidate = config.followLinkWrappers === false ? urlStr : unwrapWrappers(urlStr);
    return resolve(candidate, rules);
  }

  function navigate(tabId, url) {
    remember(tabId, url);
    return chrome.tabs.update(tabId, { url: url }).catch(function (err) {
      var msg = err && err.message ? err.message : '';
      // These fire routinely when a tab closes or another navigation wins the
      // race. Nothing actionable, so they stay quiet.
      if (msg.indexOf('No tab with id') !== -1 ||
          msg.indexOf('Receiving end does not exist') !== -1 ||
          msg.indexOf('Cannot access contents of the page') !== -1) {
        return;
      }
      console.warn('[UtilityExtension] redirect failed for tab ' + tabId + ':', msg);
    });
  }

  async function handle(details, mode) {
    if (details.frameId !== 0) return;
    if (!/^https?:/i.test(details.url)) return;

    if (!settings) await (ready || load());

    if (mode === MODE.RELOAD) {
      // The reload path exists only as the manual escape hatch for when
      // automatic redirection is switched off.
      if (settings.enabled) return;
    } else if (!settings.enabled) {
      return;
    }

    if (redirectedRecently(details.tabId, details.url)) return;

    var target = decide(details.url, settings);
    if (!target) return;

    /* A wrapped link resolves twice: once from the wrapper URL in
       onBeforeNavigate, and again from the destination in onCommitted when
       the wrapper's redirect lands. Both produce the same target, so without
       this the tab is sent there a second time. */
    if (redirectedRecently(details.tabId, target)) return;

    console.log('[UtilityExtension] redirect (' + mode + '):', details.url, '->', target);
    await navigate(details.tabId, target);
  }

  function init() {
    load();
    Store.subscribe('redirector', function (value) { settings = value; });

    // Automatic redirection.
    chrome.webNavigation.onBeforeNavigate.addListener(
      function (details) { handle(details, MODE.AUTO); },
      { url: [{ schemes: ['http', 'https'] }] }
    );

    chrome.webNavigation.onCommitted.addListener(
      function (details) {
        if (details.transitionType === 'reload') {
          handle(details, MODE.RELOAD);
          return;
        }
        /* Safety net for links that only reveal their destination after a
           round trip: shorteners and trackers that answer with a redirect
           rather than carrying the URL in a parameter. onBeforeNavigate never
           sees the final URL in that case, but onCommitted does. */
        var qualifiers = details.transitionQualifiers || [];
        if (qualifiers.indexOf('server_redirect') !== -1 ||
            qualifiers.indexOf('client_redirect') !== -1) {
          handle(details, MODE.REDIRECT);
        }
      },
      { url: [{ schemes: ['http', 'https'] }] }
    );

    chrome.tabs.onRemoved.addListener(function (tabId) { recent.delete(tabId); });
  }

  root.UERedirector = {
    init: init,
    resolve: resolve,
    decide: decide,
    unwrapWrappers: unwrapWrappers
  };
})(typeof self !== 'undefined' ? self : this);

/* URL matching + target templating for the redirector. Pure functions,
   no chrome APIs, so they are trivial to exercise in isolation. */
(function (root) {
  'use strict';

  function escapeRegExp(s) {
    return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }

  function stripWww(host) {
    return host.indexOf('www.') === 0 ? host.slice(4) : host;
  }

  /* Chrome-style match pattern -> RegExp.
       *://medium.com/*        scheme wildcard
       *://*.medium.com/*      any subdomain (and the bare domain)
       https://medium.com/@*   literal scheme, wildcard inside the path
       medium.com              bare host, shorthand for *://medium.com/*
     The path portion is tested against pathname + search, matching Chrome's
     own behaviour. Hosts are compared with a leading "www." stripped. */
  function matchPatternToRegExp(pattern) {
    var raw = String(pattern || '').trim();
    if (!raw) return null;

    if (raw.indexOf('://') === -1) raw = '*://' + raw.replace(/^\/+/, '') + '/*';

    var schemeSplit = raw.split('://');
    var scheme = schemeSplit[0];
    var rest = schemeSplit.slice(1).join('://');
    var slash = rest.indexOf('/');
    var host = slash === -1 ? rest : rest.slice(0, slash);
    var path = slash === -1 ? '/*' : rest.slice(slash);

    var schemeRe = scheme === '*' ? 'https?' : escapeRegExp(scheme);

    var hostRe;
    if (host === '*') {
      hostRe = '[^/]+';
    } else if (host.indexOf('*.') === 0) {
      hostRe = '(?:[^/]*\\.)?' + escapeRegExp(stripWww(host.slice(2)));
    } else {
      hostRe = escapeRegExp(stripWww(host));
    }

    var pathRe = escapeRegExp(path).split('*').join('.*');

    try {
      return new RegExp('^' + schemeRe + '://' + hostRe + pathRe + '$', 'i');
    } catch (e) {
      return null;
    }
  }

  // Rebuild the URL in the normalised form matchPatternToRegExp expects.
  function normalizeForMatch(url) {
    return url.protocol.replace(':', '') + '://' + stripWww(url.hostname) +
      url.pathname + url.search;
  }

  function testPattern(pattern, urlStr) {
    var re = matchPatternToRegExp(pattern);
    if (!re) return false;
    try {
      return re.test(normalizeForMatch(new URL(urlStr)));
    } catch (e) {
      return false;
    }
  }

  function countPathSegments(urlStr) {
    try {
      return new URL(urlStr).pathname.split('/').filter(function (s) {
        return s.length > 0;
      }).length;
    } catch (e) {
      return 0;
    }
  }

  /* Expand a target template against the original URL.
       {url}           https://medium.com/@a/b?c=1
       {url_encoded}   percent-encoded, for ?u= style targets
       {url_noscheme}  medium.com/@a/b?c=1
       {host} {path} {path_query} */
  function expandTarget(template, urlStr) {
    var url;
    try {
      url = new URL(urlStr);
    } catch (e) {
      return null;
    }
    var noScheme = urlStr.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    var map = {
      url: urlStr,
      url_encoded: encodeURIComponent(urlStr),
      url_noscheme: noScheme,
      host: url.hostname,
      path: url.pathname,
      path_query: url.pathname + url.search
    };
    return String(template || '').replace(/\{(\w+)\}/g, function (whole, key) {
      return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : whole;
    });
  }

  function originOf(urlStr) {
    try {
      return new URL(urlStr).origin;
    } catch (e) {
      return null;
    }
  }

  root.UEMatch = {
    matchPatternToRegExp: matchPatternToRegExp,
    normalizeForMatch: normalizeForMatch,
    testPattern: testPattern,
    countPathSegments: countPathSegments,
    expandTarget: expandTarget,
    originOf: originOf,
    stripWww: stripWww
  };
})(typeof self !== 'undefined' ? self : this);

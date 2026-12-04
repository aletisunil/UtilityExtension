/* Route changes inside a single-page app, reported to the content scripts.

   A content script cannot see these for itself. history.pushState lives in
   the page's own JavaScript world; a content script runs in an isolated one,
   with its own wrapper around the same window. Patching history there patches
   the copy nobody calls - which is what the previous version of
   UEDom.onNavigate did, so it never fired once. Nothing looked broken,
   because the mutation observer beside it catches the DOM churn a route
   change usually brings, and "usually" is the whole of the bug: a route that
   restyles the layout without adding or removing a node produced no signal at
   all.

   chrome.webNavigation does see it, from here, where the extension is the one
   running the code. onHistoryStateUpdated is pushState and replaceState;
   onReferenceFragmentUpdated is a #fragment change. Both fire for back and
   forward too.

   Worker-only, like lib/match.js: imported by background.js and not by any
   content script. */
(function (root) {
  'use strict';

  var MESSAGE = 'ue:navigate';

  /* Only the hosts this extension already injects into.

     Without a filter the worker would be woken by every route change in
     every tab the user has open, to send a message to a page with nothing
     listening. The hosts are read out of the manifest rather than written
     again here, so the filter cannot drift from what is actually injected.

     A match pattern's host becomes two filters because webNavigation ANDs
     the fields of one: the bare host, and anything under it. hostSuffix on
     its own would also match a host merely ending in those characters, which
     is too loose for deciding who to talk to. */
  function hostsFromManifest() {
    var scripts = (chrome.runtime.getManifest().content_scripts || []);
    var hosts = [];
    scripts.forEach(function (entry) {
      (entry.matches || []).forEach(function (pattern) {
        var rest = String(pattern).split('://')[1] || '';
        var host = rest.split('/')[0].replace(/^\*\./, '');
        if (host && host !== '*' && hosts.indexOf(host) === -1) hosts.push(host);
      });
    });
    return hosts;
  }

  function filters() {
    var url = [];
    hostsFromManifest().forEach(function (host) {
      url.push({ hostEquals: host });
      url.push({ hostSuffix: '.' + host });
    });
    return url.length ? { url: url } : null;
  }

  function tell(details) {
    if (details.frameId !== 0) return;
    try {
      chrome.tabs.sendMessage(details.tabId, { type: MESSAGE }, function () {
        // No content script on this tab, or none listening. Reading the error
        // is what stops Chrome logging it.
        void chrome.runtime.lastError;
      });
    } catch (e) {
      // The tab went away between the event and the message.
    }
  }

  function init() {
    var filter = filters();
    if (!filter) return;
    chrome.webNavigation.onHistoryStateUpdated.addListener(tell, filter);
    chrome.webNavigation.onReferenceFragmentUpdated.addListener(tell, filter);
  }

  root.UENavigation = { init: init, MESSAGE: MESSAGE, hostsFromManifest: hostsFromManifest };
})(typeof self !== 'undefined' ? self : this);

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

  /* The content scripts that ask for this signal.

     Named here because the manifest cannot say it. It records which files are
     injected where, not which of them call UEDom.onNavigate, and those are
     different sets. This read its hosts off every content_scripts entry, on
     the reasoning that a filter taken from the manifest cannot drift from
     what is injected - true, and the wrong invariant. What must not drift is
     who is LISTENING, and on x.com and twitter.com nobody is: the scripts
     injected there have no route listener at all.

     That is not a free mistake. Measured: an MV3 worker is terminated after
     about 30 seconds idle, and one history.pushState woke it every time, 3
     out of 3. X is nothing but pushState, so every click that changed the
     route paid a full cold start of the worker to deliver a message no one
     receives.

     The hosts are still read out of the manifest, so the filter cannot drift
     from where these files are actually injected. The list below is checked
     against the files on disk by the suite, so a feature that starts calling
     onNavigate without being named here fails the suite rather than going
     quiet - which is the failure this whole module exists because of. */
  var LISTENERS = ['features/blur-panels/content.js'];

  /* A match pattern's host becomes two filters because webNavigation ANDs
     the fields of one: the bare host, and anything under it. hostSuffix on
     its own would also match a host merely ending in those characters, which
     is too loose for deciding who to talk to. */
  function hostsFromManifest() {
    var scripts = (chrome.runtime.getManifest().content_scripts || []);
    var hosts = [];
    scripts.forEach(function (entry) {
      var listens = (entry.js || []).some(function (file) {
        return LISTENERS.indexOf(file) !== -1;
      });
      if (!listens) return;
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

  root.UENavigation = {
    init: init,
    MESSAGE: MESSAGE,
    hostsFromManifest: hostsFromManifest,
    LISTENERS: LISTENERS
  };
})(typeof self !== 'undefined' ? self : this);

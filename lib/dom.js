/* DOM helpers shared by the content scripts. Classic script. */
(function (root) {
  'use strict';

  /* Run cb once now and again on every batch of DOM mutations, coalesced to
     one call per animation frame. Returns a disconnect function.
     Every feature here reacts to an SPA that rebuilds nodes constantly, so a
     single shared observer shape keeps the cost predictable. */
  function observe(cb) {
    var scheduled = false;
    function run() {
      scheduled = false;
      try { cb(); } catch (e) { console.error('[UtilityExtension]', e); }
    }
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(run);
    }
    var mo = new MutationObserver(schedule);
    function start() {
      mo.observe(document.documentElement, { childList: true, subtree: true });
      schedule();
    }
    if (document.documentElement) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
    return function () { mo.disconnect(); };
  }

  /* Fires on SPA route changes: pushState/replaceState and back/forward.

     This used to wrap history.pushState and listen for its own event, and it
     never fired once. A content script runs in an isolated world: its
     `history` is a separate wrapper around the same object, so the function
     it replaces is the copy the page never calls. The bug was invisible
     because the mutation observer above catches the DOM churn a route change
     usually brings - and a route that only restyles the layout brings none.

     So the signal comes from the service worker, which sees these through
     chrome.webNavigation (lib/navigation.js) because it is the extension's
     own code and not the page's. popstate is kept alongside it: it does
     reach an isolated world, and it arrives without a round trip through the
     worker. Both may fire for one navigation, so a callback has to be safe
     to run twice - redetecting a panel is. */
  function onNavigate(cb) {
    window.addEventListener('popstate', cb);
    window.addEventListener('hashchange', cb);
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener(function (msg) {
        if (msg && msg.type === 'ue:navigate') cb();
      });
    }
  }

  // Wait for the first element matching selector, giving up after timeoutMs.
  function waitFor(selector, timeoutMs) {
    return new Promise(function (resolve) {
      var found = document.querySelector(selector);
      if (found) return resolve(found);
      var timer = setTimeout(function () {
        mo.disconnect();
        resolve(null);
      }, timeoutMs || 3000);
      var mo = new MutationObserver(function () {
        var el = document.querySelector(selector);
        if (!el) return;
        clearTimeout(timer);
        mo.disconnect();
        resolve(el);
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    });
  }

  // querySelectorAll over a list of selectors, skipping ones the site has
  // since removed or that the user typed wrong.
  function queryAll(selectors) {
    var out = [];
    (selectors || []).forEach(function (sel) {
      if (!sel || !sel.trim()) return;
      try {
        Array.prototype.push.apply(out, document.querySelectorAll(sel));
      } catch (e) {
        console.warn('[UtilityExtension] invalid selector:', sel);
      }
    });
    return out;
  }

  root.UEDom = {
    observe: observe,
    onNavigate: onNavigate,
    waitFor: waitFor,
    queryAll: queryAll
  };
})(typeof self !== 'undefined' ? self : this);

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

  // Fires on SPA route changes: pushState/replaceState, back/forward, and
  // YouTube's own navigation event.
  function onNavigate(cb) {
    ['pushState', 'replaceState'].forEach(function (name) {
      var original = history[name];
      if (original.__ueWrapped) return;
      var wrapped = function () {
        var result = original.apply(this, arguments);
        window.dispatchEvent(new Event('ue:navigate'));
        return result;
      };
      wrapped.__ueWrapped = true;
      history[name] = wrapped;
    });
    window.addEventListener('ue:navigate', cb);
    window.addEventListener('popstate', cb);
    window.addEventListener('yt-navigate-finish', cb);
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

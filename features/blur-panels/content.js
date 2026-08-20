/* Blur the side panel on ChatGPT, Claude and Perplexity, revealing it on hover.

   Detection is deliberately shape-based rather than a list of class names:
   these sites ship obfuscated, frequently-changing markup, so a hardcoded
   selector is a guaranteed future breakage. A user-supplied selector always
   wins when one is configured in Options. */
(function () {
  'use strict';

  var CLASS = 'ue-blur-panel';

  // Elements that plausibly are a side panel. Narrowed by geometry below.
  var CANDIDATE_SELECTOR = [
    'nav',
    'aside',
    '[role="navigation"]',
    '[data-testid*="sidebar" i]',
    '[class*="sidebar" i]',
    '[id*="sidebar" i]',
    '[class*="side-nav" i]'
  ].join(',');

  var settings = null;
  var stopObserving = null;

  function siteKey() {
    var host = location.hostname;
    if (host.indexOf('claude.ai') !== -1) return 'claude';
    if (host.indexOf('perplexity.ai') !== -1) return 'perplexity';
    return 'chatgpt';
  }

  function configuredSelectors() {
    var selectors = (settings.selectors || {})[siteKey()] || [];
    return selectors.filter(function (s) { return s && s.trim(); });
  }

  /* A side panel is tall, narrow, and pinned to one edge of the viewport. */
  function looksLikePanel(el) {
    var rect = el.getBoundingClientRect();
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    if (rect.height < vh * 0.6) return false;
    if (rect.width < 120 || rect.width > Math.min(480, vw * 0.45)) return false;
    var hugsLeft = rect.left <= 100;
    var hugsRight = rect.right >= vw - 100;
    if (!hugsLeft && !hugsRight) return false;
    return getComputedStyle(el).visibility !== 'hidden';
  }

  function detect() {
    var configured = configuredSelectors();
    if (configured.length) return UEDom.queryAll(configured);

    var best = null;
    var candidates = document.querySelectorAll(CANDIDATE_SELECTOR);
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      // An ancestor already chosen wins; blurring both is wasted work and
      // nested filters compound the blur.
      if (el.closest('.' + CLASS)) continue;
      if (!looksLikePanel(el)) continue;
      var rect = el.getBoundingClientRect();
      var area = rect.width * rect.height;
      if (!best || area > best.area) best = { el: el, area: area };
    }
    return best ? [best.el] : [];
  }

  function tagged() {
    return Array.prototype.slice.call(document.querySelectorAll('.' + CLASS));
  }

  function clear() {
    tagged().forEach(function (el) { el.classList.remove(CLASS); });
  }

  function applyStyleVars() {
    var root = document.documentElement;
    root.style.setProperty('--ue-blur-radius', (settings.radius || 6) + 'px');
    root.setAttribute('data-ue-blur-hover', settings.hoverReveal ? 'on' : 'off');
  }

  function sync() {
    if (!settings || !settings.enabled) return;
    // Re-detecting on every mutation batch would mean a layout read per frame.
    // While the panel we already tagged is still on the page, there is nothing
    // to do.
    var current = tagged();
    if (current.length && current.every(function (el) { return el.isConnected; })) return;
    clear();
    detect().forEach(function (el) { el.classList.add(CLASS); });
  }

  function apply(next) {
    settings = next;
    if (!settings.enabled) {
      if (stopObserving) { stopObserving(); stopObserving = null; }
      clear();
      document.documentElement.removeAttribute('data-ue-blur-hover');
      return;
    }
    applyStyleVars();
    // Selector or radius may have changed; re-run detection from scratch.
    clear();
    if (!stopObserving) stopObserving = UEDom.observe(sync);
    else sync();
  }

  function redetect() { clear(); sync(); }

  UEDom.onNavigate(redetect);

  /* Resize fires many times per second while a window is dragged, and each
     redetect costs a layout read per candidate. Only the geometry once the
     drag settles matters, so the work is deferred until then. */
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(redetect, 150);
  });

  UEStore.get('blurPanels').then(apply);
  UEStore.subscribe('blurPanels', apply);
})();

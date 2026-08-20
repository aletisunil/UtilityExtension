/* Hide promoted posts on x.com / twitter.com. */
(function () {
  'use strict';

  var HIDDEN_CLASS = 'ue-x-hidden';
  var SEEN_ATTR = 'data-ue-x-seen';
  var ROW_SELECTOR = '[data-testid="cellInnerDiv"]';
  var TWEET_SELECTOR = 'article[data-testid="tweet"]';
  // X's own wrapper around promoted content. The most durable hook available;
  // the class names around it are obfuscated and change constantly.
  var PROMOTED_SELECTOR = '[data-testid="placementTracking"]';

  var settings = null;
  var hiddenCount = 0;
  var stopObserving = null;

  function labelMatches(article, labels) {
    if (!labels.length) return false;
    var spans = article.querySelectorAll('span');
    for (var i = 0; i < spans.length; i++) {
      // Only leaf spans, and exact text only. Substring matching would hide
      // any real post containing the word "Ad".
      if (spans[i].children.length) continue;
      var text = spans[i].textContent.trim();
      if (text && labels.indexOf(text) !== -1) return true;
    }
    return false;
  }

  function matchesExtra(article, selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var sel = (selectors[i] || '').trim();
      if (!sel) continue;
      try {
        if (article.matches(sel) || article.querySelector(sel)) return true;
      } catch (e) {
        console.warn('[UtilityExtension] invalid X selector:', sel);
      }
    }
    return false;
  }

  function isPromoted(article) {
    if (article.querySelector(PROMOTED_SELECTOR)) return true;
    if (article.closest(PROMOTED_SELECTOR)) return true;
    if (labelMatches(article, settings.labels || [])) return true;
    if (matchesExtra(article, settings.extraSelectors || [])) return true;
    return false;
  }

  function scan() {
    if (!settings || !settings.enabled) return;
    var articles = document.querySelectorAll(TWEET_SELECTOR + ':not([' + SEEN_ATTR + '])');
    for (var i = 0; i < articles.length; i++) {
      var article = articles[i];
      if (!isPromoted(article)) continue;
      article.setAttribute(SEEN_ATTR, '1');
      // Hide the whole timeline row so the gap collapses too.
      (article.closest(ROW_SELECTOR) || article).classList.add(HIDDEN_CLASS);
      hiddenCount++;
    }
  }

  function unhideAll() {
    document.querySelectorAll('.' + HIDDEN_CLASS).forEach(function (el) {
      el.classList.remove(HIDDEN_CLASS);
    });
    document.querySelectorAll('[' + SEEN_ATTR + ']').forEach(function (el) {
      el.removeAttribute(SEEN_ATTR);
    });
    hiddenCount = 0;
  }

  function apply(next) {
    settings = next;
    if (settings.enabled) {
      // Settings may have changed which posts count as promoted, so every
      // article is judged again from scratch. Un-hiding first matters: a rule
      // the user has just removed must release the posts it was hiding, and
      // clearing only the seen marker would leave them hidden until a reload.
      unhideAll();
      if (!stopObserving) stopObserving = UEDom.observe(scan);
      else scan();
    } else if (stopObserving) {
      stopObserving();
      stopObserving = null;
      unhideAll();
    }
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === 'ue:x-ads:count') {
      sendResponse({ count: hiddenCount });
    }
  });

  UEStore.get('xAds').then(apply);
  UEStore.subscribe('xAds', apply);
})();

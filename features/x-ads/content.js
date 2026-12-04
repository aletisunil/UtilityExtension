/* Hide promoted posts on x.com / twitter.com. */
(function () {
  'use strict';

  var HIDDEN_CLASS = 'ue-x-hidden';
  var SEEN_ATTR = 'data-ue-x-seen';
  /* Recorded already. Separate from SEEN_ATTR, and deliberately not cleared
     when the posts are judged again: the two answer different questions.
     SEEN_ATTR is "is this hidden", which a settings change invalidates;
     this is "is this in the log", which a settings change does not. */
  var LOGGED_ATTR = 'data-ue-x-logged';
  /* X's own wrapper around promoted content. The most durable hook available;
     the class names around it are obfuscated and change constantly.
     Only ever tested as an ANCESTOR of the article. X reuses this same testid
     *inside* ordinary posts for the media/video player, so asking whether the
     article contains one hides organic posts that merely have a video. The two
     cases nest in opposite directions:
       promoted  placementTracking > cellInnerDiv > article
       organic   article > ... > placementTracking   (media player) */
  var PROMOTED_SELECTOR = '[data-testid="placementTracking"]';
  var TAG = '[UtilityExtension][x-ads]';

  var settings = null;
  var hiddenCount = 0;
  var stopObserving = null;

  /* ------------------------------------------------------------ matching
     Each rule returns the element that triggered it rather than a boolean,
     so the record can name the exact node that got a post hidden. */

  /* Authored text: the post's own words, a quoted post's words, the composer.
     X marks every block of them with a lang attribute, which its own chrome -
     where the "Promoted" label lives - never carries. Excluding them is what
     keeps this rule off organic posts: without it a post whose text is just
     "Ad" is indistinguishable from a promoted one and gets hidden. */
  var AUTHORED = '[lang]:not(html), [contenteditable="true"]';

  function labelMatch(article, labels) {
    if (!labels.length) return null;
    var spans = article.querySelectorAll('span');
    for (var i = 0; i < spans.length; i++) {
      // Only leaf spans, and exact text only. Substring matching would hide
      // any real post containing the word "Ad".
      if (spans[i].children.length) continue;
      if (spans[i].closest(AUTHORED)) continue;
      var text = spans[i].textContent.trim();
      if (text && labels.indexOf(text) !== -1) {
        return { rule: 'label', detail: text, node: spans[i] };
      }
    }
    return null;
  }

  function extraMatch(article, selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var sel = (selectors[i] || '').trim();
      if (!sel) continue;
      try {
        if (article.matches(sel)) {
          return { rule: 'extraSelector', detail: sel, node: article };
        }
        var found = article.querySelector(sel);
        if (found) return { rule: 'extraSelector', detail: sel, node: found };
      } catch (e) {
        console.warn(TAG + ' invalid X selector:', sel);
      }
    }
    return null;
  }

  // The rule that catches this post, or null if nothing does. Rules are tried
  // in the order they are cheapest and most trustworthy.
  function matchReason(article) {
    var node = article.closest(PROMOTED_SELECTOR);
    if (node) {
      return { rule: 'placementTracking-ancestor', detail: PROMOTED_SELECTOR, node: node };
    }
    return labelMatch(article, settings.labels || []) ||
      extraMatch(article, settings.extraSelectors || []);
  }

  /* --------------------------------------------------------------- record

     What was hidden is reported to the service worker, which keeps a capped
     list in storage.local for the settings page to show. Nothing is printed to
     the page console: the timeline hides a lot and DevTools is the wrong place
     to go looking for it. */

  /* Chain of data-testid values from the article down to the matched node.
     This is the part worth reading: a label hit at
     "tweet > User-Name" is a real promoted byline, while one at
     "tweet > tweetText" is a post whose own text happened to say "Ad". */
  function testidPath(node, article) {
    var parts = [];
    var el = node;
    while (el && parts.length < 8) {
      var id = el.getAttribute && el.getAttribute('data-testid');
      if (id) parts.unshift(id);
      if (el === article) break;
      el = el.parentElement;
    }
    return parts.join(' > ') || '(no data-testid ancestors)';
  }

  function entryFor(article, reason) {
    var permalink = UEXPost.permalinkOf(article);
    var author = UEXPost.authorOf(article, permalink);
    return {
      at: Date.now(),
      name: author.name,
      handle: author.handle,
      permalink: permalink,
      rule: reason.rule,
      detail: reason.detail,
      where: testidPath(reason.node, article)
    };
  }

  /* ------------------------------------------------- promoted trends

     The sidebar sells space too. A promoted trend sits in the "What's
     happening" card among the real ones and reads, in X's own chrome rather
     than in anybody's text, "Promoted by <advertiser>".

     Only the one trend is hidden, never the card around it: the card also
     holds the real trends, and taking the whole thing out is the business of
     an interface-cleanup feature, which this is not. */

  var TREND_SELECTOR = '[data-testid="trend"]';
  // "Promoted", or "Promoted by FOX One". Anchored, so a trend about a post
  // that was promoted somewhere is not swept up by the word alone.
  var PROMOTED_LABEL = /^promoted(\s+by\s+\S.*)?$/i;

  /* The element carrying the promoted marker, or null. Authored text is
     excluded for the same reason as in a post: a trending phrase can be any
     words at all, "Promoted" among them. */
  function promotedMarkerIn(trend) {
    var walker = document.createTreeWalker(trend, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      var text = node.nodeValue.trim();
      if (!text || !PROMOTED_LABEL.test(text)) continue;
      var el = node.parentElement;
      if (!el || el.closest(AUTHORED)) continue;
      return { node: el, text: text };
    }
    return null;
  }

  function trendReason(trend) {
    var wrapper = trend.closest(PROMOTED_SELECTOR);
    if (wrapper) {
      return { rule: 'promotedTrend-placementTracking', detail: PROMOTED_SELECTOR, node: wrapper };
    }
    var marker = promotedMarkerIn(trend);
    if (marker) {
      return { rule: 'promotedTrend-label', detail: marker.text, node: marker.node };
    }
    return null;
  }

  /* What the trend says, for the record. The marker line is dropped so the
     entry names the advertised thing rather than repeating "Promoted by". */
  function trendTitle(trend, reason) {
    var parts = [];
    var blocks = trend.querySelectorAll('span, div');
    for (var i = 0; i < blocks.length && parts.length < 3; i++) {
      if (blocks[i].children.length) continue;
      var text = blocks[i].textContent.trim();
      if (!text || PROMOTED_LABEL.test(text)) continue;
      if (parts.indexOf(text) === -1) parts.push(text);
    }
    return parts.join(' · ').slice(0, 80) || '(unnamed trend)';
  }

  /* The sidebar re-renders constantly and hands back new nodes for the same
     trend, so the seen marker alone would log one ad over and over. These
     entries carry no permalink for the store to dedupe on either. */
  var loggedTrends = Object.create(null);

  function recordTrend(trend, reason) {
    var title = trendTitle(trend, reason);
    if (loggedTrends[title]) return;
    loggedTrends[title] = true;
    pending.push({
      at: Date.now(),
      name: title,
      handle: '',
      permalink: '',
      rule: reason.rule,
      detail: reason.detail,
      where: testidPath(reason.node, trend)
    });
    if (!flushTimer) flushTimer = setTimeout(flush, 500);
  }

  /* Batched: a single scroll can hide several posts, and one message per
     batch keeps the service worker from waking up per post. */
  var pending = [];
  var flushTimer = null;

  function flush() {
    flushTimer = null;
    if (!pending.length) return;
    var batch = pending;
    pending = [];
    try {
      chrome.runtime.sendMessage({ type: 'ue:x-ads:hidden', entries: batch }, function () {
        // Reading lastError keeps Chrome from logging "no response" for a
        // message the worker deliberately does not answer.
        void chrome.runtime.lastError;
      });
    } catch (e) {
      // The extension was reloaded or updated while this page stayed open.
      // The page keeps hiding posts; only the record stops.
    }
  }

  /* Once per element per page.

     The store dedupes a log by permalink, which covers the same post seen in
     two tabs - but a promoted unit often has no permalink at all, because it
     exists only inside the timeline and has no page of its own, and those
     are kept rather than collapsed into one another. So every re-judge used
     to add another row for each of them: turning the feature off and on
     again, or adding one ad label, recorded the whole screen a second time.
     The element is the same element, so it is what the marker goes on. */
  function record(article, reason) {
    if (article.hasAttribute(LOGGED_ATTR)) return;
    article.setAttribute(LOGGED_ATTR, reason.rule);
    pending.push(entryFor(article, reason));
    if (!flushTimer) flushTimer = setTimeout(flush, 500);
  }

  /* ---------------------------------------------------------------- scan */

  function scanPosts() {
    var articles = document.querySelectorAll(
        UEXPost.TWEET_SELECTOR + ':not([' + SEEN_ATTR + '])');
    for (var i = 0; i < articles.length; i++) {
      var article = articles[i];
      var reason = matchReason(article);
      if (!reason) continue;
      if (settings.log !== false) record(article, reason);
      article.setAttribute(SEEN_ATTR, reason.rule);
      // Hide the whole timeline row so the gap collapses too.
      UEXPost.rowOf(article).classList.add(HIDDEN_CLASS);
      hiddenCount++;
    }
  }

  function scanTrends() {
    if (settings.promotedTrends === false) return;
    var trends = document.querySelectorAll(
        TREND_SELECTOR + ':not([' + SEEN_ATTR + '])');
    for (var i = 0; i < trends.length; i++) {
      var trend = trends[i];
      var reason = trendReason(trend);
      if (!reason) continue;
      if (settings.log !== false) recordTrend(trend, reason);
      trend.setAttribute(SEEN_ATTR, reason.rule);
      trend.classList.add(HIDDEN_CLASS);
      hiddenCount++;
    }
  }

  function scan() {
    if (!settings || !settings.enabled) return;
    scanPosts();
    scanTrends();
  }

  function unhideAll() {
    document.querySelectorAll('.' + HIDDEN_CLASS).forEach(function (el) {
      el.classList.remove(HIDDEN_CLASS);
    });
    document.querySelectorAll('[' + SEEN_ATTR + ']').forEach(function (el) {
      el.removeAttribute(SEEN_ATTR);
    });
    /* loggedTrends and LOGGED_ATTR are left alone on purpose. They are the
       record of what has been reported, not of what is hidden, and a trend
       carries no permalink for the store to dedupe on - so clearing them
       here is what logged the same promoted trend again on every settings
       change, once per change, for as long as the tab stayed open. */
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

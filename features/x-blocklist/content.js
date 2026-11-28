/* Hides posts by who wrote them, from the fetched blocklists plus whatever the
   user added by hand.

   Two things keep this honest, because a fetched list is somebody else's
   judgement about other people:
     - A post is only matched on a handle actually read off its byline. A post
       with no byline to read matches nothing; treating an empty handle as a
       match would hide the whole timeline.
     - On a blocked account's own profile you went there on purpose, so nothing
       is hidden there.
   The default action collapses a post to a one-line stub naming who it was,
   which you can click open. Silent removal is available but is not the
   default: a list of a few thousand names will hold some you would not have
   picked, and you never find out about the ones you cannot see. */
(function () {
  'use strict';

  var TAG = '[UtilityExtension][x-blocklist]';
  var SEEN_ATTR = 'data-ue-x-blocked-seen';
  var HANDLE_ATTR = 'data-ue-x-blocked-handle';
  var COLLAPSE_CLASS = 'ue-x-blocked';
  var HIDE_CLASS = 'ue-x-blocked-hidden';
  var SHOWN_CLASS = 'ue-x-blocked-shown';

  var settings = null;
  var blocked = Object.create(null);  // from the fetched lists
  var extra = Object.create(null);    // added by hand
  var allowed = Object.create(null);  // never hidden
  var hiddenCount = 0;
  var stopObserving = null;

  function toSet(list) {
    var set = Object.create(null);
    (list || []).forEach(function (h) {
      var key = String(h || '').trim().replace(/^@+/, '').toLowerCase();
      if (key) set[key] = true;
    });
    return set;
  }

  /* Why this post is hidden, or null. The allowlist is checked first so it can
     override a fetched list without the list having to be edited. */
  function matchFor(handleKey) {
    if (!handleKey || allowed[handleKey]) return null;
    if (extra[handleKey]) return 'your list';
    if (blocked[handleKey]) return 'fetched list';
    return null;
  }

  // The profile page of the account itself: /<handle> and its sub-tabs.
  function onOwnProfile(handleKey) {
    var first = location.pathname.split('/')[1] || '';
    return first.toLowerCase() === handleKey;
  }

  /* ---------------------------------------------------------------- record */

  var pending = [];
  var flushTimer = null;

  function flush() {
    flushTimer = null;
    if (!pending.length) return;
    var batch = pending;
    pending = [];
    try {
      chrome.runtime.sendMessage({ type: 'ue:x-blocklist:hidden', entries: batch }, function () {
        // Reading lastError stops Chrome logging "no response" for a message
        // the worker deliberately does not answer.
        void chrome.runtime.lastError;
      });
    } catch (e) {
      // The extension was reloaded while this page stayed open. The page keeps
      // hiding posts; only the record stops.
    }
  }

  function record(article, handleKey, source) {
    var permalink = UEXPost.permalinkOf(article);
    var author = UEXPost.authorOf(article, permalink);
    pending.push({
      at: Date.now(),
      name: author.name,
      handle: author.handle || '@' + handleKey,
      permalink: permalink,
      rule: 'blocklist',
      detail: source,
      where: ''
    });
    if (!flushTimer) flushTimer = setTimeout(flush, 500);
  }

  /* ------------------------------------------------------------------ scan */

  function scan() {
    if (!settings || !settings.enabled) return;
    var collapse = settings.action !== 'hide';

    var articles = document.querySelectorAll(
      UEXPost.TWEET_SELECTOR + ':not([' + SEEN_ATTR + '])');

    for (var i = 0; i < articles.length; i++) {
      var article = articles[i];
      var handleKey = UEXPost.handleKeyOf(article);

      /* No byline yet. The post is left unmarked rather than cleared, so the
         next pass judges it again once X has filled the byline in. */
      if (!handleKey) continue;

      article.setAttribute(SEEN_ATTR, handleKey);

      var source = matchFor(handleKey);
      if (!source || onOwnProfile(handleKey)) continue;

      var row = UEXPost.rowOf(article);
      row.setAttribute(HANDLE_ATTR, handleKey);
      row.classList.add(collapse ? COLLAPSE_CLASS : HIDE_CLASS);

      if (settings.log !== false) record(article, handleKey, source);
      hiddenCount++;
    }
  }

  function clearAll() {
    var marked = document.querySelectorAll(
      '.' + COLLAPSE_CLASS + ', .' + HIDE_CLASS + ', [' + SEEN_ATTR + ']');
    Array.prototype.forEach.call(marked, function (el) {
      el.classList.remove(COLLAPSE_CLASS, HIDE_CLASS, SHOWN_CLASS);
      el.removeAttribute(SEEN_ATTR);
      el.removeAttribute(HANDLE_ATTR);
    });
    hiddenCount = 0;
  }

  function apply() {
    if (!settings) return;

    if (settings.enabled) {
      /* The lists or the action may have changed, so every post is judged from
         scratch. Clearing first matters: a handle just added to the allowlist
         has to be released, and dropping only the seen marker would leave it
         hidden until a reload. */
      clearAll();
      if (!stopObserving) stopObserving = UEDom.observe(scan);
      else scan();
    } else if (stopObserving) {
      stopObserving();
      stopObserving = null;
      clearAll();
    }
  }

  /* --------------------------------------------------- click a stub to open

     Capture phase, and the event stops there: the stub sits on top of X's own
     row, and letting the click through would open the post it is hiding. */
  document.addEventListener('click', function (e) {
    if (!(e.target instanceof Element)) return;
    var row = e.target.closest('.' + COLLAPSE_CLASS);
    // A click inside an already-opened post belongs to the post.
    if (!row || row.classList.contains(SHOWN_CLASS)) return;
    e.preventDefault();
    e.stopPropagation();
    row.classList.add(SHOWN_CLASS);
  }, true);

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === 'ue:x-blocklist:count') {
      sendResponse({ count: hiddenCount });
    }
  });

  /* -------------------------------------------------------------- settings */

  function readSettings(value) {
    settings = value;
    extra = toSet(value.extra);
    allowed = toSet(value.allow);
    apply();
  }

  function readCache(cache) {
    blocked = toSet(cache.handles);
    apply();
  }

  Promise.all([UEStore.get('xBlocklist'), UEStore.getBlocklist()])
    .then(function (both) {
      settings = both[0];
      extra = toSet(both[0].extra);
      allowed = toSet(both[0].allow);
      blocked = toSet(both[1].handles);
      apply();
    })
    .catch(function (e) {
      console.warn(TAG + ' could not read settings:', e);
    });

  UEStore.subscribe('xBlocklist', readSettings);
  UEStore.subscribeBlocklist(readCache);
})();

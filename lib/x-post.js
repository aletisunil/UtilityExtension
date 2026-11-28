/* Reading a post on x.com: who wrote it, and where it lives. Used by the ad
   hider and by the blocklist, which have to agree on the author of a post or
   one of them hides the wrong thing.

   Nothing here touches X's generated class names. Classic script. */
(function (root) {
  'use strict';

  var TWEET_SELECTOR = 'article[data-testid="tweet"]';
  var ROW_SELECTOR = '[data-testid="cellInnerDiv"]';

  /* The post's own URL. Taken in DOM order, which puts this post's timestamp
     link ahead of anything inside a quoted post, and only accepting a bare
     /<handle>/status/<id>: the "analytics", "photo/1" and "likes" links under
     the same post point at sub-pages rather than at the post itself. */
  function permalinkOf(article) {
    var links = article.querySelectorAll('a[href*="/status/"]');
    for (var i = 0; i < links.length; i++) {
      if (/^\/[A-Za-z0-9_]{1,15}\/status\/\d+$/.test(links[i].pathname)) {
        return links[i].href;
      }
    }
    return '';
  }

  /* Display name and @handle. The byline reads "Name@handle·2h" once the
     markup is flattened to text, so the name is whatever precedes the @.
     Promoted posts sometimes drop the handle from the byline, and then the
     permalink still carries it. */
  function authorOf(article, permalink) {
    var block = article.querySelector('[data-testid="User-Name"]');
    var text = block ? block.textContent.trim() : '';
    var at = text.indexOf('@');
    var name = (at === -1 ? text : text.slice(0, at)).trim();
    var match = text.match(/@([A-Za-z0-9_]{1,15})/);
    var handle = match ? '@' + match[1] : '';

    if (!handle) {
      var link = permalink === undefined ? permalinkOf(article) : permalink;
      if (link) {
        var path = link.split('/status/')[0].split('/');
        handle = '@' + path[path.length - 1];
      }
    }
    return { name: name.slice(0, 80), handle: handle };
  }

  /* The handle on its own, lowercased and without the @, which is the form a
     blocklist is written in. X treats handles case-insensitively.
     Empty when the post has no byline to read, and a caller must not take that
     for a match: every post would be one. */
  function handleKeyOf(article) {
    var handle = authorOf(article).handle;
    return handle ? handle.slice(1).toLowerCase() : '';
  }

  /* The timeline row around a post. Hiding the row rather than the article
     collapses the gap the post leaves behind; on a permalink page there is no
     row and the article itself is the most that can go. */
  function rowOf(article) {
    return article.closest(ROW_SELECTOR) || article;
  }

  root.UEXPost = {
    TWEET_SELECTOR: TWEET_SELECTOR,
    ROW_SELECTOR: ROW_SELECTOR,
    permalinkOf: permalinkOf,
    authorOf: authorOf,
    handleKeyOf: handleKeyOf,
    rowOf: rowOf
  };
})(typeof self !== 'undefined' ? self : this);

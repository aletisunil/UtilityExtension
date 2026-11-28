/* Shared default settings. Classic script: works in the service worker,
   in content scripts, and in extension pages. Load before lib/storage.js. */
(function (root) {
  'use strict';

  root.UE_DEFAULTS = {
    xAds: {
      enabled: true,
      // Extra CSS selectors the user can paste in when X changes its markup.
      extraSelectors: [],
      // Exact label text that marks a promoted post. Exact match only.
      labels: ['Ad', 'Promoted', 'Sponsored'],
      /* The sidebar sells space too: a promoted trend sits in "What's
         happening" among the real ones. Only that one trend is hidden, never
         the card around it. */
      promotedTrends: true,
      // Record every hidden post - author, handle, link, and the rule that
      // caught it - so the settings page can show what was taken out of the
      // timeline. The list lives in storage.local, capped and device-local.
      log: true
    },
    redirector: {
      enabled: true,
      // Intentionally empty. The extension ships no opinion about where any
      // site should be routed; every rule is typed in by the user.
      rules: [],
      // Mail clients and social sites rewrite outbound links to point at their
      // own tracker first, so a rule never sees the real destination. On by
      // default: without it a rule works when you paste a link but silently
      // does nothing when you click the same link in Gmail.
      followLinkWrappers: true
    },
    blurPanels: {
      enabled: true,
      radius: 6,
      hoverReveal: true,
      selectors: {
        chatgpt: [],
        claude: [],
        perplexity: []
      }
    },
    cleantab: {
      enabled: true
    },

    /* Hide posts by their author, from lists fetched over the network plus
       whatever the user adds by hand. The one source shipped here is the
       public "blocked for AI reply" list: accounts people have reported for
       posting AI-generated replies. It is a crowdsourced judgement about other
       people, so the default action is to collapse a post to a one-line stub
       naming who it was rather than to remove it silently - a list like this
       will hold names you would not have picked, and a silent hide is exactly
       the kind of misfire you never find out about. */
    xBlocklist: {
      enabled: true,
      sources: ['https://blockedforaireply.levels.io/api/usernames.txt'],
      // Handles typed in by the user. Merged with every source.
      extra: [],
      // Never hidden, whatever any source says. Wins over all of the above.
      allow: [],
      action: 'collapse', // 'collapse' | 'hide'
      refreshHours: 12,
      log: true
    }
  };

  // Namespaces stored in chrome.storage.sync. CleanTab's wallpaper is a big
  // base64 data URL and lives in storage.local instead (see lib/storage.js).
  root.UE_NAMESPACES = Object.keys(root.UE_DEFAULTS);
})(typeof self !== 'undefined' ? self : this);

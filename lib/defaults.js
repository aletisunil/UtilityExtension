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
      labels: ['Ad', 'Promoted', 'Sponsored']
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
    youtube: {
      enabled: true,
      playerBtn: true,
      thumbBtn: true,
      removeBtn: true,
      saveBtn: true,
      // YouTube's own menu copy. Settings, not code, so a wording or locale
      // change is a one-line edit in Options.
      labels: {
        watchLater: ['Save to Watch later', 'Watch later'],
        save: ['Save to playlist', 'Save'],
        remove: ['Remove from', 'Delete from']
      }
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
    }
  };

  // Namespaces stored in chrome.storage.sync. CleanTab's wallpaper is a big
  // base64 data URL and lives in storage.local instead (see lib/storage.js).
  root.UE_NAMESPACES = Object.keys(root.UE_DEFAULTS);
})(typeof self !== 'undefined' ? self : this);

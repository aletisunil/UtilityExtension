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
    /* The new tab page, replaced with a blank one and whatever wallpaper you
       put on it.

       The switch here controls the wallpaper, and only the wallpaper. Whether
       the page is replaced at all is chrome_url_overrides in the manifest,
       which Chrome fixes when the extension loads and no setting can reach -
       so this is one switch that cannot keep the whole of its promise, and
       the settings page says so rather than pretending otherwise. */
    cleantab: {
      enabled: true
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
    /* Tracking parameters stripped out of a URL before the request is sent.

       Deny by default: a parameter is removed only because it is named in one
       of these lists, so a name this extension has never heard of is always
       left alone. That is what makes it safe to run on every site rather than
       on a curated handful - the failure mode of a blanket rule is a broken
       link on some site nobody tested, and there is no way to notice it. */
    cleanlinks: {
      enabled: true,

      /* Safe to remove anywhere. Two kinds: the utm_* analytics convention,
         which is pasted in by whoever shared the link, and per-vendor click
         identifiers, which are keyed to where the click came from rather than
         to where it lands. Both turn up on domains that have nothing to do
         with the vendor, so neither needs a host to be scoped to. */
      global: [
        'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
        'utm_id', 'utm_name', 'utm_cid', 'utm_reader', 'utm_social',
        'fbclid', 'gclid', 'dclid', 'gclsrc', 'wbraid', 'gbraid',
        'msclkid', 'ttclid', 'twclid', 'igshid', 'igsh', 'yclid',
        'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'vero_id', 'oly_enc_id',
        'mkt_tok', 'epik', 'rb_clickid', 's_cid', 'ICID'
      ],

      /* Short names that mean one thing on one site and something else
         everywhere else. These are removed only on the hosts they are paired
         with: "si" is a share token on YouTube, but "t" there is a timestamp,
         and stripping it globally would quietly break every link to a moment
         in a video. Each entry is { hosts: [...], params: [...] }; a host
         matches its own subdomains too. */
      scoped: [
        { hosts: ['youtube.com', 'youtu.be', 'music.youtube.com'], params: ['si', 'pp', 'feature'] },
        { hosts: ['x.com', 'twitter.com'], params: ['t', 's', 'ref_src', 'ref_url'] },
        { hosts: ['open.spotify.com'], params: ['si', 'nd', '_branch_match_id'] },
        { hosts: ['instagram.com'], params: ['img_index'] },
        { hosts: ['amazon.com', 'amazon.co.uk', 'amazon.de', 'amazon.in'],
          params: ['ref', 'ref_', 'psc', 'pd_rd_r', 'pd_rd_w', 'pd_rd_wg', 'pf_rd_p', 'pf_rd_r', 'th'] },
        { hosts: ['ebay.com'], params: ['hash', 'var', '_trkparms', '_trksid'] },
        { hosts: ['reddit.com'], params: ['share_id', 'correlation_id', 'ref_campaign', 'ref_source'] }
      ],

      /* Hosts where nothing is touched at all, whatever the lists above say.
         Sign-in, consent and payment flows carry live state in the query
         string, and a stripped parameter there is not a tidier URL - it is a
         failed login with no way to tell what went wrong. The named
         parameters are safe by the deny-by-default rule, but the cost of
         being wrong on these hosts is high enough to skip them outright. */
      skip: [
        'accounts.google.com',
        'login.microsoftonline.com',
        'appleid.apple.com',
        'checkout.stripe.com',
        'paypal.com'
      ],

      // Record what was stripped from which URL, so a link that breaks can be
      // traced to the parameter that went missing. Device-local, capped.
      log: true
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

  // Namespaces stored in chrome.storage.sync. The logs and the fetched
  // blocklist are caches rather than settings and live in storage.local
  // instead (see lib/storage.js).
  root.UE_NAMESPACES = Object.keys(root.UE_DEFAULTS);
})(typeof self !== 'undefined' ? self : this);

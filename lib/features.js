/* Feature registry: the single source of truth for what the popup and the
   options page list, and in what order. */
(function (root) {
  'use strict';

  root.UE_FEATURES = [
    {
      ns: 'xAds',
      name: 'Hide X promoted posts',
      blurb: 'Removes sponsored posts from the timeline.',
      sites: 'x.com'
    },
    {
      ns: 'cleantab',
      name: 'Clean new tab',
      blurb: 'Blank new tab with your own wallpaper.',
      sites: 'New tab'
    },
    {
      ns: 'redirector',
      name: 'URL redirector',
      blurb: 'Rewrites URLs using rules you define.',
      sites: 'Your rules'
    },
    {
      ns: 'youtube',
      name: 'YouTube shortcuts',
      blurb: 'One-click Watch later and save buttons.',
      sites: 'youtube.com'
    },
    {
      ns: 'blurPanels',
      name: 'Blur AI side panels',
      blurb: 'Blurs the chat sidebar until you hover it.',
      sites: 'chatgpt.com, claude.ai, perplexity.ai'
    }
  ];
})(typeof self !== 'undefined' ? self : this);

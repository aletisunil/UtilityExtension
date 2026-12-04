/* Feature registry: the single source of truth for what the popup and the
   settings page list, in what order, and where each one lives.

   Most of what this extension does is to X. Rather than giving each of those
   a row of its own in both surfaces, they share one: the settings page keeps
   a single "X" entry whose page holds all four, and the popup lists them under
   one heading. Either way their names drop the "X" that would otherwise repeat
   on every line.

   Two shapes here, for two jobs:
     UE_PAGES     what the settings rail shows, one entry per page
     UE_FEATURES  every feature, each naming the page it is settled on */
(function (root) {
  'use strict';

  // Groups are what the popup puts its headings from.
  root.UE_GROUPS = [
    { id: 'x', name: 'X', blurb: 'x.com, twitter.com' },
    { id: 'elsewhere', name: 'Elsewhere', blurb: '' }
  ];

  /* Pages are what the settings rail puts its entries from. A page holding
     more than one feature gets a heading and a jump bar; a page holding one
     just shows it. */
  root.UE_PAGES = [
    {
      id: 'x',
      name: 'X',
      blurb: 'Everything this extension does to x.com and twitter.com. ' +
        'Each part below switches on and off on its own.'
    },
    { id: 'cleantab', name: 'Clean new tab' },
    { id: 'redirector', name: 'URL redirector' },
    { id: 'blurPanels', name: 'Blur AI side panels' },
    { id: 'cleanlinks', name: 'Clean links' }
  ];

  root.UE_FEATURES = [
    {
      ns: 'xAds',
      page: 'x',
      group: 'x',
      name: 'Hide promoted posts',
      blurb: 'Removes sponsored posts from the timeline.',
      sites: 'x.com'
    },
    {
      ns: 'xBlocklist',
      page: 'x',
      group: 'x',
      name: 'Blocked accounts',
      blurb: 'Hides posts by accounts on a list you keep or fetch.',
      sites: 'x.com'
    },
    {
      ns: 'cleantab',
      page: 'cleantab',
      group: 'elsewhere',
      name: 'Clean new tab',
      blurb: 'Blank new tab with your own wallpaper.',
      sites: 'New tab'
    },
    {
      ns: 'redirector',
      page: 'redirector',
      group: 'elsewhere',
      name: 'URL redirector',
      blurb: 'Rewrites URLs using rules you define.',
      sites: 'Your rules'
    },
    {
      ns: 'blurPanels',
      page: 'blurPanels',
      group: 'elsewhere',
      name: 'Blur AI side panels',
      blurb: 'Blurs the chat sidebar until you hover it.',
      sites: 'chatgpt.com, claude.ai, perplexity.ai'
    },
    {
      ns: 'cleanlinks',
      page: 'cleanlinks',
      group: 'elsewhere',
      name: 'Clean links',
      blurb: 'Strips tracking parameters out of URLs.',
      sites: 'Every site'
    }
  ];

  // The features of one group, in registry order. The popup renders its
  // headings by walking UE_GROUPS and calling this, so it cannot drift from
  // the registry or show a feature twice.
  root.ueFeaturesIn = function (groupId) {
    return root.UE_FEATURES.filter(function (f) { return f.group === groupId; });
  };

  // The features settled on one page, in registry order. Same contract for the
  // settings rail.
  root.ueFeaturesOn = function (pageId) {
    return root.UE_FEATURES.filter(function (f) { return f.page === pageId; });
  };
})(typeof self !== 'undefined' ? self : this);

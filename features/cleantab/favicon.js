/* Which Chrome logo the tab strip gets.

   This is script rather than two `<link>`s with `media` because Chrome does
   not implement media-based favicon selection. Measured, on Chrome 158: a
   link carrying `media` is skipped entirely, so a page declaring only
   media-qualified icons gets no icon at all and falls back to the extension's
   own - the one thing this page exists to avoid. Declaring an unconditional
   icon alongside them does not help either; Chrome takes the unconditional
   one whatever the scheme is. Safari and Firefox do honour `media`, which is
   what makes the broken version look correct when you read it.

   So the page ships one icon link and this corrects it. Running from `<head>`
   it wins the race against Chrome's own favicon fetch, which is scheduled at
   low priority - in testing the light file is never requested in dark mode.
   If it ever loses that race the worst case is one wasted request, because
   the href change is still what Chrome ends up honouring. */
'use strict';

(() => {
  const link = document.querySelector('link[rel~="icon"]');
  if (!link) return;

  const dark = matchMedia('(prefers-color-scheme: dark)');

  const apply = () => {
    const want = dark.matches ? 'chrome-logo-dark.png' : 'chrome-logo.png';
    // Only touch the attribute on a real change: reassigning the same href
    // makes Chrome re-fetch and re-paint the icon for nothing.
    if (!link.getAttribute('href').endsWith(want)) link.setAttribute('href', want);
  };

  apply();
  // The tab stays open across a theme change, so this has to keep up.
  dark.addEventListener('change', apply);
})();

/* Service worker entry point. Classic worker so the same plain scripts load
   here, in content scripts, and in the extension pages. */
'use strict';

importScripts(
  'lib/defaults.js',
  'lib/storage.js',
  'lib/match.js',
  'features/redirector/background.js'
);

self.UERedirector.init();

chrome.runtime.onInstalled.addListener(function (details) {
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage();
  }
});

console.log('[UtilityExtension] service worker ready');

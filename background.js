/* Service worker entry point. Classic worker so the same plain scripts load
   here, in content scripts, and in the extension pages. */
'use strict';

importScripts(
  'lib/defaults.js',
  'lib/storage.js',
  'lib/match.js',
  'lib/navigation.js',
  'features/redirector/background.js',
  'features/cleanlinks/background.js',
  'features/x-ads/background.js',
  'features/x-blocklist/background.js'
);

self.UENavigation.init();
self.UERedirector.init();
self.UECleanLinks.init();
self.UEXAdsLog.init();
self.UEXBlocklist.init();

chrome.runtime.onInstalled.addListener(function (details) {
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage();
  }
  self.UEStore.pruneRemovedNamespaces().then(function (dropped) {
    if (dropped.length) {
      console.log('[UtilityExtension] cleared settings for removed features:', dropped.join(', '));
    }
  });
  /* Settings that only ever held a copy of the shipped default, written by
     an earlier UEStore.set that merged its patch over the defaults. Until
     they go, the lists this version ships - tracking parameters, ad labels,
     blocklist sources - cannot reach anyone who already has the extension. */
  self.UEStore.pruneDefaultedKeys().then(function (dropped) {
    if (dropped.length) {
      console.log('[UtilityExtension] settings back on the shipped defaults:', dropped.join(', '));
    }
  });
  self.UEStore.pruneRemovedLocalKeys().then(function (dropped) {
    if (dropped.length) {
      console.log('[UtilityExtension] cleared local data for removed features:', dropped.join(', '));
    }
  });
});

console.log('[UtilityExtension] service worker ready');

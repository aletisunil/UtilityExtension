/* Writes the hidden-post log. Content scripts report what they hid and this
   is the only writer, so the read-modify-write is serialised here through one
   promise chain instead of racing between open X tabs. */
(function (root) {
  'use strict';

  var queue = Promise.resolve();

  function init() {
    chrome.runtime.onMessage.addListener(function (msg) {
      if (!msg || msg.type !== 'ue:x-ads:hidden') return;
      queue = queue
        .then(function () { return root.UEStore.logs.xAds.append(msg.entries); })
        .catch(function (e) {
          console.warn('[UtilityExtension][x-ads] could not record hidden posts:', e);
        });
      // No response: the content script does not wait for the write.
    });
  }

  root.UEXAdsLog = { init: init };
})(self);

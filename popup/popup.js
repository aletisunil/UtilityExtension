/* Popup: one master toggle per feature, plus whatever live counts are worth
   surfacing. Toggles write straight to storage; every content script is
   subscribed, so open tabs update without a reload. */
(function () {
  'use strict';

  var list = document.getElementById('feature-list');
  var status = document.getElementById('status');

  function openOptions() { chrome.runtime.openOptionsPage(); }
  document.getElementById('options-btn').addEventListener('click', openOptions);
  document.getElementById('options-link').addEventListener('click', openOptions);

  function row(feature, enabled) {
    var li = document.createElement('li');

    var info = document.createElement('div');
    info.className = 'info';
    var name = document.createElement('div');
    name.className = 'name';
    name.textContent = feature.name;
    var blurb = document.createElement('div');
    blurb.className = 'blurb';
    blurb.textContent = feature.blurb;
    info.appendChild(name);
    info.appendChild(blurb);

    var label = document.createElement('label');
    label.className = 'switch';
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!enabled;
    input.setAttribute('aria-label', feature.name);
    var track = document.createElement('span');
    track.className = 'track';
    label.appendChild(input);
    label.appendChild(track);

    input.addEventListener('change', function () {
      UEStore.set(feature.ns, { enabled: input.checked });
    });

    // The settings page writes these too, and it can be open behind the
    // popup, so the row follows storage rather than trusting its first read.
    UEStore.subscribe(feature.ns, function (value) {
      input.checked = !!value.enabled;
    });

    li.appendChild(info);
    li.appendChild(label);
    return li;
  }

  /* One section per group, in registry order. Most of this extension is
     aimed at X, so those rows sit under one heading instead of repeating the
     word on every line. */
  function groupHeading(group) {
    var li = document.createElement('li');
    li.className = 'group';
    var name = document.createElement('span');
    name.className = 'group-name';
    name.textContent = group.name;
    li.appendChild(name);
    if (group.blurb) {
      var blurb = document.createElement('span');
      blurb.className = 'group-blurb';
      blurb.textContent = group.blurb;
      li.appendChild(blurb);
    }
    return li;
  }

  UEStore.getAll().then(function (all) {
    UE_GROUPS.forEach(function (group) {
      var features = ueFeaturesIn(group.id);
      if (!features.length) return;
      list.appendChild(groupHeading(group));
      features.forEach(function (feature) {
        list.appendChild(row(feature, all[feature.ns].enabled));
      });
    });
  });

  // Ask the active tab how many promoted posts it has hidden. The message
  // goes nowhere on tabs without the content script, which is the normal case.
  chrome.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
    if (!tabs.length) return;
    chrome.tabs.sendMessage(tabs[0].id, { type: 'ue:x-ads:count' }).then(function (res) {
      if (res && typeof res.count === 'number') {
        status.textContent = res.count + ' promoted post' + (res.count === 1 ? '' : 's') + ' hidden';
      }
    }).catch(function () { /* no content script on this tab */ });
  });
})();

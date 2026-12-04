/* Settings page. Everything autosaves; content scripts pick changes up through
   chrome.storage.onChanged, so there is no apply step and no reload. */
(function () {
  'use strict';

  var toast = document.getElementById('toast');
  var toastTimer = null;

  function say(message) {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.hidden = true; }, 1600);
  }

  function debounce(fn, ms) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  function linesToList(text) {
    return text.split('\n').map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length > 0; });
  }

  function listToLines(list) { return (list || []).join('\n'); }

  // ------------------------------------------------------------- tab rail

  var tabs = document.getElementById('tabs');

  /* The rail shows pages, not features. Everything aimed at X shares one page,
     so the sidebar stays four entries long however many X features there are.

     Both the rail and the jump bar are built from the registry, so a feature
     cannot be added to the HTML and left out of the navigation, or the other
     way round. */
  var PAGES = UE_PAGES.map(function (page) { return page.id; });

  function select(pageId) {
    document.querySelectorAll('.pane').forEach(function (pane) {
      pane.classList.toggle('active', pane.id === 'pane-' + pageId);
    });
    tabs.querySelectorAll('button').forEach(function (button) {
      button.setAttribute('aria-selected', String(button.dataset.page === pageId));
    });
  }

  UE_PAGES.forEach(function (page) {
    var features = ueFeaturesOn(page.id);
    var button = document.createElement('button');
    button.type = 'button';
    button.dataset.page = page.id;
    button.textContent = page.name;
    button.setAttribute('role', 'tab');
    // What is on this page, for a page holding more than its own name.
    button.title = features.length > 1
      ? features.map(function (f) { return f.name; }).join(' \u00b7 ')
      : (features[0] ? features[0].sites : page.name);
    button.addEventListener('click', function () { go(page.id); });
    tabs.appendChild(button);
  });

  /* A page with several features gets a row of links to them. On a page as
     long as X's, the alternative is scrolling past the blocklist's log to
     reach the themes. */
  UE_PAGES.forEach(function (page) {
    var bar = document.getElementById('jump-' + page.id);
    var blurb = document.getElementById('page-' + page.id + '-blurb');
    if (blurb) blurb.textContent = page.blurb || '';
    if (!bar) return;

    ueFeaturesOn(page.id).forEach(function (feature) {
      var link = document.createElement('a');
      link.href = '#' + feature.ns;
      link.textContent = feature.name;
      bar.appendChild(link);
    });
  });

  /* The hash names either a page or a single feature. A feature selects the
     page it is on and scrolls to it, which is what makes the jump links work
     and lets a link to one feature keep working now that it shares a page. */
  function featureNamed(ns) {
    return UE_FEATURES.filter(function (f) { return f.ns === ns; })[0];
  }

  function showFromHash(scroll) {
    var id = location.hash.slice(1);

    if (PAGES.indexOf(id) !== -1) {
      select(id);
      if (scroll) window.scrollTo({ top: 0 });
      return;
    }

    var feature = featureNamed(id);
    if (!feature) {
      select(PAGES[0]);
      return;
    }

    select(feature.page);
    var target = document.getElementById('feat-' + feature.ns);
    // A page holding one feature has no section to scroll to, and is already
    // at the top of itself.
    if (!target || !scroll) return;
    var still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  }

  // Set the hash and let the one listener below do the work, so a click and a
  // typed URL take exactly the same path.
  function go(id) {
    if (location.hash.slice(1) === id) {
      showFromHash(true);
      return;
    }
    location.hash = id;
  }

  showFromHash(false);
  window.addEventListener('hashchange', function () { showFromHash(true); });

  // -------------------------------------------------------- master toggles

  /* Subscribed, not read once. The popup writes the same switches, so a
     page that only read them at load sat there showing a feature as on after
     it had been turned off next door - and the switch it showed was the one
     the user would reach for next. Every content script already follows
     storage this way; this page was the one surface that did not.

     Only the switches. The textareas beside them are left reading once on
     purpose: replacing the text under a cursor mid-edit would be worse than
     showing it stale, and the lists have no second writer. */
  document.querySelectorAll('[data-toggle]').forEach(function (input) {
    var ns = input.dataset.toggle;
    function show(value) { input.checked = !!value.enabled; }
    UEStore.get(ns).then(show);
    UEStore.subscribe(ns, show);
    input.addEventListener('change', function () {
      UEStore.set(ns, { enabled: input.checked })
        .then(function () { say(input.checked ? 'Enabled' : 'Disabled'); });
    });
  });

  // ------------------------------------------------------------ redirector

  var rulesEl = document.getElementById('rules');
  var rules = [];

  var saveRules = debounce(function () {
    UEStore.set('redirector', { rules: rules }).then(function () { say('Rules saved'); });
  }, 350);

  function field(type, value, placeholder, onInput) {
    var input = document.createElement('input');
    input.type = type;
    input.value = value === undefined || value === null ? '' : value;
    if (placeholder) input.placeholder = placeholder;
    input.addEventListener('input', function () { onInput(input.value); });
    return input;
  }

  function labelled(text, control) {
    var line = document.createElement('div');
    line.className = 'line';
    var span = document.createElement('span');
    span.textContent = text;
    line.appendChild(span);
    line.appendChild(control);
    return line;
  }

  function ruleCard(rule, index) {
    var card = document.createElement('div');
    card.className = 'rule' + (rule.enabled === false ? ' disabled' : '');

    var toggle = document.createElement('label');
    toggle.className = 'switch';
    var toggleInput = document.createElement('input');
    toggleInput.type = 'checkbox';
    toggleInput.checked = rule.enabled !== false;
    toggleInput.setAttribute('aria-label', 'Enable rule ' + (index + 1));
    var track = document.createElement('span');
    track.className = 'track';
    toggle.appendChild(toggleInput);
    toggle.appendChild(track);
    toggleInput.addEventListener('change', function () {
      rule.enabled = toggleInput.checked;
      card.classList.toggle('disabled', !toggleInput.checked);
      saveRules();
    });

    var fields = document.createElement('div');
    fields.className = 'fields';
    fields.appendChild(labelled('From', field('text', rule.match, '*://example.com/*', function (v) {
      rule.match = v; saveRules();
    })));
    fields.appendChild(labelled('To', field('text', rule.target, 'https://reader.example/{url}', function (v) {
      rule.target = v; saveRules();
    })));

    var opts = document.createElement('div');
    opts.className = 'opts';

    var minLabel = document.createElement('label');
    minLabel.appendChild(document.createTextNode('Min path segments'));
    minLabel.appendChild(field('number', rule.minPathSegments || 0, '', function (v) {
      rule.minPathSegments = Math.max(0, Number(v) || 0); saveRules();
    }));
    opts.appendChild(minLabel);

    var remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.title = 'Delete rule';
    remove.setAttribute('aria-label', 'Delete rule ' + (index + 1));
    remove.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
      'stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/>' +
      '<line x1="6" y1="6" x2="18" y2="18"/></svg>';
    remove.addEventListener('click', function () {
      rules.splice(index, 1);
      renderRules();
      saveRules();
    });

    card.appendChild(toggle);
    card.appendChild(fields);
    card.appendChild(remove);
    card.appendChild(opts);
    return card;
  }

  function renderRules() {
    rulesEl.textContent = '';
    if (!rules.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No rules yet. Nothing is redirected until you add one.';
      rulesEl.appendChild(empty);
      return;
    }
    rules.forEach(function (rule, index) { rulesEl.appendChild(ruleCard(rule, index)); });
  }

  function addRule(rule) {
    rules.push(Object.assign({
      enabled: true, match: '', target: '', minPathSegments: 0
    }, rule || {}));
    renderRules();
    saveRules();
  }

  document.getElementById('add-rule').addEventListener('click', function () { addRule(); });

  // A one-click starting point. Kept as an action the user takes, not as a
  // default the extension ships with.
  document.getElementById('add-example').addEventListener('click', function () {
    addRule({
      match: '*://medium.com/*',
      target: 'https://freedium-mirror.cfd/{url}',
      minPathSegments: 2
    });
  });

  var followWrappers = document.getElementById('follow-wrappers');

  UEStore.get('redirector').then(function (value) {
    rules = value.rules || [];
    renderRules();
    followWrappers.checked = value.followLinkWrappers !== false;
  });

  followWrappers.addEventListener('change', function () {
    UEStore.set('redirector', { followLinkWrappers: followWrappers.checked })
      .then(function () { say('Saved'); });
  });

  // ----------------------------------------------------------------- x ads

  var xLabels = document.getElementById('x-labels');
  var xSelectors = document.getElementById('x-selectors');
  var xTrends = document.getElementById('x-trends');
  var xLog = document.getElementById('x-log');
  var xLogList = document.getElementById('x-log-list');
  var xLogCount = document.getElementById('x-log-count');

  var saveX = debounce(function () {
    UEStore.set('xAds', {
      labels: linesToList(xLabels.value),
      extraSelectors: linesToList(xSelectors.value)
    }).then(function () { say('Saved'); });
  }, 350);

  UEStore.get('xAds').then(function (value) {
    xLabels.value = listToLines(value.labels);
    xSelectors.value = listToLines(value.extraSelectors);
    xTrends.checked = value.promotedTrends !== false;
    xLog.checked = value.log !== false;
  });

  xLabels.addEventListener('input', saveX);
  xSelectors.addEventListener('input', saveX);

  xTrends.addEventListener('change', function () {
    UEStore.set('xAds', { promotedTrends: xTrends.checked })
      .then(function () { say(xTrends.checked ? 'Hiding promoted trends' : 'Promoted trends left alone'); });
  });

  xLog.addEventListener('change', function () {
    UEStore.set('xAds', { log: xLog.checked })
      .then(function () { say(xLog.checked ? 'Recording hidden posts' : 'Recording stopped'); });
  });

  /* The list of hidden posts. Written by the service worker as X tabs report
     what they hid, so it is re-rendered on every storage change and the page
     fills in while an X tab is open next to it. */

  function ago(ms) {
    var seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (seconds < 60) return 'just now';
    var minutes = Math.round(seconds / 60);
    if (minutes < 60) return minutes + 'm ago';
    var hours = Math.round(minutes / 60);
    if (hours < 24) return hours + 'h ago';
    return Math.round(hours / 24) + 'd ago';
  }

  function logRow(entry) {
    var row = document.createElement('div');
    row.className = 'log-row';

    var who = document.createElement('div');
    who.className = 'log-who';
    var name = document.createElement('span');
    name.className = 'log-name';
    name.textContent = entry.name || '(no name)';
    who.appendChild(name);
    if (entry.handle) {
      var handle = document.createElement('span');
      handle.className = 'log-handle';
      handle.textContent = entry.handle;
      who.appendChild(handle);
    }
    var when = document.createElement('span');
    when.className = 'log-when';
    when.textContent = ago(entry.at);
    when.title = new Date(entry.at).toLocaleString();
    who.appendChild(when);

    var link = document.createElement('div');
    link.className = 'log-link';
    if (entry.permalink) {
      var a = document.createElement('a');
      a.href = entry.permalink;
      a.target = '_blank';
      a.rel = 'noreferrer noopener';
      a.textContent = entry.permalink;
      link.appendChild(a);
    } else {
      // Promoted units without a permalink are common: the post exists only
      // inside the timeline and has no page of its own.
      link.textContent = 'No link - this promoted post has no page of its own.';
      link.classList.add('muted');
    }

    var meta = document.createElement('div');
    meta.className = 'log-meta';
    // The blocklist has no DOM path to report, so the field is left empty
    // rather than printed as a dangling separator.
    meta.textContent = [entry.rule, entry.detail, entry.where]
      .filter(function (part) { return part; }).join(' \u00b7 ');

    row.appendChild(who);
    row.appendChild(link);
    row.appendChild(meta);
    return row;
  }

  /* Both the ad hider and the blocklist keep a log of the same shape, and the
     settings page shows them the same way. */
  function renderLog(listEl, countEl, log, emptyText) {
    countEl.textContent = log.length ? '(' + log.length + ')' : '';
    listEl.textContent = '';
    if (!log.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = emptyText;
      listEl.appendChild(empty);
      return;
    }
    log.forEach(function (entry) { listEl.appendChild(logRow(entry)); });
  }

  function renderXLog(log) {
    renderLog(xLogList, xLogCount, log,
      'Nothing recorded yet. Open x.com and scroll; hidden posts show up here.');
  }

  UEStore.logs.xAds.get().then(renderXLog);
  UEStore.logs.xAds.subscribe(renderXLog);

  document.getElementById('x-log-clear').addEventListener('click', function () {
    UEStore.logs.xAds.clear().then(function () {
      renderXLog([]);
      say('List cleared');
    });
  });


  // ------------------------------------------------------ blocked accounts

  var blSources = document.getElementById('bl-sources');
  var blExtra = document.getElementById('bl-extra');
  var blAllow = document.getElementById('bl-allow');
  var blHours = document.getElementById('bl-hours');
  var blLog = document.getElementById('bl-log');
  var blStatus = document.getElementById('bl-sources-status');
  var blLogList = document.getElementById('bl-log-list');
  var blLogCount = document.getElementById('bl-log-count');

  var saveBlocklist = debounce(function () {
    UEStore.set('xBlocklist', {
      sources: linesToList(blSources.value),
      extra: linesToList(blExtra.value),
      allow: linesToList(blAllow.value),
      refreshHours: Math.min(168, Math.max(1, Number(blHours.value) || 12))
    }).then(function () { say('Saved'); });
  }, 500);

  UEStore.get('xBlocklist').then(function (value) {
    blSources.value = listToLines(value.sources);
    blExtra.value = listToLines(value.extra);
    blAllow.value = listToLines(value.allow);
    blHours.value = value.refreshHours;
    blLog.checked = value.log !== false;
    document.querySelectorAll('#bl-action input').forEach(function (radio) {
      radio.checked = radio.value === (value.action === 'hide' ? 'hide' : 'collapse');
    });
  });

  blSources.addEventListener('input', saveBlocklist);
  blExtra.addEventListener('input', saveBlocklist);
  blAllow.addEventListener('input', saveBlocklist);
  blHours.addEventListener('input', saveBlocklist);

  document.querySelectorAll('#bl-action input').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (!radio.checked) return;
      UEStore.set('xBlocklist', { action: radio.value })
        .then(function () { say(radio.value === 'hide' ? 'Blocked posts removed' : 'Blocked posts collapsed'); });
    });
  });

  blLog.addEventListener('change', function () {
    UEStore.set('xBlocklist', { log: blLog.checked })
      .then(function () { say(blLog.checked ? 'Recording blocked posts' : 'Recording stopped'); });
  });

  /* Per-source state: how many handles it gave, when, and why not if it
     failed. A source that cannot be reached keeps the handles it last gave,
     and this is where that shows up. */
  function renderBlocklistStatus(cache) {
    blStatus.textContent = '';

    if (!cache.sources || !cache.sources.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = cache.at
        ? 'No list URLs configured. Nothing is blocked except the handles you add by hand.'
        : 'Not fetched yet.';
      blStatus.appendChild(empty);
      return;
    }

    cache.sources.forEach(function (source) {
      var row = document.createElement('div');
      row.className = 'source-row' + (source.error ? ' failed' : '');

      var url = document.createElement('div');
      url.className = 'source-url';
      url.textContent = source.url;

      var meta = document.createElement('div');
      meta.className = 'source-meta';
      if (source.error) {
        meta.textContent = 'Could not fetch: ' + source.error +
          (source.count ? ' · still using ' + source.count + ' handles from ' + ago(source.at) : '');
      } else {
        meta.textContent = source.count.toLocaleString() + ' handles · ' + ago(source.at);
      }

      row.appendChild(url);
      row.appendChild(meta);
      blStatus.appendChild(row);
    });

    var total = document.createElement('div');
    total.className = 'source-total';
    total.textContent = (cache.handles || []).length.toLocaleString() +
      ' accounts blocked in total';
    blStatus.appendChild(total);
  }

  UEStore.getBlocklist().then(renderBlocklistStatus);
  UEStore.subscribeBlocklist(renderBlocklistStatus);

  var blRefresh = document.getElementById('bl-refresh');
  blRefresh.addEventListener('click', function () {
    blRefresh.disabled = true;
    blRefresh.textContent = 'Fetching…';
    chrome.runtime.sendMessage({ type: 'ue:x-blocklist:refresh' }, function (res) {
      blRefresh.disabled = false;
      blRefresh.textContent = 'Refresh now';
      if (res && res.ok) {
        renderBlocklistStatus(res.cache);
        say('Lists refreshed');
      } else {
        say('Could not refresh');
      }
    });
  });

  function renderBlocklistLog(log) {
    renderLog(blLogList, blLogCount, log,
      'Nothing blocked yet. Open x.com and scroll; blocked posts show up here.');
  }

  UEStore.logs.xBlocklist.get().then(renderBlocklistLog);
  UEStore.logs.xBlocklist.subscribe(renderBlocklistLog);

  document.getElementById('bl-log-clear').addEventListener('click', function () {
    UEStore.logs.xBlocklist.clear().then(function () {
      renderBlocklistLog([]);
      say('List cleared');
    });
  });

  // ----------------------------------------------------------- blur panels

  var blurRadius = document.getElementById('blur-radius');
  var blurRadiusValue = document.getElementById('blur-radius-value');
  var blurHover = document.getElementById('blur-hover');
  var blurChatgpt = document.getElementById('blur-sel-chatgpt');
  var blurClaude = document.getElementById('blur-sel-claude');
  var blurPerplexity = document.getElementById('blur-sel-perplexity');

  var saveBlur = debounce(function () {
    UEStore.set('blurPanels', {
      radius: Number(blurRadius.value),
      hoverReveal: blurHover.checked,
      selectors: {
        chatgpt: linesToList(blurChatgpt.value),
        claude: linesToList(blurClaude.value),
        perplexity: linesToList(blurPerplexity.value)
      }
    }).then(function () { say('Saved'); });
  }, 350);

  UEStore.get('blurPanels').then(function (value) {
    blurRadius.value = value.radius;
    blurRadiusValue.textContent = value.radius + 'px';
    blurHover.checked = !!value.hoverReveal;
    blurChatgpt.value = listToLines(value.selectors.chatgpt);
    blurClaude.value = listToLines(value.selectors.claude);
    blurPerplexity.value = listToLines(value.selectors.perplexity);
  });

  blurRadius.addEventListener('input', function () {
    blurRadiusValue.textContent = blurRadius.value + 'px';
    saveBlur();
  });
  blurHover.addEventListener('change', saveBlur);
  blurChatgpt.addEventListener('input', saveBlur);
  blurClaude.addEventListener('input', saveBlur);
  blurPerplexity.addEventListener('input', saveBlur);

  // ------------------------------------------------------------- clean tab

  var preview = document.getElementById('wallpaper-preview');

  function renderWallpaper() {
    UEStore.getWallpaper().then(function (dataUrl) {
      if (dataUrl) {
        preview.style.backgroundImage = 'url(' + dataUrl + ')';
        preview.textContent = '';
      } else {
        preview.style.backgroundImage = '';
        preview.textContent = 'No wallpaper set.';
      }
    });
  }

  document.getElementById('wallpaper-clear').addEventListener('click', function () {
    UEStore.clearWallpaper().then(function () {
      renderWallpaper();
      say('Wallpaper removed');
    });
  });

  /* Redrawn on change, because the upload happens on the new tab page and
     not here: without this the preview stays stale until the settings page
     is reloaded. */
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && changes[UEStore.WALLPAPER_KEY]) renderWallpaper();
  });

  renderWallpaper();

  // ----------------------------------------------------------- clean links

  var clGlobal = document.getElementById('cl-global');
  var clSkip = document.getElementById('cl-skip');
  var clScopedEl = document.getElementById('cl-scoped');
  var clLog = document.getElementById('cl-log');
  var clLogList = document.getElementById('cl-log-list');
  var clLogCount = document.getElementById('cl-log-count');
  var clRejected = document.getElementById('cl-rejected');
  var clTrouble = document.getElementById('cl-trouble');

  var clScoped = [];

  /* What the lists mean is decided in one place - the feature's own module -
     so the settings page never has its own idea of which names are usable.
     It is a service-worker script, so the page reaches it through the
     background page rather than loading a second copy. */
  function clValidate(config) {
    return chrome.runtime.sendMessage({ type: 'ue:cleanlinks:validate', config: config })
      .catch(function () { return null; });
  }

  function renderRejected(bad) {
    if (!bad || !bad.length) {
      clRejected.hidden = true;
      clRejected.textContent = '';
      return;
    }
    clRejected.hidden = false;
    clRejected.textContent = 'Not usable as parameter names, so they are ignored: ' +
      bad.join(', ') + '. Chrome matches these against standard form encoding, ' +
      'so a name needing escapes cannot be removed reliably.';
  }

  /* Whether the lists are actually in force. The rules live in Chrome rather
     than in this page, and Chrome can decline them - so a settings page that
     only ever shows what was typed will show a feature that looks switched on
     and running while nothing is being cleaned. That is not a hypothetical:
     it shipped once, and the only sign of it was a line in the service
     worker console. */
  function renderTrouble(answer) {
    var refused = answer && answer.expected > 0 && answer.installed === 0;
    var trimmed = answer && answer.dropped > 0;
    if (!refused && !trimmed) {
      clTrouble.hidden = true;
      clTrouble.textContent = '';
      return;
    }
    clTrouble.hidden = false;
    clTrouble.textContent = refused
      ? 'Chrome is not holding these rules, so nothing is being cleaned' +
        (answer.error ? ': ' + answer.error : '.')
      : answer.dropped + (answer.dropped === 1 ? ' name is' : ' names are') +
        ' past the number of rules Chrome will hold and were left out. They ' +
        'are still removed when they arrive on a link alongside a name that fits.';
  }

  function renderAnswer(answer) {
    renderRejected(answer && answer.rejected);
    renderTrouble(answer);
  }

  var saveCleanlinks = debounce(function () {
    var patch = {
      global: linesToList(clGlobal.value),
      skip: linesToList(clSkip.value),
      scoped: clScoped
    };
    UEStore.set('cleanlinks', patch).then(function () {
      say('Saved');
      return clValidate(patch);
    }).then(renderAnswer);
  }, 350);

  function scopeCard(entry, index) {
    var card = document.createElement('div');
    card.className = 'rule pair';

    var fields = document.createElement('div');
    fields.className = 'fields';
    fields.appendChild(labelled('On these hosts',
      field('text', (entry.hosts || []).join(', '), 'youtube.com, youtu.be', function (v) {
        entry.hosts = v.split(',').map(function (h) { return h.trim(); })
          .filter(function (h) { return h; });
        saveCleanlinks();
      })));
    fields.appendChild(labelled('Remove',
      field('text', (entry.params || []).join(', '), 'si, feature', function (v) {
        entry.params = v.split(',').map(function (x) { return x.trim(); })
          .filter(function (x) { return x; });
        saveCleanlinks();
      })));

    var remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.title = 'Delete pairing';
    remove.setAttribute('aria-label', 'Delete pairing ' + (index + 1));
    remove.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
      'stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/>' +
      '<line x1="6" y1="6" x2="18" y2="18"/></svg>';
    remove.addEventListener('click', function () {
      clScoped.splice(index, 1);
      renderScoped();
      saveCleanlinks();
    });

    card.appendChild(fields);
    card.appendChild(remove);
    return card;
  }

  function renderScoped() {
    clScopedEl.textContent = '';
    if (!clScoped.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No pairings. Only the list above is removed, and only where it is safe anywhere.';
      clScopedEl.appendChild(empty);
      return;
    }
    clScoped.forEach(function (entry, index) {
      clScopedEl.appendChild(scopeCard(entry, index));
    });
  }

  document.getElementById('cl-add-scope').addEventListener('click', function () {
    clScoped.push({ hosts: [], params: [] });
    renderScoped();
  });

  UEStore.get('cleanlinks').then(function (value) {
    clGlobal.value = listToLines(value.global);
    clSkip.value = listToLines(value.skip);
    clScoped = (value.scoped || []).map(function (entry) {
      return { hosts: (entry.hosts || []).slice(), params: (entry.params || []).slice() };
    });
    clLog.checked = value.log !== false;
    renderScoped();
    return clValidate(value);
  }).then(renderAnswer);

  clGlobal.addEventListener('input', saveCleanlinks);
  clSkip.addEventListener('input', saveCleanlinks);

  clLog.addEventListener('change', function () {
    UEStore.set('cleanlinks', { log: clLog.checked })
      .then(function () { say(clLog.checked ? 'Recording cleaned links' : 'Recording stopped'); });
  });

  /* The cleaned-links log has a shape of its own - a URL and a list of
     parameter names, not an author and a post - so it gets its own row rather
     than being bent into logRow's. */
  function cleanlinkRow(entry) {
    var row = document.createElement('div');
    row.className = 'log-row';

    var who = document.createElement('div');
    who.className = 'log-who';
    var names = document.createElement('span');
    names.className = 'log-name';
    names.textContent = 'removed ' + (entry.removed || []).join(', ');
    who.appendChild(names);
    var when = document.createElement('span');
    when.className = 'log-when';
    when.textContent = ago(entry.at);
    when.title = new Date(entry.at).toLocaleString();
    who.appendChild(when);

    var link = document.createElement('div');
    link.className = 'log-link';
    var a = document.createElement('a');
    a.href = entry.url;
    a.target = '_blank';
    a.rel = 'noreferrer noopener';
    a.textContent = entry.url;
    link.appendChild(a);

    var meta = document.createElement('div');
    meta.className = 'log-meta';
    meta.textContent = (entry.kept && entry.kept.length)
      ? 'kept ' + entry.kept.join(', ')
      : 'no other parameters';

    row.appendChild(who);
    row.appendChild(link);
    row.appendChild(meta);
    return row;
  }

  function renderCleanlinksLog(log) {
    clLogCount.textContent = log.length ? '(' + log.length + ')' : '';
    clLogList.textContent = '';
    if (!log.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Nothing recorded yet. Open a link carrying a tracking parameter.';
      clLogList.appendChild(empty);
      return;
    }
    log.forEach(function (entry) { clLogList.appendChild(cleanlinkRow(entry)); });
  }

  UEStore.logs.cleanlinks.get().then(renderCleanlinksLog);
  UEStore.logs.cleanlinks.subscribe(renderCleanlinksLog);

  document.getElementById('cl-log-clear').addEventListener('click', function () {
    UEStore.logs.cleanlinks.clear().then(function () {
      renderCleanlinksLog([]);
      say('List cleared');
    });
  });
})();

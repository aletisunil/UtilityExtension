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
  // The rail follows the popup's order, with the redirector first: it is the
  // only feature that needs real configuration.
  var ORDER = ['redirector', 'xAds', 'youtube', 'blurPanels', 'cleantab'];

  function select(ns) {
    document.querySelectorAll('.pane').forEach(function (pane) {
      pane.classList.toggle('active', pane.id === 'pane-' + ns);
    });
    tabs.querySelectorAll('button').forEach(function (button) {
      button.setAttribute('aria-selected', String(button.dataset.ns === ns));
    });
    location.hash = ns;
  }

  ORDER.forEach(function (ns) {
    var feature = UE_FEATURES.filter(function (f) { return f.ns === ns; })[0];
    var button = document.createElement('button');
    button.type = 'button';
    button.dataset.ns = ns;
    button.textContent = feature.name;
    button.setAttribute('role', 'tab');
    button.addEventListener('click', function () { select(ns); });
    tabs.appendChild(button);
  });

  function selectFromHash() {
    var ns = location.hash.slice(1);
    select(ORDER.indexOf(ns) !== -1 ? ns : ORDER[0]);
  }

  selectFromHash();
  window.addEventListener('hashchange', selectFromHash);

  // -------------------------------------------------------- master toggles

  document.querySelectorAll('[data-toggle]').forEach(function (input) {
    var ns = input.dataset.toggle;
    UEStore.get(ns).then(function (value) { input.checked = !!value.enabled; });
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

  var saveX = debounce(function () {
    UEStore.set('xAds', {
      labels: linesToList(xLabels.value),
      extraSelectors: linesToList(xSelectors.value)
    }).then(function () { say('Saved'); });
  }, 350);

  UEStore.get('xAds').then(function (value) {
    xLabels.value = listToLines(value.labels);
    xSelectors.value = listToLines(value.extraSelectors);
  });

  xLabels.addEventListener('input', saveX);
  xSelectors.addEventListener('input', saveX);

  // --------------------------------------------------------------- youtube

  var ytChecks = ['playerBtn', 'thumbBtn', 'saveBtn', 'removeBtn'];
  var ytLabelKeys = ['watchLater', 'save', 'remove'];

  function ytEl(id) { return document.getElementById(id); }

  var saveYouTube = debounce(function () {
    var patch = { labels: {} };
    ytChecks.forEach(function (key) { patch[key] = ytEl('yt-' + key).checked; });
    ytLabelKeys.forEach(function (key) {
      patch.labels[key] = linesToList(ytEl('yt-lbl-' + key).value);
    });
    UEStore.set('youtube', patch).then(function () { say('Saved'); });
  }, 350);

  UEStore.get('youtube').then(function (value) {
    ytChecks.forEach(function (key) {
      var el = ytEl('yt-' + key);
      el.checked = !!value[key];
      el.addEventListener('change', saveYouTube);
    });
    ytLabelKeys.forEach(function (key) {
      var el = ytEl('yt-lbl-' + key);
      el.value = listToLines(value.labels[key]);
      el.addEventListener('input', saveYouTube);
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

  // -------------------------------------------------------------- cleantab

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

  renderWallpaper();
})();

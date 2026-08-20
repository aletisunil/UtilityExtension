/* YouTube shortcuts: one-click Watch Later, save-to-playlist, and
   remove-from-playlist, without opening the three-dot menu by hand.

   Everything is driven through YouTube's own menus rather than the Data API:
   no OAuth client, no quota, and the page's existing session is reused. The
   cost is a dependency on YouTube's markup, so the menu wording lives in
   settings and each action degrades to a visible failure rather than a silent
   one. */
(function () {
  'use strict';

  var MARK = 'data-ue-yt';

  var ICON = {
    watchLater: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
    save: '<svg viewBox="0 0 24 24"><path d="M5 4h11l3 3v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><polyline points="8 4 8 10 15 10"/></svg>',
    remove: '<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
  };

  var settings = null;
  var stopObserving = null;

  // ---------------------------------------------------------------- helpers

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function normalize(text) {
    return (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function flash(button, ok) {
    var cls = ok ? 'ue-yt-ok' : 'ue-yt-fail';
    button.classList.add(cls);
    setTimeout(function () { button.classList.remove(cls); }, 1200);
  }

  function pressEscape() {
    ['keydown', 'keyup'].forEach(function (type) {
      document.dispatchEvent(new KeyboardEvent(type, {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true
      }));
    });
  }

  // The open dropdown, or null. YouTube keeps dismissed dropdowns in the DOM
  // with aria-hidden, so presence alone is not enough.
  function openDropdown() {
    var dropdowns = document.querySelectorAll('tp-yt-iron-dropdown, ytd-popup-container tp-yt-paper-dialog');
    for (var i = 0; i < dropdowns.length; i++) {
      var el = dropdowns[i];
      if (el.getAttribute('aria-hidden') === 'true') continue;
      if (el.offsetParent === null && getComputedStyle(el).display === 'none') continue;
      return el;
    }
    return null;
  }

  function waitForDropdown(timeoutMs) {
    var deadline = Date.now() + (timeoutMs || 2000);
    return new Promise(function (resolve) {
      (function poll() {
        var found = openDropdown();
        if (found && found.querySelector('ytd-menu-service-item-renderer, tp-yt-paper-item, yt-list-item-view-model')) {
          return resolve(found);
        }
        if (Date.now() > deadline) return resolve(null);
        setTimeout(poll, 40);
      })();
    });
  }

  /* A menu entry whose text starts with one of the configured labels.
     Prefix matching, because YouTube writes "Remove from <playlist name>".

     Labels are the outer loop, so earlier labels win outright: a broad
     fallback like "Save" must never beat "Save to playlist" just because
     "Save to Watch later" happens to sit higher in the menu. */
  function findMenuItem(container, labels) {
    var items = container.querySelectorAll(
      'ytd-menu-service-item-renderer, tp-yt-paper-item, yt-list-item-view-model'
    );
    for (var j = 0; j < labels.length; j++) {
      var label = normalize(labels[j]);
      if (!label) continue;
      for (var i = 0; i < items.length; i++) {
        var text = normalize(items[i].textContent);
        if (text && text.indexOf(label) === 0) return items[i];
      }
    }
    return null;
  }

  function menuButtonFor(root) {
    return root.querySelector(
      'ytd-menu-renderer button[aria-label]:not([data-ue-btn]), ' +
      'ytd-menu-renderer yt-icon-button button:not([data-ue-btn]), ' +
      'button[aria-label*="Action menu" i]:not([data-ue-btn]), ' +
      'button[aria-label*="More actions" i]:not([data-ue-btn])'
    );
  }

  /* Open a three-dot menu and click the entry matching labels.
     Resolves true on success. Always leaves the menu closed. */
  async function invokeMenuItem(menuButton, labels) {
    if (!menuButton) return false;
    menuButton.click();
    var dropdown = await waitForDropdown();
    if (!dropdown) return false;

    var item = findMenuItem(dropdown, labels);
    if (!item) {
      console.warn('[UtilityExtension] no YouTube menu entry matched', labels);
      pressEscape();
      return false;
    }
    item.click();
    // Let YouTube act on the click before anything else touches the DOM.
    await sleep(120);
    if (openDropdown()) pressEscape();
    return true;
  }

  // ------------------------------------------------------------- actions

  /* Watch Later, cheapest route first:
       1. the native overlay toggle YouTube already renders on the thumbnail
       2. the three-dot menu entry
       3. the Save dialog, ticking the Watch later row */
  async function addToWatchLater(context) {
    var labels = settings.labels.watchLater;

    // :not([data-ue-btn]) matters: our own overlay button is labelled
    // "Add to Watch later" and would otherwise match this probe and click
    // itself.
    var native = context && context.querySelector(
      'ytd-thumbnail-overlay-toggle-button-renderer:not([data-ue-btn]), ' +
      'yt-thumbnail-overlay-toggle-view-model:not([data-ue-btn]), ' +
      'button[aria-label*="Watch later" i]:not([data-ue-btn])'
    );
    if (native) {
      var label = normalize(native.getAttribute('aria-label') || native.textContent);
      if (label.indexOf('watch later') !== -1) {
        (native.querySelector('button') || native).click();
        return true;
      }
    }

    if (context && await invokeMenuItem(menuButtonFor(context), labels)) return true;
    return saveViaDialog(context, settings.labels.watchLater);
  }

  /* Open the playlist picker and, if a target label is given, tick the row
     that matches it. Without a label the dialog is simply left open for the
     user to choose. */
  async function saveViaDialog(context, targetLabels) {
    // The context's own menu comes first: on a playlist row a page-level Save
    // button would act on the wrong video.
    var opened = context ? await invokeMenuItem(menuButtonFor(context), settings.labels.save) : false;

    if (!opened) {
      var saveButton = document.querySelector(
        'button[aria-label*="Save to playlist" i]:not([data-ue-btn]), ' +
        'ytd-menu-renderer button[aria-label="Save"]:not([data-ue-btn])'
      );
      if (saveButton) {
        saveButton.click();
        opened = true;
      }
    }
    if (!opened) return false;

    // Without a target the picker is the deliverable; finishing it is the
    // user's job, so there is nothing more to wait for.
    if (!targetLabels) return true;

    var dialog = await waitForAddToPlaylist();
    if (!dialog) return false;

    var rows = dialog.querySelectorAll('ytd-playlist-add-to-option-renderer, tp-yt-paper-checkbox');
    for (var i = 0; i < rows.length; i++) {
      var text = normalize(rows[i].textContent);
      for (var j = 0; j < targetLabels.length; j++) {
        if (text.indexOf(normalize(targetLabels[j])) !== -1) {
          rows[i].click();
          await sleep(150);
          pressEscape();
          return true;
        }
      }
    }
    pressEscape();
    return false;
  }

  function waitForAddToPlaylist(timeoutMs) {
    var deadline = Date.now() + (timeoutMs || 2500);
    return new Promise(function (resolve) {
      (function poll() {
        var dialog = document.querySelector('ytd-add-to-playlist-renderer');
        if (dialog && dialog.offsetParent !== null) return resolve(dialog);
        if (Date.now() > deadline) return resolve(null);
        setTimeout(poll, 40);
      })();
    });
  }

  function run(button, action) {
    button.disabled = true;
    Promise.resolve()
      .then(action)
      .then(function (ok) { flash(button, ok); })
      .catch(function (err) {
        console.error('[UtilityExtension]', err);
        flash(button, false);
      })
      .finally(function () { button.disabled = false; });
  }

  // ------------------------------------------------------------- injection

  function makeButton(className, icon, title, onClick) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.title = title;
    button.setAttribute('aria-label', title);
    // Marks the button as ours so the probes above never select it.
    button.setAttribute('data-ue-btn', '1');
    button.innerHTML = icon;
    button.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      run(button, onClick);
    });
    return button;
  }

  function watchPageContext() {
    return document.querySelector('ytd-watch-metadata') || document.body;
  }

  /* The right-hand player controls.

     querySelector searches descendants, but insertBefore needs a direct
     child. Newer players wrap the controls in .ytp-right-controls-left /
     -right, which makes .ytp-settings-button a grandchild of
     .ytp-right-controls - inserting relative to .ytp-right-controls itself
     then throws NotFoundError. Anchor on the gear's own parent instead. */
  function injectPlayerButtons() {
    if (!settings.playerBtn && !settings.saveBtn) return;
    var controls = document.querySelector('.ytp-right-controls');
    if (!controls) return;

    var anchor = controls.querySelector('.ytp-settings-button');
    var host = (anchor && anchor.parentNode) || controls;

    function place(variant, icon, title, action) {
      if (controls.querySelector('.' + variant)) return;
      var button = makeButton('ytp-button ue-yt-player-btn ' + variant, icon, title, action);
      if (anchor && anchor.parentNode === host) host.insertBefore(button, anchor);
      else host.appendChild(button);
    }

    if (settings.playerBtn) {
      place('ue-yt-player-watchlater', ICON.watchLater, 'Add to Watch later', function () {
        return addToWatchLater(watchPageContext());
      });
    }
    if (settings.saveBtn) {
      place('ue-yt-player-save', ICON.save, 'Save to playlist', function () {
        return saveViaDialog(watchPageContext(), null);
      });
    }
  }

  var THUMB_SELECTOR = 'ytd-thumbnail, yt-thumbnail-view-model, ytd-playlist-video-thumbnail-renderer';

  function injectThumbnailButtons() {
    if (!settings.thumbBtn) return;
    var thumbs = document.querySelectorAll(THUMB_SELECTOR + ':not([' + MARK + '])');
    for (var i = 0; i < thumbs.length; i++) {
      var thumb = thumbs[i];
      thumb.setAttribute(MARK, 'thumb');
      // The whole lockup is the context: the menu lives in the metadata row,
      // outside the thumbnail itself.
      var lockup = thumb.closest(
        'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ' +
        'ytd-grid-video-renderer, yt-lockup-view-model, ytd-playlist-video-renderer'
      ) || thumb;
      thumb.classList.add('ue-yt-thumb-host');
      thumb.appendChild(makeButton(
        'ue-yt-thumb-btn', ICON.watchLater, 'Add to Watch later',
        addToWatchLater.bind(null, lockup)
      ));
    }
  }

  function injectPlaylistRowButtons() {
    if (!settings.removeBtn && !settings.saveBtn) return;
    var rows = document.querySelectorAll('ytd-playlist-video-renderer:not([' + MARK + '-row])');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var menu = row.querySelector('ytd-menu-renderer');
      if (!menu) continue;
      row.setAttribute(MARK + '-row', '1');

      var actions = document.createElement('div');
      actions.className = 'ue-yt-row-actions';

      if (settings.saveBtn) {
        actions.appendChild(makeButton(
          'ue-yt-row-btn', ICON.save, 'Save to playlist',
          saveViaDialog.bind(null, row, null)
        ));
      }
      if (settings.removeBtn) {
        actions.appendChild(makeButton(
          'ue-yt-row-btn', ICON.remove, 'Remove from this playlist',
          (function (r) {
            return function () { return invokeMenuItem(menuButtonFor(r), settings.labels.remove); };
          })(row)
        ));
      }
      menu.parentNode.insertBefore(actions, menu);
    }
  }

  /* Each surface is isolated: this feature lives on markup YouTube changes
     without notice, and a break in the player must not stop the thumbnail and
     playlist buttons from working. */
  function safely(fn) {
    try {
      fn();
    } catch (e) {
      console.error('[UtilityExtension] youtube:', e && e.message ? e.message : e);
    }
  }

  function sync() {
    if (!settings || !settings.enabled) return;
    safely(injectPlayerButtons);
    safely(injectThumbnailButtons);
    safely(injectPlaylistRowButtons);
  }

  function removeAll() {
    document.querySelectorAll('.ue-yt-player-btn, .ue-yt-thumb-btn, .ue-yt-row-actions')
      .forEach(function (el) { el.remove(); });
    document.querySelectorAll('[' + MARK + '], [' + MARK + '-row]').forEach(function (el) {
      el.removeAttribute(MARK);
      el.removeAttribute(MARK + '-row');
      el.classList.remove('ue-yt-thumb-host');
    });
  }

  function apply(next) {
    settings = next;
    removeAll();
    if (!settings.enabled) {
      if (stopObserving) { stopObserving(); stopObserving = null; }
      return;
    }
    if (!stopObserving) stopObserving = UEDom.observe(sync);
    else sync();
  }

  UEDom.onNavigate(function () { setTimeout(sync, 200); });

  UEStore.get('youtube').then(apply);
  UEStore.subscribe('youtube', apply);
})();

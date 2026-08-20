/* Run: node test/youtube.test.js  (needs jsdom: npm install)
   The buttons drive YouTube's own menus, so the fixture emulates a menu that
   opens on click and reports which entry was chosen. */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { fakeChrome, suite, ROOT } = require('./helpers.js');

const t = suite('youtube');

const PAGE = `
<div class="ytp-right-controls"><button class="ytp-settings-button">gear</button></div>

<ytd-watch-metadata id="metadata">
  <ytd-menu-renderer><button aria-label="More actions">...</button></ytd-menu-renderer>
</ytd-watch-metadata>

<ytd-rich-item-renderer id="card">
  <ytd-thumbnail id="thumb"></ytd-thumbnail>
  <ytd-menu-renderer><button aria-label="Action menu">...</button></ytd-menu-renderer>
</ytd-rich-item-renderer>

<ytd-playlist-video-renderer id="row">
  <ytd-menu-renderer><button aria-label="Action menu">...</button></ytd-menu-renderer>
</ytd-playlist-video-renderer>`;

const MENU_ENTRIES = ['Save to Watch later', 'Save to playlist', 'Remove from Watch later', 'Report'];

const SETTINGS = {
  enabled: true, playerBtn: true, thumbBtn: true, saveBtn: true, removeBtn: true,
  labels: {
    watchLater: ['Save to Watch later', 'Watch later'],
    save: ['Save to playlist', 'Save'],
    remove: ['Remove from', 'Delete from']
  }
};

async function boot(html) {
  const dom = new JSDOM('<!DOCTYPE html><body>' + (html || PAGE) + '</body>', {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://www.youtube.com/watch?v=x'
  });
  const win = dom.window;
  win.chrome = fakeChrome({ youtube: SETTINGS });
  win.clicked = [];
  win.errors = [];
  const realError = win.console.error;
  win.console.error = function () {
    win.errors.push(Array.prototype.join.call(arguments, ' '));
    realError.apply(win.console, arguments);
  };

  // Stand in for YouTube's popup container: every three-dot button opens a
  // dropdown whose entries record which one was chosen.
  win.document.querySelectorAll('ytd-menu-renderer button').forEach(function (button) {
    button.addEventListener('click', function () {
      if (win.document.querySelector('tp-yt-iron-dropdown')) return;
      const dropdown = win.document.createElement('tp-yt-iron-dropdown');
      MENU_ENTRIES.forEach(function (text) {
        const item = win.document.createElement('ytd-menu-service-item-renderer');
        item.textContent = text;
        item.addEventListener('click', function () {
          win.clicked.push(text);
          dropdown.remove();
        });
        dropdown.appendChild(item);
      });
      win.document.body.appendChild(dropdown);
    });
  });

  ['lib/defaults.js', 'lib/storage.js', 'lib/dom.js', 'features/youtube/content.js']
    .forEach(function (file) { win.eval(fs.readFileSync(path.join(ROOT, file), 'utf8')); });

  await new Promise((resolve) => setTimeout(resolve, 60));
  return win;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

(async () => {
  const win = await boot();
  const doc = win.document;

  // --- injection ---
  t.is(!!doc.querySelector('.ytp-right-controls .ue-yt-player-btn'), true,
    'a button is injected into the player controls');
  t.is(doc.querySelectorAll('.ytp-right-controls .ue-yt-player-btn').length, 2,
    'both the watch-later and save buttons land in the player');
  t.is(doc.querySelector('.ytp-right-controls').lastElementChild.className, 'ytp-settings-button',
    'the injected buttons sit to the left of the settings gear');
  t.is(!!doc.querySelector('#thumb .ue-yt-thumb-btn'), true, 'a button is overlaid on the thumbnail');
  t.is(doc.querySelector('#thumb').classList.contains('ue-yt-thumb-host'), true,
    'the thumbnail becomes the positioning context for its overlay');
  t.is(doc.querySelectorAll('#row .ue-yt-row-actions .ue-yt-row-btn').length, 2,
    'playlist rows get save and remove buttons');

  // --- behaviour ---
  doc.querySelector('#thumb .ue-yt-thumb-btn').click();
  await settle();
  t.is(win.clicked, ['Save to Watch later'], 'the thumbnail button picks the watch later entry');

  win.clicked = [];
  doc.querySelector('.ytp-right-controls .ue-yt-player-btn:not(.ue-yt-player-save)').click();
  await settle();
  t.is(win.clicked, ['Save to Watch later'], 'the player button uses the watch page menu');

  win.clicked = [];
  doc.querySelectorAll('#row .ue-yt-row-btn')[1].click();
  await settle();
  t.is(win.clicked, ['Remove from Watch later'],
    'the row remove button matches "Remove from" by prefix');

  win.clicked = [];
  doc.querySelectorAll('#row .ue-yt-row-btn')[0].click();
  await settle();
  t.is(win.clicked, ['Save to playlist'], 'the row save button opens the playlist picker');

  // The menu must not be left hanging open after an action.
  t.is(doc.querySelectorAll('tp-yt-iron-dropdown').length, 0, 'the menu is closed again afterwards');

  // --- live toggle ---
  await win.chrome.storage.sync.set({ youtube: Object.assign({}, SETTINGS, { enabled: false }) });
  await new Promise((resolve) => setTimeout(resolve, 60));
  t.is(doc.querySelectorAll('.ue-yt-player-btn, .ue-yt-thumb-btn, .ue-yt-row-actions').length, 0,
    'disabling removes every injected button');

  // ------------------------------------------------------------------ //
  // Newer YouTube players split the right-hand controls into sub-containers.
  // .ytp-settings-button is then a grandchild of .ytp-right-controls, and
  // inserting relative to .ytp-right-controls itself throws
  // NotFoundError: the node before which the new node is to be inserted is
  // not a child of this node.
  // ------------------------------------------------------------------ //
  const NESTED_PLAYER = `
    <div class="ytp-right-controls">
      <div class="ytp-right-controls-left"><button class="ytp-subtitles-button">cc</button></div>
      <div class="ytp-right-controls-right">
        <button class="ytp-settings-button">gear</button>
        <button class="ytp-fullscreen-button">fs</button>
      </div>
    </div>
    <ytd-watch-metadata id="metadata">
      <ytd-menu-renderer><button aria-label="More actions">...</button></ytd-menu-renderer>
    </ytd-watch-metadata>`;

  const nested = await boot(NESTED_PLAYER);
  const ndoc = nested.document;

  t.is(nested.errors, [], 'the nested player layout injects without throwing');
  t.is(ndoc.querySelectorAll('.ue-yt-player-btn').length, 2,
    'both player buttons are injected when the controls are nested');

  const gear = ndoc.querySelector('.ytp-settings-button');
  t.is(gear.previousElementSibling.className.includes('ue-yt-player-save'), true,
    'the buttons land immediately before the settings gear, inside its own container');
  t.is(ndoc.querySelector('.ytp-right-controls-right').contains(
    ndoc.querySelector('.ue-yt-player-btn')), true,
    'the buttons go into the sub-container that holds the gear, not the outer wrapper');

  // Re-running must not duplicate them.
  ndoc.querySelector('.ytp-right-controls-right').appendChild(ndoc.createElement('span'));
  await new Promise((resolve) => setTimeout(resolve, 80));
  t.is(ndoc.querySelectorAll('.ue-yt-player-btn').length, 2, 'a later DOM change does not duplicate them');

  t.done();
})();

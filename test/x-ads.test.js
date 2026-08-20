/* Run: node test/x-ads.test.js  (needs jsdom: npm install)
   Exercises the content script against realistic timeline markup. */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { fakeChrome, suite, ROOT } = require('./helpers.js');

const t = suite('x-ads');

const TIMELINE = `
<div id="timeline">
  <div data-testid="cellInnerDiv" id="row-normal">
    <article data-testid="tweet"><span>A perfectly ordinary post</span></article>
  </div>

  <div data-testid="cellInnerDiv" id="row-placement">
    <div data-testid="placementTracking">
      <article data-testid="tweet"><span>Buy this thing</span></article>
    </div>
  </div>

  <div data-testid="cellInnerDiv" id="row-label">
    <article data-testid="tweet">
      <div><span>Promoted</span></div>
      <span>Sponsored copy here</span>
    </article>
  </div>

  <div data-testid="cellInnerDiv" id="row-ad-word">
    <article data-testid="tweet"><span>Ad astra, per aspera</span></article>
  </div>

  <div data-testid="cellInnerDiv" id="row-custom">
    <article data-testid="tweet"><div class="totally-new-ad-wrapper"><span>Future markup</span></div></article>
  </div>
</div>`;

async function run(settings) {
  const dom = new JSDOM('<!DOCTYPE html><body>' + TIMELINE + '</body>', {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'https://x.com/home'
  });
  const win = dom.window;
  win.chrome = fakeChrome({ xAds: settings });

  ['lib/defaults.js', 'lib/storage.js', 'lib/dom.js', 'features/x-ads/content.js'].forEach(function (file) {
    win.eval(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  });

  // Let the storage promise settle and the observer's frame run.
  await new Promise((resolve) => setTimeout(resolve, 60));
  return win;
}

function hiddenIds(win) {
  return Array.from(win.document.querySelectorAll('.ue-x-hidden'))
    .map((el) => el.id).sort();
}

(async () => {
  let win = await run({ enabled: true, labels: ['Ad', 'Promoted', 'Sponsored'], extraSelectors: [] });
  t.is(hiddenIds(win), ['row-label', 'row-placement'],
    'hides the placementTracking wrapper and the labelled post, nothing else');

  t.is(win.document.getElementById('row-ad-word').className.includes('ue-x-hidden'), false,
    'a post that merely contains the word "Ad" survives');

  // The whole timeline row is hidden, not just the article, so the gap closes.
  t.is(win.document.querySelector('#row-placement').classList.contains('ue-x-hidden'), true,
    'the cellInnerDiv row is what gets hidden');

  // A user-supplied selector covers markup the built-in detection misses.
  win = await run({
    enabled: true, labels: ['Ad', 'Promoted', 'Sponsored'],
    extraSelectors: ['.totally-new-ad-wrapper']
  });
  t.is(hiddenIds(win), ['row-custom', 'row-label', 'row-placement'],
    'an extra selector hides markup the built-in rules miss');

  // Newly streamed posts are caught by the observer.
  win = await run({ enabled: true, labels: ['Ad', 'Promoted', 'Sponsored'], extraSelectors: [] });
  const row = win.document.createElement('div');
  row.setAttribute('data-testid', 'cellInnerDiv');
  row.id = 'row-streamed';
  row.innerHTML = '<article data-testid="tweet"><div data-testid="placementTracking">' +
    '<span>Later ad</span></div></article>';
  win.document.getElementById('timeline').appendChild(row);
  await new Promise((resolve) => setTimeout(resolve, 60));
  t.is(hiddenIds(win).includes('row-streamed'), true, 'posts added later are hidden too');

  // Narrowing the settings must release posts the old settings were hiding.
  win = await run({ enabled: true, labels: ['Promoted'], extraSelectors: [] });
  t.is(hiddenIds(win), ['row-label', 'row-placement'], 'the labelled post is hidden to begin with');
  await win.chrome.storage.sync.set({ xAds: { enabled: true, labels: [], extraSelectors: [] } });
  await new Promise((resolve) => setTimeout(resolve, 60));
  // row-placement is caught by the wrapper, not by a label, so it stays hidden.
  t.is(hiddenIds(win), ['row-placement'],
    'removing the label that hid a post un-hides it without a reload');

  // Switching the feature off un-hides everything without a reload.
  await win.chrome.storage.sync.set({
    xAds: { enabled: false, labels: ['Ad', 'Promoted', 'Sponsored'], extraSelectors: [] }
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  t.is(hiddenIds(win), [], 'disabling the feature restores every hidden post');

  t.done();
})();

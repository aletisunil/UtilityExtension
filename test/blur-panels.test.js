/* Run: node test/blur-panels.test.js  (needs jsdom: npm install)
   The side panel is found by shape, so the test is mostly about geometry. */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { fakeChrome, suite, ROOT } = require('./helpers.js');

const t = suite('blur-panels');

const LAYOUT = `
<header id="topbar"><nav id="topnav"><a href="#">menu</a></nav></header>
<nav id="sidebar" aria-label="Chat history"><a href="#">a chat</a></nav>
<main id="main"><div id="thread">messages</div></main>
<aside id="widget">short aside</aside>`;

// left, top, width, height for each id. The viewport is 1024x768.
const RECTS = {
  topbar:  [0, 0, 1024, 56],
  topnav:  [0, 0, 200, 56],
  sidebar: [0, 0, 260, 768],
  main:    [260, 0, 764, 768],
  thread:  [300, 60, 680, 700],
  widget:  [900, 100, 120, 200]
};

async function run(settings, url) {
  const dom = new JSDOM('<!DOCTYPE html><body>' + LAYOUT + '</body>', {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: url || 'https://chatgpt.com/'
  });
  const win = dom.window;
  win.chrome = fakeChrome({ blurPanels: settings });

  // jsdom does no layout, so every candidate reports the size the test says.
  Object.keys(RECTS).forEach(function (id) {
    const [left, top, width, height] = RECTS[id];
    const el = win.document.getElementById(id);
    el.getBoundingClientRect = () => ({
      left, top, width, height, right: left + width, bottom: top + height, x: left, y: top
    });
  });

  ['lib/defaults.js', 'lib/storage.js', 'lib/dom.js', 'features/blur-panels/content.js']
    .forEach(function (file) { win.eval(fs.readFileSync(path.join(ROOT, file), 'utf8')); });

  await new Promise((resolve) => setTimeout(resolve, 60));
  return win;
}

function blurred(win) {
  return Array.from(win.document.querySelectorAll('.ue-blur-panel')).map((el) => el.id).sort();
}

const BASE = { enabled: true, radius: 6, hoverReveal: true, selectors: { chatgpt: [], claude: [], perplexity: [] } };

(async () => {
  let win = await run(BASE);
  t.is(blurred(win), ['sidebar'], 'auto-detect picks the tall narrow panel at the edge');

  t.is(win.document.documentElement.style.getPropertyValue('--ue-blur-radius'), '6px',
    'radius is published as a custom property');
  t.is(win.document.documentElement.getAttribute('data-ue-blur-hover'), 'on',
    'hover reveal is flagged on the root element');

  win = await run(Object.assign({}, BASE, { hoverReveal: false, radius: 12 }));
  t.is(win.document.documentElement.getAttribute('data-ue-blur-hover'), 'off', 'hover reveal can be switched off');
  t.is(win.document.documentElement.style.getPropertyValue('--ue-blur-radius'), '12px', 'radius follows the setting');

  win = await run(Object.assign({}, BASE, { selectors: { chatgpt: ['#widget'], claude: [], perplexity: [] } }));
  t.is(blurred(win), ['widget'], 'a configured selector overrides auto-detection');

  win = await run(Object.assign({}, BASE, { selectors: { chatgpt: ['#nope'], claude: [], perplexity: [] } }));
  t.is(blurred(win), [], 'a configured selector that matches nothing does not fall back silently');

  // Perplexity gets the same treatment, and reads its own selector bucket.
  win = await run(BASE, 'https://www.perplexity.ai/');
  t.is(blurred(win), ['sidebar'], 'auto-detect works on perplexity.ai');

  win = await run(
    Object.assign({}, BASE, { selectors: { chatgpt: ['#topnav'], claude: [], perplexity: ['#widget'] } }),
    'https://www.perplexity.ai/'
  );
  t.is(blurred(win), ['widget'], 'perplexity uses its own selector bucket, not another site\'s');

  // Live toggle.
  win = await run(BASE);
  await win.chrome.storage.sync.set({ blurPanels: Object.assign({}, BASE, { enabled: false }) });
  await new Promise((resolve) => setTimeout(resolve, 60));
  t.is(blurred(win), [], 'disabling clears the blur without a reload');
  t.is(win.document.documentElement.hasAttribute('data-ue-blur-hover'), false,
    'disabling also drops the hover flag');

  /* Resize used to redetect synchronously on every event, which meant a
     layout read per candidate for every frame of a window drag. The panel now
     stays put until the drag settles, then is redetected once. */
  win = await run(BASE);
  let reads = 0;
  Object.keys(RECTS).forEach(function (id) {
    const el = win.document.getElementById(id);
    const measure = el.getBoundingClientRect;
    el.getBoundingClientRect = function () { reads++; return measure.call(el); };
  });
  for (let i = 0; i < 10; i++) win.dispatchEvent(new win.Event('resize'));
  t.is(reads, 0, 'a burst of resize events costs no layout reads while the drag is in flight');
  await new Promise((resolve) => setTimeout(resolve, 250));
  t.is(reads > 0, true, 'detection runs once, after the resize settles');
  t.is(blurred(win), ['sidebar'], 'and the panel is blurred again afterwards');

  t.done();
})();

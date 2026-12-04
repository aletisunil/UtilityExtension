/* The five bugs found by reading the extension, each driven end to end.

   Written against the broken code, where six of these claims failed, and
   kept as the before-and-after record of the fix. Every claim holds now;
   the regressions also live in test/e2e.js, which is what npm test runs.

   Real Chrome, the real unpacked extension, the suite's own fixtures.
   Nothing is stubbed.

   Run:  node test/repro-bugs.js        (add --headful to watch)
   Artifact: test/artifacts/repro-results.json */
'use strict';

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FIXTURE = path.join(__dirname, 'fixtures', 'timeline.html');
const CHAT_FIXTURE = path.join(__dirname, 'fixtures', 'chat-app.html');
const ARTIFACTS = path.join(__dirname, 'artifacts');
const settle = ms => new Promise(r => setTimeout(r, ms));

const results = [];
function report(id, claim, held, detail) {
  results.push({ id, claim, held, detail });
  const mark = held ? '\x1b[32m  ok\x1b[0m' : '\x1b[31mBUG \x1b[0m';
  console.log(`${mark} ${id}  ${claim}\n       ${detail}`);
}

/* The suite's own fixtures, served under the name the manifest injects into.

   The timeline fixture used to name its two promoted accounts at 16 and 18
   characters. X caps a handle at 15 and lib/x-post.js enforces that, so
   permalinkOf returned "" for every promoted post in it - which is what hid
   BUG-3 from the suite, by making the log's dedupe untestable. Both are real
   lengths now, so this reads the file as it stands. */
async function serveAs(page, host, file) {
  const body = fs.readFileSync(file, 'utf8');
  await page.setRequestInterception(true);
  page.on('request', req => {
    const u = new URL(req.url());
    if (u.hostname !== host) { req.continue().catch(() => {}); return; }
    if (req.resourceType() === 'document') {
      req.respond({ status: 200, contentType: 'text/html; charset=utf-8', body }).catch(() => {});
    } else req.respond({ status: 404, body: '' }).catch(() => {});
  });
}

async function main() {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: !process.argv.includes('--headful'),
    enableExtensions: true,
    args: ['--no-first-run', '--no-default-browser-check']
  });
  const id = await browser.installExtension(ROOT);
  for (let i = 0; i < 60; i++) {
    if (browser.targets().find(t => t.type() === 'service_worker' && t.url().includes(id))) break;
    await settle(250);
  }

  const opts = await browser.newPage();
  await opts.goto(`chrome-extension://${id}/options/options.html`, { waitUntil: 'load' });

  /* ================================================================== BUG 1
     The shipped lists are copied into sync storage by any write to the
     namespace, so a later release can never add to them. */
  {
    const untouched = await opts.evaluate(() => chrome.storage.sync.get('cleanlinks'));

    // The user flips the Clean links switch off and back on. Nothing else.
    await opts.evaluate(async () => {
      await window.UEStore.set('cleanlinks', { enabled: false });
      await window.UEStore.set('cleanlinks', { enabled: true });
    });

    const after = await opts.evaluate(() => chrome.storage.sync.get('cleanlinks'));
    const names = (after.cleanlinks && after.cleanlinks.global) || [];
    report('BUG-1a',
      'a plain on/off toggle stores only what it was asked to store',
      names.length === 0,
      `sync held ${JSON.stringify(untouched)} before the toggle; after it, ` +
      `cleanlinks.global holds ${names.length} names, cleanlinks.scoped ` +
      `${((after.cleanlinks || {}).scoped || []).length} pairings and ` +
      `cleanlinks.skip ${((after.cleanlinks || {}).skip || []).length} hosts`);

    // Now the next release adds a name to the shipped list.
    const reaches = await opts.evaluate(async () => {
      window.UE_DEFAULTS.cleanlinks.global.push('new_tracker_2027');
      const merged = await window.UEStore.get('cleanlinks');
      return merged.global.indexOf('new_tracker_2027') !== -1;
    });
    report('BUG-1b',
      'a tracker name added to the shipped list in a later release reaches that user',
      reaches,
      `new_tracker_2027 present in the effective list after the toggle ` +
      `above = ${reaches}. A stored list shadows the shipped one, so while ` +
      `the toggle wrote a full copy, this was false - and the same freeze ` +
      `took xAds.labels, xBlocklist.sources and cleanlinks.skip with it.`);
  }

  /* ================================================================== BUG 2
     UEStore.set is a read-modify-write with nothing serialising it. */
  {
    const res = await opts.evaluate(async () => {
      await chrome.storage.sync.set({ xAds: { enabled: true, labels: ['Ad'], log: true } });
      await Promise.all([
        window.UEStore.set('xAds', { labels: ['Ad', 'Promoted', 'Werbung'] }),
        window.UEStore.set('xAds', { log: false })
      ]);
      const stored = (await chrome.storage.sync.get('xAds')).xAds;
      return { labels: stored.labels, log: stored.log };
    });
    const both = res.labels.indexOf('Werbung') !== -1 && res.log === false;
    report('BUG-2',
      'two settings written at the same time both land',
      both,
      `wrote labels=[Ad,Promoted,Werbung] and log=false together; storage now ` +
      `holds labels=${JSON.stringify(res.labels)} log=${res.log}. ` +
      `set() is a read-modify-write: nothing serialised it, so the two reads ` +
      `both saw the namespace as it was and the later write won whole.`);
  }

  /* ================================================================== BUG 3
     Every change to an xAds setting re-records what is already recorded,
     for anything the log cannot dedupe on - which is every promoted trend,
     by design, and every promoted unit with no page of its own. */
  {
    await opts.evaluate(async () => {
      await window.UEStore.set('xAds', {
        enabled: true, log: true, promotedTrends: true,
        labels: ['Ad', 'Promoted', 'Sponsored'], extraSelectors: []
      });
      await window.UEStore.set('xBlocklist', { enabled: false });
      await window.UEStore.logs.xAds.clear();
    });

    const x = await browser.newPage();
    await serveAs(x, 'x.com', FIXTURE);
    await x.goto('https://x.com/home', { waitUntil: 'load' });
    await settle(1500);

    const read = () => opts.evaluate(() => window.UEStore.logs.xAds.get());
    const first = await read();

    // Three ordinary settings edits, each from the popup or the settings page.
    await opts.evaluate(() => window.UEStore.set('xAds', { enabled: false }));
    await settle(1200);
    await opts.evaluate(() => window.UEStore.set('xAds', { enabled: true }));
    await settle(1200);
    await opts.evaluate(() => window.UEStore.set('xAds', { labels: ['Ad', 'Promoted', 'Sponsored', 'Werbung'] }));
    await settle(1500);
    const after = await read();

    const trendsFirst = first.filter(e => /^promotedTrend/.test(e.rule));
    const trendsAfter = after.filter(e => /^promotedTrend/.test(e.rule));
    report('BUG-3a',
      'the promoted trend is one row however often settings change',
      trendsAfter.length === trendsFirst.length,
      `${trendsFirst.length} row on first load, ${trendsAfter.length} after ` +
      `three settings edits, all of them "${(trendsAfter[0] || {}).name}". ` +
      `x-ads apply() cleared the page's record of what it had reported before ` +
      `scanning again, and a trend carries no permalink for the store to ` +
      `dedupe on, so each edit added another row.`);

    const posts = after.filter(e => !/^promotedTrend/.test(e.rule));
    const postsFirst = first.filter(e => !/^promotedTrend/.test(e.rule));
    report('BUG-3b',
      'a promoted post with a permalink is not recorded twice',
      posts.length === postsFirst.length,
      `${postsFirst.length} post rows on first load, ${posts.length} after; ` +
      `permalinks ${JSON.stringify(posts.map(e => e.permalink))}`);

    await x.close();
  }

  /* ================================================================== BUG 4
     lib/dom.js onNavigate patched history in the content script's own world,
     so a route change in the page was never seen.

     Asserted on what the user would look at, not on the mechanism. The chat
     fixture re-lays out the way these apps do - the conversation list
     collapses to a rail and another panel takes the edge - in styles alone,
     with both elements already in the document. No node is added or removed,
     so the mutation observer beside onNavigate sees nothing, and the history
     entry is the only signal there is. */
  {
    const chat = await browser.newPage();
    await serveAs(chat, 'claude.ai', CHAT_FIXTURE);
    await chat.setViewport({ width: 1200, height: 800 });
    await opts.evaluate(() => window.UEStore.set('blurPanels',
      { enabled: true, radius: 6, hoverReveal: true }));
    await chat.goto('https://claude.ai/chat', { waitUntil: 'load' });
    await settle(900);

    const readChat = () => chat.evaluate(() => {
      const of = (name) => {
        const el = document.querySelector(`[data-case="${name}"]`);
        return el ? { blurred: getComputedStyle(el).filter,
          tagged: el.classList.contains('ue-blur-panel') } : null;
      };
      return { panel: of('panel'), routePanel: of('panel-after-route'),
        tagCount: document.querySelectorAll('.ue-blur-panel').length };
    });

    const atLoad = await readChat();
    report('BUG-4a',
      'the side panel is blurred to begin with',
      atLoad.panel.tagged && /blur\(/.test(atLoad.panel.blurred),
      JSON.stringify(atLoad.panel));

    // Off the right edge first: the new panel lands there and hover reveal
    // would unblur it for the wrong reason.
    await chat.mouse.move(500, 400);
    await chat.evaluate(() => window.routeToProjects());
    await settle(900);
    const afterRoute = await readChat();

    report('BUG-4b',
      'a route change that only restyles the layout is noticed',
      afterRoute.routePanel.tagged && /blur\(/.test(afterRoute.routePanel.blurred) &&
        !afterRoute.panel.tagged && afterRoute.tagCount === 1,
      `the page collapsed the sidebar to 56px, revealed a 300px panel and ` +
      `pushed a history entry, all without touching a node. blurred now: ` +
      `${JSON.stringify(afterRoute)}. onNavigate used to wrap history in the ` +
      `isolated world, where the page never calls it, so nothing re-detected ` +
      `and the collapsed rail stayed blurred.`);
    await chat.close();
  }

  /* ================================================================== BUG 5
     The settings page reads each field once and never follows storage. */
  {
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${id}/options/options.html#x`, { waitUntil: 'load' });
    await settle(400);
    const before = await page.evaluate(() =>
      document.querySelector('[data-toggle="xAds"]').checked);

    // The popup toggles the same feature off, which is what the popup does.
    await opts.evaluate(() => window.UEStore.set('xAds', { enabled: false }));
    await settle(800);

    const shown = await page.evaluate(() =>
      document.querySelector('[data-toggle="xAds"]').checked);
    const stored = await opts.evaluate(async () =>
      (await window.UEStore.get('xAds')).enabled);
    report('BUG-5',
      'the settings page follows a change made in the popup',
      shown === stored,
      `the switch read ${before} at load, storage now says ${stored}, the ` +
      `switch shows ${shown}. It used to read [data-toggle] once with ` +
      `UEStore.get and never subscribe, unlike every content script.`);
    await page.close();
  }

  await browser.close();
  const file = path.join(__dirname, 'artifacts', 'repro-results.json');
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  const broken = results.filter(r => !r.held).length;
  console.log(`\n${broken} of ${results.length} claims do not hold`);
  console.log(`artifact: ${file}`);
}

main().catch(e => { console.error(e); process.exit(1); });

/* End-to-end test of the extension, in the browser it ships to.

   Nothing here stubs a chrome API or imports a module to poke at it. A real
   Chrome launches with this directory loaded as an unpacked extension, the
   real manifest decides what gets injected where, settings go through real
   chrome.storage, and every assertion is made on the page the user would be
   looking at - mostly on getComputedStyle, so the CSS that actually does the
   hiding is under test and not just the class name that triggers it.

   The one substitution is the page. x.com needs an account, so a fixture that
   reproduces X's markup is served under the name x.com - Chrome's host
   resolver is pointed at a local server - which is enough for the real
   manifest to inject the real content scripts into it. So these tests prove
   the extension does what it means to against the markup X ships; they cannot
   prove X still ships that markup. test/online.js checks the one live thing
   that matters, the blocklist URL.

   Run with: npm test            (add --headful to watch it)
   Artifact: test/artifacts/     (results.json, timeline.png, options.png) */
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const ARTIFACTS = path.join(__dirname, 'artifacts');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HEADFUL = process.argv.includes('--headful');

/* ------------------------------------------------------------- assertions */

const results = [];
let failed = 0;

function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail === undefined ? '' : String(detail) });
  if (!pass) failed++;
  const mark = pass ? '\x1b[32m  ok\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
  console.log(`${mark}  ${name}${pass || detail === undefined ? '' : `\n        ${detail}`}`);
}

function eq(name, actual, expected) {
  check(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/* ----------------------------------------------------------------- fixture

   x.com is in Chrome's HSTS preload list, so it can only ever be reached over
   https and no local server can answer for it. The fixture is served into the
   request instead: the document commits as https://x.com/home, with that
   origin, and the real manifest injects the real content scripts into it. */

const FIXTURE = path.join(__dirname, 'fixtures', 'timeline.html');
const CHAT_FIXTURE = path.join(__dirname, 'fixtures', 'chat-app.html');
const LIST_FIXTURE = path.join(__dirname, 'fixtures', 'blocklist.txt');

/* The page fixture is injected into the request, but a blocklist has to be
   fetched by the service worker, and page-level interception does not reach
   it. So this one is served for real: an http server on 127.0.0.1, which has
   no HSTS entry and is already inside the extension's host permissions. The
   fetch, the parsing and the cache write are then entirely the extension's. */
function serveList() {
  const body = fs.readFileSync(LIST_FIXTURE, 'utf8');
  let hits = 0;
  /* Every other request, with the host and the full target it arrived with.
     Clean links is judged on this and not on the address bar: the claim it
     makes is that the tracking parameters never reach the server, and the
     only place that can be checked is at the server. */
  const seen = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/blocklist.txt') {
      hits++;
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(body);
      return;
    }
    seen.push({ host: (req.headers.host || '').split(':')[0], target: req.url });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    /* The icon is declared so that Chrome does not go looking for one.

       This server answers every path with this page, /favicon.ico included,
       so a page that declared no icon had Chrome ask for one straight after
       the document - and lastFor below, reading "the last request", returned
       the favicon instead of the navigation whenever it arrived in time. It
       usually did not. Chrome sends no sec-fetch-dest over plain http, so
       there is nothing in the request to tell the two apart; the fix is for
       the second request not to happen. */
    res.end('<!doctype html><title>page</title>' +
      '<link rel="icon" href="data:,"><p>served</p>');
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      port: server.address().port,
      url: `http://127.0.0.1:${server.address().port}/blocklist.txt`,
      hitCount: () => hits,
      seen,
      /* The last navigation for a host. The declared icon above is what
         makes "last request" mean that; /favicon.ico is excluded as well, so
         a client that asks for one anyway cannot quietly answer a different
         question than the one each check below is asking. */
      lastFor: (host) => [...seen].reverse().find(r =>
        r.host === host && r.target !== '/favicon.ico') || null
    }));
  });
}

async function serveFixture(page, file) {
  const body = fs.readFileSync(file || FIXTURE, 'utf8');
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new URL(req.url());
    const served = ['x.com', 'twitter.com', 'claude.ai', 'chatgpt.com'];
    if (served.indexOf(url.hostname) === -1) {
      // Nothing else should be reached at all; a test that needs the network
      // is not this test.
      req.abort('blockedbyclient').catch(() => {});
      return;
    }
    if (req.resourceType() === 'document') {
      req.respond({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body
      }).catch(() => {});
      return;
    }
    // Favicons and the like.
    req.respond({ status: 404, body: '' }).catch(() => {});
  });
}

/* ------------------------------------------------------------------ launch */

/* Chrome 137 and up ignore --load-extension, so the extension goes in through
   CDP instead (browser.installExtension, which needs enableExtensions). */
async function launch() {
  if (!fs.existsSync(CHROME)) {
    throw new Error(`Chrome not found at ${CHROME}. Install Google Chrome, or edit CHROME in test/e2e.js.`);
  }
  return puppeteer.launch({
    executablePath: CHROME,
    // true is Chrome's own headless mode, which runs extensions. The older
    // chrome-headless-shell does not, so it must not be used here.
    headless: !HEADFUL,
    enableExtensions: true,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      /* Clean links decides what to strip from the hostname, so testing it
         against 127.0.0.1 would test nothing: the scoped lists and the skip
         list are keyed to names. .test is reserved for exactly this, so these
         names can never collide with a real site. */
      '--host-resolver-rules=MAP *.test 127.0.0.1'
    ]
  });
}

// Installs it and waits for the service worker to come up, so the first page
// load does not race the worker that writes the blocklist.
async function install(browser) {
  const id = await browser.installExtension(ROOT);
  for (let i = 0; i < 60; i++) {
    const worker = browser.targets().find(t =>
      t.type() === 'service_worker' && t.url().includes(id));
    if (worker) return id;
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`extension ${id} installed but its service worker never started`);
}

/* ------------------------------------------------------------------- seeds

   Settings are written from the options page, which is an extension page with
   lib/storage.js already loaded - the same path the user's own clicks take. */

async function seed(browser, id, { settings, blocklist }) {
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${id}/options/options.html`, { waitUntil: 'load' });
  await page.evaluate(async (settings, blocklist) => {
    for (const [ns, patch] of Object.entries(settings)) {
      await window.UEStore.set(ns, patch);
    }
    if (blocklist) await window.UEStore.setBlocklist(blocklist);
  }, settings, blocklist);
  return page;
}

/* -------------------------------------------------------------- page reads

   One round trip returns everything the assertions need, so the tests read a
   single snapshot of the page rather than racing it a field at a time. */

const SNAPSHOT = () => {
  const row = (name) => document.querySelector(`[data-case="${name}"]`);
  const shown = (el) => {
    if (!el) return null;
    // Walk up: an element is only really on screen if nothing above it is
    // hidden either, which is how the row-level rules take a post out.
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      if (getComputedStyle(e).display === 'none') return false;
    }
    return true;
  };
  /* Whether the post itself can be read. Not the same question as whether its
     row is on screen: collapsing leaves the row in place and hides what is
     inside it, so only this distinguishes a collapsed post from a visible one. */
  const postReadable = (name) => {
    const r = row(name);
    if (!r) return null;
    return shown(r.querySelector('[data-testid="tweetText"]'));
  };
  const classesOf = (sel) => {
    const el = document.querySelector(sel);
    return el ? [...el.classList] : null;
  };
  const metricShown = (sel) => {
    const el = document.querySelector(sel);
    return el ? getComputedStyle(el).display !== 'none' : null;
  };

  const notif = document.querySelector('a[href="/notifications"]');
  const iconbox = notif && notif.querySelector('.ue-x-iconbox-notif');

  return {
    html: [...document.documentElement.classList].filter(c => c.startsWith('ue-x-')),
    rows: {
      organic: shown(row('organic')),
      promotedWrapper: shown(row('promoted-wrapper')),
      promotedLabel: shown(row('promoted-label')),
      textSaysAd: shown(row('text-says-ad')),
      textMentionsPromoted: shown(row('text-mentions-promoted')),
      // These three are judged on whether the post can be read, since
      // collapsing hides the post and keeps its row.
      blockedRowShown: shown(row('blocked')),
      blocked: postReadable('blocked'),
      blockedButAllowed: postReadable('blocked-but-allowed'),
      blockedByHand: postReadable('blocked-by-hand')
    },

    trends: {
      card: shown(row('trends-card')),
      heading: shown(document.querySelector('aside h2')),
      promoted: shown(row('trend-promoted')),
      plain: shown(row('trend-plain')),
      saysPromoted: shown(row('trend-says-promoted')),
      promotedPhrase: shown(row('trend-promoted-phrase'))
    },

    blockedRowClasses: row('blocked') ? [...row('blocked').classList] : null,
    blockedRowHandle: row('blocked') ? row('blocked').getAttribute('data-ue-x-blocked-handle') : null,
    // The stub is drawn with ::before, so this is the only way to read it.
    blockedStub: row('blocked')
      ? getComputedStyle(row('blocked'), '::before').content : null,

    /* Only promoted posts and blocked accounts may hide anything now. The
       engagement counts, quiet bell, notifications filter and interface
       cleanup were all removed, so everything X draws for itself - its unread
       badge, its sidebar cards, its menu, and every number on a post - has to
       come through untouched. */
    untouched: {
      badge: shown(document.querySelector('a[href="/notifications"] .badge')),
      likeCount: shown(document.querySelector('[data-engagement-action="like"] span')),
      viewsCount: shown(document.querySelector('[data-engagement-action="analytics"] span')),
      followerCount: shown(document.querySelector('a[href="/ada_example/verified_followers"] span')),
      trendsCard: shown(document.querySelector('aside section')),
      whoToFollow: (() => {
        const h = [...document.querySelectorAll('aside h2')]
          .find(x => /who to follow/i.test(x.textContent));
        return h ? shown(h.closest('section')) : null;
      })(),
      navGrok: shown(document.querySelector('a[href="/i/grok"]')),
      navJobs: shown(document.querySelector('a[href="/jobs"]')),
      navPremium: shown(document.querySelector('a[href="/i/premium_sign_up"]')),
      /* No class from a removed feature may survive anywhere, on the page or
         on <html>. Catches a stylesheet or a tagger left behind by a
         half-finished removal. */
      strayClasses: [...document.querySelectorAll('[class*="ue-x-"]'), document.documentElement]
        .flatMap(el => [...el.classList])
        .filter(c => /^ue-x-(m-|h-|sec|nav|grok|upsell|rightbar|notif|chat|iconbox|badge|unread|peek|viewsbtn|u-|n-|nf-)/.test(c))
    },

    /* X's own page styling. Nothing restyles the site any more, so these are
       here to catch a stylesheet left behind by the themes that were removed:
       a theme would have repainted both. */
    bodyBackground: getComputedStyle(document.body).backgroundColor,
    bodyFont: getComputedStyle(document.body).fontFamily,
    themeAttributes: Object.keys(document.documentElement.dataset)
      .filter(k => /^ueX/.test(k)),
    themeProperties: ['--uex-light', '--uex-dark', '--uex-font', '--x-font-scale']
      .filter(v => document.documentElement.style.getPropertyValue(v))
  };
};

async function snapshot(page) {
  // The content scripts coalesce work into animation frames and a 250ms
  // global pass, so settle before reading.
  await page.evaluate(() => new Promise(r => setTimeout(r, 700)));
  return page.evaluate(SNAPSHOT);
}

/* -------------------------------------------------------------------- main */

async function main() {
  /* Emptied first. Artifacts from a previous run outlive whatever produced
     them - a screenshot of a page that no longer exists, or one taken while
     the code was deliberately broken - and reading a stale one as if it were
     the current state is a good way to chase a bug that is not there. */
  fs.rmSync(ARTIFACTS, { recursive: true, force: true });
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const list = await serveList();
  let browser;

  try {
    browser = await launch();
    const id = await install(browser);
    console.log(`\nextension id ${id}\n`);

    const workerFor = async () => (await browser.targets()
      .find(t => t.type() === 'service_worker' && t.url().includes(id)).worker());

    /* ---------------- the rules the extension ships with

       Read before any seed writes over them, because the shipped lists are
       the ones nobody runs the suite against and every other check here
       replaces them with three names of its own.

       That gap shipped a release in which clean links installed no rules at
       all. Thirty-three default names made one regexFilter that Chrome would
       not compile, updateDynamicRules is atomic, so the refusal of that one
       rule took the whole set with it - and the three-name fixture below
       fitted comfortably and passed. */

    console.log('--- the rules the extension ships with (features/cleanlinks) ---');

    const shippedWorker = await workerFor();
    const readShipped = () => shippedWorker.evaluate(async () => {
      const cfg = await self.UEStore.get('cleanlinks');
      const computed = self.UECleanLinks.rulesFrom(cfg);
      const live = await chrome.declarativeNetRequest.getDynamicRules();

      // Asked of Chrome, not judged by length: the length is what the bug
      // was measured in, and it is the wrong unit. The cap is on the
      // compiled regex.
      const unsupported = [];
      for (const rule of computed) {
        if (!rule.condition.regexFilter) continue;
        const verdict = await chrome.declarativeNetRequest.isRegexSupported(
          { regex: rule.condition.regexFilter });
        if (!verdict.isSupported) {
          unsupported.push([rule.condition.regexFilter, verdict.reason]);
        }
      }

      return {
        globals: cfg.global.length,
        scopedNames: (cfg.scoped || []).reduce((n, e) => n + e.params.length, 0),
        computed: computed.length,
        installed: live.filter(r => r.id >= self.UECleanLinks.FIRST_RULE_ID).length,
        longest: computed.reduce((n, r) =>
          Math.max(n, (r.condition.regexFilter || '').length), 0),
        unsupported
      };
    });

    let shipped = await readShipped();
    for (let i = 0; i < 20 && shipped.installed !== shipped.computed; i++) {
      await new Promise(r => setTimeout(r, 250));
      shipped = await readShipped();
    }

    check('the shipped lists are a real list and not a token few names',
      shipped.globals > 25 && shipped.scopedNames > 15, JSON.stringify(shipped));
    check('every rule they build is one Chrome will compile',
      shipped.unsupported.length === 0, JSON.stringify(shipped.unsupported));
    eq('...and all of them are installed, not merely computed',
      shipped.installed, shipped.computed);
    check('...with each rule matching one name, so no list can outgrow the cap',
      shipped.longest < 80, `longest regexFilter ${shipped.longest} chars`);

    /* ---------------- everything on, the state the extension installs in */

    const optionsPage = await seed(browser, id, {
      settings: {
        xAds: { enabled: true },
        cleanlinks: {
          enabled: true,
          log: true,
          global: ['utm_source', 'utm_medium', 'fbclid'],
          scoped: [
            { hosts: ['videos.test'], params: ['si'] },
            { hosts: ['shop.test'], params: ['ref'] }
          ],
          skip: ['login.test']
        },
        xBlocklist: {
          enabled: true,
          action: 'collapse',
          extra: ['typed_by_hand'],
          allow: ['Exori_AI'],
          log: true,
          sources: [list.url]
        }
      },
      blocklist: null
    });

    /* Ask the service worker to fetch the list now and wait for it, so the
       page below loads against a blocklist the extension built itself. */
    console.log('--- fetching the blocklist (features/x-blocklist/background.js) ---');
    const fetched = await optionsPage.evaluate(() => new Promise(resolve => {
      chrome.runtime.sendMessage({ type: 'ue:x-blocklist:refresh' }, resolve);
    }));
    check('the service worker fetched the list', fetched && fetched.ok, JSON.stringify(fetched));
    /* At least once: writing the settings above fires the worker's own
       "sources changed, refetch" path as well as the explicit ask below, and
       both are correct. */
    check('the list was fetched over the network', list.hitCount() >= 1, `${list.hitCount()} requests`);
    const cache = fetched.cache || {};
    eq('seven lines parsed down to three real handles', (cache.handles || []).length, 3);
    check('names are lowercased, and @ and URL forms are accepted',
      ['lucas_xhub', 'exori_ai', 'url_form_ok'].every(h => (cache.handles || []).includes(h)),
      JSON.stringify(cache.handles));
    check('a name too long to be an X handle is dropped',
      !(cache.handles || []).some(h => h.length > 15), JSON.stringify(cache.handles));
    check('a line that is not a handle is dropped',
      !(cache.handles || []).some(h => /[^a-z0-9_]/.test(h)), JSON.stringify(cache.handles));
    check('the source reports its count and no error',
      cache.sources && cache.sources[0] && cache.sources[0].count === 3 && !cache.sources[0].error,
      JSON.stringify(cache.sources));


    const page = await browser.newPage();
    await serveFixture(page);
    await page.goto('https://x.com/home', { waitUntil: 'load' });
    let s = await snapshot(page);

    console.log('--- promoted posts (features/x-ads) ---');
    eq('ordinary post is left alone', s.rows.organic, true);
    eq('promoted post in a placementTracking wrapper is hidden', s.rows.promotedWrapper, false);
    eq('promoted post with only a "Promoted" label is hidden', s.rows.promotedLabel, false);
    eq('REGRESSION: post whose own text is "Ad" survives', s.rows.textSaysAd, true);
    eq('REGRESSION: post whose text says "Promoted to 1000" survives', s.rows.textMentionsPromoted, true);

    console.log('\n--- promoted trends (features/x-ads) ---');
    eq('the promoted trend in the sidebar is hidden', s.trends.promoted, false);
    eq('the card around it stays', s.trends.card, true);
    eq('...with its heading', s.trends.heading, true);
    eq('...and the genuine trends in it', s.trends.plain, true);
    eq('REGRESSION: a trend whose own phrase is "Promoted" survives',
      s.trends.saysPromoted, true);
    eq('REGRESSION: a trend phrased "Promoted by merit" survives',
      s.trends.promotedPhrase, true);

    console.log('\n--- blocked accounts (features/x-blocklist) ---');
    eq('post by a blocklisted account is not readable', s.rows.blocked, false);
    check('collapsed row carries the collapse class',
      (s.blockedRowClasses || []).includes('ue-x-blocked'), JSON.stringify(s.blockedRowClasses));
    eq('collapsed row records the handle', s.blockedRowHandle, 'lucas_xhub');
    check('stub names the account', (s.blockedStub || '').includes('lucas_xhub'), s.blockedStub);
    eq('allowlist beats the fetched list', s.rows.blockedButAllowed, true);
    eq('handle added by hand is blocked too', s.rows.blockedByHand, false);
    check('the collapsed row itself stays in the timeline',
      s.rows.blockedRowShown === true, JSON.stringify(s.rows.blockedRowShown));

    console.log('\n--- what the removed features must no longer do ---');
    eq("X's own notification badge is left showing", s.untouched.badge, true);
    eq('the like count stays', s.untouched.likeCount, true);
    eq('the view count stays', s.untouched.viewsCount, true);
    eq('the follower count stays', s.untouched.followerCount, true);
    eq('the trends card stays', s.untouched.trendsCard, true);
    eq('Who to follow stays', s.untouched.whoToFollow, true);
    eq('Grok stays in the left menu', s.untouched.navGrok, true);
    eq('Jobs stays in the left menu', s.untouched.navJobs, true);
    eq('the Premium link stays', s.untouched.navPremium, true);
    check('no class from a removed feature is left anywhere',
      s.untouched.strayClasses.length === 0, JSON.stringify(s.untouched.strayClasses));
    check('nothing restyles the site: no theme attribute on <html>',
      s.themeAttributes.length === 0, JSON.stringify(s.themeAttributes));
    check('...and no theme custom property either',
      s.themeProperties.length === 0, JSON.stringify(s.themeProperties));
    check('X keeps its own page font',
      !/Newsreader|Literata|Fraunces|Crimson/i.test(s.bodyFont), s.bodyFont);

    await page.screenshot({ path: path.join(ARTIFACTS, 'timeline.png'), fullPage: true });

    /* ---------------- clicking a collapsed post opens it */

    console.log('\n--- clicking a collapsed post ---');
    await page.evaluate(() => {
      document.querySelector('[data-case="blocked"]').click();
    });
    const opened = await page.evaluate(() => {
      const row = document.querySelector('[data-case="blocked"]');
      const text = row.querySelector('[data-testid="tweetText"]');
      return {
        shown: row.classList.contains('ue-x-blocked-shown'),
        textVisible: text ? getComputedStyle(text).display !== 'none' : null,
        note: getComputedStyle(row, '::before').content
      };
    });
    eq('the row marks itself opened', opened.shown, true);
    eq('the post is readable once opened', opened.textVisible, true);
    check('a quiet note stays above it', (opened.note || '').includes('blocklist'), opened.note);

    /* ---------------- settings changes apply with no reload */

    console.log('\n--- a settings change reaches an open tab ---');
    await optionsPage.evaluate(async () => {
      await window.UEStore.set('xBlocklist', { action: 'hide' });
    });
    s = await snapshot(page);
    eq('switching to "remove" hides the blocked post outright', s.rows.blocked, false);
    check('and it is no longer a collapsed stub',
      !(s.blockedRowClasses || []).includes('ue-x-blocked'), JSON.stringify(s.blockedRowClasses));

    /* ---------------- the blocklist log recorded what it hid */

    console.log('\n--- the record of what was hidden ---');
    const logs = await optionsPage.evaluate(async () => ({
      blocklist: await window.UEStore.logs.xBlocklist.get(),
      ads: await window.UEStore.logs.xAds.get()
    }));
    const handles = logs.blocklist.map(e => e.handle);
    check('the blocked post is in the blocklist log', handles.includes('@Lucas_xhub'), JSON.stringify(handles));
    check('the hand-typed one says so',
      logs.blocklist.some(e => e.detail === 'your list'),
      JSON.stringify(logs.blocklist.map(e => e.detail)));
    check('the allowlisted account is in no log',
      !handles.includes('@Exori_AI'), JSON.stringify(handles));
    const adRules = logs.ads.map(e => e.rule);
    check('both promoted posts were recorded, with the rule that caught them',
      adRules.includes('placementTracking-ancestor') && adRules.includes('label'),
      JSON.stringify(adRules));
    const trendRows = logs.ads.filter(e => /^promotedTrend/.test(e.rule));
    check('the promoted trend is in the log, named by what it advertises',
      trendRows.length === 1 && /Black Friday Deal/.test(trendRows[0].name),
      JSON.stringify(trendRows.map(e => e.name)));
    check('it is logged once, not once per sidebar re-render',
      trendRows.length === 1, `${trendRows.length} entries`);
    check('no ordinary post was ever recorded as an ad',
      !logs.ads.some(e => ['@grace_example', '@alan_example', '@ada_example'].includes(e.handle)),
      JSON.stringify(logs.ads.map(e => e.handle)));

    /* A promoted post is recorded with the link back to it.

       Worth asserting because the fixture got this wrong and hid the bug
       below. Its two promoted accounts were named at 16 and 18 characters; X
       caps a handle at 15 and lib/x-post.js enforces that, so permalinkOf
       returned "" for every promoted post in the suite, the log's dedupe was
       never once exercised, and the settings page would have shown both as
       having no page of their own. */
    check('a promoted post is recorded with its permalink',
      logs.ads.filter(e => !/^promotedTrend/.test(e.rule))
        .every(e => /^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/status\/\d+$/.test(e.permalink)),
      JSON.stringify(logs.ads.map(e => e.permalink)));
    check('...under the whole handle, not a truncated one',
      logs.ads.some(e => e.handle === '@bigbrand_ex'),
      JSON.stringify(logs.ads.map(e => e.handle)));

    /* REGRESSION: a settings change must not record the screen again.

       The log dedupes on the permalink, so a post with a page of its own was
       safe. A promoted trend has no permalink by design and a promoted unit
       often has none either, and x-ads' apply() cleared the page's own record
       of what it had reported before scanning again - so every edit to any
       xAds setting added another row for each of them. Three edits, three
       copies, for as long as the tab stayed open.

       Two edits here, of the two kinds there are: the master switch off and
       on, and a change to a list that alters what counts as promoted. */
    await optionsPage.evaluate(async () => {
      await window.UEStore.set('xAds', { enabled: false });
    });
    await page.evaluate(() => new Promise(r => setTimeout(r, 400)));
    await optionsPage.evaluate(async () => {
      await window.UEStore.set('xAds', { enabled: true });
    });
    await page.evaluate(() => new Promise(r => setTimeout(r, 400)));
    await optionsPage.evaluate(async () => {
      await window.UEStore.set('xAds', { labels: ['Ad', 'Promoted', 'Sponsored', 'Werbung'] });
    });
    await page.evaluate(() => new Promise(r => setTimeout(r, 900)));

    const adsAgain = await optionsPage.evaluate(() => window.UEStore.logs.xAds.get());
    eq('a settings change does not record what is already recorded',
      adsAgain.length, logs.ads.length);
    const trendsAgain = adsAgain.filter(e => /^promotedTrend/.test(e.rule));
    eq('...so the promoted trend is still one row', trendsAgain.length, 1);
    check('...and the posts are still hidden after being judged again',
      (await snapshot(page)).rows.promotedWrapper === false,
      'the promoted post came back');

    /* ---------------- blurred side panels (features/blur-panels)

       A different site, so a page of its own. The panel is found by shape -
       tall, narrow, against an edge - because these sites ship obfuscated
       markup that a selector could not survive. The decoys are what make that
       claim worth anything: a nav that is short, and a rail that is pinned and
       full height but too narrow to be the panel. */

    console.log('\n--- blurred side panels (features/blur-panels) ---');

    const chat = await browser.newPage();
    await serveFixture(chat, CHAT_FIXTURE);
    await chat.setViewport({ width: 1200, height: 800 });
    await chat.goto('https://claude.ai/chat', { waitUntil: 'load' });

    const readChat = () => chat.evaluate(() => {
      const of = (name) => {
        const el = document.querySelector(`[data-case="${name}"]`);
        if (!el) return null;
        return {
          blurred: getComputedStyle(el).filter,
          tagged: el.classList.contains('ue-blur-panel')
        };
      };
      return {
        panel: of('panel'),
        routePanel: of('panel-after-route'),
        content: of('content'),
        shortNav: of('decoy-short'),
        narrowRail: of('decoy-narrow'),
        hoverMode: document.documentElement.getAttribute('data-ue-blur-hover'),
        radius: getComputedStyle(document.documentElement).getPropertyValue('--ue-blur-radius').trim(),
        tagCount: document.querySelectorAll('.ue-blur-panel').length
      };
    });

    await chat.evaluate(() => new Promise(r => setTimeout(r, 700)));
    let c = await readChat();

    check('the side panel is found and blurred',
      c.panel.tagged && /blur\(/.test(c.panel.blurred), JSON.stringify(c.panel));
    check('exactly one element is blurred', c.tagCount === 1, `${c.tagCount} tagged`);
    check('the conversation is left alone',
      !c.content.tagged && c.content.blurred === 'none', JSON.stringify(c.content));
    check('a short nav is not mistaken for a panel',
      !c.shortNav.tagged, JSON.stringify(c.shortNav));
    check('a collapsed rail is too narrow to count',
      !c.narrowRail.tagged, JSON.stringify(c.narrowRail));
    eq('the blur radius comes from settings', c.radius, '6px');

    // Hovering the panel reveals it, which is the whole point of the feature.
    await chat.hover('[data-case="panel"]');
    await chat.evaluate(() => new Promise(r => setTimeout(r, 300)));
    const hovered = await chat.evaluate(() =>
      getComputedStyle(document.querySelector('[data-case="panel"]')).filter);
    eq('hovering reveals it', hovered, 'none');

    await chat.mouse.move(900, 400);
    await chat.evaluate(() => new Promise(r => setTimeout(r, 300)));
    const unhovered = await chat.evaluate(() =>
      getComputedStyle(document.querySelector('[data-case="panel"]')).filter);
    check('moving away blurs it again', /blur\(/.test(unhovered), unhovered);

    /* Focus inside the panel reveals it too. Without that, tabbing into the
       sidebar means typing into something you cannot read. */
    await chat.evaluate(() => document.getElementById('panel-button').focus());
    await chat.evaluate(() => new Promise(r => setTimeout(r, 250)));
    const focused = await chat.evaluate(() =>
      getComputedStyle(document.querySelector('[data-case="panel"]')).filter);
    eq('focus inside the panel reveals it for keyboard use', focused, 'none');
    await chat.evaluate(() => document.getElementById('panel-button').blur());

    // Settings reach an open tab here too.
    await optionsPage.evaluate(async () => {
      await window.UEStore.set('blurPanels', { radius: 14, hoverReveal: false });
    });
    await chat.evaluate(() => new Promise(r => setTimeout(r, 500)));
    c = await readChat();
    eq('a radius change applies without a reload', c.radius, '14px');
    eq('hover reveal can be switched off', c.hoverMode, 'off');
    await chat.hover('[data-case="panel"]');
    await chat.evaluate(() => new Promise(r => setTimeout(r, 300)));
    const stillBlurred = await chat.evaluate(() =>
      getComputedStyle(document.querySelector('[data-case="panel"]')).filter);
    check('...and then hovering does not reveal it', /blur\(/.test(stillBlurred), stillBlurred);

    // A selector the user supplies wins over the shape-based detection.
    await optionsPage.evaluate(async () => {
      await window.UEStore.set('blurPanels', {
        radius: 6, hoverReveal: true,
        selectors: { chatgpt: [], claude: ['main'], perplexity: [] }
      });
    });
    await chat.evaluate(() => new Promise(r => setTimeout(r, 500)));
    c = await readChat();
    check('a configured selector overrides the detection',
      c.content.tagged && !c.panel.tagged,
      JSON.stringify({ content: c.content, panel: c.panel }));

    // Switching the feature off must leave the page as it found it.
    await optionsPage.evaluate(async () => {
      await window.UEStore.set('blurPanels', {
        enabled: false, selectors: { chatgpt: [], claude: [], perplexity: [] }
      });
    });
    await chat.evaluate(() => new Promise(r => setTimeout(r, 500)));
    c = await readChat();
    check('switching it off unblurs everything',
      c.tagCount === 0 && c.panel.blurred === 'none' && c.content.blurred === 'none',
      JSON.stringify(c));
    eq('...and takes its attribute off <html>', c.hoverMode, null);

    await optionsPage.evaluate(async () => {
      await window.UEStore.set('blurPanels', { enabled: true });
    });
    /* The pointer is still parked on the panel from the hover checks above,
       and hover reveal is back on, so it would read as unblurred for the right
       reason. Move it off before asking. */
    await chat.mouse.move(900, 400);
    await chat.evaluate(() => new Promise(r => setTimeout(r, 500)));
    c = await readChat();
    check('switching it back on finds the panel again',
      c.panel.tagged && /blur\(/.test(c.panel.blurred), JSON.stringify(c.panel));

    /* A known limitation, pinned down rather than assumed.

       filter: blur() makes an element a containing block, so a position:fixed
       descendant stops being positioned against the viewport. These sites do
       render account menus inside the sidebar, and while the panel is blurred
       such a menu is displaced - measured below at several hundred pixels.

       There is no CSS-only cure: a filter applies to the whole subtree, and a
       descendant cannot opt out of its ancestor's filter. What makes it
       liveable is that reaching the panel at all removes the blur, by hover or
       by keyboard focus, and the menu snaps back. That mitigation is the thing
       worth guaranteeing, so it is what is asserted. */
    const fixedX = () => chat.evaluate(() =>
      Math.round(document.getElementById('panel-menu').getBoundingClientRect().left));

    await chat.mouse.move(900, 400);
    await chat.evaluate(() => new Promise(r => setTimeout(r, 300)));
    const whenBlurred = await fixedX();

    await optionsPage.evaluate(async () => {
      await window.UEStore.set('blurPanels', { enabled: false });
    });
    await chat.evaluate(() => new Promise(r => setTimeout(r, 400)));
    const whenOff = await fixedX();

    await optionsPage.evaluate(async () => {
      await window.UEStore.set('blurPanels', { enabled: true, hoverReveal: true });
    });
    await chat.evaluate(() => new Promise(r => setTimeout(r, 400)));
    await chat.hover('[data-case="panel"]');
    await chat.evaluate(() => new Promise(r => setTimeout(r, 300)));
    const whenHovered = await fixedX();

    await chat.evaluate(() => document.getElementById('panel-button').focus());
    await chat.mouse.move(900, 400);
    await chat.evaluate(() => new Promise(r => setTimeout(r, 300)));
    const whenFocused = await fixedX();

    check('KNOWN: blurring displaces a fixed-position menu inside the panel',
      whenBlurred !== whenOff,
      `blurred x=${whenBlurred}, unblurred x=${whenOff} - if these now match, ` +
      `the limitation is gone and this check should become an equality`);
    check('hovering the panel puts it back where it belongs',
      whenHovered === whenOff, `hovered x=${whenHovered}, unblurred x=${whenOff}`);
    check('so does keyboard focus, for anyone not using a mouse',
      whenFocused === whenOff, `focused x=${whenFocused}, unblurred x=${whenOff}`);

    await chat.evaluate(() => document.getElementById('panel-button').blur());
    await chat.evaluate(() => new Promise(r => setTimeout(r, 300)));

    /* ---------------- a route change the mutation observer cannot see

       REGRESSION. UEDom.onNavigate wrapped history.pushState and listened for
       its own event, and it never fired once: a content script's `history` is
       its isolated world's own wrapper, so the function it replaced was the
       copy the page never calls. Nothing looked broken, because the mutation
       observer beside it catches the DOM churn a route change usually brings.

       This is the route that brings none. The fixture collapses the sidebar
       and reveals another panel in styles alone, with both elements already in
       the document, then pushes a history entry - exactly what these apps do
       when they re-lay out. No node is added or removed, so childList and
       subtree see nothing, and the only signal is the history entry. Without
       onNavigate working, the collapsed 56px rail stays blurred and the panel
       that replaced it is left sharp.

       The pointer has to come off the right edge first: the new panel lands
       there, and hover reveal would unblur it for the wrong reason. */
    await chat.mouse.move(500, 400);
    await chat.evaluate(() => window.routeToProjects());
    await chat.evaluate(() => new Promise(r => setTimeout(r, 700)));
    c = await readChat();

    check('a route change that only restyles the layout is still noticed',
      c.routePanel.tagged && /blur\(/.test(c.routePanel.blurred),
      JSON.stringify(c.routePanel));
    check('...and the panel it collapsed is released',
      !c.panel.tagged && c.panel.blurred === 'none', JSON.stringify(c.panel));
    check('...leaving one element blurred, not both', c.tagCount === 1,
      `${c.tagCount} tagged`);

    await chat.screenshot({ path: path.join(ARTIFACTS, 'blur-panels.png') });
    await chat.close();

    /* ---------------- clean links (features/cleanlinks)

       Driven as a real navigation against a real server, because the claim
       this feature makes is about the request and not about the address bar.
       A rewrite that only fixed what the user sees would leave the tracker
       with the hit it wanted, and every assertion here would still pass if it
       were made on location.href. They are made on what arrived instead. */

    console.log('\n--- clean links (features/cleanlinks) ---');

    const visit = async (url) => {
      const tab = await browser.newPage();
      await tab.goto(url, { waitUntil: 'load' });
      const landed = tab.url();
      await tab.close();
      return landed;
    };

    const base = (host) => `http://${host}:${list.port}`;

    const dirty = `${base('news.test')}/article?utm_source=newsletter&utm_medium=email&id=7`;
    const landedNews = await visit(dirty);
    const gotNews = list.lastFor('news.test');

    check('the tracking parameters never reach the server',
      gotNews && !/utm_source|utm_medium/.test(gotNews.target), JSON.stringify(gotNews));
    check('...and the parameter the page actually needs does',
      gotNews && /(^|[?&])id=7(&|$)/.test(gotNews.target), JSON.stringify(gotNews));
    check('...and the address bar agrees with what was sent',
      landedNews === `${base('news.test')}/article?id=7`, landedNews);

    /* The whole point of the host-scoped list. "si" is a share token on a
       video host and goes; "t" is a timestamp on the same host and stays. A
       global list holding "t" would break every link to a moment in a video,
       and nobody would connect the two. */
    const landedVideo = await visit(`${base('videos.test')}/watch?si=Hk7Ab9&t=90`);
    const gotVideo = list.lastFor('videos.test');
    check('a host-scoped parameter is removed on its own host',
      gotVideo && !/[?&]si=/.test(gotVideo.target), JSON.stringify(gotVideo));
    check('...while a short name that means something there survives',
      gotVideo && /[?&]t=90(&|$)/.test(gotVideo.target), JSON.stringify(gotVideo));
    eq('...leaving the link to that moment intact',
      landedVideo, `${base('videos.test')}/watch?t=90`);

    // The same name, on a host it was not paired with, is not a tracker.
    const landedOther = await visit(`${base('news.test')}/watch?si=Hk7Ab9`);
    eq('the same name on another host is left alone',
      landedOther, `${base('news.test')}/watch?si=Hk7Ab9`);

    // Deny by default: a name on no list is never touched, however it looks.
    const landedUnknown = await visit(`${base('news.test')}/p?ref=sidebar&trk=9`);
    eq('a parameter on no list is never removed',
      landedUnknown, `${base('news.test')}/p?ref=sidebar&trk=9`);

    /* The skip list wins outright. A sign-in flow keeps even a parameter that
       is on the global list, because a stripped parameter there is a failed
       login with nothing on screen to explain it. */
    const landedLogin = await visit(`${base('login.test')}/oauth?utm_source=mail&state=xyz`);
    const gotLogin = list.lastFor('login.test');
    check('a skipped host keeps everything, global list included',
      gotLogin && /utm_source=mail/.test(gotLogin.target) && /state=xyz/.test(gotLogin.target),
      JSON.stringify(gotLogin));
    eq('...and is not redirected at all',
      landedLogin, `${base('login.test')}/oauth?utm_source=mail&state=xyz`);

    // A URL with nothing to remove must not be redirected to itself.
    const landedClean = await visit(`${base('news.test')}/plain?id=7`);
    eq('an already-clean URL is passed straight through',
      landedClean, `${base('news.test')}/plain?id=7`);

    /* Several trackers on one URL go in a single rewrite, not one redirect
       each: the rule names every parameter it can remove, so the browser is
       not sent round the loop five times for five parameters. */
    const landedMany = await visit(
      `${base('news.test')}/many?utm_source=a&id=1&utm_medium=b&fbclid=c`);
    eq('several trackers on one URL go together',
      landedMany, `${base('news.test')}/many?id=1`);

    /* A global tracker and a host-scoped one on the same URL. Both have to
       go, and they have to go together: the scoped rules name the global
       list as well as their own, so one rewrite covers both. Ranked the
       other way round the browser would be sent off with half the URL
       cleaned and have to come back for the rest, which is a second request
       the site can count and a second page load the user pays for.

       Counted at the server, by path, so a favicon cannot be mistaken for a
       second attempt at the page. */
    const beforeBoth = list.seen.length;
    const landedBoth = await visit(
      `${base('videos.test')}/both?utm_source=a&si=b&t=90`);
    const bothHits = list.seen.slice(beforeBoth)
      .filter(r => r.host === 'videos.test' && r.target.startsWith('/both'));
    eq('a global and a host-scoped tracker on one URL both go',
      landedBoth, `${base('videos.test')}/both?t=90`);
    eq('...in one rewrite, so the server is asked for the page once',
      bothHits.length, 1);

    const clLog = await optionsPage.evaluate(() => window.UEStore.logs.cleanlinks.get());
    const newsEntry = clLog.find(e => e.url.includes('/article'));
    check('the log records what was taken out of which link',
      newsEntry && newsEntry.removed.includes('utm_source') &&
      newsEntry.removed.includes('utm_medium'),
      JSON.stringify(newsEntry));
    check('...and what was left on it',
      newsEntry && newsEntry.kept.includes('id'), JSON.stringify(newsEntry));
    check('a skipped host is not recorded as cleaned',
      !clLog.some(e => e.url.includes('login.test')),
      JSON.stringify(clLog.map(e => e.url)));

    /* The two halves have to agree. The rules do the cleaning and the pure
       function writes the log, and they are built from the same config by the
       same module - but nothing forces that, and a drift between them is
       invisible: the URL still comes out clean while the log quietly describes
       a different edit. This is the check that would have caught it. */
    const worker = await (browser.targets()
      .find(t => t.type() === 'service_worker')).worker();
    const agreed = await worker.evaluate(async (port) => {
      const cfg = await self.UEStore.get('cleanlinks');
      const probe = (url) => {
        const out = self.UECleanLinks.clean(url, cfg);
        return { url: out.url, removed: out.removed, kept: out.kept };
      };
      return {
        news: probe(`http://news.test:${port}/article?utm_source=newsletter&utm_medium=email&id=7`),
        video: probe(`http://videos.test:${port}/watch?si=Hk7Ab9&t=90`),
        rules: (await chrome.declarativeNetRequest.getDynamicRules()).length
      };
    }, list.port);

    eq('the log half lands on the same URL the rules produced',
      agreed.news.url, `${base('news.test')}/article?id=7`);
    check('...naming exactly what it took out',
      agreed.news.removed.join(',') === 'utm_source,utm_medium' &&
      agreed.news.kept.join(',') === 'id', JSON.stringify(agreed.news));
    eq('...and it is host-aware in the same way',
      agreed.video.url, `${base('videos.test')}/watch?t=90`);
    check('the rules are installed in Chrome, not just computed',
      agreed.rules > 0, `${agreed.rules} dynamic rules`);

    /* Shrinking the lists has to shrink the rule set. A rebuild that cleared
       a fixed span of ids would leave the tail of a longer previous set
       installed, and those rules would go on rewriting URLs with nothing in
       settings left to explain it. */
    const shrunk = await worker.evaluate(async () => {
      const big = { enabled: true, log: true, skip: [], scoped: [], global: [] };
      for (let i = 0; i < 400; i++) big.global.push('trk_' + i);
      await self.UEStore.set('cleanlinks', big);
      await new Promise(r => setTimeout(r, 600));
      const manyLive = await chrome.declarativeNetRequest.getDynamicRules();
      const many = manyLive.length;
      const manyComputed = self.UECleanLinks.rulesFrom(big).length;

      await self.UEStore.set('cleanlinks', {
        enabled: true, log: true, skip: [], scoped: [], global: ['utm_source']
      });
      await new Promise(r => setTimeout(r, 600));
      const few = await chrome.declarativeNetRequest.getDynamicRules();
      const out = { many, manyComputed, few: few.length, params: few.flatMap(r =>
        r.action.redirect.transform.queryTransform.removeParams) };

      // Put the seeded lists back: the checks after this one, and the
      // screenshot, are written against them.
      await self.UEStore.set('cleanlinks', {
        enabled: true,
        log: true,
        global: ['utm_source', 'utm_medium', 'fbclid'],
        scoped: [
          { hosts: ['videos.test'], params: ['si'] },
          { hosts: ['shop.test'], params: ['ref'] }
        ],
        skip: ['login.test']
      });
      await new Promise(r => setTimeout(r, 600));
      return out;
    });

    /* Compared against what the build produced, not against "more than one".
       The weaker form was satisfied by a rule set that was never replaced:
       updateDynamicRules is all-or-nothing, so a refused write leaves the
       previous rules in place, and counting them found four and called it
       chunking. */
    check('a long list installs one rule per name, all of them accepted',
      shrunk.many === 400 && shrunk.manyComputed === 400,
      JSON.stringify({ installed: shrunk.many, computed: shrunk.manyComputed }));
    check('shrinking the list leaves nothing of the longer set behind',
      shrunk.few === 1 && shrunk.params.join(',') === 'utm_source',
      JSON.stringify(shrunk));

    /* More names than Chrome will hold rules for. The whole set must not be
       refused over it: an atomic failure cleans nothing at all, which is
       worse than cleaning most things, and is exactly how the 2KB bug turned
       one bad rule into a dead feature.

       Driven through applyRules rather than through settings, because the
       8KB-per-item sync quota stops a list this long ever being stored -
       which is most of why the ceiling is remote. Remote is not unreachable,
       and the behaviour at the edge is the part worth pinning down. */
    const overflow = await worker.evaluate(async () => {
      const limit = chrome.declarativeNetRequest.MAX_NUMBER_OF_REGEX_RULES;
      const big = { enabled: true, log: false, skip: [], scoped: [], global: [] };
      for (let i = 0; i < limit + 200; i++) big.global.push('over_' + i);

      await self.UECleanLinks.applyRules(big);
      const live = await chrome.declarativeNetRequest.getDynamicRules();
      const names = new Set(live.flatMap(r =>
        r.action.redirect.transform.queryTransform.removeParams));

      // Put the stored config back in force.
      await self.UECleanLinks.applyRules(await self.UEStore.get('cleanlinks'));
      return {
        limit,
        installed: live.filter(r => r.id >= self.UECleanLinks.FIRST_RULE_ID).length,
        // A name whose own rule was left out still comes off the URL when it
        // travels with one that fits, because every action names the list.
        lastNameStillRemoved: names.has('over_' + (limit + 199))
      };
    });

    eq('past Chrome\'s rule limit the set is trimmed, not refused',
      overflow.installed, overflow.limit);
    check('...and a name whose rule was dropped is still removed alongside one that fits',
      overflow.lastNameStillRemoved, JSON.stringify(overflow));

    /* ---------------- the rebuild that was not needed

       applyRules runs from init, and init runs on every service worker start.
       It used to rebuild unconditionally, which cost nothing anyone would
       notice once - and a worker start is not once. The worker is terminated
       after about 30 seconds idle and any navigation brings it back, so a
       browsing session is a long run of cold starts, each tearing down 61
       regex rules and recompiling the identical set. Dynamic rules are
       Chrome's and outlive the worker; it was rebuilding what it was handed.

       Driven here as two applies in a row, which is the state a cold start
       finds: the rules in place, the stamp stored, the config unchanged. The
       cold start itself is measured in test/repro-perf.js, which waits the
       worker out - too slow to belong in the gate, and the decision is what
       can regress. */
    const rebuild = await worker.evaluate(async () => {
      const cfg = await self.UEStore.get('cleanlinks');

      // A changed config, so the first of these has work to do.
      const edited = Object.assign({}, cfg,
        { global: cfg.global.concat('ue_rebuild_probe') });
      await self.UECleanLinks.applyRules(edited);
      const onChange = Object.assign({}, self.UECleanLinks.lastApply());
      const afterChange = (await chrome.declarativeNetRequest.getDynamicRules()).length;

      // The same config again. This is what a worker start asks for.
      await self.UECleanLinks.applyRules(edited);
      const onRestart = Object.assign({}, self.UECleanLinks.lastApply());
      const afterRestart = (await chrome.declarativeNetRequest.getDynamicRules()).length;

      /* The stamp has to be wrong in a way the live rules cannot hide. Rules
         cleared behind the extension's back, stamp left naming them: skipping
         on the stamp alone would call this correct and leave the feature
         installed-looking and dead. */
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: (await chrome.declarativeNetRequest.getDynamicRules())
          .map(r => r.id)
      });
      await self.UECleanLinks.applyRules(edited);
      const onCleared = Object.assign({}, self.UECleanLinks.lastApply());
      const afterCleared = (await chrome.declarativeNetRequest.getDynamicRules()).length;

      // Put the stored config back in force for what follows.
      await self.UECleanLinks.applyRules(cfg);
      return {
        onChange, afterChange, onRestart, afterRestart, onCleared, afterCleared,
        stampKey: self.UECleanLinks.STAMP_KEY,
        prunedLocal: self.UEStore.REMOVED_LOCAL_KEYS
      };
    });

    check('an edit to the lists rebuilds the rules',
      rebuild.onChange.rebuilt === true && rebuild.afterChange > 0,
      JSON.stringify({ apply: rebuild.onChange, live: rebuild.afterChange }));
    check('...and asking for the same rules again rebuilds nothing',
      rebuild.onRestart.rebuilt === false &&
      rebuild.afterRestart === rebuild.afterChange,
      JSON.stringify({ apply: rebuild.onRestart, live: rebuild.afterRestart }));
    check('...while reporting them as installed, so the settings page is not told the feature is off',
      rebuild.onRestart.installed === rebuild.afterChange &&
      rebuild.onRestart.error === null,
      JSON.stringify(rebuild.onRestart));
    check('rules cleared behind its back are rebuilt, stamp or no stamp',
      rebuild.onCleared.rebuilt === true &&
      rebuild.afterCleared === rebuild.afterChange,
      JSON.stringify({ apply: rebuild.onCleared, live: rebuild.afterCleared }));
    /* The wallpaper was deleted out from under a user exactly this way: a
       live key that looked like a leftover, named on the prune list. The
       stamp is the next key with that shape. */
    check('the rules stamp is not on the list of local keys to clear',
      rebuild.prunedLocal.indexOf(rebuild.stampKey) === -1,
      `${rebuild.stampKey} vs ${JSON.stringify(rebuild.prunedLocal)}`);

    /* Switching it off has to stop the rewriting, not just stop the logging.
       The rules live in Chrome rather than in the page, so a toggle that only
       reached the content script would leave them installed and the feature
       would keep running with its switch off. */
    await optionsPage.evaluate(() => window.UEStore.set('cleanlinks', { enabled: false }));
    await optionsPage.evaluate(() => new Promise(r => setTimeout(r, 500)));
    const landedOff = await visit(`${base('news.test')}/off?utm_source=x&id=7`);
    eq('switching it off leaves the URL alone',
      landedOff, `${base('news.test')}/off?utm_source=x&id=7`);

    await optionsPage.evaluate(() => window.UEStore.set('cleanlinks', { enabled: true }));
    await optionsPage.evaluate(() => new Promise(r => setTimeout(r, 500)));
    const landedBack = await visit(`${base('news.test')}/on?utm_source=x&id=7`);
    eq('switching it back on resumes without a reload',
      landedBack, `${base('news.test')}/on?id=7`);

    /* ---------------- the new tab page (features/cleantab)

       The page replaces Chrome's new tab, and the thing that matters most
       about it is what it does not look like. Chrome has to draw something
       in the tab strip for whatever page it is showing, and with no icon
       declared it falls back to the extension's own - so every new tab
       carried the extension's logo, which is the one way a replacement page
       gives itself away at a glance.

       Checked at both ends: that the page declares an icon of its own, and
       that the bytes behind it are a real PNG with nothing in it. */

    console.log('\n--- the new tab page (features/cleantab) ---');

    const override = await optionsPage.evaluate(() =>
      (chrome.runtime.getManifest().chrome_url_overrides || {}).newtab || null);
    eq('the manifest claims the new tab page',
      override, 'features/cleantab/newtab.html');

    /* Opened as chrome://newtab/ - what the browser does when you press
       cmd-T - and not as the extension URL directly, so the override itself
       is under test and not merely the page behind it.

       chrome.tabs is no use for this. It keeps answering chrome://newtab/
       however long you wait, because that is the tab's logical address; the
       document it commits is the extension's. The committed URL is the one
       that says whether the override took. */
    const ntPage = await browser.newPage();
    const asked = [];
    const cdp = await ntPage.createCDPSession();
    await cdp.send('Network.enable');
    cdp.on('Network.requestWillBeSent', e => asked.push(e.request.url));
    await ntPage.goto('chrome://newtab/', { waitUntil: 'load' });
    await ntPage.evaluate(() => new Promise(r => setTimeout(r, 500)));

    check('pressing cmd-T lands on it',
      ntPage.url() === `chrome-extension://${id}/features/cleantab/newtab.html`,
      ntPage.url());

    const icon = await ntPage.evaluate(async () => {
      const link = document.querySelector('link[rel~="icon"]');
      if (!link) return { declared: false };
      const bytes = new Uint8Array(
        await fetch(link.href).then(r => r.arrayBuffer()));
      return {
        declared: true,
        href: link.href,
        // PNG magic, then width and height out of the IHDR header.
        png: [...bytes.slice(0, 4)].join(','),
        width: new DataView(bytes.buffer).getUint32(16),
        height: new DataView(bytes.buffer).getUint32(20),
        colourType: bytes[25],
        size: bytes.length
      };
    });

    eq('the new tab page is titled like Chrome\'s own',
      await ntPage.title(), 'New Tab');
    check('it declares an icon rather than leaving Chrome to pick one',
      icon.declared, JSON.stringify(icon));
    check('...and Chrome asks for that icon, not the extension\'s',
      asked.some(u => /\/features\/cleantab\/chrome-logo(-dark)?\.png$/.test(u)) &&
      !asked.some(u => /\/icons\/icon\d+\.png$/.test(u)),
      JSON.stringify(asked.filter(u => /\.png$/.test(u))));
    check('...which is a real PNG and not a 404 ntPage',
      icon.png === '137,80,78,71', JSON.stringify(icon));
    /* 64x64 with alpha. The size is the point: a collapsed vertical tab strip
       identifies a tab by its favicon alone, so the icon has to survive being
       the only thing there. This caught a transparent 1x1 that looked right
       in horizontal tabs, where the title still named the tab. */
    check('...the real Chrome logo, big enough to be the tab\'s only mark',
      icon.width === 64 && icon.height === 64 && icon.colourType === 6,
      JSON.stringify(icon));

    /* Two icons, one per scheme, chosen by favicon.js.

       The obvious way to write this - two `<link>`s with `media`, and emulate
       each scheme - was written first and passed while the feature was broken
       in the browser. Two mistakes compounded. `emulateMediaFeatures` forces
       the feature inside the renderer and changes which icons Chrome fetches,
       so it cannot see Chrome's real link selection; and the dark assertion
       used `includes`, which holds just as well when Chrome fetches BOTH
       files and paints the light one. It did fetch both.

       So this asks for the whole set and demands exactly one file, which is
       the claim that was actually false. `--force-dark-mode` and a real page
       load stand in for emulation. */
    async function iconFetchedUnder(args) {
      const b = await puppeteer.launch({
        executablePath: CHROME, headless: !HEADFUL, enableExtensions: true,
        args: ['--no-first-run', '--no-default-browser-check', ...args]
      });
      try {
        const extId = await b.installExtension(ROOT);
        for (let i = 0; i < 60; i++) {
          if (b.targets().find(t => t.type() === 'service_worker' &&
            t.url().includes(extId))) break;
          await new Promise(r => setTimeout(r, 100));
        }
        const page = await b.newPage();
        const got = [];
        const session = await page.createCDPSession();
        await session.send('Network.enable');
        session.on('Network.requestWillBeSent', e => got.push(e.request.url));
        await page.goto(
          `chrome-extension://${extId}/features/cleantab/newtab.html`,
          { waitUntil: 'load' });
        await page.evaluate(() => new Promise(r => setTimeout(r, 900)));
        const scheme = await page.evaluate(() =>
          matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        const href = await page.evaluate(() =>
          document.querySelector('link[rel~="icon"]').getAttribute('href'));
        return {
          scheme, href,
          fetched: [...new Set(got
            .filter(u => /chrome-logo(-dark)?\.png$/.test(u))
            .map(u => u.split('/').pop()))]
        };
      } finally { await b.close(); }
    }

    const darkRun = await iconFetchedUnder(['--force-dark-mode']);
    check('a dark browser resolves the page to dark',
      darkRun.scheme === 'dark', JSON.stringify(darkRun));
    check('...and the icon link ends up on the dark-ring mark',
      darkRun.href.endsWith('chrome-logo-dark.png'), JSON.stringify(darkRun));
    /* The one that matters. Chrome ignores `media` on a favicon link, so the
       broken version fetched the dark file AND the light one and painted the
       light one. Anything but a single file here means that is back. */
    check('...and Chrome fetches that file and no other',
      darkRun.fetched.length === 1 &&
      darkRun.fetched[0] === 'chrome-logo-dark.png',
      JSON.stringify(darkRun));

    /* The upload is the whole feature. Driven through the ntPage's own file
       input, so the FileReader path a user takes is the one under test. */
    const shown = await ntPage.evaluate(async () => {
      // A 2x2 red PNG, built here so the test carries no binary fixture.
      const canvas = new OffscreenCanvas(2, 2);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(0, 0, 2, 2);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const file = new File([blob], 'wallpaper.png', { type: 'image/png' });

      const input = document.getElementById('image-upload');
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));

      await new Promise(r => setTimeout(r, 600));
      const painted = getComputedStyle(
        document.getElementById('background-container')).backgroundImage;
      const stored = await window.UEStore.getWallpaper();
      return { painted, storedPrefix: (stored || '').slice(0, 22) };
    });

    check('uploading a picture paints it on the new tab',
      /^url\("data:image\/png;base64,/.test(shown.painted),
      shown.painted.slice(0, 60));
    eq('...and keeps it, as an image, in local storage',
      shown.storedPrefix, 'data:image/png;base64,');

    await ntPage.reload({ waitUntil: 'load' });
    await ntPage.evaluate(() => new Promise(r => setTimeout(r, 500)));
    const survived = await ntPage.evaluate(() => getComputedStyle(
      document.getElementById('background-container')).backgroundImage);
    check('...and still has it after the tab is opened again',
      /^url\("data:image\/png;base64,/.test(survived), survived.slice(0, 60));

    await ntPage.screenshot({ path: path.join(ARTIFACTS, 'newtab.png') });
    await ntPage.close();

    /* ---------------- the settings page */

    console.log('\n--- the settings page ---');
    await optionsPage.reload({ waitUntil: 'load' });
    await optionsPage.evaluate(() => new Promise(r => setTimeout(r, 400)));

    const ui = await optionsPage.evaluate(() => ({
      rail: [...document.querySelectorAll('#tabs button')].map(b => b.dataset.page),
      panes: [...document.querySelectorAll('.pane')].map(p => p.id.replace('pane-', '')),
      // The features that share the X page, in the order they appear on it.
      xSections: [...document.querySelectorAll('#pane-x .feature')]
        .map(f => f.id.replace('feat-', '')),
      xHeadings: [...document.querySelectorAll('#pane-x .feature .pane-head h2')]
        .map(h => h.textContent),
      jumpLinks: [...document.querySelectorAll('#jump-x a')]
        .map(a => ({ href: a.getAttribute('href'), text: a.textContent })),
      pageTitle: document.querySelector('#pane-x .page-head h1').textContent,
      pageBlurb: document.querySelector('#page-x-blurb').textContent,
      /* The shell is centred, so it slides sideways by half a scrollbar
         whenever one appears - and the X page is long while the others are
         not. Reserving the gutter is what keeps it still. Headless Chrome
         uses overlay scrollbars and cannot reproduce the shift, so the
         declaration itself is what is guarded. */
      scrollbarGutter: getComputedStyle(document.documentElement).scrollbarGutter,
      toggles: [...document.querySelectorAll('#pane-x [data-toggle]')].map(t => t.dataset.toggle)
    }));

    check('the sidebar is one entry per page, X first',
      ui.rail.join(' ') === 'x cleantab redirector blurPanels cleanlinks',
      ui.rail.join(' '));
    check('every rail entry has a pane behind it',
      ui.rail.every(r => ui.panes.includes(r)), JSON.stringify(ui.panes));
    check('the removed features left no pane or section behind',
      !ui.panes.some(p => ['xBell', 'xNotifs', 'xChrome', 'xMetrics', 'xTheme'].includes(p)) &&
      !ui.xSections.includes('xTheme') && !ui.xSections.includes('xMetrics'),
      JSON.stringify({ panes: ui.panes, sections: ui.xSections }));

    check('both X features sit on the one X page',
      ui.xSections.join(' ') === 'xAds xBlocklist', ui.xSections.join(' '));
    check('each keeps its own heading and its own switch',
      ui.xHeadings.join(' | ') === 'Hide promoted posts | Blocked accounts' &&
      ui.toggles.join(' ') === 'xAds xBlocklist',
      JSON.stringify({ headings: ui.xHeadings, toggles: ui.toggles }));
    eq('the page is titled X', ui.pageTitle, 'X');
    check('the page says what it covers', /x\.com/.test(ui.pageBlurb), ui.pageBlurb);
    check('the jump bar links to every feature on the page',
      ui.jumpLinks.map(l => l.href).join(' ') === '#xAds #xBlocklist',
      JSON.stringify(ui.jumpLinks));
    eq('the scrollbar gutter is reserved, so pages do not slide sideways',
      ui.scrollbarGutter, 'stable');

    /* A link to one feature still works now that it shares a page: it selects
       the X page and scrolls to the right section. The scroll is animated, so
       it is waited out rather than timed - a fixed delay measures whatever the
       animation happens to have reached. */
    const settled = () => optionsPage.evaluate(() => new Promise(resolve => {
      /* setTimeout, not requestAnimationFrame: rAF is paused in a background
         tab, which is also why this page is fronted first. */
      let last = -1;
      let still = 0;
      let waited = 0;
      const tick = () => {
        if (window.scrollY === last) {
          if (++still > 4) return resolve(window.scrollY);
        } else {
          still = 0;
          last = window.scrollY;
        }
        if ((waited += 50) > 4000) return resolve(window.scrollY);
        setTimeout(tick, 50);
      };
      tick();
    }));

    await optionsPage.bringToFront();
    await optionsPage.evaluate(() => { location.hash = 'cleanlinks'; });
    await settled();
    await optionsPage.evaluate(() => { location.hash = 'xBlocklist'; });
    await settled();

    const deep = await optionsPage.evaluate(() => ({
      activePane: document.querySelector('.pane.active').id,
      railSelected: document.querySelector('#tabs button[aria-selected="true"]').dataset.page,
      scrollY: window.scrollY,
      targetTop: document.getElementById('feat-xBlocklist').getBoundingClientRect().top,
      adsTop: document.getElementById('feat-xAds').getBoundingClientRect().top
    }));
    eq('a link to one feature opens the page it is on', deep.activePane, 'pane-x');
    eq('...and marks that page in the sidebar', deep.railSelected, 'x');
    check('...and scrolls the feature to the top of the window',
      deep.targetTop >= 0 && deep.targetTop < 60 && deep.scrollY > 0,
      JSON.stringify({ scrollY: deep.scrollY, targetTop: Math.round(deep.targetTop) }));
    check('...leaving the section above it above it',
      deep.adsTop < deep.targetTop, JSON.stringify({
        adsTop: Math.round(deep.adsTop), targetTop: Math.round(deep.targetTop) }));

    await optionsPage.evaluate(() => { location.hash = 'redirector'; });
    await settled();
    const back = await optionsPage.evaluate(() => ({
      activePane: document.querySelector('.pane.active').id,
      scrollY: window.scrollY
    }));
    eq('picking a page in the sidebar opens it', back.activePane, 'pane-redirector');
    eq('...at the top', back.scrollY, 0);

    /* The popup and the settings page read the same registry, so they cannot
       disagree about what exists or what it is called. */
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${id}/popup/popup.html`, { waitUntil: 'load' });
    await popup.evaluate(() => new Promise(r => setTimeout(r, 300)));
    const popupRows = await popup.evaluate(() => [...document.querySelectorAll('#feature-list > li')]
      .map(li => li.classList.contains('group')
        ? `# ${li.querySelector('.group-name').textContent}`
        : li.querySelector('.name').textContent));
    check('the popup is grouped the same way, in the same order',
      popupRows.join(' | ') ===
        '# X | Hide promoted posts | Blocked accounts | ' +
        '# Elsewhere | Clean new tab | URL redirector | Blur AI side panels | Clean links',
      popupRows.join(' | '));
    await popup.screenshot({ path: path.join(ARTIFACTS, 'popup.png') });
    await popup.close();

    await optionsPage.setViewport({ width: 1040, height: 1200 });
    await optionsPage.evaluate(() => { location.hash = 'x'; window.scrollTo(0, 0); });
    await settled();
    await optionsPage.screenshot({ path: path.join(ARTIFACTS, 'options-x.png'), fullPage: true });

    await optionsPage.evaluate(() => { location.hash = 'cleanlinks'; window.scrollTo(0, 0); });
    await settled();
    await optionsPage.screenshot({
      path: path.join(ARTIFACTS, 'options-cleanlinks.png'), fullPage: true });

    /* ---------------- how a setting is written

       The one function every surface writes through, and it had the widest
       bug in here. Checked from an extension page, which is where all three
       writing surfaces run. */

    console.log('\n--- writing a setting (lib/storage.js) ---');

    /* REGRESSION: a write stores the keys it was given and nothing else.

       set() merged its patch over get(), and get() fills in every default -
       so the first write to a namespace put the whole of UE_DEFAULTS into
       sync storage. withDefaults returns a stored list as-is, so that copy
       then shadowed the shipped one for good: flipping the Clean links switch
       froze its 33 tracking parameters, its 7 host pairings and its 5 skipped
       hosts at the version that machine happened to have, and no later
       release could add to any of them. Nothing said so. The switch, the
       lists and the rule count all looked exactly right. */
    const written = await optionsPage.evaluate(async () => {
      await chrome.storage.sync.remove('cleanlinks');
      await window.UEStore.set('cleanlinks', { enabled: false });
      await window.UEStore.set('cleanlinks', { enabled: true });
      const stored = (await chrome.storage.sync.get('cleanlinks')).cleanlinks;
      const merged = await window.UEStore.get('cleanlinks');
      return { storedKeys: Object.keys(stored), merged: merged.global.length };
    });
    check('a toggle stores the switch and not the lists behind it',
      written.storedKeys.join(',') === 'enabled', JSON.stringify(written.storedKeys));
    check('...while the shipped list is still what the feature reads',
      written.merged > 25, `${written.merged} names`);

    /* So a name added to the shipped list in a later release reaches someone
       who has already used the extension. Added to UE_DEFAULTS in this page's
       own copy, which is what a new version amounts to from storage's side. */
    const reaches = await optionsPage.evaluate(async () => {
      window.UE_DEFAULTS.cleanlinks.global.push('new_tracker_from_a_later_release');
      const merged = await window.UEStore.get('cleanlinks');
      const found = merged.global.includes('new_tracker_from_a_later_release');
      /* Put the shipped list back before anything else reads it. This also
         has to be a list of its own: get() used to hand back UE_DEFAULTS's
         own array, so popping here emptied what had just been measured. */
      window.UE_DEFAULTS.cleanlinks.global.pop();
      return { found, aCopy: merged.global !== window.UE_DEFAULTS.cleanlinks.global };
    });
    check('a tracker name added in a later release reaches a user who has one stored',
      reaches.found, `present in the effective list: ${reaches.found}`);
    check('...and what get() hands back is a copy, not the shipped list itself',
      reaches.aCopy, 'a caller editing it would have edited UE_DEFAULTS');

    /* REGRESSION: two writes to one namespace at once both land.

       set() is a read-modify-write and nothing serialised it, so two of them
       starting together each read the namespace before the other wrote, and
       the later write won whole. The settings page issues pairs like this
       routinely - a debounced list save landing beside a checkbox change. */
    const both = await optionsPage.evaluate(async () => {
      await chrome.storage.sync.set({ xAds: { enabled: true } });
      await Promise.all([
        window.UEStore.set('xAds', { labels: ['Ad', 'Promoted', 'Werbung'] }),
        window.UEStore.set('xAds', { log: false })
      ]);
      const stored = (await chrome.storage.sync.get('xAds')).xAds;
      return { labels: stored.labels, log: stored.log };
    });
    check('a list saved at the same moment as a checkbox keeps both',
      (both.labels || []).includes('Werbung') && both.log === false,
      JSON.stringify(both));

    /* The migration for everyone who already has a frozen copy. Dropping only
       the keys that still match the shipped default hands those back; a key
       the user actually changed does not match one and stays. */
    const unfrozen = await optionsPage.evaluate(async () => {
      await chrome.storage.sync.set({
        cleanlinks: {
          enabled: true,
          global: window.UE_DEFAULTS.cleanlinks.global.slice(),
          skip: ['a-host-the-user-added.test']
        }
      });
      const dropped = await window.UEStore.pruneDefaultedKeys();
      const stored = (await chrome.storage.sync.get('cleanlinks')).cleanlinks;
      const merged = await window.UEStore.get('cleanlinks');
      return { dropped, storedKeys: Object.keys(stored), skip: merged.skip };
    });
    check('a stored copy of the shipped list is handed back to the default',
      unfrozen.dropped.includes('cleanlinks.global') &&
        !unfrozen.storedKeys.includes('global'),
      JSON.stringify(unfrozen));
    check('...and a list the user actually changed is left alone',
      unfrozen.skip.join(',') === 'a-host-the-user-added.test',
      JSON.stringify(unfrozen.skip));
    check('...so it is not among the keys the prune dropped',
      !unfrozen.dropped.includes('cleanlinks.skip'), JSON.stringify(unfrozen.dropped));

    /* REGRESSION: the settings page follows a change made in the popup.

       It read every switch once at load and never subscribed, so a feature
       turned off in the popup still showed as on here - and this is the
       switch the user reaches for next. Every content script already followed
       storage; this page was the one surface that did not. */
    const followed = await optionsPage.evaluate(async () => {
      const input = document.querySelector('[data-toggle="blurPanels"]');
      await window.UEStore.set('blurPanels', { enabled: true });
      await new Promise(r => setTimeout(r, 250));
      const before = input.checked;
      // What the popup's own switch does, written from elsewhere.
      await window.UEStore.set('blurPanels', { enabled: false });
      await new Promise(r => setTimeout(r, 400));
      return { before, after: input.checked };
    });
    check('a switch turned off elsewhere shows as off on the settings page',
      followed.before === true && followed.after === false, JSON.stringify(followed));
    await optionsPage.evaluate(() => window.UEStore.set('blurPanels', { enabled: true }));

    /* ---------------- settings left behind by a removed feature */

    console.log('\n--- cleaning up after a removed feature ---');
    /* xBell, xNotifs, xChrome, xMetrics and xTheme were removed. Their
       cleantab has now gone the same way. Their settings are still in
       sync storage on any machine that ran the old build, costing quota and
       showing up in an export. This is the mechanism that clears them, and
       the only thing that makes deleting a feature a complete act. */
    const pruned = await optionsPage.evaluate(async () => {
      await chrome.storage.sync.set({ xTheme: { enabled: true }, xMetrics: { enabled: true } });
      const before = Object.keys(await chrome.storage.sync.get(null));
      const dropped = await window.UEStore.pruneRemovedNamespaces();
      const after = Object.keys(await chrome.storage.sync.get(null));
      return { before, dropped, after };
    });
    check('settings from a removed feature are found',
      pruned.dropped.includes('xTheme') && pruned.dropped.includes('xMetrics'),
      JSON.stringify(pruned.dropped));
    check('...and cleared from sync storage',
      !pruned.after.includes('xTheme') && !pruned.after.includes('xMetrics'),
      JSON.stringify(pruned.after));
    check('a live feature is never pruned',
      pruned.after.includes('xAds') && pruned.after.includes('xBlocklist'),
      JSON.stringify(pruned.after));

    /* The same mechanism for storage.local, which holds the caches and logs
       that are deliberately not namespaces and so are invisible to the prune
       above. Its list is empty, and these checks are about what it must not
       do while it is.

       The wallpaper is named here because it was on that list for one
       release. It is a user's own uploaded picture, held under a key that
       looks exactly like a leftover, and the prune deleted it on the next
       reload - silently, since nothing asks before clearing what it thinks
       is dead. Anything the extension still reads has to survive. */
    const localPruned = await optionsPage.evaluate(async () => {
      await chrome.storage.local.set({
        'cleantab.backgroundImage': 'data:image/png;base64,AAAA',
        'xTheme.cache': 'left behind by a feature that is gone'
      });
      const dropped = await window.UEStore.pruneRemovedLocalKeys();
      const after = Object.keys(await chrome.storage.local.get(null));
      const wallpaper = await window.UEStore.getWallpaper();
      return { dropped, after, wallpaper, list: window.UEStore.REMOVED_LOCAL_KEYS };
    });
    check('an uploaded wallpaper survives the prune',
      localPruned.wallpaper === 'data:image/png;base64,AAAA',
      JSON.stringify(localPruned.wallpaper));
    check('...and is not on the list of things to clear',
      localPruned.list.indexOf('cleantab.backgroundImage') === -1,
      JSON.stringify(localPruned.list));
    check('...nor is a log that is still in use',
      localPruned.after.includes('xAds.log'), JSON.stringify(localPruned.after));
    check('the prune drops only what it was told to',
      localPruned.dropped.length === 0 &&
      localPruned.after.includes('xTheme.cache'), JSON.stringify(localPruned));

    /* ---------------- nothing threw anywhere

       Every surface, not just the page the content scripts run on. These
       pages wire themselves up from the registry at load time, so a rename or
       a removal that half-lands leaves a blank settings page and an error in a
       console nobody is watching. Each is opened fresh, with listeners
       attached before the navigation so nothing during load is missed. */

    console.log('\n--- console ---');
    const surfaces = [
      ['the X page', 'https://x.com/home'],
      ['the settings page', `chrome-extension://${id}/options/options.html`],
      ['the settings page, deep-linked', `chrome-extension://${id}/options/options.html#xBlocklist`],
      ['the settings page, on a dead link', `chrome-extension://${id}/options/options.html#xTheme`],
      ['the settings page, on the clean links page',
        `chrome-extension://${id}/options/options.html#cleanlinks`],
      ['the popup', `chrome-extension://${id}/popup/popup.html`],
      /* The page you see most, and until now the only extension surface this
         sweep did not open. favicon.js runs here and nothing else watches it;
         an error in it leaves the icon on whichever file the markup declared,
         which looks exactly like the icon being wrong rather than broken. */
      ['the new tab page', `chrome-extension://${id}/features/cleantab/newtab.html`]
    ];

    /* The worker runs the redirector, clean links and the blocklist, and
       until now nothing in this suite looked at what it logged. An error
       thrown in there is exactly the kind that never reaches a page. */
    {
      const target = browser.targets().find(t => t.type() === 'service_worker');
      const sw = await target.worker();
      const errors = [];
      target.browserContext();
      sw.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      const state = await sw.evaluate(() => ({
        modules: ['UENavigation', 'UERedirector', 'UECleanLinks', 'UEXAdsLog', 'UEXBlocklist']
          .filter(m => typeof self[m] === 'object'),
        store: typeof self.UEStore.logs.cleanlinks.append,
        /* The route reporter's hosts are read out of the manifest rather than
           written again in JavaScript, so the filter cannot drift from where
           the listening scripts are actually injected.

           This used to assert the hosts of EVERY content_scripts entry, and
           so pinned the bug in place. Only blur-panels calls onNavigate, and
           it is not on X - but x.com was watched all the same, and every
           route change there started the worker to deliver a message with
           nothing listening. On a site that is nothing but route changes. */
        routeHosts: self.UENavigation.hostsFromManifest(),
        routeListeners: self.UENavigation.LISTENERS,
        listeningHosts: (chrome.runtime.getManifest().content_scripts || [])
          .filter(e => (e.js || []).some(f => self.UENavigation.LISTENERS.includes(f)))
          .flatMap(e => e.matches)
          .map(p => (p.split('://')[1] || '').split('/')[0].replace(/^\*\./, '')),
        allInjectedHosts: (chrome.runtime.getManifest().content_scripts || [])
          .flatMap(e => e.matches)
          .map(p => (p.split('://')[1] || '').split('/')[0].replace(/^\*\./, ''))
      }));
      check('every background module came up in the worker',
        state.modules.length === 5, JSON.stringify(state.modules));
      check('the route reporter watches every host whose scripts listen for it',
        state.routeHosts.length > 0 &&
          [...new Set(state.listeningHosts)].every(h => state.routeHosts.includes(h)),
        `watching ${JSON.stringify(state.routeHosts)}, listening hosts are ` +
        `${JSON.stringify([...new Set(state.listeningHosts)])}`);
      check('...and watches nothing else, so a route change nobody is listening for is free',
        state.routeHosts.every(h => state.listeningHosts.includes(h)) &&
          state.routeHosts.length < [...new Set(state.allInjectedHosts)].length,
        `watching ${JSON.stringify(state.routeHosts)}, the manifest injects ` +
        `into ${JSON.stringify([...new Set(state.allInjectedHosts)])}`);
      /* The one thing the manifest cannot say. UENavigation.LISTENERS names
         the content scripts that call UEDom.onNavigate, and nothing at
         runtime can check that claim - so it is checked here, against the
         files. A feature that starts asking for route changes without being
         named there would get none, silently, which is the exact shape of
         the bug this module was written to fix. */
      {
        const callers = [];
        for (const dir of fs.readdirSync(path.join(ROOT, 'features'))) {
          const file = path.join(ROOT, 'features', dir, 'content.js');
          if (!fs.existsSync(file)) continue;
          if (/UEDom\.onNavigate\s*\(/.test(fs.readFileSync(file, 'utf8'))) {
            callers.push(`features/${dir}/content.js`);
          }
        }
        check('the scripts it names are exactly the ones that call onNavigate',
          callers.length > 0 &&
            callers.slice().sort().join(',') ===
            state.routeListeners.slice().sort().join(','),
          `named ${JSON.stringify(state.routeListeners)}, on disk ` +
          `${JSON.stringify(callers)}`);
      }
      check('nothing logged an error in the service worker',
        errors.length === 0, JSON.stringify(errors));
    }

    for (const [name, url] of surfaces) {
      const fresh = await browser.newPage();
      const thrown = [];
      const logged = [];
      const unloadable = [];
      fresh.on('pageerror', e => thrown.push(String(e).split('\n')[0]));
      fresh.on('console', m => {
        if (m.type() === 'error') logged.push(m.text());
      });
      fresh.on('requestfailed', r =>
        unloadable.push(r.url().split('/').pop() + ': ' + ((r.failure() || {}).errorText || 'failed')));
      fresh.on('response', r => {
        if (r.status() >= 400) unloadable.push(r.url().split('/').pop() + ': HTTP ' + r.status());
      });

      if (url.startsWith('https://x.com')) await serveFixture(fresh);
      await fresh.goto(url, { waitUntil: 'load' });
      await fresh.evaluate(() => new Promise(r => setTimeout(r, 900)));

      check(`no uncaught error on ${name}`, thrown.length === 0, JSON.stringify(thrown));
      check(`nothing logged an error on ${name}`, logged.length === 0, JSON.stringify(logged));
      check(`every file ${name} asks for loads`, unloadable.length === 0, JSON.stringify(unloadable));

      /* An extension page that wired itself up has content. A blank one is
         exactly what a broken registry leaves behind, and it throws nothing
         that the checks above would see unless the error is uncaught. */
      if (!url.startsWith('https://')) {
        const filled = await fresh.evaluate(() =>
          document.querySelectorAll('#tabs button, #feature-list > li, #clock, main, body > *').length);
        check(`${name} rendered something`, filled > 0, `${filled} elements`);
      }
      await fresh.close();
    }

  } finally {
    const payload = {
      at: new Date().toISOString(),
      chrome: CHROME,
      passed: results.filter(r => r.pass).length,
      failed,
      total: results.length,
      results
    };
    fs.writeFileSync(path.join(ARTIFACTS, 'results.json'), JSON.stringify(payload, null, 2));
    if (browser) await browser.close();
    list.server.close();
  }

  /* A floor on how much ran. Deleting a block of assertions along with the
     feature it covered leaves the suite green at a smaller number, which reads
     as a pass. Raise this deliberately when adding coverage. */
  const FLOOR = 150;
  if (results.length < FLOOR) {
    console.log(`\n\x1b[31mFAIL\x1b[0m  only ${results.length} checks ran, expected at least ${FLOOR}`);
    console.log('        a block of assertions has probably been deleted');
    process.exitCode = 1;
  }

  console.log(`\n${results.length - failed}/${results.length} passed`);
  console.log(`artifact: ${path.join(ARTIFACTS, 'results.json')}`);
  if (failed) process.exitCode = 1;
}

main().catch(e => {
  console.error('\nharness failed:', e);
  process.exitCode = 1;
});

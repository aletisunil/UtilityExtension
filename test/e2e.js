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
  const server = http.createServer((req, res) => {
    if (req.url !== '/blocklist.txt') {
      res.writeHead(404).end('');
      return;
    }
    hits++;
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(body);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      url: `http://127.0.0.1:${server.address().port}/blocklist.txt`,
      hitCount: () => hits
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
    args: ['--no-first-run', '--no-default-browser-check']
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

    /* ---------------- everything on, the state the extension installs in */

    const optionsPage = await seed(browser, id, {
      settings: {
        xAds: { enabled: true },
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

    await chat.screenshot({ path: path.join(ARTIFACTS, 'blur-panels.png') });
    await chat.close();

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
      ui.rail.join(' ') === 'x redirector blurPanels cleantab', ui.rail.join(' '));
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
    await optionsPage.evaluate(() => { location.hash = 'cleantab'; });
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
        '# Elsewhere | URL redirector | Blur AI side panels | Clean new tab',
      popupRows.join(' | '));
    await popup.screenshot({ path: path.join(ARTIFACTS, 'popup.png') });
    await popup.close();

    await optionsPage.setViewport({ width: 1040, height: 1200 });
    await optionsPage.evaluate(() => { location.hash = 'x'; window.scrollTo(0, 0); });
    await settled();
    await optionsPage.screenshot({ path: path.join(ARTIFACTS, 'options-x.png'), fullPage: true });

    /* ---------------- settings left behind by a removed feature */

    console.log('\n--- cleaning up after a removed feature ---');
    /* xBell, xNotifs, xChrome, xMetrics and xTheme were removed. Their
       settings are still in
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
      ['the popup', `chrome-extension://${id}/popup/popup.html`],
      ['the new tab page', `chrome-extension://${id}/features/cleantab/newtab.html`]
    ];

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
  const FLOOR = 100;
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

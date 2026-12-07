/* Two costs the extension pays for nothing, each driven end to end.

   Written against the code that has them, where both claims fail, and kept as
   the before-and-after record of the fix. Companions to test/repro-bugs.js;
   the permanent guards live in test/e2e.js, which is what npm test runs.

   Neither of these is a wrong answer, which is why reading the code found them
   and the suite did not: the extension does exactly what it says, repeatedly,
   when it did not need to do it at all.

   Real Chrome, the real unpacked extension. Nothing is stubbed. The timing is
   the whole measurement, so it is slow on purpose: an MV3 worker is terminated
   after about 30 seconds idle, and waiting that out is the only honest way to
   get a cold start.

   A debugger must not be attached while that happens. DevTools pins a service
   worker alive, so an earlier version of this file attached first, measured a
   worker that never slept, and reported no problem at all. Nothing is attached
   here until after the start being measured.

   Run:  node test/repro-perf.js        (add --headful to watch)
   Artifact: test/artifacts/repro-perf.json */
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
  const mark = held ? '\x1b[32m  ok\x1b[0m' : '\x1b[31mCOST\x1b[0m';
  console.log(`${mark} ${id}  ${claim}\n       ${detail}`);
}

// The fixture under the name the manifest injects into. Everything else is
// refused: a measurement that needs the network is not this measurement.
async function serveAs(page, host, file) {
  const body = fs.readFileSync(file, 'utf8');
  await page.setRequestInterception(true);
  page.on('request', req => {
    const u = new URL(req.url());
    if (u.hostname !== host) { req.abort('blockedbyclient').catch(() => {}); return; }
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

  let starts = 0;
  browser.on('targetcreated', t => {
    if (t.type() === 'service_worker' && t.url().includes(id)) starts++;
  });
  const workerTarget = () => browser.targets().find(t =>
    t.type() === 'service_worker' && t.url().includes(id));
  const alive = () => !!workerTarget();

  // Wait the worker out. Returns false if it never went, which would make
  // every number below meaningless.
  async function idleOut() {
    let waited = 0;
    while (alive() && waited < 90000) { await settle(1000); waited += 1000; }
    return !alive();
  }

  for (let i = 0; i < 60 && !alive(); i++) await settle(250);
  await settle(2500);

  /* ================================================================= COST 1
     A route change on a host whose content scripts do not listen for one
     still wakes the worker.

     Only features/blur-panels/content.js calls UEDom.onNavigate, and it is
     injected on the chat hosts. lib/navigation.js reads its filter off every
     content_scripts entry instead, so it watches x.com and twitter.com too -
     where the scripts that are injected have no route listener at all. X is
     nothing but route changes. */
  {
    const x = await browser.newPage();
    await serveAs(x, 'x.com', FIXTURE);
    await x.goto('https://x.com/home', { waitUntil: 'load' });

    const slept = await idleOut();
    const before = starts;
    // One click that changes the route. No network navigation.
    await x.evaluate(() => history.pushState({}, '', '/i/notifications'));
    await settle(3000);
    const wokeOnX = starts - before;

    report('COST-1',
      'a route change on x.com does not start the service worker',
      slept && wokeOnX === 0,
      `the worker idled out (${slept}), then one history.pushState on x.com ` +
      `started it ${wokeOnX} time(s). Nothing injected into x.com listens for ` +
      `ue:navigate - only blur-panels does, and that is not on X - so the ` +
      `wake buys a message no one receives, plus everything a cold start runs.`);
    await x.close();
  }

  /* The same signal on a host that does want it must still arrive, or the
     saving above is just the feature turned off. */
  {
    const chat = await browser.newPage();
    /* The same viewport the suite uses. At the default 800x600 the panel that
       the route change reveals reaches the pointer parked below, and hover
       reveal unblurs it for the wrong reason - which reads exactly like the
       signal never arriving. */
    await chat.setViewport({ width: 1200, height: 800 });
    await serveAs(chat, 'claude.ai', CHAT_FIXTURE);
    await chat.goto('https://claude.ai/chat/1', { waitUntil: 'load' });
    await settle(900);
    await chat.mouse.move(500, 400);

    const slept = await idleOut();
    const before = starts;
    await chat.evaluate(() => window.routeToProjects());
    await settle(2500);
    const wokeOnChat = starts - before;

    const seen = await chat.evaluate(() => {
      const el = document.querySelector('[data-case="panel-after-route"]');
      return {
        tagged: el.classList.contains('ue-blur-panel'),
        blurred: getComputedStyle(el).filter
      };
    });

    report('COST-1b',
      'a route change on claude.ai still reaches the page',
      slept && wokeOnChat === 1 && seen.tagged && /blur\(/.test(seen.blurred),
      `the worker idled out (${slept}), the route change started it ` +
      `${wokeOnChat} time(s), and the panel it revealed came back blurred: ` +
      `${JSON.stringify(seen)}. This is the host that needs the signal.`);
    await chat.close();
  }

  /* ================================================================= COST 2
     Every worker start tears down the dynamic rules and writes the same ones
     back.

     Dynamic rules are Chrome's and outlive the worker, so a cold start finds
     them already there. applyRules runs unconditionally from init all the
     same: measured, every start after the first found 62 rules and wrote the
     same 62, which is 61 regex rules recompiled to reach the state it was
     handed. A start costs nothing to cause, so this is paid all day.

     Read after the start, never during: attaching first would stop the start
     from happening. */
  {
    const page = await browser.newPage();
    await page.goto('about:blank');
    const slept = await idleOut();

    // Any navigation starts the worker - clean links watches them all.
    await page.goto('https://nothing.invalid/').catch(() => {});
    await settle(2500);

    const target = workerTarget();
    const state = target
      ? await (await target.worker()).evaluate(async () => ({
        reports: typeof self.UECleanLinks.lastApply === 'function',
        apply: typeof self.UECleanLinks.lastApply === 'function'
          ? self.UECleanLinks.lastApply() : null,
        live: (await chrome.declarativeNetRequest.getDynamicRules()).length
      }))
      : { reports: false, apply: null, live: null };

    report('COST-2',
      'a worker start leaves rules that are already correct alone',
      slept && state.reports && state.apply && state.apply.rebuilt === false &&
        state.live > 0,
      state.reports
        ? `the worker idled out (${slept}) and started again with ${state.live} ` +
          `rules already installed; it reports rebuilt=${state.apply.rebuilt}.`
        : `the worker idled out (${slept}) and started again with ${state.live} ` +
          `rules already installed, and rebuilt all of them. applyRules does ` +
          `not ask whether it needs to, and reports nothing about the decision, ` +
          `so there is nothing here to read - which is the finding.`);

    /* And the saving must not cost correctness: a real change still has to
       take, or the rules go stale the first time a list is edited. */
    const opts = await browser.newPage();
    await opts.goto(`chrome-extension://${id}/options/options.html#cleanlinks`,
      { waitUntil: 'load' });
    await opts.evaluate(async () => {
      const cfg = await window.UEStore.get('cleanlinks');
      await window.UEStore.set('cleanlinks',
        { global: cfg.global.concat('ue_probe_param') });
    });
    await settle(1500);

    const after = workerTarget()
      ? await (await workerTarget().worker()).evaluate(async () => {
        const rules = await chrome.declarativeNetRequest.getDynamicRules();
        return {
          count: rules.length,
          hasProbe: rules.some(r => (r.condition.regexFilter || '')
            .includes('ue_probe_param'))
        };
      })
      : null;

    report('COST-2b',
      'an edit to the lists still rebuilds the rules',
      !!after && after.hasProbe && after.count === state.live + 1,
      `one parameter added: ${state.live} rules became ` +
      `${after && after.count}, and a rule matching it is installed ` +
      `(${after && after.hasProbe}). Skipping a rebuild must never skip this one.`);

    await opts.close();
    await page.close();
  }

  await browser.close();
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const file = path.join(ARTIFACTS, 'repro-perf.json');
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  const unpaid = results.filter(r => !r.held).length;
  console.log(`\n${unpaid} of ${results.length} claims do not hold`);
  console.log(`artifact: ${file}`);
}

main().catch(e => { console.error(e); process.exit(1); });

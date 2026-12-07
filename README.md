# Utility Extension

Personal browser tweaks in one Chrome extension, each with its own on/off
switch in the toolbar popup.

Most of it is aimed at X, so those features share one page in the settings and
one heading in the popup, and their names drop the "X" that would otherwise
repeat on every row. The sidebar stays four entries long however many X
features there are.

**X** - x.com, twitter.com

| Feature | What it does |
| --- | --- |
| Hide promoted posts | Removes sponsored posts, and promoted trends from the sidebar |
| Blocked accounts | Hides posts by accounts on a list you keep or fetch |

**Elsewhere**

| Feature | Where | What it does |
| --- | --- | --- |
| Clean new tab | New tab | A blank new tab with your own wallpaper, and no extension icon on it |
| URL redirector | Sites you name | Rewrites URLs using rules you write |
| Blur AI side panels | chatgpt.com, claude.ai, perplexity.ai | Blurs the chat sidebar until you hover it |
| Clean links | Every site | Strips tracking parameters out of URLs before the request is sent |

Sharing a page is a layout decision and nothing more. The two X features are
independent: each is its own settings namespace with its own switch, so any of
them can be turned off, or deleted, without touching the others.
`lib/features.js` is the single registry both surfaces render from - `UE_PAGES`
for the settings rail, `UE_GROUPS` for the popup - so a feature cannot be added
to one and forgotten on the other, and the jump links on the X page are built
from it too.

## Install

1. Open `chrome://extensions`
2. Turn on **Developer mode**
3. **Load unpacked**, and pick this folder

The settings page opens on first install. It is also reachable from the gear in
the toolbar popup.

This is built to be loaded unpacked, not published. It would still read as
multi-purpose under the Chrome Web Store's [single purpose policy](https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines-faq):
hiding ads on X, rewriting URLs and blurring a sidebar are three purposes, not
one. Publishing would mean splitting it up.

## Hide X promoted posts

Two rules, in order of how much they can be trusted:

1. The post sits inside `[data-testid="placementTracking"]`, X's own wrapper
   around promoted content. Tested as an **ancestor** only: X reuses the same
   testid *inside* ordinary posts for the media player, so asking whether the
   article *contains* one hides every post with a video in it.
2. A leaf `<span>` whose text is exactly `Ad`, `Promoted` or `Sponsored`, and
   which is **not** inside a `[lang]` block. `[lang]` is what X puts on authored
   text - the post itself, a quoted post, the composer - so this is what keeps
   the rule off a real post whose own words happen to be "Ad". Without that
   exclusion the rule misfires, and the misfire is invisible unless you are
   keeping the log.

### Promoted trends

The sidebar sells space too: a promoted trend sits in the **What's happening**
card among the real ones, marked "Promoted by …" in X's own chrome. Those are
hidden as well, from the same feature and with its own checkbox.

Only the one trend goes, never the card around it. The card holds the genuine
trends as well, and removing the whole thing is the business of an
interface-cleanup feature, which this is not.

The same `[lang]` rule does the work here. A trending phrase can be any words at
all, "Promoted" among them, and X marks a trend's phrase with `lang` just as it
marks a post's text - so a trend actually called *Promoted*, or *Promoted by
merit*, is left alone while the advertisement above it goes. There are tests for
both.

A promoted trend is also recorded, named by what it advertises rather than by
the marker line, and only once however often the sidebar re-renders - or
however often you change a setting. Those two are not the same guard. The log
dedupes on the permalink, which covers the same post seen in two tabs, and a
promoted trend has no permalink by design while a promoted unit often has none
either. So the page keeps its own record of what it has reported, and a
settings change deliberately does not clear it: judging every post again is
about what is hidden, not about what has already been written down. Without
that split, turning the feature off and on again recorded the whole screen a
second time.

### The record

Every hidden post is recorded with its author, a link back to it, the rule that
caught it, and the chain of `data-testid` values down to the element that
triggered it. That last field is the one worth reading: a hit at
`tweet > User-Name` is a real promoted byline, while one at `tweet > tweetText`
would be a post whose text merely said "Ad".

## Blocked accounts

Hides posts on x.com by who wrote them, from lists fetched over the network plus
handles you add yourself. It ships pointed at
`blockedforaireply.levels.io/api/usernames.txt`, a public list of accounts
reported for posting AI-generated replies.

A fetched list is somebody else's judgement about other people, so a few
thousand names will hold some you would not have picked. Three things follow
from that:

- **The default is to collapse, not to remove.** A blocked post becomes a
  one-line stub naming the account, which you can click open. Silent removal is
  available, but you never find out about the false positives you cannot see.
- **The allowlist wins over every source**, so you can keep a list and still
  override it without editing it.
- **The log is on by default.** It is how you find the names you disagree with.

Nothing else from a list is trusted either. Each line is validated against what
X actually allows in a handle (`[A-Za-z0-9_]{1,15}`) and anything else is
dropped, so a list can contribute names and nothing more. A leading `@`, a full
profile URL, `#` comments and blank lines are all accepted. A source that fails
to fetch keeps the handles it last gave, so one list going down does not empty
the blocklist - the settings page says which source failed and why.

Posts are matched only on a handle actually read off the byline, and nothing is
hidden on a blocked account's own profile: you went there on purpose.

## URL redirector

Rules are entirely yours: the extension ships with **no** rules and no built-in
opinion about any site. Each rule is a match pattern and a target template.

```
From:  *://medium.com/*
To:    https://freedium-mirror.cfd/{url}
Min path segments: 2
```

Placeholders: `{url}`, `{url_encoded}`, `{url_noscheme}`, `{host}`, `{path}`,
`{path_query}`.

Match patterns: `*://example.com/*`, `*://*.example.com/*`,
`https://example.com/@*`, or bare `example.com`. A leading `www.` is ignored.

**Min path segments** keeps section and home pages out of it - an article at
`/@author/slug` has 2. Two guards stop a rule from redirecting its own output:
a rule never fires on a page already served from its target origin, and never on
a URL that already contains that origin.

With the feature toggled off, rules still apply when you **reload** a page, so
you can keep redirects off and trigger them on demand.

### Links clicked in Gmail

Gmail, Outlook, Facebook and Reddit rewrite outbound links to point at their own
tracker, which then answers with a redirect. Chrome only reports the tracker URL
before the navigation, so a rule matching the real destination would never run -
pasting a Medium link would redirect, clicking the same link in an email would
not. **Follow link wrappers** (on by default) reads the destination out of the
wrapper before the rules run, so both behave the same.

Shorteners that reveal their destination only after a round trip (`t.co`,
`lnkd.in`, `bit.ly`) carry no URL to read, so they are handled separately: any
navigation that arrives somewhere via a redirect is matched against the rules on
arrival.

## Clean new tab

A blank page with your own wallpaper, in place of Chrome's new tab. Upload from
the button in the bottom-right corner, which fades in when you reach for it. The
image is a base64 data URL in `storage.local` - far past the 8KB sync allows for
a single item, so it stays on the machine it was uploaded on.

The detail that matters is the tab strip. Chrome has to draw something there for
whatever page it is showing, and with no icon declared it falls back to the
extension's own - so a replacement new tab advertises the extension on every
tab, which is exactly how it stops feeling like your browser. The page declares
Chrome's own logo and Chrome takes it: the suite asserts Chrome requests that
file and never asks for `icons/icon16.png`. The title is `New Tab`, the same as
Chrome's.

That icon was a transparent pixel first, reasoning that Chrome's own new tab
shows no icon and the nearest thing to no icon is an invisible one. True of the
horizontal tab strip, where the tab still carries its title. Collapsed vertical
tabs show the favicon and nothing else, and there an invisible icon is an empty
square indistinguishable from any other empty square - the tab became the one
you could not find.

Two files, because the mark needs to suit the strip it sits in:

| File | Ring | Source |
|---|---|---|
| `chrome-logo.png` | white | Chrome's own mark, 64px, out of the Google Chrome Framework bundle |
| `chrome-logo-dark.png` | `#202124` | the same mark, ring recoloured here |

Chrome ships no dark-mode logo - the framework resources, `Assets.car` and all
three `.pak` archives carry one mark, white ring, in every size. On a dark tab
strip that ring is a bright halo, so the dark one is made by recolouring it.

`favicon.js` picks between them, and the reason it is script is worth keeping.
**Chrome does not implement `media` on a favicon link.** Measured on Chrome
158, loading the real page five ways:

| Icons declared | What Chrome fetched |
|---|---|
| unconditional, then dark with `media` | both - and it paints the light one |
| dark with `media`, then unconditional | the light one |
| light and dark, both with `media` | nothing at all |
| dark and light, both with `media` | nothing at all |
| dark alone, with `media` | nothing at all |

A link carrying `media` is skipped outright, so the version that reads
correctly - one icon per scheme - leaves Chrome with no icon and sends it
straight back to the extension's own. Safari and Firefox do honour `media`,
which is exactly what makes the broken markup look right. The page therefore
declares one icon and `favicon.js` corrects it from `matchMedia`, running in
`<head>` so it beats Chrome's low-priority favicon fetch; in dark mode the
light file is never requested at all. It also listens for a theme change,
because the tab outlives one.

The suite asserts the claim that was actually false. The first version of this
test emulated each scheme with `emulateMediaFeatures` and passed while the tab
strip was visibly wrong: emulation forces the media feature inside the renderer
and changes which icons Chrome fetches, so it never saw the real selection, and
the dark assertion used `includes`, which holds just as well when Chrome
fetches both files and paints the wrong one. It now launches a `--force-dark-mode`
browser, loads the page for real, and demands exactly one file.

It is Google's trademark on a page that is not Google's, and the dark one is a
trademark this repo altered. Fine for an extension loaded unpacked in your own
browser; a thing to settle before it is ever published.

What cannot be fixed is the switch. `chrome_url_overrides` is read when the
extension loads, so no setting can hand the new tab back at runtime; the toggle
controls the wallpaper only. To get Chrome's own new tab - search box, shortcuts,
Customize Chrome - turn the extension off. The settings page says so in place of
pretending the switch does more.

## Clean links

Tracking parameters are taken out of a URL before the request leaves the
browser. It applies to every site, because it works on the URL and never on the
page - there is no per-site markup to learn, and so no per-site code.

The rule is deny by default: a parameter is removed only because it is named in
settings, so a name the extension has never heard of is always left alone. That
is what makes a list that runs on the whole web safe to have. The lists come in
three parts:

- **Remove everywhere** - the `utm_*` convention and per-vendor click ids
  (`fbclid`, `gclid`, `msclkid`). Both are keyed to where a click came from
  rather than to where it lands, so they turn up on domains unrelated to the
  vendor and need no host to be scoped to.
- **Remove on one site only** - short names that mean different things in
  different places. `si` is a share token on YouTube; `t` on the same host is a
  timestamp. A global list holding `t` would break every link to a moment in a
  video, and nothing would connect the two.
- **Never clean these sites** - sign-in, consent and payment hosts, where a
  stripped parameter is a failed login with nothing on screen to explain it.
  Checked first and wins outright.

It uses `declarativeNetRequest`, not the `webNavigation` path the redirector
takes. That is deliberate. `onBeforeNavigate` fires after the request is already
on its way, so the tracker has seen the parameters regardless, and finishing the
job with `chrome.tabs.update` costs a second page load. A redirector sends you
to a different site, which is a visible, deliberate jump; this runs on every
navigation all day and has to be invisible. Each rule carries a `regexFilter`
requiring one of its own parameters to be present, so a rule never asks Chrome
to redirect a URL to itself.

There is one rule per parameter name, and every rule's action removes the whole
list, so splitting the match does not split the edit: a link carrying five
trackers still costs one redirect. Rules for a scoped host outrank the global
ones and name both lists, so a YouTube link arriving with `utm_source` and `si`
on it loses both at once rather than going round twice.

That shape is also the fix for the one bug this feature has shipped. The rules
began as one per *chunk* of names, sized against a 1600-character budget - and
the budget was measured in the wrong unit. Chrome's 2KB cap is on the compiled
regex, not on its source, and it is reached at about 150 characters, sixteen of
these names. The default list is thirty-three. `updateDynamicRules` is atomic,
so the refusal of that single rule took every other rule with it: the feature
installed nothing and cleaned nothing, and said so only in the service worker
console. One name per rule puts the cap out of reach instead of managing a
budget near it, and the settings page now says so outright when Chrome is not
holding the rules.

`webNavigation` is still used, for the log only. It is the one place the URL you
asked for and the one you were sent to can be compared, and it changes nothing:
if that listener never ran, the cleaning would be identical.

The rules are built when something changes, and not on every worker start.
They used to be rebuilt on every one, because `applyRules` runs from `init` and
`init` runs whenever the worker comes up. Dynamic rules belong to Chrome and
outlive the worker, so that was rebuilding what it had just been handed:
instrumented to log what it found before writing, every start after the first
found the same 62 rules and wrote the same 62 back, 3 out of 3 - 61 regex rules
recompiled to arrive where it already was, at 5 to 9ms a time. Cheap once, and
a worker start is not once: the worker goes after about 30 seconds idle and any
navigation brings it back.

So a fingerprint of the rules last installed is kept beside them, in
`storage.local`. A rebuild is skipped only when that fingerprint and the live
rule count both agree; the fingerprint alone would call the rules correct after
something else had cleared them, which is the silent-dead-feature failure this
feature has already shipped once. The suite drives all three cases: an edit
rebuilds, the same config again does not, and rules cleared behind its back are
rebuilt whatever the fingerprint says.

Three limits worth knowing. Chrome matches `removeParams` against standard form
encoding, so a name needing escapes is not reliably removable - those are
rejected in settings rather than silently ignored. A `#fragment` never reaches
the network, so fragment trackers are out of reach of this mechanism entirely.
And Chrome holds at most 1000 regex rules, so a list past that has its tail left
off rather than letting the whole set be refused; settings says when this
happens. Those names still come off a link that also carries one that fits.

## How a setting is stored

Everything goes through `UEStore.set(namespace, patch)` in `lib/storage.js`, and
two properties of it matter more than they look.

**A write stores the keys it was given, and nothing else.** Reads fill in any
key that is missing from the shipped defaults, so a setting added in a later
version appears without a migration step - and that only works while the
missing keys stay missing. `set` used to merge its patch over the *filled-in*
value, which put the whole of `UE_DEFAULTS` into sync storage on the first
write. Since a stored list is returned as-is, that copy then shadowed the
shipped one for good: flipping the Clean links switch froze its 33 tracking
parameters, 7 host pairings and 5 skipped hosts at whatever version that
machine had, and no later release could add to any of them. The same froze the
ad labels and the blocklist sources. Nothing said so - the switch, the lists
and the rule count all looked right.

`UEStore.pruneDefaultedKeys()` is the migration for anyone already carrying
that copy. On install and on update it drops every stored key whose value is
still exactly the shipped default, which hands those features back to the
defaults; a key the user actually changed no longer matches one and stays.

**Writes to one namespace are serialised.** `set` is a read-modify-write, and
two landing together each read the namespace before the other wrote it, so one
patch was lost whole. The settings page issues pairs like that routinely: a
debounced list save landing beside a checkbox change is two writes inside one
storage round trip. Serialised per context, which is as much as a page can
promise - `chrome.storage` has nothing to lock with - but the narrowed patch is
most of the fix on its own. Two pages racing can now cost one key at worst,
where it used to cost every list in the namespace.

The three writing surfaces - the settings page, the popup and the new tab page
- all **follow** storage rather than trusting their first read. The settings
page did not, so a feature turned off in the popup still showed as on there,
which is the switch you would reach for next. Its textareas still read once on
purpose: replacing text under a cursor mid-edit is worse than showing it stale,
and the lists have no second writer.

## Keeping it working

Everything here depends on markup owned by someone else, so each feature puts
the fragile part in settings: a break should be a settings edit, not a code
change.

- **X promoted posts**: paste a selector into **Extra CSS selectors**, and edit
  the label list.
- **Blocked accounts**: add or remove list URLs; nothing about any list is
  hardcoded except the one it ships pointed at.
- **Blur panels** finds the sidebar by shape (tall, narrow, pinned to an edge)
  rather than by class name, because these sites ship obfuscated markup. A
  selector box per site overrides it. It re-detects on every route change, and
  the signal for that has to come from the service worker: `history.pushState`
  lives in the page's own JavaScript world, and a content script runs in an
  isolated one, so patching `history` there patches the copy the page never
  calls. `lib/navigation.js` watches `chrome.webNavigation` instead and tells
  the tab, filtered to the hosts of the content scripts that actually listen,
  read out of the manifest so it cannot drift from where those are injected.
  This was wrong for a while and invisible, because the mutation observer
  beside it catches the DOM churn a route change usually brings; a route that
  only restyles the layout brings none, and the suite now drives exactly that
  one.

  The filter was first written against *every* content script host, on the
  reasoning that a filter taken from the manifest cannot drift from what is
  injected. True, and the wrong invariant: what must not drift is who is
  listening. Only blur panels asks for this signal, and it is not on X - but
  x.com was watched all the same. A service worker is terminated after about
  30 seconds idle, and one `history.pushState` started it again every time, 3
  out of 3 measured. X is nothing but `pushState`, so every click that changed
  the route paid a full worker start to deliver a message with nothing
  listening. It now watches the four chat hosts: 4 route changes on x.com
  deliver no event at all, and 4 on claude.ai deliver four. The manifest
  cannot say which scripts call `UEDom.onNavigate`, so the suite checks that
  claim against the files on disk.
- **Clean links**: every parameter name is in settings. A site that starts
  using a new tracking parameter is one line in a textarea, and a site this
  breaks is one line removed. If Chrome ever declines the rules, the clean
  links page says so rather than leaving a switch that looks on.

### A known limitation of the blur

`filter: blur()` makes an element a containing block, so a `position: fixed`
descendant stops being positioned against the viewport. These sites do render
account menus inside the sidebar, and while the panel is blurred such a menu is
displaced - measured at several hundred pixels in the test fixture.

There is no CSS-only cure: a filter applies to the whole subtree and a
descendant cannot opt out of its ancestor's. What makes it liveable is that
reaching the panel removes the blur, by hover or by keyboard focus, and the menu
snaps back into place. The tests assert that mitigation rather than pretending
the limitation is not there, and will say so if it ever stops being true.

### A known limitation of the new tab

The extension's icon appears in the tab strip for a moment when you open a new
tab, then is replaced by Chrome's. This is accepted, not outstanding.

Chrome paints the tab the instant it is opened, which is before the page
exists, and for a `chrome-extension://` page it uses the extension's icon as
the placeholder. The page cannot correct that until it has loaded and Chrome
has read its `<link rel="icon">` - measured at 13-14ms after the page starts
loading, tracking the load event rather than parsing. Nothing inside the page
runs earlier than that, so the window can be made small but not closed.

Worth recording because it looks like a page-speed problem and is not. Moving
the icon to the top of `<head>` and marking the three scripts `defer` halves
parsing, 13.4ms to 5.4ms, and does nothing at all for the icon: four runs each
gave a median of 13.6ms deferred against 14.1ms blocking, which is noise. That
change was measured and thrown away. If the flash is ever worth another look,
the thing to suspect is Chrome's tab-strip update and extension process start
on a cold profile, not this page.

The only way to never see the icon is to drop `chrome_url_overrides`, which
takes the wallpaper with it. Chrome's own Customize Chrome does backgrounds on
the real new tab, and that is the trade being declined here.

## Tests

```bash
npm install
npm test            # add -- --headful to watch it run
```

One end-to-end suite, in the browser the extension ships to. Nothing is stubbed:
a real Chrome starts, this directory is installed as an unpacked extension, the
real manifest decides what gets injected where, settings go through real
`chrome.storage`, and the assertions are made on the page you would be looking
at - mostly on `getComputedStyle`, so the CSS that does the hiding is under test
and not just the class name that triggers it. The blocklist is fetched over a
real socket by the real service worker.

The one substitution is the page. x.com needs an account, so
`test/fixtures/timeline.html` reproduces X's markup and is served under that
name; `test/fixtures/chat-app.html` does the same as claude.ai for the panel
blurring, where what matters is geometry rather than markup, and the decoys -
a short nav, a too-narrow rail - are what make the shape-based detection worth
believing. These tests prove the extension does what it means to against the markup X
ships; they cannot prove X still ships it.

Artifacts land in `test/artifacts/`, which is emptied at the start of every
run: `results.json`, plus screenshots of the timeline, the blurred panel, the
popup and the X settings page. Emptying it matters - a screenshot left over from an
earlier run outlives whatever produced it, and reading one as the current state
sends you chasing a bug that is not there.

`test/fixtures/timeline.html` is written the way React renders, without
whitespace between elements where that matters. It is not cosmetic: indenting
the notifications link puts 29 characters of text where the real one has 15,
which is enough to fall the wrong side of a length cutoff in the count rules and
hide a real difference.

Every handle in it is a length X would actually allow. That is not cosmetic
either, and it is the more useful lesson. The two promoted accounts were named
at 16 and 18 characters; X caps a handle at 15 and `lib/x-post.js` enforces
that, so `permalinkOf` returned `""` for every promoted post in the suite. The
log's dedupe is keyed on the permalink, so with no permalink anywhere it was
never once exercised - which is how a bug that recorded the whole screen again
on every settings change sat behind a green suite. A fixture that is
unrealistic in a way the code cares about does not fail; it stops asking.

```bash
node test/repro-bugs.js   # the five bugs that were found by reading it
```

Kept because it is the record of a fix rather than a guard on it. It drives
each of those five end to end - six claims failed when it was written, none do
now - and the guards themselves live in `npm test` where they will run again.

```bash
node test/repro-perf.js   # two costs the extension paid for nothing
```

The same thing for the route filter and the rule rebuild above: three of its
four claims failed when it was written. It is slow on purpose. An MV3 worker
is terminated after about 30 seconds idle, and waiting that out is the only
honest way to get a cold start, so it sits outside `npm test` while the
decisions it measures are guarded inside it. An earlier version of it attached
a debugger first and found nothing wrong at all - DevTools pins a service
worker alive, so it had measured a worker that never slept.

```bash
node test/online.js   # checks the live blocklist URL still parses
```

Kept out of `npm test` so the suite does not fail on a flaky connection.

### A note on loading the extension

Chrome 137 and later ignore `--load-extension`. The suite uses CDP instead,
through puppeteer's `browser.installExtension()` with `enableExtensions: true`,
which is the supported replacement. `npm install` is only for the tests - the
extension itself has no dependencies and no build step.

## What was tried and removed

This started by porting most of [calm x](https://github.com/lauriparonen/calm-x)
alongside the features that were already here. Hidden engagement counts, the
quiet notification bell, the notifications-page filter, the interface cleanup
and the reading themes were all brought over, used, and taken out again. One
good idea from it survives in the ad hider: excluding `[lang]` blocks, which is
what tells X's own chrome from anybody's words.

The themes went last and are worth a note. They worked by redefining 204 of X's
design tokens, which is a lot of surface to keep matched to a site that ships UI
changes constantly - and on a dark-mode X they half-applied, leaving a light
timeline beside dark sidebar cards and unreadable menu text. A theme layer is
either kept current or it is wrong in ways you notice every day.

Clean New Tab was removed too, and then put back, which is the more useful
story. It went because every new tab carried the extension's icon in the tab
strip and so announced itself constantly - and I read that as a complaint about
the takeover rather than about the icon, and deleted the feature. It was the
icon. The page is back, with Chrome's own declared; see **Clean new tab** above.

Two things are worth keeping from that. Removing a feature deleted the
wallpaper someone had uploaded, because the key went straight onto
`REMOVED_LOCAL_KEYS` and the next reload cleared it - a user's own file, with
nothing asked first. That list is empty now, and the suite checks the wallpaper
survives a prune. And the switch on this feature still cannot do the whole of
what its name says: `chrome_url_overrides` is fixed in the manifest, so Chrome
hands over every new tab for as long as the extension is installed, and the
toggle only decides whether a wallpaper is drawn. The settings page says that
outright rather than implying a switch that works.

`UEStore.pruneRemovedNamespaces()` clears the settings each removed feature left
in sync storage, on install and on update, so none of this is still occupying
quota. `UEStore.pruneRemovedLocalKeys()` does the same for `storage.local` keys
that are not namespaces and so are invisible to the first. There are tests for
both.

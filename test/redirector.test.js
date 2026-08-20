/* Run: node test/redirector.test.js
   Covers rule selection and, most importantly, the guards that stop a
   "{prefix}{url}" rule from redirecting its own output forever. */
const { loadInto, fakeChrome, suite } = require('./helpers.js');

const sandbox = { console, chrome: fakeChrome(), URL, setTimeout, clearTimeout, Date, Map };
sandbox.self = sandbox;
loadInto(sandbox, [
  'lib/defaults.js',
  'lib/storage.js',
  'lib/match.js',
  'features/redirector/background.js'
]);

const { resolve, decide, unwrapWrappers } = sandbox.UERedirector;
const t = suite('redirector');

const MEDIUM_RULE = {
  enabled: true,
  match: '*://medium.com/*',
  target: 'https://freedium-mirror.cfd/{url}',
  minPathSegments: 2
};

const ARTICLE = 'https://medium.com/@michalmalewicz/ui-design-direction-2026-2027-2b4b6eb88336' +
  '?source=email-faf072cd262d-1787123574905-digest.reader--2b4b6eb88336----0-102' +
  '------------------67e2bf91_5798_4b4c_a73e_bc91c0e62d87-1';

t.is(resolve(ARTICLE, [MEDIUM_RULE]), 'https://freedium-mirror.cfd/' + ARTICLE,
  'article redirects, query string preserved');

t.is(resolve('https://medium.com/', [MEDIUM_RULE]), null,
  'home page is below minPathSegments');
// minPathSegments is a blunt filter: a section page with as many segments as
// an article still matches. Narrowing the pattern is the way to exclude it.
t.is(resolve('https://medium.com/tag/design', [MEDIUM_RULE]),
  'https://freedium-mirror.cfd/https://medium.com/tag/design',
  'a 2-segment section page also matches a segment-count-only rule');
t.is(resolve('https://medium.com/tag/design',
  [Object.assign({}, MEDIUM_RULE, { match: '*://medium.com/@*' })]), null,
  'a narrower pattern excludes section pages');

t.is(resolve('https://freedium-mirror.cfd/' + ARTICLE, [MEDIUM_RULE]), null,
  'loop guard: an already-wrapped URL is left alone');

// A rule whose own pattern matches its target host is the classic infinite
// loop. The origin guard has to catch it even though the pattern matches.
const SELF_RULE = {
  enabled: true,
  match: '*://*/*',
  target: 'https://freedium-mirror.cfd/{url}',
  minPathSegments: 0
};
t.is(resolve('https://freedium-mirror.cfd/anything', [SELF_RULE]), null,
  'loop guard: rule cannot redirect a page already on the target origin');
t.is(resolve('https://example.com/a', [SELF_RULE]), 'https://freedium-mirror.cfd/https://example.com/a',
  'catch-all rule still works off the target origin');

t.is(resolve(ARTICLE, [Object.assign({}, MEDIUM_RULE, { enabled: false })]), null,
  'disabled rules are skipped');
t.is(resolve(ARTICLE, []), null, 'no rules means no redirect');

t.is(resolve(ARTICLE, [Object.assign({}, MEDIUM_RULE, { target: 'javascript:alert(1)' })]), null,
  'non-http targets are rejected');

// First matching rule wins.
const rules = [
  { enabled: true, match: '*://medium.com/@*', target: 'https://first.tld/{url}', minPathSegments: 2 },
  MEDIUM_RULE
];
t.is(resolve(ARTICLE, rules), 'https://first.tld/' + ARTICLE, 'first matching rule wins');

/* ------------------------------------------------------------------ *
 * Link wrappers                                                       *
 *                                                                     *
 * The bug this covers: clicking a Medium link inside Gmail opened      *
 * Medium instead of redirecting. Gmail rewrites the href to           *
 * google.com/url?q=..., which answers with a 302, so onBeforeNavigate  *
 * only ever sees the google.com URL and the rule never matched.        *
 * ------------------------------------------------------------------ */

// Exactly the shape Gmail produces.
const GMAIL = 'https://www.google.com/url?q=' + encodeURIComponent(ARTICLE) +
  '&source=gmail&ust=1787123574905000&usg=AOvVaw0abcdefg';

t.is(unwrapWrappers(GMAIL), ARTICLE, 'a Gmail link unwraps to the article');
t.is(unwrapWrappers('https://www.google.com/url?url=' + encodeURIComponent(ARTICLE) + '&rct=j'),
  ARTICLE, 'the url= spelling of the same wrapper also unwraps');
t.is(unwrapWrappers('https://l.facebook.com/l.php?u=' + encodeURIComponent(ARTICLE)),
  ARTICLE, 'facebook link shim unwraps');
t.is(unwrapWrappers('https://eu-west-1.safelinks.protection.outlook.com/?url=' +
  encodeURIComponent(ARTICLE) + '&data=x'), ARTICLE, 'outlook safelinks unwrap');
t.is(unwrapWrappers('https://href.li/?' + ARTICLE), ARTICLE, 'href.li carries the URL as the raw query');

t.is(unwrapWrappers('https://www.google.com/search?q=medium'),
  'https://www.google.com/search?q=medium', 'a plain google search is left alone');
t.is(unwrapWrappers(ARTICLE), ARTICLE, 'a URL that is not wrapped passes through unchanged');
t.is(unwrapWrappers('https://www.google.com/url?q=not-a-url'),
  'https://www.google.com/url?q=not-a-url', 'a parameter that is not a URL is ignored');

// Nested wrappers: a Gmail link pointing at a Facebook link.
t.is(unwrapWrappers('https://www.google.com/url?q=' +
  encodeURIComponent('https://l.facebook.com/l.php?u=' + encodeURIComponent(ARTICLE))),
  ARTICLE, 'nested wrappers unwrap all the way down');

// A destination carrying an escaped percent sign. Decoding twice, which the
// original extension did, would corrupt this.
const TRICKY = 'https://medium.com/@a/b?x=100%25%20done';
t.is(unwrapWrappers('https://www.google.com/url?q=' + encodeURIComponent(TRICKY)), TRICKY,
  'the destination is decoded exactly once');

// End to end: the whole decision, which is what the navigation handler runs.
const CONFIG = { enabled: true, rules: [MEDIUM_RULE], followLinkWrappers: true };
t.is(decide(GMAIL, CONFIG), 'https://freedium-mirror.cfd/' + ARTICLE,
  'clicking a Medium link in Gmail redirects to the target');
t.is(decide(ARTICLE, CONFIG), 'https://freedium-mirror.cfd/' + ARTICLE,
  'pasting the link directly still works');
t.is(decide('https://www.google.com/url?q=' + encodeURIComponent('https://example.com/x'), CONFIG), null,
  'a wrapped link to a site with no rule is left alone');
t.is(decide(GMAIL, Object.assign({}, CONFIG, { followLinkWrappers: false })), null,
  'unwrapping can be switched off');
t.is(decide(GMAIL, { enabled: true, rules: [], followLinkWrappers: true }), null,
  'no rules still means no redirect');

// The wrapper host itself must not be hijacked by a catch-all rule via the
// unwrap step: unwrapping yields the destination, so the guard still applies.
t.is(decide('https://freedium-mirror.cfd/' + ARTICLE, CONFIG), null,
  'loop guard survives the unwrap path');

t.done();

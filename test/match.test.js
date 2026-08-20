/* Run: node test/match.test.js */
const M = require('../lib/match.js').UEMatch;

const U = 'https://medium.com/@michalmalewicz/ui-design-direction-2026-2027-2b4b6eb88336' +
  '?source=email-faf072cd262d-1787123574905-digest.reader--2b4b6eb88336----0-102' +
  '------------------67e2bf91_5798_4b4c_a73e_bc91c0e62d87-1';

let failed = 0;
function is(actual, expected, name) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + JSON.stringify(actual)));
}

is(M.testPattern('*://medium.com/*', U), true, 'exact host');
is(M.testPattern('medium.com', U), true, 'bare host shorthand');
is(M.testPattern('*://*.medium.com/*', U), true, 'subdomain pattern also matches bare domain');
is(M.testPattern('*://*.medium.com/*', 'https://towardsdatascience.medium.com/a/b'), true, 'real subdomain');
is(M.testPattern('*://medium.com/*', 'https://www.medium.com/@a/b'), true, 'www is stripped');
is(M.testPattern('*://medium.com/*', 'https://notmedium.com/@a/b'), false, 'no partial host match');
is(M.testPattern('https://medium.com/@*', U), true, 'wildcard inside path');
is(M.testPattern('https://medium.com/@*', 'http://medium.com/@a/b'), false, 'literal scheme is enforced');

is(M.countPathSegments(U), 2, 'article has 2 path segments');
is(M.countPathSegments('https://medium.com/'), 0, 'home page has 0 path segments');

const expanded = M.expandTarget('https://freedium-mirror.cfd/{url}', U);
is(expanded, 'https://freedium-mirror.cfd/' + U, '{url} keeps the full query string');
is(M.expandTarget('https://r.tld/read?u={url_encoded}', 'https://a.com/x?y=1'),
  'https://r.tld/read?u=' + encodeURIComponent('https://a.com/x?y=1'), '{url_encoded}');
is(M.expandTarget('https://r.tld/{url_noscheme}', 'https://a.com/x'), 'https://r.tld/a.com/x', '{url_noscheme}');
is(M.originOf(expanded), 'https://freedium-mirror.cfd', 'origin of expanded target');

// Loop guard depends on an already-wrapped URL not matching the rule again.
is(M.testPattern('*://medium.com/*', expanded), false, 'wrapped URL does not re-match the rule');

console.log(failed === 0 ? '\nall passed' : '\n' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

/* Run: node test/storage.test.js
   Settings are merged over the defaults on every read, which is what lets a
   new setting appear in a later version without a migration step. */
const { loadInto, fakeChrome, suite } = require('./helpers.js');

const chrome = fakeChrome({
  // A value stored by an older version: missing keys, and one key the current
  // defaults no longer mention.
  youtube: { enabled: false, playerBtn: false, legacyKey: 7 }
});
const sandbox = { console, chrome, setTimeout, clearTimeout };
sandbox.self = sandbox;
loadInto(sandbox, ['lib/defaults.js', 'lib/storage.js']);

const Store = sandbox.UEStore;
const t = suite('storage');

(async () => {
  const youtube = await Store.get('youtube');
  t.is(youtube.enabled, false, 'stored values win over defaults');
  t.is(youtube.playerBtn, false, 'stored false is not treated as missing');
  t.is(youtube.thumbBtn, true, 'a key absent from storage falls back to the default');
  t.is(youtube.labels.watchLater, ['Save to Watch later', 'Watch later'],
    'nested defaults are filled in too');
  t.is(youtube.legacyKey, 7, 'unknown stored keys are preserved rather than dropped');

  const fresh = await Store.get('redirector');
  t.is(fresh.rules, [], 'the redirector ships with no rules');
  t.is(fresh.enabled, true, 'but is switched on, so a rule works as soon as it is added');

  await Store.set('redirector', { rules: [{ match: 'a', target: 'b' }] });
  const after = await Store.get('redirector');
  t.is(after.rules.length, 1, 'set writes through');
  t.is(after.enabled, true, 'set patches rather than replaces the namespace');

  let seen = null;
  Store.subscribe('blurPanels', (value) => { seen = value; });
  await Store.set('blurPanels', { radius: 14 });
  t.is(seen && seen.radius, 14, 'subscribers are notified with the merged value');
  t.is(seen && seen.hoverReveal, true, 'the notified value includes untouched defaults');

  t.done();
})();

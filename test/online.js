/* The one check that needs the network: that the configured blocklist URL is
   still there, still plain text, and still parses into handles. Kept out of
   `npm test` so the suite does not fail on a flaky connection.

   Run with: node test/online.js */
'use strict';

const DEFAULTS = require('./load-defaults.js');
const { parseList } = require('./load-parser.js');

async function main() {
  const urls = DEFAULTS.xBlocklist.sources;
  let bad = 0;

  for (const url of urls) {
    process.stdout.write(`${url}\n`);
    try {
      const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const type = res.headers.get('content-type') || '';
      const text = await res.text();
      const handles = parseList(text);
      const lines = text.split(/\r?\n/).filter(l => l.trim()).length;

      console.log(`  content-type  ${type}`);
      console.log(`  lines         ${lines}`);
      console.log(`  handles kept  ${handles.length}`);
      console.log(`  first three   ${handles.slice(0, 3).join(', ')}`);

      if (!handles.length) { console.log('  FAIL: parsed to nothing'); bad++; continue; }
      // A list that suddenly drops most of its lines means the format changed.
      if (handles.length < lines * 0.9) {
        console.log(`  WARN: ${lines - handles.length} lines were not usable handles`);
      }
      console.log('  ok');
    } catch (e) {
      console.log(`  FAIL: ${e.message}`);
      bad++;
    }
  }
  if (bad) process.exitCode = 1;
}

main();

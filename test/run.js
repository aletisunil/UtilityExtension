/* Runs every test file and reports a single result.
   node test/run.js */
const { execFileSync } = require('child_process');
const path = require('path');

const FILES = [
  'match.test.js',
  'storage.test.js',
  'redirector.test.js',
  'x-ads.test.js',
  'blur-panels.test.js',
  'youtube.test.js'
];

let failed = 0;
FILES.forEach(function (file) {
  console.log('\n=== ' + file + ' ===');
  try {
    execFileSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit' });
  } catch (e) {
    failed++;
  }
});

console.log(failed === 0 ? '\nALL SUITES PASSED' : '\n' + failed + ' SUITE(S) FAILED');
process.exit(failed === 0 ? 0 : 1);

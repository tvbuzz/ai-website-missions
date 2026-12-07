// The command that runs every part's tests, and what keeps a published site's record out of
// this repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const testFiles = (...parts) => fs.readdirSync(path.join(root, ...parts)).filter((f) => f.endsWith('.test.js')).sort();
// Test files anywhere under a folder, by their path from it.
const testFilesBelow = (...parts) => fs.readdirSync(path.join(root, ...parts), { recursive: true }).map(String).filter((f) => f.endsWith('.test.js') && !f.includes('node_modules')).map((f) => f.split(path.sep).join('/')).sort();

test('npm run test:all runs every part\'s tests, and each test once', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  const steps = scripts['test:all'].split('&&').map((s) => s.trim());
  // This folder's tests first, then each other part that has tests of its own.
  assert.equal(steps[0], 'npm test');
  assert.equal(scripts.test, 'node --test "test/*.test.js"', 'this folder\'s run takes every test file in test/');
  const parts = fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules' && fs.existsSync(path.join(root, d.name, 'package.json')))
    .filter((d) => JSON.parse(read(d.name, 'package.json')).scripts?.test)
    .map((d) => d.name);
  assert.ok(parts.includes('lead-store') && parts.includes('publisher'), `the parts with tests of their own: ${parts}`);

  // The lead store's tests are brought in by this folder's: every one of its test files,
  // none left out. So the command must not run the lead store's own command as well.
  const brought = [...read('test', 'lead-store.test.js').matchAll(/^import '\.\.\/lead-store\/test\/([^']+)';$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(brought, testFiles('lead-store', 'test'), 'test/lead-store.test.js imports every test file of the lead store, once');
  // And by nothing else: each file of this folder is a run of its own, so a lead-store test
  // file that a second one loads runs a second time. However the line that loads it is
  // written, each mention of such a file is one of the imports counted above.
  const mentions = (file) => read('test', file).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').match(/lead-store\/test\/[^'"`\s]*\.test\.js/g) || [];
  assert.equal(mentions('lead-store.test.js').length, brought.length, 'test/lead-store.test.js names no lead-store test file a second time, in whatever form');
  for (const file of testFiles('test')) if (file !== 'lead-store.test.js') assert.deepEqual(mentions(file), [], `${file} loads no test file of the lead store: test/lead-store.test.js already runs each of them`);
  // Those are all the test files the lead store has, and the very ones its own command runs:
  // none lies in a folder below, where neither run would find it.
  assert.deepEqual(testFilesBelow('lead-store').map((f) => f.replace(/^test\//, '')), brought, 'the lead store has no test file outside lead-store/test');
  assert.match(JSON.parse(read('lead-store', 'package.json')).scripts.test, /^node --test (--\S+ )*"test\/\*\.test\.js"$/, 'the lead store\'s own command runs the same files');
  const here = new Set(['lead-store']);
  for (const part of parts) {
    const runs = steps.filter((s) => s === `npm --prefix ${part} test`).length;
    if (here.has(part)) assert.equal(runs, 0, `${part}'s tests already run with this folder's: running its own command too would run each of them twice`);
    else {
      assert.equal(runs, 1, `${part}'s tests run once, by its own command`);
      // And nothing in this folder brings them in a second time.
      for (const file of testFiles('test')) assert.ok(!new RegExp(`\\.\\./${part}/test/[^'"]*\\.test\\.js`).test(read('test', file)), `${file} does not import ${part}'s tests`);
    }
  }
  assert.equal(steps.length, 1 + parts.length - here.size, `nothing else is in the command: ${scripts['test:all']}`);
});

test('the go-live module\'s record folder is ignored wherever it lies in this checkout', () => {
  // The record holds every published file's bytes, and this repository is public. A line
  // with no slash before the name holds at every depth: the root, a site's folder, publisher/.
  const lines = read('.gitignore').split('\n').map((l) => l.trim());
  assert.ok(lines.includes('.publisher-state/'), 'the root ignore file names .publisher-state/');
  assert.ok(!lines.includes('!.publisher-state/') && !lines.some((l) => l.startsWith('!') && l.includes('.publisher-state')), 'and nothing takes it back');
  // The go-live module keeps its record wherever --state says. Its read-me names this folder
  // as the one to use inside the checkout, so the name here is the name people are given.
  assert.match(read('publisher', 'README.md'), /name it `\.publisher-state`/);
});

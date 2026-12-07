// Where the tenth join's pieces meet. The round's pieces were built apart, most on the eighth
// join; the join puts them over the ninth join's 0.15.0 and mends what shows only once they meet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const text = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const entry = (log, v) => log.split(/^## /m).find((s) => s.startsWith(`${v}\n`));

test('the 0.15.0 entry says the lock was written anew, in each of its parts', () => {
  // On its own branch the review-structure line left the lock as it was; joined, the version's
  // lock is the one the agreed-versions line wrote, so no part of the entry says it is unchanged.
  const e = entry(text('core', 'CHANGELOG.md'), '0.15.0');
  assert.match(e, /written anew/);
  assert.doesNotMatch(e, /format\.lock\.json` is unchanged/);
});

test('0.15.1 is one version, holding the image line and the SVG mend', () => {
  const log = text('core', 'CHANGELOG.md');
  const heads = log.split(/^## /m).filter((s) => /^\d/.test(s)).map((s) => s.split('\n')[0]);
  // The core has moved on since (0.16.0 and later); the tenth join's entry stands, under the newer ones.
  const at = heads.indexOf('0.15.1');
  assert.deepEqual(heads.slice(at, at + 3), ['0.15.1', '0.15.0', '0.14.0']);
  assert.equal(heads.filter((h) => h === '0.15.1').length, 1);
  assert.equal(JSON.parse(text('core', 'package.json')).version, heads[0], 'the core is at its newest entry');
  const lock = JSON.parse(text('package-lock.json'));
  assert.equal(lock.packages.core.version, heads[0]);
  const e = entry(log, '0.15.1');
  const linesOf = [...e.matchAll(/^### .*\(the (.+) line(?:, mended)?\)$/gm)].map((m) => m[1]);
  assert.deepEqual(linesOf, ['image', 'logo']);
  assert.match(e.split(/^### /m)[0], /tenth round/);
  assert.doesNotMatch(e, /0\.14\.1 is|## 0\.14\.1/);
  assert.equal(log.match(/^## 0\.14\.1$/m), null, 'the image line\'s own number is gone');
});

test('the brief\'s format agrees with its lock', async () => {
  const { drift } = await import('../bin/format-lock.js');
  assert.deepEqual(drift(), []);
});

test('the old-site tool\'s suite runs with the others', () => {
  const all = JSON.parse(text('package.json')).scripts['test:all'];
  assert.match(all, /npm --prefix old-site test/);
});

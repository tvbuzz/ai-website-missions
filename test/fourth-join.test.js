// Where the fourth join settled a conflict by hand, outside a part's own tests.
//
// The Yomli line and the design line each numbered their core work 0.10.0,
// which the third join had taken already. The join made one 0.11.0 with each
// line's entry under its own heading, and left 0.10.0 as the third join wrote it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers.js';

const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('the core\'s changelog names each version once, newest first, and 0.11.0 holds the three lines that came together in it', () => {
  const log = read('core', 'CHANGELOG.md');
  const versions = [...log.matchAll(/^## (\d+)\.(\d+)\.(\d+)$/gm)].map((m) => m.slice(1).map(Number));
  const names = versions.map((v) => v.join('.'));
  assert.equal(new Set(names).size, names.length, `each version once: ${names.join(', ')}`);
  for (let i = 1; i < versions.length; i++) {
    const [a, b] = [versions[i - 1], versions[i]];
    assert.ok(a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2]))), `${names[i - 1]} comes before ${names[i]}`);
  }
  assert.equal(names[0], JSON.parse(read('core', 'package.json')).version, 'the newest entry is the core\'s version');
  // Later lines number their own work after it (0.12.0 is the taste line's).
  assert.ok(names.includes('0.11.0'), 'the fourth join\'s 0.11.0 stays');
  const entry = log.split(/^## /m).find((s) => s.startsWith('0.11.0\n'));
  const lines = [...entry.matchAll(/^### .*\(the (\S+) line\)$/gm)].map((m) => m[1]);
  assert.deepEqual(lines, ['Yomli', 'go-live', 'design']);
  // The design line's entry is the one its branch wrote under 0.10.0, moved whole.
  assert.match(entry, /`d1-r2` is direction `d1` with the changes of the approval's rounds 1 and 2/);
  const third = log.split(/^## /m).find((s) => s.startsWith('0.10.0\n'));
  assert.match(third, /^The third round of work/m);
  assert.doesNotMatch(third, /\(the design line\)|\(the Yomli line\)/);
  // The lock file says the same version.
  assert.equal(JSON.parse(read('package-lock.json')).packages.core.version, names[0]);
});

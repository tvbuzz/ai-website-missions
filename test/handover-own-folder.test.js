// The folder handed over stays inside the place asked for, and a run that fails leaves an
// earlier folder as it was. Every company and address here is made up.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { handOver, buildSite, BuildError } from '../core/index.js';
import { sample, tmp, copyOf } from './helpers.js';

// Every file under a folder, with a hash of its bytes: two equal snapshots are the same folder.
const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => path.join(e.parentPath, e.name))
  .map((f) => [path.relative(dir, f).split(path.sep).join('/'), createHash('sha256').update(fs.readFileSync(f)).digest('hex')])
  .sort(([a], [b]) => (a < b ? -1 : 1)));

// The sample, with its second direction given another id, and the two places that name it changed with it.
const renamed = (id) => copyOf(sample, (edit) => {
  edit('brief.json', (b) => { b.directions.find((d) => d.id === 'd2').id = id; });
  for (const f of ['content/home.md', 'content/pages/energy-audit.md']) edit(f, (s) => s.replace(/^ {2}d2:$/m, `  ${JSON.stringify(id)}:`));
});

test('a direction whose id is no plain name stops in plain words before anything is written', async () => {
  for (const id of ['../climbed-out', '..', '.hidden', 'a/b', 'a\\b', 'C:', '', 'x'.repeat(41), 'two words']) {
    const site = renamed(id);
    const place = tmp('own-folder');
    const out = path.join(place, 'inner', 'out');
    await assert.rejects(handOver({ siteDir: site, outDir: out, quiet: true }), (e) => {
      assert.ok(e instanceof BuildError, `${JSON.stringify(id)}: ${e.stack}`);
      assert.match(e.message, new RegExp(`the direction id ${JSON.stringify(id).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} is not a plain name`));
      return true;
    }, JSON.stringify(id));
    assert.deepEqual(fs.readdirSync(place), [], `${JSON.stringify(id)}: nothing written, not even the folder above the one asked for`);
    // An ordinary build reads the same brief, and stops the same way.
    await assert.rejects(buildSite({ siteDir: site, outDir: path.join(place, 'build'), direction: 'd1', quiet: true }), /is not a plain name/);
  }
});

test('two directions whose ids differ in capitals alone are refused: a disk may take them for one folder', async () => {
  const site = renamed('D1');
  await assert.rejects(handOver({ siteDir: site, outDir: path.join(tmp('own-folder'), 'out'), quiet: true }), /the direction ids "d1" and "D1" differ in capitals alone/);
});

test('a plain id other than d1, d2, d3 is handed over in a folder of its name', async () => {
  const site = renamed('on_site-2');
  const h = await handOver({ siteDir: site, outDir: path.join(tmp('own-folder'), 'out'), quiet: true });
  assert.deepEqual(fs.readdirSync(h.out).filter((f) => !f.startsWith('.')).sort(), ['d1', 'd3', 'index.html', 'on_site-2']);
  assert.match(fs.readFileSync(h.cover, 'utf8'), /href="on_site-2\/index\.html"/);
});

test('a link whose address holds a lone percent sign is left as the build left it, and the hand-over ends', async () => {
  const site = copyOf(sample, (edit) => edit('content/pages/about.md', (s) => `${s}\nA line with a link whose address holds a lone percent sign: [half off](/offers/50%-off/).\n`));
  const h = await handOver({ siteDir: site, outDir: path.join(tmp('own-folder'), 'out'), quiet: true });
  for (const d of h.directions) {
    const page = fs.readFileSync(path.join(h.out, d.id, 'about', 'index.html'), 'utf8');
    assert.match(page, /<a href="\/offers\/50%-off\/">half off<\/a>/, d.id);
  }
});

// A disk that fills up part way through the writing: every write into the place of the folder
// asked for counts, and the one given fails.
function diskFullAt(place, nth) {
  const original = fs.writeFileSync;
  let n = 0;
  return mock.method(fs, 'writeFileSync', function (file, ...rest) {
    if (typeof file === 'string' && file.startsWith(place + path.sep) && ++n === nth) throw Object.assign(new Error('ENOSPC: no space left on device, write (a test)'), { code: 'ENOSPC' });
    return original.call(this, file, ...rest);
  });
}

test('a hand-over that fails part way leaves an earlier folder exactly as it was, and nothing beside it', async () => {
  const place = tmp('own-folder');
  const out = path.join(place, 'out');
  await handOver({ siteDir: sample, outDir: out, quiet: true });
  const before = snapshot(out);
  assert.ok(Object.keys(before).length > 100, 'a whole hand-over to start from');

  for (const nth of [1, 2, 40, Object.keys(before).length]) {
    const full = diskFullAt(place, nth);
    try {
      await assert.rejects(handOver({ siteDir: sample, outDir: out, quiet: true }), /ENOSPC/, `write ${nth}`);
    } finally { full.mock.restore(); }
    assert.deepEqual(snapshot(out), before, `the earlier folder, after a failure at write ${nth}`);
    assert.deepEqual(fs.readdirSync(place), ['out'], `nothing left beside it after a failure at write ${nth}`);
  }

  // A run that ends takes the earlier folder's place whole: a page changed in the site is changed there.
  const site = copyOf(sample, (edit) => edit('content/pages/about.md', (s) => `${s}\nOne more line, so this run differs.\n`));
  await handOver({ siteDir: site, outDir: out, quiet: true });
  const after = snapshot(out);
  assert.deepEqual(Object.keys(after), Object.keys(before), 'the same files');
  assert.notEqual(after['d1/about/index.html'], before['d1/about/index.html'], 'the changed page is the new one');
  assert.deepEqual(fs.readdirSync(place), ['out'], 'nothing left beside it');
});

test('a first hand-over that fails leaves no folder, not even the ones above it that it made', async () => {
  const place = tmp('own-folder');
  const full = diskFullAt(place, 30);
  try {
    await assert.rejects(handOver({ siteDir: sample, outDir: path.join(place, 'new', 'deeper', 'out'), quiet: true }), /ENOSPC/);
  } finally { full.mock.restore(); }
  assert.deepEqual(fs.readdirSync(place), []);
});

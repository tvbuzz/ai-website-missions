// From the tenth join's separate look at the home page's main picture: a picture already in the
// library, with no width in the library's record and no drawn copies, was taken with no size
// check at all; and a build that names no first screen refused every picture as if its design
// had no place for one. The site is the sample, read from a folder; every picture is made here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSite } from '../src/content.js';
import { editPage } from '../src/edits.js';
import { homePictureShown } from '../src/jobs.js';
import { SAMPLE, tmp, rm, makePng } from './helpers.js';

// A store over one folder, enough for readSite: version 1 is what the folder holds.
function folderStore(dir) {
  const all = (sub = '') => fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.posix.join(sub, e.name)) : [path.posix.join(sub, e.name)]));
  const files = all();
  const read = (_n, p) => (files.includes(p) ? fs.readFileSync(path.join(dir, p)) : null);
  return { read, readText: (n, p) => read(n, p)?.toString('utf8') ?? null, list: (_n, prefix) => files.filter((f) => f.startsWith(prefix)).sort() };
}

test('a library picture with no recorded width is measured from its own file, and refused when too small', (t) => {
  const dir = path.join(tmp('home-picture-size-'), 'site');
  fs.cpSync(SAMPLE, dir, { recursive: true });
  t.after(() => rm(path.dirname(dir)));
  fs.writeFileSync(path.join(dir, 'assets', 'img', 'small-yard.png'), makePng(400, 300));
  fs.writeFileSync(path.join(dir, 'assets', 'img', 'wide-yard.png'), makePng(1200, 800));
  fs.writeFileSync(path.join(dir, 'assets', 'img', 'broken-yard.png'), Buffer.from('not a picture at all'));
  const site = readSite(folderStore(dir), 1);
  const put = (src) => editPage(site, { path: '/', sections: { hero: { image: { src, alt: 'The yard behind our workshop, in early summer' } } } }, { today: '2026-12-07' });

  assert.throws(() => put('img/small-yard.png'), /"small-yard\.png" is 400 pixels wide/);
  assert.throws(() => put('img/broken-yard.png'), /cannot be read/);
  const ok = put('img/wide-yard.png');
  assert.ok(ok.changes.some((c) => c.path === 'content/home.md' && /wide-yard\.png/.test(String(c.data))));
  // The record's width, where there is one, is still what counts.
  site.library['img/small-yard.png'] = { width: 2000 };
  assert.ok(put('img/small-yard.png').changes.length);
  // The reader is no part of the site's data.
  assert.ok(!Object.keys(site).includes('readAsset'));
});

test('a build that names no first screen refuses a picture for that reason, not as a screen with no place', () => {
  assert.throws(() => homePictureShown(null, true), (e) => /does not say which first screen/.test(e.message) && !/something other than a picture/.test(e.message));
  assert.throws(() => homePictureShown(undefined, true), /does not say which first screen/);
  assert.equal(homePictureShown(null, false).shown, 'No picture now.');
  // A known first screen is unchanged.
  assert.match(homePictureShown('split', true).shown, /beside the headline/);
});

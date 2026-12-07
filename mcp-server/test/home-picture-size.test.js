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

  assert.throws(() => put('img/small-yard.png'), /small-yard\.png" is 400 pixels wide/);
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

// Where the eleventh join's pieces meet: the measure above and the image line (a photo stored on
// its side is stated as shown). A library photo stored on its side, with the note to turn it, is
// measured as it is shown, as the core states it and the image script draws its copies: stored
// wider than it is high, it shows narrower, and the reverse.
function turnedJpeg(jpeg, orientation = 6) {
  const entry = Buffer.alloc(12);
  entry.writeUInt16LE(0x0112, 0); entry.writeUInt16LE(3, 2); entry.writeUInt32LE(1, 4); entry.writeUInt16LE(orientation, 8);
  const tiff = Buffer.concat([Buffer.from('II*\0', 'latin1'), Buffer.from([8, 0, 0, 0]), Buffer.from([1, 0]), entry, Buffer.alloc(4)]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const len = Buffer.alloc(2); len.writeUInt16BE(body.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, body, jpeg.subarray(2)]);
}

test('a library photo stored on its side is measured as it is shown', (t) => {
  const dir = path.join(tmp('home-picture-turned-'), 'site');
  fs.cpSync(SAMPLE, dir, { recursive: true });
  t.after(() => rm(path.dirname(dir)));
  // The sample's 640 pixel wide copy is wider than it is high: turned, it shows under 640 wide.
  const jpeg = fs.readFileSync(path.join(SAMPLE, 'assets', 'img', 'site-survey-640w.jpg'));
  fs.writeFileSync(path.join(dir, 'assets', 'img', 'side-yard.jpg'), turnedJpeg(jpeg));
  fs.writeFileSync(path.join(dir, 'assets', 'img', 'flat-yard.jpg'), jpeg);
  const site = readSite(folderStore(dir), 1);
  const put = (src) => editPage(site, { path: '/', sections: { hero: { image: { src, alt: 'The yard behind our workshop, in early summer' } } } }, { today: '2026-12-07' });
  assert.ok(put('img/flat-yard.jpg').changes.length, 'stored as shown, 640 wide');
  assert.throws(() => put('img/side-yard.jpg'), /side-yard\.jpg" is \d{3} pixels wide/);
});

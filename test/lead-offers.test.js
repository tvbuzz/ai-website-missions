// A site's offers are the one list that the lead store's list is held to. The settings
// refuse what the form's function or the lead store would refuse, and the build writes the
// list into build.json, where the go-live module reads it (publisher/src/offers.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { sample, minimal, tmp, copyOf, built } from './helpers.js';

const build = (dir) => buildSite({ siteDir: dir, outDir: tmp('offers-build'), quiet: true });
const withOffers = (change) => copyOf(sample, (edit) => edit('site.json', (s) => { change(s.lead_offers, s); }));
const refused = (change, words) => assert.rejects(() => build(withOffers(change)), words);

test('build.json lists the site\'s offers as its settings name them, the download\'s file with them', async () => {
  const b = await built(sample);
  const settings = JSON.parse(fs.readFileSync(path.join(sample, 'site.json'), 'utf8'));
  const written = JSON.parse(fs.readFileSync(path.join(b.out, 'build.json'), 'utf8'));
  assert.deepEqual(written.lead_offers, settings.lead_offers.map((o) => ({ key: o.key, kind: o.kind, title: o.title, ...(o.download ? { download: o.download } : {}) })));
  assert.ok(written.lead_offers.some((o) => o.kind === 'download' && o.download.startsWith('https://')));
  // The file is the store's to mail, never a page's to show.
  const download = written.lead_offers.find((o) => o.download).download;
  for (const p of written.pages) assert.equal(fs.readFileSync(path.join(b.pub, p.file), 'utf8').includes(download), false, p.file);
  for (const name of ['feed.xml', 'feed.json', 'llms.txt', 'sitemap.xml']) assert.equal(fs.readFileSync(path.join(b.pub, name), 'utf8').includes(download), false, name);
});

test('a site with no offers writes an empty list, which is a list all the same', async () => {
  const b = await built(minimal);
  assert.equal(JSON.parse(fs.readFileSync(path.join(minimal, 'site.json'), 'utf8')).lead_offers, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.out, 'build.json'), 'utf8')).lead_offers, []);
});

test('an offer key over 60 characters is refused, as the form\'s function and the lead store refuse it; 60 builds', async () => {
  await refused((o) => { o[1].key = 'a'.repeat(61); }, /lead_offers\/1\/key/);
  const sixty = 'b'.repeat(60);
  const dir = copyOf(sample, (edit, d) => {
    edit('site.json', (s) => { s.lead_offers[1].key = sixty; });
    edit('content/articles/half-hourly-meter-data.md', (t) => t.replace('lead_offer: briefing', `lead_offer: ${sixty}`));
    assert.ok(fs.readFileSync(path.join(d, 'content/articles/half-hourly-meter-data.md'), 'utf8').includes(sixty));
  });
  const b = await build(dir);
  assert.ok(b.manifest.lead_offers.some((o) => o.key === sixty));
});

test('what the lead store would refuse is refused in the settings: a long title, too many offers, two of one key, a download it would not mail', async () => {
  await refused((o) => { o[0].title = 'T'.repeat(151); }, /lead_offers\/0\/title/);
  await refused((o) => { o[0].title = ''; }, /lead_offers\/0\/title/);
  await refused((o) => { for (let i = 0; i < 48; i += 1) o.push({ key: `extra-${i}`, kind: 'newsletter', title: `Extra ${i}`, button: 'Go' }); }, /lead_offers/);
  await refused((o) => { o[2].key = o[1].key; }, /two lead offers have the key "briefing"/);
  // A download belongs to an offer of kind download, and must be an address the store mails.
  await refused((o) => { o[1].download = 'https://larkfield.example/files/briefing.pdf'; }, /lead_offers\/1/);
  await refused((o) => { o[0].download = 'http://larkfield.example/files/checklist.pdf'; }, /lead_offers\/0\/download/);
  await refused((o) => { o[0].download = 'https://someone:secret@larkfield.example/checklist.pdf'; }, /the download of lead offer "audit-checklist" is not an address the lead store takes/);
  // Fifty is as many as the store keeps, and builds.
  const fifty = await build(withOffers((o) => { for (let i = 0; i < 47; i += 1) o.push({ key: `extra-${i}`, kind: 'newsletter', title: `Extra ${i}`, button: 'Go' }); }));
  assert.equal(fifty.manifest.lead_offers.length, 50);
});

test('a title is taken as the lead store keeps it: words, at most 150 as the store counts them, nothing it would take out', async () => {
  for (const title of ['   ', '\t', ' Leading blank', 'Trailing blank ', 'Two\nlines', '\u2066\u2069', 'A \u202eturned title', '🎁'.repeat(76)]) {
    await refused((o) => { o[1].title = title; }, /the title of lead offer "briefing" is not one the lead store keeps as it is/);
  }
  // Seventy-five signs of two are 150 as the store counts, and build.
  const b = await build(withOffers((o) => { o[1].title = '🎁'.repeat(75); }));
  assert.equal(b.manifest.lead_offers[1].title.length, 150);
});

test('the home page\'s form and free download name an offer of the settings, in every direction; a page names at most ten', async () => {
  const withHome = (from, to) => copyOf(sample, (edit) => edit('content/home.md', (t) => { assert.ok(t.includes(from)); return t.replace(from, to); }));
  await assert.rejects(() => build(withHome('    offer: survey-call\n', '    offer: spring-guide\n')), /content\/home\.md: the section contact_form names the offer "spring-guide", and site\.json has no lead offer of that key/);
  await assert.rejects(() => build(withHome('    offer: survey-call\n', '    offer: Free Guide\n')), /the section contact_form names the offer "Free Guide"/);
  await assert.rejects(() => build(withHome('  d3:\n    sections:\n', '  d3:\n    sections:\n      contact_form:\n        offer: not-an-offer\n')), /content\/home\.md \(directions: d3\): the section contact_form names the offer "not-an-offer"/);
  const eleven = copyOf(sample, (edit) => {
    edit('site.json', (s) => { for (let i = 0; i < 10; i += 1) s.lead_offers.push({ key: `extra-${i}`, kind: 'enquiry', title: `Extra ${i}`, button: 'Go' }); });
    edit('content/pages/contact.md', (t) => t.replace('lead_offers: [survey-call]', `lead_offers: [survey-call, ${Array.from({ length: 10 }, (_, i) => `extra-${i}`).join(', ')}]`));
  });
  await assert.rejects(() => build(eleven), /content\/pages\/contact\.md: "lead_offers" names more than ten offers/);
});

test('a download that names no file builds, with a note that nothing is mailed', async () => {
  const b = await build(withOffers((o) => { delete o[0].download; }));
  assert.ok(b.warnings.some((w) => /lead offer "audit-checklist" is a download and names no "download" address, so the lead store mails nothing/.test(w)), b.warnings.join('\n'));
  assert.equal(b.manifest.lead_offers[0].download, undefined);
  // The sample names its file, and gets no such note.
  assert.equal((await build(sample)).warnings.some((w) => /names no "download" address/.test(w)), false);
});

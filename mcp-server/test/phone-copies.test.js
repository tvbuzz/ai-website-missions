// The smaller copies of a photo (photo-640w.jpg, photo-1280w.jpg beside photo.jpg), drawn by a
// browser before a preview's check so a phone is not sent the camera's file, outlive that
// preview: its record keeps them, by the photo's content, and every later build of the same photo
// puts them back beside it. So a live build that the Yomli inbox makes with no check (an article
// it takes in every few hours) keeps them on the live home page, and the next preview does not
// draw them again. A photo whose name ends in capitals (.JPG) gets copies the page uses.
//
// The site is the sample in its second direction (words beside a picture), with a camera-sized
// photo as its main picture and a second one, named .JPG, in a page's text, made live first by
// a build that drew nothing, as a site stood before this change. Every photo here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { startServer } from '../src/server.js';
import { seedSite, goLive } from '../src/admin.js';
import { buildOnlyCheck, runCheck, REPO } from '../src/build.js';
import { memoryMailer } from '../src/mail.js';
import { connectYomli } from '../src/inbox.js';
import { localSites } from '../src/store.js';
import { addImport, newReceipt, jobOf } from '../../inbox/src/queue.js';
import { SAMPLE, tmp, rm, tool, liveFile } from './helpers.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* skipped below */ }
const skip = !chromium && 'Playwright is not installed here: the copies are drawn in a browser';

const here = path.dirname(new URL(import.meta.url).pathname);
const fixture = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'test', 'fixtures', 'yomli', 'articles.json'), 'utf8')).articles[0];
const FIELD = 'field-0a1b2c3d.jpg';
const TOWER = 'tower-4e5f6a7b.JPG';

// Two made-up camera-sized photos, drawn in a browser.
async function cameraPhotos() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 2400, height: 1500 }, deviceScaleFactor: 1 });
    await page.setContent('<body style="margin:0;height:1500px;background:linear-gradient(120deg,#2d6a4f,#95d5b2 40%,#e9c46a 70%,#bc4749)">');
    const field = await page.screenshot({ type: 'jpeg', quality: 92 });
    await page.setViewportSize({ width: 2000, height: 1400 });
    await page.setContent('<body style="margin:0;height:1400px;background:linear-gradient(200deg,#264653,#2a9d8f 50%,#f4a261)">');
    const tower = await page.screenshot({ type: 'jpeg', quality: 92 });
    return { field, tower };
  } finally { await browser.close(); }
}

// The sample in direction d2, its main picture the field and the tower in the about page's text.
function photoSample({ field, tower }) {
  const dir = path.join(tmp('phone-copies-site-'), 'site');
  fs.cpSync(SAMPLE, dir, { recursive: true });
  const briefFile = path.join(dir, 'brief.json');
  const brief = JSON.parse(fs.readFileSync(briefFile, 'utf8'));
  Object.assign(brief.approval, { chosen_direction: 'd2', approved_version: 'd2', rounds: [] });
  fs.writeFileSync(briefFile, `${JSON.stringify(brief, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'assets', 'img', FIELD), field);
  fs.writeFileSync(path.join(dir, 'assets', 'img', TOWER), tower);
  const homeFile = path.join(dir, 'content', 'home.md');
  const home = fs.readFileSync(homeFile, 'utf8');
  const swapped = home.replace(/( {4}image:\n {6}src: )img\/site-survey\.jpg\n( {6}alt: )[^\n]*\n/, `$1img/${FIELD}\n$2A field of wheat at the edge of the town\n`);
  assert.notEqual(swapped, home, 'the sample\'s main picture was found and replaced');
  fs.writeFileSync(homeFile, swapped);
  fs.appendFileSync(path.join(dir, 'content', 'pages', 'about.md'), `\n![A tower block seen from the street](img/${TOWER})\n`);
  return dir;
}

// The check a preview runs, with the real image script before it; the check itself only builds,
// so that nothing but the drawing needs the browser. Each call's drawn copies are counted.
function drawingCheck(dir, calls) {
  const script = path.join(dir, 'build-only-check.mjs');
  fs.writeFileSync(script, `import { buildSite } from ${JSON.stringify(pathToFileURL(path.join(REPO, 'core', 'index.js')).href)};
const [siteDir, , outDir] = process.argv.slice(2);
const { manifest } = await buildSite({ siteDir, outDir, quiet: true });
console.log('## Result: pass. ' + manifest.pages.length + ' pages built (a stand-in check that only builds).');
`);
  return async (store, n) => {
    const r = await runCheck(store, n, { script, draw: path.join(REPO, 'bin', 'render-assets.js') });
    calls.push((r.copies || []).map((c) => c.name).sort());
    return r;
  };
}

// The <img> of a picture on a live page, found by its description.
const imgOn = (html, alt) => new RegExp(`<img[^>]*alt="${alt}"[^>]*>`).exec(html)?.[0] ?? null;
const live = (w, rel) => liveFile(w, 'north', rel)?.toString('utf8') ?? '';
const phoneReady = (tag, stem, ext = 'jpg') => {
  assert.ok(tag, `the picture ${stem} is on the page`);
  assert.match(tag, new RegExp(`srcset="[^"]*/${stem}-640w\\.[0-9a-f]{8}\\.${ext} 640w, [^"]*/${stem}-1280w\\.[0-9a-f]{8}\\.${ext} 1280w"`), `the page offers ${stem}'s smaller copies: ${tag}`);
};

test('a live build the Yomli inbox makes keeps the main picture\'s smaller copies, and the next preview does not draw them again', { skip, timeout: 10 * 60 * 1000 }, async (t) => {
  const photos = await cameraPhotos();
  const site = photoSample(photos);
  const dataDir = tmp('phone-copies-');
  const calls = [];
  const server = await startServer({ dataDir, check: drawingCheck(dataDir, calls), mailer: memoryMailer(), inbox: { secret: crypto.randomBytes(32).toString('base64url') } });
  t.after(async () => { await server.close(); rm(dataDir); rm(path.dirname(site)); });
  const store = await seedSite(server, { id: 'north', account: 'acct-north', accountName: 'Larkfield north', email: 'north@example.test', from: site, name: 'Larkfield north' });
  // Live as a site stood before: built with no drawing, the camera's file is all a phone gets.
  await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
  const w = { dataDir };
  assert.doesNotMatch(imgOn(live(w, 'index.html'), 'A field of wheat at the edge of the town') || '', /srcset/, 'before any preview, the live page has no smaller copies');
  const token = (await server.auth.issueDirect({ account: 'acct-north', site: 'north', clientName: 'Test assistant' })).access_token;

  // The client changes a word, previews and publishes: the check draws the copies.
  const edit = await tool(server, token, 'edit_page', { path: '/', headline: 'Energy surveys for the homes of Larkfield' });
  assert.equal(edit.isError, false, edit.said);
  const first = await tool(server, token, 'preview');
  assert.equal(first.isError, false, first.said);
  assert.equal(first.data.check.passed, true, JSON.stringify(first.data.check));
  assert.deepEqual(calls.at(-1), ['img/field-0a1b2c3d-1280w.jpg', 'img/field-0a1b2c3d-640w.jpg', 'img/tower-4e5f6a7b-1280w.JPG', 'img/tower-4e5f6a7b-640w.JPG'], 'the check drew both photos\' copies, the second with its own ending');
  const n = first.data.version;
  const kept = store.preview(n).photo_copies;
  assert.equal(kept.length, 4, JSON.stringify(kept));
  const tree = store.tree(n);
  assert.deepEqual(new Set(kept.map((c) => c.of)), new Set([tree[`assets/img/${FIELD}`], tree[`assets/img/${TOWER}`]]), 'the copies are kept by the photos they were drawn from');
  assert.equal(Object.keys(tree).some((p) => /-\d+w\.jpg$/i.test(p) && /field|tower/.test(p)), false, 'no copy is put into a version');
  const published = await tool(server, token, 'publish', { version: n });
  assert.equal(published.isError, false, published.said);
  phoneReady(imgOn(live(w, 'index.html'), 'A field of wheat at the edge of the town'), 'field-0a1b2c3d');
  phoneReady(imgOn(live(w, 'about/index.html'), 'A tower block seen from the street'), 'tower-4e5f6a7b');

  // Yomli hands over an article; the inbox writes it in and makes its build live, with no check.
  await connectYomli(server, 'north', ['k1']);
  const receipt = newReceipt();
  const bodyKey = `inbox/north/${receipt}.json`;
  await server.bucket.put(bodyKey, JSON.stringify({ articles: [fixture] }));
  await addImport(server.db, { receipt, site: 'north', bodyKey, bodySha: crypto.randomBytes(32).toString('hex'), now: Math.floor(Date.now() / 1000) });
  server.inbox.wake();
  await server.inbox.idle();
  const job = await jobOf(server.db, receipt);
  assert.equal(job.state, 'done', JSON.stringify(job));
  const byInbox = store.live();
  assert.equal(byInbox.how, 'yomli', 'the inbox made its own build live');
  assert.equal(byInbox.version, n + 1);
  assert.equal(store.preview(byInbox.version).check.kind, 'build-only');
  assert.ok(live(w, 'index.html').includes(fixture.title.slice(0, 20)) || live(w, 'articles/index.html').includes(fixture.title.slice(0, 20)), 'the article is live');
  // The live home page still offers phones the smaller copies, and so does the page with the .JPG photo.
  phoneReady(imgOn(live(w, 'index.html'), 'A field of wheat at the edge of the town'), 'field-0a1b2c3d');
  phoneReady(imgOn(live(w, 'about/index.html'), 'A tower block seen from the street'), 'tower-4e5f6a7b');
  // The inbox's version holds the article and nothing of the copies.
  const changed = store.version(byInbox.version).changed.map((c) => c.path);
  assert.equal(changed.some((p) => /-\d+w\./.test(p)), false, JSON.stringify(changed));

  // The next change and preview: the copies are on record, so nothing is drawn again,
  // and the preview's record names them still.
  const again = await tool(server, token, 'edit_page', { path: '/', headline: 'Energy surveys for every home in Larkfield' });
  assert.equal(again.isError, false, again.said);
  const second = await tool(server, token, 'preview');
  assert.equal(second.data.check.passed, true, JSON.stringify(second.data.check));
  assert.deepEqual(calls.at(-1), [], 'the second preview drew no copy');
  assert.equal(store.preview(second.data.version).photo_copies.length, 4);
  const built = fs.readFileSync(path.join(dataDir, 'published', 'north', 'builds', String(second.data.version), 'public', 'index.html'), 'utf8');
  phoneReady(imgOn(built, 'A field of wheat at the edge of the town'), 'field-0a1b2c3d');
});

test('another server, which never drew them, puts the kept copies into its own builds: they travel with the preview\'s record and the stored files', async (t) => {
  const dataDir = tmp('phone-copies-two-');
  const dbs = [];
  t.after(() => { for (const d of dbs) d.close?.(); rm(dataDir); });
  const { sites: a, db: dbA } = await localSites(dataDir, { cache: path.join(dataDir, 'cache-a') });
  dbs.push(dbA);
  const site = await a.create({ id: 'north', account: 'acct-north', name: 'North' });
  const photo = crypto.randomBytes(3000);
  const v1 = await site.commit({ base: 0, changes: [{ path: 'assets/img/Field.JPG', data: photo }, { path: 'content/home.md', data: '---\ntitle: Home\n---\n' }], by: { account: 'acct-north' }, tool: 'test', summary: 'first' });
  const copy640 = crypto.randomBytes(800), copy1280 = crypto.randomBytes(1600);
  const [h640, h1280] = await site.keepCopies([copy640, copy1280]);
  const of = site.tree(v1.version)['assets/img/Field.JPG'];
  await site.recordPreview(v1.version, { check: { passed: true }, photo_copies: [{ of, width: 640, sha: h640 }, { of, width: 1280, sha: h1280 }] });

  // A second server: its own copy of the site, filled from the database and the storage.
  const { sites: b, db: dbB } = await localSites(dataDir, { cache: path.join(dataDir, 'cache-b') });
  dbs.push(dbB);
  const there = await b.open('north');
  // A later version that shows the same photo under another name, and one with copies of its own.
  const v2 = await there.commit({ base: 1, changes: [{ path: 'assets/img/Meadow.JPG', data: photo }], by: { account: 'acct-north' }, tool: 'test', summary: 'second' });
  const into = path.join(dataDir, 'built');
  there.materialize(v2.version, into);
  const added = there.addPhotoCopies(v2.version, into);
  assert.deepEqual(added.map((c) => c.path).sort(), ['assets/img/Field-1280w.JPG', 'assets/img/Field-640w.JPG', 'assets/img/Meadow-1280w.JPG', 'assets/img/Meadow-640w.JPG']);
  assert.deepEqual(fs.readFileSync(path.join(into, 'assets', 'img', 'Meadow-640w.JPG')), copy640);
  const own = await there.commit({ base: 2, changes: [{ path: 'assets/img/Meadow-640w.jpg', data: Buffer.from('a copy the client made') }], by: { account: 'acct-north' }, tool: 'test', summary: 'third' });
  assert.deepEqual(there.photoCopiesOf(there.tree(own.version)).map((c) => c.path).sort(), ['assets/img/Field-1280w.JPG', 'assets/img/Field-640w.JPG'], 'a photo with copies of its own keeps them, and gets none put beside them');
  // A record that names contents the storage lost costs only that copy: the next preview draws it.
  const lost = crypto.randomBytes(500);
  const [hLost] = await site.keepCopies([lost]);
  fs.rmSync(path.join(dataDir, 'files', 'sites', 'north', 'blobs', hLost), { force: true });
  await site.recordPreview(v1.version, { check: { passed: true }, photo_copies: [{ of, width: 640, sha: h640 }, { of, width: 1280, sha: h1280 }, { of, width: 320, sha: hLost }] });
  const { sites: c, db: dbC } = await localSites(dataDir, { cache: path.join(dataDir, 'cache-c') });
  dbs.push(dbC);
  const third = await c.open('north');
  assert.deepEqual(third.photoCopiesOf(third.tree(1)).map((x) => x.width), [640, 1280]);
});

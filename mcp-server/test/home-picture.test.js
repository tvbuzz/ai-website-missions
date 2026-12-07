// The home page's main picture by conversation: put in where the space is empty, swapped, and
// taken out again, through swap_image (page "/" with no "current") and edit_page
// (sections.hero.image), with the checks every other picture has: a real photo, a description,
// the design's own pictures left alone, the draft and preview before anything is public, and a
// paused site refusing. A design whose first screen has no place for a picture refuses one,
// rather than keep it out of sight.
//
// The site is the sample, made live in its second direction, whose first screen sets the words
// beside a picture, with that picture taken out: the empty space the client is to fill.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { startServer } from '../src/server.js';
import { seedSite, goLive } from '../src/admin.js';
import { buildOnlyCheck, REPO } from '../src/build.js';
import { memoryMailer } from '../src/mail.js';
import { inspectImage } from '../src/images.js';
import { SAMPLE, tmp, rm, tool, makePng, webHost, builtPage } from './helpers.js';

const REASON = 'Changes to this site are paused: its payments stopped on 1 March 2027. Once the payment is settled, changes work again.';

// The sample as a site in direction d2 (words beside a picture) with no main picture.
export function emptyPictureSample() {
  const dir = path.join(tmp('home-picture-site-'), 'site');
  fs.cpSync(SAMPLE, dir, { recursive: true });
  const briefFile = path.join(dir, 'brief.json');
  const brief = JSON.parse(fs.readFileSync(briefFile, 'utf8'));
  Object.assign(brief.approval, { chosen_direction: 'd2', approved_version: 'd2', rounds: [] });
  fs.writeFileSync(briefFile, `${JSON.stringify(brief, null, 2)}\n`);
  const homeFile = path.join(dir, 'content', 'home.md');
  const home = fs.readFileSync(homeFile, 'utf8');
  const without = home.replace(/ {4}image:\n {6}src: img\/site-survey\.jpg\n {6}alt: [^\n]*\n/, '');
  assert.notEqual(without, home, 'the sample\'s main picture was found and taken out');
  fs.writeFileSync(homeFile, without);
  return dir;
}

async function setUp({ from, fetchAllowOrigins = [] }) {
  const dataDir = tmp();
  const server = await startServer({ dataDir, check: buildOnlyCheck, mailer: memoryMailer(), fetchAllowOrigins });
  const store = await seedSite(server, { id: 'north', account: 'acct-north', accountName: 'Larkfield north', email: 'north@example.test', from, name: 'Larkfield north', timezone: 'Europe/London' });
  await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
  const token = (await server.auth.issueDirect({ account: 'acct-north', site: 'north', clientName: 'Test assistant' })).access_token;
  return { server, store, token, dataDir, close: async () => { await server.close(); rm(dataDir); } };
}

// The <figure> of the first screen, as built for a version.
const firstScreen = (w, version) => {
  const html = builtPage(w, 'north', version, '/');
  assert.ok(html, `version ${version} was built`);
  return /<section class="hero[^"]*"[\s\S]*?<\/section>/.exec(html)[0];
};

test('the home page\'s main picture is put in, swapped and taken out by conversation, with the checks every picture has', { timeout: 10 * 60 * 1000 }, async (t) => {
  const site = emptyPictureSample();
  const meadow = makePng(1600, 1000, [60, 120, 70]);
  const roof = makePng(1400, 900, [150, 70, 40]);
  const host = await webHost({
    '/meadow.png': { type: 'image/png', body: meadow },
    '/roof.png': { type: 'image/png', body: roof },
    '/small.png': { type: 'image/png', body: makePng(400, 300) },
    '/drawing.svg': { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
    '/page.html': { type: 'text/html', body: '<html><img src="meadow.png"></html>' },
    '/moving.gif': { type: 'image/gif', body: Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x80, 0x02, 0xe0, 0x01, 0, 0, 0]), Buffer.alloc(16)]) },
  });
  const w = await setUp({ from: site, fetchAllowOrigins: [host.origin] });
  t.after(async () => { await w.close(); await host.close(); rm(path.dirname(site)); });
  const S = w.server, T = w.token, store = w.store;

  // Before: the space is empty, a plain panel stands in it.
  const live = store.live().version;
  const before = await tool(S, T, 'preview');
  assert.equal(before.isError, false, before.said);
  assert.match(firstScreen(w, before.data.version), /hero__media--plain/);
  assert.equal((await tool(S, T, 'get_page', { path: '/' })).data.sections.hero.image, undefined);
  assert.match((await tool(S, T, 'get_page', { path: '/' })).data.how_to_change, /swap_image and page "\/"/);

  // Refused, and nothing saved: no description; not a photo; an SVG drawing; a GIF; too small;
  // the design's own pictures; a picture the library does not hold; words that are markup.
  const head = store.head();
  const refusals = [
    [{ page: '/', from_url: `${host.origin}/meadow.png` }, /needs "description"|"description" is needed/],
    [{ page: '/', from_url: `${host.origin}/drawing.svg`, description: 'A meadow behind the office' }, /did not return a photo/],
    [{ page: '/', from_url: `${host.origin}/page.html`, description: 'A meadow behind the office' }, /did not return a photo/],
    [{ page: '/', from_url: `${host.origin}/moving.gif`, description: 'A meadow behind the office' }, /must be a photo \(JPEG, PNG or WebP\).*a GIF/],
    [{ page: '/', from_url: `${host.origin}/small.png`, description: 'A meadow behind the office' }, /400 pixels wide.*at least 640/],
    [{ page: '/', from_library: 'img/heat-loss.svg', description: 'Where a building loses heat' }, /must be a photo.*an SVG drawing/],
    [{ page: '/', from_library: 'logo.svg', description: 'The logo of the firm' }, /belongs to the design/],
    [{ page: '/', from_library: 'img/no-such.jpg', description: 'A picture that is not there' }, /the library has no picture/],
    [{ page: '/', from_url: `${host.origin}/meadow.png`, description: 'A meadow"><script>alert(1)</script>' }, /./],
    [{ page: '/about/', from_url: `${host.origin}/meadow.png`, description: 'A meadow behind the office' }, /Only the home page/],
  ];
  for (const [args, said] of refusals) {
    const r = await tool(S, T, 'swap_image', args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.said, said, JSON.stringify(args));
  }
  for (const [image, said] of [
    [{ src: 'img/site-survey.jpg' }, /a description is needed/],
    [{ src: 'img/site-survey.jpg', alt: 'abc' }, /description/],
    [{ src: 'img/meter-week.svg', alt: 'A week of meter readings' }, /an SVG drawing/],
    [{ src: '../brief.json', alt: 'Not a picture at all' }, /the library has no picture/],
    [{ src: 'img/site-survey.jpg', alt: 'A survey', width: 10 }, /cannot be set here/],
    ['img/site-survey.jpg', /must be an object/],
  ]) {
    const r = await tool(S, T, 'edit_page', { path: '/', sections: { hero: { image } } });
    assert.equal(r.isError, true, JSON.stringify(image));
    assert.match(r.said, said, JSON.stringify(image));
  }
  assert.equal(store.head(), head, 'no refusal made a version');

  // Put in: a new photo by its address straight into the empty space.
  let r = await tool(S, T, 'swap_image', { page: '/', from_url: `${host.origin}/meadow.png`, description: 'The meadow behind our office, in early summer' });
  assert.equal(r.isError, false, r.said);
  assert.equal(r.data.home_picture, true);
  assert.match(r.data.shown, /first screen, beside the headline/);
  assert.deepEqual([r.data.width, r.data.height], [1600, 1000]);
  assert.equal(r.data.replaced, undefined);
  const meadowName = r.data.image;
  assert.match(meadowName, /^img\/the-meadow-behind-our-office[a-z0-9-]*-[0-9a-f]{8}\.png$/);
  assert.equal(store.live().version, live, 'nothing public changed: it is in the draft');
  assert.deepEqual((await tool(S, T, 'get_page', { path: '/' })).data.sections.hero.image, { src: meadowName, alt: 'The meadow behind our office, in early summer' });
  assert.ok((await tool(S, T, 'list_images')).data.images.find((i) => i.image === meadowName).used_on.some((u) => u.startsWith('/ (the main picture')));
  let pre = await tool(S, T, 'preview');
  assert.equal(pre.isError, false, pre.said);
  let screen = firstScreen(w, pre.data.version);
  assert.doesNotMatch(screen, /hero__media--plain/);
  const img = /<figure class="hero__media[^"]*"><img[^>]*><\/figure>/.exec(screen)?.[0];
  assert.ok(img, 'the first screen shows a picture');
  assert.match(img, /alt="The meadow behind our office, in early summer"/);
  assert.match(img, /width="1600" height="1000"/, 'its size is stated');
  assert.match(img, /fetchpriority="high"/, 'it is fetched first');
  assert.doesNotMatch(img, /loading="lazy"/);
  assert.equal((await tool(S, T, 'publish', { version: pre.data.version })).isError, false);
  assert.equal(store.live().version, pre.data.version);

  // The same photo again with the same words: nothing to do.
  r = await tool(S, T, 'swap_image', { page: '/', from_library: meadowName, description: 'The meadow behind our office, in early summer' });
  assert.equal(r.isError, true);
  assert.match(r.said, /is the home page's main picture already/);

  // Swapped: another photo through the same call, the old one named and kept in the library.
  r = await tool(S, T, 'swap_image', { page: '/', from_url: `${host.origin}/roof.png`, description: 'A slate roof after its insulation was replaced' });
  assert.equal(r.isError, false, r.said);
  assert.equal(r.data.replaced, meadowName);
  const roofName = r.data.image;
  assert.ok((await tool(S, T, 'list_images')).data.images.some((i) => i.image === meadowName), 'the old picture stays in the library');
  pre = await tool(S, T, 'preview');
  screen = firstScreen(w, pre.data.version);
  assert.match(screen, /alt="A slate roof after its insulation was replaced"/);
  assert.match(screen, /width="1400" height="900"/);

  // Swapped back from the library through edit_page, with new words.
  r = await tool(S, T, 'edit_page', { path: '/', sections: { hero: { image: { src: meadowName, alt: 'Our meadow, seen from the office window' } } } });
  assert.equal(r.isError, false, r.said);
  assert.deepEqual(r.data.changed, ['main picture']);
  assert.match(r.data.shown, /beside the headline/);
  pre = await tool(S, T, 'preview');
  assert.match(firstScreen(w, pre.data.version), /alt="Our meadow, seen from the office window"/);

  // Taken out: the design's plain panel stands in its place again.
  r = await tool(S, T, 'edit_page', { path: '/', sections: { hero: { image: null } } });
  assert.equal(r.isError, false, r.said);
  assert.match(r.data.shown, /plain coloured panel/);
  assert.equal((await tool(S, T, 'get_page', { path: '/' })).data.sections.hero.image, undefined);
  pre = await tool(S, T, 'preview');
  screen = firstScreen(w, pre.data.version);
  assert.match(screen, /hero__media--plain/);
  assert.doesNotMatch(screen, /<img/);
  assert.match((await tool(S, T, 'edit_page', { path: '/', sections: { hero: { image: null } } })).said, /no main picture to take out/);
  assert.ok((await tool(S, T, 'list_images')).data.images.some((i) => i.image === roofName), 'a picture taken out stays in the library');

  // Each change is a version of its own, said in plain words.
  const history = (await tool(S, T, 'get_history')).data;
  assert.ok(history.versions.some((v) => /main picture/.test(v.what)), 'the history says what changed');

  // A paused site refuses both ways in, and changes nothing.
  assert.equal(await S.holds.set('north', REASON), true);
  const paused = store.head();
  for (const [name, args] of [
    ['swap_image', { page: '/', from_library: roofName, description: 'A slate roof after its insulation was replaced' }],
    ['edit_page', { path: '/', sections: { hero: { image: { src: roofName, alt: 'A slate roof after its insulation was replaced' } } } }],
  ]) {
    const p = await tool(S, T, name, args);
    assert.equal(p.isError, true, name);
    assert.match(p.said, /payments stopped/);
  }
  assert.equal(store.head(), paused);
  await S.holds.clear('north');
  r = await tool(S, T, 'swap_image', { page: '/', from_library: roofName, description: 'A slate roof after its insulation was replaced' });
  assert.equal(r.isError, false, r.said);
});

test('a design whose first screen has no place for a picture refuses one, and a picture there can still be taken out', { timeout: 5 * 60 * 1000 }, async (t) => {
  // The sample as it is: its first direction opens with figures in a panel. Its main picture is
  // in the words but not drawn.
  const host = await webHost({ '/meadow.png': { type: 'image/png', body: makePng(1600, 1000, [60, 120, 70]) } });
  const w = await setUp({ from: SAMPLE, fetchAllowOrigins: [host.origin] });
  t.after(async () => { await w.close(); await host.close(); });
  const head = w.store.head();
  const r = await tool(w.server, w.token, 'swap_image', { page: '/', from_url: `${host.origin}/meadow.png`, description: 'The meadow behind our office, in early summer' });
  assert.equal(r.isError, true);
  assert.match(r.said, /opens the home page with its key figures in a panel beside the headline, and has no place there for a picture/);
  assert.equal(w.store.head(), head, 'nothing saved');
  const out = await tool(w.server, w.token, 'edit_page', { path: '/', sections: { hero: { image: null } } });
  assert.equal(out.isError, false, out.said);
  assert.match(out.data.shown, /opens with its key figures/);
});

test('a direction\'s own picture, or its leaving the picture out, goes with the client\'s choice', { timeout: 5 * 60 * 1000 }, async (t) => {
  const site = emptyPictureSample();
  const homeFile = path.join(site, 'content', 'home.md');
  // The chosen direction leaves the shared picture out, and so would hide one put in.
  fs.writeFileSync(homeFile, fs.readFileSync(homeFile, 'utf8').replace(/(directions:\n {2}d2:\n(?: {4}[^\n]*\n)*? {4}sections:\n {6}hero:\n)/, '$1        leave_out: [image]\n'));
  assert.match(fs.readFileSync(homeFile, 'utf8'), /leave_out: \[image\]/);
  const w = await setUp({ from: site });
  t.after(async () => { await w.close(); rm(path.dirname(site)); });
  const r = await tool(w.server, w.token, 'edit_page', { path: '/', sections: { hero: { image: { src: 'img/site-survey.jpg', alt: 'An assessor with a thermal camera outside a brick building' } } } });
  assert.equal(r.isError, false, r.said);
  assert.match(r.data.shown, /beside the headline/);
  assert.doesNotMatch(w.store.readText(w.store.head(), 'content/home.md'), /leave_out: \[image\]/);
});

// A camera's photo stored on its side, with the note to turn it, is measured as it is shown.
export function turnedJpeg(jpeg, orientation = 6) {
  const entry = Buffer.alloc(12);
  entry.writeUInt16LE(0x0112, 0); entry.writeUInt16LE(3, 2); entry.writeUInt32LE(1, 4); entry.writeUInt16LE(orientation, 8);
  const tiff = Buffer.concat([Buffer.from('II*\0', 'latin1'), Buffer.from([8, 0, 0, 0]), Buffer.from([1, 0]), entry, Buffer.alloc(4)]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const len = Buffer.alloc(2); len.writeUInt16BE(body.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, body, jpeg.subarray(2)]);
}

test('a photo stored on its side is measured the way it is shown', async () => {
  const jpeg = fs.readFileSync(path.join(SAMPLE, 'assets', 'img', 'site-survey-640w.jpg'));
  const plain = inspectImage(jpeg);
  const turned = inspectImage(turnedJpeg(jpeg));
  assert.deepEqual([turned.width, turned.height], [plain.height, plain.width]);
});

// The check's image script draws a phone's and a wide screen's copy of each photo the pages show
// that has none, such as one a client sent: the first screen then offers those, with the photo's
// size stated, and a camera's photo stored on its side comes out upright.
let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* skipped below */ }

test('the check draws smaller copies of the main picture, so a phone is not sent the camera\'s file', { skip: !chromium && 'Playwright is not installed here', timeout: 5 * 60 * 1000 }, async (t) => {
  const site = emptyPictureSample();
  const out = tmp('home-picture-out-');
  t.after(() => { rm(path.dirname(site)); rm(out); });
  // A camera-sized JPEG, drawn here, and the same photo stored on its side.
  const browser = await chromium.launch();
  let jpeg;
  try {
    const page = await browser.newPage({ viewport: { width: 2400, height: 1500 }, deviceScaleFactor: 1 });
    await page.setContent('<body style="margin:0;height:1500px;background:linear-gradient(120deg,#2d6a4f,#95d5b2 40%,#e9c46a 70%,#bc4749)">');
    jpeg = await page.screenshot({ type: 'jpeg', quality: 92 });
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(site, 'assets', 'img', 'field-0a1b2c3d.jpg'), jpeg);
  fs.writeFileSync(path.join(site, 'assets', 'img', 'tower-4e5f6a7b.jpg'), turnedJpeg(jpeg));
  const homeFile = path.join(site, 'content', 'home.md');
  const home = fs.readFileSync(homeFile, 'utf8');
  fs.writeFileSync(homeFile, home.replace(/(\n {2}hero:\n)/, '$1    image:\n      src: img/field-0a1b2c3d.jpg\n      alt: A field of wheat at the edge of the town\n'));
  // The tower is shown in a page's text; a photo shown nowhere is left as it is.
  const about = path.join(site, 'content', 'pages', 'about.md');
  fs.appendFileSync(about, '\n![A tower block seen from the street](img/tower-4e5f6a7b.jpg)\n');
  fs.copyFileSync(path.join(site, 'assets', 'img', 'field-0a1b2c3d.jpg'), path.join(site, 'assets', 'img', 'unused-9c8d7e6f.jpg'));

  const drew = execFileSync(process.execPath, [path.join(REPO, 'bin', 'render-assets.js'), site, '--missing-article-cards', '--missing-photo-sizes'], { cwd: REPO, encoding: 'utf8' });
  const sizeOf = (f) => inspectImage(fs.readFileSync(path.join(site, 'assets', 'img', f)));
  for (const [f, w, h] of [['field-0a1b2c3d-640w.jpg', 640, 400], ['field-0a1b2c3d-1280w.jpg', 1280, 800], ['tower-4e5f6a7b-640w.jpg', 640, 1024], ['tower-4e5f6a7b-1280w.jpg', 1280, 2048]]) {
    assert.match(drew, new RegExp(f.replace(/\./g, '\\.')), `${f} was drawn`);
    const s = sizeOf(f);
    assert.deepEqual([s.type, s.width, s.height], ['image/jpeg', w, h], f);
  }
  assert.ok(fs.statSync(path.join(site, 'assets', 'img', 'field-0a1b2c3d-1280w.jpg')).size < jpeg.length / 2, 'the copy is much lighter than the camera\'s file');
  assert.equal(fs.existsSync(path.join(site, 'assets', 'img', 'unused-9c8d7e6f-640w.jpg')), false, 'a photo shown nowhere is not drawn');
  // Drawn once: a second run finds nothing to do.
  assert.match(execFileSync(process.execPath, [path.join(REPO, 'bin', 'render-assets.js'), site, '--missing-photo-sizes'], { cwd: REPO, encoding: 'utf8' }), /Every photo shown has its smaller copies/);

  const { buildSite } = await import('../../core/index.js');
  await buildSite({ siteDir: site, outDir: out, quiet: true });
  const html = fs.readFileSync(path.join(out, 'public', 'index.html'), 'utf8');
  const img = /<figure class="hero__media[^"]*"><img[^>]*><\/figure>/.exec(html)?.[0];
  assert.ok(img, 'the first screen shows the picture');
  assert.match(img, /srcset="[^"]*-640w\.[0-9a-f]{8}\.jpg 640w, [^"]*-1280w\.[0-9a-f]{8}\.jpg 1280w"/);
  assert.match(img, /sizes="\(min-width: 60rem\) 45vw, 100vw"/);
  assert.match(img, /width="2400" height="1500"/);
  assert.match(img, /fetchpriority="high"/);
  const tower = /<img[^>]*alt="A tower block seen from the street"[^>]*>/.exec(fs.readFileSync(path.join(out, 'public', 'about', 'index.html'), 'utf8'))?.[0];
  assert.ok(tower);
  assert.match(tower, /width="1500" height="2400"/, 'the photo stored on its side is stated upright');
  assert.match(tower, /-640w\.[0-9a-f]{8}\.jpg 640w/);
});

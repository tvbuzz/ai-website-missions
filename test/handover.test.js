// A draft handed over as files: every direction of one brief in one folder that opens from a
// disk, with a cover page. The pages are a draft build's own, with addresses that lead from
// file to file, the form switched off and no visit counted. Every company here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { handOver, pageForDisk, MARKER } from '../core/index.js';
import { root, sample, tmp, built, copyOf, browserTests } from './helpers.js';

const { chromium, skip, need } = browserTests();
const SPAN = '<span class="to-confirm">to confirm</span>';
let made;
const handed = () => (made ??= handOver({ siteDir: sample, outDir: path.join(tmp('handover'), 'out'), quiet: true }));
const filesOf = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
const stopped = async (options) => { try { await handOver({ quiet: true, ...options }); } catch (e) { return e.problems ? e.problems.join('\n') : String(e.stack); } return null; };
// Every address a tag of a page holds, with the attribute it stands in.
const addressesOf = (page) => [...page.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/g, '').matchAll(/<[a-zA-Z][^>]*>/g)].flatMap(([tag]) => [
  ...[...tag.matchAll(/(?<![\w-])(href|src|poster|action)="([^"]*)"/g)].map((m) => ({ tag, name: m[1], address: m[2] })),
  ...[...tag.matchAll(/(?<![\w-])srcset="([^"]*)"/g)].flatMap((m) => m[1].split(',').map((one) => ({ tag, name: 'srcset', address: one.trim().split(/\s+/)[0] }))),
]);

test('one folder holds a cover page and every direction of the brief, each a whole draft of the site', async () => {
  const h = await handed();
  assert.deepEqual(fs.readdirSync(h.out).sort(), [MARKER, 'd1', 'd2', 'd3', 'index.html']);
  assert.deepEqual(h.directions.map((d) => [d.id, d.name, d.first_screen]), [['d1', 'Measured', 'panel'], ['d2', 'On site', 'split'], ['d3', 'Briefing', 'front']]);
  for (const [n, id, name] of [[1, 'd1', 'Measured'], [2, 'd2', 'On site'], [3, 'd3', 'Briefing']]) {
    const draft = await built(sample, { direction: id, draft: true });
    const pages = filesOf(path.join(h.out, id)).filter((f) => f.endsWith('.html')).sort();
    assert.deepEqual(pages, draft.manifest.pages.map((p) => p.file).sort(), `${id}: the same pages as the draft build`);
    for (const file of pages) {
      const here = fs.readFileSync(path.join(h.out, id, file), 'utf8');
      const there = fs.readFileSync(path.join(draft.pub, file), 'utf8');
      // The page is the draft build's: its strip, its line that names the direction, its marks, its words.
      assert.match(here, new RegExp(`<aside class="draft-strip" data-draft aria-label="Draft"><p>Draft, not for publication\\.[^<]*</p><p class="draft-strip__mark">Draft · Direction ${n} of 3: ${name}</p></aside>`), `${id}/${file}`);
      assert.equal(here.split(SPAN).length, there.split(SPAN).length, `${id}/${file}: every mark of the draft`);
      const words = (t) => t.replace(/<script\b[\s\S]*?<\/script>/g, '').replace(/<p class="meta form-off">[^<]*<\/p>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
      assert.equal(words(here), words(there), `${id}/${file}: the same words`);
      assert.match(here, /<meta name="robots" content="noindex">/);
    }
    // What a host reads, and the scripts that send a form or ask before counting, are not in the folder.
    const all = filesOf(path.join(h.out, id));
    assert.deepEqual(all.filter((f) => /^_|^assets\/(forms|consent)\./.test(f)), [], id);
    for (const f of ['feed.xml', 'feed.json', 'llms.txt', 'sitemap.xml']) assert.ok(all.includes(f), `${id}/${f}`);
  }
});

test('every address on every page leads to a file of the folder: nothing starts at a site\'s root', async () => {
  const h = await handed();
  let followed = 0;
  for (const { id } of h.directions) {
    const base = path.join(h.out, id);
    for (const file of filesOf(base).filter((f) => f.endsWith('.html'))) {
      const page = fs.readFileSync(path.join(base, file), 'utf8');
      for (const { tag, name, address } of addressesOf(page)) {
        const where = `${id}/${file}: ${name}="${address}"`;
        if (name === 'action') { assert.match(tag, /^<form\b/, where); continue; } // the form's own address: the form is switched off (below)
        if (/^(#|mailto:|tel:)/.test(address)) continue;
        if (/^https?:\/\//.test(address)) {
          // Another site's address, or the site's own in the head (its canonical address, its feeds), where a program reads it.
          if (address.startsWith('https://larkfield.example')) assert.match(tag, /^<(link|meta)\b/, `${where} is the site's own address in a link of the text`);
          continue;
        }
        assert.ok(!address.startsWith('/'), `${where} starts at the root`);
        const target = path.join(base, path.dirname(file), decodeURI(address.split('#')[0]));
        assert.ok(target.startsWith(base + path.sep), `${where} leaves the direction's folder`);
        assert.ok(fs.existsSync(target) && fs.statSync(target).isFile(), `${where} leads to no file`);
        followed += 1;
      }
      // A link to a part of a page still names the part.
      if (file === 'energy-audit/index.html' && id === 'd3') assert.match(page, /<a href="#what-we-look-at">/);
    }
    const home = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
    assert.match(home, /<a href="energy-audit\/index\.html">/);
    assert.match(fs.readFileSync(path.join(base, 'energy-audit/index.html'), 'utf8'), /<a class="brand" href="\.\.\/index\.html"/);
    // The schema data keeps the site's real addresses: it describes the site, not the folder.
    assert.match(home, /<script type="application\/ld\+json">[^<]*"url":"https:\/\/larkfield\.example\/"/);
    assert.match(home, /<link rel="canonical" href="https:\/\/larkfield\.example\/">/);
  }
  assert.ok(followed > 3000, `followed ${followed} addresses`);
});

test('no page of the folder sends a form or counts a visit', async () => {
  const h = await handed();
  let forms = 0;
  for (const { id } of h.directions) {
    for (const file of filesOf(path.join(h.out, id)).filter((f) => f.endsWith('.html'))) {
      const page = fs.readFileSync(path.join(h.out, id, file), 'utf8');
      assert.doesNotMatch(page, /<script\b[^>]*\bsrc=/, `${id}/${file} loads a script`);
      assert.doesNotMatch(page, /consent-config/, `${id}/${file}`);
      for (const form of page.match(/<form\b[\s\S]*?<\/form>/g) || []) {
        forms += 1;
        assert.match(form, /<button class="btn" type="submit" disabled>/, `${id}/${file}: the button is switched off`);
        assert.equal(form.split('<p class="meta form-off">This form is switched off in a draft handed over as files.</p></form>').length, 2, `${id}/${file}: and the form says so, once`);
        assert.doesNotMatch(form, /<button[^>]*type="submit"(?![^>]*disabled)/);
      }
      // A button that sends nothing (the privacy choices) is left as it is.
      assert.doesNotMatch(page, /<button type="button"[^>]*disabled/);
    }
  }
  assert.ok(forms >= 9, `${forms} forms`);
  // The form's own script is the one the build wrote: the folder leaves it out, and changes no line of it.
  const draft = await built(sample, { direction: 'd1', draft: true });
  assert.match(fs.readFileSync(path.join(draft.pub, 'contact/index.html'), 'utf8'), /<script src="\/assets\/forms\.[0-9a-f]+\.js" defer><\/script>/);
  assert.match(fs.readFileSync(path.join(root, 'core/foundation/styles/foundation.css'), 'utf8'), /button:disabled\{opacity:\.55;cursor:not-allowed\}/);
});

test('the cover page lists the directions, says it is a draft, and loads nothing', async () => {
  const h = await handed();
  const cover = fs.readFileSync(h.cover, 'utf8');
  assert.match(cover, /^<!doctype html>\n<html lang="en-GB">/);
  assert.match(cover, /<title>Draft · Larkfield Energy Audits<\/title>/);
  assert.match(cover, /<meta name="robots" content="noindex">/);
  assert.match(cover, /<h1>Larkfield Energy Audits: 3 directions to choose from<\/h1>\s*<p class="notice">Draft, not for publication\. Anything marked &quot;to confirm&quot; waits for the company&#39;s word\.<\/p>/);
  const listed = [...cover.matchAll(/<li class="direction"><h2>Direction (\d): ([^<]+)<\/h2>\s*<p>([^<]+)<\/p>\s*<p class="meta">(\d+) pages · &quot;to confirm&quot; stands in (\d+) places<\/p>\s*<p><a href="(d\d)\/index\.html">Open this direction<span class="sr"> \(([^<]+)\)<\/span><\/a><\/p><\/li>/g)].map((m) => m.slice(1));
  assert.deepEqual(listed.map((l) => [l[0], l[1], l[2], l[5], l[6]]), [
    ['1', 'Measured', 'The figures a building owner gets back, first.', 'd1', 'Measured'],
    ['2', 'On site', 'A real building, and the people who walk round it.', 'd2', 'On site'],
    ['3', 'Briefing', 'A trade journal that happens to do surveys.', 'd3', 'Briefing'],
  ]);
  for (const [, , , pages, places] of listed) { assert.equal(pages, '29'); assert.ok(Number(places) >= 5); }
  assert.equal(cover.split('<h1').length, 2);
  assert.doesNotMatch(cover, /<script|<img|<link|https?:\/\/| style="/, 'the cover asks no host for anything');
  assert.match(cover, /<li>Forms are switched off here, and no visit is counted: these are files, not a site that is live\.<\/li>/);
});

test('the cover page is read by the rule on unconfirmed facts like any page of a build', async () => {
  // A direction's own line holds a figure that waits: marked on the cover, as on a draft's pages.
  const waits = copyOf(sample, (edit) => edit('brief.json', (b) => { b.directions.find((d) => d.id === 'd2').organising_idea = 'A real building: one of over 400 buildings surveyed.'; }));
  const h = await handOver({ siteDir: waits, outDir: path.join(tmp('handover'), 'out'), quiet: true });
  assert.match(fs.readFileSync(h.cover, 'utf8'), /<p>A real building: one of over 400 buildings surveyed <span class="to-confirm">to confirm<\/span>\.<\/p>/);
  // And its name: on the cover, and on the line every page of that direction carries.
  const named = copyOf(sample, (edit) => edit('brief.json', (b) => { b.directions.find((d) => d.id === 'd1').name = 'After 400 buildings'; }));
  const n = await handOver({ siteDir: named, outDir: path.join(tmp('handover'), 'out'), quiet: true });
  assert.match(fs.readFileSync(n.cover, 'utf8'), /<h2>Direction 1: After 400 <span class="to-confirm">to confirm<\/span> buildings<\/h2>/);
  assert.match(fs.readFileSync(path.join(n.out, 'd1/about/index.html'), 'utf8'), /<p class="draft-strip__mark">Draft · Direction 1 of 3: After 400 <span class="to-confirm">to confirm<\/span> buildings<\/p>/);
  // What the brief says may not be shown at all stops the hand-over, and nothing is written.
  const never = copyOf(sample, (edit) => edit('brief.json', (b) => { b.directions.find((d) => d.id === 'd3').organising_idea = 'A journal, as read at Calder Mills Business Park.'; }));
  const out = path.join(tmp('handover'), 'out');
  assert.match(await stopped({ siteDir: never, outDir: out }), /the cover page: index\.html states what line p5 of the brief's proof holds, which may not be shown: "Calder Mills Business Park"/);
  assert.ok(!fs.existsSync(out), 'nothing was written');
  // A direction whose pages cannot be built as a draft stops it too, with the build's own words.
  const broken = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('    show: [energy-audit, retrofit-plan, certificates]', '    show: [energy-audit, boiler-sales]')));
  assert.match(await stopped({ siteDir: broken, outDir: path.join(tmp('handover'), 'out') }), /boiler-sales/);
});

test('the folder to hand over is written with a build\'s care: only where a build may write, and whole or not at all', async () => {
  // One direction, by its id; a second run into the same folder replaces the first.
  const out = path.join(tmp('handover'), 'out');
  const one = await handOver({ siteDir: sample, outDir: out, directions: ['d2'], quiet: true });
  assert.deepEqual(fs.readdirSync(out).sort(), [MARKER, 'd2', 'index.html']);
  assert.match(fs.readFileSync(one.cover, 'utf8'), /<h1>Larkfield Energy Audits: one direction, as a draft<\/h1>[\s\S]*<h2>Direction 2: On site<\/h2>/);
  // The cover and the page's own line both say which of the brief's three it is.
  assert.match(fs.readFileSync(path.join(out, 'd2/index.html'), 'utf8'), /Draft · Direction 2 of 3: On site/);
  await handOver({ siteDir: sample, outDir: out, directions: ['d3'], quiet: true });
  assert.deepEqual(fs.readdirSync(out).sort(), [MARKER, 'd3', 'index.html']);
  // A direction the brief does not have is named, with the ones it has.
  assert.match(await stopped({ siteDir: sample, outDir: out, directions: ['d9'] }), /The brief has no direction "d9" \(it has: d1, d2, d3\)/);
  assert.deepEqual(fs.readdirSync(out).sort(), [MARKER, 'd3', 'index.html'], 'and the folder is as it was');
  // A folder that holds files no build wrote is not emptied.
  const kept = tmp('handover');
  fs.writeFileSync(path.join(kept, 'notes.txt'), 'mine');
  assert.match(await stopped({ siteDir: sample, outDir: kept }), /holds files that no build wrote \(notes\.txt\)/);
  assert.equal(fs.readFileSync(path.join(kept, 'notes.txt'), 'utf8'), 'mine');
  assert.match(await stopped({ siteDir: sample, outDir: path.join(sample, 'handover') }), /inside the site folder/);
});

test('a page for a disk: addresses as ways from file to file', () => {
  const has = (f) => ['index.html', 'about/index.html', 'assets/a.css', 'assets/img/p-640w.jpg', 'assets/img/p-1280w.jpg', 'insights/x/index.html', 'feed.xml', 'a b/index.html'].includes(f);
  const at = (file, markup) => pageForDisk(markup, file, has, 'https://site.example');
  assert.equal(at('index.html', '<a href="/about/">x</a>'), '<a href="about/index.html">x</a>');
  assert.equal(at('about/index.html', '<a href="/">x</a> <a href="/about/">y</a>'), '<a href="../index.html">x</a> <a href="index.html">y</a>');
  assert.equal(at('insights/x/index.html', '<a href="/about/#team">x</a>'), '<a href="../../about/index.html#team">x</a>', 'the part of the page is kept');
  assert.equal(at('index.html', '<a href="/about/?from=home">x</a>'), '<a href="about/index.html">x</a>', 'a query means nothing to a file');
  assert.equal(at('index.html', '<a href="/about">x</a>'), '<a href="about/index.html">x</a>', 'with or without its closing stroke');
  assert.equal(at('index.html', '<a href="/a%20b/">x</a>'), '<a href="a%20b/index.html">x</a>');
  assert.equal(at('about/index.html', '<img src="/assets/img/p-1280w.jpg" srcset="/assets/img/p-640w.jpg 640w, /assets/img/p-1280w.jpg 1280w" alt="">'), '<img src="../assets/img/p-1280w.jpg" srcset="../assets/img/p-640w.jpg 640w, ../assets/img/p-1280w.jpg 1280w" alt="">');
  // The site's own address in a link of the text leads to the file; in the head it stays the site's.
  assert.equal(at('index.html', '<a class="source" href="https://site.example/about/">x</a>'), '<a class="source" href="about/index.html">x</a>');
  assert.equal(at('index.html', '<a href="https://site.example">x</a>'), '<a href="index.html">x</a>');
  assert.equal(at('index.html', '<link rel="canonical" href="https://site.example/about/">'), '<link rel="canonical" href="https://site.example/about/">');
  assert.equal(at('index.html', '<a href="https://site.example.evil.test/about/">x</a>'), '<a href="https://site.example.evil.test/about/">x</a>', 'another host whose name starts the same is another host');
  // What the site has no file for is left as it is: another host, the form's address, a page that does not exist.
  for (const markup of ['<a href="https://other.example/about/">x</a>', '<a href="//other.example/about/">x</a>', '<a href="/nowhere/">x</a>', '<a href="mailto:a@b.example">x</a>', '<a href="#main">x</a>', '<form method="get" action="/search/"></form>']) assert.equal(at('index.html', markup), markup);
  // A mark of the build's own that ends like an address's name is no address.
  assert.equal(at('about/index.html', '<a href="/" data-action="/about/" data-src="/feed.xml">x</a>'), '<a href="../index.html" data-action="/about/" data-src="/feed.xml">x</a>');
  // Schema data and other script blocks are not addresses in a tag: untouched.
  const data = '<script type="application/ld+json">{"url":"https://site.example/about/","image":"/assets/a.css"}</script>';
  assert.equal(at('index.html', data), data);
  // The scripts that send a form or ask before counting are taken out; any other script stays, with its address made local.
  assert.equal(at('about/index.html', '<script src="/assets/forms.0a1b2c3d.js" defer></script>\n<script src="/assets/consent.0a1b2c3d.js" defer></script>\n<script type="application/json" id="consent-config">{"tags":[]}</script>\n<p>x</p>'), '<p>x</p>');
  // A form that is sent: every button that sends it is switched off, once, and the form says so.
  assert.equal(at('index.html', '<form class="f" method="post" action="/api/lead"><button class="btn" type="submit">Send</button><button>Also sends</button><button type="button">Opens</button><button type="submit" disabled>Off</button></form>'),
    '<form class="f" method="post" action="/api/lead"><button class="btn" type="submit" disabled>Send</button><button disabled>Also sends</button><button type="button">Opens</button><button type="submit" disabled>Off</button><p class="meta form-off">This form is switched off in a draft handed over as files.</p></form>');
});

test('the command writes the folder and says where to start', () => {
  const out = path.join(tmp('handover'), 'out');
  const run = spawnSync(process.execPath, [path.join(root, 'bin', 'handover.js'), sample, '--out', out, '--direction', 'd1', '--direction', 'd3'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Handed over 2 directions of Larkfield Energy Audits as drafts -> [^\n]*\n\s+open [^\n]*index\.html from the disk: it needs no server/);
  assert.deepEqual(fs.readdirSync(out).sort(), [MARKER, 'd1', 'd3', 'index.html']);
  const none = spawnSync(process.execPath, [path.join(root, 'bin', 'handover.js')], { encoding: 'utf8', timeout: 60000 });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /^Usage: node bin\/handover\.js <site folder>/);
  const wrong = spawnSync(process.execPath, [path.join(root, 'bin', 'handover.js'), sample, '--out', out, '--direction', 'd9'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /The brief has no direction "d9"/);
});

test('in a browser, from the disk: the cover leads to each direction, pages are styled, pictures load, nothing is asked of a host', { skip, timeout: 240000 }, async () => {
  need();
  const h = await handed();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const asked = [], errors = [];
    page.on('request', (r) => { if (!r.url().startsWith('file://') && !r.url().startsWith('data:')) asked.push(r.url()); });
    page.on('requestfailed', (r) => errors.push(`${r.url()}: ${r.failure()?.errorText}`));
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(pathToFileURL(h.cover).href);
    assert.equal(await page.locator('.direction a').count(), 3);
    for (const [i, id, name] of [[0, 'd1', 'Measured'], [1, 'd2', 'On site'], [2, 'd3', 'Briefing']]) {
      await page.goto(pathToFileURL(h.cover).href);
      await page.locator('.direction a').nth(i).click();
      await page.waitForLoadState('load');
      assert.equal(page.url(), pathToFileURL(path.join(h.out, id, 'index.html')).href);
      assert.equal((await page.locator('.draft-strip__mark').textContent()).trim(), `Draft · Direction ${i + 1} of 3: ${name}`);
      // By the menu to an inside page, and back by the logo: from file to file.
      await page.locator('.site-header a[href$="contact/index.html"]').first().click();
      await page.waitForLoadState('load');
      assert.equal(page.url(), pathToFileURL(path.join(h.out, id, 'contact/index.html')).href);
      const seen = await page.evaluate(async () => {
        for (const img of document.images) { img.loading = 'eager'; if (!img.complete) await new Promise((done) => { img.onload = img.onerror = done; }); }
        const button = document.querySelector('form[method=post] button[type=submit]');
        return {
          styled: getComputedStyle(document.querySelector('.site-header')).display !== 'inline' && parseFloat(getComputedStyle(document.querySelector('h1')).fontSize) > 24,
          mark: getComputedStyle(document.querySelector('.draft-strip__mark')).position,
          pictures: [...document.images].map((img) => img.naturalWidth > 0),
          off: button.disabled, note: document.querySelector('.form-off').textContent,
          over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      assert.ok(seen.styled, `${id}: the page has its styles`);
      assert.equal(seen.mark, 'fixed');
      assert.ok(seen.pictures.length > 0 && seen.pictures.every(Boolean), `${id}: every picture loads`);
      assert.equal(seen.off, true);
      assert.equal(seen.note, 'This form is switched off in a draft handed over as files.');
      assert.equal(seen.over, 0);
      // Typing and pressing Enter in the switched-off form goes nowhere.
      await page.locator('form[method=post] input[type=email], form[method=post] input[name=email]').first().fill('someone@example.com');
      await page.keyboard.press('Enter');
      assert.equal(page.url(), pathToFileURL(path.join(h.out, id, 'contact/index.html')).href);
      await page.locator('a.brand').first().click();
      await page.waitForLoadState('load');
      assert.equal(page.url(), pathToFileURL(path.join(h.out, id, 'index.html')).href);
    }
    assert.deepEqual(asked, [], 'no host was asked for anything');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

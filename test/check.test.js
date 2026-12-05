// The check command must fail on a miss. These tests plant faults in a built
// site and score it in the installed Chromium. Where Playwright is missing they
// fail; to leave them out on purpose, set SKIP_BROWSER_TESTS=1 (see helpers.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { scorePage, pageMisses } from '../check/score.js';
import { root, sample, minimal, tmp, copyOf, browserTests } from './helpers.js';

const { chromium, skip, need } = browserTests();
const check = (args, timeout = 180000) => spawnSync(process.execPath, [path.join(root, 'bin', 'check.js'), ...args], { encoding: 'utf8', timeout });

// What the check expects of the head of one page of the second site.
const headOf = (b, p) => ({
  url: p.kind === 'notfound' ? null : b.site.origin + p.path, origin: b.site.origin, rss: b.site.urls.rss, jsonFeed: b.site.urls.jsonFeed,
  licence: b.site.urls.licence, siteName: b.site.name, article: p.kind === 'article', ownFiles: true,
});

test('the scorer passes a clean page and names each planted fault', { skip }, async () => {
  need();
  const b = await buildSite({ siteDir: minimal, outDir: tmp('faults'), quiet: true });
  const file = path.join(b.pub, 'about', 'index.html');
  const clean = fs.readFileSync(file, 'utf8');
  fs.mkdirSync(path.join(b.pub, 'faulty'));
  fs.writeFileSync(path.join(b.pub, 'faulty', 'index.html'), clean
    .replace('</head>', '<script src="/assets/blocking.js"></script></head>')
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage","@id":"https://tidewater.example/about/#webpage","isPartOf":{"@id":"https://tidewater.example/#nowhere"}}]}</script>')
    .replace('<main id="main"', '<div id="main"').replace('</main>', '<img src="/assets/logo-missing.svg" alt=""></div>'));
  fs.writeFileSync(path.join(b.pub, 'assets', 'blocking.js'), '');

  const server = await startServer({ dir: b.out });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
    const about = b.manifest.pages.find((p) => p.path === '/about/');
    const good = await scorePage(context, `${server.url}/about/`);
    assert.deepEqual(pageMisses(good, { expectCanonical: 'https://tidewater.example/about/', head: headOf(b, about) }), []);
    assert.equal(good.firstPartyRequests <= 7, true);
    assert.ok(good.htmlCompressed > 0 && good.htmlCompressed < 25 * 1024);

    const bad = await scorePage(context, `${server.url}/faulty/`);
    const misses = pageMisses(bad, { expectCanonical: 'https://tidewater.example/faulty/' }).join('\n');
    assert.match(misses, /render-blocking script/);
    assert.match(misses, /schema: /);
    assert.match(misses, /no single main landmark/);
    assert.match(misses, /canonical is/);
    assert.match(misses, /without a stated size/);
  } finally {
    await browser.close();
    await server.close();
  }
});

test('in the browser, every page of a clean site passes the head rules, and each tag taken out is named', { skip }, async () => {
  need();
  const b = await buildSite({ siteDir: minimal, outDir: tmp('heads'), quiet: true });
  const article = b.manifest.pages.find((p) => p.kind === 'article');
  const source = fs.readFileSync(path.join(b.pub, article.file), 'utf8');
  // One page for each group the review removed, and one with them all gone. Each keeps its own address in the head, so only the removal is a miss.
  const cuts = {
    icons: [/<link rel="(icon|apple-touch-icon)"[^>]*>/g, ['no the SVG icon', 'no the 48 pixel icon', 'no the 192 pixel icon', 'no the touch icon']],
    licence: [/<link rel="license"[^>]*>/g, ['no licence link']],
    social: [/<meta property="og:[^>]*>/g, ['no og:type tag', 'no og:site_name tag', 'no og:locale tag', 'no og:title tag', 'no og:description tag', 'no og:url tag', 'no og:image tag', 'no og:image:width tag', 'no og:image:height tag', 'no og:image:alt tag']],
    card: [/<meta name="twitter:[^>]*>/g, ['no twitter:card tag', 'no twitter:title tag', 'no twitter:description tag', 'no twitter:image tag', 'no twitter:image:alt tag']],
    feeds: [/<link rel="alternate"[^>]*>/g, ['no RSS feed link', 'no JSON feed link']],
    dates: [/<meta property="article:[^>]*>/g, ['no article:published_time tag', 'no article:modified_time tag']],
    basics: [/<meta name="(description|viewport)"[^>]*>|<link rel="canonical"[^>]*>/g, ['no description tag', 'no viewport tag', 'no canonical link', 'description missing or under 50 characters']],
  };
  for (const [name, [tags]] of Object.entries(cuts)) {
    fs.mkdirSync(path.join(b.pub, `cut-${name}`));
    fs.writeFileSync(path.join(b.pub, `cut-${name}`, 'index.html'), source.replace(tags, ''));
  }
  const server = await startServer({ dir: b.out });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
    for (const p of b.manifest.pages) {
      // The check's own wait, not a shorter one: on a busy machine the browser reports the largest paint later than 50 ms after load.
      const s = await scorePage(context, `${server.url}${p.kind === 'notfound' ? '/no-such-page/' : p.path}`);
      // An unknown address answers 404, which the browser notes in its console; that note is the answer wanted.
      const misses = pageMisses(s, { head: headOf(b, p) }).filter((m) => !(p.kind === 'notfound' && /^console: Failed to load resource: the server responded with a status of 404/.test(m)));
      assert.deepEqual(misses, [], `${p.path} as built`);
    }
    for (const [name, [, named]] of Object.entries(cuts)) {
      const s = await scorePage(context, `${server.url}/cut-${name}/`, { settle: 50 });
      const misses = pageMisses(s, { head: headOf(b, article) });
      for (const want of named) assert.ok(misses.includes(want.startsWith('no ') ? `the head has ${want}` : want), `without its ${name}, "${want}" was not named. Named: ${misses.join('; ') || 'nothing'}`);
      assert.equal(misses.length, named.length, `without its ${name}: ${misses.join('; ')}`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
});

test('in the browser, words only a program writes, Markdown as typed, empty parts and repeated ids are each named', { skip }, async () => {
  need();
  const b = await buildSite({ siteDir: minimal, outDir: tmp('leaks'), quiet: true });
  const about = b.manifest.pages.find((p) => p.path === '/about/');
  const source = fs.readFileSync(path.join(b.pub, about.file), 'utf8');
  const plant = {
    'object': [source.replace('</h1>', ' [object Object]</h1>'), /shows "\[object Object\]"/],
    'undefined-in-alt': [source.replace('</main>', '<img src="/assets/none.svg" alt="undefined" width="1" height="1"></main>'), /shows "undefined"/],
    'null': [source.replace('</main>', '<p>null</p></main>'), /shows "null"/],
    'nan': [source.replace('</main>', '<p>NaN minutes to read</p></main>'), /shows "NaN"/],
    'date': [source.replace('</main>', '<p>Updated Invalid Date</p></main>'), /shows "Invalid Date"/],
    'template': [source.replace('</main>', '<p>Hello ${name}</p></main>'), /shows "\$\{"/],
    'schema': [source.replace(/("name":\s*")[^"]*"/, '$1undefined"'), /shows "undefined"/],
    'title': [source.replace(/<title>[^<]*<\/title>/, '<title>undefined | Tidewater Bookkeeping</title>'), /shows "undefined"/],
    'markdown': [source.replace('</main>', '<p>Our **best** work, see [the list](/about/).</p></main>'), /Markdown as it was typed/],
    'empty': [source.replace('</main>', '<h2 id="empty-one"></h2><ul><li></li></ul><p><a href="/contact/"></a></p></main>'), /5 empty part\(s\): <h2>, <ul>, <li>, <p>/],
    'ids': [source.replace('</main>', '<p id="twice">One.</p><p id="twice">Two.</p></main>'), /the same id on more than one element: twice/],
  };
  for (const [name, [page]] of Object.entries(plant)) {
    assert.notEqual(page, source, `${name}: the test changed the page`);
    fs.mkdirSync(path.join(b.pub, `plant-${name}`));
    fs.writeFileSync(path.join(b.pub, `plant-${name}`, 'index.html'), page);
  }
  const server = await startServer({ dir: b.out });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
    const clean = await scorePage(context, `${server.url}/about/`, { settle: 50 });
    assert.deepEqual(pageMisses(clean, { says: about.says }), []);
    for (const [name, [, named]] of Object.entries(plant)) {
      const s = await scorePage(context, `${server.url}/plant-${name}/`, { settle: 50 });
      assert.match(pageMisses(s, { says: about.says }).join('\n'), named, name);
    }
    // The author's own use of such a word is not a leak: the build recorded that the page's texts hold it.
    const s = await scorePage(context, `${server.url}/plant-null/`, { settle: 50 });
    assert.doesNotMatch(pageMisses(s, { says: ['null'] }).join('\n'), /shows "null"/);
  } finally {
    await browser.close();
    await server.close();
  }
});

test('the files a feed reader is given are scanned for the same words', async () => {
  const { textLeaks } = await import('../check/score.js');
  const rss = '<rss><channel><item><title>Plan</title><content:encoded><![CDATA[<ul><li>[object Object]</li></ul>]]></content:encoded></item></channel></rss>';
  const feed = JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'Notes', icon: null, items: [{ id: '1', content_html: '<p>undefined</p>', summary: 'NaN' }] });
  const found = textLeaks({ 'feed.xml': rss, 'feed.json': feed, 'llms.txt': '- [About](https://s.example/about/): null' });
  assert.deepEqual(found.map((line) => line.replace(/ near .*$/, '')), ['feed.xml: "[object Object]"', 'feed.json: "undefined"', 'feed.json: "NaN"', 'llms.txt: "null"']);
  assert.match(found[0], / near "Plan \[object Object\]"$/, 'each is shown with the words around it');
  assert.deepEqual(textLeaks({ 'feed.json': JSON.stringify({ icon: null, items: [] }) }), [], 'a JSON null is a value, not a word');
  assert.deepEqual(textLeaks({ 'llms.txt': 'A contract can be null and void.' }, ['null']), []);
});

test('the check command exits 1, and says why: a link to nothing, an article without its own social image', { skip }, () => {
  need();
  const dir = copyOf(minimal, (edit, d) => {
    edit('content/pages/about.md', (t) => `${t}\nSee [our prices](/prices/).\n`);
    fs.rmSync(path.join(d, 'assets/social/counting-the-till.jpg'));
  });
  const run = check([dir, '--out', tmp('broken')]);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
  assert.match(run.stdout, /No broken internal link\s+\| MISS/);
  assert.match(run.stdout, /\/prices\/ \(answers 404; linked from \/about\/\)/);
  assert.match(run.stdout, /Every article has a social image of its own[^|]*\| MISS\s+\| missing for \/notes\/counting-the-till\//);
  // The count is of articles with a picture of their own: the shared picture is not one article's own.
  const own = run.stdout.match(/Every page names a social image, and each one loads\s+\| pass\s+\| (\d+) of (\d+) articles have one of their own/);
  assert.ok(own, 'the row that counts them');
  assert.equal(Number(own[1]), Number(own[2]) - 1);
  assert.match(run.stdout, /## Result: 2 misses/);
});

test('the check command exits 1 when a rule that says "on every page" is met on some pages only', { skip }, async () => {
  need();
  const dir = copyOf(sample, (edit) => edit('brief.json', (brief) => {
    const rule = brief.must_haves.find((m) => m.id === 'm1');
    assert.match(rule.text, /on every page/);
    rule.check = { type: 'element_present', target: 'form.lead-form' };
  }));
  const pages = String((await buildSite({ siteDir: sample, outDir: tmp('count'), quiet: true })).manifest.pages.length - 1);
  const run = check([dir, '--out', tmp('rule')]);
  assert.equal(run.status, 1, run.stdout.slice(-900) + run.stderr.slice(-600));
  assert.match(run.stdout, new RegExp(`Brief rule m1: [^|]*\\| MISS\\s+\\| "form\\.lead-form" is on (\\d+) of ${pages} pages; the rule says every page`));
  assert.match(run.stdout, /## Result: 1 miss\b/, 'the rule is the only miss');
  // The sample sets a tracking tag, so this run also plays the visitor outside Europe who reopens the panel.
  assert.match(run.stdout, /Consent gate: reopened where the tag already runs, the panel says that counting is on\s+\| pass/);
  // The sample says nothing of whom it serves and has a consent gate: campaign tags wait for the visitor's yes.
  assert.match(run.stdout, /Campaign tags: the build's record names the way that the site's settings ask for \("after_yes"\)\s+\| pass/);
  assert.match(run.stdout, /Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form\s+\| pass\s+\| landed on \/case-studies\/business-park-heating\/, sent from \/contact\/; tags \{\}; kept in the browser \{\}; cookies with a tag 0; a script reached for: nothing/);
  assert.match(run.stdout, /Campaign tags: after a yes in the consent gate, the tags of the page the visitor landed on go with the form sent later\s+\| pass\s+\| landed on \/case-studies\/business-park-heating\/, sent from \/contact\/; tags \{"utm_source":"check","utm_campaign":"landing"\}; kept before the yes \{\}, after it \["lead-campaign"\]/);
  assert.match(run.stdout, /Campaign tags: after a no, what was kept is taken away and a form carries none\s+\| pass\s+\| tags \{\}; kept while the yes stood \["lead-campaign"\], after the no \{\}/);
  assert.match(run.stdout, /Campaign tags: with scripts off none is read from the address of the page the form was sent from\s+\| pass/);
});

test('the check command exits 1 when no page of the site carries the lead form', { skip }, () => {
  need();
  const dir = copyOf(minimal, (edit, d) => {
    fs.rmSync(path.join(d, 'content/articles'), { recursive: true });
    for (const f of fs.readdirSync(path.join(d, 'content/pages'))) edit(`content/pages/${f}`, (t) => t.replace(/^template: "(contact|service|landing)"$/m, 'template: "legal"').replace(/^lead_offers?: .*\n/m, ''));
  });
  const run = check([dir, '--out', tmp('noform')]);
  assert.match(run.stdout, /Lead form: at least one page carries it\s+\| MISS\s+\| no page of this site has a lead form/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});

test('the check command exits 0 on the second site, asks no outside host, and says which answers are its own server\'s', { skip }, () => {
  need();
  const run = check([minimal, '--out', tmp('ok')]);
  assert.equal(run.status, 0, run.stdout.slice(-800) + run.stderr.slice(-600));
  assert.match(run.stdout, /## Result: pass/);
  assert.match(run.stdout, /Stand-in server: an address without its trailing slash redirects/);
  assert.match(run.stdout, /come from this check's own stand-in server, not from a real host/);
  assert.match(run.stdout, /Head tags: icons, licence, social preview and the rest\s+\| all 27, every page\s+\| 27 of 27\s+\| 27 of 27/);
  assert.match(run.stdout, /Every article has a social image of its own[^|]*\| pass/);
  assert.match(run.stdout, /The RSS feed lists the newest article first\s+\| pass/);
  // This site says nothing of whom it serves and has no consent gate: it must keep and send no campaign tag.
  assert.match(run.stdout, /Campaign tags: the build's record names the way that the site's settings ask for \("none"\)\s+\| pass/);
  assert.match(run.stdout, /Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form\s+\| pass\s+\| landed on \/about\/, sent from \/contact\/; tags \{\}; kept in the browser \{\}; cookies with a tag 0; a script reached for: nothing/);
  assert.match(run.stdout, /Campaign tags: with scripts off none is read from the address of the page the form was sent from\s+\| pass\s+\| tags \{\}/);
  assert.doesNotMatch(run.stdout, /the lead arrives with page, offers and campaign tags|after a yes in the consent gate/);
  assert.doesNotMatch(run.stdout, /Reference home page|could not be reached/);
});

test('the image script stops at a shortcut before it draws anything, and leaves the file it points at alone', { skip }, () => {
  need();
  const victim = path.join(tmp('victim'), 'keep.txt');
  fs.writeFileSync(victim, 'untouched');
  const dir = copyOf(minimal, (edit, d) => { fs.rmSync(path.join(d, 'assets/social/default.jpg')); fs.symlinkSync(victim, path.join(d, 'assets/social/default.jpg')); });
  const run = spawnSync(process.execPath, [path.join(root, 'bin', 'render-assets.js'), dir], { encoding: 'utf8', timeout: 120000 });
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched', 'the image script wrote through the link');
  assert.equal(run.status, 1, run.stdout.slice(-400) + run.stderr.slice(-400));
  assert.match(run.stdout + run.stderr, /assets\/social\/default\.jpg is a shortcut/);
});

// One test, at least, for each fault the review of the prototype found. Each of
// these failed on the reviewed code and passes with its mend. They go through
// the same doors a site does (the build, the page rules, the lead handler), so
// a mend that is taken out again is met by a failing test, not by a missing file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { buildSite, core, handleLead } from '../core/index.js';
import { checkPage } from '../core/foundation/invariants.js';
import { root, sample, minimal, tmp, built, copyOf, read, generatorCopy } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('x'), quiet: true, ...options });
const article = 'content/articles/counting-the-till.md';
const frontMatter = (lines) => (t) => t.replace(/^---\n/, `---\n${lines}\n`);
const allFiles = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));

// ---------------------------------------------------------------------------
// 1. A field that should be text, and is not, never reaches a page.
// ---------------------------------------------------------------------------

test('fault 1: a bullet with a colon in it is refused, with the file, the field and the way out', async () => {
  const dir = copyOf(minimal, (edit) => edit(article, frontMatter('in_short:\n  text: "Count the float, then the takings."\n  points:\n    - Float first: it is the same every night.\n    - "Takings second: they change."')));
  await assert.rejects(build(dir), (e) => {
    assert.match(e.message, /content\/articles\/counting-the-till\.md: front matter "in_short", "points", item 1 must be text/);
    assert.match(e.message, /put the whole line in quotes/);
    assert.doesNotMatch(e.message, /item 2/, 'the quoted line is text');
    return true;
  });
});

test('fault 1: the sample shows its bullet as words, and no built file of either site says "[object Object]"', async () => {
  const b = await built(sample);
  const page = read(b, 'insights/planning-a-retrofit-in-phases/index.html');
  assert.ok(page.includes('<li>Controls first: they cost least and save at once.</li>'), 'the bullet is on the article page');
  assert.ok(read(b, 'feed.xml').includes('Controls first: they cost least and save at once.'), 'and in the RSS feed');
  assert.ok(JSON.stringify(JSON.parse(read(b, 'feed.json'))).includes('Controls first: they cost least and save at once.'), 'and in the JSON feed');
  for (const site of [b, await built(minimal)]) {
    for (const f of allFiles(site.pub).filter((p) => /\.(html|xml|json|txt)$/.test(p))) assert.ok(!fs.readFileSync(f, 'utf8').includes('[object '), `${path.relative(site.pub, f)} holds "[object ...]"`);
  }
});

test('fault 1: every text field of every kind of content file is typed, not this one field alone', async () => {
  const cases = [
    ['an article\'s topics as names with values', article, (t) => t.replace('topics: [cash]', 'topics:\n  - cash: tills'), /counting-the-till\.md: front matter "topics", item 1 must be text/],
    ['a page title that is a list', 'content/pages/about.md', (t) => t.replace(/^title: .*$/m, 'title: [About, Tidewater]'), /about\.md: front matter "title" must be text, and is a list/],
    ['a question whose answer is a list', 'content/pages/about.md', frontMatter('faq:\n  - q: "Who does the books?"\n    a:\n      - "We do."\n      - "Every week."'), /about\.md: front matter "faq", item 1, "a" must be text, and is a list/],
    ['a home section\'s heading that is a name with a value', 'content/home.md', (t) => t.replace(/^(\s+)(headline|heading): .*$/m, '$1$2:\n$1  Books: kept'), /home\.md: front matter "sections"/],
    ['an image name that is a list', article, frontMatter('image: [img/a.jpg, img/b.jpg]'), /counting-the-till\.md: front matter "image" must be text/],
    ['a switch that is a word', 'content/pages/about.md', frontMatter('noindex: "yes"'), /about\.md: front matter "noindex"/],
    ['front matter that is not a set of names', article, (t) => t.replace(/^---\n[\s\S]*?\n---/, '---\n- just\n- a list\n---'), /counting-the-till\.md: front matter must be a list of named fields/],
    ['a line YAML cannot read at all', 'content/pages/about.md', frontMatter('lead: Short answer: we do.'), /about\.md: [^\n]*not valid YAML/],
  ];
  for (const [what, file, change, message] of cases) {
    const before = fs.readFileSync(path.join(minimal, file), 'utf8');
    assert.notEqual(change(before), before, `${what}: the test changed the file`);
    await assert.rejects(build(copyOf(minimal, (edit) => edit(file, change))), message, what);
  }
});

test('fault 1: a number stays as it was typed, and an empty field counts as left out', async () => {
  const dir = copyOf(minimal, (edit) => {
    edit(article, (t) => { const u = t.replace(/^title: .*$/m, 'title: 007').replace(/^---\n/, '---\nreviewer:\n'); assert.notEqual(u, t); return u; });
    edit('content/pages/about.md', (t) => { const u = t.replace(/^---\n/, '---\neyebrow:\nheadline: 1.50\n'); assert.notEqual(u, t); return u; });
  });
  const b = await build(dir);
  const page = read(b, 'notes/counting-the-till/index.html');
  assert.match(page, /<h1[^>]*>007<\/h1>/, 'a title of 007 is not the number 7');
  const about = read(b, 'about/index.html');
  assert.match(about, /<h1[^>]*>1\.50<\/h1>/, 'a headline of 1.50 is not the number 1.5');
  for (const p of [page, about]) assert.doesNotMatch(p.replace(/<script[\s\S]*?<\/script>/g, ''), /\bnull\b|undefined/);
});

test('fault 1, the backstop: the escaper refuses anything that is not text, wherever it comes from', async () => {
  const { esc } = await import('../core/foundation/util.js');
  assert.equal(esc('a < b & "c"'), 'a &lt; b &amp; &quot;c&quot;');
  assert.equal(esc(3), '3');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(1.5), '1.5');
  for (const bad of [{ 'Controls first': 'they cost least' }, ['a', 'b'], NaN, Infinity, true, false, 10n, new Date(0), () => 'x', Symbol('s')]) assert.throws(() => esc(bad), /not text/, String(bad?.toString?.() ?? bad));
});

test('a word only a program writes stops the build on any page; the same word in the author\'s own text does not', async () => {
  const b = await built(minimal);
  for (const page of b.pages) assert.deepEqual(checkPage(page, page.html, b.site), [], `${page.path} is clean as built`);
  const page = b.pages.find((p) => p.kind === 'article');
  for (const [word, planted] of [
    ['[object Object]', page.html.replace('</h1>', ' [object Object]</h1>')],
    ['undefined', page.html.replace(/(<img[^>]*\salt=")[^"]*"/, '$1undefined"')],
    ['undefined', page.html.replace(/(<meta name="description" content=")[^"]*"/, '$1A description that says undefined in the middle of it."')],
    ['null', page.html.replace('</main>', '<p>null</p></main>')],
    ['NaN', page.html.replace('</main>', '<p>NaN minutes to read</p></main>')],
    ['Invalid Date', page.html.replace('</main>', '<p>Updated Invalid Date</p></main>')],
    ['${', page.html.replace('</main>', '<p>Hello ${name}</p></main>')],
    ['undefined', page.html.replace(/("headline":\s*")[^"]*"/, '$1undefined"')],
  ]) {
    assert.notEqual(planted, page.html, `${word}: the test changed the page`);
    const found = checkPage(page, planted, b.site).join('\n');
    assert.ok(found.includes(`shows "${word}"`), `${word} was not named: ${found}`);
  }
  // Words that merely hold such letters are not leaks.
  assert.deepEqual(checkPage(page, page.html.replace('</main>', '<p>A nullable field, a non-null value and Nanna\'s recipe.</p></main>'), b.site), []);
  // An author may write the word itself: the page was made from a text that holds it.
  const honest = copyOf(minimal, (edit) => edit(article, (t) => `${t}\nA contract can be null and void. A spreadsheet shows NaN, and a script says undefined.\n`));
  const ok = await build(honest);
  assert.ok(read(ok, 'notes/counting-the-till/index.html').includes('null and void'));
  assert.ok(read(ok, 'feed.xml').includes('null and void'), 'and its feed is built too');
});

// ---------------------------------------------------------------------------
// 2. A site is built from the files in its folder, and from no other file.
// ---------------------------------------------------------------------------

test('fault 2: a shortcut in the assets folder is refused, and the file it points at is not published', async () => {
  const outside = path.join(tmp('outside'), 'private.svg');
  fs.writeFileSync(outside, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><!-- OUTSIDE-FILE-MARK --></svg>');
  const dir = copyOf(minimal, (edit, d) => { fs.rmSync(path.join(d, 'assets/logo.svg')); fs.symlinkSync(outside, path.join(d, 'assets/logo.svg')); });
  const out = tmp('linked');
  await assert.rejects(buildSite({ siteDir: dir, outDir: out, quiet: true }), /assets\/logo\.svg is a shortcut \(a symbolic link\)/);
  assert.ok(!allFiles(out).some((f) => fs.readFileSync(f).includes('OUTSIDE-FILE-MARK')), 'the outside file was written to the output');
});

test('fault 2: a shortcut is refused wherever it sits: a content file, a folder, the brief, an unused file', async () => {
  const elsewhere = tmp('elsewhere');
  fs.writeFileSync(path.join(elsewhere, 'secret.md'), '---\ntitle: "Another client\'s page"\ndescription: "This file belongs to another client and must never be published here."\ndate: "2026-01-01"\nupdated: "2026-01-01"\ntopics: [cash]\nauthor: "team"\n---\n\nOUTSIDE-FILE-MARK\n');
  fs.cpSync(path.join(minimal, 'brief.json'), path.join(elsewhere, 'brief.json'));
  fs.mkdirSync(path.join(elsewhere, 'folder'));
  fs.writeFileSync(path.join(elsewhere, 'folder', 'note.txt'), 'x');
  const cases = [
    ['an article that is a link', (d) => fs.symlinkSync(path.join(elsewhere, 'secret.md'), path.join(d, 'content/articles/secret.md')), /content\/articles\/secret\.md is a shortcut/],
    ['a page that is a link', (d) => fs.symlinkSync(path.join(elsewhere, 'secret.md'), path.join(d, 'content/pages/secret.md')), /content\/pages\/secret\.md is a shortcut/],
    ['a folder of content that is a link', (d) => fs.symlinkSync(path.join(elsewhere, 'folder'), path.join(d, 'content/articles/2025')), /content\/articles\/2025 is a shortcut/],
    ['the brief itself', (d) => { fs.rmSync(path.join(d, 'brief.json')); fs.symlinkSync(path.join(elsewhere, 'brief.json'), path.join(d, 'brief.json')); }, /brief\.json is a shortcut/],
    ['a link no page uses', (d) => fs.symlinkSync(path.join(elsewhere, 'folder'), path.join(d, 'assets/spare')), /assets\/spare is a shortcut/],
    ['a link to a file inside the same site', (d) => fs.symlinkSync(path.join(d, 'assets/icon.svg'), path.join(d, 'assets/icon-again.svg')), /assets\/icon-again\.svg is a shortcut/],
  ];
  for (const [what, plant, message] of cases) {
    const out = tmp('linked');
    await assert.rejects(buildSite({ siteDir: copyOf(minimal, (edit, d) => plant(d)), outDir: out, quiet: true }), message, what);
    assert.ok(!allFiles(out).some((f) => fs.readFileSync(f).includes('OUTSIDE-FILE-MARK')), `${what}: the outside file was written to the output`);
  }
  // The site folder itself may be reached through a link: where sites are kept is the operator's choice.
  const viaLink = path.join(tmp('via'), 'site');
  fs.symlinkSync(copyOf(minimal), viaLink);
  assert.equal((await build(viaLink)).manifest.pages.length, (await built(minimal)).manifest.pages.length);
});

test('fault 2: a pipe in the folder is refused too, and does not hang the build', { skip: process.platform === 'win32' ? 'no named pipes in a folder on Windows' : false }, async (t) => {
  const dir = copyOf(minimal);
  const made = spawnSync('mkfifo', [path.join(dir, 'content/pages/pipe.md')]);
  if (made.status !== 0) return t.skip('this machine has no mkfifo to make a pipe with');
  const child = spawnSync(process.execPath, [path.join(root, 'bin', 'build.js'), dir, '--out', tmp('pipe')], { encoding: 'utf8', timeout: 20000 });
  assert.equal(child.status, 1, `the build did not stop: ${child.signal || child.stdout}`);
  assert.match(child.stdout + child.stderr, /content\/pages\/pipe\.md is not a plain file/);
});

test('fault 2: the helper that writes into a site folder never writes through a shortcut', async () => {
  const { siteRoot, writeInside, readInside } = await import('../core/foundation/files.js');
  const victim = path.join(tmp('victim'), 'keep.txt');
  fs.writeFileSync(victim, 'untouched');
  const dir = copyOf(minimal, (edit, d) => fs.symlinkSync(victim, path.join(d, 'assets/social/linked.jpg')));
  const site = siteRoot(dir);
  assert.throws(() => writeInside(site, 'assets/social/linked.jpg', 'overwritten'), /shortcut/);
  assert.throws(() => readInside(site, 'assets/social/linked.jpg'), /shortcut/);
  assert.throws(() => writeInside(site, '../outside.txt', 'x'), /not inside the site's folder/);
  assert.throws(() => readInside(site, '/etc/hostname'), /not inside the site's folder/);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched');
  writeInside(site, 'assets/social/new.jpg', 'fine');
  assert.equal(readInside(site, 'assets/social/new.jpg', 'utf8'), 'fine');
});

// ---------------------------------------------------------------------------
// 3. Every head tag, on every page.
// ---------------------------------------------------------------------------

// Each tag the head builder writes, how to take it out of a page, and how the miss is named.
const HEAD_TAGS = [
  ['character set', /<meta charset="[^"]*">/, 'no character set'],
  ['viewport', /<meta name="viewport"[^>]*>/, 'no viewport tag'],
  ['SVG icon', /<link rel="icon"[^>]*type="image\/svg\+xml"[^>]*>/, 'no the SVG icon'],
  ['48 pixel icon', /<link rel="icon"[^>]*sizes="48x48"[^>]*>/, 'no the 48 pixel icon'],
  ['192 pixel icon', /<link rel="icon"[^>]*sizes="192x192"[^>]*>/, 'no the 192 pixel icon'],
  ['touch icon', /<link rel="apple-touch-icon"[^>]*>/, 'no the touch icon'],
  ['title', /<title>[\s\S]*?<\/title>/, 'no title'],
  ['description', /<meta name="description"[^>]*>/, 'no description tag'],
  ['canonical address', /<link rel="canonical"[^>]*>/, 'no canonical link'],
  ['RSS feed link', /<link rel="alternate" type="application\/rss\+xml"[^>]*>/, 'no RSS feed link'],
  ['JSON feed link', /<link rel="alternate" type="application\/feed\+json"[^>]*>/, 'no JSON feed link'],
  ['licence link', /<link rel="license"[^>]*>/, 'no licence link'],
  ['generator', /<meta name="generator"[^>]*>/, 'no generator tag'],
  ...['og:type', 'og:site_name', 'og:locale', 'og:title', 'og:description', 'og:url', 'og:image', 'og:image:width', 'og:image:height', 'og:image:alt']
    .map((p) => [p, new RegExp(`<meta property="${p}"[^>]*>`), `no ${p} tag`]),
  ...['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image', 'twitter:image:alt']
    .map((n) => [n, new RegExp(`<meta name="${n}"[^>]*>`), `no ${n} tag`]),
];
const ARTICLE_TAGS = ['article:published_time', 'article:modified_time'].map((p) => [p, new RegExp(`<meta property="${p}"[^>]*>`), `no ${p} tag`]);

test('fault 3: take any one head tag out of any page, and the page rules name it', async () => {
  let tried = 0;
  for (const b of [await built(sample), await built(minimal)]) {
    for (const page of b.pages) {
      const tags = [...HEAD_TAGS, ...(page.kind === 'article' ? ARTICLE_TAGS : [])].filter(([what]) => !(page.kind === 'notfound' && /canonical|og:url/.test(what)));
      for (const [what, tag, named] of tags) {
        const without = page.html.replace(tag, '');
        assert.notEqual(without, page.html, `${page.path} was built without its ${what}`);
        const found = checkPage(page, without, b.site).join('\n');
        assert.ok(found.includes(`${page.path}: the head has ${named}`), `${page.path} without its ${what}: not named. Found: ${found || 'nothing'}`);
        tried += 1;
      }
    }
  }
  assert.ok(tried > 35 * 27, `${tried} removals tried`);
});

test('fault 3: the review\'s own trial, icons, licence link and every social tag removed at once, fails on all pages', async () => {
  const b = await built(sample);
  for (const page of b.pages) {
    const stripped = page.html.replace(/<link rel="(icon|apple-touch-icon|license)"[^>]*>/g, '').replace(/<meta (property="og:|name="twitter:)[^>]*>/g, '');
    const found = checkPage(page, stripped, b.site);
    assert.ok(found.length >= 18, `${page.path}: ${found.length} misses named`);
  }
});

test('fault 3: a head tag that is there but wrong is named too', async () => {
  const b = await built(minimal);
  const page = b.pages.find((p) => p.path === '/about/');
  const wrong = [
    [(h) => h.replace(/(<link rel="canonical" href=")[^"]*/, '$1https://tidewater.example/'), /canonical address is "https:\/\/tidewater\.example\/", and should be "https:\/\/tidewater\.example\/about\/"/],
    [(h) => h.replace(/(<meta property="og:image" content=")[^"]*/, '$1https://images.example/card.jpg'), /og:image is not on the site itself/],
    [(h) => h.replace(/(<meta property="og:image" content=")[^"]*/, '$1/assets/social/card.jpg'), /og:image is not a full https address/],
    [(h) => h.replace(/(<meta name="twitter:card" content=")[^"]*/, '$1summary'), /twitter:card is "summary"/],
    [(h) => h.replace(/(<meta property="og:title" content=")[^"]*/, '$1'), /the og:title tag is empty/],
    [(h) => h.replace(/(<link rel="icon" href=")[^"]*(" sizes="48x48")/, '$1https://cdn.example/icon.png$2'), /the 48 pixel icon is not one of the site's own files/],
    [(h) => h.replace(/(<link rel="license"[^>]*>)/, '$1$1'), /the head has 2 of licence link/],
    [(h) => h.replace(/(<meta property="og:image:width" content=")[^"]*/, '$1wide'), /og:image:width is "wide"/],
    [(h) => h.replace(/(<meta property="og:site_name" content=")[^"]*/, '$1Somebody Else'), /og:site_name is "Somebody Else"/],
    [(h) => h.replace('<meta charset="utf-8">', '<meta charset="latin1">'), /the character set is "latin1", not utf-8/],
    [(h) => h.replace(/(<meta property="og:type" content=")[^"]*/, '$1article'), /og:type is "article", and should be "website"/],
    [(h) => h.replace(/(<meta property="og:url" content=")[^"]*/, '$1https://tidewater.example/'), /og:url is "https:\/\/tidewater\.example\/"/],
    [(h) => h.replace(/(<link rel="alternate" type="application\/rss\+xml"[^>]*href=")[^"]*/, '$1https://elsewhere.example/feed.xml'), /the address of RSS feed link is "https:\/\/elsewhere\.example\/feed\.xml"/],
    [(h) => h.replace(/(<link rel="license" href=")[^"]*/, '$1https://elsewhere.example/licence/'), /the licence address is "https:\/\/elsewhere\.example\/licence\/"/],
    [(h) => h.replace(/(<meta name="generator" content=")[^"]*/, '$1some other tool'), /the generator tag does not name the core's version/],
    [(h) => h.replace(/(<meta name="viewport" content=")[^"]*/, '$1width=1024'), /the viewport tag does not follow the width of the screen/],
    [(h) => h.replace(/<style>[\s\S]*?<\/style>/, ''), /the head has no styles/],
  ];
  for (const [change, message] of wrong) {
    const changed = change(page.html);
    assert.notEqual(changed, page.html);
    assert.match(checkPage(page, changed, b.site).join('\n'), message);
  }
  const post = b.pages.find((p) => p.kind === 'article');
  assert.match(checkPage(post, post.html.replace(/(<meta property="article:published_time" content=")[^"]*/, '$118 September'), b.site).join('\n'), /article:published_time is "18 September", not a full date and time/);
  // The page shown for an unknown address has no address of its own, and must name none.
  const lost = b.pages.find((p) => p.kind === 'notfound');
  assert.match(checkPage(lost, lost.html.replace('</title>', '</title><link rel="canonical" href="https://tidewater.example/404.html">'), b.site).join('\n'), /a page with no address of its own names a canonical address/);
  assert.match(checkPage(lost, lost.html.replace('</title>', '</title><meta property="og:url" content="https://tidewater.example/404.html">'), b.site).join('\n'), /a page with no address of its own names an og:url/);
});

test('a site with a tracking tag has the privacy-choices control on every page, and its removal is named', async () => {
  const b = await built(sample);
  for (const page of b.pages) {
    const without = page.html.replace(/<button\b[^>]*\sdata-privacy-choices[^>]*>[\s\S]*?<\/button>/, '');
    assert.notEqual(without, page.html, `${page.path} has no control`);
    assert.match(checkPage(page, without, b.site).join('\n'), /has no privacy-choices control, though the site sets a tracking tag/);
  }
});

test('markup a browser would mend on its own is refused: a block inside a paragraph, an empty part', async () => {
  const b = await built(sample);
  for (const p of b.manifest.pages) assert.doesNotMatch(read(b, p.file), /<p>\s*<figure|<p>\s*<\/p>/, `${p.file} holds a paragraph a browser would split`);
  const { renderMarkdown } = await import('../core/foundation/markdown.js');
  const img = (src, o) => `<img src="/assets/${src}" alt="${o.alt}" width="4" height="3">`;
  assert.equal(renderMarkdown('![A plan](img/plan.jpg)', { img }).html, '<figure class="figure"><img src="/assets/img/plan.jpg" alt="A plan" width="4" height="3"></figure>');
  const mixed = renderMarkdown('Before. ![A plan](img/plan.jpg) After.', { img }).html;
  assert.match(mixed, /^<p>Before\.<\/p>\n<figure class="figure">.*<\/figure>\n<p>After\.<\/p>$/);
  assert.match(renderMarkdown('[![A plan](img/plan.jpg)](/contact/)', { img }).html, /^<div class="figure-row"><a href="\/contact\/"><figure class="figure">.*<\/figure><\/a><\/div>$/, 'a linked picture stays whole');
  const page = b.pages.find((p) => p.path === '/about/');
  assert.match(checkPage(page, page.html.replace('</main>', '<p><figure class="figure"></figure></p></main>'), b.site).join('\n'), /has a paragraph that holds a <figure>/);
  assert.match(checkPage(page, page.html.replace('</main>', '<h2 id="x"></h2></main>'), b.site).join('\n'), /has an empty <h2>/);
});

// ---------------------------------------------------------------------------
// The smaller findings.
// ---------------------------------------------------------------------------

test('the output folder is emptied only if a build made it', async () => {
  const mine = tmp('mine');
  fs.writeFileSync(path.join(mine, 'notes.txt'), 'my own file');
  fs.mkdirSync(path.join(mine, 'photos'));
  fs.writeFileSync(path.join(mine, 'photos', 'one.jpg'), 'my own photo');
  await assert.rejects(buildSite({ siteDir: minimal, outDir: mine, quiet: true }), /holds files that no build wrote \(notes\.txt, photos\)/);
  assert.equal(fs.readFileSync(path.join(mine, 'notes.txt'), 'utf8'), 'my own file');
  assert.equal(fs.readFileSync(path.join(mine, 'photos', 'one.jpg'), 'utf8'), 'my own photo');

  // A folder a build made is its own to empty: a second build replaces the first, stale files and all.
  const out = tmp('again');
  await buildSite({ siteDir: minimal, outDir: out, quiet: true });
  fs.writeFileSync(path.join(out, 'public', 'stale.html'), 'from an older build');
  await buildSite({ siteDir: minimal, outDir: out, quiet: true });
  assert.ok(!fs.existsSync(path.join(out, 'public', 'stale.html')));
  assert.ok(fs.existsSync(path.join(out, 'public', 'index.html')));

  // Places a build must never empty, marker or not.
  const dir = copyOf(minimal);
  await assert.rejects(buildSite({ siteDir: dir, outDir: dir, quiet: true }), /is, or holds, the site folder/);
  await assert.rejects(buildSite({ siteDir: dir, outDir: path.dirname(dir), quiet: true }), /is, or holds, the site folder/);
  await assert.rejects(buildSite({ siteDir: dir, outDir: path.join(dir, 'assets', 'out'), quiet: true }), /is inside the site folder/);
  await assert.rejects(buildSite({ siteDir: dir, outDir: path.join(dir, 'site.json'), quiet: true }), /is a file, not a folder/);
  const link = path.join(tmp('link'), 'out');
  fs.symlinkSync(mine, link);
  await assert.rejects(buildSite({ siteDir: dir, outDir: link, quiet: true }), /is a shortcut/);
  assert.ok(fs.existsSync(path.join(dir, 'brief.json')) && fs.existsSync(path.join(mine, 'notes.txt')));
});

test('no command of this repository reaches an outside host unless it is told to', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const [name, script] of Object.entries(pkg.scripts)) {
    assert.doesNotMatch(script, /https?:\/\/|--reference/, `npm run ${name} names an outside address`);
  }
  // The one option that does is refused unless it is a full https address.
  for (const bad of ['larkfield.example', 'http://larkfield.example/', 'file:///etc/hostname', '']) {
    const run = spawnSync(process.execPath, [path.join(root, 'bin', 'check.js'), minimal, '--reference', bad], { encoding: 'utf8', timeout: 20000 });
    assert.equal(run.status, 2, `--reference "${bad}" was taken`);
    assert.match(run.stderr, /--reference takes one full https address/);
  }
});

test('an image name is read as a name, never as a pattern: the build ends, and says why', () => {
  const dir = copyOf(minimal, (edit, d) => {
    fs.mkdirSync(path.join(d, 'assets/img'), { recursive: true });
    fs.copyFileSync(path.join(d, 'assets/logo.svg'), path.join(d, 'assets/img', 'photo.(a+)+b'));
    fs.writeFileSync(path.join(d, 'assets/img', `photo-1w.${'a'.repeat(40)}c`), 'x');
    edit('content/pages/about.md', (t) => `${t}\n![A photo](<img/photo.(a+)+b>)\n`);
  });
  const child = spawnSync(process.execPath, [path.join(root, 'bin', 'build.js'), dir, '--out', tmp('hang')], { encoding: 'utf8', timeout: 15000 });
  assert.equal(child.signal, null, 'the build had to be stopped after 15 seconds');
  assert.equal(child.status, 1);
  assert.match(child.stdout + child.stderr, /photo\.\(a\+\)\+b/);
});

test('an image with smaller copies beside it still finds them, by name', async () => {
  const b = await built(sample);
  assert.match(read(b, 'about/index.html'), /srcset="\/assets\/img\/site-survey-640w\.[0-9a-f]{8}\.jpg 640w, \/assets\/img\/site-survey-1280w\.[0-9a-f]{8}\.jpg 1280w"/);
});

test('a tracking tag or a form address cannot add a rule to the security header', async () => {
  const hosts = [
    'https://x.example;frame-ancestors https://*/count.js', 'https://*/count.js', 'https://x.example https://*/count.js', 'https://x.example\'/count.js',
    'https://x.example,y.example/count.js', 'https://x.example;/count.js', 'https://user@x.example/count.js', 'https://x.example/count.js; report-uri https://y.example/',
    'https://x.example/a b.js', 'https://x.example/count.js\nX-Injected: 1',
  ];
  for (const src of hosts) {
    const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.analytics.tags[0].src = src; }));
    await assert.rejects(build(dir), /site\.json\/analytics\/tags\/0\/src/, src);
  }
  for (const action of ['https://x.example;frame-ancestors https://*/lead', 'https://*/lead', 'https://x.example /lead']) {
    const dir = copyOf(minimal, (edit) => edit('site.json', (s) => { s.forms.action = action; }));
    await assert.rejects(build(dir), /site\.json\/forms\/action/, action);
  }
  // What a good site gets: each rule once, its own tag host and no other, framing by nobody.
  const b = await built(sample);
  const csp = /^\s*Content-Security-Policy: (.*)$/m.exec(read(b, '_headers'))[1];
  const names = csp.split(';').map((r) => r.trim().split(/\s+/)[0]).filter(Boolean);
  assert.equal(new Set(names).size, names.length, `a rule is stated twice: ${names.join(', ')}`);
  assert.match(csp, /(^|; )frame-ancestors 'none'(;|$)/);
  assert.doesNotMatch(csp, /\*/);
  const { sourceFor, headersFile } = await import('../core/foundation/outputs/headers.js');
  // The settings format refuses those first. The header writer refuses them too, on its own, should the format ever be loosened.
  assert.throws(() => headersFile(b.site, { formAction: '/api/lead', tags: [{ id: 'counter', src: 'https://x.example;frame-ancestors https://*/count.js' }] }), /The tracking tag "counter"[\s\S]*not a plain host name/);
  assert.throws(() => headersFile(b.site, { formAction: 'https://*/lead', tags: [] }), /The form address[\s\S]*not a plain host name/);
  assert.throws(() => headersFile(b.site, { formAction: '/api/lead', tags: [], styleHashes: ["x'; script-src *"] }), /style hash/);
  assert.equal(sourceFor('https://analytics.example/count.js', 'a tag'), 'https://analytics.example');
  assert.equal(sourceFor('/api/lead', 'the form'), null);
  for (const bad of ['https://x.example;frame-ancestors', 'https://*', 'https://x.example y.example', 'http://x.example/t.js', 'x.example']) assert.throws(() => sourceFor(bad, 'a tag'), /a tag/, bad);
});

test('a rule that says "on every page" is met on every page, not on one', async () => {
  const { countVerdict, everyPage } = await import('../core/foundation/rules.js');
  const all = { text: 'A way to book a call on every page', check: { type: 'element_present', target: 'a.btn' } };
  const some = { text: 'Show the prices', check: { type: 'element_present', target: '.price' } };
  const none = { text: 'No pop-ups', check: { type: 'element_absent', target: 'dialog[open]' } };
  assert.equal(everyPage(all), true);
  for (const words of ['on each page', 'on all pages', 'Everywhere on the site', 'site-wide', 'throughout the site']) assert.equal(everyPage({ text: words }), true, words);
  for (const words of ['Show the prices', 'On the home page', 'A page for every service']) assert.equal(everyPage({ text: words }), false, words);
  assert.equal(countVerdict(all, 22, 22).result, 'pass');
  assert.equal(countVerdict(all, 21, 22).result, 'fail');
  assert.equal(countVerdict(all, 1, 22).result, 'fail');
  assert.equal(countVerdict(some, 1, 22).result, 'pass');
  assert.equal(countVerdict(some, 0, 22).result, 'fail');
  assert.equal(countVerdict(none, 0, 22).result, 'pass');
  assert.equal(countVerdict(none, 1, 22).result, 'fail');
  assert.equal(countVerdict(all, 0, 0).result, 'fail', 'no page at all meets nothing');
  // The build applies the same reading to rules about words.
  const dir = copyOf(minimal, (edit) => edit('brief.json', (brief) => {
    brief.must_haves.push({ id: 'm-every', text: 'Say "independent kitchens" on every page', by: brief.must_haves[0].by, kind: brief.must_haves[0].kind, non_negotiable: true, check: { type: 'text_present', target: 'independent kitchens' } });
  }));
  await assert.rejects(build(dir), /\(m-every\) does not hold: "independent kitchens" is on 1 of \d+ pages; the rule says every page/);
});

test('the JSON feed gives full addresses for its icons', async () => {
  for (const b of [await built(sample), await built(minimal)]) {
    const feed = JSON.parse(read(b, 'feed.json'));
    for (const key of ['icon', 'favicon', 'home_page_url', 'feed_url']) assert.ok(feed[key]?.startsWith(`${b.site.origin}/`), `${key} is ${feed[key]}`);
    assert.ok(fs.existsSync(path.join(b.pub, new URL(feed.icon).pathname)), 'the icon is a file of the site');
  }
});

test('the consent panel says what is true: counting is on where the tag has already loaded', async () => {
  const { panelText } = await import('../core/foundation/consent/gate.js');
  const { S } = await import('../core/foundation/strings.js');
  const words = { text: S.consentText, textOn: S.consentTextOn };
  assert.ok(words.text && words.textOn && words.text !== words.textOn);
  assert.equal(panelText({ loaded: false, words }), words.text);
  assert.equal(panelText({ loaded: true, words }), words.textOn);
  assert.doesNotMatch(words.textOn, /nothing is loaded/i);
  // The words reach the page's settings, and the script that shows them uses the same function.
  const b = await built(sample);
  const script = fs.readFileSync(allFiles(path.join(b.pub, 'assets')).find((f) => /consent\.[0-9a-f]+\.js$/.test(f)), 'utf8');
  assert.ok(script.includes('function panelText'), 'the served script holds the function');
  for (const p of b.manifest.pages) {
    const config = JSON.parse(/<script type="application\/json" id="consent-config">([\s\S]*?)<\/script>/.exec(read(b, p.file))?.[1] ?? '{}');
    // On the sample a yes is also the yes for campaign tags, and both texts end by saying so.
    assert.equal(config.words?.textOn, `${S.consentTextOn} ${S.consentCampaign}`, `${p.file} does not carry the words for a tag that is already on`);
    assert.equal(config.words?.text, `${S.consentText} ${S.consentCampaign}`);
  }
});

test('an article shows the day it was published and, when it changed, the day it was updated', async () => {
  const b = await built(sample);
  const changed = read(b, 'insights/planning-a-retrofit-in-phases/index.html');
  assert.match(changed, /Published <time datetime="2026-11-17T00:00:00Z">17 November 2026<\/time>/);
  assert.match(changed, /Updated <time datetime="2026-11-28T00:00:00Z">28 November 2026<\/time>/);
  const same = read(b, 'insights/what-an-energy-audit-covers/index.html');
  assert.match(same, /Published <time datetime="2026-09-08T00:00:00Z">/);
  assert.doesNotMatch(same, /Updated <time/);
  const backwards = copyOf(minimal, (edit) => edit(article, (t) => t.replace('updated: "2026-10-02"', 'updated: "2026-01-02"')));
  await assert.rejects(build(backwards), /counting-the-till\.md: "updated" is earlier than "date"/);
});

test('the trap field has a name no browser fills in, and a real visitor whose browser adds a web address is kept', async () => {
  const calls = [];
  const env = { LEAD_STORE_URL: 'https://store.example/leads', LEAD_STORE_TOKEN: 'test-token-not-a-secret' };
  const post = (body) => handleLead(new Request('https://site.example/api/lead', { method: 'POST', headers: { origin: 'https://site.example', 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, { fetch: async (url, init) => { calls.push(JSON.parse(init.body)); return new Response('{}'); }, log: () => {} });
  const res = await post({ name: 'Ada Reader', email: 'ada@example.org', page: '/contact/', elapsed_ms: 4000, website: 'https://ada.example' });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1, 'the lead of a visitor whose browser filled in "website" was dropped');
  const { TRAP_FIELD } = await import('../core/foundation/forms/names.js');
  assert.doesNotMatch(TRAP_FIELD, /web|url|site|mail|name|phone|tel|address|company|org|city|zip|post|country|user|pass/i);
  const b = await built(minimal);
  const contact = read(b, 'contact/index.html');
  assert.match(contact, new RegExp(`<input[^>]*name="${TRAP_FIELD}"[^>]*autocomplete="off"`));
  assert.doesNotMatch(contact, /name="(website|url|homepage)"/);
  assert.match(contact, new RegExp(`<label for="[^"]*${TRAP_FIELD}[^"]*">Leave this field empty</label>`), 'the trap\'s label tells a person who meets it what to do');
  await post({ name: 'Bot', email: 'bot@example.org', page: '/contact/', elapsed_ms: 4000, [TRAP_FIELD]: 'x' });
  assert.equal(calls.length, 1, 'a filled trap is still not kept');
});

test('strict transport security covers the site\'s own host; subdomains only when the site says so', async () => {
  const hsts = (b) => /^\s*Strict-Transport-Security: (.*)$/m.exec(read(b, '_headers'))[1];
  assert.equal(hsts(await built(minimal)), 'max-age=31536000');
  assert.equal(hsts(await built(sample)), 'max-age=31536000');
  const dir = copyOf(minimal, (edit) => edit('site.json', (s) => { s.security = { hsts_include_subdomains: true }; }));
  assert.equal(hsts(await build(dir)), 'max-age=31536000; includeSubDomains');
});

test('a lead that could not be delivered is logged, without the visitor\'s details', async () => {
  const env = { LEAD_STORE_URL: 'https://store.example/leads', LEAD_STORE_TOKEN: 'test-token-not-a-secret' };
  const request = () => new Request('https://site.example/api/lead', { method: 'POST', headers: { origin: 'https://site.example', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada Reader', email: 'ada@example.org', message: 'Call me', page: '/contact/', elapsed_ms: 4000 }) });
  for (const [what, fetch] of [['the store answers 500', async () => new Response('no', { status: 500 })], ['the store cannot be reached', async () => { throw new Error('connect refused'); }]]) {
    const lines = [];
    await handleLead(request(), env, { fetch, log: (m) => lines.push(String(m)) });
    assert.equal(lines.length, 1, what);
    assert.match(lines[0], /^lead not delivered: .*\(lead [^,]+, page \/contact\/, site site\.example\)$/, what);
    assert.doesNotMatch(lines[0], /ada@example\.org|Ada Reader|Call me|test-token/, 'the log holds the visitor\'s details or the token');
  }
  const unset = [];
  await handleLead(request(), {}, { fetch: async () => new Response('{}'), log: (m) => unset.push(String(m)) });
  assert.match(unset.join('\n'), /lead not kept: no lead store is set/);
  const fine = [];
  await handleLead(request(), env, { fetch: async () => new Response('{}'), log: (m) => fine.push(String(m)) });
  assert.deepEqual(fine, [], 'a delivered lead logs nothing');
});

test('an article missing its own social image is said at build and recorded, so the check can fail on it', async () => {
  const withImage = await built(minimal);
  assert.equal(withImage.manifest.pages.find((p) => p.kind === 'article').social_image, 'own');
  assert.deepEqual(withImage.warnings.filter((w) => /social image/.test(w)), []);
  const dir = copyOf(minimal, (edit, d) => fs.rmSync(path.join(d, 'assets/social/counting-the-till.jpg')));
  const b = await build(dir);
  assert.equal(b.manifest.pages.find((p) => p.kind === 'article').social_image, 'shared');
  assert.match(b.warnings.join('\n'), /counting-the-till\.md has no social image of its own/);
});

test('honest text that looks like markup builds, and stays text', async () => {
  const dir = copyOf(minimal, (edit) => edit(article, (t) => `${t}\nAn old page might hold <img src=x onerror=alert(1)> or <a href=javascript:alert(1)>, typed just like that.\n\nIn code: \`<img src=x>\` and \`<a href=/x>\`.\n`));
  const b = await build(dir);
  const page = read(b, 'notes/counting-the-till/index.html');
  assert.ok(page.includes('&lt;img src=x onerror=alert(1)&gt;') && page.includes('<code>&lt;img src=x&gt;</code>'));
  // A real tag with a bare address or a handler is still refused.
  const about = b.pages.find((p) => p.path === '/about/');
  assert.match(checkPage(about, about.html.replace('</main>', '<a href=/contact/>Contact</a></main>'), b.site).join('\n'), /has an address without quotes/);
  assert.match(checkPage(about, about.html.replace('</main>', '<p onclick="x()">Hello there</p></main>'), b.site).join('\n'), /has an inline event handler/);
});

test('an address a browser would read as another host is never written as the site\'s own', async () => {
  // In an article's text the link is dropped and its words kept.
  const dir = copyOf(minimal, (edit) => edit(article, (t) => `${t}\nSee [our partner](/\\evil.example/) and [another](//evil.example/x).\n`));
  const page = read(await build(dir), 'notes/counting-the-till/index.html');
  assert.ok(page.includes('our partner') && page.includes('another'));
  assert.doesNotMatch(page, /evil\.example/);
  // In a page that is handed to the rules as built, it is refused.
  const b = await built(minimal);
  const about = b.pages.find((p) => p.path === '/about/');
  assert.match(checkPage(about, about.html.replace('</main>', '<a href="/\\evil.example/">x</a></main>'), b.site).join('\n'), /has the address href="\/\\evil\.example\/", which is not allowed there/);
  const { ownAddress } = await import('../core/foundation/invariants.js');
  for (const good of ['/', '/contact/', '/a/b/#part', '#main', '?page=2', '']) assert.equal(ownAddress(good), true, good);
  for (const bad of ['/\\evil.example/', '//evil.example/', '/\t/evil.example/', '\\\\evil.example', '/a\\b', 'https://evil.example/', '/a\nb']) assert.equal(ownAddress(bad), false, JSON.stringify(bad));
});

test('a build records which core built it: the version, and a digest of the core\'s own files', async () => {
  const { coreDigest } = await import('../core/index.js');
  assert.match(String(coreDigest), /^[0-9a-f]{12}$/);
  for (const siteDir of [sample, minimal]) {
    const b = await built(siteDir);
    assert.equal(JSON.parse(fs.readFileSync(path.join(b.out, 'build.json'), 'utf8')).core.digest, coreDigest);
  }
  // The version is typed once, in the core's package file. The changelog's newest entry and the lock file must agree with it.
  const newest = /^## (\d+\.\d+\.\d+)/m.exec(fs.readFileSync(path.join(root, 'core', 'CHANGELOG.md'), 'utf8'))?.[1];
  assert.equal(newest, core.version, 'the changelog\'s newest entry is not the core\'s version');
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages.core.version, core.version, 'the lock file names another core version');
  // Two cores with one version number are told apart: change one line of a copy, and its digest differs.
  const same = await import(pathToFileURL(path.join(generatorCopy(), 'core', 'index.js')).href);
  assert.equal(same.coreDigest, coreDigest, 'a copy of the same core has the same digest');
  const other = await import(pathToFileURL(path.join(generatorCopy((edit) => edit('core/foundation/strings.js', (t) => `${t}\n// one more line\n`)), 'core', 'index.js')).href);
  assert.equal(other.core.version, core.version);
  assert.notEqual(other.coreDigest, coreDigest, 'a changed core has the same digest');
});

test('the browser the check needs is declared, and its tests fail where it is missing unless they are left out by name', (t) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.peerDependencies?.playwright, 'package.json does not declare Playwright');
  const clean = { ...process.env, NODE_PATH: '' };
  delete clean.NODE_TEST_CONTEXT; // the inner run reports for itself
  const run = (env) => spawnSync(process.execPath, ['--test', path.join(root, 'test', 'check.test.js')], { encoding: 'utf8', timeout: 60000, env: { ...clean, ...env } });
  const hidden = spawnSync(process.execPath, ['-e', 'try { require("playwright"); console.log("found") } catch { console.log("hidden") }'], { encoding: 'utf8', cwd: root, env: { ...process.env, NODE_PATH: '' } });
  if (hidden.stdout.trim() !== 'hidden') return t.skip('Playwright is installed inside this folder, so it cannot be hidden to try what happens without it');
  const missing = run({ SKIP_BROWSER_TESTS: '' });
  assert.equal(missing.status, 1, 'without Playwright the browser tests did not fail');
  assert.match(missing.stdout, /Playwright is not installed/);
  const leftOut = run({ SKIP_BROWSER_TESTS: '1' });
  assert.equal(leftOut.status, 0, leftOut.stdout.slice(-400));
  assert.match(leftOut.stdout, /left out on purpose \(SKIP_BROWSER_TESTS=1\)/);
  assert.match(leftOut.stdout, /# fail 0\b/);
  assert.doesNotMatch(leftOut.stdout, /# skipped 0\b/);
});

// ---------------------------------------------------------------------------
// End to end, with a core that is broken on purpose. Each is a copy in a temporary folder.
// ---------------------------------------------------------------------------

const run = (dir, args, options = {}) => spawnSync(process.execPath, [path.join(dir, 'bin', 'build.js'), ...args], { encoding: 'utf8', timeout: 60000, ...options });

test('a core whose head builder stops writing a tag cannot build a site: every page is named', async () => {
  const pages = (await built(minimal)).manifest.pages.length;
  const cuts = [
    [/<link rel="license" href="\$\{site\.urls\.licence\}">\n/, /: the head has no licence link/g],
    [/<link rel="apple-touch-icon"[^\n]*\n/, /: the head has no the touch icon/g],
    [/\$\{prop\('og:image:width', img\.width\)\}\n/, /: the head has no og:image:width tag/g],
    [/\$\{meta\('twitter:card', 'summary_large_image'\)\}\n/, /: the head has no twitter:card tag/g],
  ];
  for (const [line, named] of cuts) {
    const broken = generatorCopy((edit) => edit('core/foundation/head.js', (t) => t.replace(line, '')));
    const out = tmp('nohead');
    const result = run(broken, [minimal, '--out', out]);
    assert.equal(result.status, 1, `a core without ${line} built the site`);
    assert.equal((result.stderr + result.stdout).match(named)?.length, pages, `${named}: not named on every page`);
    assert.ok(!fs.existsSync(path.join(out, 'public', 'index.html')), 'nothing is written when the build stops');
  }
});

test('a core that writes "[object Object]" into a feed, the sitemap or the crawler file cannot build a site', () => {
  const breaks = [
    ['core/foundation/outputs/rss.js', (t) => t.replace('<item>', '<item><category>${{}}</category>'), /feed\.xml[^\n]*"\[object Object\]"/],
    ['core/foundation/outputs/jsonfeed.js', (t) => t.replace(/title: /, 'summary: String(undefined), title: '), /feed\.json[^\n]*"undefined"/],
  ];
  for (const [file, change, named] of breaks) {
    const broken = generatorCopy((edit) => edit(file, change));
    const result = run(broken, [minimal, '--out', tmp('leakyfeed')]);
    assert.equal(result.status, 1, `${file}: a leaking core built the site. ${result.stdout.slice(-300)}`);
    assert.match(result.stderr + result.stdout, named);
  }
});

test('a build never empties the folder it runs in, the generator\'s own folder or the home folder, even one a build marked', async () => {
  const MARKER = (await import('../core/index.js')).MARKER ?? '.ai-website-build'; // the name is said here too, so the test runs against a core without the guard
  const marked = (name) => { const d = tmp(name); fs.writeFileSync(path.join(d, MARKER), ''); fs.writeFileSync(path.join(d, 'keep.txt'), 'kept'); return d; };
  const site = copyOf(minimal);
  // Each folder here is a temporary one, so a guard that failed would empty nothing that matters.
  const here = marked('cwd');
  const inCwd = run(root, [site, '--out', here], { cwd: here });
  assert.match(inCwd.stderr + inCwd.stdout, /is, or holds, the folder this command runs in/);
  const home = marked('home');
  const inHome = run(root, [site, '--out', home], { env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.match(inHome.stderr + inHome.stdout, /is, or holds, your home folder/);
  const generator = generatorCopy();
  fs.writeFileSync(path.join(generator, MARKER), '');
  const inGenerator = run(generator, [site, '--out', generator]);
  assert.match(inGenerator.stderr + inGenerator.stdout, /is, or holds, the generator/);
  for (const result of [inCwd, inHome, inGenerator]) assert.equal(result.status, 1);
  assert.equal(fs.readFileSync(path.join(here, 'keep.txt'), 'utf8'), 'kept');
  assert.equal(fs.readFileSync(path.join(home, 'keep.txt'), 'utf8'), 'kept');
  assert.ok(fs.existsSync(path.join(generator, 'core', 'index.js')));
});

test('messages for a writer: Markdown typed into a plain field is noted, and a missing image names the page and no other project', async () => {
  const typed = await build(copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => t.replace(/^title: .*$/m, 'title: "About **Tidewater**"'))));
  assert.match(typed.warnings.join('\n'), /\/about\/ shows Markdown as it was typed \(\*\*Tidewater\*\*\): that field takes plain text/);
  assert.deepEqual((await built(minimal)).warnings.filter((w) => /Markdown/.test(w)), []);
  const missing = copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => `${t}\n![A ledger](img/ledger.jpg)\n`));
  await assert.rejects(build(missing), (e) => {
    assert.match(e.message, /content\/pages\/about\.md: the image "img\/ledger\.jpg" is not in the site's assets folder/);
    assert.doesNotMatch(e.message, /Please report this|markedjs|\[object /);
    return true;
  });
});

test('the image script writes into a site folder through one helper only', () => {
  const source = fs.readFileSync(path.join(root, 'bin', 'render-assets.js'), 'utf8');
  assert.doesNotMatch(source, /\bfs\.|writeFileSync|createWriteStream|copyFileSync|screenshot\(\{[^}]*\bpath\b/, 'the image script writes a file on its own');
  assert.match(source, /writeInside\(/);
});

// ---------------------------------------------------------------------------
// What three independent readers of these mends found, before they were sent.
// ---------------------------------------------------------------------------

test('words after a literal <kbd>, <code>, <pre> or <script> tag are still escaped: no tag a writer typed reaches a page', async () => {
  const { renderMarkdown, inlineMarkdown } = await import('../core/foundation/markdown.js');
  for (const typed of [
    '<kbd> <a/href="javascript:alert(1)">press</a>',
    '<code> <svg/onload="alert(1)">',
    '<pre> <x title="a"href="javascript:alert(1)">',
    '<script> <img/src=x onerror="alert(1)">',
  ]) {
    for (const out of [renderMarkdown(`Before ${typed} after.`).html, inlineMarkdown(`Before ${typed} after.`)]) {
      assert.doesNotMatch(out, /<(a|svg|x|img|kbd|code|pre|script)[\s/>]/i, `${typed} became a tag: ${out}`);
      assert.match(out, /&lt;(a|svg|x|img)[/ ]/, typed);
    }
  }
  // An entity an author typed stays one; a bare ampersand is escaped once.
  assert.equal(renderMarkdown('Fish &amp; chips, AT&T, 5 &lt; 6 and &copy; 2026.').html, '<p>Fish &amp; chips, AT&amp;T, 5 &lt; 6 and &copy; 2026.</p>');
  // Through a build: in an article's text and in a plain field of the home page.
  const dir = copyOf(minimal, (edit) => {
    edit(article, (t) => `${t}\nPress <kbd> <a/href="javascript:alert(1)">here</a> to go on.\n`);
    edit('content/home.md', (t) => t.replace('    lead: We keep the books', '    lead: <code> <svg/onload="alert(1)"> We keep the books'));
  });
  const b = await build(dir);
  for (const file of ['notes/counting-the-till/index.html', 'index.html', 'feed.xml']) assert.doesNotMatch(read(b, file), /<a\/href|<svg\/onload/, `${file} holds the tag`);
  assert.ok(read(b, 'notes/counting-the-till/index.html').includes('&lt;a/href='), 'the article shows what was typed, as words');
  assert.ok(read(b, 'index.html').includes('&lt;svg/onload='), 'and so does the home page');
  // And if a tag written that way did reach a page, the page rules would name it.
  const clean = await built(minimal);
  const page = clean.pages.find((p) => p.path === '/about/');
  for (const [planted, named] of [
    ['<svg/onload="alert(1)"></svg>', /has an inline event handler/],
    ['<a/href="javascript:alert(1)">x</a>', /has the address href="javascript:alert\(1\)", which is not allowed there/],
    ['<x title="a"href="javascript:alert(1)">y</x>', /has the address href="javascript:alert\(1\)", which is not allowed there/],
    ['<b/title="x">y</b>', /has a tag written as no page built here writes one: <b\/title/],
    ['<img/src=x onerror=alert(1) alt="" width="1" height="1">', /has an inline event handler/],
  ]) assert.match(checkPage(page, page.html.replace('</main>', `${planted}</main>`), clean.site).join('\n'), named, planted);
});

test('a file with a second name outside the folder (a hard link) is refused, for reading and for writing', async (t) => {
  const { siteRoot, writeInside, readInside } = await import('../core/foundation/files.js');
  const victim = path.join(tmp('victim'), 'keep.txt');
  fs.writeFileSync(victim, 'untouched');
  let dir;
  try { dir = copyOf(minimal, (edit, d) => fs.linkSync(victim, path.join(d, 'assets/social/linked.jpg'))); } catch (e) { t.skip(`this disk makes no hard link here: ${e.code}`); return; }
  const site = siteRoot(dir);
  assert.throws(() => readInside(site, 'assets/social/linked.jpg'), /has another name somewhere else on this machine \(a hard link\)/);
  assert.throws(() => writeInside(site, 'assets/social/linked.jpg', 'overwritten'), /hard link/);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched');
  await assert.rejects(build(dir), /assets\/social\/linked\.jpg has another name somewhere else on this machine \(a hard link\)/, 'the build refuses it too, though no page uses the file');
});

test('a very long email address in the settings is answered at once, not after minutes', async () => {
  const dir = copyOf(minimal, (edit) => edit('site.json', (s) => { s.organization.email = `a@${'.'.repeat(120000)}@`; }));
  const from = Date.now();
  await assert.rejects(build(dir), /site\.json\/organization\/email/);
  assert.ok(Date.now() - from < 1500, `the build took ${Date.now() - from} ms to refuse the address`);
});

test('an asset with no ending is refused by name', async () => {
  const dir = copyOf(minimal, (edit, d) => {
    fs.copyFileSync(path.join(d, 'assets/social/default.jpg'), path.join(d, 'assets/img-noending'));
    edit(article, (t) => `${t}\n![A till](img-noending)\n`);
  });
  await assert.rejects(build(dir), /counting-the-till\.md: The asset "img-noending" has no ending/);
});

test('a field a section may leave out leaves nothing behind: no empty paragraph, and the build goes on', async () => {
  const dir = copyOf(minimal, (edit) => {
    edit('content/home.md', (t) => t.replace('        text: Anything on paper goes in one shared folder.\n', '').replace('    eyebrow: Bookkeeping for small kitchens', '    eyebrow: ""'));
    edit('content/pages/about.md', (t) => `﻿${t}`); // the unseen mark some editors put first
  });
  const b = await build(dir);
  const home = read(b, 'index.html');
  assert.match(home, /<li><h3>You photograph the receipts<\/h3><\/li>/, 'the step without words is a heading alone');
  assert.doesNotMatch(home, /<p>\s*<\/p>|<p class="[^"]*">\s*<\/p>/, 'the home page holds an empty paragraph');
  assert.doesNotMatch(home, /Bookkeeping for small kitchens/, 'an eyebrow typed as "" counts as left out');
  assert.ok(read(b, 'about/index.html').includes('<h1'), 'a file that opens with a byte-order mark is read');
});

test('a site with nothing published yet says so, and prints no empty list', async () => {
  const dir = copyOf(minimal, (edit, d) => fs.rmSync(path.join(d, 'content/articles'), { recursive: true }));
  const b = await build(dir);
  const listing = read(b, 'notes/index.html');
  assert.ok(listing.includes('<p>Nothing has been published here yet.</p>'));
  assert.doesNotMatch(listing, /<ul\b[^>]*>\s*<\/ul>/);
  const clean = await built(minimal);
  const page = clean.pages.find((p) => p.path === '/about/');
  for (const part of ['ul', 'ol', 'dl', 'section', 'nav']) assert.match(checkPage(page, page.html.replace('</main>', `<${part} class="x"></${part}></main>`), clean.site).join('\n'), new RegExp(`has an empty <${part}>`), part);
});

test('search engines: a page to be found may not ask to be left out, a page to be left out must ask, an article cannot ask', async () => {
  const b = await built(minimal);
  const about = b.pages.find((p) => p.path === '/about/');
  const thanks = b.pages.find((p) => p.noindex && p.kind !== 'notfound');
  assert.ok(thanks, 'the second site has a page kept out of search engines');
  assert.match(checkPage(about, about.html.replace('</head>', '<meta name="robots" content="noindex"></head>'), b.site).join('\n'), /asks search engines to leave it out \(robots noindex\), and nothing in its settings says so/);
  const bare = thanks.html.replace(/<meta name="robots"[^>]*>/, '');
  assert.notEqual(bare, thanks.html);
  assert.match(checkPage(thanks, bare, b.site).join('\n'), /should be kept out of search engines, and has no robots tag that says noindex/);
  const dir = copyOf(minimal, (edit) => edit(article, frontMatter('noindex: true')));
  await assert.rejects(build(dir), /counting-the-till\.md: "noindex" is not read on an article/);
});

test('a rule that names some pages only is not read as "every page"', async () => {
  const { pageScope, countVerdict } = await import('../core/foundation/rules.js');
  for (const words of ['A way to book a call on every page', 'On all the pages', 'on each of the pages', 'Throughout the website', 'across the whole site', 'Everywhere']) assert.equal(pageScope({ text: words }), 'every', words);
  for (const words of ['Each page of the services section has a price', 'Not needed on every page', 'On every page except the legal ones', 'On all pages about a service']) assert.equal(pageScope({ text: words }), 'some', words);
  for (const words of ['Show the prices', 'A page for every service', 'Say that we sell no equipment']) assert.equal(pageScope({ text: words }), 'any', words);
  const part = { text: 'Each page of the services section has a price', check: { type: 'text_present', target: 'price' } };
  // Never a pass on a guess: on some pages it goes to a person, on none it fails, on all it holds wherever the rule means.
  const v = countVerdict(part, 2, 22);
  assert.equal(v.result, 'person');
  assert.match(v.need, /name some pages only.*a person checks where/);
  assert.equal(countVerdict(part, 0, 22).result, 'fail');
  assert.equal(countVerdict(part, 22, 22).result, 'pass');
});

test('the scan for a key or a token in served files does not trip over the word "authorization"', async () => {
  const { SECRET_MARKS } = await import('../check/score.js');
  for (const honest of ['We ask for your authorization before we file anything.', 'Authorization: what it means for a direct debit', 'The bearer of this voucher']) assert.equal(SECRET_MARKS.test(honest), false, honest);
  for (const mark of ['env.LEAD_STORE_URL', 'Authorization: Bearer abc', 'headers: { "authorization": token }', 'Bearer eyJhbGciOiJIUzI1NiJ9.e30']) assert.equal(SECRET_MARKS.test(mark), true, mark);
});

test('settings the head rules would refuse are refused where they are typed, and a core version with a suffix is a version', async () => {
  const dir = copyOf(minimal, (edit) => edit('site.json', (s) => { s.social_image.alt = ''; }));
  await assert.rejects(build(dir), /site\.json\/social_image\/alt/);
  const { headFacts, headMisses } = await import('../core/foundation/head-rules.js');
  const b = await built(minimal);
  const page = b.pages.find((p) => p.path === '/about/');
  const withVersion = (v) => headMisses(headFacts(page.html.replace(/(<meta name="generator" content="ai-website-core )[^"]*"/, `$1${v}"`)), { ownFiles: true }).filter((m) => /generator/.test(m));
  assert.deepEqual(withVersion('0.3.0-beta.2'), []);
  assert.deepEqual(withVersion('next'), ['the generator tag does not name the core\'s version: ai-website-core next']);
});

test('an emphasised picture stays whole, and a heading cannot take an id the page\'s frame uses', async () => {
  const { renderMarkdown } = await import('../core/foundation/markdown.js');
  const img = (src, o) => `<img src="/assets/${src}" alt="${o.alt}" width="4" height="3">`;
  for (const [typed, tag] of [['*![A plan](img/plan.jpg)*', 'em'], ['**![A plan](img/plan.jpg)**', 'strong'], ['~~![A plan](img/plan.jpg)~~', 'del']]) {
    assert.match(renderMarkdown(typed, { img }).html, new RegExp(`^<div class="figure-row"><${tag}><figure class="figure">.*</figure></${tag}></div>$`), typed);
  }
  const out = renderMarkdown('## Main\n\n## Offer\n\n## Main\n\n## Prices');
  assert.deepEqual([...out.html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]), ['main-2', 'offer-2', 'main-3', 'prices']);
  const b = await built(minimal);
  const page = b.pages.find((p) => p.path === '/about/');
  assert.match(checkPage(page, page.html.replace('</main>', '<h2 id="main">Main</h2></main>'), b.site).join('\n'), /uses the id "main" 2 times; an id names one place/);
});

test('more of what only a program writes: a template\'s braces, and a field that was not there put into an address', async () => {
  const b = await built(minimal);
  const page = b.pages.find((p) => p.path === '/about/');
  const found = (planted, p = page) => checkPage(p, page.html.replace('</main>', `${planted}</main>`), b.site).join('\n');
  assert.match(found('<p>Hello {{name}}</p>'), /shows "\{\{"/);
  assert.match(found('<img src="/assets/img-undefined.jpg" alt="A till" width="4" height="3">'), /has the address src="\/assets\/img-undefined\.jpg", which holds "undefined"/);
  assert.match(found('<p><a href="/topics/null/">A topic</a></p>'), /has the address href="\/topics\/null\/", which holds "null"/);
  assert.match(found('<p><a href="/notes/page/NaN/">Older</a></p>'), /which holds "NaN"/);
  // A site that writes about the null hypothesis has that word in its own texts, and its address is its own.
  assert.equal(found('<p><a href="/notes/null-hypothesis/">A note</a></p>', { ...page, says: [...(page.says || []), 'null'] }), '');
  assert.equal(found('<p><a href="/notes/nullable-fields/">A note</a> and <a href="/annual/">a year</a></p>'), '');
});

test('a program-word in the brief, the settings or a title is said at build: there the scan for leaks cannot tell', async () => {
  const dir = copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => t.replace(/^title: .*$/m, 'title: "When a contract is null and void"')));
  const b = await build(dir);
  assert.match(b.warnings.join('\n'), /the brief, the settings or a title use "null", which is also what a fault in a template prints/);
  assert.doesNotMatch((await built(minimal)).warnings.join('\n'), /which is also what a fault in a template prints/);
});

test('the log line for a lead that was not delivered holds no address, the store\'s own least of all', async () => {
  const env = { LEAD_STORE_URL: 'https://store.example/leads?key=abc', LEAD_STORE_TOKEN: 'test-token-not-a-secret' };
  const request = new Request('https://site.example/api/lead', { method: 'POST', headers: { origin: 'https://site.example', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada Reader', email: 'ada@example.org', message: 'Call me', page: '/contact/', elapsed_ms: 4000 }) });
  const lines = [];
  await handleLead(request, env, { fetch: async () => { throw new Error('request to https://store.example/leads?key=abc failed, reason: connect refused'); }, log: (m) => lines.push(String(m)) });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^lead not delivered: request to \(an address\) failed, reason: connect refused \(lead /);
  assert.doesNotMatch(lines[0], /store\.example|key=abc/);
});

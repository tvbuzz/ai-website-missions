// Yomli's articles on a client's site: an article in Yomli's shape becomes a full article
// page, with its schema, feed entries, sitemap line and links, and goes out through the
// go-live module. Every article, name, account and address here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sample, minimal, copyOf, tmp, tree, root } from './helpers.js';
import { buildSite, BuildError, extractJsonLd } from '../core/index.js';
import { importArticles, releaseArticle, fromYomliOnSite, changedOnSite, WAITS_FOR_YES } from '../core/articles-in.js';
import { fromYomli, fitDescription } from '../core/foundation/inbound/yomli.js';
import { htmlToMarkdown, cleanMarkdown, cleanBody, plainText, safeHttps } from '../core/foundation/inbound/clean.js';
import { renderMarkdown } from '../core/foundation/markdown.js';
import { checkSettings, connectPublisher } from '../publisher/src/index.js';
import { startFakeCloudflare } from '../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../publisher/test/helpers.js';

const handOver = JSON.parse(fs.readFileSync(path.join(root, 'test', 'fixtures', 'yomli', 'articles.json'), 'utf8'));
const first = handOver.articles[0];
const SLUG = 'what-a-smart-meter-cannot-tell-you';
const PAGE = `insights/${SLUG}/index.html`;
const article = (over = {}) => ({ ...first, ...over });
const buildOf = async (dir, options = {}) => buildSite({ siteDir: dir, outDir: tmp('yomli-build'), quiet: true, ...options });
const readPub = (b, file) => fs.readFileSync(path.join(b.pub, file), 'utf8');
const graphOf = (htmlText) => extractJsonLd(htmlText).map((x) => JSON.parse(x)).flatMap((x) => x['@graph'] || [x]);
const contentTree = (dir) => Object.fromEntries(Object.entries(tree(dir)).filter(([k]) => !k.startsWith('assets/social/')));

// ---- the cleaner -------------------------------------------------------------------------

test('HTML from outside: no script, frame, attribute, picture or link that is not plain https reaches the Markdown', () => {
  const notes = {};
  const md = htmlToMarkdown('<p onclick="steal()">Hello <b>there</b>.</p><script>alert(1)</script><iframe src="https://x.example/"></iframe>'
    + '<p><a href="javascript:alert(1)">one</a> <a href="https://ok.example/a" onmouseover="x()">two</a> <a href="/their-own-page/">three</a> <a href="data:text/html,hi">four</a></p>'
    + '<img src="https://cdn.example/p.png" onerror="x()"><svg><script>x()</script></svg><style>p{}</style><form><input name=a></form>'
    + '<h1>Big</h1><h5>Small</h5><ul><li>a</li><li>b</li></ul><p># not a heading</p><p>1. not a list</p>', notes);
  for (const bad of ['script', 'alert', 'steal', 'onclick', 'onmouseover', 'iframe', 'javascript', 'data:', 'cdn.example', 'onerror', '<svg', 'style', '<form', '<input', '/their-own-page/']) assert.ok(!md.includes(bad), `${bad} is gone`);
  assert.match(md, /Hello \*\*there\*\*\./);
  assert.match(md, /one \[two\]\(https:\/\/ok\.example\/a\) three four/);
  assert.match(md, /^## Big$/m);
  assert.match(md, /^#### Small$/m);
  assert.match(md, /^- a\n- b$/m);
  assert.match(md, /^\\# not a heading$/m);
  assert.match(md, /^1\\\. not a list$/m);
  assert.deepEqual([notes.dropped >= 4, notes.pictures, notes.links], [true, 1, 3]);
  // And rendered by the build's own Markdown, nothing outside the build's own marks is left.
  const html = renderMarkdown(md).html;
  assert.ok(!/<(script|iframe|img|svg|style|form)\b|\son\w+=/i.test(html));
});

test('Markdown from outside: raw HTML, scripts, pictures and links that are not plain https go; code stays as written', () => {
  const notes = {};
  const md = cleanMarkdown('Text <b onclick="x()">bold</b> <script>alert(1)</script>after.\n\n[a](javascript:alert(1)) [b](https://ok.example/) [c](/rel/) [d](proof:p8) [e](http://plain.example/) ![pic](https://cdn.example/p.png)\n\n<iframe src="https://x.example/">\n\nNext.\n\n```\n<script>shown as code</script>\n```\n\n[ref]: javascript:alert(1)\n[good]: https://ok.example/\n', notes);
  assert.match(md, /^Text \*\*bold\*\* after\.$/m);
  assert.match(md, /^a \[b\]\(https:\/\/ok\.example\/\) c d e $|^a \[b\]\(https:\/\/ok\.example\/\) c d e$/m);
  assert.match(md, /^Next\.$/m, 'a frame with no end tag takes its own paragraph, not the rest of the article');
  assert.match(md, /```\n<script>shown as code<\/script>\n```/);
  assert.ok(!md.includes('javascript') && !md.includes('proof:') && !md.includes('cdn.example') && !md.includes('<iframe'));
  assert.ok(!/^\[(ref|good)\]:/m.test(md), 'a definition that nothing uses is read, and is no line of the page');
  assert.equal(notes.pictures, 1);
  // The build's renderer, which stops on a proof link and on a picture from another host, takes it.
  assert.doesNotThrow(() => renderMarkdown(md, { img: () => { throw new Error('no picture should be left'); } }));
});

test('outside text cannot make a link, picture or proof that the cleaner did not keep', () => {
  // Each of these once came out of the cleaner as a live picture from another host, or a proof link,
  // either of which stops a build to publish; or as an http link on the page.
  const html = [
    '<p><a href="https://a.example/)![i](https://evil.example/i.png">t</a></p>',
    '<p><a href="https://a.example/)[y](proof:p1">t</a></p>',
    '<p>Wow!<a href="https://evil.example/a.png">x</a></p>',
    '<p><code>a``![i](https://evil.example/i.png)</code></p>',
    '<pre>x\n```\n[y](proof:p1)\n',
    '<p>see http://x.example, www.y.example and a@b.example</p>',
    '<p>line<br>===<br>---</p>',
  ];
  const markdown = [
    '[![x](https://evil.example/i.png)](javascript:a)',
    '[[x]](javascript:a)(proof:p1)',
    '> [r]: proof:p1\n\n[[x]](javascript:a)[r]',
    '|a|\n|-|\n|![i](https://evil.example/a.png?x\\|y)|',
    '```\nc\n  ```\n[y](proof:p1)\n```',
    '```x`\n[y](proof:p1)\n```',
    'see http://x.example and www.y.example',
  ];
  const img = () => { throw new Error('a picture is left'); };
  for (const md of [...html.map((h) => htmlToMarkdown(h)), ...markdown.map((m) => cleanMarkdown(m))]) {
    let page;
    assert.doesNotThrow(() => { page = renderMarkdown(md, { img }).html; }, md);
    const hrefs = [...page.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(hrefs.every((h) => h.startsWith('https://') && !h.includes('(')), `${md} -> ${hrefs}`);
    assert.ok(!/<img\b/.test(page), md);
  }
  // A link's own address keeps its words; the "!" before a link stays a "!".
  assert.equal(renderMarkdown(htmlToMarkdown('<p>Wow!<a href="https://x.example/a">x</a></p>')).html.includes('Wow!<a href="https://x.example/a"'), true);
  // Code keeps what it holds, however many backticks.
  assert.match(renderMarkdown(htmlToMarkdown('<p><code>a``b</code></p>')).html, /<code>a``b<\/code>/);
  assert.match(renderMarkdown(htmlToMarkdown('<pre>x\n```\ny</pre>')).html, /<pre><code>x\n```\ny\n?<\/code><\/pre>/);
});

test('a body is taken as HTML or Markdown by its own words, or as its format says', () => {
  assert.equal(cleanBody('<p>One.</p><p>Two.</p>', undefined, {}), 'One.\n\nTwo.');
  assert.equal(cleanBody('One <b>x</b>.\n\nTwo.', undefined, {}), 'One **x**.\n\nTwo.');
  const asMd = {};
  cleanBody('<p>One.</p><p>Two.</p>', 'markdown', asMd);
  assert.equal(asMd.format, 'markdown');
  assert.equal(plainText('<b>A</b> [title](proof:p8) &amp; **more**'), 'A title & more');
  assert.equal(safeHttps('https://ok.example/a b'), null);
  assert.equal(safeHttps('https://user:pw@ok.example/'), null);
  assert.equal(safeHttps('https://ok.example/a'), 'https://ok.example/a');
});

test('a description is fitted to what the check asks: 50 to 170 characters', () => {
  assert.equal(fitDescription(['Short.', 'A teaser that is long enough to stand as the page description here.']), 'A teaser that is long enough to stand as the page description here.');
  const long = fitDescription([`${'A first sentence that runs on and on. '.repeat(3)}And then more words that go past the end of what fits in one description line.`]);
  assert.ok(long.length >= 50 && long.length <= 170, long);
  assert.match(long, /\.$/);
  const noStop = fitDescription(['word '.repeat(60)]);
  assert.ok(noStop.length <= 170 && noStop.endsWith('…'));
});

// ---- the adapter -------------------------------------------------------------------------

test('the adapter: Yomli\'s fields become an article\'s, and the name on the page comes from the site\'s settings', async () => {
  const settings = JSON.parse(fs.readFileSync(path.join(sample, 'site.json'), 'utf8'));
  const made = fromYomli(article({ author_name: 'Somebody Else Entirely' }), settings);
  assert.equal(made.ok, true, made.why);
  assert.equal(made.slug, SLUG);
  assert.equal(made.meta.author, 'priya-raman', 'the expert of the settings, not Yomli\'s name');
  assert.equal(made.meta.reviewer, 'tom-akerele');
  assert.deepEqual(made.meta.topics, ['energy-audits']);
  assert.deepEqual([made.meta.date, made.meta.updated], ['2026-11-30', '2026-12-01']);
  assert.equal(made.meta.faq.length, 3);
  assert.equal(made.meta.faq[0].q, 'Is half-hourly data enough to plan a retrofit?');
  assert.match(made.meta.in_short.text, /^Owners who stop/);
  assert.deepEqual(made.meta.yomli, { id: '9001', account: 'yomli-0001' });
  assert.ok(!/^## What a smart meter/m.test(made.body), 'a heading that repeats the title is left out');
  assert.match(made.body, /## Sources\n\n- \[An invented guide to energy audits\]\(https:\/\/www\.example\.org\/energy-audit-guide\)/);

  const refused = (over, pattern, s = settings) => { const r = fromYomli(article(over), s); assert.equal(r.ok, false); assert.match(r.why, pattern); };
  refused({ account: 'yomli-9999' }, /takes no article from the Yomli account "yomli-9999"/);
  refused({ live_at: null, written_for: null }, /gives no day/);
  refused({ written_for: '2026-02-30', live_at: null }, /is not a date|gives no day|format/);
  refused({ body: '<script>only()</script>' }, /body is empty/);
  refused({ id: 'a b' }, /not a plain id/);
  refused({}, /no Yomli expert/, { ...settings, yomli: undefined });
  const updatedEarly = fromYomli(article({ updated_at: '2026-01-01 00:00:00' }), settings);
  assert.equal(updatedEarly.meta.updated, updatedEarly.meta.date, 'an updated day never earlier than the date');
  const fromList = fromYomli(article({ faq: [{ q: 'One?', a: 'Yes.' }, { question: 'Two?', answer: 'No.' }, { question: 'Empty?' }] }), settings);
  assert.deepEqual(fromList.meta.faq, [{ q: 'One?', a: 'Yes.' }, { q: 'Two?', a: 'No.' }]);
  const tagged = fromYomli(article({ topics: ['retrofit', 'not a topic'] }), settings);
  assert.deepEqual(tagged.meta.topics, ['retrofit', 'energy-audits'], 'Yomli\'s words that are topics of the site come first');
});

// ---- the import, and what a build makes of it --------------------------------------------

test('an invented Yomli article becomes a full article page: schema, questions, feeds, sitemap, lists and links', async () => {
  const dir = copyOf(sample);
  const { results } = await importArticles({ siteDir: dir, data: handOver });
  assert.deepEqual(results.map((r) => [r.state, r.file]), [['live', `content/articles/${SLUG}.md`]]);
  const b = await buildOf(dir);
  const page = readPub(b, PAGE);
  // The page.
  assert.match(page, /<h1[^>]*>What a smart meter cannot tell you about your building<\/h1>/);
  assert.match(page, /Written by <strong><a href="\/about\/" rel="author"[^>]*>Priya Raman<\/a><\/strong>/);
  assert.match(page, /<time datetime="2026-11-30T00:00:00Z">30 November 2026<\/time>/);
  assert.ok(!/alert|steal\(|document\.title|ads\.example|cdn\.example|javascript:/.test(page), 'nothing of what the cleaner took out');
  assert.match(page, /<a href="https:\/\/www\.example\.org\/energy-audit-guide" rel="noopener noreferrer" target="_blank">a proper energy audit<\/a>/);
  // The schema: the article, its author, and its questions as on the page.
  const graph = graphOf(page);
  const posting = graph.find((n) => n['@type'] === 'BlogPosting');
  assert.equal(posting.headline, 'What a smart meter cannot tell you about your building');
  assert.deepEqual(posting.author, { '@id': 'https://larkfield.example/#person-priya-raman' });
  assert.equal(posting.datePublished, '2026-11-30T00:00:00Z');
  assert.equal(posting.dateModified, '2026-12-01T00:00:00Z');
  const faq = graph.find((n) => n['@type'] === 'FAQPage');
  assert.deepEqual(faq.mainEntity.map((q) => q.name), first && JSON.parse(first.faq).map((f) => f.question));
  for (const q of faq.mainEntity) assert.ok(page.includes(`>${q.name}<`), `the question "${q.name}" is on the page too`);
  assert.ok(graph.some((n) => n['@type'] === 'BreadcrumbList') && graph.some((n) => n['@type'] === 'WebPage' && n.reviewedBy));
  // The feeds, the sitemap and the file for AI readers.
  const url = `https://larkfield.example/insights/${SLUG}/`;
  assert.match(readPub(b, 'feed.xml'), new RegExp(`<link>${url}</link>`));
  const jf = JSON.parse(readPub(b, 'feed.json'));
  assert.ok(jf.items.some((i) => i.url === url && /Is half-hourly data enough/.test(i.content_html)));
  assert.match(readPub(b, 'sitemap.xml'), new RegExp(`<loc>${url}</loc>`));
  assert.ok(readPub(b, 'llms.txt').includes(url));
  // The lists and links: newest on the list, on its topic's page, and related reading both ways.
  assert.ok(readPub(b, 'insights/index.html').includes(`/insights/${SLUG}/`));
  assert.ok(readPub(b, 'insights/topics/energy-audits/index.html').includes(`/insights/${SLUG}/`));
  const related = b.manifest.pages.filter((p) => p.kind === 'article' && p.path !== `/insights/${SLUG}/`).filter((p) => readPub(b, p.file).includes(`/insights/${SLUG}/`));
  assert.ok(related.length >= 1, 'another article links to it as further reading');
});

test('the same article twice is one page, updated in place; the same again changes nothing', async () => {
  const dir = copyOf(sample);
  await importArticles({ siteDir: dir, data: handOver });
  const again = await importArticles({ siteDir: dir, data: handOver });
  assert.deepEqual(again.results.map((r) => r.state), ['unchanged']);
  const newer = await importArticles({ siteDir: dir, data: [article({ title: 'What a smart meter will never tell you', slug: 'a-new-slug', updated_at: '2026-12-04 09:00:00' })] });
  assert.deepEqual(newer.results.map((r) => [r.state, r.file]), [['updated', `content/articles/${SLUG}.md`]]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'content', 'articles')).filter((f) => f.startsWith('what-a-smart') || f.startsWith('a-new')), [`${SLUG}.md`]);
  assert.equal(fromYomliOnSite(dir).size, 1);
  const b = await buildOf(dir);
  const page = readPub(b, PAGE);
  assert.match(page, /<h1[^>]*>What a smart meter will never tell you<\/h1>/);
  assert.match(page, /datetime="2026-11-30T00:00:00Z"[\s\S]*datetime="2026-12-04T00:00:00Z"/, 'first published day kept, updated day new');
  assert.equal((readPub(b, 'feed.xml').match(new RegExp(`/insights/${SLUG}/</link>`, 'g')) || []).length, 1);
});

test('a page the client changed on the site keeps the client\'s words', async () => {
  const dir = copyOf(sample);
  await importArticles({ siteDir: dir, data: handOver });
  const file = path.join(dir, 'content', 'articles', `${SLUG}.md`);
  const edited = fs.readFileSync(file, 'utf8').replace('Start with the data.', 'Start with the data, as we say to every client.');
  fs.writeFileSync(file, edited);
  assert.equal(changedOnSite(edited), true);
  const r = await importArticles({ siteDir: dir, data: [article({ updated_at: '2026-12-05 09:00:00', title: 'A new title from Yomli' })] });
  assert.equal(r.results[0].state, 'kept');
  assert.match(r.results[0].why, /changed on the site after Yomli's last import/);
  assert.equal(fs.readFileSync(file, 'utf8'), edited);
});

test('a site that names no Yomli expert is not touched, nor is any site by an article from an account it does not name', async () => {
  const none = copyOf(minimal);
  const before = tree(none);
  const r = await importArticles({ siteDir: none, data: handOver });
  assert.deepEqual(r.results.map((x) => x.state), ['refused']);
  assert.match(r.results[0].why, /name no Yomli expert/);
  assert.deepEqual(tree(none), before);

  const dir = copyOf(sample);
  const was = tree(dir);
  const other = await importArticles({ siteDir: dir, data: [article({ account: 'yomli-0002' })] });
  assert.deepEqual(other.results.map((x) => x.state), ['refused']);
  assert.deepEqual(tree(dir), was);
});

test('a site that waits for the client\'s yes holds a new article out of every build until it is released', async () => {
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.yomli.publish = 'after_approval'; }));
  const r = await importArticles({ siteDir: dir, data: handOver });
  assert.deepEqual(r.results.map((x) => [x.state, x.file, x.why]), [['held', `content/held/${SLUG}.md`, WAITS_FOR_YES]]);
  const held = await buildOf(dir);
  assert.ok(!fs.existsSync(path.join(held.pub, PAGE)));
  assert.ok(!readPub(held, 'feed.xml').includes(SLUG) && !readPub(held, 'sitemap.xml').includes(SLUG));
  // An update while it waits keeps it waiting.
  const update = await importArticles({ siteDir: dir, data: [article({ updated_at: '2026-12-02 10:00:00' })] });
  assert.deepEqual(update.results.map((x) => x.file), [`content/held/${SLUG}.md`]);
  const yes = await releaseArticle({ siteDir: dir, id: '9001' });
  assert.deepEqual([yes.state, yes.file], ['live', `content/articles/${SLUG}.md`]);
  assert.ok(!fs.existsSync(path.join(dir, 'content', 'held', `${SLUG}.md`)));
  assert.ok(!fs.readFileSync(path.join(dir, 'content', 'articles', `${SLUG}.md`), 'utf8').includes('held_because'));
  const live = await buildOf(dir);
  assert.ok(fs.existsSync(path.join(live.pub, PAGE)));
});

test('a build to publish still stops on a waiting fact; an article that holds one is held, and the site still builds', async () => {
  // The sample's brief has "Over 400 buildings surveyed since 2012" waiting to be confirmed.
  const waiting = article({ id: 'w-1', slug: 'how-many-buildings', title: 'What surveying many buildings taught us', dek: 'After more than a decade of surveys, the same faults turn up again and again in commercial buildings.', body: '<p>We have now surveyed over 400 buildings since 2012, and the same faults turn up.</p><p>Roofs, draughts and controls, in that order.</p>' });
  const dir = copyOf(sample);
  // As now: the file written by hand stops a build to publish, naming the fact.
  const byHand = copyOf(sample);
  const made = fromYomli(waiting, JSON.parse(fs.readFileSync(path.join(sample, 'site.json'), 'utf8')));
  const { fileText } = await import('../core/articles-in.js');
  fs.writeFileSync(path.join(byHand, 'content', 'articles', 'how-many-buildings.md'), fileText(made.meta, made.body));
  await assert.rejects(buildOf(byHand), (e) => e instanceof BuildError && /how-many-buildings/.test(e.message) && /400/.test(e.message));
  // Through the import: held, with the build's reason, and the site builds to publish.
  const r = await importArticles({ siteDir: dir, data: [waiting, first] });
  assert.deepEqual(r.results.map((x) => [x.id, x.state]), [['w-1', 'held'], ['9001', 'live']]);
  assert.match(r.results[0].why, /would not build to publish with it/);
  assert.match(fs.readFileSync(path.join(dir, 'content', 'held', 'how-many-buildings.md'), 'utf8'), /held_because: .*400/);
  const b = await buildOf(dir);
  assert.ok(fs.existsSync(path.join(b.pub, PAGE)) && !fs.existsSync(path.join(b.pub, 'insights/how-many-buildings/index.html')));
  // A live article whose update would stop the build keeps the page as it was.
  const bad = await importArticles({ siteDir: dir, data: [article({ updated_at: '2026-12-03 00:00:00', body: `${first.body}<p>Over 400 buildings surveyed since 2012.</p>` })] });
  assert.equal(bad.results[0].state, 'kept');
  assert.match(bad.results[0].why, /newer version was not taken/);
  assert.ok(!fs.readFileSync(path.join(dir, 'content', 'articles', `${SLUG}.md`), 'utf8').includes('400'));
  // Released by hand, a held article that would stop the build stays held.
  const stays = await releaseArticle({ siteDir: dir, id: 'w-1' });
  assert.equal(stays.state, 'held');
  assert.ok(fs.existsSync(path.join(dir, 'content', 'held', 'how-many-buildings.md')));
});

test('the build stops on two files of one Yomli article, and on settings that name what the site lacks', async () => {
  const dir = copyOf(sample);
  await importArticles({ siteDir: dir, data: handOver });
  fs.copyFileSync(path.join(dir, 'content', 'articles', `${SLUG}.md`), path.join(dir, 'content', 'articles', 'a-copy.md'));
  await assert.rejects(buildOf(dir), /are both Yomli's article 9001/);
  for (const [change, pattern] of [
    [(s) => { s.yomli.experts[0].person = 'nobody'; }, /names the person "nobody"/],
    [(s) => { s.yomli.experts[0].topics = ['no-such-topic']; }, /names the topic "no-such-topic"/],
    [(s) => { s.yomli.experts[0].author = { name: 'Dana Whitfield' }; }, /needs one of "person".*and not both/],
    [(s) => { s.yomli.experts.push({ ...s.yomli.experts[0] }); }, /names the account "yomli-0001" twice/],
  ]) await assert.rejects(buildOf(copyOf(sample, (edit) => edit('site.json', change))), pattern);
});

test('an expert from outside the business is credited as the settings write them out', async () => {
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.yomli.experts = [{ account: 'yomli-0001', author: { name: 'Dana Whitfield', job_title: 'Building physicist', same_as: ['https://www.example.org/dana-whitfield'] }, topics: ['retrofit'] }]; }));
  await importArticles({ siteDir: dir, data: handOver });
  const b = await buildOf(dir);
  const graph = graphOf(readPub(b, PAGE));
  const person = graph.find((n) => n['@type'] === 'Person' && n.name === 'Dana Whitfield');
  assert.deepEqual([person.jobTitle, person.sameAs], ['Building physicist', ['https://www.example.org/dana-whitfield']]);
  assert.match(readPub(b, PAGE), /Written by <strong>Dana Whitfield<\/strong>, Building physicist/);
});

// ---- out through the go-live module ------------------------------------------------------

test('the article goes out through the go-live module: published, made live, and updated at the same address', async (t) => {
  const ACCOUNT = '0'.repeat(32);
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const work = tmp('yomli-go-live');
  t.after(async () => { await fake.close(); fs.rmSync(work, { recursive: true, force: true }); });
  const dir = copyOf(sample);
  await importArticles({ siteDir: dir, data: handOver });
  const one = await buildOf(dir);
  const settings = await checkSettings({
    site: 'yomli-trial', workerName: 'site-yomli-trial', accountId: ACCOUNT, previews: true, compatibilityDate: '2026-07-01',
    handler: './worker/lead-handler.js', handlerPaths: [one.site.forms.action], htmlHandling: 'force-trailing-slash', notFoundHandling: '404-page', plan: 'paid',
  }, { baseDir: one.out, env: {} });
  const publisher = connectPublisher({ settings, stateDir: path.join(work, 'state'), apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, log: () => {}, sleep: noWait });
  const v1 = await publisher.publish(one.pub);
  await publisher.makeLive(v1.version);
  const page1 = await (await fake.siteFetch(`${v1.previewUrl}/insights/${SLUG}/`)).text();
  assert.match(page1, /<h1[^>]*>What a smart meter cannot tell you about your building<\/h1>/);
  assert.match(await (await fake.siteFetch(`${v1.previewUrl}/feed.xml`)).text(), new RegExp(SLUG));

  await importArticles({ siteDir: dir, data: [article({ title: 'What a smart meter will never tell you', updated_at: '2026-12-04 09:00:00' })] });
  const two = await buildSite({ siteDir: dir, outDir: one.out, quiet: true });
  const v2 = await publisher.publish(two.pub);
  assert.equal(v2.version, v1.version + 1);
  await publisher.makeLive(v2.version);
  const page2 = await (await fake.siteFetch(`${v2.previewUrl}/insights/${SLUG}/`)).text();
  assert.match(page2, /<h1[^>]*>What a smart meter will never tell you<\/h1>/);
  assert.equal(fake.inspect(settings.workerName).liveVersionId, v2.cloudflareVersionId);
});

test('a large or deeply nested body costs one pass, not one for each tag, and a body past the limit is refused', () => {
  const N = 300000;
  const cases = [
    () => htmlToMarkdown('<b><i>x'.repeat(N / 8)),
    () => htmlToMarkdown('<a '.repeat(N / 3)),
    () => htmlToMarkdown('<ul><li>x'.repeat(N / 10)),
    () => cleanMarkdown('<a '.repeat(N / 3)),
    () => cleanMarkdown('<img '.repeat(N / 5)),
    () => cleanMarkdown('- [x](javascript:y)\n'.repeat(N / 20)),
    () => plainText('[x]('.repeat(N / 4)),
    () => cleanMarkdown(`${' '.repeat(N)}x`),
    () => htmlToMarkdown(`<pre>${' '.repeat(N)}x</pre>`),
    () => cleanMarkdown('[a](b) '.repeat(N / 7)),
    () => htmlToMarkdown(`<p>${'<b>x</b>'.repeat(N / 8)}</p>`),
    () => htmlToMarkdown(`<p><a href="https://x.example/">${'<b>x</b>'.repeat(N / 8)}</a></p>`),
    () => htmlToMarkdown(`<p><b>${'<br>'.repeat(N / 4)}x</b></p>`),
    () => htmlToMarkdown(`<p><code>${'`'.repeat(N)}</code></p>`),
  ];
  for (const [i, run] of cases.entries()) {
    const start = performance.now();
    run();
    assert.ok(performance.now() - start < 5000, `case ${i + 1} took ${Math.round(performance.now() - start)} ms`);
  }
  const settings = JSON.parse(fs.readFileSync(path.join(sample, 'site.json'), 'utf8'));
  const huge = fromYomli(article({ body: 'word '.repeat(100000) }), settings);
  assert.equal(huge.ok, false);
  assert.match(huge.why, /an article takes at most/);
});

test('nothing held goes live untried: when the site itself does not build, or the import is told not to try', async () => {
  const fixed = article({ id: 'w-1', slug: 'how-many-buildings', title: 'What surveying many buildings taught us', dek: 'After more than a decade of surveys, the same faults turn up again and again in commercial buildings.', body: '<p>We have surveyed many buildings, and the same faults turn up.</p><p>Roofs, draughts and controls, in that order.</p>' });
  const waiting = { ...fixed, body: '<p>We have now surveyed over 400 buildings since 2012, and the same faults turn up.</p>' };
  const dir = copyOf(sample);
  assert.equal((await importArticles({ siteDir: dir, data: [waiting] })).results[0].state, 'held');
  // A file written by hand that stops the build: now no article can be tried.
  const broken = path.join(dir, 'content', 'articles', 'by-hand.md');
  fs.writeFileSync(broken, fs.readFileSync(path.join(dir, 'content', 'held', 'how-many-buildings.md'), 'utf8').replace(/\n {2}id: .*\n/, '\n  id: by-hand\n'));
  const r = await importArticles({ siteDir: dir, data: [fixed, first] });
  assert.match(r.notes.join(' '), /does not build to publish as it stands/);
  assert.deepEqual(r.results.map((x) => [x.id, x.state, x.file]), [['w-1', 'held', 'content/held/how-many-buildings.md'], ['9001', 'held', `content/held/${SLUG}.md`]]);
  assert.match(r.results[0].why, /could not be tried/);
  assert.match(fs.readFileSync(path.join(dir, 'content', 'held', 'how-many-buildings.md'), 'utf8'), /held_for: build/);
  const release = await releaseArticle({ siteDir: dir, id: '9001' });
  assert.equal(release.state, 'held');
  assert.match(release.why, /could not be tried/);
  assert.ok(!fs.existsSync(path.join(dir, 'content', 'articles', `${SLUG}.md`)));
  // Told not to try: what was held stays held; a new article goes live as the settings say.
  const untried = await importArticles({ siteDir: dir, data: [fixed, article({ id: '9002', slug: 'another-one' })], tryBuild: false });
  assert.deepEqual(untried.results.map((x) => [x.id, x.state]), [['w-1', 'held'], ['9002', 'live']]);
  // Once the site builds again, the next import tries them, and they go live.
  fs.rmSync(broken);
  const again = await importArticles({ siteDir: dir, data: [fixed, first] });
  assert.deepEqual(again.results.map((x) => [x.id, x.state]), [['w-1', 'live'], ['9001', 'live']]);
  assert.ok(!fs.existsSync(path.join(dir, 'content', 'held', 'how-many-buildings.md')) && !fs.existsSync(path.join(dir, 'content', 'held', `${SLUG}.md`)));
  assert.ok(!fs.readFileSync(path.join(dir, 'content', 'articles', 'how-many-buildings.md'), 'utf8').includes('held_'));
  await buildOf(dir);
});

test('settings for Yomli are checked before anything is written; one expert may wait for the yes while the site does not', async () => {
  const dir = copyOf(sample);
  const file = path.join(dir, 'site.json');
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  const before = contentTree(dir);
  fs.writeFileSync(file, JSON.stringify({ ...settings, yomli: { ...settings.yomli, publish: 'after-approval' } }, null, 2));
  await assert.rejects(importArticles({ siteDir: dir, data: [first] }), (e) => e instanceof BuildError && /yomli/.test(e.message));
  fs.writeFileSync(file, JSON.stringify({ ...settings, yomli: { ...settings.yomli, experts: [{ ...settings.yomli.experts[0], topics: undefined }] } }, null, 2));
  await assert.rejects(importArticles({ siteDir: dir, data: [first] }), (e) => e instanceof BuildError && /yomli/.test(e.message));
  fs.writeFileSync(file, JSON.stringify(settings, null, 2));
  assert.deepEqual(Object.keys(contentTree(dir)).filter((k) => k.startsWith('content/')), Object.keys(before).filter((k) => k.startsWith('content/')));
  fs.writeFileSync(file, JSON.stringify({ ...settings, yomli: { publish: 'on_arrival', experts: [{ ...settings.yomli.experts[0], publish: 'after_approval' }] } }, null, 2));
  const r = await importArticles({ siteDir: dir, data: [first], tryBuild: false });
  assert.deepEqual([r.results[0].state, r.results[0].why], ['held', WAITS_FOR_YES]);
});

test('a file saved again with other line ends is no edit; the first day stays the date when Yomli\'s changes', async () => {
  const dir = copyOf(sample);
  await importArticles({ siteDir: dir, data: [first], tryBuild: false });
  const file = path.join(dir, 'content', 'articles', `${SLUG}.md`);
  const date = fromYomliOnSite(dir).get('9001').meta.date;
  fs.writeFileSync(file, `﻿${fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n')}`);
  assert.equal(changedOnSite(fs.readFileSync(file, 'utf8')), false);
  const r = await importArticles({ siteDir: dir, data: [article({ live_at: '2026-12-02 09:00:00', updated_at: '2026-12-04 09:00:00', title: 'What a smart meter cannot tell you, revised' })], tryBuild: false });
  assert.equal(r.results[0].state, 'updated');
  const now = fromYomliOnSite(dir).get('9001').meta;
  assert.deepEqual([now.date, now.updated, now.title], [date, '2026-12-04', 'What a smart meter cannot tell you, revised']);
});

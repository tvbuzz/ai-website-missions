// The foundation's small parts, each on its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateGraph, extractJsonLd, decide, inEurope } from '../core/index.js';
import { renderMarkdown, inlineMarkdown } from '../core/foundation/markdown.js';
import { shell } from '../core/foundation/shell.js';
import { createImageHelper } from '../core/foundation/image.js';
import { createAssets } from '../core/foundation/assets.js';
import { html, raw, esc, slugify, absolutize, readingMinutes, isoFull } from '../core/foundation/util.js';
import { pagePath, fileFor } from '../core/foundation/urls.js';
import { clean } from '../core/foundation/jsonld/registry.js';
import { gateScript } from '../core/foundation/consent/gate.js';
import { sitemap } from '../core/foundation/outputs/sitemap.js';
import { sample, minimal, built, read } from './helpers.js';

test('templates escape every value unless it is marked as markup', () => {
  const name = '<script>alert(1)</script> & "co"';
  assert.equal(String(html`<p title="${name}">${name}</p>`), '<p title="&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;co&quot;">&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;co&quot;</p>');
  assert.equal(String(html`<div>${raw('<b>x</b>')}${[html`<i>1</i>`, '<2>']}${null}${false}</div>`), '<div><b>x</b><i>1</i>&lt;2&gt;</div>');
  assert.equal(esc("it's"), 'it&#39;s');
});

test('addresses: lower case, no extension, always a trailing slash', () => {
  assert.equal(pagePath('about'), '/about/');
  assert.equal(pagePath('/insights//topics/retrofit'), '/insights/topics/retrofit/');
  assert.equal(fileFor('/'), 'index.html');
  assert.equal(fileFor('/a/b/'), 'a/b/index.html');
  for (const bad of ['About', '/a b/', '/page.html', '../x', '/a?b=1']) assert.throws(() => pagePath(bad), /Not a valid page address/, bad);
  assert.equal(slugify('What an Audit Covers: 2026!'), 'what-an-audit-covers-2026');
});

test('Markdown: raw HTML and unsafe links from a content file never reach the page', () => {
  const { html: out } = renderMarkdown('Hello <script>alert(1)</script>\n\n<iframe src="https://x.example"></iframe>\n\n[bad](javascript:alert(1)) [data](data:text/html,x) [ok](/about/) [out](https://other.example/)');
  assert.ok(!/<script|<iframe/i.test(out));
  assert.ok(out.includes('&lt;script&gt;'));
  assert.ok(!/href="(javascript|data):/i.test(out));
  assert.ok(out.includes('<a href="/about/">ok</a>'));
  assert.ok(out.includes('<a href="https://other.example/" rel="noopener noreferrer" target="_blank">out</a>'));
});

test('Markdown: headings never compete with the page\'s one h1, and get stable ids', () => {
  const { html: out, headings } = renderMarkdown('# Top\n\n## Costs\n\n## Costs\n\n### Detail');
  assert.ok(!out.includes('<h1'));
  assert.ok(out.includes('<h2 id="top">Top</h2>'));
  assert.ok(out.includes('<h2 id="costs">') && out.includes('<h2 id="costs-2">'));
  assert.deepEqual(headings.map((h) => h.id), ['top', 'costs', 'costs-2']);
});

test('images: size always stated, lazy unless first on the screen, one high-priority image a page, alt required', () => {
  const assets = createAssets(sample);
  const page = { path: '/x/' };
  const img = createImageHelper(assets, page);
  const first = String(img('img/site-survey.jpg', { alt: 'A survey', priority: true, sizes: '50vw' }));
  assert.match(first, /width="\d+" height="\d+"/);
  assert.match(first, /srcset="\/assets\/img\/site-survey-640w\.[0-9a-f]+\.jpg 640w, \/assets\/img\/site-survey-1280w\.[0-9a-f]+\.jpg 1280w"/);
  assert.ok(first.includes('fetchpriority="high"') && !first.includes('loading="lazy"'));
  const second = String(img('img/heat-loss.svg', { alt: '', priority: true }));
  assert.ok(second.includes('loading="lazy"') && !second.includes('fetchpriority'), 'a second "priority" image is lazy like any other');
  assert.ok(second.includes('alt=""'));
  assert.deepEqual(page.images, { count: 2, priority: 1 });
  assert.throws(() => img('img/heat-loss.svg', {}), /no alt text/);
  assert.throws(() => img('https://cdn.example/x.jpg', { alt: 'x' }), /another host/);
  assert.throws(() => img('img/missing.jpg', { alt: 'x' }), /not in the site's assets/);
});

test('Markdown images near the top of a page do not wait; later ones do', () => {
  const assets = createAssets(sample);
  const early = renderMarkdown('Intro.\n\n![A chart](img/heat-loss.svg)', { img: createImageHelper(assets, { path: '/a/' }) }).html;
  assert.ok(early.includes('fetchpriority="high"'));
  const late = renderMarkdown(`${'Long text. '.repeat(200)}\n\n![A chart](img/heat-loss.svg)`, { img: createImageHelper(assets, { path: '/b/' }) }).html;
  assert.ok(late.includes('loading="lazy"'));
});

test('feed text carries full addresses, so it works outside the site', () => {
  const out = absolutize('<a href="/a/">a</a><img src="/assets/x.png"><a href="https://o.example/">o</a><a href="#top">t</a>', 'https://s.example');
  assert.ok(out.includes('href="https://s.example/a/"') && out.includes('src="https://s.example/assets/x.png"'));
  assert.ok(out.includes('href="https://o.example/"'), 'an outside address is left alone');
  assert.ok(!/(href|src)="\//.test(out));
});

test('schema checker: accepts a wired graph, and names each kind of fault', () => {
  const org = { '@type': 'Organization', '@id': 'https://s.example/#org', name: 'S', url: 'https://s.example/' };
  const site = { '@type': 'WebSite', '@id': 'https://s.example/#site', name: 'S', url: 'https://s.example/', publisher: { '@id': 'https://s.example/#org' } };
  const good = { '@context': 'https://schema.org', '@graph': [org, site] };
  assert.deepEqual(validateGraph(good), []);

  const problems = (nodes, opt) => validateGraph({ '@context': 'https://schema.org', '@graph': nodes }, opt).join('\n');
  assert.match(problems([org, { ...site, publisher: { '@id': 'https://s.example/#nobody' } }]), /not in the graph/);
  assert.match(problems([org, site, { ...org }]), /share the id/);
  assert.match(problems([org, { ...site, url: '/relative/' }]), /not an absolute address/);
  assert.match(problems([org]), /no WebSite node/);
  assert.match(problems([org, site, { '@type': 'BlogPosting', '@id': 'https://s.example/a/#article', headline: 'H', datePublished: 'last week' }]), /"datePublished" is not an ISO date \(last week\)/);
  assert.match(problems([org, site, { '@type': 'BlogPosting', '@id': 'https://s.example/a/#article', headline: 'H' }]), /"datePublished" is missing/);
  assert.match(problems([org, site, { '@type': 'BreadcrumbList', '@id': 'https://s.example/a/#breadcrumb', itemListElement: [{ '@type': 'ListItem', position: 2, name: 'Home', item: 'https://s.example/' }] }]), /positions must run/);
  assert.match(problems([org, site, { '@type': 'FAQPage', '@id': 'https://s.example/a/#faq', mainEntity: [{ '@type': 'Question', name: 'Q?' }] }]), /each question needs/);
  assert.match(validateGraph({ '@graph': [org, site] }).join('\n'), /@context/);
  assert.deepEqual(validateGraph(null), ['The schema is not a JSON object']);
});

test('schema builders may list every property: empty values fall away', () => {
  assert.deepEqual(clean({ a: '', b: null, c: [], d: { e: undefined }, f: 0, g: false, h: ['x', ''] }), { f: 0, g: false, h: ['x'] });
});

test('every page of both sites carries one valid graph with the nodes its kind needs', async () => {
  const needs = {
    home: ['Organization', 'WebSite', 'WebPage'],
    service: ['WebPage', 'BreadcrumbList', 'Service'],
    article: ['WebPage', 'BreadcrumbList', 'BlogPosting'],
    listing: ['CollectionPage', 'BreadcrumbList', 'Blog'],
    about: ['AboutPage', 'BreadcrumbList'],
    contact: ['ContactPage', 'BreadcrumbList'],
  };
  for (const siteDir of [sample, minimal]) {
    const b = await built(siteDir);
    for (const p of b.manifest.pages) {
      const blocks = extractJsonLd(read(b, p.file));
      assert.equal(blocks.length, 1, p.file);
      const doc = JSON.parse(blocks[0]);
      assert.deepEqual(validateGraph(doc), [], p.file);
      const types = doc['@graph'].flatMap((n) => [].concat(n['@type']));
      for (const t of needs[p.kind] || []) assert.ok(types.includes(t), `${p.file} (${p.kind}) has no ${t}; it has ${types.join(', ')}`);
    }
  }
  const s = await built(sample);
  const withFaq = s.manifest.pages.filter((p) => read(s, p.file).includes('"FAQPage"'));
  assert.ok(withFaq.length >= 2, 'pages with questions carry FAQPage');
  const article = JSON.parse(extractJsonLd(read(s, 'insights/what-an-energy-audit-covers/index.html'))[0]);
  assert.ok(article['@graph'].some((n) => n['@type'] === 'Person'), 'an article by a named person carries Person');
});

test('sitemap: every indexed page with the day it changed, and none that is marked noindex', () => {
  const xml = sitemap([{ url: 'https://s.example/', modified: '2026-03-04T00:00:00Z' }, { url: 'https://s.example/thanks/', modified: '2026-03-04T00:00:00Z', noindex: true }, { url: 'https://s.example/a&b/', modified: '2026-01-02T10:00:00Z' }]);
  assert.equal((xml.match(/<url>/g) || []).length, 2);
  assert.ok(xml.includes('<loc>https://s.example/a&amp;b/</loc><lastmod>2026-01-02</lastmod>'));
});

test('feeds, crawler files and headers of a built site', async () => {
  const b = await built(sample);
  const articles = b.manifest.pages.filter((p) => p.kind === 'article');
  const rss = read(b, 'feed.xml');
  assert.equal((rss.match(/<item>/g) || []).length, articles.length);
  assert.ok(rss.includes('<atom:link href="https://larkfield.example/feed.xml" rel="self" type="application/rss+xml"'));
  assert.ok(rss.includes('<content:encoded><![CDATA['));
  assert.ok(!/(href|src)="\//.test(rss), 'the feed has a site-relative address');
  const feed = JSON.parse(read(b, 'feed.json'));
  assert.equal(feed.version, 'https://jsonfeed.org/version/1.1');
  assert.deepEqual(feed.items.map((i) => i.url), [...rss.matchAll(/<item>[\s\S]*?<link>([^<]+)<\/link>/g)].map((m) => m[1]), 'both feeds list the same articles in the same order');
  for (const i of feed.items) assert.ok(i.date_modified >= i.date_published);

  const llms = read(b, 'llms.txt');
  for (const p of b.manifest.pages.filter((x) => x.indexed && !/\/page\/\d+\/$/.test(x.path))) assert.ok(llms.includes(`](https://larkfield.example${p.path}): `), `llms.txt lacks ${p.path}`);
  assert.ok(!llms.includes('/thanks/'));
  const robots = read(b, 'robots.txt');
  assert.ok(robots.includes('Sitemap: https://larkfield.example/sitemap.xml') && robots.includes('Disallow: /api/lead') && !/^Disallow: \/$/m.test(robots));

  const headers = read(b, '_headers');
  assert.match(headers, /Content-Security-Policy: .*script-src 'self' https:\/\/analytics\.example/);
  assert.ok(!headers.includes('unsafe-inline') && !headers.includes('unsafe-eval'));
  assert.match(headers, /\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
  assert.ok(read(b, '_redirects').length > 0);
  const page = read(b, 'index.html');
  assert.ok(!/ on[a-z]+="/.test(page.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '')), 'an inline event handler');
  for (const rel of ['alternate" type="application/rss+xml"', 'alternate" type="application/feed+json"', 'canonical"', 'license"']) assert.ok(page.includes(`<link rel="${rel}`), rel);
  for (const prop of ['og:title', 'og:description', 'og:url', 'og:site_name', 'og:image', 'og:image:width', 'og:image:alt', 'og:type']) assert.ok(page.includes(`<meta property="${prop}"`), prop);
  assert.ok(page.includes('<a class="skip" href="#main">') && page.includes('<main id="main"'));
});

test('consent: the decision, case by case', () => {
  const base = { mode: 'ask_in_europe', europe: false, gpc: false, stored: null };
  assert.equal(decide(base), 'load');
  assert.equal(decide({ ...base, europe: true }), 'ask');
  assert.equal(decide({ ...base, mode: 'ask_everyone' }), 'ask');
  assert.equal(decide({ ...base, gpc: true }), 'blocked');
  assert.equal(decide({ ...base, europe: true, gpc: true }), 'blocked');
  assert.equal(decide({ ...base, europe: true, stored: 'yes' }), 'load');
  assert.equal(decide({ ...base, stored: 'no' }), 'blocked');
  assert.equal(decide({ ...base, gpc: true, stored: 'yes' }), 'load', 'a choice the visitor made here outranks the browser signal');
  for (const z of ['Europe/Berlin', 'Europe/London', 'Atlantic/Reykjavik', 'Atlantic/Canary', 'Asia/Nicosia', 'Indian/Reunion', 'America/Martinique', 'Africa/Ceuta']) assert.equal(inEurope(z), true, z);
  for (const z of ['', undefined, 'UTC', 'Etc/UTC', 'Etc/Unknown', 'GMT']) assert.equal(inEurope(z), true, `an unknown zone asks: ${z}`);
  for (const z of ['America/New_York', 'Asia/Tokyo', 'Atlantic/Bermuda', 'America/Sao_Paulo', 'Africa/Cairo']) assert.equal(inEurope(z), false, z);
});

test('consent: the script in the page is the tested decision, word for word', () => {
  const script = gateScript();
  assert.ok(script.includes(decide.toString()) && script.includes(inEurope.toString()));
  assert.doesNotThrow(() => new Function(script));
  assert.ok(!/document\.write|eval\(|innerHTML/.test(script));
});

test('reading time is never zero', () => {
  assert.equal(readingMinutes(0), 1);
  assert.equal(readingMinutes(690), 3);
});

test('a heading or a short line takes emphasis and links, never a block', () => {
  assert.equal(inlineMarkdown('Find where it *goes*'), 'Find where it <em>goes</em>');
  assert.equal(inlineMarkdown('1. Audit first'), '1. Audit first');
  assert.equal(inlineMarkdown('# Hello'), '# Hello');
  assert.equal(inlineMarkdown('one\n\ntwo'), 'one two');
  assert.equal(inlineMarkdown(2026), '2026');
  assert.equal(inlineMarkdown('<b>x</b> [bad](javascript:alert(1))'), '&lt;b&gt;x&lt;/b&gt; bad');
});

test('dates: a day, a time with no zone and a time with a zone are all read the same way on any machine', () => {
  assert.equal(isoFull('2026-11-03'), '2026-11-03T00:00:00Z');
  assert.equal(isoFull('2026-11-03T09:00:00'), '2026-11-03T09:00:00Z');
  assert.equal(isoFull('2026-11-03 09:00'), '2026-11-03T09:00:00Z');
  assert.equal(isoFull('2026-11-03T09:00:00+02:00'), '2026-11-03T07:00:00Z');
  assert.throws(() => isoFull('next week'), /Not a date/);
});

test('a blank line inside a code block survives; blank lines between tags do not', () => {
  const page = shell({ lang: 'en', head: raw('<title>t</title>'), header: '', main: raw('<pre><code>a\n\n\nb</code></pre>\n\n\n<p>x</p>'), footer: '', bodyClass: '' });
  assert.ok(String(page).includes('<pre><code>a\n\n\nb</code></pre>'));
  assert.ok(!String(page).replace(/<pre[\s\S]*?<\/pre>/, 'PRE').includes('\n\n'));
});

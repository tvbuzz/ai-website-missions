// The scorecard: each scoring rule on made-up inputs, then the whole card on a site built here,
// twice, to show that schema, feeds and links give the same number on every run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import {
  logNormalScore, SPEED_CURVES, scorePageSpeed, scoreSpeed, scoreSchema, scoreFeeds, scoreLinks,
  parseRobots, looksLikeArticle, normalise, pickSpeedPages, scoreSite, clsOf, ROBOT_AGENTS,
  isIsoDate, scoreBasics, isFeedPost, publishedOf, isLocalAddress,
} from '../check/scorecard.js';
import { renderMarkdown, serveFolder, speedFigures } from '../bin/scorecard.js';
import { minimal, tmp, browserTests, root } from './helpers.js';

const { chromium, skip, need } = browserTests();

test('the speed curve is Lighthouse\'s: 0.9 at p10, 0.5 at the median, falling after', () => {
  const c = SPEED_CURVES.lcp;
  assert.equal(Math.round(logNormalScore(c, c.p10) * 100), 90);
  assert.equal(Math.round(logNormalScore(c, c.median) * 100), 50);
  assert.equal(logNormalScore(c, 0), 1);
  assert.ok(logNormalScore(c, 20000) < 0.05);
  assert.ok(logNormalScore(c, 1000) > logNormalScore(c, 2000));
  assert.equal(Object.values(SPEED_CURVES).reduce((s, x) => s + x.weight, 0), 100);
});

test('a page\'s speed takes the median of its runs, and the site the mean of its pages', () => {
  const fast = { fcp: 500, lcp: 600, tbt: 0, cls: 0, bytes: 50000 };
  const slow = { fcp: 6000, lcp: 9000, tbt: 2000, cls: 0.5, bytes: 9e6 };
  assert.equal(scorePageSpeed([fast, fast, slow]).score, 100);
  assert.ok(scorePageSpeed([slow, slow, fast]).score < 10);
  const site = scoreSpeed([{ url: 'a', runs: [fast] }, { url: 'b', runs: [slow] }]);
  assert.equal(site.score, Math.round((100 + scorePageSpeed([slow]).score) / 2));
  assert.equal(site.parts.length, 5);
  assert.equal(scoreSpeed([]).score, 0);
  // Nothing painted, nothing measured: no points for it.
  assert.equal(scorePageSpeed([{ fcp: 0, lcp: 0, tbt: 0, cls: 0, bytes: 0 }]).score, 55);
});

test('layout shift is the largest session window, not the sum of all shifts', () => {
  assert.equal(clsOf([]), 0);
  // Five shifts of 0.03, two seconds apart: five windows of 0.03.
  assert.equal(clsOf([[0, 0.03], [2000, 0.03], [4000, 0.03], [6000, 0.03], [8000, 0.03]]), 0.03);
  // Three close together make one window.
  assert.equal(Math.round(clsOf([[0, 0.05], [300, 0.05], [600, 0.05], [5000, 0.01]]) * 100) / 100, 0.15);
});

const ORG = { '@type': 'Organization', '@id': 'https://x.example/#org', name: 'X', url: 'https://x.example/', logo: 'https://x.example/l.png', sameAs: ['https://social.example/x'], email: 'hi@x.example', description: 'We do X.' };
const SITE = { '@type': 'WebSite', '@id': 'https://x.example/#site', name: 'X', url: 'https://x.example/', publisher: { '@id': 'https://x.example/#org' } };
const graph = (...nodes) => JSON.stringify({ '@context': 'https://schema.org', '@graph': nodes });
const crumbs = { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: 'https://x.example/' }, { '@type': 'ListItem', position: 2, name: 'Here' }] };
const goodPages = () => [
  { url: 'https://x.example/', path: '/', isHome: true, jsonld: [graph(ORG, SITE, { '@type': 'WebPage', '@id': 'https://x.example/#page', isPartOf: { '@id': 'https://x.example/#site' } })] },
  { url: 'https://x.example/about/', path: '/about/', jsonld: [graph(ORG, SITE, { '@type': 'AboutPage', '@id': 'https://x.example/about/#page', isPartOf: { '@id': 'https://x.example/#site' } }, crumbs)] },
  { url: 'https://x.example/blog/a/', path: '/blog/a/', isArticle: true, jsonld: [graph(ORG, SITE, crumbs, { '@type': 'BlogPosting', headline: 'A', datePublished: '2026-01-01', dateModified: '2026-01-02', image: 'https://x.example/a.png', author: { '@type': 'Person', name: 'Ann', url: 'https://x.example/about/ann/' }, publisher: { '@id': 'https://x.example/#org' } })] },
];

test('schema: a complete, wired graph scores 100; each fault costs its part', () => {
  assert.equal(scoreSchema(goodPages()).score, 100);
  const noData = goodPages();
  noData[1].jsonld = [];
  const s1 = scoreSchema(noData);
  assert.ok(s1.score < 100);
  assert.equal(s1.parts.find((p) => p.name === 'Pages that carry JSON-LD').value, '2 of 3');
  const dangling = goodPages();
  dangling[0].jsonld = [graph(ORG, { '@type': 'WebPage', isPartOf: { '@id': 'https://x.example/#nowhere' } })];
  const s2 = scoreSchema(dangling);
  assert.ok(s2.pages[0].faults.some((f) => /no node on any page defines/.test(f)));
  // A reference to a node that another page defines is linked data, not a fault.
  const across = goodPages();
  across[2].jsonld = [graph(ORG, SITE, crumbs, { '@type': 'BlogPosting', headline: 'A', datePublished: '2026-01-01', dateModified: '2026-01-02', image: 'i', author: { '@type': 'Person', name: 'Ann' }, isPartOf: { '@id': 'https://x.example/about/#page' } })];
  const s4 = scoreSchema(across);
  assert.deepEqual(s4.pages[2].faults, []);
  assert.deepEqual(s4.pages[2].crossPage, ['https://x.example/about/#page']);
  // A second organisation (an author team) is not the business, and may have its own id.
  const team = goodPages();
  team[2].jsonld = [graph(ORG, SITE, crumbs, { '@type': 'BlogPosting', headline: 'A', datePublished: '2026-01-01', dateModified: '2026-01-02', image: 'i', author: { '@type': 'Organization', '@id': 'https://x.example/#team', name: 'X Research' }, publisher: { '@id': 'https://x.example/#org' } })];
  assert.equal(scoreSchema(team).parts.find((p) => p.name.startsWith('The business has one')).points, 5);
  const bare = goodPages();
  bare[2].jsonld = [graph(ORG, { '@type': 'BlogPosting', headline: 'A' })];
  const s3 = scoreSchema(bare);
  assert.equal(s3.parts.find((p) => p.name.startsWith('Articles carry')).points, 0);
  const broken = goodPages();
  broken[0].jsonld = ['{ not json'];
  assert.ok(scoreSchema(broken).pages[0].faults.includes('a JSON-LD block is not valid JSON'));
  // A specific LocalBusiness type is the business too.
  const dentist = goodPages().map((p) => ({ ...p, jsonld: p.jsonld.map((t) => t.replaceAll('"@type":"Organization"', '"@type":"Dentist"')) }));
  assert.equal(scoreSchema(dentist).score, 100);
  // A site with no articles is not marked down for their missing data.
  const noBlog = goodPages().slice(0, 2);
  assert.equal(scoreSchema(noBlog).parts.find((p) => p.name.startsWith('Articles carry')).na, true);
  assert.equal(scoreSchema(noBlog).score, 100);
  // A bare page type on every page earns little.
  const stub = goodPages().map((p) => ({ ...p, jsonld: ['{"@context":"https://schema.org","@type":"WebPage"}'] }));
  assert.ok(scoreSchema(stub).score <= 30, String(scoreSchema(stub).score));
  const noLogo = goodPages().map((p) => ({ ...p, jsonld: p.jsonld.map((t) => t.replace('"logo":"https://x.example/l.png",', '')) }));
  assert.equal(scoreSchema(noLogo).parts.find((p) => p.name.startsWith('The business named')).points, 16);
});

test('schema dates must be real ISO 8601 dates, not only present', () => {
  for (const ok of ['2026-01-31', '2026-01-31T09:30:00Z', '2026-01-31T09:30+01:00', '2026-01-31T09:30:00.123-05:00', '2011', '2011-05']) assert.equal(isIsoDate(ok), true, ok);
  for (const bad of ['banana', 'sometime', '31/01/2026', '2026-02-30', '2026-13-01', '2026-01-31T25:00', 'Jan 31, 2026', '', 2026, null]) assert.equal(isIsoDate(bad), false, String(bad));
  const banana = goodPages().map((p) => ({ ...p, jsonld: p.jsonld.map((t) => t.replace('"datePublished":"2026-01-01"', '"datePublished":"banana"').replace('"dateModified":"2026-01-02"', '"dateModified":"sometime"')) }));
  const s = scoreSchema(banana);
  assert.ok(s.score < scoreSchema(goodPages()).score, String(s.score));
  assert.ok(s.pages[2].faults.includes('a datePublished that is not an ISO 8601 date'));
  assert.equal(s.parts.find((p) => p.name.startsWith('Articles carry')).points, 0);
  assert.equal(s.parts.find((p) => p.name.startsWith('Pages whose data')).value, '2 of 3');
  // A founding year is a date.
  const founded = goodPages().map((p) => ({ ...p, jsonld: p.jsonld.map((t) => t.replace('"description":"We do X."', '"description":"We do X.","foundingDate":"2012"')) }));
  assert.equal(scoreSchema(founded).score, 100);
});

test('schema: article authors score as people with a profile, a name only counts half', () => {
  const author = (a) => goodPages().map((p) => (p.isArticle ? { ...p, jsonld: [p.jsonld[0].replace(/"author":\{[^}]*\}/, `"author":${JSON.stringify(a)}`)] } : p));
  const pts = (pages) => scoreSchema(pages).parts.find((p) => p.name.startsWith('Article authors'));
  assert.equal(pts(goodPages()).points, 10);
  assert.equal(pts(author({ '@type': 'Person', name: 'Ann' })).points, 5);
  assert.equal(pts(author({ '@type': 'Person', name: 'Ann', sameAs: ['https://social.example/ann'] })).points, 10);
  assert.equal(pts(author({ '@type': 'Organization', name: 'X' })).points, 0);
  assert.equal(pts(author({ '@id': 'https://x.example/#org' })).points, 0);
  // A person given by @id, defined on another page, is read there.
  const byRef = author({ '@id': 'https://x.example/#ann' });
  byRef[1].jsonld.push(graph({ '@type': 'Person', '@id': 'https://x.example/#ann', name: 'Ann', url: 'https://x.example/about/ann/' }));
  assert.equal(pts(byRef).points, 10);
  // Richer types are counted, not scored.
  assert.equal(scoreSchema(goodPages()).richness.Person, 1);
  assert.equal(scoreSchema(goodPages()).richness.FAQPage, 0);
});

const basicPage = (over = {}) => ({ url: 'https://x.example/', basics: { title: 'Home - X', description: 'What X does.', h1s: ['X'], lang: 'en-GB', imgs: 2, imgsWithAlt: 2, shareTitle: 'X', shareImage: 'https://x.example/s.jpg', ...over } });

test('page basics: a complete site scores 100; each missing basic costs its part; a stripped site keeps only the picture points of a page with no pictures', () => {
  const site = [basicPage(), basicPage({ title: 'About - X', description: 'Who X are.' }), basicPage({ title: 'Blog - X', description: 'What X writes.', imgs: 0, imgsWithAlt: 0 })];
  assert.equal(scoreBasics(site).score, 100);
  const part = (pages, name) => scoreBasics(pages).parts.find((p) => p.name.startsWith(name));
  const one = (over) => [basicPage(over), ...site.slice(1)];
  assert.ok(part(one({ title: '  ' }), 'Each page has a title').points < 20);
  assert.ok(part(one({ description: '' }), 'Each page has a meta').points < 15);
  assert.ok(part(one({ h1s: [] }), 'Each page has one main').points < 15);
  assert.ok(part(one({ h1s: ['A', 'B'] }), 'Each page has one main').points < 15);
  assert.ok(part(one({ h1s: [' '] }), 'Each page has one main').points < 15);
  assert.ok(part(one({ lang: '' }), 'Each page declares').points < 10);
  assert.ok(part(one({ lang: 'english please' }), 'Each page declares').points < 10);
  assert.equal(part(one({ imgsWithAlt: 1 }), 'Pictures carry').points, 12.5);
  assert.equal(part(one({ shareImage: '' }), 'Each page has a share').points, round1(15 * (1 - 2 / 9)));
  // Two pages with one title: neither is distinct.
  assert.equal(part([basicPage(), basicPage({ description: 'Other.' }), site[2]], 'Titles are distinct').value, '1 of 3');
  const stripped = site.map((p) => ({ ...p, basics: { title: '', description: '', h1s: [], lang: '', imgs: p.basics.imgs, imgsWithAlt: 0, shareTitle: '', shareImage: '' } }));
  // Everything gone but the third page's picture part: it has no pictures, so none lacks its text (15 / 3).
  assert.equal(scoreBasics(stripped).score, 5);
  assert.equal(scoreBasics([]).score, 0);
});
const round1 = (n) => Math.round(n * 10) / 10;

// A scored site as scoreSite returns it, small enough to read: its page basics section, the
// paint and weight figures beside the speed score, and the limits and hosts the crawl reports.
const reportOf = (over = {}) => {
  const sec = (score, name, value) => ({ score, parts: [{ name, max: 10, points: score / 10, value, note: '' }] });
  return {
    label: 'x', kind: 'k', home: 'http://127.0.0.1:9/', readAt: 'now', pages: 2, articles: 0, aliases: [], capped: false, maxPages: 600, targetsSkipped: 0, maxTargets: 1500, notAsked: [],
    scores: { speed: 100, schema: 90, feeds: 100, links: 100, basics: 80 },
    speed: { ...sec(100, 'First paint (FCP)', 700), pages: [{ url: 'http://127.0.0.1:9/', score: 100, metrics: { fcp: 700, lcp: 900, tbt: 0, cls: 0, bytes: 9 * 1024 } }, { url: 'http://127.0.0.1:9/a/', score: 100, metrics: { fcp: 700, lcp: 1100, tbt: 0, cls: 0, bytes: 49 * 1024 } }], requests: [] },
    schema: { ...sec(90, 'The business has one @id on every page', 'https://x.example/#org\nInjected | row'), pages: [] },
    feeds: sec(100, 'Each item\'s address answers', '6 of 6'), links: { ...sec(100, 'Internal links that answer', '9 of 9'), broken: [], orphans: [] },
    basics: sec(80, 'Each page has a title', '2 of 2'),
    ...over,
  };
};

test('the report shows page basics, and the paint and weight figures beside the speed score', () => {
  const r = reportOf();
  assert.deepEqual(speedFigures(r), { lcp: '1000 ms', weight: '9 to 49 KB' });
  const md = renderMarkdown([r]);
  assert.match(md, /\| x \| 100 \| 90 \| 100 \| 100 \| 390 \| 390 \| 80 \| 1000 ms \| 9 to 49 KB \| 2 \| k \|/);
  assert.match(md, /### Page basics: 80 of 100\n\n\| Part \| Points \| Of \| Found \| How \|\n\|---\|---\|---\|---\|---\|\n\| Each page has a title \| 8 \| 10 \| 2 of 2 \|  \|/);
  assert.match(md, /\*\*Page basics\*\*/);
});

test('a line break in a page\'s own text cannot split a row of the report', () => {
  const md = renderMarkdown([reportOf()]);
  const row = md.split('\n').find((l) => l.startsWith('| The business has one @id'));
  assert.equal(row, '| The business has one @id on every page | 9 | 10 | https://x.example/#org Injected \\| row |  |');
});

test('the report says when the crawl stopped at a limit, and which hosts were not asked', () => {
  const quiet = renderMarkdown([reportOf()]);
  assert.doesNotMatch(quiet, /limit of|not asked/);
  const md = renderMarkdown([reportOf({ capped: true, maxPages: 50, targetsSkipped: 12, notAsked: ['http://elsewhere.example/sitemap.xml'] })]);
  assert.match(md, /The crawl stopped at its limit of 50 pages/);
  assert.match(md, /12 internal link targets beyond the limit of 1500 were not checked/);
  assert.match(md, /not asked, since a site on this machine is scored without leaving it \(1\): http:\/\/elsewhere\.example\/sitemap\.xml/);
});

test('a count that is not a whole number of 1 or more is refused, not taken as no limit', () => {
  for (const [flag, v] of [['--max-pages', 'abc'], ['--max-pages', '0'], ['--speed-pages', '2.5'], ['--runs', '-1']]) {
    const r = spawnSync(process.execPath, [path.join(root, 'bin', 'scorecard.js'), 'x', `${flag}=${v}`], { encoding: 'utf8' });
    assert.equal(r.status, 2, `${flag} ${v}`);
    assert.match(r.stderr, new RegExp(`${flag} takes a whole number of 1 or more`));
  }
});

test('rounding never hides a miss: a part is whole, and a score 100, only when nothing was lost', () => {
  // One broken link among 2,000 targets: 29.85 of 30 would round to 30, and the score to 100.
  const many = new Map(Array.from({ length: 2000 }, (_, i) => [`https://x.example/${i}/`, i ? 200 : 404]));
  const l = scoreLinks(crawlOf({ targets: many }));
  assert.equal(l.parts.find((p) => p.name === 'Internal links that answer').points, 29.9);
  assert.equal(l.score, 99);
  // Nothing lost: 100.
  assert.equal(scoreLinks(crawlOf()).score, 100);
  // A share that is whole but for floating point is whole.
  const seven = Array.from({ length: 7 }, (_, i) => basicPage({ title: `T${i}`, description: `D${i}` }));
  assert.equal(scoreBasics(seven).score, 100);
  // Speed keeps Lighthouse's rounding: a page a hair under every curve's top still scores 100.
  assert.equal(scorePageSpeed([{ fcp: 900, lcp: 1200, tbt: 0, cls: 0.001, bytes: 20000 }]).score, 100);
});

const item = (n) => ({ title: `T${n}`, link: `https://x.example/blog/${n}/`, id: `g${n}`, date: 'Mon, 01 Jun 2026 00:00:00 +0000', content: true, author: true, categories: 1 });
const feedOf = (items) => ({ url: 'https://x.example/feed.xml', status: 200, parsed: { kind: 'rss', channel: { title: 'X', link: 'https://x.example/', description: 'd', language: 'en', self: 'https://x.example/feed.xml', updated: 'Mon, 01 Jun 2026 00:00:00 +0000' }, items } });

test('feeds: with no feed found only the pages that name one score (10); a complete feed named everywhere scores 100', () => {
  const pages = [{ url: 'https://x.example/', feedLinks: 1 }, { url: 'https://x.example/blog/1/', feedLinks: 1, isArticle: true, published: '2026-06-01' }];
  assert.equal(scoreFeeds({ feed: null, pages, homeLinked: false }).score, 0 + 10);
  const full = scoreFeeds({ feed: feedOf([item(1)]), pages, itemStatus: new Map([['https://x.example/blog/1/', 200]]), homeLinked: true });
  assert.equal(full.score, 100);
  const unlinked = scoreFeeds({ feed: feedOf([item(1)]), pages: pages.map((p) => ({ ...p, feedLinks: 0 })), itemStatus: new Map([['https://x.example/blog/1/', 200]]), homeLinked: false });
  assert.equal(unlinked.score, 70);
  const bad = scoreFeeds({ feed: { url: 'u', status: 200, parsed: { error: 'not XML' } }, pages, homeLinked: true });
  assert.equal(bad.parts.find((p) => p.name.startsWith('The feed answers')).points, 0);
  const missing = scoreFeeds({ feed: feedOf([item(1)]), pages: [...pages, { url: 'https://x.example/blog/2/', isArticle: true, published: '2026-07-01', feedLinks: 1 }], itemStatus: new Map([['https://x.example/blog/1/', 200]]), homeLinked: true });
  assert.equal(missing.parts.find((p) => p.name.startsWith('The site\'s newest')).value, '0 of the newest 1');
  // An item matched by the address it lands on after a redirect.
  const moved = { ...item(1), link: 'https://x.example/blog/1', final: 'https://x.example/blog/1/' };
  assert.equal(scoreFeeds({ feed: feedOf([moved]), pages, homeLinked: true }).parts.find((p) => p.name.startsWith('The site\'s newest')).value, '1 of the newest 1');
  // An item with no address is not complete.
  assert.equal(scoreFeeds({ feed: feedOf([{ ...item(1), link: '' }]), pages, homeLinked: true }).parts.find((p) => p.name.startsWith('Each item has')).points, 0);
});

// A built site's pages as the crawl reads them: articles typed "article" under the feed's listing,
// and a case study typed "website" whose data holds an Article with its own, newer, date.
const articlePage = (slug, date) => ({ url: `https://x.example/insights/${slug}/`, path: `/insights/${slug}/`, ogType: 'article', feedLinks: 1, published: date,
  jsonld: [graph(ORG, { '@type': 'BlogPosting', headline: slug, datePublished: date })] });
const caseStudy = (slug, date) => ({ url: `https://x.example/case-studies/${slug}/`, path: `/case-studies/${slug}/`, ogType: 'website', feedLinks: 1,
  jsonld: [graph(ORG, { '@type': 'Article', headline: slug, datePublished: date })] });
const insightsFeed = (slugs) => {
  const f = feedOf(slugs.map((s, i) => ({ ...item(i), link: `https://x.example/insights/${s}/` })));
  f.parsed.channel.link = 'https://x.example/insights/';
  return f;
};

test('feeds: a dated case study is not an article missing from a feed of articles', () => {
  const slugs = ['a', 'b', 'c'];
  const pages = [
    { url: 'https://x.example/', path: '/', feedLinks: 1, ogType: 'website' },
    ...slugs.map((s, i) => articlePage(s, `2026-0${i + 1}-01T00:00:00Z`)),
    caseStudy('roof', '2026-11-19T00:00:00Z'),
  ];
  for (const p of pages) { p.isArticle = looksLikeArticle(p); p.published = publishedOf(p); }
  // The case study's data holds an Article, so the schema parts read it as one ...
  assert.equal(pages[4].isArticle, true);
  assert.equal(pages[4].published, '2026-11-19T00:00:00Z');
  // ... but it says of itself that it is no article, so the feed is not asked to carry it.
  assert.equal(isFeedPost(pages[4], '/insights/'), false);
  const status = new Map(slugs.map((s) => [`https://x.example/insights/${s}/`, 200]));
  const s = scoreFeeds({ feed: insightsFeed(slugs), pages, itemStatus: status, homeLinked: true });
  assert.equal(s.parts.find((p) => p.name.startsWith('The site\'s newest')).value, '3 of the newest 3');
  assert.equal(s.score, 100);
  // A newer article left out of the feed is still missed, and the score shows it.
  const newer = [...pages, articlePage('d', '2026-12-01T00:00:00Z')];
  const m = scoreFeeds({ feed: insightsFeed(slugs), pages: newer, itemStatus: status, homeLinked: true });
  assert.equal(m.parts.find((p) => p.name.startsWith('The site\'s newest')).value, '2 of the newest 3');
  assert.equal(m.score, 97);
});

test('feeds: a post is a page typed article, or one level under the feed\'s own listing', () => {
  assert.equal(isFeedPost({ path: '/case-studies/x/', ogType: 'article' }, '/insights/'), true);
  assert.equal(isFeedPost({ path: '/case-studies/x/', ogType: 'website', isArticle: true }, '/insights/'), false);
  // Under the listing, even typed otherwise: the feed names that listing as its own.
  assert.equal(isFeedPost({ path: '/insights/x/', ogType: 'website' }, '/insights/'), true);
  assert.equal(isFeedPost({ path: '/insights/x/', ogType: 'website' }, '/insights'), true);
  assert.equal(isFeedPost({ path: '/insights/topics/pricing/', ogType: 'website' }, '/insights/'), false);
  assert.equal(isFeedPost({ path: '/insights/', ogType: 'website' }, '/insights/'), false);
  // A feed whose listing is the home page names no listing of posts.
  assert.equal(isFeedPost({ path: '/about/', ogType: 'website' }, '/'), false);
  // With no Open Graph type, the page is read as before: its data or a blog-like address.
  assert.equal(isFeedPost({ path: '/blog/x/' }, null), true);
  assert.equal(isFeedPost({ path: '/work/x/', jsonld: ['{"@type":"BlogPosting"}'] }, null), true);
  assert.equal(isFeedPost({ path: '/work/x/' }, null), false);
  // The date is the article's own, not that of whatever node comes first.
  const related = graph({ '@type': 'ItemList', itemListElement: [{ '@type': 'Event', datePublished: '2020-01-01' }] }, { '@type': 'BlogPosting', datePublished: '2026-05-01' });
  assert.equal(publishedOf({ jsonld: [related] }), '2026-05-01');
  assert.equal(publishedOf({ published: '2026-06-01', jsonld: [related] }), '2026-06-01');
  assert.equal(publishedOf({ jsonld: ['{ not json "datePublished": "2026-07-01"'] }), '2026-07-01');
  assert.equal(publishedOf({ jsonld: [] }), null);
});

const crawlOf = (over = {}) => ({
  pages: [
    { url: 'https://x.example/', status: 200, depth: 0, canonical: 'https://x.example/', canonicalStatus: 200, contextualLinks: 4 },
    { url: 'https://x.example/a/', status: 200, depth: 1, canonical: 'https://x.example/a/', canonicalStatus: 200, contextualLinks: 3 },
  ],
  targets: new Map([['https://x.example/', 200], ['https://x.example/a/', 200]]),
  sitemap: { found: true, parsed: true, urls: [{ loc: 'https://x.example/', lastmod: '2026-01-01', status: 200 }, { loc: 'https://x.example/a/', lastmod: '2026-01-01', status: 200 }] },
  robots: { status: 200, blocksAll: false, namesSitemap: true },
  ...over,
});

test('links: a clean site scores 100; broken links, orphans and a closed draft cost their parts', () => {
  assert.equal(scoreLinks(crawlOf()).score, 100);
  const broken = scoreLinks(crawlOf({ targets: new Map([...crawlOf().targets, ['https://x.example/gone/', 404]]) }));
  assert.ok(broken.score < 100);
  assert.deepEqual(broken.broken, [{ url: 'https://x.example/gone/', status: 404 }]);
  const orphan = crawlOf();
  orphan.sitemap.urls.push({ loc: 'https://x.example/lost/', lastmod: '2026-01-01', status: 200 });
  const o = scoreLinks(orphan);
  assert.deepEqual(o.orphans, ['https://x.example/lost/']);
  // A sitemap entry that redirects to a reached page is no orphan.
  const movedEntry = crawlOf({ finals: new Map([['https://x.example/b', 'https://x.example/a/']]) });
  movedEntry.sitemap.urls.push({ loc: 'https://x.example/b', final: 'https://x.example/a/', lastmod: '2026-01-01', status: 200, redirected: true });
  assert.deepEqual(scoreLinks(movedEntry).orphans, []);
  const draft = crawlOf({ robots: { status: 200, blocksAll: true, namesSitemap: false, crawlers: ROBOT_AGENTS.map((agent) => ({ agent, allowed: false })) }, sitemap: { found: true, parsed: true, urls: [] } });
  draft.pages.forEach((p) => { p.noindex = true; p.robotsBlocked = true; });
  const d = scoreLinks(draft);
  assert.ok(d.score < 70);
  // Every point the closed draft loses is the gate's: the way in (19), and what only listed
  // addresses earn, since a closed site lists none (18).
  assert.equal(d.draftGatePoints, 37);
  assert.equal(100 - d.score, Math.round(d.draftGatePoints));
  // An open site with an empty sitemap loses those 18 points too, and none of them is a gate's.
  const bare = scoreLinks(crawlOf({ robots: { status: 200, blocksAll: false, namesSitemap: false }, sitemap: { found: true, parsed: true, urls: [] } }));
  assert.equal(bare.draftGatePoints, 0);
  assert.ok(bare.score <= 100 - 18);
  // A closed draft whose sitemap still lists its pages loses those points on its own faults, not the gate's.
  const listedDraft = crawlOf({ robots: { status: 200, blocksAll: true, namesSitemap: false, crawlers: ROBOT_AGENTS.map((agent) => ({ agent, allowed: false })) } });
  listedDraft.pages.forEach((p) => { p.noindex = true; p.robotsBlocked = true; });
  const ld = scoreLinks(listedDraft);
  assert.equal(ld.draftGatePoints, 19);
  assert.ok(ld.parts.find((x) => x.name.startsWith('The robots file names')).draftGate !== true);
  // A closed draft of this generator, whose sitemap lists nothing, has its orphans measured
  // against the pages its build.json lists: no longer unmeasured, and no longer the gate's.
  const orphanPart = (r) => r.parts.find((x) => x.name.startsWith('No orphan pages'));
  assert.match(orphanPart(d).value, /unmeasured/);
  const pagesOf = (c) => c.pages.map((p) => p.url);
  const fromBuild = { ...draft, listed: pagesOf(draft) };
  const fb = scoreLinks(fromBuild);
  assert.deepEqual(fb.orphans, []);
  assert.equal(orphanPart(fb).points, orphanPart(fb).max);
  assert.notEqual(orphanPart(fb).draftGate, true);
  assert.equal(fb.draftGatePoints, 37 - 5, 'the orphan count is measured, so its half lost is no longer the gate\'s');
  const lost = scoreLinks({ ...draft, listed: [...pagesOf(draft), 'https://x.example/lost/'] });
  assert.deepEqual(lost.orphans, ['https://x.example/lost/']);
  assert.ok(orphanPart(lost).points < orphanPart(lost).max);
  // A sitemap that lists pages is compared with as before, whatever the build lists.
  assert.deepEqual(scoreLinks({ ...orphan, listed: pagesOf(orphan) }).orphans, ['https://x.example/lost/']);
});

test('robots: the "*" group, the longest rule winning, and a shut site', () => {
  const r = parseRobots('User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private/\nAllow: /private/open/\nSitemap: https://x.example/sitemap.xml');
  assert.equal(r.blocksAll, false);
  assert.equal(r.allowed('/private/x'), false);
  assert.equal(r.allowed('/private/open/x'), true);
  assert.deepEqual(r.sitemaps, ['https://x.example/sitemap.xml']);
  assert.equal(parseRobots('User-agent: *\nDisallow: /').blocksAll, true);
  assert.equal(parseRobots('User-agent: *\nDisallow:').blocksAll, false);
  assert.equal(parseRobots('').blocksAll, false);
  // A crawler obeys only the group that names it.
  const ai = parseRobots('User-agent: GPTBot\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /\n\nUser-agent: *\nDisallow: /');
  assert.deepEqual(ai.crawlers.filter((c) => c.allowed).map((c) => c.agent), ['Googlebot']);
  assert.equal(ai.allowed('/x', 'Googlebot'), true);
  assert.equal(ai.allowed('/x', 'ClaudeBot'), false);
});

test('articles, addresses and the pages chosen for speed', () => {
  assert.equal(looksLikeArticle({ path: '/blog/some-post/' }), true);
  assert.equal(looksLikeArticle({ path: '/blog/topics/pricing/' }), false);
  assert.equal(looksLikeArticle({ path: '/blog/page/2/' }), false);
  assert.equal(looksLikeArticle({ path: '/pricing', ogType: 'article' }), true);
  assert.equal(looksLikeArticle({ path: '/pricing' }), false);
  assert.equal(looksLikeArticle({ path: '/blog/tags' }), false);
  assert.equal(normalise('/pricing?ref=nav', 'http://127.0.0.1:9/'), 'http://127.0.0.1:9/pricing');
  assert.equal(normalise('/pricing?utm_source=a&utm_medium=b#top', 'http://127.0.0.1:9/'), 'http://127.0.0.1:9/pricing');
  // Any other query is a page of its own, sorted so that one page has one address.
  assert.equal(normalise('/blog/?page=2', 'http://127.0.0.1:9/'), 'http://127.0.0.1:9/blog/?page=2');
  assert.equal(normalise('/shop?b=2&utm_source=x&a=1', 'http://127.0.0.1:9/'), 'http://127.0.0.1:9/shop?a=1&b=2');
  assert.equal(isLocalAddress('http://127.0.0.1:9/'), true);
  assert.equal(isLocalAddress('http://localhost:3000/'), true);
  assert.equal(isLocalAddress('https://x.example/'), false);
  assert.equal(normalise('', 'http://127.0.0.1:9/feed.xml'), null);
  assert.equal(normalise('articles/index.html#top', 'http://127.0.0.1:9/'), 'http://127.0.0.1:9/articles/');
  assert.equal(normalise('https://x.example/a/', 'http://127.0.0.1:9/', [{ from: 'https://x.example', to: 'http://127.0.0.1:9' }]), 'http://127.0.0.1:9/a/');
  assert.equal(normalise('mailto:a@x.example', 'http://127.0.0.1:9/'), null);
  const pages = [
    { url: 'h/', path: '/', depth: 0, isHome: true }, { url: 'h/a/', path: '/a/', depth: 1 }, { url: 'h/a/b/', path: '/a/b/', depth: 2 },
    { url: 'h/blog/', path: '/blog/', depth: 1 }, { url: 'h/blog/p/', path: '/blog/p/', depth: 2 },
  ];
  assert.deepEqual(pickSpeedPages(pages, 6), ['h/', 'h/a/', 'h/blog/', 'h/blog/p/']);
});

test('the report names every site and says how each score is made', () => {
  const md = renderMarkdown([{ label: 'gone', error: 'the home page answered 403' }]);
  assert.match(md, /\| gone \| - \| - \| - \| - \| - \| - \| - \| - \| - \| - \| not scored: the home page answered 403 \|/);
  assert.match(md, /## How each score is made/);
});

test('the whole card, twice, on a site built here: the same schema, feeds and links each time', { skip, timeout: 240000 }, async () => {
  need();
  const b = await buildSite({ siteDir: minimal, outDir: tmp('scorecard'), quiet: true });
  const server = await startServer({ dir: b.out, withLeadStore: false });
  try {
    const one = await scoreSite({ chromium, home: `${server.url}/`, label: 'one', speedPages: 2, runs: 1 });
    const two = await scoreSite({ chromium, home: `${server.url}/`, label: 'two', speedPages: 2, runs: 1 });
    for (const k of ['speed', 'schema', 'feeds', 'links']) assert.ok(one.scores[k] >= 0 && one.scores[k] <= 100, k);
    for (const k of ['schema', 'feeds', 'links']) assert.deepEqual(one[k].parts, two[k].parts, k);
    // Every page but the 404 and the thank-you page, which only a sent form leads to.
    assert.equal(one.pages, b.manifest.pages.filter((p) => !['notfound', 'thanks'].includes(p.kind)).length);
    assert.equal(one.links.broken.length, 0);
    assert.equal(one.feeds.parts.find((p) => p.name.startsWith('The feed answers')).points, 10);
    assert.ok(one.speed.pages.length === 2 && one.speed.pages.every((p) => p.metrics.lcp > 0));
    assert.equal(one.aliases[0].from, b.site.origin);
    assert.ok(one.basics.parts.find((p) => p.name === 'Each page has a title').points === 20, 'every built page has a title');
    for (const k of ['basics']) assert.deepEqual(one[k].parts, two[k].parts, k);
  } finally { await server.close(); }

  // A broken link planted in a copy of the build is found, and costs links points.
  const about = path.join(b.pub, 'about', 'index.html');
  fs.writeFileSync(about, fs.readFileSync(about, 'utf8').replace('</main>', '<p><a href="/no-such-page/">gone</a></p></main>'));
  const plain = await serveFolder(b.pub);
  try {
    const r = await scoreSite({ chromium, home: `${plain.url}/`, label: 'planted', speedPages: 1, runs: 1 });
    assert.ok(r.links.broken.some((x) => x.url.endsWith('/no-such-page/') && x.status === 404));
  } finally { await plain.close(); }

  // A copy stripped of its page basics and given nonsense dates loses points on both.
  const before = await serveFolder(b.pub);
  let built;
  try { built = await scoreSite({ chromium, home: `${before.url}/`, label: 'as built', speedPages: 1, runs: 1 }); } finally { await before.close(); }
  for (const f of fs.readdirSync(b.pub, { recursive: true }).filter((x) => String(x).endsWith('.html'))) {
    const file = path.join(b.pub, String(f));
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
      .replace(/<title>[\s\S]*?<\/title>/g, '').replace(/<meta\s+name="description"[^>]*>/g, '').replace(/<meta\s+(property|name)="(og|twitter):[^"]*"[^>]*>/g, '')
      .replace(/(<html[^>]*?)\s+lang="[^"]*"/, '$1').replace(/<h1(\s[^>]*)?>/g, '<p$1>').replace(/<\/h1>/g, '</p>').replace(/(<img[^>]*?)\s+alt="[^"]*"/g, '$1')
      .replace(/"datePublished"\s*:\s*"[^"]*"/g, '"datePublished":"banana"').replace(/"dateModified"\s*:\s*"[^"]*"/g, '"dateModified":"sometime"'));
  }
  const spoiled = await serveFolder(b.pub);
  try {
    const r = await scoreSite({ chromium, home: `${spoiled.url}/`, label: 'spoiled', speedPages: 1, runs: 1 });
    assert.ok(r.scores.basics <= 10 && built.scores.basics >= 90, `${built.scores.basics} -> ${r.scores.basics}`);
    assert.ok(r.scores.schema < built.scores.schema, `${built.scores.schema} -> ${r.scores.schema}`);
  } finally { await spoiled.close(); }
});

// A tiny server for the test below: answers from a table of paths, and counts what it is asked.
function tinyServer(routes) {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    const r = routes(server.address().port)[new URL(req.url, 'http://x').pathname];
    if (!r) return res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>gone</title>');
    if (r.location) return res.writeHead(302, { location: r.location }).end();
    return res.writeHead(200, { 'content-type': r.type || 'text/html; charset=utf-8' }).end(r.body);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}`, asked, close: () => new Promise((c) => { server.closeAllConnections?.(); server.close(c); }) })));
}

test('a site served on this machine is scored without asking any other host', { skip, timeout: 120000 }, async () => {
  need();
  // "Elsewhere" stands for any other host: every address the site names there must go unasked.
  const elsewhere = await tinyServer(() => ({ '/sitemap.xml': { body: '<urlset/>', type: 'application/xml' } }));
  const E = elsewhere.url;
  const page = (title, canonical, links = '') => `<!doctype html><html lang="en"><head><title>${title}</title><link rel="canonical" href="${canonical}"><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body><main><h1>${title}</h1>${links}</main></body></html>`;
  const site = await tinyServer(() => ({
    '/': { body: page('Home', 'https://site.example/', `<a href="/a/">a</a> <a href="/go/">go</a> <a href="${E}/outside/">outside</a>`) },
    '/a/': { body: page('A', `${E}/a/`) },
    '/go/': { location: `${E}/landing/` },
    '/robots.txt': { type: 'text/plain', body: `User-agent: *\nAllow: /\nSitemap: https://site.example/sitemap.xml\nSitemap: ${E}/sitemap.xml\n` },
    '/sitemap.xml': { type: 'application/xml', body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://site.example/</loc></url><url><loc>https://site.example/a/</loc></url><url><loc>${E}/elsewhere/</loc></url></urlset>` },
    '/feed.xml': { type: 'application/rss+xml', body: `<?xml version="1.0"?><rss version="2.0"><channel><title>S</title><link>https://site.example/</link><description>d</description><item><title>A</title><link>https://site.example/a/</link><guid>a</guid><pubDate>Mon, 01 Jun 2026 00:00:00 +0000</pubDate></item><item><title>P</title><link>${E}/post/</link><guid>p</guid><pubDate>Mon, 01 Jun 2026 00:00:00 +0000</pubDate></item></channel></rss>` },
  }));
  try {
    const r = await scoreSite({ chromium, home: `${site.url}/`, label: 'local', speedPages: 1, runs: 1 });
    assert.deepEqual(elsewhere.asked, [], 'no request reached the other host');
    for (const u of ['/sitemap.xml', '/elsewhere/', '/post/', '/landing/', '/a/']) assert.ok(r.notAsked.includes(`${E}${u}`), `${u} listed as not asked: ${r.notAsked.join(', ')}`);
    assert.equal(r.pages, 2);
    // The redirect away counts as a link that does not answer here; the report says why.
    assert.ok(r.links.broken.some((b) => b.url === `${site.url}/go/` && b.status === 0));
    assert.match(renderMarkdown([{ ...r, kind: 'k' }]), /not asked, since a site on this machine is scored without leaving it \(5\)/);
  } finally { await site.close(); await elsewhere.close(); }
});

test('a draft build closes itself, and the card says how many points that costs', { skip, timeout: 240000 }, async () => {
  need();
  const b = await buildSite({ siteDir: minimal, outDir: tmp('scorecard-draft'), quiet: true, draft: true });
  const server = await startServer({ dir: b.out, withLeadStore: false });
  try {
    const r = await scoreSite({ chromium, home: `${server.url}/`, label: 'draft', speedPages: 1, runs: 1 });
    assert.equal(r.draft, true);
    assert.ok(r.links.draftGatePoints > 0);
  } finally { await server.close(); }
});

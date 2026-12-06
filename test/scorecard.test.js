// The scorecard: each scoring rule on made-up inputs, then the whole card on a site built here,
// twice, to show that schema, feeds and links give the same number on every run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import {
  logNormalScore, SPEED_CURVES, scorePageSpeed, scoreSpeed, scoreSchema, scoreFeeds, scoreLinks,
  parseRobots, looksLikeArticle, normalise, pickSpeedPages, scoreSite, clsOf, ROBOT_AGENTS,
  isIsoDate, scoreBasics,
} from '../check/scorecard.js';
import { renderMarkdown, serveFolder, speedFigures } from '../bin/scorecard.js';
import { minimal, tmp, browserTests } from './helpers.js';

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

test('page basics: a complete site scores 100; each missing basic costs its part; a stripped site scores 0', () => {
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
  assert.ok(scoreBasics(stripped).score <= 10, String(scoreBasics(stripped).score));
  assert.equal(scoreBasics([]).score, 0);
});
const round1 = (n) => Math.round(n * 10) / 10;

test('the report shows page basics, and the paint and weight figures beside the speed score', () => {
  const r = { label: 'x', kind: 'k', pages: 2, scores: { speed: 100, schema: 90, feeds: 100, links: 100, basics: 80 }, speed: { pages: [{ metrics: { lcp: 900, bytes: 9 * 1024 } }, { metrics: { lcp: 1100, bytes: 49 * 1024 } }] } };
  assert.deepEqual(speedFigures(r), { lcp: '1000 ms', weight: '9 to 49 KB' });
  const md = renderMarkdown([{ label: 'gone', error: 'the home page answered 403' }]);
  assert.match(md, /\| Page basics \|/);
  assert.match(md, /\*\*Page basics\*\*/);
});

const item = (n) => ({ title: `T${n}`, link: `https://x.example/blog/${n}/`, id: `g${n}`, date: 'Mon, 01 Jun 2026 00:00:00 +0000', content: true, author: true, categories: 1 });
const feedOf = (items) => ({ url: 'https://x.example/feed.xml', status: 200, parsed: { kind: 'rss', channel: { title: 'X', link: 'https://x.example/', description: 'd', language: 'en', self: 'https://x.example/feed.xml', updated: 'Mon, 01 Jun 2026 00:00:00 +0000' }, items } });

test('feeds: none found scores 0; a complete feed named everywhere scores 100', () => {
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
  assert.equal(d.draftGatePoints, 19);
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
  assert.match(md, /\| gone \| - \| - \| - \| - \| - \| - \| - \| - \| not scored: the home page answered 403 \|/);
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

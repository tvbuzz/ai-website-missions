// From the tenth join's separate look at the old-site tool: a first redirect that left the public
// web, a redirect rule that could loop a site, a temporary redirect made permanent, a sample that
// emptied any folder it was given, fact ids by position, reads that grew with the square of a
// hostile page or sitemap, and no limit on a whole reading's time. Every site, name and address
// here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crawlSite, readSitemap, mayFollow } from '../src/crawl.js';
import { readPage } from '../src/html.js';
import { mapAddresses, joinRedirects } from '../src/map.js';
import { draftFacts } from '../src/facts.js';
import { confirmFacts } from '../src/confirm.js';
import { writeSampleSite } from '../src/sample.js';

// A stand-in for the network: each address answers what the table says; everything asked is kept.
const standIn = (table) => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    const r = table[url];
    if (!r) return { status: 404, type: 'text/html', body: '' };
    if (r.to) return { status: r.status || 301, location: r.to, headers: {} };
    return { status: 200, type: 'text/html', body: r.body ?? '<html><body><p>Hello</p></body></html>' };
  };
  return { asked, fetcher };
};

test('a first redirect that leaves the public web, or https, is not followed', async () => {
  for (const to of ['http://127.0.0.1:8080/', 'https://localhost/', 'https://10.0.0.5/', 'https://[::1]/', 'https://intranet/', 'https://router.lan/', 'http://www.old-moved.example/']) {
    const { asked, fetcher } = standIn({ 'https://old-site.example/': { to } });
    const crawl = await crawlSite({ start: 'https://old-site.example/', delayMs: 0, fetcher });
    assert.ok(!asked.some((u) => u.startsWith(new URL(to).origin)), `${to} was asked for: ${asked.join(' ')}`);
    assert.equal(crawl.site.refused?.to, to, to);
    assert.deepEqual(crawl.site.hosts.sort(), ['old-site.example', 'www.old-site.example'], to);
  }
  // A move to another public https host is followed, as before.
  const { fetcher } = standIn({ 'https://old-site.example/': { to: 'https://www.old-moved.example/' }, 'https://www.old-moved.example/': {} });
  const moved = await crawlSite({ start: 'https://old-site.example/', delayMs: 0, fetcher });
  assert.equal(moved.site.origin, 'https://www.old-moved.example');
  assert.equal(moved.site.refused, undefined);
  // A start on this machine (as the tests serve their invented site) may stay on it.
  assert.ok(mayFollow(new URL('http://127.0.0.1:9/'), new URL('http://localhost:9/x'), new URL('http://127.0.0.1:9/')));
  assert.ok(!mayFollow(new URL('https://a.example/'), new URL('https://user:pw@b.example/'), new URL('https://a.example/')));
});

test('a whole reading stops at its time limit, and says so', async () => {
  let t = 0;
  const links = Array.from({ length: 50 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('');
  const table = { 'https://slow-site.example/': { body: `<html><body>${links}</body></html>` } };
  const { fetcher } = standIn(table);
  const crawl = await crawlSite({ start: 'https://slow-site.example/', delayMs: 0, maxMs: 10_000, now: () => (t += 1000), fetcher });
  assert.equal(crawl.timedOut, true);
  assert.ok(crawl.unread > 0);
});

test('a hostile sitemap or page is read in time that grows with its length', () => {
  assert.deepEqual(readSitemap('<urlset><url><loc> https://a.example/x?a=1&amp;b=2 </loc><lastmod>2024-01-01</lastmod></url><url><loc><![CDATA[https://a.example/y]]></loc></url></urlset>').entries,
    [{ loc: 'https://a.example/x?a=1&b=2', lastmod: '2024-01-01' }, { loc: 'https://a.example/y', lastmod: null }]);
  const big = 2 * 1024 * 1024;
  for (const unit of ['<url>', '<url><loc>', '<url><loc>a</loc><lastmod>', '<url ']) {
    const text = `<urlset>${unit.repeat(Math.ceil(big / unit.length))}</url>`;
    const t0 = Date.now();
    readSitemap(text);
    assert.ok(Date.now() - t0 < 3000, `a sitemap of "${unit}" took ${Date.now() - t0} ms`);
  }
  for (const unit of ['<a href=x>', '<tr><td>a', '<b><i>x</b2>', '<title>a</title>', '<span data-cfemail="ab" ', 'data-cfemail="', '<span data-cfemail="ab">x']) {
    const text = `<html>cfemail<body>${unit.repeat(Math.ceil(big / unit.length))}>`;
    const t0 = Date.now();
    readPage(text, 'https://a.example/');
    assert.ok(Date.now() - t0 < 5000, `a page of "${unit}" took ${Date.now() - t0} ms`);
  }
  // What the reader gives is unchanged: zones, table cells and links.
  const p = readPage('<body><div class="nav"><a href="/a">A</a></div><table><tr><td>one<td>two</tr></table><footer><p>F</p></footer></body>', 'https://a.example/');
  assert.deepEqual(p.links.map((l) => [l.href, l.zone]), [['https://a.example/a', 'nav']]);
  assert.ok(p.blocks.some((b) => b.text === 'one · two'));
  assert.ok(p.blocks.some((b) => b.text === 'F' && b.zone === 'footer'));
});

// A small crawl and a new site, enough for the map.
const page = (p, title, extra = {}) => ({ path: p, status: 200, type: 'text/html', title, description: '', blocks: [{ tag: 'p', text: `${title} words`, zone: 'main' }], headings: [{ level: 1, text: title }], links: [], linksTo: [], images: [], jsonld: [], meta: {}, lang: 'en', found: ['link'], hash: `h-${p}`, ...extra });
const newSite = { pages: [{ path: '/', kind: 'home', title: 'Home' }, { path: '/about/', kind: 'about', title: 'About' }], files: new Set(['/', '/index.html', '/about/', '/about/index.html']), redirects: [], formPath: '/api/lead', feed: null };

test('an old address with "*" or ":" in it gets no redirect rule, which would send many addresses', () => {
  const crawl = { site: { home: 'https://old-site.example/' }, addresses: [page('/', 'Home'), page('/*', 'About us'), page('/:slug', 'About'), page('/about-us/', 'About us')] };
  const map = mapAddresses(crawl, newSite);
  assert.deepEqual(map.redirects.map((r) => r.from), ['/about-us/']);
  for (const p of ['/*', '/:slug']) {
    const row = map.addresses.find((r) => r.old === p);
    assert.equal(row.category, 'unruled', p);
    assert.match(row.note, /pattern/);
  }
  assert.doesNotMatch(map.redirectsFile, /^\/\*|^\/:/m);
  // Nor does the join write one, whoever made the rule.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-site-join-'));
  fs.writeFileSync(path.join(dir, 'site.json'), '{}\n');
  const joined = joinRedirects(dir, [{ from: '/*', to: '/', status: 301 }, { from: '/:x', to: '/', status: 301 }, { from: '/old/', to: '/', status: 301 }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'site.json'), 'utf8')).redirects, [{ from: '/old/', to: '/', status: 301 }]);
  assert.equal(joined.left, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an old temporary redirect to another site stays temporary', () => {
  const crawl = { site: { home: 'https://old-site.example/' }, addresses: [
    page('/', 'Home'),
    { path: '/offer', status: 302, found: ['link'], redirect: { status: 302, to: 'https://partner.example/offer' } },
    { path: '/shop', status: 301, found: ['link'], redirect: { status: 301, to: 'https://shop.example/' } },
    { path: '/promo', status: 301, found: ['link'], redirect: { status: 301, to: '/offer' } },
  ] };
  const map = mapAddresses(crawl, newSite);
  const rule = (from) => map.redirects.find((r) => r.from === from);
  assert.equal(rule('/offer').status, 302);
  assert.equal(rule('/promo').status, 302, 'a chain with a temporary step is temporary');
  assert.equal(rule('/shop').status, 301);
  assert.equal(map.addresses.find((r) => r.old === '/offer').rule_status, 302);
  assert.equal(map.counts.temporary, 2);
});

test('the sample empties only a folder it wrote, or an empty one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-site-sample-'));
  fs.writeFileSync(path.join(dir, 'keep-me.txt'), 'someone else\'s file');
  const facts = { draft: { company: { name: 'Fernhollow Joinery', one_liner: 'Joinery in an invented town.' }, offers: [{ id: 'doors', name: 'Doors' }] }, facts: [] };
  const crawl = { site: { home: 'https://fernhollow-joinery.example/' }, addresses: [] };
  assert.throws(() => writeSampleSite(dir, { facts, crawl }), /not empty/);
  assert.equal(fs.readFileSync(path.join(dir, 'keep-me.txt'), 'utf8'), 'someone else\'s file');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a fact keeps its id when the site is read again, and a changed fact is not taken by an old answer', () => {
  const site = (offerWords, order) => {
    const pages = [
      page('/', 'Fernhollow Joinery', { blocks: [{ tag: 'h1', text: 'Fernhollow Joinery', zone: 'main' }, { tag: 'p', text: 'Fernhollow Joinery makes doors and windows by hand for old houses across an invented valley.', zone: 'main' }] }),
      page('/prices/', 'Prices', { blocks: [{ tag: 'h1', text: 'Prices', zone: 'main' }, { tag: 'p', text: offerWords, zone: 'main' }] }),
    ];
    return { site: { home: 'https://fernhollow-joinery.example/', origin: 'https://fernhollow-joinery.example', hosts: ['fernhollow-joinery.example'] }, endedAt: '2026-12-07T00:00:00Z', sitemap: { entries: 0 }, addresses: order ? pages.reverse() : pages };
  };
  const first = draftFacts(site('A new front door costs from £1,200, fitted.', false));
  const again = draftFacts(site('A new front door costs from £1,200, fitted.', true));
  assert.ok(first.facts.length >= 2);
  assert.deepEqual(first.facts.map((f) => f.id).sort(), again.facts.map((f) => f.id).sort());
  for (const f of first.facts) assert.equal(again.facts.find((g) => g.id === f.id)?.value, f.value);
  // An answer given to the first reading, applied to a reading where the price changed: the
  // new price is not taken as confirmed, and the old answer is listed as unknown.
  const changed = draftFacts(site('A new front door costs from £1,900, fitted.', false));
  const price = first.facts.find((f) => /1,200/.test(JSON.stringify(f.value)));
  assert.ok(price, 'the first reading has the price');
  const out = confirmFacts(changed, { [price.id]: 'confirm' }, { by: 's1', at: '2026-12-07' });
  assert.deepEqual(out.unknown, [price.id]);
  assert.ok(!JSON.stringify(out.parts).includes('1,900'));
});

// The working address list (map.md) beside the report: it counts the addresses that get no rule
// as the report does, each once (dead, no rule possible, never asked for), and it says a full
// reading could give a rule only to a never-asked address that a rule can hold. Every site, name
// and address here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapAddresses, mapMarkdown } from '../src/map.js';

const page = (p, title) => ({ path: p, status: 200, type: 'text/html', title, description: '', blocks: [{ tag: 'p', text: `${title} words`, zone: 'main' }], headings: [{ level: 1, text: title }], links: [], linksTo: [], images: [], jsonld: [], meta: {}, lang: 'en', found: ['link'], hash: `h-${p}` });
const newSite = { pages: [{ path: '/', kind: 'home', title: 'Home' }, { path: '/about/', kind: 'about', title: 'About' }], files: new Set(['/', '/index.html', '/about/', '/about/index.html']), redirects: [], formPath: '/api/lead', feed: null };
const heads = (md) => Object.fromEntries([...md.matchAll(/^## (.+) \((\d+)\)$/gm)].map((x) => [x[1], Number(x[2])]));

test('map.md counts dead, no rule possible and never asked for as the report does, and says a full reading settles only what a rule can hold', () => {
  const crawl = { site: { home: 'https://old-site.example/' }, addresses: [
    page('/', 'Home'),
    page('/about-us/', 'About us'),
    page('/wiki/Category:Pricing', 'Pricing'),
    { path: '/wiki/Category:Pricing?page=2', found: ['link'] },
    { path: '/old-offer', status: 404, found: ['link'] },
    { path: '/never-read/', found: ['sitemap'] },
  ] };
  const map = mapAddresses(crawl, newSite);
  const m = map.counts;
  assert.deepEqual([m.gone, m.unruled, m.unasked], [4, 1, 2]);
  const md = mapMarkdown(map);
  const h = heads(md);
  assert.equal(h['No rule possible'], m.unruled, md);
  assert.equal(h['No rule: gone on the old site, or a tool'], m.gone - m.unruled - m.unasked);
  assert.equal(h['No rule yet: the reading stopped before asking for them'], m.unasked);
  assert.match(md, /and 4 get no rule \(the 404 page answers them\): 1 gone on the old site, or a tool; 1 that no redirect rule can hold; and 2 that the reading stopped before asking for: a full reading may give 1 of them a rule, but no redirect rule can hold the other 1\./);
  assert.doesNotMatch(md, /only because the reading stopped/);
  assert.match(md, /`\/wiki\/Category:Pricing\?page=2` \| — \| [^\n]*no redirect rule can hold it, whatever a full reading finds/);
  assert.doesNotMatch(md.split('\n').find((l) => l.includes('`/never-read/`')), /no redirect rule can hold/);
});

test('map.md: never-asked addresses that a rule can hold wait for a full reading; ones no rule can hold do not', () => {
  const site = { site: { home: 'https://old-site.example/' } };
  const ruleable = mapMarkdown(mapAddresses({ ...site, addresses: [page('/', 'Home'), { path: '/never-read/', found: ['sitemap'] }, { path: '/also-unread/', found: ['sitemap'] }] }, newSite));
  assert.match(ruleable, /and 2 get no rule \(the 404 page answers them\): 2 that the reading stopped before asking for, until a full reading looks at them\./);
  const unruleable = mapMarkdown(mapAddresses({ ...site, addresses: [page('/', 'Home'), page('/wiki/Category:Pricing', 'Pricing'), { path: '/wiki/Category:Pricing?page=2', found: ['link'] }] }, newSite));
  assert.match(unruleable, /1 that no redirect rule can hold; and 1 that the reading stopped before asking for, which no redirect rule could hold whatever a full reading finds\./);
  assert.doesNotMatch(unruleable, /until a full reading/);
});

// Where the twelfth join's pieces meet in the old-site tool. The eleventh join counts the addresses
// no rule can hold apart from the dead (counts.unruled); the cut-reading mend counts the addresses a
// reading stopped before asking for apart from the dead (counts.unasked). An address can be both:
// one never asked for that shares its rule with a read one holding ":". Each address is counted
// once, so the dead are the rest. Every site, name and address here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapAddresses } from '../src/map.js';
import { noRuleWords } from '../src/page.js';

const page = (p, title) => ({ path: p, status: 200, type: 'text/html', title, description: '', blocks: [{ tag: 'p', text: `${title} words`, zone: 'main' }], headings: [{ level: 1, text: title }], links: [], linksTo: [], images: [], jsonld: [], meta: {}, lang: 'en', found: ['link'], hash: `h-${p}` });
const newSite = { pages: [{ path: '/', kind: 'home', title: 'Home' }, { path: '/about/', kind: 'about', title: 'About' }], files: new Set(['/', '/index.html', '/about/', '/about/index.html']), redirects: [], formPath: '/api/lead', feed: null };

test('a cut reading with an address no rule can hold: dead, no rule possible and never asked for are each counted once', () => {
  const crawl = { site: { home: 'https://old-site.example/' }, addresses: [
    page('/', 'Home'),
    page('/about-us/', 'About us'),
    page('/wiki/Category:Pricing', 'Pricing'),
    { path: '/wiki/Category:Pricing?page=2', found: ['link'] },
    { path: '/old-offer', status: 404, found: ['link'] },
    { path: '/never-read/', found: ['sitemap'] },
  ] };
  const { counts: m, addresses } = mapAddresses(crawl, newSite);
  const rows = Object.fromEntries(addresses.map((a) => [a.old, a]));
  const unasked = addresses.filter((a) => a.unasked && ['gone', 'unruled'].includes(a.category));
  const unruled = addresses.filter((a) => a.category === 'unruled');
  // The fixture holds the overlap this test is about: a never-asked address with no rule possible.
  assert.ok(unruled.some((a) => a.unasked), JSON.stringify(rows, null, 1));
  assert.equal(m.unasked, unasked.length);
  assert.equal(m.unruled, unruled.filter((a) => !a.unasked).length);
  const dead = m.gone - m.unruled - m.unasked;
  assert.equal(dead, addresses.filter((a) => a.category === 'gone' && !a.unasked).length);
  assert.equal(dead, 1);
  // The words count the dead and the unruled the reading asked for; the never-asked are said apart.
  assert.equal(noRuleWords(m), `1 that was already dead gets the "not found" page, and ${m.unruled} that no redirect rule can hold (an address with "*" or ":" in it, or with characters the redirect file cannot take) ${m.unruled === 1 ? 'gets' : 'get'} it too`);
});

test('with no dead address, an address no rule can hold gets the "not found" page, not "it too"', () => {
  assert.equal(noRuleWords({ gone: 1, unruled: 1, unasked: 0 }), '1 that no redirect rule can hold (an address with "*" or ":" in it, or with characters the redirect file cannot take) gets the "not found" page');
  assert.equal(noRuleWords({ gone: 3, unruled: 0, unasked: 3 }), '');
});

// Where the eleventh join's pieces meet in the old-site tool. The prospect report and its designed
// page were built before the tenth look's mends to the map: an old temporary redirect to another
// site now stays temporary, and an address with "*" or ":" in it, still answered on the old site,
// gets no rule. The report called every rule permanent and every address without a rule already
// dead. Every site, name and address here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapAddresses } from '../src/map.js';
import { noRuleWords, rulesWords } from '../src/page.js';

const page = (p, title) => ({ path: p, status: 200, type: 'text/html', title, description: '', blocks: [{ tag: 'p', text: `${title} words`, zone: 'main' }], headings: [{ level: 1, text: title }], links: [], linksTo: [], images: [], jsonld: [], meta: {}, lang: 'en', found: ['link'], hash: `h-${p}` });
const newSite = { pages: [{ path: '/', kind: 'home', title: 'Home' }, { path: '/about/', kind: 'about', title: 'About' }], files: new Set(['/', '/index.html', '/about/', '/about/index.html']), redirects: [], formPath: '/api/lead', feed: null };

test('the prospect report tells a temporary rule from a permanent one, and a live address with no rule from a dead one', () => {
  const crawl = { site: { home: 'https://old-site.example/' }, addresses: [
    page('/', 'Home'),
    page('/about-us/', 'About us'),
    page('/wiki/Category:Pricing', 'Pricing'),
    { path: '/old-offer', status: 404, found: ['link'] },
    { path: '/shop', status: 302, found: ['link'], redirect: { status: 302, to: 'https://shop.example.net/' } },
  ] };
  const m = mapAddresses(crawl, newSite).counts;
  assert.equal(m.unruled, 1);
  assert.equal(m.temporary, 1);
  const none = noRuleWords(m);
  assert.match(none, /^1 that was already dead gets the "not found" page, and 1 that no redirect rule can hold/);
  assert.match(rulesWords(m), /permanent redirects? and 1 temporary one, kept temporary as your site had it$/);
  // With none of either, the words are as before.
  assert.equal(rulesWords({ rules: 3, temporary: 0 }), '3 permanent redirects');
  assert.equal(noRuleWords({ gone: 2, unruled: 0 }), '2 that were already dead get the "not found" page');
});

// An old site whose home page sends visitors on to another domain. The reading follows it, so a
// site that moved is read where it is now, but the other domain is not made the old site's own:
// a redirect can lead to another business's site, and that business may be a client too. Only
// the start address's host and its twin are the old site's hosts; the other domain is kept apart,
// for a person to confirm or not. Every name is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crawlSite, rereadCrawl } from '../src/crawl.js';

const PAGE = '<!doctype html><html><head><title>Other</title></head><body><h1>Other business</h1><p>Hello.</p><p><a href="https://www.client-b-test.example/about/">About</a></p></body></html>';
const ABOUT = '<!doctype html><html><head><title>About</title></head><body><h1>About</h1><p>Who we are.</p></body></html>';

const network = (from) => async (url) => {
  const u = new URL(url);
  if (u.hostname === from || u.hostname === `www.${from}`) return { status: 301, location: 'https://www.client-b-test.example/', type: '', ms: 0 };
  if (u.hostname === 'www.client-b-test.example' && u.pathname === '/') return { status: 200, type: 'text/html', headers: {}, body: PAGE, ms: 0 };
  if (u.hostname === 'www.client-b-test.example' && u.pathname === '/about/') return { status: 200, type: 'text/html', headers: {}, body: ABOUT, ms: 0 };
  return { status: 404, type: 'text/html', headers: {}, body: '', ms: 0 };
};

test('a first redirect to another domain is read, and that domain is not one of the old site\'s hosts', async () => {
  const crawl = await crawlSite({ start: 'https://client-a-old.example/', delayMs: 0, fetcher: network('client-a-old.example') });
  assert.deepEqual([...crawl.site.hosts].sort(), ['client-a-old.example', 'www.client-a-old.example'], JSON.stringify(crawl.site.hosts));
  assert.ok(!crawl.site.hosts.includes('www.client-b-test.example'));
  assert.ok(!crawl.site.hosts.includes('client-b-test.example'));
  // Kept apart, for a person: where the start address led.
  assert.deepEqual([...crawl.site.movedHosts].sort(), ['client-b-test.example', 'www.client-b-test.example']);
  // The reading itself is as before: the site where it is now, its links its own.
  assert.equal(crawl.site.origin, 'https://www.client-b-test.example');
  const about = crawl.addresses.find((a) => a.path === '/about/');
  assert.equal(about?.status, 200, 'a link on the moved-to host is read as the site\'s own page');
  // Read again from its kept pages: the same links, though the hosts are kept apart.
  const again = rereadCrawl(structuredClone(crawl), (p) => (p === '/' ? PAGE : p === '/about/' ? ABOUT : null));
  assert.deepEqual(again.addresses.find((a) => a.path === '/')?.linksTo, crawl.addresses.find((a) => a.path === '/')?.linksTo);
});

test('a redirect to the start host\'s twin keeps both as the old site\'s own, and nothing is kept apart', async () => {
  const fetcher = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'client-a-old.example') return { status: 301, location: `https://www.client-a-old.example${u.pathname}`, type: '', ms: 0 };
    if (u.hostname === 'www.client-a-old.example' && u.pathname === '/') return { status: 200, type: 'text/html', headers: {}, body: ABOUT, ms: 0 };
    return { status: 404, type: 'text/html', headers: {}, body: '', ms: 0 };
  };
  const crawl = await crawlSite({ start: 'https://client-a-old.example/', delayMs: 0, fetcher });
  assert.deepEqual([...crawl.site.hosts].sort(), ['client-a-old.example', 'www.client-a-old.example']);
  assert.equal(crawl.site.movedHosts, undefined);
  assert.equal(crawl.site.origin, 'https://www.client-a-old.example');
});

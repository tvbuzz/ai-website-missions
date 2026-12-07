// Three gaps the feed pickup left, closed in our own code:
//
//   1. A feed's address, and every hop of a redirect, never reaches a private,
//      loopback, link-local, shared, reserved or cloud metadata address, by
//      name or by number, in any form; on the Worker too, where the hosting's
//      own block is not relied on (inbox/src/feed-fetch.js, feed-dns.js).
//   2. One article makes one page, whether it came by the expert's feed or by
//      Yomli's own hand-over: two copies with the same address, once
//      normalised, are one article, and the second makes no page; its
//      answer says which route has the page (core/articles-in.js).
//   3. A broken or hostile tag is dropped, never shown as escaped words, and
//      the article's own words stay (core/foundation/inbound/clean.js).
//
// Nothing is fetched from the network: the feeds, the name lookups and their
// answers are stand-ins. Every host, person, account and article is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sample, tmp } from './helpers.js';
import { fetchFeed, feedAddressProblem, privateAddress, FeedFetchError } from '../inbox/src/feed-fetch.js';
import { dohResolver, DOH_URL } from '../inbox/src/feed-dns.js';
import { importArticles, fromYomliOnSite } from '../core/articles-in.js';
import { canonicalLink } from '../core/foundation/inbound/yomli.js';
import { htmlToMarkdown, cleanBody, plainText } from '../core/foundation/inbound/clean.js';

const PUBLIC = '93.184.216.34';
const FEED = 'https://experts.example/p/priya-raman/articles.xml';
const RSS = '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><item><title>One</title><guid>g1</guid><description>Words.</description></item></channel></rss>';

// A stand-in for the web: feeds by address, and a DNS-over-HTTPS resolver
// answering from a table of names (a name not in it: no such name).
function web({ names = {}, routes = {} } = {}) {
  const asked = [];
  const fetch = async (url, init = {}) => {
    asked.push(url);
    const u = new URL(url);
    if (`${u.origin}${u.pathname}` === DOH_URL) {
      const name = u.searchParams.get('name');
      const type = u.searchParams.get('type');
      const entry = names[name];
      if (entry === 'down') return new Response('busy', { status: 503 });
      if (!entry) return Response.json({ Status: 3, Answer: [] }, { headers: { 'content-type': 'application/dns-json' } });
      const list = [entry].flat();
      const answer = list.flatMap((a) => {
        if (a.startsWith('cname:')) return [{ name, type: 5, TTL: 60, data: a.slice(6) }];
        const v6 = a.includes(':');
        return (type === 'AAAA') === v6 ? [{ name, type: v6 ? 28 : 1, TTL: 60, data: a }] : [];
      });
      return Response.json({ Status: 0, Answer: answer }, { headers: { 'content-type': 'application/dns-json' } });
    }
    const route = routes[url];
    if (!route) return new Response('Not found', { status: 404 });
    return route(init);
  };
  return { fetch, asked, fed: () => asked.filter((u) => !u.startsWith(DOH_URL)) };
}
const rss = () => new Response(RSS, { headers: { 'content-type': 'application/rss+xml' } });
const moved = (to, status = 302) => () => new Response(null, { status, headers: { location: to } });

// ---- 1. no private address, by name or by number, on any hop ------------------------------------

test('a feed\'s address names no host by number in any form, and carries no user or password at all', () => {
  for (const bad of [
    'https://0177.0.0.1/feed', 'https://0x7f000001/feed', 'https://017700000001/feed', 'https://127.1/feed', 'https://2130706433/feed',
    'https://127.0.0.1./feed', 'https://%31%32%37.0.0.1/feed', 'https://１２７.０.０.１/feed', 'https://0251.0376.0251.0376/latest/meta-data',
    'https://[::ffff:7f00:1]/feed', 'https://[0:0:0:0:0:ffff:127.0.0.1]/feed', 'https://[::127.0.0.1]/feed', 'https://[fe80::1%25eth0]/feed', 'https://[64:ff9b::a9fe:a9fe]/',
    'https://:@experts.example/feed', 'https://@experts.example/feed', 'https:@experts.example/feed', 'https:/@experts.example/feed', 'https:///@experts.example/feed', 'https:\\\\@experts.example/feed', 'https://user@experts.example/feed', 'https://experts.example:0443/feed',
    'https://metadata.google.internal/computeMetadata/v1/', 'https://instance-data/latest', 'https://localhost./feed',
  ]) assert.ok(feedAddressProblem(bad), bad);
  assert.equal(feedAddressProblem(FEED), null);
});

test('every address a name may lead to is judged, IPv4 and IPv6, mapped, embedded and odd forms included', () => {
  for (const ip of [
    '0.0.0.0', '10.0.0.1', '100.64.0.1', '100.100.100.200', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.0.0.192', '192.0.2.10', '192.88.99.1', '192.168.0.1', '198.18.0.1', '198.51.100.7', '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '168.63.129.16', '0177.0.0.1', '0x7f.0.0.1', '2130706433', '127.1',
    '::', '::1', '::a00:1', '::ffff:a00:1', '::ffff:10.0.0.1', '::ffff:0:a9fe:a9fe', '0:0:0:0:0:ffff:7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1',
    '2002:a9fe:a9fe::1', '2002:7f00:1::', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:db8::1', '3fff::1', '100::1',
    'fc00::1', 'fd00:ec2::254', 'fe80::1', 'fe80::1%eth0', 'fec0::1', 'ff02::1', '[::1]', 'not an address', '',
  ]) assert.equal(privateAddress(ip), true, ip);
  for (const ip of [PUBLIC, '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::6810:84e5', '2a00:1450:4001:80b::200e', '2002:5db8:d822::1']) assert.equal(privateAddress(ip), false, ip);
});

test('with no resolver passed, a name is looked up over https before anything is fetched, and one that leads inward is refused', async () => {
  for (const inward of ['10.0.0.7', '169.254.169.254', 'fd00:ec2::254', '::ffff:7f00:1', ['cname:inner.experts.example.', '192.168.1.20'], [PUBLIC, '127.0.0.1']]) {
    const w = web({ names: { 'experts.example': inward }, routes: { [FEED]: rss } });
    await assert.rejects(fetchFeed(FEED, { fetch: w.fetch }), (e) => e instanceof FeedFetchError && /private address/.test(e.message), String(inward));
    assert.deepEqual(w.fed(), [], `${inward}: the feed was never asked`);
  }
  const ok = web({ names: { 'experts.example': [PUBLIC, '2606:4700::6810:84e5'] }, routes: { [FEED]: rss } });
  assert.equal((await fetchFeed(FEED, { fetch: ok.fetch })).status, 'ok');
  assert.deepEqual(ok.fed(), [FEED]);
});

test('a name that cannot be looked up, or a resolver that fails, is refused: the check fails closed', async () => {
  for (const names of [{}, { 'experts.example': 'down' }, { 'experts.example': 'cname:elsewhere.example.' }]) {
    const w = web({ names, routes: { [FEED]: rss } });
    await assert.rejects(fetchFeed(FEED, { fetch: w.fetch }), FeedFetchError, JSON.stringify(names));
    assert.deepEqual(w.fed(), []);
  }
  const broken = async (url) => (String(url).startsWith(DOH_URL) ? new Response('{not json', { headers: { 'content-type': 'application/dns-json' } }) : rss());
  await assert.rejects(fetchFeed(FEED, { fetch: broken }), FeedFetchError);
  // A resolver that answers slowly is given up on within the fetch's time, and keeps nothing running after.
  const drip = async () => new Response(new ReadableStream({ async pull(c) { await new Promise((r) => setTimeout(r, 200)); c.enqueue(new TextEncoder().encode(' ')); } }), { status: 200 });
  const t0 = Date.now();
  await assert.rejects(fetchFeed(FEED, { fetch: drip, seconds: 1 }), /longer than|too long/);
  assert.ok(Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
  const thrown = async () => { throw new Error('no route to host'); };
  await assert.rejects(dohResolver(thrown)('experts.example'), /no route to host|could not be/);
});

test('every hop of a redirect is checked as the first address is: a public host is followed, an inward or numbered one never asked, and the hops are capped', async () => {
  const names = { 'experts.example': PUBLIC, 'cdn.example': '2606:4700::6810:84e5', 'rebound.example': '127.0.0.1', 'meta.example': ['cname:x.example.', '169.254.169.254'] };
  const other = 'https://cdn.example/feeds/priya-raman.xml';
  const followed = web({ names, routes: { [FEED]: moved(other, 301), [other]: rss } });
  const got = await fetchFeed(FEED, { fetch: followed.fetch });
  assert.equal(got.status, 'ok');
  assert.equal(got.url, other);
  assert.deepEqual(followed.fed(), [FEED, other]);

  for (const to of ['https://rebound.example/feed', 'https://meta.example/latest/meta-data', 'https://0x7f.1/feed', 'https://[::1]/feed', 'https://169.254.169.254/latest', 'http://cdn.example/feed', 'https://user:pw@cdn.example/feed', 'https://cdn.example:8443/feed', 'https://unknown-name.example/feed']) {
    const w = web({ names, routes: { [FEED]: moved(to), [to]: rss } });
    await assert.rejects(fetchFeed(FEED, { fetch: w.fetch }), FeedFetchError, to);
    assert.deepEqual(w.fed(), [FEED], `${to}: never asked`);
  }

  const hop = (n) => `https://experts.example/hop/${n}`;
  const routes = { [FEED]: moved(hop(1)) };
  for (let n = 1; n < 10; n++) routes[hop(n)] = moved(hop(n + 1));
  const loop = web({ names, routes });
  await assert.rejects(fetchFeed(FEED, { fetch: loop.fetch }), /more than 3 times/);
  assert.equal(loop.fed().length, 4);
});

test('the Worker\'s timer looks names up too: no resolver is needed for the guard to hold', async () => {
  const { inboxScheduled } = await import('../inbox/src/worker.js');
  const { standInD1, standInR2, standInCtx } = await import('./inbox-stand-ins.js');
  const { migrate } = await import('../inbox/src/queue.js');
  const { migrateFeeds, setFeed, feedOf } = await import('../inbox/src/feeds.js');
  const db = await migrateFeeds(await migrate(standInD1()));
  const env = { DB: db, FILES: standInR2() };
  const now = () => Date.parse('2026-12-07T08:00:00Z');
  await setFeed(db, { site: 'larkfield-energy', account: 'yomli-0001', url: FEED, now: Math.floor(now() / 1000) });
  const w = web({ names: { 'experts.example': '10.20.30.40' }, routes: { [FEED]: rss } });
  const ctx = standInCtx();
  inboxScheduled({}, env, ctx, { toRunner: async () => new Response(null, { status: 204 }), now, fetch: w.fetch });
  await ctx.settled();
  assert.deepEqual(w.fed(), [], 'the feed was never asked');
  assert.match((await feedOf(db, 'larkfield-energy', 'yomli-0001')).outcome.error, /private address/);
});

// ---- 2. one article, one page, whichever route it came by ---------------------------------------

const ACCOUNT = 'yomli-0001';
const LINK = 'https://experts.example/p/priya-raman/cold-office-ventilation';
const body = '<p>When staff say an office is cold, the heating is rarely the first thing to look at.</p><p>Fresh air that comes in too fast, in the wrong place, takes the warmth with it before anyone feels it.</p>';

function siteCopy(t) {
  const dir = tmp('one-page');
  fs.cpSync(sample, dir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const pagesOf = (dir) => [...fromYomliOnSite(dir).values()];
const viaFeed = (over = {}) => ({ id: 'feed-0123456789abcdef0123456789abcdef', account: ACCOUNT, via: 'feed', url: LINK, title: 'Why a cold office is often a ventilation problem', body, body_format: 'html', live_at: '2026-12-01', ...over });
const viaYomli = (over = {}) => ({ id: 'y-90210', account: ACCOUNT, url: 'http://WWW.Experts.example/p/priya-raman/cold-office-ventilation/?utm_source=linkedin&utm_medium=social#top', title: 'Why a cold office is often a ventilation problem, not a heating one', body, body_format: 'html', live_at: '2026-12-01', faq: [{ q: 'Is it always the air?', a: 'Not always, but it is the first thing to measure.' }], ...over });

test('an article\'s address, normalised: the same article\'s address in its usual variants is one address', () => {
  const one = canonicalLink(LINK);
  assert.ok(one);
  for (const same of [`${LINK}/`, `${LINK}#comments`, `${LINK}?utm_source=x&utm_campaign=y`, LINK.replace('https://', 'http://'), LINK.replace('experts.example', 'WWW.EXPERTS.EXAMPLE'), LINK.replace('experts.example', 'experts.example:443'), `${LINK}?fbclid=abc`]) assert.equal(canonicalLink(same), one, same);
  for (const other of [`${LINK}-part-2`, `${LINK}?page=2`, 'https://experts.example/p/someone-else/cold-office-ventilation']) assert.notEqual(canonicalLink(other), one, other);
  for (const none of [null, '', 'javascript:alert(1)', 'not a link', 'ftp://experts.example/x']) assert.equal(canonicalLink(none), null, String(none));
});

test('an article that came by its feed, then by Yomli\'s own hand-over: one page, and the second answer says the feed has it', async (t) => {
  const dir = siteCopy(t);
  const first = await importArticles({ siteDir: dir, data: viaFeed(), tryBuild: false });
  assert.equal(first.results[0].state, 'live');
  const second = await importArticles({ siteDir: dir, data: viaYomli(), tryBuild: false });
  const [r] = second.results;
  assert.equal(r.state, 'same', JSON.stringify(r));
  assert.equal(r.id, 'y-90210');
  assert.equal(r.slug, first.results[0].slug, 'it names the page the article has');
  assert.match(r.why, /its expert's feed/);
  assert.match(r.why, /feed-0123456789abcdef0123456789abcdef/);
  assert.match(r.why, /one page/);
  const pages = pagesOf(dir).filter((p) => p.meta.yomli.account === ACCOUNT);
  assert.equal(pages.length, 1, 'one page');
  assert.equal(pages[0].meta.yomli.via, 'feed');
  assert.equal(pages[0].meta.yomli.link, canonicalLink(LINK));
});

test('an article that came by Yomli\'s own hand-over, then by the feed, new or as an edit: one page, and the feed\'s answer says Yomli\'s has it', async (t) => {
  const dir = siteCopy(t);
  const first = await importArticles({ siteDir: dir, data: viaYomli(), tryBuild: false });
  assert.equal(first.results[0].state, 'live');
  const second = await importArticles({ siteDir: dir, data: viaFeed(), tryBuild: false });
  assert.equal(second.results[0].state, 'same', JSON.stringify(second.results[0]));
  assert.match(second.results[0].why, /Yomli's own hand-over/);
  assert.match(second.results[0].why, /y-90210/);
  assert.equal(pagesOf(dir).length, 1);
  assert.equal(pagesOf(dir)[0].meta.yomli.id, 'y-90210', 'the page stays the one Yomli made');
  assert.ok(pagesOf(dir)[0].meta.yomli.via === undefined, 'made by Yomli\'s own hand-over');

  // The feed's later edit of its copy goes through the inbox's edit path, and says the same: not "taken off".
  const { writeAndBuild } = await import('../inbox/src/local.js');
  const out = tmp('one-page-out');
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const done = await writeAndBuild({ siteDir: dir, outDir: out, kind: 'import', data: { articles: [{ ...viaFeed({ title: 'Why a cold office is often a ventilation problem (updated)' }), update_only: true }] }, build: () => false });
  assert.equal(done.articles[0].state, 'same', JSON.stringify(done.articles[0]));
  assert.match(done.articles[0].why, /Yomli's own hand-over/);
  assert.equal(pagesOf(dir).length, 1);
});

test('two copies in one hand-over make one page; an article with no address, or another, is its own page', async (t) => {
  const dir = siteCopy(t);
  const both = await importArticles({ siteDir: dir, data: [viaFeed(), viaYomli()], tryBuild: false });
  assert.deepEqual(both.results.map((r) => r.state), ['live', 'same']);
  const others = await importArticles({ siteDir: dir, data: [viaYomli({ id: 'y-1', url: null, title: 'Another article on ventilation' }), viaYomli({ id: 'y-2', url: `${LINK}-part-2`, title: 'Ventilation, part two' })], tryBuild: false });
  assert.deepEqual(others.results.map((r) => r.state), ['live', 'live']);
  assert.equal(pagesOf(dir).length, 3);
  // The same address for another expert is that expert's own article.
  const again = await importArticles({ siteDir: dir, data: viaYomli({ id: 'y-3', account: 'yomli-4242' }), tryBuild: false });
  assert.notEqual(again.results[0].state, 'same');
});

test('an edit by an article\'s own id that now names the other route\'s page is not written: one address stays one page', async (t) => {
  const dir = siteCopy(t);
  await importArticles({ siteDir: dir, data: viaFeed(), tryBuild: false });
  // Yomli's article came first with no address: its own page, as the ids decide.
  const own = await importArticles({ siteDir: dir, data: viaYomli({ url: null }), tryBuild: false });
  assert.equal(own.results[0].state, 'live');
  // Its next version names the feed's page's address: answered "same", and its page is not written.
  const edit = await importArticles({ siteDir: dir, data: viaYomli({ title: 'Ventilation, revised' }), tryBuild: false });
  assert.equal(edit.results[0].state, 'same', JSON.stringify(edit.results[0]));
  assert.match(edit.results[0].why, /its expert's feed/);
  const linked = pagesOf(dir).filter((p) => p.meta.yomli.link === canonicalLink(LINK));
  assert.equal(linked.length, 1, 'one page holds the address');
  assert.equal(linked[0].meta.yomli.via, 'feed');
});

test('within one route the ids decide: two items of one feed, or two of Yomli\'s articles, that name one address stay two articles', async (t) => {
  const dir = siteCopy(t);
  const AUTHOR = 'https://experts.example/p/priya-raman';
  const feedTwo = await importArticles({ siteDir: dir, data: [viaFeed({ url: AUTHOR }), viaFeed({ id: 'feed-fedcba9876543210fedcba9876543210', url: AUTHOR, title: 'Heat pumps in old buildings' })], tryBuild: false });
  assert.deepEqual(feedTwo.results.map((r) => r.state), ['live', 'live']);
  const yomliTwo = await importArticles({ siteDir: dir, data: [viaYomli({ id: 'y-10', url: `${AUTHOR}/notes`, title: 'Notes one' }), viaYomli({ id: 'y-11', url: `${AUTHOR}/notes`, title: 'Notes two' })], tryBuild: false });
  assert.deepEqual(yomliTwo.results.map((r) => r.state), ['live', 'live']);
  // A feed edit of an item the site never took, whose address is another feed item's page, is never written in.
  const { writeAndBuild } = await import('../inbox/src/local.js');
  const out = tmp('one-page-out');
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const done = await writeAndBuild({ siteDir: dir, outDir: out, kind: 'import', data: { articles: [{ ...viaFeed({ id: 'feed-00000000000000000000000000000001', url: AUTHOR, title: 'Never taken' }), update_only: true }] }, build: () => false });
  assert.equal(done.articles[0].state, 'refused');
  assert.equal(pagesOf(dir).length, 4);
});

test('a hand-over to the door that names its own route is refused: only the feed pickup marks an article as the feed\'s', async () => {
  const { standInD1, standInR2 } = await import('./inbox-stand-ins.js');
  const { migrate, setSiteKeys } = await import('../inbox/src/queue.js');
  const { siteSecret, signRequest } = await import('../inbox/src/sign.js');
  const { handleInbox } = await import('../inbox/src/receive.js');
  const db = await migrate(standInD1());
  const now = Date.parse('2026-12-07T08:00:00Z');
  await setSiteKeys(db, 'larkfield-energy', ['k1'], Math.floor(now / 1000));
  const master = 'm'.repeat(43);
  const secret = await siteSecret(master, 'larkfield-energy', 'k1');
  const env = { DB: db, FILES: standInR2(), INBOX_MASTER_SECRET: master };
  const pathOf = '/yomli/v1/sites/larkfield-energy/articles';
  const send = async (article, nonce) => {
    const body = JSON.stringify([article]);
    const headers = await signRequest({ secret, keyId: 'k1', method: 'POST', path: pathOf, body, timestamp: Math.floor(now / 1000), nonce });
    return handleInbox(new Request(`https://inbox.example${pathOf}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }), env, { now: () => now });
  };
  const refused = await send(viaYomli({ via: 'feed' }), 'n-via-feed-00000001');
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /via/);
  assert.equal((await send(viaYomli(), 'n-no-via-000000001')).status, 202);
});

// ---- 3. a broken or hostile tag is dropped, the words stay --------------------------------------

test('a broken or hostile tag is dropped whole, never shown as escaped words, and the article\'s own words stay', () => {
  const cases = [
    ['<p>Read <a href="javascript:alert(5)">the guide</a>, see <a href="data:text/html,<script>alert(6)</script>">this</a>, or the <a href="https://larkfield.example/insights/">insights</a>.</p>', 'Read the guide, see this, or the [insights](https://larkfield.example/insights/).'],
    ['<p>a <b class="x<y">bold</b> c</p>', 'a **bold** c'],
    ['<p>one <div onclick=alert(1) x="<" >two</div></p>', 'one\n\ntwo'],
    ['<p>a <a href="x" <b>t</b> end</p>', 'a t end'],
    ['<p>a <a href="https://e.example/"onclick="x">l</a></p>', 'a [l](https://e.example/)'],
    ['<p>a <img src=x onerror="a<b"> b</p>', 'a b'],
    ['<p>a <span title=\'<script>\'>s</span> b</p>', 'a s b'],
    ['<p>Keep these words <b@d attr>and these</b@d>.</p>', 'Keep these words and these.'],
    ['<p>Keep these words</p><p>and the tail <b', 'Keep these words\n\nand the tail'],
    ['<p>words </ x> more</p>', 'words more'],
    ['<p>5 < 7 and 3 <= 4, so <3 is fine</p>', '5 \\< 7 and 3 \\<= 4, so \\<3 is fine'],
    ['<p><a title="a>b" href="javascript:x" onclick=\'alert(1)>Read</a></p>', 'Read'],
    ['<p>Before <script/>alert(1)</script> after</p>', 'Before after'],
    ['<p>Before <style/>body{display:none}</style>after</p>', 'Before after'],
    ['<p><!-->Kept words</p><p><!--->More words</p><p>x <!-- note --!> y</p>', 'Kept words\n\nMore words\n\nx y'],
  ];
  for (const [html, want] of cases) {
    const md = htmlToMarkdown(html);
    assert.equal(md, want, html);
    assert.doesNotMatch(md, /\\<\/?[a-zA-Z]|href=|onclick|onerror|script|title=|class=/, html);
  }
});

test('the hostile feed\'s article body keeps its words and shows no piece of a tag', async () => {
  const xml = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'feeds', 'hostile.rss.xml'), 'utf8');
  const html = xml.slice(xml.indexOf('<![CDATA[') + 9, xml.indexOf(']]>'));
  const md = cleanBody(html, 'html');
  for (const words of ['A flat roof loses more heat than most owners think.', 'Most of it goes through the edges, where the deck meets the wall.', 'Read the guide, see this, or the [insights](https://larkfield.example/insights/).', 'Insulating the edges first is usually the cheapest saving on the roof.']) assert.ok(md.includes(words), words);
  assert.doesNotMatch(md, /<|>|href|data:|alert|script|onclick/);
});

test('Markdown with a broken tag in it, and a plain field with one, lose the tag and keep the words', () => {
  assert.equal(cleanBody('A line with <a href="data:x,<b>y</b>">a link</a> in it.\n\nAnother line.', 'markdown'), 'A line with a link in it.\n\nAnother line.');
  assert.equal(plainText('Insulating <b class="x<y">a flat</b> roof <span title=\'<script>\'>well</span>'), 'Insulating a flat roof well');
  assert.equal(plainText('Costs <£5 when 3 < 4'), 'Costs <£5 when 3 < 4');
  assert.equal(plainText('When is R<Rmin?'), 'When is R<Rmin?', 'a field that is not HTML keeps its words');
  assert.equal(plainText('Title <script/>alert(1)</script>'), 'Title');
});

test('a stranger\'s text costs time in proportion to its length, however its tags are broken', () => {
  const m = 2000;
  const inputs = [
    `<a${' t="><a"'.repeat(m)}${' a'.repeat(199000)} z='`,
    '<a x=">'.repeat(57000),
    `<a x="${'y'.repeat(400000)}`,
    '<'.repeat(400000),
    '<a '.repeat(133000) + '>',
    '<p>words <b class="x<y">b</b> <a href=\'z</p>'.repeat(10000),
    '<!--'.repeat(100000),
  ];
  for (const text of inputs) {
    const t0 = Date.now();
    htmlToMarkdown(text);
    plainText(text);
    assert.ok(Date.now() - t0 < 3000, `${text.slice(0, 30)}: ${Date.now() - t0} ms`);
  }
});

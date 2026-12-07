// The feed pickup: a site names its expert's article feed, and each new item
// becomes an article through the Yomli inbox's own path (its door's keep, its
// job, its runner: the core's cleaning, a trial build, the hold, the credit),
// once, with no change on the side that writes the articles.
//
// The feeds are invented and served by a stand-in for fetch (test/fixtures/feeds);
// D1 and R2 are the inbox's stand-ins; the go-live step is a stand-in that
// records what it was given. Nothing is fetched from the network, deployed,
// sent or created anywhere. Every site, person, account, host and article
// here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sample, tmp, root } from './helpers.js';
import { buildSite, extractJsonLd } from '../core/index.js';
import { standInD1, standInR2, standInCtx } from './inbox-stand-ins.js';
import { migrate, jobOf } from '../inbox/src/queue.js';
import { migrateFeeds, setFeed, clearFeed, feedOf, seenItems, EVERY_SECONDS } from '../inbox/src/feeds.js';
import { pickUpFeeds, itemId, FIRST_TAKE } from '../inbox/src/feed-pickup.js';
import { fetchFeed, feedAddressProblem, privateAddress, FEED_MAX_BYTES } from '../inbox/src/feed-fetch.js';
import { parseFeed, FeedError, MOST_DEPTH } from '../inbox/src/feed-parse.js';
import { inboxScheduled } from '../inbox/src/worker.js';
import { DOH_URL } from '../inbox/src/feed-dns.js';
import { createWakeHandler } from '../inbox/src/server.js';
import { createRunner } from '../inbox/src/local.js';
import { folderSites } from '../inbox/src/sites.js';

const SITE = 'larkfield-energy';
const ACCOUNT = 'yomli-0001'; // the sample site's one expert: Priya Raman (site.json, yomli)
const FEED = 'https://experts.example/p/priya-raman/articles.xml';
const fixture = (name) => fs.readFileSync(path.join(root, 'test', 'fixtures', 'feeds', name), 'utf8');
const graphOf = (html) => extractJsonLd(html).map((x) => JSON.parse(x)).flatMap((x) => x['@graph'] || [x]);
const COLD = 'why-a-cold-office-is-often-a-ventilation-problem-not-a-heating-one';
const BILL = 'three-numbers-to-read-on-your-energy-bill-before-you-call-anyone';

// A stand-in for fetch: each address answers what the test put there. The
// pickup looks each feed's name up over https before it fetches it
// (inbox/src/feed-dns.js); those questions are answered here from `names`
// (any name not in it leads to one invented public address) and are not
// counted in `asked`.
function feedServer() {
  const routes = new Map();
  const asked = [];
  const names = new Map();
  const fetch = async (url, init = {}) => {
    if (String(url).startsWith(`${DOH_URL}?`)) return dnsAnswer(new URL(url), names);
    asked.push({ url, init });
    const route = routes.get(url);
    if (!route) return new Response('Not found', { status: 404 });
    return route(init);
  };
  const serve = (url, body, type = 'application/rss+xml; charset=utf-8', headers = {}) => routes.set(url, () => new Response(body, { status: 200, headers: { 'content-type': type, ...headers } }));
  return { routes, asked, fetch, serve, names };
}
function dnsAnswer(u, names) {
  const name = u.searchParams.get('name');
  const v6 = u.searchParams.get('type') === 'AAAA';
  const all = [names.get(name) ?? '93.184.216.34'].flat();
  const answer = all.filter((a) => a.includes(':') === v6).map((data) => ({ name, type: v6 ? 28 : 1, TTL: 60, data }));
  return Response.json({ Status: 0, Answer: answer }, { headers: { 'content-type': 'application/dns-json' } });
}

// One client site, live already, the inbox's database and storage, its runner, and a feed server.
async function setUp(t, { change } = {}) {
  const sitesRoot = tmp('feed-sites');
  fs.cpSync(sample, path.join(sitesRoot, SITE), { recursive: true });
  if (change) {
    const file = path.join(sitesRoot, SITE, 'site.json');
    fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, 'utf8'))), null, 2));
  }
  t.after(() => fs.rmSync(sitesRoot, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-07T08:00:00Z');
  const now = () => clock;
  const seconds = () => Math.floor(clock / 1000);
  const tick = (s) => { clock += s * 1000; };
  const db = await migrateFeeds(await migrate(standInD1()));
  const files = standInR2();
  const env = { DB: db, FILES: files };
  const sent = [];
  const kept = tmp('feed-sent');
  t.after(() => fs.rmSync(kept, { recursive: true, force: true }));
  let version = 1;
  const goLive = {
    // The runner throws its build away after the go-live step: a copy is kept for the test to read.
    async publish(site, build) { version += 1; const pub = path.join(kept, `v${version}`); fs.cpSync(build.pub, pub, { recursive: true }); sent.push({ site, version, pub }); return { version }; },
    async makeLive() { return {}; },
  };
  const logs = [];
  const runner = createRunner({ db, files, sites: folderSites(sitesRoot), goLive, now: seconds, log: (l) => logs.push(l) });
  const server = feedServer();
  const pickUp = (options = {}) => pickUpFeeds(env, { now, fetch: server.fetch, ...options });
  // Every feed due now: the timer's own condition, without waiting six hours.
  const dueNow = async () => db.prepare('UPDATE inbox_feeds SET next_check = ?').bind(seconds()).run();
  const jobs = async () => (await db.prepare('SELECT * FROM inbox_jobs ORDER BY received, receipt').all()).results;
  const siteDir = path.join(sitesRoot, SITE);
  const file = (rel) => { const p = path.join(siteDir, rel); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; };
  return { db, files, env, runner, server, pickUp, dueNow, jobs, sent, logs, now, seconds, tick, siteDir, file, sitesRoot };
}

test('an expert\'s RSS feed: two new articles go in once, through the inbox\'s job, cleaning, trial build and credit; a second reading takes nothing', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });

  const [read] = await s.pickUp();
  assert.equal(read.kind, 'rss');
  assert.equal(read.taken, 2);
  assert.equal(read.edits, 0);
  // The same path as a hand-over from Yomli: an import job of the inbox, its file in the inbox's storage.
  const [job] = await s.jobs();
  assert.equal(job.kind, 'import');
  assert.equal(job.state, 'received');
  assert.equal(job.receipt, read.receipt);
  assert.match(job.body_key, new RegExp(`^inbox/${SITE}/r_[0-9a-f]{32}\\.json$`));
  const handOver = JSON.parse(await (await s.files.get(job.body_key)).text());
  assert.deepEqual(handOver.articles.map((a) => a.account), [ACCOUNT, ACCOUNT], 'credited to the expert\'s account, never to the feed\'s name');
  assert.deepEqual(handOver.articles.map((a) => a.title), ['Three numbers to read on your energy bill before you call anyone', 'Why a cold office is often a ventilation problem, not a heating one'], 'the older first');

  const [ran] = await s.runner.runDue();
  assert.equal(ran.state, 'done', JSON.stringify(ran));
  assert.deepEqual(ran.result.articles.map((a) => a.state), ['live', 'live']);
  assert.equal(s.sent.length, 1, 'one build went to the go-live step');
  const page = fs.readFileSync(path.join(s.sent[0].pub, 'insights', COLD, 'index.html'), 'utf8');
  const posting = graphOf(page).find((x) => x['@type'] === 'BlogPosting' || x['@type'] === 'Article');
  assert.ok(posting, 'the article\'s schema data');
  const ref = [posting.author].flat()[0];
  const author = ref.name ? ref : graphOf(page).find((x) => x['@id'] === ref['@id']);
  assert.equal(author?.name, 'Priya Raman', 'the page names the expert of the site\'s settings');
  assert.match(page, /When staff say an office is cold/);
  assert.ok(fs.existsSync(path.join(s.sent[0].pub, 'insights', BILL, 'index.html')));
  const written = s.file(`content/articles/${COLD}.md`);
  assert.match(written, /author: priya-raman/);
  assert.match(written, /reviewer: tom-akerele/);
  assert.match(written, /date: "?2026-12-07"?/);
  // The feed and the sitemap of the build carry the new articles.
  assert.match(fs.readFileSync(path.join(s.sent[0].pub, 'feed.xml'), 'utf8'), new RegExp(COLD));
  assert.match(fs.readFileSync(path.join(s.sent[0].pub, 'sitemap.xml'), 'utf8'), new RegExp(COLD));

  // Read again, as the timer would six hours later: nothing new, no new job.
  s.tick(EVERY_SECONDS);
  const [again] = await s.pickUp();
  assert.equal(again.receipt, undefined);
  assert.equal((await s.jobs()).length, 1);
  const feed = await feedOf(s.db, SITE, ACCOUNT);
  assert.equal(feed.outcome.items, 2);
  assert.equal(feed.next_check, s.seconds() + EVERY_SECONDS);
});

test('Atom and JSON Feed are read the same way, and the same item in another form of feed is not taken twice', async (t) => {
  for (const [name, type, form] of [['expert-index-author.atom.xml', 'application/atom+xml', 'atom'], ['expert-index-author.json', 'application/feed+json', 'json']]) {
    const s = await setUp(t);
    s.server.serve(FEED, fixture(name), type);
    await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
    const [read] = await s.pickUp();
    assert.equal(read.kind, form);
    assert.equal(read.taken, 2, form);
    const [ran] = await s.runner.runDue();
    assert.deepEqual(ran.result.articles.map((a) => a.state), ['live', 'live'], `${form}: ${JSON.stringify(ran.result)}`);
    const cold = s.file(`content/articles/${COLD}.md`);
    assert.ok(cold, `${form}: the article's file`);
    assert.match(cold, /^title: Why a cold office is often a ventilation problem, not a heating one$/m, `${form}: the title's markup is left out`);
    assert.match(cold, /When staff say an office is cold/);
    assert.match(cold, /## What the survey usually finds/, `${form}: its headings kept`);
    const bill = s.file(`content/articles/${BILL}.md`);
    assert.match(bill, /updated: "?2026-12-01"?/, `${form}: the day it was changed`);
    assert.match(bill, /It needs the bills, and an hour\./);
  }
  // JSON Feed and RSS give the same ids: a site whose feed moves from one to the other takes nothing twice.
  const s = await setUp(t);
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  assert.equal((await s.pickUp())[0].taken, 2);
  await s.runner.runDue();
  const moved = 'https://experts.example/p/priya-raman/articles.json';
  s.server.serve(moved, fixture('expert-index-author.json'), 'application/feed+json');
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: moved, now: s.seconds() });
  const [read] = await s.pickUp();
  assert.equal(read.kind, 'json');
  assert.equal(read.taken, 0, 'nothing new');
  assert.equal(read.edits, 2, 'its words differ from the RSS feed\'s: an edit of each');
  const [ran] = await s.runner.runDue();
  assert.deepEqual(ran.result.articles.map((a) => a.state), ['updated', 'updated']);
  const files = fs.readdirSync(path.join(s.siteDir, 'content', 'articles'));
  assert.deepEqual(files.filter((f) => f.startsWith('why-a-cold') || f.startsWith('three-numbers')).sort(), [`${BILL}.md`, `${COLD}.md`], 'one page each, at the same address');
});

test('taken once: not again after a take-back or a removal, nor after the feed is cleared and set again; an edit changes the page the site has, and never puts back one it took off', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  await s.pickUp();
  await s.runner.runDue();
  // The client takes the cold-office article off their site.
  fs.rmSync(path.join(s.siteDir, 'content', 'articles', `${COLD}.md`));
  await clearFeed(s.db, { site: SITE, account: ACCOUNT });
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  s.tick(60);
  const [again] = await s.pickUp();
  assert.equal(again.receipt, undefined, 'the feed set again brings nothing it brought before');
  assert.equal(s.file(`content/articles/${COLD}.md`), null);

  // The expert edits both articles in the feed.
  s.server.serve(FEED, fixture('expert-index-author.rss.xml')
    .replace('On the surveys we run, that fixes the complaint less than half the time.', 'On the surveys we run, that fixes the complaint about a third of the time.')
    .replace('It needs the bills, and an hour.', 'It needs the bills, and an afternoon.'));
  s.tick(EVERY_SECONDS);
  const [edited] = await s.pickUp();
  assert.equal(edited.taken, 0);
  assert.equal(edited.edits, 2);
  const [ran] = await s.runner.runDue();
  const byState = Object.fromEntries(ran.result.articles.map((a) => [a.state, a]));
  assert.ok(byState.updated, JSON.stringify(ran.result));
  assert.match(s.file(`content/articles/${BILL}.md`), /It needs the bills, and an afternoon\./, 'the page the site has is changed in place');
  assert.match(byState.refused.why, /no longer on the site/);
  assert.equal(s.file(`content/articles/${COLD}.md`), null, 'the article the client took off is not put back');
  assert.equal(fs.readdirSync(path.join(s.siteDir, 'content', 'articles')).filter((f) => f.startsWith('why-a-cold')).length, 0);

  // The same edit read again is no new edit.
  s.tick(EVERY_SECONDS);
  const [still] = await s.pickUp();
  assert.equal(still.receipt, undefined);
});

test('a site whose articles wait for its client\'s yes holds what the feed brings, sends nothing, and takes it once', async (t) => {
  const s = await setUp(t, { change: (site) => ({ ...site, yomli: { ...site.yomli, publish: 'after_approval' } }) });
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  assert.equal((await s.pickUp())[0].taken, 2);
  const [ran] = await s.runner.runDue();
  assert.deepEqual(ran.result.articles.map((a) => a.state), ['held', 'held']);
  assert.match(ran.result.articles[0].why, /client's yes/);
  assert.equal(s.sent.length, 0, 'nothing went to the go-live step');
  assert.ok(s.file(`content/held/${COLD}.md`));
  assert.equal(s.file(`content/articles/${COLD}.md`), null);
  s.tick(EVERY_SECONDS);
  assert.equal((await s.pickUp())[0].receipt, undefined);
  assert.equal((await s.jobs()).length, 1);
});

test('a hostile feed: no entity expanded, no script, frame, form, handler, outside picture or SVG reaches the page, only https links stay links, and the name is the expert\'s', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('hostile.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  const [read] = await s.pickUp();
  assert.equal(read.taken, 1);
  const handOver = JSON.parse(await (await s.files.get((await s.jobs())[0].body_key)).text());
  assert.ok(JSON.stringify(handOver).length < 10000, 'the entities were never expanded');
  assert.doesNotMatch(JSON.stringify(handOver), /root:|passwd/);
  const [ran] = await s.runner.runDue();
  const [a] = ran.result.articles;
  assert.equal(a.state, 'live', JSON.stringify(ran.result));
  const slug = a.slug;
  const written = s.file(`content/articles/${slug}.md`);
  for (const bad of [/<script/i, /<iframe/i, /<form/i, /<svg/i, /<img/i, /<object/i, /<style/i, /onclick|onerror|onload/i, /javascript:/i, /\]\(data:/i, /collector\.example/, /tracker\.example/, /images\.elsewhere\.example/, /ads\.example/, /Somebody Else/]) assert.doesNotMatch(written, bad, String(bad));
  assert.match(written, /\[insights\]\(https:\/\/larkfield\.example\/insights\/\)/, 'a plain https link stays a link');
  assert.match(written, /author: priya-raman/);
  const page = fs.readFileSync(path.join(s.sent[0].pub, 'insights', slug, 'index.html'), 'utf8');
  // The article's own words: the site's own lead form and scripts stand outside them.
  const body = page.slice(page.indexOf('<article'), page.indexOf('</article>'));
  assert.ok(body.length > 200, 'the article is on the page');
  for (const bad of [/<script(?![^>]*application\/ld\+json)/i, /<iframe/i, /<form/i, /<svg[^>]*onload/i, /images\.elsewhere\.example/, /href="(javascript|data):/i, /onerror=/i, /Somebody Else/]) assert.doesNotMatch(body, bad, String(bad));
  assert.match(body, /Insulating the edges first is usually the cheapest saving/);
});

test('a messy feed: a byte-order mark, unescaped HTML, an item with only a link, one with no id (passed over), a guid twice (one item), one with no date (dated the day it was read), an empty title (refused by the inbox)', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('messy.rss.xml'), 'text/xml');
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  const [read] = await s.pickUp();
  assert.equal(read.without_id, 1);
  assert.equal(read.taken, 4, JSON.stringify(read));
  const [ran] = await s.runner.runDue();
  const states = ran.result.articles.map((a) => a.state).sort();
  assert.deepEqual(states, ['live', 'live', 'live', 'refused'], JSON.stringify(ran.result));
  const refused = ran.result.articles.find((a) => a.state === 'refused');
  assert.match(refused.why, /title/);
  assert.match(s.file('content/articles/draughts-doors-the-stairwell-effect.md'), /\*\*Every\*\* door left open/);
  assert.match(s.file('content/articles/draughts-doors-the-stairwell-effect.md'), /date: "?2026-12-06"?/, 'EST read as a zone');
  assert.match(s.file('content/articles/radiator-valves-that-nobody-has-turned-in-ten-years.md'), /A valve stuck open/);
  const undated = fs.readdirSync(path.join(s.siteDir, 'content', 'articles')).find((f) => f.startsWith('no-date-at-all'));
  assert.match(s.file(`content/articles/${undated}`), /date: "?2026-12-07"?/);
  assert.match(s.file(`content/articles/${undated}`), /a dash in numbers/);
  // The refused item was handed over once; it is not tried again.
  s.tick(EVERY_SECONDS);
  assert.equal((await s.pickUp())[0].receipt, undefined);
});

test('the first reading of a feed takes its newest ten; the older ones never come', async (t) => {
  const s = await setUp(t);
  const items = Array.from({ length: 15 }, (_, i) => {
    const day = String(15 - i).padStart(2, '0');
    return `<item><title>Survey note number ${15 - i} on heat loss in older offices</title><guid>note-${15 - i}</guid><pubDate>${new Date(`2026-11-${day}T06:00:00Z`).toUTCString()}</pubDate><description>&lt;p&gt;What survey ${15 - i} found in an older office: heat lost at the edges of the roof and the window frames.&lt;/p&gt;</description></item>`;
  });
  s.server.serve(FEED, `<?xml version="1.0"?><rss version="2.0"><channel><title>Notes</title>${items.join('')}</channel></rss>`);
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  const [read] = await s.pickUp();
  assert.equal(read.taken, FIRST_TAKE);
  assert.equal(read.passed, 5);
  const handOver = JSON.parse(await (await s.files.get((await s.jobs())[0].body_key)).text());
  assert.deepEqual(handOver.articles.map((a) => a.title.match(/\d+/)[0]), ['6', '7', '8', '9', '10', '11', '12', '13', '14', '15']);
  const seen = await seenItems(s.db, SITE, ACCOUNT);
  assert.equal([...seen.values()].filter((r) => r.state === 'passed').length, 5);
  s.tick(EVERY_SECONDS);
  assert.equal((await s.pickUp())[0].receipt, undefined, 'the passed five are not taken later');
});

test('the Worker\'s timer reads a due feed and wakes the runner for what it brought, in the same run', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  const internal = crypto.randomBytes(32).toString('base64url');
  const waker = createWakeHandler({ runner: s.runner, secret: internal });
  let wakes = 0;
  const toRunner = async (request) => { wakes += 1; return waker.handle(request); };
  const env = { ...s.env, INTERNAL_SECRET: internal };
  const timer = async () => { const ctx = standInCtx(); inboxScheduled({}, env, ctx, { toRunner, now: s.now, fetch: s.server.fetch }); await ctx.settled(); await waker.idle(); };
  await timer();
  assert.equal(wakes, 1);
  assert.equal((await s.jobs())[0].state, 'done');
  assert.ok(s.file(`content/articles/${COLD}.md`));
  // Five minutes later the feed is not due, and nothing is due in the inbox: the container is not woken.
  s.tick(300);
  const asked = s.server.asked.length;
  await timer();
  assert.equal(s.server.asked.length, asked, 'the feed is not read before it is due');
  assert.equal(wakes, 1);
});

test('a site\'s line of waiting hand-overs full: the feed\'s items wait for the next reading, which reads the whole feed again', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'), 'application/rss+xml', { etag: '"v1"' });
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  // Twenty jobs of the site that have not run.
  for (let i = 0; i < 20; i++) await s.db.prepare("INSERT INTO inbox_jobs (receipt, site, kind, received, state, not_before) VALUES (?, ?, 'import', ?, 'received', ?)").bind(`r_${String(i).padStart(32, '0')}`, SITE, s.seconds(), s.seconds() + 99999).run();
  const [read] = await s.pickUp();
  assert.equal(read.receipt, undefined);
  assert.match(read.waiting, /waiting/);
  const feed = await feedOf(s.db, SITE, ACCOUNT);
  assert.equal(feed.etag, null, 'no etag kept: the next reading gets the feed in full');
  assert.equal(feed.next_check, s.seconds() + 600);
  await s.db.prepare("DELETE FROM inbox_jobs WHERE receipt LIKE 'r_0000%'").run();
  s.tick(600);
  const [later] = await s.pickUp();
  assert.equal(later.taken, 2);
  assert.equal(s.server.asked.at(-1).init.headers['if-none-match'], undefined);
  s.tick(EVERY_SECONDS);
  await s.pickUp();
  assert.equal(s.server.asked.at(-1).init.headers['if-none-match'], '"v1"', 'once all is taken, the etag is kept and sent');
});

// ---- bad input -------------------------------------------------------------------------------

test('a feed\'s address: https to a named public host only', () => {
  for (const bad of ['http://experts.example/feed.xml', 'https://127.0.0.1/feed.xml', 'https://2130706433/feed.xml', 'https://0x7f.0.0.1/feed', 'https://10.0.0.5/feed', 'https://[::1]/feed', 'https://[::ffff:169.254.169.254]/', 'https://localhost/feed', 'https://intranet.local/feed', 'https://db.internal/feed', 'https://experts.example:8443/feed', 'https://user:pass@experts.example/feed', 'ftp://experts.example/feed', 'file:///etc/passwd', 'https://experts/feed', 'not an address', '']) {
    assert.ok(feedAddressProblem(bad), bad);
  }
  for (const good of ['https://experts.example/p/priya-raman/articles.xml', 'https://www.experts.example/feed?author=5521', 'https://experts.example:443/feed']) assert.equal(feedAddressProblem(good), null, good);
  for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:a00:1']) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ['93.184.216.34', '2606:4700::6810:84e5']) assert.equal(privateAddress(ip), false, ip);
});

test('a feed set to a private address is refused at once; a public name that leads to one is refused before it is fetched', async (t) => {
  const s = await setUp(t);
  await assert.rejects(setFeed(s.db, { site: SITE, account: ACCOUNT, url: 'https://169.254.169.254/latest/meta-data', now: s.seconds() }), /by number/);
  await assert.rejects(setFeed(s.db, { site: SITE, account: ACCOUNT, url: 'https://metadata.internal/', now: s.seconds() }), /private network/);
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  const [read] = await s.pickUp({ resolve: async () => ['10.0.0.7'] });
  assert.match(read.error, /private address/);
  assert.equal(s.server.asked.length, 0, 'nothing was fetched');
  assert.equal((await s.jobs()).length, 0);
  const feed = await feedOf(s.db, SITE, ACCOUNT);
  assert.equal(feed.failures, 1);
  assert.equal(feed.next_check, s.seconds() + 2 * EVERY_SECONDS, 'a failing feed is read less often');
});

test('a redirect is followed only to an address that passes every check the first one does', async (t) => {
  const s = await setUp(t);
  const moved = 'https://experts.example/p/priya-raman/articles/';
  s.server.routes.set(FEED, () => new Response(null, { status: 301, headers: { location: '/p/priya-raman/articles/' } }));
  s.server.serve(moved, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  assert.equal((await s.pickUp())[0].taken, 2, 'a move on the same host is followed');

  for (const where of ['https://collector.example/feed.xml', 'http://experts.example/p/priya-raman/articles/', 'https://experts.example.collector.example/feed', 'https://169.254.169.254/latest/meta-data']) {
    const s2 = await setUp(t);
    s2.server.names.set('collector.example', '10.0.0.9');
    s2.server.names.set('experts.example.collector.example', ['93.184.216.34', 'fd00::9']);
    s2.server.routes.set(FEED, () => new Response(null, { status: 302, headers: { location: where } }));
    s2.server.serve(where, fixture('expert-index-author.rss.xml'));
    await setFeed(s2.db, { site: SITE, account: ACCOUNT, url: FEED, now: s2.seconds() });
    const [read] = await s2.pickUp();
    assert.match(read.error, /refused|private address/, where);
    assert.deepEqual(s2.server.asked.map((a) => a.url), [FEED], `${where}: never asked`);
    assert.equal((await s2.jobs()).length, 0);
  }
  // A loop on the same host ends.
  const s3 = await setUp(t);
  s3.server.routes.set(FEED, () => new Response(null, { status: 302, headers: { location: FEED } }));
  await setFeed(s3.db, { site: SITE, account: ACCOUNT, url: FEED, now: s3.seconds() });
  assert.match((await s3.pickUp())[0].error, /more than 3 times/);
  assert.equal(s3.server.asked.length, 4);
});

test('a huge feed is refused, whether its length is said or not, and costs no more than its limit to find out', async (t) => {
  const s = await setUp(t);
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  s.server.routes.set(FEED, () => new Response('x', { status: 200, headers: { 'content-length': String(50 * 1024 * 1024) } }));
  assert.match((await s.pickUp())[0].error, /larger than/);
  // Streamed with no length: read to the limit, and no further.
  let sentBytes = 0;
  s.server.routes.set(FEED, () => new Response(new ReadableStream({
    pull(c) { if (sentBytes > 64 * 1024 * 1024) { c.close(); return; } const chunk = new Uint8Array(256 * 1024).fill(0x61); sentBytes += chunk.length; c.enqueue(chunk); },
  }), { status: 200 }));
  await s.dueNow();
  const [read] = await s.pickUp();
  assert.match(read.error, /larger than/);
  assert.ok(sentBytes <= FEED_MAX_BYTES + 512 * 1024, `read ${sentBytes} bytes`);
  assert.equal((await s.jobs()).length, 0);
});

test('a slow server is given up on within the time limit, the body\'s last byte included', async () => {
  const drip = async () => new Response(new ReadableStream({
    async pull(c) { await new Promise((r) => setTimeout(r, 200)); c.enqueue(new TextEncoder().encode('<')); },
  }), { status: 200 });
  const started = Date.now();
  await assert.rejects(fetchFeed(FEED, { fetch: drip, resolve: async () => ['93.184.216.34'], seconds: 1 }), /longer than/);
  assert.ok(Date.now() - started < 2500, `${Date.now() - started} ms`);
  // A server that never answers at all, and ignores the abort.
  const never = () => new Promise(() => {});
  const t0 = Date.now();
  await assert.rejects(fetchFeed(FEED, { fetch: never, resolve: async () => ['93.184.216.34'], seconds: 1 }), /longer than/);
  assert.ok(Date.now() - t0 < 2500);
});

test('nested or swollen feeds are refused quickly, and a full-size feed costs little to read', () => {
  const deep = `<?xml version="1.0"?><rss version="2.0"><channel>${'<x>'.repeat(200000)}</channel></rss>`;
  assert.throws(() => parseFeed(deep), (e) => e instanceof FeedError && e.message.includes(`${MOST_DEPTH} deep`));
  const many = `<?xml version="1.0"?><rss version="2.0"><channel>${'<x/>'.repeat(300000)}</channel></rss>`;
  assert.throws(() => parseFeed(many), /more than \d+ elements/);
  const nestedJson = `{"version":"https://jsonfeed.org/version/1.1","items":[${'['.repeat(500000)}${']'.repeat(500000)}]}`;
  const r = (() => { try { return parseFeed(nestedJson); } catch (e) { return e; } })();
  assert.ok(r instanceof FeedError || (r.items && r.items.length === 0), 'refused or read as no item, never a crash');
  // A feed at the size limit: 200 items of some 10 KB each.
  const para = '<p>Heat leaves an older office through its roof, its windows and the gaps nobody sealed. </p>'.repeat(100);
  const big = `<?xml version="1.0"?><rss version="2.0"><channel><title>Big</title>${Array.from({ length: 200 }, (_, i) => `<item><title>Item ${i}</title><guid>big-${i}</guid><description><![CDATA[${para}]]></description></item>`).join('')}</channel></rss>`;
  assert.ok(big.length > 1.7 * 1024 * 1024 && big.length < FEED_MAX_BYTES, `${big.length}`);
  const t0 = process.hrtime.bigint();
  const parsed = parseFeed(big);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(parsed.items.length, 200);
  assert.ok(ms < 1500, `${ms} ms to read a feed of ${big.length} bytes`);
});

test('a feed that is not one: an HTML page, a JSON that is no JSON Feed, an error answer', async (t) => {
  const s = await setUp(t);
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  for (const [body, status, why] of [['<!doctype html><html><body>Hello</body></html>', 200, /not a feed/], ['{"items":[]}', 200, /not a JSON Feed/], ['Server error', 500, /answered 500/], ['', 200, /neither XML nor JSON/]]) {
    s.server.routes.set(FEED, () => new Response(body, { status, headers: { 'content-type': 'text/html' } }));
    await s.dueNow();
    const [read] = await s.pickUp();
    assert.match(read.error, why, body);
  }
  assert.equal((await s.jobs()).length, 0);
});

test('an item id is the same for the same item of the same expert, and differs between experts', async () => {
  assert.equal(await itemId(ACCOUNT, 'ei-article-5521'), await itemId(ACCOUNT, 'ei-article-5521'));
  assert.notEqual(await itemId(ACCOUNT, 'ei-article-5521'), await itemId('yomli-0002', 'ei-article-5521'));
  assert.match(await itemId(ACCOUNT, 'https://experts.example/a?b=c#d'), /^feed-[0-9a-f]{32}$/);
});

test('a feed\'s item can only be its own expert\'s: the account comes from the site\'s setting, and an account the site does not name is refused by the inbox', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: 'yomli-9999', url: FEED, now: s.seconds() });
  await s.pickUp();
  const [ran] = await s.runner.runDue();
  assert.deepEqual(ran.result.articles.map((a) => a.state), ['refused', 'refused']);
  assert.match(ran.result.articles[0].why, /takes no article from the Yomli account "yomli-9999"/);
  assert.equal(s.sent.length, 0);
});

test('the receipt of a feed\'s hand-over is the inbox\'s own', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('expert-index-author.json'), 'application/feed+json');
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  const [read] = await s.pickUp();
  await s.runner.runDue();
  const job = await jobOf(s.db, read.receipt);
  assert.equal(job.state, 'done');
  assert.deepEqual(job.result.articles.map((a) => a.id), (await s.db.prepare('SELECT item FROM inbox_feed_items WHERE receipt = ? ORDER BY first_seen').bind(read.receipt).all()).results.map((r) => r.item).sort((a, b) => job.result.articles.findIndex((x) => x.id === a) - job.result.articles.findIndex((x) => x.id === b)));
  assert.ok(job.result.published.version >= 2);
});

test('the built sample with two articles from a feed still builds to publish with its feeds whole', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, fixture('expert-index-author.rss.xml'));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  await s.pickUp();
  await s.runner.runDue();
  const out = tmp('feed-built');
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const b = await buildSite({ siteDir: s.siteDir, outDir: out, quiet: true });
  const feed = fs.readFileSync(path.join(b.pub, 'feed.xml'), 'utf8');
  const json = JSON.parse(fs.readFileSync(path.join(b.pub, 'feed.json'), 'utf8'));
  assert.ok(json.items.some((i) => i.url.includes(COLD)));
  assert.ok(json.items.some((i) => i.url.includes(BILL)));
  assert.equal((feed.match(/<item>|<entry>/g) || []).length, json.items.length);
});

// From the tenth join's separate look (read there, run here first): a feed moved to a new address
// brought its whole archive, an item the inbox refused never came even once the feed mended it,
// and a date far in the future was taken as the article's day.
const notes = (from, to, prefix = 'note') => Array.from({ length: to - from + 1 }, (_, k) => {
  const n = to - k;
  const day = new Date(Date.parse('2026-06-01T06:00:00Z') + n * 86400 * 1000);
  return `<item><title>Survey ${prefix} number ${n} on heat loss in older offices</title><guid>${prefix}-${n}</guid><pubDate>${day.toUTCString()}</pubDate><description>&lt;p&gt;What survey ${n} found in an older office: heat lost at the edges of the roof and the window frames.&lt;/p&gt;</description></item>`;
}).join('');
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Notes</title>${items}</channel></rss>`;

test('a feed moved to a new address brings its newest ten, not its archive', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, rss(notes(1, 12)));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  const [first] = await s.pickUp();
  assert.equal(first.taken, FIRST_TAKE);
  // The expert's feed moves; the new address lists the same twelve and thirty older ones under new ids.
  const MOVED = 'https://experts.example/p/priya-raman/feed/';
  s.server.serve(MOVED, rss(notes(1, 30, 'moved')));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: MOVED, now: s.seconds() });
  s.tick(60);
  const [moved] = await s.pickUp();
  assert.equal(moved.taken, FIRST_TAKE, JSON.stringify(moved));
  assert.equal(moved.passed, 20);
  assert.equal(moved.waiting, undefined, 'nothing is left to come later');
  // Read again: nothing more comes, and a new item does.
  s.server.serve(MOVED, rss(notes(1, 31, 'moved')));
  s.tick(EVERY_SECONDS);
  const [later] = await s.pickUp();
  assert.equal(later.taken, 1, JSON.stringify(later));
  // A failure after a reading does not make the next reading a first one.
  s.server.routes.delete(MOVED);
  s.tick(EVERY_SECONDS);
  assert.ok((await s.pickUp())[0].error);
  s.server.serve(MOVED, rss(notes(1, 45, 'moved')));
  await s.dueNow();
  const [after] = await s.pickUp();
  assert.equal(after.taken, 14, JSON.stringify(after));
});

test('an item the inbox refused comes again once the feed mends it, and not before', async (t) => {
  const s = await setUp(t);
  const item = (title) => `<item><title>${title}</title><guid>untitled-1</guid><pubDate>${new Date('2026-12-01T06:00:00Z').toUTCString()}</pubDate><description>&lt;p&gt;Why the coldest room in an older office is often the one with the newest radiator, and what to check first.&lt;/p&gt;</description></item>`;
  s.server.serve(FEED, rss(item('')));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  assert.equal((await s.pickUp())[0].taken, 1);
  const [ran] = await s.runner.runDue();
  assert.deepEqual(ran.result.articles.map((a) => a.state), ['refused']);
  s.tick(EVERY_SECONDS);
  assert.equal((await s.pickUp())[0].receipt, undefined, 'unchanged, it is not tried again');
  s.server.serve(FEED, rss(item('The coldest room has the newest radiator')));
  s.tick(EVERY_SECONDS);
  const [mended] = await s.pickUp();
  assert.equal(mended.taken, 1, JSON.stringify(mended));
  assert.equal(mended.edits, 0);
  const [ran2] = await s.runner.runDue();
  assert.deepEqual(ran2.result.articles.map((a) => a.state), ['live'], JSON.stringify(ran2.result));
  assert.ok(fs.readdirSync(path.join(s.siteDir, 'content', 'articles')).some((f) => f.startsWith('the-coldest-room')));
  // Now live, a later change is an edit of its page.
  s.server.serve(FEED, rss(item('The coldest room often has the newest radiator')));
  s.tick(EVERY_SECONDS);
  const [edited] = await s.pickUp();
  assert.equal(edited.edits, 1, JSON.stringify(edited));
  assert.equal(edited.taken, 0);
});

test('a date far in the future is not believed: the article is dated the day it was read', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, rss(`<item><title>A survey note dated two centuries ahead of its time</title><guid>ahead-1</guid><pubDate>${new Date('2199-01-01T06:00:00Z').toUTCString()}</pubDate><description>&lt;p&gt;What a survey found in an older office: heat lost at the edges of the roof and the window frames.&lt;/p&gt;</description></item>`));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  await s.pickUp();
  await s.runner.runDue();
  const page = fs.readdirSync(path.join(s.siteDir, 'content', 'articles')).find((f) => f.startsWith('a-survey-note-dated'));
  assert.ok(page);
  assert.match(s.file(`content/articles/${page}`), /date: "?2026-12-07"?/);
});

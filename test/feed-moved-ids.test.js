// A feed that moves to a new address and gives the same articles new ids, and
// a feed's last reading kept by the code before the moved-feed rule.
//
//   1. An expert's feed moves (a new platform, say) and its items carry new
//      ids (guids) but the same article addresses and titles. The site's
//      pages stay one page each, at the same address: the moved feed's item
//      takes over the page it already had (core/articles-in.js), so a later
//      edit by the new feed changes that page. Items of one feed that share an
//      address but are other articles (a feed that links every item to the
//      author's page) still make a page each, as before.
//   2. A failed reading kept by the code before the moved-feed rule wrote no
//      "read" mark. A feed whose expert already has items seen is then judged
//      read before, so a reading with more than ten new items passes none of
//      them; a new address whose own first reading fails is still a first
//      reading once it is read (inbox/src/feed-pickup.js).
//
// Nothing is fetched from the network: the feeds and the name lookups are
// stand-ins (as in feed-pickup.test.js). Every site, person, account, host and
// article here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sample, tmp } from './helpers.js';
import { standInD1, standInR2 } from './inbox-stand-ins.js';
import { migrate } from '../inbox/src/queue.js';
import { migrateFeeds, setFeed, feedOf, seenItems, EVERY_SECONDS } from '../inbox/src/feeds.js';
import { pickUpFeeds, FIRST_TAKE } from '../inbox/src/feed-pickup.js';
import { DOH_URL } from '../inbox/src/feed-dns.js';
import { createRunner } from '../inbox/src/local.js';
import { folderSites } from '../inbox/src/sites.js';
import { importArticles, fromYomliOnSite } from '../core/articles-in.js';

const SITE = 'larkfield-energy';
const ACCOUNT = 'yomli-0001'; // the sample site's one expert (site.json, yomli)
const FEED = 'https://experts.example/p/priya-raman/articles.xml';
const MOVED = 'https://notes.experts.example/priya-raman/feed/';
const ARTICLE = (n) => `https://experts.example/p/priya-raman/survey-${n}`;

function feedServer() {
  const routes = new Map();
  const fetch = async (url) => {
    if (String(url).startsWith(`${DOH_URL}?`)) {
      const u = new URL(url);
      const v6 = u.searchParams.get('type') === 'AAAA';
      return Response.json({ Status: 0, Answer: v6 ? [] : [{ name: u.searchParams.get('name'), type: 1, TTL: 60, data: '93.184.216.34' }] }, { headers: { 'content-type': 'application/dns-json' } });
    }
    const route = routes.get(url);
    return route ? route() : new Response('Not found', { status: 404 });
  };
  const serve = (url, body) => routes.set(url, () => new Response(body, { status: 200, headers: { 'content-type': 'application/rss+xml; charset=utf-8' } }));
  return { routes, fetch, serve };
}

async function setUp(t) {
  const sitesRoot = tmp('moved-ids-sites');
  fs.cpSync(sample, path.join(sitesRoot, SITE), { recursive: true });
  t.after(() => fs.rmSync(sitesRoot, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-07T08:00:00Z');
  const now = () => clock;
  const seconds = () => Math.floor(clock / 1000);
  const tick = (s) => { clock += s * 1000; };
  const db = await migrateFeeds(await migrate(standInD1()));
  const files = standInR2();
  const env = { DB: db, FILES: files };
  const goLive = { async publish() { return { version: 2 }; }, async makeLive() { return {}; } };
  const runner = createRunner({ db, files, sites: folderSites(sitesRoot), goLive, now: seconds, log: () => {} });
  const server = feedServer();
  const pickUp = () => pickUpFeeds(env, { now, fetch: server.fetch });
  const dueNow = async () => db.prepare('UPDATE inbox_feeds SET next_check = ?').bind(seconds()).run();
  const siteDir = path.join(sitesRoot, SITE);
  // Every page that came by the feed, live or held.
  const pages = () => [...fromYomliOnSite(siteDir).values()].filter((p) => p.meta.yomli.via === 'feed');
  return { db, env, runner, server, pickUp, dueNow, seconds, tick, siteDir, pages };
}

// Items n..1, newest first, each with its own address; `ids` names the guids, `words` a body change.
const items = (from, to, { ids = 'note', link = ARTICLE, title = (n) => `Survey number ${n} on heat loss in older offices`, words = '' } = {}) => Array.from({ length: to - from + 1 }, (_, k) => {
  const n = to - k;
  const day = new Date(Date.parse('2026-06-01T06:00:00Z') + n * 86400 * 1000);
  return `<item><title>${title(n)}</title><link>${link(n)}</link><guid isPermaLink="false">${ids}-${n}</guid><pubDate>${day.toUTCString()}</pubDate><description>&lt;p&gt;What survey ${n} found in an older office: heat lost at the edges of the roof and the window frames.${words}&lt;/p&gt;</description></item>`;
}).join('');
const rss = (body) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Notes</title>${body}</channel></rss>`;
const slugs = (pages) => pages.map((p) => p.slug).sort();

test('a moved feed that gives the same articles new ids adds no page the site already has, and its edits reach those pages', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, rss(items(1, 12)));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  assert.equal((await s.pickUp())[0].taken, FIRST_TAKE);
  await s.runner.runDue();
  const before = slugs(s.pages());
  assert.equal(before.length, FIRST_TAKE);

  // The feed moves: the same twelve articles at the same addresses, under new guids, and one new one.
  s.server.serve(MOVED, rss(items(1, 13, { ids: 'moved' })));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: MOVED, now: s.seconds() });
  s.tick(60);
  const [read] = await s.pickUp();
  assert.ok(read.receipt, JSON.stringify(read));
  const [ran] = await s.runner.runDue();
  const states = ran.result.articles.map((a) => a.state);
  assert.equal(states.filter((x) => x === 'live').length, 1, `only the new article makes a page: ${JSON.stringify(ran.result.articles.map((a) => [a.state, a.slug]))}`);
  const after = s.pages();
  assert.equal(after.length, FIRST_TAKE + 1, 'one page more: the new article');
  assert.deepEqual(slugs(after).filter((x) => !before.includes(x)), ['survey-number-13-on-heat-loss-in-older-offices']);
  assert.ok(!after.some((p) => /-\d+$/.test(p.slug.replace(/survey-number-\d+-on/, ''))), `no second page of one article: ${slugs(after).join(', ')}`);
  // Each article the moved feed brought is its page, at its old address, under the feed's new id.
  const taken = ran.result.articles.filter((a) => a.state !== 'live');
  for (const a of taken) assert.ok(before.includes(a.slug), `${a.slug} was a page before`);

  // An edit by the moved feed reaches the page the site had.
  s.server.serve(MOVED, rss(items(1, 13, { ids: 'moved', words: ' Edited after the move.' })));
  s.tick(EVERY_SECONDS);
  const [edited] = await s.pickUp();
  assert.ok(edited.edits >= 1, JSON.stringify(edited));
  const [ranEdit] = await s.runner.runDue();
  assert.ok(ranEdit.result.articles.every((a) => a.state === 'updated'), JSON.stringify(ranEdit.result.articles.map((a) => [a.state, a.why])));
  const twelve = s.pages().find((p) => p.slug === 'survey-number-12-on-heat-loss-in-older-offices');
  assert.match(twelve.text, /Edited after the move/);
  assert.equal(s.pages().length, FIRST_TAKE + 1, 'still one page an article');
});

test('one feed whose items share an address are still other articles: a page each, also after the feed moves', async (t) => {
  const s = await setUp(t);
  const AUTHOR = () => 'https://experts.example/p/priya-raman';
  s.server.serve(FEED, rss(items(1, 3, { link: AUTHOR })));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  assert.equal((await s.pickUp())[0].taken, 3);
  await s.runner.runDue();
  assert.equal(s.pages().length, 3);
  // A fourth item with the same address and another title: its own page.
  s.server.serve(FEED, rss(items(1, 4, { link: AUTHOR })));
  s.tick(EVERY_SECONDS);
  assert.equal((await s.pickUp())[0].taken, 1);
  await s.runner.runDue();
  assert.equal(s.pages().length, 4);
  // The feed moves with new ids: each item finds its own page by its title, and no page is written over by another's.
  s.server.serve(MOVED, rss(items(1, 5, { ids: 'moved', link: AUTHOR })));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: MOVED, now: s.seconds() });
  s.tick(60);
  await s.pickUp();
  const [ran] = await s.runner.runDue();
  assert.deepEqual(ran.result.articles.map((a) => a.state).sort(), ['live', 'updated', 'updated', 'updated', 'updated'], JSON.stringify(ran.result.articles.map((a) => [a.state, a.slug])));
  const after = s.pages();
  assert.equal(after.length, 5);
  for (const p of after) {
    const n = /survey-number-(\d+)-on/.exec(p.slug)[1];
    assert.match(p.text, new RegExp(`What survey ${n} found`), `${p.slug} still holds its own article`);
  }
});

test('the core\'s import: a feed article with a new id takes over its page only where one page of the feed has its address and its title or words', async (t) => {
  const dir = tmp('moved-ids-core');
  fs.cpSync(sample, dir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const body = '<p>When staff say an office is cold, the heating is rarely the first thing to look at.</p>';
  const one = (over = {}) => ({ id: 'feed-00000000000000000000000000000001', account: ACCOUNT, via: 'feed', url: ARTICLE(1), title: 'Why a cold office is often a ventilation problem', body, body_format: 'html', live_at: '2026-12-01', ...over });
  assert.equal((await importArticles({ siteDir: dir, data: [one()], tryBuild: false })).results[0].state, 'live');
  // New id, same address, same title: the same page, now under the new id.
  const again = await importArticles({ siteDir: dir, data: [one({ id: 'feed-00000000000000000000000000000002', url: `http://www.${ARTICLE(1).slice(8)}/` })], tryBuild: false });
  assert.equal(again.results[0].state, 'updated', JSON.stringify(again.results[0]));
  assert.match(again.results[0].notes.join(' '), /new id/);
  const pages = [...fromYomliOnSite(dir).values()].filter((p) => p.meta.yomli.via === 'feed');
  assert.equal(pages.length, 1);
  assert.equal(pages[0].id, 'feed-00000000000000000000000000000002');
  // New id, same address, a new title but the same words: the same page.
  const retitled = await importArticles({ siteDir: dir, data: [one({ id: 'feed-00000000000000000000000000000003', title: 'A cold office: look at the air first' })], tryBuild: false });
  assert.equal(retitled.results[0].state, 'updated');
  // New id, same address, other title and other words: another article, its own page.
  const other = await importArticles({ siteDir: dir, data: [one({ id: 'feed-00000000000000000000000000000004', title: 'Heat pumps in old buildings', body: '<p>Another article altogether, on heat pumps.</p>' })], tryBuild: false });
  assert.equal(other.results[0].state, 'live');
  assert.equal([...fromYomliOnSite(dir).values()].filter((p) => p.meta.yomli.via === 'feed').length, 2);
  // Yomli's own hand-over keeps its ids: a Yomli article with a new id is never taken as another of Yomli's.
  const y = (id) => ({ id, account: ACCOUNT, url: 'https://experts.example/p/priya-raman/notes', title: 'Notes on draughts', body, body_format: 'html', live_at: '2026-12-01' });
  assert.deepEqual((await importArticles({ siteDir: dir, data: [y('y-1'), y('y-2')], tryBuild: false })).results.map((r) => r.state), ['live', 'live']);
  // A page the client changed keeps their words: the new id is not written over it.
  const page = [...fromYomliOnSite(dir).values()].find((p) => p.id === 'feed-00000000000000000000000000000003');
  fs.writeFileSync(path.join(dir, page.rel), page.text.replace('rarely the first thing', 'seldom the first thing'));
  const kept = await importArticles({ siteDir: dir, data: [one({ id: 'feed-00000000000000000000000000000005', title: 'A cold office: look at the air first' })], tryBuild: false });
  assert.equal(kept.results[0].state, 'kept', JSON.stringify(kept.results[0]));
  assert.equal([...fromYomliOnSite(dir).values()].filter((p) => p.meta.yomli.via === 'feed').length, 2);
});

test('a failed reading kept before the moved-feed rule: a feed whose expert has items seen is not read as a new address', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, rss(items(1, 3)));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  assert.equal((await s.pickUp())[0].taken, 3);
  // The last reading failed under the code before the rule: its outcome holds the error alone.
  await s.db.prepare('UPDATE inbox_feeds SET outcome = ? WHERE site = ? AND account = ?').bind(JSON.stringify({ error: 'the feed could not be fetched (an old failure)' }), SITE, ACCOUNT).run();
  // Fourteen new items since: all come, none is passed.
  s.server.serve(FEED, rss(items(1, 17)));
  await s.dueNow();
  const [read] = await s.pickUp();
  assert.equal(read.passed, undefined, JSON.stringify(read));
  assert.equal(read.taken, 14, JSON.stringify(read));
  const seen = await seenItems(s.db, SITE, ACCOUNT);
  assert.equal([...seen.values()].filter((x) => x.state === 'passed').length, 0);
});

test('a new address whose first reading fails is still a first reading once it is read: its newest ten, not its archive', async (t) => {
  const s = await setUp(t);
  s.server.serve(FEED, rss(items(1, 12)));
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: FEED, now: s.seconds() });
  assert.equal((await s.pickUp())[0].taken, FIRST_TAKE);
  // The feed moves; the new address fails at first.
  await setFeed(s.db, { site: SITE, account: ACCOUNT, url: MOVED, now: s.seconds() });
  s.tick(60);
  assert.ok((await s.pickUp())[0].error);
  assert.equal((await feedOf(s.db, SITE, ACCOUNT)).outcome.read, false, 'a failure on an address never read says so');
  // Then it answers, with thirty items under new ids.
  s.server.serve(MOVED, rss(items(1, 30, { ids: 'moved', link: (n) => `https://notes.experts.example/priya-raman/${n}` })));
  await s.dueNow();
  const [read] = await s.pickUp();
  assert.equal(read.taken, FIRST_TAKE, JSON.stringify(read));
  assert.equal(read.passed, 20);
});

// The scorecard's two totals: the plain total of 400, as served, and the publishable total, with
// only the points a draft loses by closing itself to search set aside. Made-up crawls first, then
// the same site built twice here, once as a draft and once open, and scored for real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { scoreLinks, scoreSite, siteTotals, ROBOT_AGENTS } from '../check/scorecard.js';
import { renderMarkdown } from '../bin/scorecard.js';
import { minimal, tmp, browserTests } from './helpers.js';

const { chromium, skip, need } = browserTests();

const crawlOf = (over = {}) => ({
  pages: [
    { url: 'https://x.example/', status: 200, depth: 0, isHome: true, canonical: 'https://x.example/', canonicalStatus: 200, contextualLinks: 4 },
    { url: 'https://x.example/a/', status: 200, depth: 1, canonical: 'https://x.example/a/', canonicalStatus: 200, contextualLinks: 3 },
  ],
  targets: new Map([['https://x.example/', 200], ['https://x.example/a/', 200]]),
  sitemap: { found: true, parsed: true, urls: [{ loc: 'https://x.example/', lastmod: '2026-01-01', status: 200 }, { loc: 'https://x.example/a/', lastmod: '2026-01-01', status: 200 }] },
  robots: { status: 200, blocksAll: false, namesSitemap: true, crawlers: ROBOT_AGENTS.map((agent) => ({ agent, allowed: true })) },
  ...over,
});
const locked = (over = {}) => {
  const c = crawlOf({ robots: { status: 200, blocksAll: true, namesSitemap: false, crawlers: ROBOT_AGENTS.map((agent) => ({ agent, allowed: false })) }, sitemap: { found: true, parsed: true, urls: [] }, ...over });
  c.pages.forEach((p) => { p.noindex = true; p.robotsBlocked = true; });
  return c;
};
// A result as scoreSite gives it, from made-up part scores.
const result = (links, { speed = 100, schema = 85, feeds = 100, draft }) => ({
  label: 's', home: 'https://x.example/', readAt: 'now', pages: 2, articles: 0, aliases: [], kind: 'k', draft, links,
  scores: { speed, schema, feeds, links: links.score, basics: 100 },
  speed: { score: speed, parts: [], pages: [], requests: [] }, schema: { score: schema, parts: [], pages: [] }, feeds: { score: feeds, parts: [] },
});

test('an open site: the links score is the publishable one, and both totals are the same', () => {
  const l = scoreLinks(crawlOf());
  assert.equal(l.publishableScore, l.score);
  assert.deepEqual(siteTotals(result(l, { draft: false })), { plain: 385, publishable: 385, lockPoints: 0 });
  // An open site with its own faults (an empty sitemap) keeps them in both totals: none is a lock's.
  const bare = scoreLinks(crawlOf({ robots: { status: 200, blocksAll: false, namesSitemap: false }, sitemap: { found: true, parsed: true, urls: [] } }));
  assert.ok(bare.score < 100);
  assert.equal(bare.publishableScore, bare.score);
  const t = siteTotals(result(bare, { draft: false }));
  assert.equal(t.plain, t.publishable);
});

test('a locked draft: the plain total keeps the 37 points lost; the publishable total sets them aside', () => {
  const l = scoreLinks(locked());
  assert.equal(l.score, 63);
  assert.equal(l.draftGatePoints, 37);
  assert.equal(l.publishableScore, 100);
  // The first customer draft's parts: 100, 85, 100, 63 = 348, and 385 with the lock aside.
  assert.deepEqual(siteTotals(result(l, { draft: true })), { plain: 348, publishable: 385, lockPoints: 37 });
  assert.deepEqual(siteTotals(result(l, { schema: 81, draft: true })), { plain: 344, publishable: 381, lockPoints: 37 });
});

test('a locked draft with a fault of its own still pays for that fault in the publishable total', () => {
  const l = scoreLinks(locked({ targets: new Map([...crawlOf().targets, ['https://x.example/gone/', 404]]) }));
  assert.ok(l.publishableScore < 100, 'the broken link is not the lock\'s');
  const t = siteTotals(result(l, { draft: true }));
  assert.ok(t.publishable < 385);
  assert.equal(t.publishable - t.plain, Math.round(l.publishableScore - l.score));
});

test('the draft flag decides, never the site\'s name or label', () => {
  const l = scoreLinks(locked());
  for (const label of ['sample', 'first-d1', 'anything']) {
    assert.equal(siteTotals({ ...result(l, { draft: false }), label }).publishable, 348, 'not a draft: nothing set aside');
    assert.equal(siteTotals({ ...result(l, { draft: true }), label }).publishable, 385);
  }
});

test('a result read back from an older card (no publishable links score) still gets both totals', () => {
  const l = scoreLinks(locked());
  const old = result({ ...l, publishableScore: undefined }, { draft: true });
  assert.deepEqual(siteTotals(old), { plain: 348, publishable: 385, lockPoints: 37 });
  assert.equal(siteTotals({ label: 'x', error: 'down' }), null);
});

test('the card prints both totals, in the table and under each site', () => {
  const draft = result(scoreLinks(locked()), { draft: true });
  const open = { ...result(scoreLinks(crawlOf()), { schema: 100, draft: false }), label: 'o' };
  const md = renderMarkdown([draft, open, { label: 'gone', error: 'no answer' }]);
  assert.match(md, /\| Site \| Speed \| Schema \| Feeds \| Links \| Total of 400 \| Publishable total \| Page basics \|/);
  assert.match(md, /\| s \| 100 \| 85 \| 100 \| 63 \| 348 \| 385 \| 100 \|/);
  assert.match(md, /\| o \| 100 \| 100 \| 100 \| 100 \| 400 \| 400 \| 100 \|/);
  assert.match(md, /Total 348 of 400 as served; publishable total 385, with the 37 points the draft lock costs set aside\./);
  assert.match(md, /Total 400 of 400; publishable total the same, since the site is open to search\./);
  assert.match(md, /\*\*Totals\*\*/);
});

test('scored for real: a draft build gains its lock\'s points; the same site open gets one number twice', { skip, timeout: 300000 }, async () => {
  need();
  const scores = {};
  for (const draft of [true, false]) {
    const b = await buildSite({ siteDir: minimal, outDir: tmp(`publishable-${draft}`), quiet: true, draft });
    const server = await startServer({ dir: b.out, withLeadStore: false });
    try {
      const r = await scoreSite({ chromium, home: `${server.url}/`, label: 'x', speedPages: 1, runs: 1 });
      assert.equal(r.draft, draft);
      assert.equal(r.scores.total, r.scores.speed + r.scores.schema + r.scores.feeds + r.scores.links);
      scores[draft] = r;
    } finally { await server.close(); }
  }
  const d = scores.true; const o = scores.false;
  assert.ok(d.scores.publishable > d.scores.total);
  assert.equal(d.scores.publishable - d.scores.total, d.links.publishableScore - d.links.score);
  assert.equal(o.scores.publishable, o.scores.total);
  // Lifting the lock in the card lands where the open build of the same site lands on links.
  assert.equal(d.links.publishableScore, o.links.score);
});

#!/usr/bin/env node
// The scorecard of two builds, in a process of its own: the core roll-out
// (rollout.js) runs it, so that neither the browser nor the scorecard loads
// in the server's process.
//
//   node src/score-process.js <old build folder> <new build folder>
//
// Each folder holds public/, as a build writes it. Each is served on this
// machine as its host would serve it (check/server.js, with no lead store)
// and read with the scorecard's crawl, the same that scores a site against
// the benchmark: schema, feeds, links and page basics. Speed is not scored
// here (rollout.js says why). Prints { old: {...}, new: {...} } with each
// part's score, and exits 2 where Playwright or its browser is not installed.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '..', '..');
const [oldDir, newDir] = process.argv.slice(2);
if (!oldDir || !newDir) { console.error('usage: score-process.js <old build folder> <new build folder>'); process.exit(1); }

let chromium, request;
try { ({ chromium, request } = createRequire(path.join(REPO, 'package.json'))('playwright')); } catch { console.error('The scorecard needs Playwright. It is not installed here.'); process.exit(2); }

const { startServer } = await import(path.join(REPO, 'check', 'server.js'));
const { crawlSite, readFeed, looksLikeArticle, scoreSchema, scoreFeeds, scoreLinks, scoreBasics } = await import(path.join(REPO, 'check', 'scorecard.js'));

let browser;
try { browser = await chromium.launch(); } catch (e) { console.error(`The scorecard's browser would not start: ${e.message}`); process.exit(2); }

async function scoreOne(dir) {
  const served = await startServer({ dir, withLeadStore: false });
  const api = await request.newContext({ userAgent: 'Mozilla/5.0 (compatible; site-scorecard/1.0)' });
  const parser = await browser.newPage();
  try {
    const crawl = await crawlSite({ api, parser, home: `${served.url}/` });
    for (const p of crawl.pages) p.isArticle = looksLikeArticle(p);
    const feedRead = await readFeed({ api, parser, crawl });
    return {
      pages: crawl.pages.length,
      schema: scoreSchema(crawl.pages).score,
      feeds: scoreFeeds({ feed: feedRead.feed, pages: crawl.pages, itemStatus: feedRead.itemStatus, homeLinked: feedRead.homeLinked }).score,
      links: scoreLinks(crawl).score,
      basics: scoreBasics(crawl.pages).score,
    };
  } finally {
    await parser.close().catch(() => {});
    await api.dispose().catch(() => {});
    await served.close();
  }
}

try {
  const before = await scoreOne(oldDir);
  const after = await scoreOne(newDir);
  process.stdout.write(JSON.stringify({ old: before, new: after }));
} finally { await browser.close().catch(() => {}); }

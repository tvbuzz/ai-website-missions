// The feed pickup: an expert's articles taken from the feed their site names,
// with no change on the side that writes them.
//
// A site names, for an expert of its Yomli settings, the address of a feed of
// that expert's articles (feeds.js: setFeed; site control's tool
// set_article_feed). On the Worker's timer (worker.js, inboxScheduled) each
// feed that is due is read:
//
//   1. fetched, from its own address only, bounded in time and size (feed-fetch.js);
//   2. read as RSS 2.0, Atom or JSON Feed (feed-parse.js);
//   3. each item that was never seen before becomes an article in Yomli's shape,
//      credited to the expert's account (never to a name the feed gives), and
//      is kept as one hand-over by the inbox's own door (receive.js, keepHandOver):
//      the same file, job and runner as a hand-over Yomli signs. So the article
//      is cleaned, tried in a build, held or made live, and credited, exactly as
//      one from Yomli is; nothing of that is done here.
//
// What is taken once is never taken again (feeds.js, inbox_feed_items): not
// after the client takes the site back, takes the article off, or clears and
// sets the feed again. An item the feed later edits is handed over as an edit
// (update_only): it changes the article the site has, live or held, as Yomli's
// newer version of an article does (unless the client changed that page), and
// is never put back where the site has none any more (local.js).
//
// The first reading of an expert's feed takes the newest FIRST_TAKE items; the
// older ones are passed, and never come. So does the first reading of a new
// address for the same expert: a feed moved to another address brings its
// newest ten, never its whole archive; where it gives the same articles new
// ids, each takes the page the site has for it (core/articles-in.js,
// movedFeedPage), so it makes no second page. An item the inbox refused at its first
// hand-over (an empty title, say) is handed over again, as new, once the feed
// changes it; unchanged, it is not tried again. A date later than the day after
// the reading is not believed: such an item is dated the day it was read. One
// reading hands over at most MOST_PER_READING; what is left is read again ten
// minutes later.
import { sha256Hex } from './sign.js';
import { keepHandOver, MAX_BYTES } from './receive.js';
import { fetchFeed, FeedFetchError } from './feed-fetch.js';
import { parseFeed, feedDate, FeedError } from './feed-parse.js';
import { dueFeeds, claimFeed, afterReading, seenItems, recordItem } from './feeds.js';
import { jobOf } from './queue.js';

export const FIRST_TAKE = 10;
export const MOST_PER_READING = 20;
export const MOST_FEEDS = 10;          // feeds read on one timer: a Worker's run stays short
const AGAIN_SOON = 10 * 60;            // what a reading left (too many, or the site's line full) is read again after this
const short = (s, n = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const enc = new TextEncoder();

// The inbox's id of a feed item: the same item of the same expert is always the same article.
export async function itemId(account, key) {
  return `feed-${(await sha256Hex(`${account}\n${key}`)).slice(0, 32)}`;
}

// One item as an article in the shape the inbox takes (core/schema/yomli-article.schema.json).
export function articleOf(item, { id, account, today }) {
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 2 * 86400 * 1000).toISOString();
  const believed = (iso) => (iso && iso < tomorrow ? iso : null);
  const published = believed(feedDate(item.published)) || believed(feedDate(item.updated));
  const updated = believed(feedDate(item.updated));
  return {
    id,
    account,
    title: item.title.slice(0, 300),
    body: item.html,
    body_format: 'html',
    ...(item.summary ? { teaser: item.summary } : {}),
    // An item with no date is dated the day it was first read.
    live_at: published || today,
    ...(updated ? { updated_at: updated } : {}),
    ...(item.tags.length ? { topics: item.tags } : {}),
    // The article's own address, by which Yomli's own copy of it is found to be the same article
    // (core/articles-in.js: one article, one page), and the route, for the receipt.
    ...(item.link ? { url: String(item.link).slice(0, 2000) } : {}),
    via: 'feed',
  };
}

const digestOf = async (article) => (await sha256Hex(JSON.stringify([article.title, article.body, article.teaser ?? '']))).slice(0, 32);

// Reads one feed that this pickup has claimed. Returns what it came to.
async function readFeed(env, feed, { nowSeconds, fetch, resolve, wake, limits }) {
  const today = new Date(nowSeconds * 1000).toISOString().slice(0, 10);
  // Whether this address was read before: a new address starts with no outcome (feeds.js,
  // setFeed), and every reading that read the feed marks its outcome "read", kept through a
  // failure after it.
  // A failure says so too: "read" is false on an address never read. An outcome kept by the code
  // before this rule holds no "read" at all: a failed reading there says nothing of the address,
  // and is taken as read before where the expert has items seen, as that code took it (below).
  const was = feed.outcome;
  const marked = Boolean(was && (was.read === true || was.kind || was.unchanged));
  const unmarked = Boolean(was && !Object.hasOwn(was, 'read') && !marked);
  const readBefore = marked || (unmarked && (await seenItems(env.DB, feed.site, feed.account)).size > 0);
  const wasRead = { read: readBefore };
  let got;
  try {
    got = await fetchFeed(feed.url, { fetch, resolve, etag: feed.etag, lastModified: feed.last_modified, ...limits });
  } catch (e) {
    const why = e instanceof FeedFetchError ? e.message : `the feed could not be fetched (${short(e?.message || e, 160)})`;
    await afterReading(env.DB, feed, { now: nowSeconds, ok: false, outcome: { ...wasRead, error: why } });
    return { site: feed.site, account: feed.account, error: why };
  }
  if (got.status === 'unchanged') {
    await afterReading(env.DB, feed, { now: nowSeconds, ok: true, outcome: { read: true, unchanged: true } });
    return { site: feed.site, account: feed.account, unchanged: true };
  }
  let parsed;
  try { parsed = parseFeed(got.text); } catch (e) {
    const why = e instanceof FeedError ? e.message : `the feed could not be read (${short(e?.message || e, 160)})`;
    await afterReading(env.DB, feed, { now: nowSeconds, ok: false, outcome: { ...wasRead, error: why } });
    return { site: feed.site, account: feed.account, error: why };
  }

  const seen = await seenItems(env.DB, feed.site, feed.account);
  const firstReading = seen.size === 0 || !readBefore;
  // Items whose first hand-over the inbox refused, by that hand-over's receipt (an edit's
  // hand-over never takes the item's receipt: feeds.js, recordItem).
  const refusedAt = new Map(); // receipt -> Set of refused ids
  const wasRefused = async (had, id) => {
    if (!had.receipt) return false;
    if (!refusedAt.has(had.receipt)) {
      const job = await jobOf(env.DB, had.receipt);
      const list = job?.state === 'done' ? (job.result?.articles || []) : [];
      refusedAt.set(had.receipt, new Set(list.filter((a) => a.state === 'refused').map((a) => String(a.id))));
    }
    return refusedAt.get(had.receipt).has(id);
  };
  const fresh = [];   // never seen: { article, digest, order }
  const edits = [];   // seen, handed over before, and changed since
  let noId = 0;
  const inFeed = new Set();
  for (const [order, item] of parsed.items.entries()) {
    if (!item.key) { noId += 1; continue; }
    const id = await itemId(feed.account, item.key);
    if (inFeed.has(id)) continue; // the same item twice in one feed: the first is it
    inFeed.add(id);
    const article = articleOf(item, { id, account: feed.account, today });
    const digest = await digestOf(article);
    const had = seen.get(id);
    if (!had) fresh.push({ article, digest, order });
    else if (had.state === 'sent' && had.digest !== digest) {
      if (await wasRefused(had, id)) fresh.push({ article, digest, order, again: true });
      else edits.push({ article: { ...article, update_only: true }, digest, order });
    }
  }

  // Newest first, by the feed's dates, then by its order (a feed lists its newest first).
  const when = (x) => x.article.live_at;
  fresh.sort((a, b) => (when(a) < when(b) ? 1 : when(a) > when(b) ? -1 : a.order - b.order));
  // What was refused and is now changed is tried again, and never counts against the first ten.
  const again = fresh.filter((x) => x.again);
  const brandNew = fresh.filter((x) => !x.again);
  const passed = firstReading ? brandNew.splice(FIRST_TAKE) : [];
  fresh.length = 0;
  fresh.push(...brandNew, ...again);
  // Handed over oldest first, so that a site's pages come in the order they were written.
  const queue = [...fresh.reverse(), ...edits];
  const sending = [];
  const tooLarge = [];
  let size = enc.encode(JSON.stringify({ feed: feed.url, articles: [] })).length;
  for (const one of queue) {
    if (sending.length >= MOST_PER_READING) break;
    const bytes = enc.encode(JSON.stringify(one.article)).length + 1;
    if (bytes + 64 > MAX_BYTES) { tooLarge.push(one); continue; }
    if (size + bytes > MAX_BYTES) break;
    size += bytes;
    sending.push(one);
  }
  const left = queue.length - sending.length - tooLarge.length;

  let receipt = null;
  let full = false;
  if (sending.length) {
    const body = enc.encode(JSON.stringify({ feed: feed.url, articles: sending.map((x) => x.article) }));
    const kept = await keepHandOver(env, { site: feed.site, body, nowSeconds, wake });
    if (kept.full) full = true;
    else receipt = kept.receipt;
  }
  // The items are written down only once the hand-over that takes them is kept:
  // a pickup that stops before leaves them to the next, and the inbox's id makes
  // a second hand-over of one the same page.
  if (receipt) for (const x of sending) await recordItem(env.DB, { site: feed.site, account: feed.account, item: x.article.id, digest: x.digest, state: 'sent', now: nowSeconds, receipt, first: !x.article.update_only });
  for (const x of passed) await recordItem(env.DB, { site: feed.site, account: feed.account, item: x.article.id, digest: x.digest, state: 'passed', now: nowSeconds });
  for (const x of tooLarge) await recordItem(env.DB, { site: feed.site, account: feed.account, item: x.article.id, digest: x.digest, state: x.article.update_only ? 'sent' : 'skipped', now: nowSeconds });

  const outcome = {
    read: true,
    kind: parsed.kind,
    items: parsed.items.length,
    ...(receipt ? { receipt, taken: sending.filter((x) => !x.article.update_only).length, edits: sending.filter((x) => x.article.update_only).length } : {}),
    ...(passed.length ? { passed: passed.length } : {}),
    ...(noId ? { without_id: noId } : {}),
    ...(tooLarge.length ? { too_large: tooLarge.length } : {}),
    ...(full ? { waiting: 'the site has as many hand-overs waiting as the inbox takes; read again soon' } : left > 0 ? { waiting: `${left} more read again soon` } : {}),
  };
  // What was left is read again soon, and in full: the server's etag is not kept, so it cannot answer "unchanged".
  const later = full || left > 0;
  await afterReading(env.DB, feed, { now: nowSeconds, ok: true, outcome, etag: later ? null : got.etag, lastModified: later ? null : got.lastModified, wait: later ? AGAIN_SOON : undefined, keepValidators: !later });
  return { site: feed.site, account: feed.account, ...outcome };
}

// Reads every feed that is due (or, with `site`, those of one site): the
// Worker's timer calls it, and a test or a person can call it by hand.
// now is in milliseconds, as a Worker's clock is.
// limits: { seconds, maxBytes } in place of the fetch's own (feed-fetch.js), for a test.
export async function pickUpFeeds(env, { now = () => Date.now(), fetch = globalThis.fetch, resolve = null, wake = () => {}, site = null, most = MOST_FEEDS, log = () => {}, limits = {} } = {}) {
  const nowSeconds = Math.floor(now() / 1000);
  const due = await dueFeeds(env.DB, { now: nowSeconds, most, site });
  const out = [];
  for (const feed of due) {
    if (!(await claimFeed(env.DB, feed, nowSeconds))) continue;
    try {
      const r = await readFeed(env, feed, { nowSeconds, fetch, resolve, wake, limits });
      log(`feeds: ${feed.site} ${feed.account}: ${JSON.stringify(r).slice(0, 300)}`);
      out.push(r);
    } catch (e) {
      // A fault of the database or the storage: the claim runs out, and the next timer tries again.
      log(`feeds: ${feed.site} ${feed.account} stopped: ${short(e?.message || e)}`);
      out.push({ site: feed.site, account: feed.account, error: `the pickup stopped: ${short(e?.message || e)}` });
    }
  }
  return out;
}

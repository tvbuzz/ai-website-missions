// What the feed pickup keeps in the database, beside the inbox's own tables
// (queue.js), in the same D1 shape:
//
//   inbox_feeds       one row an expert of a site whose articles come from a feed:
//                     the feed's address, how often it is read, when next, what
//                     the last reading came to, and the server's etag and date,
//                     so that a feed that has not changed costs one short answer.
//   inbox_feed_items  one row an item of a feed that was ever seen, by site,
//                     expert and the item's own id: a digest of what it said,
//                     and the receipt of the hand-over that took it. An item
//                     with a row is never taken as new again, whatever happens
//                     to it on the site (a client's take-back, a removal) and
//                     whether or not the feed is cleared and set again.
//
// The expert is the Yomli account the site's settings name (site.json,
// yomli.experts): every item of the feed is credited to that account, and the
// inbox's import gives the page that expert's name, never one the feed says.
//
// No statement here holds a word the database route refuses (mcp-server/src/answers.js).
import { SITE } from './queue.js';
import { feedAddressProblem } from './feed-fetch.js';

export const FEED_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS inbox_feeds (site TEXT NOT NULL, account TEXT NOT NULL, url TEXT NOT NULL, every INTEGER NOT NULL, next_check INTEGER NOT NULL, checked INTEGER, outcome TEXT, failures INTEGER NOT NULL DEFAULT 0, etag TEXT, last_modified TEXT, created INTEGER NOT NULL, PRIMARY KEY (site, account))',
  'CREATE INDEX IF NOT EXISTS inbox_feeds_by_due ON inbox_feeds(next_check)',
  'CREATE TABLE IF NOT EXISTS inbox_feed_items (site TEXT NOT NULL, account TEXT NOT NULL, item TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, first_seen INTEGER NOT NULL, receipt TEXT, PRIMARY KEY (site, account, item))',
];
export const FEED_TABLES = ['inbox_feeds', 'inbox_feed_items'];

export const EVERY_SECONDS = 6 * 60 * 60;      // an expert writes a long article a week: four looks a day find it the same day
export const LEAST_EVERY = 60 * 60;
export const MOST_EVERY = 7 * 24 * 60 * 60;
export const CLAIM_SECONDS = 10 * 60;          // a pickup that stops leaves the feed to the next timer after this
export const MOST_BACKOFF = 8;                 // a failing feed is read at most eight times less often
export const ACCOUNT = /^[A-Za-z0-9._:@-]{1,80}$/;

export async function migrateFeeds(db) {
  for (const statement of FEED_SCHEMA) await db.prepare(statement).run();
  return db;
}

const changes = (r) => Number(r?.meta?.changes ?? 0);

// Sets (or changes) the feed of one expert of a site. Read at the next timer.
export async function setFeed(db, { site, account, url, every = EVERY_SECONDS, now }) {
  if (!SITE.test(site)) throw new Error(`"${site}" is not a site id`);
  if (!ACCOUNT.test(String(account))) throw new Error(`"${String(account).slice(0, 80)}" is not an expert's account`);
  const problem = feedAddressProblem(url);
  if (problem) throw new Error(`That feed cannot be read: ${problem}.`);
  const seconds = Math.min(MOST_EVERY, Math.max(LEAST_EVERY, Math.floor(Number(every) || EVERY_SECONDS)));
  const href = new URL(String(url).trim());
  href.hash = '';
  // A new address starts afresh (no etag, no failures); the same one keeps what it had.
  await db.prepare('INSERT INTO inbox_feeds (site, account, url, every, next_check, failures, created) VALUES (?, ?, ?, ?, ?, 0, ?) ON CONFLICT(site, account) DO UPDATE SET every = excluded.every, next_check = excluded.next_check, failures = CASE WHEN inbox_feeds.url = excluded.url THEN inbox_feeds.failures ELSE 0 END, etag = CASE WHEN inbox_feeds.url = excluded.url THEN inbox_feeds.etag ELSE NULL END, last_modified = CASE WHEN inbox_feeds.url = excluded.url THEN inbox_feeds.last_modified ELSE NULL END, outcome = CASE WHEN inbox_feeds.url = excluded.url THEN inbox_feeds.outcome ELSE NULL END, url = excluded.url')
    .bind(site, String(account), href.href, seconds, now, now).run();
  return feedOf(db, site, account);
}

// Takes a feed off. What was taken from it stays taken: set again, it brings nothing twice.
export async function clearFeed(db, { site, account }) {
  const r = await db.prepare('DELETE FROM inbox_feeds WHERE site = ? AND account = ?').bind(site, String(account)).run();
  return changes(r) === 1;
}

const readOutcome = (t) => { if (!t) return null; try { return JSON.parse(t); } catch { return { note: String(t).slice(0, 300) }; } };
const row = (r) => r && { site: r.site, account: r.account, url: r.url, every: r.every, next_check: r.next_check, checked: r.checked ?? null, outcome: readOutcome(r.outcome), failures: r.failures, etag: r.etag ?? null, last_modified: r.last_modified ?? null };

export async function feedOf(db, site, account) {
  return row(await db.prepare('SELECT * FROM inbox_feeds WHERE site = ? AND account = ?').bind(site, String(account)).first());
}

export async function feedsOf(db, site) {
  const { results } = await db.prepare('SELECT * FROM inbox_feeds WHERE site = ? ORDER BY account').bind(site).all();
  return results.map(row);
}

// Feeds due now, oldest due first; `site` narrows them to one site (a pickup by hand).
export async function dueFeeds(db, { now, most = 10, site = null }) {
  const { results } = site
    ? await db.prepare('SELECT * FROM inbox_feeds WHERE site = ? AND next_check <= ? ORDER BY next_check LIMIT ?').bind(site, now, most).all()
    : await db.prepare('SELECT * FROM inbox_feeds WHERE next_check <= ? ORDER BY next_check LIMIT ?').bind(now, most).all();
  return results.map(row);
}

// Takes a due feed for this pickup: it is due again only after CLAIM_SECONDS,
// so two timers that meet read it once. The UPDATE names what was found.
export async function claimFeed(db, feed, now) {
  const r = await db.prepare('UPDATE inbox_feeds SET next_check = ? WHERE site = ? AND account = ? AND next_check = ? AND url = ?').bind(now + CLAIM_SECONDS, feed.site, feed.account, feed.next_check, feed.url).run();
  return changes(r) === 1;
}

// What a reading came to; the next one is due `every` later, or later still
// after faults, or after `wait` where the reading left something to take.
// keepValidators false forgets the server's etag and date, so that the next
// reading gets the whole feed back.
export async function afterReading(db, feed, { now, ok, outcome, etag = null, lastModified = null, wait, keepValidators = true }) {
  const failures = ok ? 0 : feed.failures + 1;
  const next = now + (wait ?? feed.every * Math.min(MOST_BACKOFF, 2 ** Math.min(failures, 3)));
  const tag = !keepValidators ? null : ok ? (etag ?? feed.etag) : feed.etag;
  const date = !keepValidators ? null : ok ? (lastModified ?? feed.last_modified) : feed.last_modified;
  await db.prepare('UPDATE inbox_feeds SET next_check = ?, checked = ?, outcome = ?, failures = ?, etag = ?, last_modified = ? WHERE site = ? AND account = ? AND url = ?')
    .bind(next, now, JSON.stringify(outcome).slice(0, 4000), failures, tag, date, feed.site, feed.account, feed.url).run();
}

// ---- items --------------------------------------------------------------------------

// Every item of an expert's feeds ever seen for a site: item -> { digest, state, receipt }.
export async function seenItems(db, site, account) {
  const { results } = await db.prepare('SELECT item, digest, state, receipt FROM inbox_feed_items WHERE site = ? AND account = ?').bind(site, String(account)).all();
  return new Map(results.map((r) => [r.item, r]));
}

// state: "sent" (handed to the inbox), "passed" (older than the first reading
// took, and so never taken), or "skipped" (the feed gave it nothing to take).
// receipt: the hand-over that took the item as new (first); an edit's hand-over
// (first false) leaves it, so the receipt always says how the item was first taken.
export async function recordItem(db, { site, account, item, digest, state, now, receipt = null, first = true }) {
  await db.prepare('INSERT INTO inbox_feed_items (site, account, item, digest, state, first_seen, receipt) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(site, account, item) DO UPDATE SET digest = excluded.digest, receipt = CASE WHEN ? = 1 THEN COALESCE(excluded.receipt, inbox_feed_items.receipt) ELSE COALESCE(inbox_feed_items.receipt, excluded.receipt) END')
    .bind(site, String(account), item, digest, state, now, receipt, first ? 1 : 0).run();
}

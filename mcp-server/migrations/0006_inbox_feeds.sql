-- Site control: the feed pickup's two tables (../../inbox/src/feeds.js), beside the Yomli
-- inbox's four (0004). inbox_feeds holds, for an expert of a site, the address of a feed of
-- their articles, when it is read next and what the last reading came to; inbox_feed_items
-- every item of such a feed that was ever seen, so that none is taken twice.
--
-- Like 0003 to 0005, each statement is IF NOT EXISTS, word for word as db.js has it, so a
-- database the schema-at-start already made is left as it is (../test/pending-migration.test.js).
CREATE TABLE IF NOT EXISTS inbox_feeds (site TEXT NOT NULL, account TEXT NOT NULL, url TEXT NOT NULL, every INTEGER NOT NULL, next_check INTEGER NOT NULL, checked INTEGER, outcome TEXT, failures INTEGER NOT NULL DEFAULT 0, etag TEXT, last_modified TEXT, created INTEGER NOT NULL, PRIMARY KEY (site, account));
CREATE INDEX IF NOT EXISTS inbox_feeds_by_due ON inbox_feeds(next_check);
CREATE TABLE IF NOT EXISTS inbox_feed_items (site TEXT NOT NULL, account TEXT NOT NULL, item TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, first_seen INTEGER NOT NULL, receipt TEXT, PRIMARY KEY (site, account, item));

-- Site control: the tables it gained after 9ab7017, besides the pause on a site's changes
-- (0003_edit_holds.sql): the core roll-out's switch and lease (src/rollout.js), the photo
-- link's uploads (src/uploads.js) and the Yomli inbox's four tables (../inbox/src/queue.js).
--
-- On this branch the schema is still made by db.js's own statements, and these tables are
-- among them. This file is for the numbered migrations that the sign-in lockout work brings
-- (held for the owner): it claims 0001 (the schema of 9ab7017) and 0002 (a column of
-- mail_sent). The order: 0001, 0002, then 0003_edit_holds, then this file. Each statement is
-- IF NOT EXISTS, as db.js has it, so a database the schema-at-start already made is left as
-- it is; a test holds them to db.js's own text (test/pending-migration.test.js).
CREATE TABLE IF NOT EXISTS core_rollout (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS uploads ( id TEXT PRIMARY KEY, site TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, what TEXT, state TEXT NOT NULL, created TEXT NOT NULL, until INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, made_by TEXT, hash TEXT, ext TEXT, type TEXT, width INTEGER, height INTEGER, size INTEGER, received TEXT);
CREATE INDEX IF NOT EXISTS uploads_by_site ON uploads(site);
CREATE INDEX IF NOT EXISTS uploads_by_until ON uploads(until);
CREATE TABLE IF NOT EXISTS inbox_sites (site TEXT PRIMARY KEY, keys TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS inbox_nonces (site TEXT NOT NULL, nonce TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (site, nonce));
CREATE INDEX IF NOT EXISTS inbox_nonces_by_expiry ON inbox_nonces(expires);
CREATE TABLE IF NOT EXISTS inbox_jobs (receipt TEXT PRIMARY KEY, site TEXT NOT NULL, kind TEXT NOT NULL, body_key TEXT, body_sha TEXT, ids TEXT, received INTEGER NOT NULL, state TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL, lease_until INTEGER, holder TEXT, result TEXT, finished INTEGER);
CREATE INDEX IF NOT EXISTS inbox_jobs_by_state ON inbox_jobs(state, not_before);
CREATE INDEX IF NOT EXISTS inbox_jobs_by_site ON inbox_jobs(site, body_sha);
CREATE INDEX IF NOT EXISTS inbox_jobs_by_site_order ON inbox_jobs(site, state, received);
CREATE TABLE IF NOT EXISTS inbox_sent (site TEXT PRIMARY KEY, version INTEGER, pending INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);

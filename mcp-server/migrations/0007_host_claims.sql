-- Site control: which site holds each host name (src/golive.js, attachHosts). One row a host,
-- written before Cloudflare is asked to route it: the host is the key, so of two sites asking
-- for one host at the same moment, on one server or two, one row goes in and the other site is
-- refused. After a failed attach, the claims on hosts that Cloudflare does not route to the site
-- are taken out; a site's claims on hosts it no longer asks for go at its next attach.
--
-- Like 0003 to 0006, each statement is IF NOT EXISTS, word for word as db.js has it, so a
-- database the schema-at-start already made is left as it is (../../test/pending-migration.test.js).
-- Hosts routed before this table existed have no row: attachHosts still reads every site's own
-- list of its hosts as well, so they stay that site's.
CREATE TABLE IF NOT EXISTS host_claims (host TEXT PRIMARY KEY, site TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS host_claims_by_site ON host_claims(site);

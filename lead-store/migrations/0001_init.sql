-- The lead store's tables, for Cloudflare D1 (SQLite).
-- Every table that holds anything of a site carries site_id, and every statement
-- in src/site-leads.js binds it. Times are whole seconds since 1970, in UTC.

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL,
  notify_to TEXT NOT NULL DEFAULT '[]',
  offers TEXT NOT NULL DEFAULT '{}',
  crm TEXT,
  retention_days INTEGER NOT NULL DEFAULT 365,
  limits TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- A token is never kept, only its SHA-256. "write" may add a lead and nothing else;
-- "manage" may list, export and delete that one site's leads.
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('write', 'manage')),
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS tokens_site ON tokens (site_id);

CREATE TABLE IF NOT EXISTS leads (
  site_id TEXT NOT NULL,
  id TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  offers TEXT NOT NULL DEFAULT '[]',
  -- Offer keys that came with the form and are not offers of this site. They are the
  -- sender's word, kept apart so that they never stand for an offer.
  offers_unlisted TEXT NOT NULL DEFAULT '[]',
  page TEXT NOT NULL DEFAULT '/',
  campaign TEXT NOT NULL DEFAULT '{}',
  host TEXT NOT NULL DEFAULT '',
  visitor TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL,
  -- When somebody was first told of this lead: a notice to the client went out, or someone
  -- with the site's manage token marked it as seen. Empty until then: nobody knows of it yet.
  announced_at INTEGER,
  PRIMARY KEY (site_id, id)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS leads_by_time ON leads (site_id, received_at, id);
CREATE INDEX IF NOT EXISTS leads_by_email ON leads (site_id, email);
CREATE INDEX IF NOT EXISTS leads_by_fingerprint ON leads (site_id, fingerprint, received_at);
CREATE INDEX IF NOT EXISTS leads_by_expiry ON leads (expires_at);
-- For "has this browser enquired before": without it, each lead shown would read every
-- earlier lead of its site.
CREATE INDEX IF NOT EXISTS leads_by_visitor ON leads (site_id, visitor, received_at);
-- For "which leads has nobody been told of": it holds those leads only, so the count costs
-- by how many there are and not by how many leads the site has.
CREATE INDEX IF NOT EXISTS leads_unannounced ON leads (site_id, received_at, id) WHERE announced_at IS NULL;

-- What still has to go out for a lead: the notice to the client, a download to the
-- visitor, a hand-over to a CRM. A row names the lead and holds no word of the person: of
-- what they wrote, only how many letters it has (letters, below).
CREATE TABLE IF NOT EXISTS deliveries (
  site_id TEXT NOT NULL,
  lead_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('notice', 'download', 'crm')),
  target TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('waiting', 'sending', 'sent', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at INTEGER NOT NULL,
  claimed_at INTEGER,
  done_at INTEGER,
  reference TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  -- How many letters of a visitor's text a notice is built from: a count, written with the
  -- row from the lead as it is kept, and never changed (a lead's text never changes). It has
  -- no default, so a statement that puts a row in line without it is refused, and the check
  -- refuses a notice with no size and a size on anything that builds no notice.
  letters INTEGER NOT NULL CHECK ((kind = 'notice' AND letters > 0) OR (kind <> 'notice' AND letters = 0)),
  -- A long notice is one of more than 600 letters: more than an even share, for each of the
  -- forty things a timed run takes, of the 24,000 letters it builds from (src/deliveries.js).
  -- The database works it out from the count, and nothing writes it.
  long INTEGER GENERATED ALWAYS AS (letters > 600) VIRTUAL,
  PRIMARY KEY (site_id, lead_id, kind, target)
) STRICT, WITHOUT ROWID;
-- The line of what is due, kept for each site, the ordinary rows and the long notices each
-- in their own order, so that a timed run reads the head of each site's two lines and no
-- kind and no site can hide another behind it. It holds a copy of the row's state, size
-- mark, site and next time, beside the row's own key, and nothing else.
CREATE INDEX IF NOT EXISTS deliveries_due_by_site ON deliveries (status, long, site_id, next_try_at);
-- The copy before this one had the line by state, mark and next time alone.
DROP INDEX IF EXISTS deliveries_due_by_size;

-- One row for each lead taken, to count how often one sender sends. The sender is a keyed
-- fingerprint made by the site's function; no network address reaches this database.
-- Rows older than two days are deleted.
CREATE TABLE IF NOT EXISTS sends (
  site_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS sends_by_sender ON sends (site_id, sender, at);
CREATE INDEX IF NOT EXISTS sends_by_time ON sends (at);

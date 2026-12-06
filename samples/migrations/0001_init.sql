-- The sample store: one round of sample first screens, its people, and what each of them
-- thought of each sample. One database for every site's rounds; a round is reached only
-- through a token that names it, and every statement binds the round it works on.
--
-- Times are seconds since 1970, UTC. No token is kept, only its SHA-256.

CREATE TABLE rounds (
  id          TEXT PRIMARY KEY,                 -- random, fs_r_...
  site        TEXT NOT NULL,
  brief_id    TEXT NOT NULL,
  definition  TEXT NOT NULL,                    -- JSON: the samples, the people's roles, the directions as shown
  opened_at   INTEGER NOT NULL,
  state       TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  closed_at   INTEGER,
  closed_by   TEXT CHECK (closed_by IN ('everyone_in', 'window')),
  manage_hash TEXT NOT NULL UNIQUE,             -- the account holder's token for this round
  acts        INTEGER NOT NULL DEFAULT 0        -- writes so far, bounded
);

CREATE TABLE people (
  round_id     TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  id           TEXT NOT NULL,                   -- the brief's stakeholder id
  role         TEXT NOT NULL,                   -- their job, never a name
  token_hash   TEXT NOT NULL UNIQUE,            -- their own link's token
  account      TEXT NOT NULL,                   -- an opaque id of that link, recorded with every act
  handed_in_at INTEGER,
  last_act_at  INTEGER,
  PRIMARY KEY (round_id, id)
);

-- Each person's one verdict on each sample, with their reason if they gave one.
CREATE TABLE reactions (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  by       TEXT NOT NULL,
  sample   TEXT NOT NULL,
  verdict  TEXT NOT NULL CHECK (verdict IN ('like', 'dislike')),
  reason   TEXT NOT NULL DEFAULT '',
  at       INTEGER NOT NULL,
  PRIMARY KEY (round_id, by, sample)
);

-- Every act, in order, as it came: nothing a person did is lost when they change their mind.
CREATE TABLE history (
  seq      INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  by       TEXT NOT NULL,                       -- a stakeholder id, or "account" for the account holder
  account  TEXT NOT NULL,
  act      TEXT NOT NULL,
  body     TEXT NOT NULL,                       -- JSON, the act as the store kept it
  at       INTEGER NOT NULL
);
CREATE INDEX history_by_round ON history (round_id, seq);

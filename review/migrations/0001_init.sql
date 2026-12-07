-- The review store: one round of looking at a site's versions, its people, and what each
-- of them marked. One database for every site's rounds; a round is reached only through a
-- token that names it, and every statement binds the round it works on.
--
-- Times are seconds since 1970, UTC. No token is kept, only its SHA-256.

CREATE TABLE rounds (
  id          TEXT PRIMARY KEY,                 -- random, rv_r_...
  site        TEXT NOT NULL,
  n           INTEGER NOT NULL CHECK (n >= 1),
  definition  TEXT NOT NULL,                    -- JSON: versions, pages and parts, checks, rules, people's roles
  opened_at   INTEGER NOT NULL,
  state       TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'decided', 'approved')),
  base        TEXT,                             -- the version chosen to work from
  decided_at  INTEGER,
  decided_by  TEXT,
  outcome     TEXT,                             -- JSON, once decided: what the next build reads
  manage_hash TEXT NOT NULL UNIQUE,             -- the account holder's token for this round
  acts        INTEGER NOT NULL DEFAULT 0        -- writes so far, bounded
);

CREATE TABLE people (
  round_id     TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  id           TEXT NOT NULL,                   -- the brief's stakeholder id
  role         TEXT NOT NULL,                   -- their job, never a name
  decider      INTEGER NOT NULL DEFAULT 0 CHECK (decider IN (0, 1)),
  token_hash   TEXT NOT NULL UNIQUE,            -- their own link's token
  account      TEXT NOT NULL,                   -- an opaque id of that link, recorded with every act
  handed_in_at INTEGER,
  last_act_at  INTEGER,
  PRIMARY KEY (round_id, id)
);
CREATE UNIQUE INDEX one_decider ON people (round_id) WHERE decider = 1;

CREATE TABLE marks (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  by       TEXT NOT NULL,
  version  TEXT NOT NULL,
  page     TEXT NOT NULL,
  part     TEXT NOT NULL,
  verdict  TEXT NOT NULL CHECK (verdict IN ('keep', 'change', 'drop')),
  aspect   TEXT,
  way      TEXT,
  comment  TEXT NOT NULL DEFAULT '',
  at       INTEGER NOT NULL,
  late     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (round_id, by, version, page, part)
);

CREATE TABLE scores (
  round_id  TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  by        TEXT NOT NULL,
  version   TEXT NOT NULL,
  score     INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  works     TEXT NOT NULL DEFAULT '',
  turn_down TEXT NOT NULL DEFAULT '',
  at        INTEGER NOT NULL,
  PRIMARY KEY (round_id, by, version)
);

CREATE TABLE views (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  by       TEXT NOT NULL,
  version  TEXT NOT NULL,
  width    TEXT NOT NULL CHECK (width IN ('desktop', 'phone')),
  at       INTEGER NOT NULL,
  PRIMARY KEY (round_id, by, version, width)
);

CREATE TABLE borrows (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  by       TEXT NOT NULL,
  into_v   TEXT NOT NULL,
  from_v   TEXT NOT NULL,
  set_name TEXT NOT NULL,
  at       INTEGER NOT NULL,
  late     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (round_id, by, into_v, from_v, set_name)
);

-- The decision-maker's answer to each line of the round's list.
CREATE TABLE answers (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  line     TEXT NOT NULL,
  answer   TEXT NOT NULL CHECK (answer IN ('accept', 'decline', 'later')),
  reopen   INTEGER NOT NULL DEFAULT 0,
  by       TEXT NOT NULL,
  at       INTEGER NOT NULL,
  PRIMARY KEY (round_id, line)
);

-- What only a person can check, ticked by the decision-maker for one version.
CREATE TABLE ticks (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  version  TEXT NOT NULL,
  rule     TEXT NOT NULL,
  by       TEXT NOT NULL,
  at       INTEGER NOT NULL,
  PRIMARY KEY (round_id, version, rule)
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

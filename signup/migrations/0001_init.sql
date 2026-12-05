-- Sign-up and payment: the tables. Times are seconds since 1970, as Stripe counts them.
-- Money is in cents.

-- One row for each time someone sent the sign-up form. It exists before any payment and
-- proves nothing: only `accounts` says that someone paid.
CREATE TABLE signups (
  id                  TEXT PRIMARY KEY,
  email               TEXT NOT NULL,          -- as typed on our form
  company             TEXT NOT NULL DEFAULT '',
  tier                TEXT NOT NULL,
  billing             TEXT NOT NULL CHECK (billing IN ('monthly', 'yearly')),
  yomli_experts       INTEGER NOT NULL,
  quote               TEXT NOT NULL,          -- what the form showed, as JSON, in cents
  attempt             INTEGER NOT NULL DEFAULT 1,   -- which payment page of this sign-up
  attempt_at          INTEGER NOT NULL,
  checked_at          INTEGER NOT NULL DEFAULT 0,   -- when the timer last looked at its page
  stripe_session_id   TEXT UNIQUE,
  stripe_session_url  TEXT,
  session_expires_at  INTEGER,
  state               TEXT NOT NULL CHECK (state IN ('new', 'open', 'paid', 'expired', 'failed')),
  account_id          TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX signups_by_email ON signups (email, state);
CREATE INDEX signups_by_state ON signups (state, updated_at);

-- A client. A row is made only from a payment page that Stripe itself reports as
-- complete and paid, so there is no account without a payment. The three UNIQUE lines
-- are what stops a second account for the same address, customer or payment.
CREATE TABLE accounts (
  id                      TEXT PRIMARY KEY,
  email                   TEXT NOT NULL UNIQUE,   -- the address that paid, from Stripe
  company                 TEXT NOT NULL DEFAULT '',
  stripe_customer_id      TEXT NOT NULL UNIQUE,
  stripe_session_id       TEXT NOT NULL UNIQUE,   -- the payment page that made this account
  stripe_subscription_id  TEXT UNIQUE,
  tier                    TEXT NOT NULL,
  billing                 TEXT NOT NULL,
  yomli_experts           INTEGER NOT NULL DEFAULT 0,
  paid_at_signup_cents    INTEGER NOT NULL DEFAULT 0,   -- what Stripe says the payment page took
  setup_still_due_cents   INTEGER NOT NULL DEFAULT 0,   -- above 0 only with a deposit
  -- What Stripe last told us about the subscription, and when we asked.
  subscription_status     TEXT,
  subscription_read_at    INTEGER NOT NULL DEFAULT 0,
  period_end              INTEGER,
  trial_end               INTEGER,
  cancel_at               INTEGER,
  payment_notice          TEXT,       -- null, or JSON about the failed payment to show
  -- The day payments finally failed or the subscription ended. Money rule 3 counts from it.
  ended_at                INTEGER,
  ended_reason            TEXT,
  welcome_mail_at         INTEGER,
  created_at              INTEGER NOT NULL
);

-- The client's site. Made empty with the account; the brief and the build fill it later.
CREATE TABLE sites (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL UNIQUE REFERENCES accounts (id),
  state         TEXT NOT NULL DEFAULT 'empty' CHECK (state IN ('empty', 'in_progress', 'live')),
  went_live_at  INTEGER,
  fee_attempt   INTEGER NOT NULL DEFAULT 0,   -- how often starting the fee was answered with a failure
  created_at    INTEGER NOT NULL
);

-- Every event of Stripe's that we took, by its id. This is what makes each event act once.
CREATE TABLE stripe_events (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,
  state        TEXT NOT NULL CHECK (state IN ('working', 'done')),
  outcome      TEXT NOT NULL DEFAULT '',
  claimed_at   INTEGER NOT NULL,
  finished_at  INTEGER
);

-- Sign-in links. Only the hash of a link's secret is kept.
CREATE TABLE signin_links (
  token_hash  TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts (id),
  email       TEXT NOT NULL,      -- the address it was sent to
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX signin_links_by_account ON signin_links (account_id, created_at);

-- Signed-in browsers. Only the hash of the cookie is kept.
CREATE TABLE sessions (
  id_hash     TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts (id),
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

-- The stand-in mailer writes here in place of sending. No real mailer exists yet.
CREATE TABLE outbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  to_address  TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

-- What a person on our side has to look at: money that came in and fits no account,
-- a second payment for a client who already has one, money that went back. Never dropped
-- quietly: the timer counts the open ones in the log each round, and mails the new ones
-- to ATTENTION_MAIL_TO where that is set. A note stays open until a person closes it.
CREATE TABLE attention (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,
  ref         TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  told_at     INTEGER,      -- when it was mailed to the person who looks
  closed_at   INTEGER,      -- when a person dealt with it
  UNIQUE (kind, ref)
);
CREATE INDEX attention_open ON attention (closed_at, created_at);

-- Payment pages at Stripe that must not stay open and that we could not close when we
-- tried: Stripe failed just then. The timer tries again until Stripe says the page is
-- closed, paid or gone. Without this row such a page would be known to nobody.
CREATE TABLE pages_to_close (
  stripe_session_id  TEXT PRIMARY KEY,
  signup_id          TEXT,
  why                TEXT NOT NULL,
  noted_at           INTEGER NOT NULL,
  tries              INTEGER NOT NULL DEFAULT 0
);

-- How many forms one visitor has sent in the present stretch of time. `who` is a hash of
-- the visitor's network address, never the address itself. Old rows are tidied away.
CREATE TABLE form_sends (
  who     TEXT NOT NULL,
  period  INTEGER NOT NULL,     -- the stretch of time, counted from 1970
  n       INTEGER NOT NULL,
  PRIMARY KEY (who, period)
);

-- One address has at most one sign-up with a payment page asked for or open. A double
-- click, or two tabs, cannot open two pages that could both be paid.
CREATE UNIQUE INDEX one_open_signup_per_address ON signups (email) WHERE state IN ('new', 'open');

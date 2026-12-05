-- Sign-up and payment: what came after the first file, in a file of its own.
--
-- A file in this folder is never edited once it stands in the main branch: a database
-- that was made from it would then lack what the edit added, and nothing would tell.
-- Every change of the tables is a new file, applied after the ones before it. (A test
-- holds the first file to its fingerprint.)

-- Notes for a person: when each was mailed to whoever looks, and when a person dealt with
-- it. A note stays open until someone closes it; the timer counts the open ones in the
-- log each round, and mails the new ones to ATTENTION_MAIL_TO where that is set.
ALTER TABLE attention ADD COLUMN told_at INTEGER;
ALTER TABLE attention ADD COLUMN closed_at INTEGER;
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

-- Notices that money went back (a refund, a dispute) for a customer of Stripe's who has
-- no account here: another product's customer, or ours a moment before the account is
-- made. Only the two numbers Stripe goes by are kept, for three days. The timer reads
-- Stripe again for those whose customer has an account by then, and notes them.
CREATE TABLE money_back_waiting (
  object_id  TEXT NOT NULL,     -- the charge's or the dispute's id at Stripe
  type       TEXT NOT NULL,     -- the kind of notice that told of it
  customer   TEXT NOT NULL,     -- the customer's id at Stripe
  noted_at   INTEGER NOT NULL,
  PRIMARY KEY (object_id, type)
);
CREATE INDEX money_back_waiting_by_customer ON money_back_waiting (customer);

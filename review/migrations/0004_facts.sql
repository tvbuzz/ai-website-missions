-- The decision-maker's answer to each fact the round lists as unconfirmed: confirm, correct (with
-- the words as they should stand) or drop. One answer a fact: the last one counts, and the
-- history keeps each as it came. A new decision-maker starts the facts again, as the list.
CREATE TABLE facts (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  fact     TEXT NOT NULL,
  answer   TEXT NOT NULL CHECK (answer IN ('confirm', 'correct', 'drop')),
  words    TEXT,
  by       TEXT NOT NULL,
  at       INTEGER NOT NULL,
  PRIMARY KEY (round_id, fact)
);

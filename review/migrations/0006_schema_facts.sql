-- The decision-maker's answer to each fact the site's schema data lacks that only the company can
-- give (src/schema-facts.js): give it (what was given, as JSON: the addresses, the day or the
-- person), or none. One answer a fact: the last one counts, and the history keeps each as it came.
-- A new decision-maker answers them again, as the list, the ticks, the facts and the choices.
CREATE TABLE schema_facts (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  fact     TEXT NOT NULL,
  answer   TEXT NOT NULL CHECK (answer IN ('give', 'none')),
  given    TEXT,
  by       TEXT NOT NULL,
  at       INTEGER NOT NULL,
  PRIMARY KEY (round_id, fact)
);

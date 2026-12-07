-- The decision-maker's choice for each must-have that no site built here can have
-- (src/cannot-build.js): one of the ways we can do instead, by its id, or 'leave_out'. One choice
-- a must-have: the last one counts, and the history keeps each as it came. A new decision-maker
-- chooses again, as for the list, the ticks and the facts. The must-have itself stays in the brief.
CREATE TABLE cannot_build (
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  rule     TEXT NOT NULL,
  choice   TEXT NOT NULL,
  by       TEXT NOT NULL,
  at       INTEGER NOT NULL,
  PRIMARY KEY (round_id, rule)
);

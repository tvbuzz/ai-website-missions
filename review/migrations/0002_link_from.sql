-- Where each person's link came from. Only a link the round opened with, or the one given
-- when the account holder names a new decision-maker after five working days of silence,
-- can decide: a link the account holder gave in place of someone's own can mark, never decide,
-- so that whoever holds the round's manage token cannot act as the decision-maker.
--
--   opening   the link the round was opened with
--   replaced  a new link the account holder asked for, in place of the person's own
--   named     the link given with the decision, when the account holder named a new decision-maker
ALTER TABLE people ADD COLUMN link_from TEXT NOT NULL DEFAULT 'opening' CHECK (link_from IN ('opening', 'replaced', 'named'));

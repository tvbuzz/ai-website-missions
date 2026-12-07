-- The key that our tooling sends with a round it opens (the Idempotency-Key header). Sent
-- again with the same key, the store finds the round it opened before in place of opening a
-- second: a tool that stopped after the store answered, and before it kept the answer, asks
-- once more and gets that round, with new links, since the first answer's are lost with it.
ALTER TABLE rounds ADD COLUMN open_key TEXT;
CREATE UNIQUE INDEX rounds_by_open_key ON rounds (open_key) WHERE open_key IS NOT NULL;

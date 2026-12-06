-- Site control: how an assistant that is not a public client proves itself at the token
-- endpoint (src/client-auth.js, src/auth.js). One row in client_auth for each assistant that
-- holds a secret (Gemini Enterprise, the Gemini app with a client ID and secret typed in, or
-- one that asked for a secret when it registered) or that signs an assertion with keys its
-- published identity document names (ChatGPT). A public client, PKCE alone, has no row.
-- assertions: the identifiers of signed assertions already used, each kept until it would
-- have run out, so that none is taken twice.
--
-- Like 0003 and 0004, each statement is IF NOT EXISTS, word for word as db.js has it, so a
-- database the schema-at-start already made is left as it is (../test/pending-migration.test.js).
-- Two new tables in place of new columns on clients: the database route takes no ALTER.
CREATE TABLE IF NOT EXISTS client_auth ( client_id TEXT PRIMARY KEY, method TEXT NOT NULL, secret_hash TEXT, jwks_uri TEXT, jwks TEXT, keys_fetched INTEGER);
CREATE TABLE IF NOT EXISTS assertions (key TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS assertions_by_expiry ON assertions(expires);

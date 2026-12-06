-- What brought each lead, where the site's rules let the visitor's browser send it
-- (src/sources.js says what each column holds, and lead-handler.js in the core when).
-- Numbered 0005: numbers 0001 to 0004 are taken or held by the repository's other
-- databases' migrations, and one number for one change keeps any join plain. The store
-- applies its files in order of their names; a gap is no fault.
--
--   landing        the path of the first page of this site the visitor landed on in the visit
--   referrer       the host alone (never the address) of the site whose link brought them there
--   source_basis   'recorded', 'withheld' or 'off'; empty for a lead kept before this file
--
-- Neither is kept before the visitor's yes where the site waits for one, nor after a no.
ALTER TABLE leads ADD COLUMN landing TEXT NOT NULL DEFAULT '';
ALTER TABLE leads ADD COLUMN referrer TEXT NOT NULL DEFAULT '';
ALTER TABLE leads ADD COLUMN source_basis TEXT NOT NULL DEFAULT '' CHECK (source_basis IN ('', 'recorded', 'withheld', 'off'));

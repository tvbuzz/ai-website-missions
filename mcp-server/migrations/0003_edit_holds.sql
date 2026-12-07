-- Site control: a pause on a site's changes (src/holds.js). One row a site, set by the
-- journey's conductor when sign-up says its client may no longer edit, and removed when they
-- may again. The reading tools and the live site are untouched by it.
--
-- On this branch the schema is still made by db.js's own statements, and this table is among
-- them. This file is for the numbered migrations that the sign-in lockout work brings, which
-- claims 0001 (the old schema) and 0002; whoever joins the two keeps the number free of
-- clashes, and keeps the statement the same as db.js's (a test compares them).
CREATE TABLE IF NOT EXISTS edit_holds (site TEXT PRIMARY KEY, reason TEXT NOT NULL, since TEXT NOT NULL);

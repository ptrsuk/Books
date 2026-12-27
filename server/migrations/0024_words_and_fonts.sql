-- How much text went by in a session of reading, and how long those pages
-- took: reading speed is the one over the other. Zero where the app that
-- wrote the session did not say.
ALTER TABLE reading_session ADD COLUMN chars INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reading_session ADD COLUMN chars_ms INTEGER NOT NULL DEFAULT 0;

-- Fonts people added for themselves. The files are in the data folder,
-- named by id.
CREATE TABLE font (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    -- What the font calls itself, or what its owner calls it.
    family     TEXT NOT NULL,
    weight     INTEGER NOT NULL DEFAULT 400,
    italic     INTEGER NOT NULL DEFAULT 0,
    -- The weights a variable font covers, `200 900`.
    weights    TEXT,
    format     TEXT NOT NULL CHECK (format IN ('ttf', 'otf', 'woff', 'woff2')),
    size       INTEGER NOT NULL,
    sha256     TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, sha256)
);

-- The contents of an EPUB 3 without the older kind were not read until now:
-- have the next scan look at those books again.
UPDATE edition SET mtime = 0
 WHERE kind = 'epub' AND NOT EXISTS (SELECT 1 FROM chapter c WHERE c.edition_id = edition.id);

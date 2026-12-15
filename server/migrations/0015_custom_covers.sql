-- A cover someone chose for a work by hand. It is kept as the cover of one
-- of the work's editions, and scans leave it alone.
ALTER TABLE edition ADD COLUMN cover_custom INTEGER NOT NULL DEFAULT 0;

-- Changes whenever the picture behind a work's cover changes, so an app can
-- tell a cover it has kept is out of date (add it to the cover's address).
ALTER TABLE work ADD COLUMN cover_version INTEGER NOT NULL DEFAULT 0;

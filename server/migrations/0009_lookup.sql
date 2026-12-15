-- Optional online metadata lookup (Open Library), see docs/deployment.md.

-- When a lookup was last tried for the work, and what it matched
-- (an Open Library work key such as /works/OL102749W), if anything.
ALTER TABLE work ADD COLUMN lookup_at INTEGER;
ALTER TABLE work ADD COLUMN lookup_key TEXT;

-- The cover came from a lookup, not from the file, so a rescan of a file
-- that still has no cover of its own must not throw it away.
ALTER TABLE edition ADD COLUMN cover_from_lookup INTEGER NOT NULL DEFAULT 0;

-- Manual corrections must survive rescans.
-- A locked work keeps its own metadata; the scanner no longer overwrites it.
ALTER TABLE work ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
-- An edition someone moved to a work by hand stays there.
ALTER TABLE edition ADD COLUMN work_locked INTEGER NOT NULL DEFAULT 0;

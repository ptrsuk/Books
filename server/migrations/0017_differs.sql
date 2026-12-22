-- An audiobook that tells the book too differently (a rewritten full-cast
-- version, say) to follow it: known, so that it is not tried again, but the
-- two are not kept in step.
ALTER TABLE alignment ADD COLUMN differs INTEGER NOT NULL DEFAULT 0;

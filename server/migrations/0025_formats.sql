-- Kindle, FB2 and text files are handed out as an EPUB made from them, whose
-- size is in `made_size` as a comic's is. `locked` marks a file that cannot be
-- read because the shop's copy protection is on it.
ALTER TABLE edition ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;

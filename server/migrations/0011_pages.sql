-- Number of pages of a PDF, so apps can show "page 12 of 340" before the
-- file is downloaded. NULL for other kinds and for PDFs that cannot be read.
ALTER TABLE edition ADD COLUMN pages INTEGER;
-- Filled in when a PDF is read, so read them all again once.
UPDATE edition SET mtime = 0 WHERE kind = 'pdf';

-- A picture of a page's drawing (transparent PNG), so apps that cannot read
-- the drawing's own format can still show it.
ALTER TABLE ink ADD COLUMN preview BLOB;

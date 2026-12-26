-- A comic (.cbz) is handed out as a PDF made from its pictures. This is how
-- big that PDF is, which is what apps are told; `size` stays the size of the
-- file in the library, by which a scan sees that it changed.
ALTER TABLE edition ADD COLUMN made_size INTEGER;

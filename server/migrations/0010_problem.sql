-- Why an edition cannot be used, found while scanning: 'unreadable' (the
-- file is empty, cut short or not what its name says) or 'damaged' (some
-- tracks of an audiobook cannot be read). NULL when it is fine.
ALTER TABLE edition ADD COLUMN problem TEXT;

-- Books scanned before this column existed are only re-read when their file
-- changes. Make the next scan read the suspicious ones again (a changed
-- modification time is what it looks for): empty files, audiobooks without
-- a length, and ebooks without a table of contents.
UPDATE edition SET mtime = 0
WHERE size = 0
   OR (kind = 'audio' AND COALESCE(duration_ms, 0) = 0)
   OR (kind != 'audio'
       AND NOT EXISTS (SELECT 1 FROM chapter c WHERE c.edition_id = edition.id));

-- Editions are listed with the editions they are lined up with.
CREATE INDEX alignment_audio ON alignment(audio_edition_id);

-- A fingerprint per track, as `edition.file_hash` is for the whole book, so
-- an app can tell which downloaded tracks are out of date. Filled in when
-- an audiobook is read, so read them all again once.
ALTER TABLE audio_track ADD COLUMN hash TEXT;
UPDATE edition SET mtime = 0 WHERE kind = 'audio';

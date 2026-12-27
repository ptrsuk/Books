-- The words of scanned PDFs, read off the pictures of their pages by the
-- aligner. A row for every PDF that was looked at: `pages` is JSON, and NULL
-- unless the state is 'done'.
CREATE TABLE page_text (
    edition_id TEXT NOT NULL PRIMARY KEY REFERENCES edition(id) ON DELETE CASCADE,
    state      TEXT NOT NULL CHECK (state IN ('taken', 'own', 'done', 'failed')),
    worker     TEXT,
    message    TEXT,
    pages      TEXT,
    updated_at INTEGER NOT NULL
);

-- Another file under the same name is another book to look at.
CREATE TRIGGER page_text_of_changed_file AFTER UPDATE OF file_hash ON edition
WHEN NEW.file_hash IS NOT OLD.file_hash
BEGIN
    DELETE FROM page_text WHERE edition_id = NEW.id;
END;

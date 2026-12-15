-- Full-text search over the library: title, authors, series, narrators and
-- description of every work, kept up to date by triggers so that every way
-- a work changes (scan, correction, pairing, online lookup) is covered.

-- A whole-number id per work for the index. Rows of `work` are keyed by
-- text, and their hidden row numbers do not survive a VACUUM.
CREATE TABLE search_row (
    id      INTEGER PRIMARY KEY,
    work_id TEXT NOT NULL UNIQUE
);

CREATE VIRTUAL TABLE work_search USING fts5(
    title, authors, series, narrators, description,
    tokenize = "unicode61 remove_diacritics 2",
    prefix = '2 3'
);

-- Works whose entry must be rewritten. Inserting a work id here does it at
-- once (the trigger below) and leaves the table empty again; it exists so
-- the rewrite is written in one place.
CREATE TABLE search_dirty (work_id TEXT NOT NULL);

CREATE TRIGGER search_refresh AFTER INSERT ON search_dirty
BEGIN
    -- Not INSERT OR IGNORE: inside a trigger that gives way to the conflict
    -- rule of the statement that fired it.
    INSERT INTO search_row (work_id)
    SELECT NEW.work_id
     WHERE NOT EXISTS (SELECT 1 FROM search_row WHERE work_id = NEW.work_id);
    DELETE FROM work_search
     WHERE rowid = (SELECT id FROM search_row WHERE work_id = NEW.work_id);
    INSERT INTO work_search (rowid, title, authors, series, narrators, description)
    SELECT r.id,
           w.title,
           CASE WHEN json_valid(w.authors)
                THEN (SELECT group_concat(value, ' ; ') FROM json_each(w.authors)) END,
           w.series,
           (SELECT group_concat(name, ' ; ') FROM (
                SELECT DISTINCT j.value AS name
                FROM edition e, json_each(e.narrators) j
                WHERE e.work_id = w.id AND e.missing_since IS NULL
                  AND json_valid(e.narrators))),
           w.description
    FROM work w JOIN search_row r ON r.work_id = w.id
    WHERE w.id = NEW.work_id;
    -- A work that is gone keeps no entry.
    DELETE FROM search_row
     WHERE work_id = NEW.work_id AND NOT EXISTS (SELECT 1 FROM work WHERE id = NEW.work_id);
    DELETE FROM search_dirty WHERE work_id = NEW.work_id;
END;

CREATE TRIGGER search_work_insert AFTER INSERT ON work
BEGIN
    INSERT INTO search_dirty (work_id) VALUES (NEW.id);
END;

CREATE TRIGGER search_work_update AFTER UPDATE OF title, authors, series, description ON work
WHEN OLD.title IS NOT NEW.title OR OLD.authors IS NOT NEW.authors
  OR OLD.series IS NOT NEW.series OR OLD.description IS NOT NEW.description
BEGIN
    INSERT INTO search_dirty (work_id) VALUES (NEW.id);
END;

CREATE TRIGGER search_work_delete AFTER DELETE ON work
BEGIN
    INSERT INTO search_dirty (work_id) VALUES (OLD.id);
END;

-- Editions matter only for their narrators, and only while present.
CREATE TRIGGER search_edition_insert AFTER INSERT ON edition
WHEN NEW.narrators IS NOT '[]'
BEGIN
    INSERT INTO search_dirty (work_id) VALUES (NEW.work_id);
END;

CREATE TRIGGER search_edition_update AFTER UPDATE OF narrators, work_id, missing_since ON edition
WHEN (OLD.narrators IS NOT '[]' OR NEW.narrators IS NOT '[]')
 AND (OLD.narrators IS NOT NEW.narrators OR OLD.work_id IS NOT NEW.work_id
      OR OLD.missing_since IS NOT NEW.missing_since)
BEGIN
    INSERT INTO search_dirty (work_id) VALUES (NEW.work_id);
    INSERT INTO search_dirty (work_id) SELECT OLD.work_id WHERE OLD.work_id IS NOT NEW.work_id;
END;

CREATE TRIGGER search_edition_delete AFTER DELETE ON edition
WHEN OLD.narrators IS NOT '[]'
BEGIN
    INSERT INTO search_dirty (work_id) VALUES (OLD.work_id);
END;

-- Everything already in the library.
INSERT INTO search_dirty (work_id) SELECT id FROM work;

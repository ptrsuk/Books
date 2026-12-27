-- The language model that explains books, if the administrator set one up.
-- One row at most; without it nothing is ever sent anywhere.
CREATE TABLE ai_settings (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    provider    TEXT NOT NULL,
    base_url    TEXT,
    api_key     TEXT,
    model       TEXT NOT NULL,
    price_in    REAL,                        -- dollars per million tokens; NULL: not known
    price_out   REAL,
    month_limit REAL,                        -- dollars; NULL: none
    everyone    INTEGER NOT NULL DEFAULT 1,  -- not only administrators may ask and prepare
    updated_at  INTEGER NOT NULL
);

-- What was used in each calendar month (UTC).
CREATE TABLE ai_spend (
    month      TEXT PRIMARY KEY,             -- 2026-12
    tokens_in  INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    cost       REAL NOT NULL DEFAULT 0       -- dollars
);

-- Books read ahead for their people, places and story.
CREATE TABLE ai_book (
    edition_id   TEXT PRIMARY KEY REFERENCES edition(id) ON DELETE CASCADE,
    state        TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed')),
    done         INTEGER NOT NULL DEFAULT 0, -- parts read
    total        INTEGER NOT NULL DEFAULT 0,
    problem      TEXT,                       -- why it failed, or what it waits for
    not_before   INTEGER NOT NULL DEFAULT 0, -- waiting: when to go on
    model        TEXT NOT NULL,
    cost         REAL NOT NULL DEFAULT 0,
    requested_by TEXT REFERENCES user(id) ON DELETE SET NULL,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);

-- One stretch of the book: what happens in it, and what it says of whom.
-- `names` is JSON, see `ai/prepare.rs`. A reader is shown a part's findings
-- only once they are past its end.
CREATE TABLE ai_part (
    edition_id    TEXT NOT NULL REFERENCES ai_book(edition_id) ON DELETE CASCADE,
    part          INTEGER NOT NULL,
    start_section INTEGER NOT NULL,
    start_offset  INTEGER NOT NULL,
    end_section   INTEGER NOT NULL,
    end_offset    INTEGER NOT NULL,
    summary       TEXT NOT NULL,
    names         TEXT NOT NULL,
    digest        TEXT,                      -- the story up to here, every so many parts
    PRIMARY KEY (edition_id, part)
);

-- Another file under the same name is another book.
CREATE TRIGGER ai_book_of_changed_file AFTER UPDATE OF file_hash ON edition
WHEN NEW.file_hash IS NOT OLD.file_hash
BEGIN
    DELETE FROM ai_book WHERE edition_id = NEW.id;
END;

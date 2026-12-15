-- KOReader progress sync (optional, see docs/api.md).

-- KOReader sends the MD5 of the password instead of the password, so the
-- normal password hash cannot check it. This is a salted hash of that MD5,
-- written when a password is set or next used while the feature is on.
ALTER TABLE user ADD COLUMN kosync_key_hash TEXT;

-- KOReader names a book by an MD5 of samples of its file.
ALTER TABLE edition ADD COLUMN kosync_digest TEXT;
CREATE INDEX edition_kosync_digest ON edition(kosync_digest);

-- What KOReader devices last sent, word for word, one row per user and book.
CREATE TABLE kosync_progress (
    user_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    document   TEXT NOT NULL,
    progress   TEXT NOT NULL,
    percentage REAL NOT NULL,
    device     TEXT NOT NULL,
    device_id  TEXT NOT NULL,
    updated_at INTEGER NOT NULL,              -- ms since epoch, server clock
    PRIMARY KEY (user_id, document)
);

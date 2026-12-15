-- Apple Pencil (or other) drawings over PDF pages: one per user per page,
-- last write wins on the whole page.
CREATE TABLE ink (
    user_id           TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    edition_id        TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    page              INTEGER NOT NULL,          -- 0-based page index
    format            TEXT NOT NULL,             -- e.g. 'pencilkit'
    data              BLOB NOT NULL,             -- empty when deleted
    updated_at        INTEGER NOT NULL,
    server_updated_at INTEGER NOT NULL,
    deleted           INTEGER NOT NULL DEFAULT 0,
    device_id         TEXT,
    PRIMARY KEY (user_id, edition_id, page)
);

-- User-made shelves. Membership is part of the record, so the whole
-- collection is one last-write-wins unit.
CREATE TABLE collection (
    id                TEXT PRIMARY KEY,          -- UUID made by the client
    user_id           TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    work_ids          TEXT NOT NULL DEFAULT '[]', -- JSON array, in display order
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    server_updated_at INTEGER NOT NULL,
    deleted           INTEGER NOT NULL DEFAULT 0,
    device_id         TEXT
);
CREATE INDEX collection_user ON collection(user_id);

-- Text-to-audio maps for switching between reading and listening. Shared by
-- all users; produced by an alignment tool, not by the reader apps.
CREATE TABLE alignment (
    ebook_edition_id  TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    audio_edition_id  TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    format            TEXT NOT NULL,
    map               BLOB NOT NULL,             -- JSON, opaque to the server
    updated_at        INTEGER NOT NULL,
    PRIMARY KEY (ebook_edition_id, audio_edition_id)
);

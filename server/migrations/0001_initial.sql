-- All timestamps are integer milliseconds since the Unix epoch (UTC).
-- All ids are lowercase UUID strings.

CREATE TABLE user (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL,
    -- NULL for accounts that can only sign in through a trusted proxy header.
    password_hash TEXT,
    is_admin      INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL
);

-- One row per signed-in app install or browser. The token itself is never
-- stored, only its SHA-256.
CREATE TABLE device (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    platform     TEXT,
    token_hash   TEXT NOT NULL UNIQUE,
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    revoked_at   INTEGER
);
CREATE INDEX device_user ON device(user_id);

CREATE TABLE work (
    id               TEXT PRIMARY KEY,
    title            TEXT NOT NULL,
    sort_title       TEXT NOT NULL,
    authors          TEXT NOT NULL DEFAULT '[]',   -- JSON array of strings
    series           TEXT,
    series_index     REAL,
    description      TEXT,
    language         TEXT,
    -- Normalised title + first author; editions with the same key share a work.
    match_key        TEXT NOT NULL UNIQUE,
    cover_edition_id TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
);

CREATE TABLE edition (
    id            TEXT PRIMARY KEY,
    work_id       TEXT NOT NULL REFERENCES work(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('epub', 'pdf', 'audio')),
    -- Absolute path of the file, or of the folder for a multi-file audiobook.
    path          TEXT NOT NULL UNIQUE,
    -- Quick content fingerprint (size + head + tail), used to follow moved files.
    file_hash     TEXT NOT NULL,
    size          INTEGER NOT NULL,
    mtime         INTEGER NOT NULL,
    mime          TEXT,
    duration_ms   INTEGER,
    narrators     TEXT NOT NULL DEFAULT '[]',      -- JSON array of strings
    publisher     TEXT,
    published     TEXT,
    identifier    TEXT,
    has_cover     INTEGER NOT NULL DEFAULT 0,
    added_at      INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    -- Set when the file was not found by a scan. Rows are kept so progress
    -- survives an unmounted share or a moved file.
    missing_since INTEGER
);
CREATE INDEX edition_work ON edition(work_id);
CREATE INDEX edition_hash ON edition(file_hash);

CREATE TABLE audio_track (
    edition_id  TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    idx         INTEGER NOT NULL,
    path        TEXT NOT NULL,
    title       TEXT,
    size        INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    mime        TEXT NOT NULL,
    PRIMARY KEY (edition_id, idx)
);

CREATE TABLE chapter (
    edition_id TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    idx        INTEGER NOT NULL,
    title      TEXT NOT NULL,
    level      INTEGER NOT NULL DEFAULT 0,
    start_ms   INTEGER,   -- audio
    href       TEXT,      -- EPUB resource (with fragment) or "#page=N" for PDF
    PRIMARY KEY (edition_id, idx)
);

CREATE TABLE progress (
    user_id           TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    edition_id        TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    locator           TEXT NOT NULL,          -- JSON, opaque to the server
    percent           REAL NOT NULL,          -- 0.0 to 1.0
    finished          INTEGER NOT NULL DEFAULT 0,
    updated_at        INTEGER NOT NULL,       -- client clock, drives last-write-wins
    server_updated_at INTEGER NOT NULL,       -- server clock at receipt
    device_id         TEXT,
    PRIMARY KEY (user_id, edition_id)
);

CREATE TABLE annotation (
    id                TEXT PRIMARY KEY,       -- UUID made by the client
    user_id           TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    edition_id        TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    kind              TEXT NOT NULL CHECK (kind IN ('highlight', 'note', 'bookmark')),
    locator           TEXT NOT NULL,
    text              TEXT,
    color             TEXT,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    server_updated_at INTEGER NOT NULL,
    deleted           INTEGER NOT NULL DEFAULT 0,
    device_id         TEXT
);
CREATE INDEX annotation_user_edition ON annotation(user_id, edition_id);

-- Monotonic per-server sequence that drives pull sync.
CREATE TABLE change_log (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    entity     TEXT NOT NULL,                 -- 'progress' | 'annotation'
    entity_id  TEXT NOT NULL,
    op         TEXT NOT NULL,                 -- 'upsert' | 'delete'
    device_id  TEXT,
    created_at INTEGER NOT NULL
);
CREATE INDEX change_log_user_seq ON change_log(user_id, seq);

CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
INSERT INTO meta (key, value) VALUES ('library_version', '0');

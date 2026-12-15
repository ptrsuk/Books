-- Time spent reading and listening. A session is one unbroken stretch on
-- one device; the totals the apps show are sums over these rows.
CREATE TABLE reading_session (
    id                TEXT PRIMARY KEY,       -- UUID made by the client
    user_id           TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    -- Kept when the book leaves the library, so the time still counts.
    edition_id        TEXT REFERENCES edition(id) ON DELETE SET NULL,
    kind              TEXT NOT NULL CHECK (kind IN ('read', 'listen')),
    started_at        INTEGER NOT NULL,
    duration_ms       INTEGER NOT NULL,
    -- The reader's own calendar day the session began on, `2026-12-15`.
    day               TEXT NOT NULL,
    updated_at        INTEGER NOT NULL,
    server_updated_at INTEGER NOT NULL,
    deleted           INTEGER NOT NULL DEFAULT 0,
    device_id         TEXT
);
CREATE INDEX reading_session_user_day ON reading_session(user_id, day);
CREATE INDEX reading_session_user_edition ON reading_session(user_id, edition_id);

-- Requests to line up an ebook with its audiobook. A separate worker (the
-- aligner) claims them, does the listening, and stores the map.
CREATE TABLE align_job (
    id               TEXT PRIMARY KEY,
    ebook_edition_id TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    audio_edition_id TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    status           TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
    progress         REAL NOT NULL DEFAULT 0,   -- 0.0 to 1.0
    message          TEXT,                      -- what it is doing, or why it failed
    worker           TEXT,                      -- who claimed it
    created_at       INTEGER NOT NULL,
    started_at       INTEGER,
    heartbeat_at     INTEGER,                   -- last sign of life from the worker
    finished_at      INTEGER
);
CREATE INDEX align_job_status ON align_job(status, created_at);

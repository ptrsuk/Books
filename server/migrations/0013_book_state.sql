-- What a person says about a book as a whole: which shelf it is on and how
-- they rate it. One row per person per work; position stays in `progress`.
CREATE TABLE book_state (
    user_id           TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    work_id           TEXT NOT NULL REFERENCES work(id) ON DELETE CASCADE,
    -- 'want', 'reading', 'finished', 'dropped', or NULL: no shelf chosen.
    status            TEXT CHECK (status IN ('want', 'reading', 'finished', 'dropped')),
    -- Half stars: 1 to 10 for 0.5 to 5 stars.
    rating            INTEGER CHECK (rating BETWEEN 1 AND 10),
    -- When it was finished, if the person or the app says.
    finished_at       INTEGER,
    updated_at        INTEGER NOT NULL,
    server_updated_at INTEGER NOT NULL,
    device_id         TEXT,
    PRIMARY KEY (user_id, work_id)
);

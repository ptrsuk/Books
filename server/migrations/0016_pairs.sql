-- An ebook and an audiobook somebody said are different books (or split
-- apart by hand): never suggested, and never joined by a scan.
CREATE TABLE not_a_pair (
    ebook_edition_id TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    audio_edition_id TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    created_at       INTEGER NOT NULL,
    PRIMARY KEY (ebook_edition_id, audio_edition_id)
);
CREATE INDEX not_a_pair_audio ON not_a_pair(audio_edition_id);

-- A pair whose lining up was cancelled, or whose map was removed: the
-- aligner does not take it up again by itself, only when asked to.
CREATE TABLE align_skip (
    ebook_edition_id TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    audio_edition_id TEXT NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
    created_at       INTEGER NOT NULL,
    PRIMARY KEY (ebook_edition_id, audio_edition_id)
);

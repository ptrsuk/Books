-- Which plan the key is on, for a service that has a free one beside the paid:
-- 'free' or 'paid', as the administrator says. NULL: not said.
ALTER TABLE ai_settings ADD COLUMN plan TEXT;

-- What was used, by day (UTC) and by what it was for.
CREATE TABLE ai_use (
    day        TEXT NOT NULL,                -- 2026-12-31
    provider   TEXT NOT NULL,
    model      TEXT NOT NULL,
    plan       TEXT NOT NULL,                -- free, paid, home or unknown
    what       TEXT NOT NULL,                -- book, question, test; before: from when only months were counted
    requests   INTEGER NOT NULL DEFAULT 0,
    tokens_in  INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    cost       REAL NOT NULL DEFAULT 0,      -- dollars charged; nothing on a free plan
    worth      REAL NOT NULL DEFAULT 0,      -- dollars it comes to at the price of the model
    PRIMARY KEY (day, provider, model, plan, what)
);
INSERT INTO ai_use (day, provider, model, plan, what, tokens_in, tokens_out, cost, worth)
SELECT month || '-01', '', '', 'unknown', 'before', tokens_in, tokens_out, cost, cost FROM ai_spend;
DROP TABLE ai_spend;

ALTER TABLE ai_book ADD COLUMN requests INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_book ADD COLUMN tokens_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_book ADD COLUMN tokens_out INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_book ADD COLUMN plan TEXT;

-- Keep browsing fast in large libraries: the two sort orders of the works
-- list, and finding present editions of a work.
CREATE INDEX work_sort_title ON work(sort_title, id);
CREATE INDEX work_created ON work(created_at DESC, id);
CREATE INDEX work_series ON work(series COLLATE NOCASE) WHERE series IS NOT NULL;

-- What a person means to read: minutes a day and books a year, either or none.
CREATE TABLE reading_goal (
    user_id       TEXT NOT NULL PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
    minutes_a_day INTEGER CHECK (minutes_a_day BETWEEN 1 AND 1440),
    books_a_year  INTEGER CHECK (books_a_year BETWEEN 1 AND 1000),
    updated_at    INTEGER NOT NULL
);

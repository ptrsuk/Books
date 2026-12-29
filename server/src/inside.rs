//! Search inside the books: which of them say this, and where.
//!
//! The words are kept in a database of their own beside the main one
//! (`search.db`), because it can be several times as large, can be made
//! again from the books at any time, and has no business in the backups.
//! A quiet loop reads one book after another into it, and again when a file
//! changes. A book is stored in passages of about a page; all the words
//! asked for must be on one passage.

use std::{collections::HashMap, io::Read, path::Path, time::Duration};

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};
use unicode_normalization::UnicodeNormalization;

use crate::{
    auth::AuthUser,
    booktext::{self, BookText},
    epubnav,
    error::{ApiError, ApiResult},
    library::{works_by_ids, WorkOut},
    now_ms, AppState, Event,
};

/// Raised whenever books must be read again: the tables, the passages or
/// the way words are compared changed.
const VERSION: i64 = 1;
const PASSAGE: usize = 1500;
/// Passages looked at for one search; a word on more pages than this is not
/// a search anyone reads to the end.
const MOST_PASSAGES: i64 = 3000;
const DEFAULT_LIMIT: usize = 20;
const MAX_LIMIT: usize = 100;
const DEFAULT_EACH: usize = 3;
const MAX_EACH: usize = 200;

#[derive(Default)]
pub struct Inside {
    words: tokio::sync::OnceCell<SqlitePool>,
}

const SCHEMA: &str = "
CREATE TABLE book (
    id INTEGER PRIMARY KEY, edition_id TEXT NOT NULL UNIQUE,
    key TEXT NOT NULL, units INTEGER NOT NULL
);
CREATE TABLE section (
    book INTEGER NOT NULL, idx INTEGER NOT NULL, href TEXT NOT NULL,
    title TEXT, before INTEGER NOT NULL, PRIMARY KEY (book, idx)
) WITHOUT ROWID;
CREATE TABLE passage (
    id INTEGER PRIMARY KEY, book INTEGER NOT NULL, section INTEGER NOT NULL,
    start INTEGER NOT NULL, body BLOB NOT NULL
);
CREATE INDEX passage_book ON passage (book);
CREATE VIRTUAL TABLE words USING fts5(
    body, content = '', contentless_delete = 1,
    tokenize = 'unicode61 remove_diacritics 0'
);
";

async fn open(path: &Path) -> sqlx::Result<SqlitePool> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(Duration::from_secs(10));
    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(options)
        .await?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&pool)
        .await?;
    if version == VERSION {
        sqlx::query("SELECT COUNT(*) FROM book")
            .fetch_one(&pool)
            .await?;
        return Ok(pool);
    }
    let mut tx = pool.begin().await?;
    for table in ["words", "passage", "section", "book"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DROP TABLE IF EXISTS {table}")))
            .execute(&mut *tx)
            .await?;
    }
    sqlx::raw_sql(SCHEMA).execute(&mut *tx).await?;
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "PRAGMA user_version = {VERSION}"
    )))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(pool)
}

async fn words(state: &AppState) -> anyhow::Result<&SqlitePool> {
    let path = state.config.config_dir.join("search.db");
    Ok(state
        .inside
        .words
        .get_or_try_init(|| async {
            match open(&path).await {
                Ok(pool) => Ok(pool),
                Err(e) => {
                    // Nothing in it is worth mending: it is made from the books.
                    tracing::warn!("the search index could not be used and is made again: {e}");
                    for end in ["", "-wal", "-shm"] {
                        let _ = std::fs::remove_file(format!("{}{end}", path.display()));
                    }
                    open(&path).await
                }
            }
        })
        .await?)
}

// ------------------------------------------------------------------- words

/// Scripts written without spaces: each character is taken for a word.
fn stands_alone(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}'
        | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{3ffff}')
}

#[derive(Debug, PartialEq, Clone)]
struct Token {
    text: String,
    /// Bytes of the original.
    from: usize,
    to: usize,
}

/// The words of a text as they are compared: lower case, without accents.
fn tokens(text: &str) -> Vec<Token> {
    let mut out: Vec<Token> = Vec::new();
    let mut open = false;
    for (at, c) in text.char_indices() {
        // Combining accents and soft hyphens are inside a word.
        if matches!(c, '\u{ad}' | '\u{300}'..='\u{36f}') {
            continue;
        }
        if !c.is_alphanumeric() {
            open = false;
            continue;
        }
        let alone = stands_alone(c);
        if !open || alone {
            out.push(Token {
                text: String::new(),
                from: at,
                to: at,
            });
        }
        open = !alone;
        let word = out.last_mut().expect("one was just begun");
        word.text.extend(
            c.to_lowercase()
                .nfd()
                .filter(|c| !matches!(c, '\u{300}'..='\u{36f}')),
        );
        word.to = at + c.len_utf8();
    }
    out
}

/// Something to look for: words that must follow one another.
#[derive(Debug, PartialEq, Clone)]
struct Term {
    words: Vec<String>,
    /// The last word may go on: it is still being typed.
    open: bool,
}

const MAX_TERMS: usize = 12;

/// What was typed, as terms: "words in quotes" stay together, and so do the
/// parts of a word like "Moby-Dick".
fn terms(typed: &str) -> Vec<Term> {
    let mut out = Vec::new();
    let typed = typed.replace(['“', '”', '„', '«', '»'], "\"");
    let parts: Vec<&str> = typed.split('"').collect();
    for (index, part) in parts.iter().enumerate() {
        let quoted = index % 2 == 1 && index + 1 < parts.len();
        let chunks: Vec<&str> = if quoted {
            vec![part]
        } else {
            part.split_whitespace().collect()
        };
        for chunk in chunks {
            let words: Vec<String> = tokens(chunk).into_iter().map(|t| t.text).take(24).collect();
            if !words.is_empty() {
                out.push(Term { words, open: false });
            }
        }
    }
    out.truncate(MAX_TERMS);
    let ends_open = typed.chars().last().is_some_and(char::is_alphanumeric);
    if let Some(last) = out.last_mut().filter(|_| ends_open) {
        last.open = last.words.last().is_some_and(|w| w.chars().count() >= 3);
    }
    out
}

fn match_query(terms: &[Term]) -> String {
    let each: Vec<String> = terms
        .iter()
        // Only letters and digits get here, so nothing can end the quotes.
        .map(|t| format!("\"{}\"{}", t.words.join(" "), if t.open { "*" } else { "" }))
        .collect();
    each.join(" AND ")
}

/// Where the terms are in a passage, as runs of tokens, with which term.
fn found(tokens: &[Token], terms: &[Term]) -> Vec<(usize, usize, usize)> {
    let mut out = Vec::new();
    for at in 0..tokens.len() {
        for (which, term) in terms.iter().enumerate() {
            let end = at + term.words.len();
            if end > tokens.len() {
                continue;
            }
            let last = term.words.len() - 1;
            let same = term.words.iter().enumerate().all(|(i, word)| {
                let here = &tokens[at + i].text;
                here == word || (term.open && i == last && here.starts_with(word.as_str()))
            });
            if same {
                out.push((at, end, which));
            }
        }
    }
    out
}

const BEFORE: usize = 70;
const AFTER: usize = 130;

#[derive(Debug, PartialEq)]
struct Quote {
    text: String,
    /// Where the words are in `text`: start and length, in UTF-16 units.
    marks: Vec<(usize, usize)>,
    /// Where the first of them is in the passage, in UTF-16 units.
    at: usize,
}

const fn floor(text: &str, mut at: usize) -> usize {
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

/// The part of a passage with the most of what was asked for.
fn quote(body: &str, terms: &[Term]) -> Option<Quote> {
    let tokens = tokens(body);
    let hits = found(&tokens, terms);
    let mut best: Option<(usize, usize)> = None;
    for (index, hit) in hits.iter().enumerate() {
        let from = tokens[hit.0].from;
        let mut seen: Vec<usize> = hits[index..]
            .iter()
            .take_while(|h| tokens[h.1 - 1].to <= from + AFTER)
            .map(|h| h.2)
            .collect();
        seen.sort_unstable();
        seen.dedup();
        let kinds = seen.len();
        if best.is_none_or(|(most, _)| kinds > most) {
            best = Some((kinds, index));
        }
    }
    let (_, first) = best?;
    let anchor = tokens[hits[first].0].from;
    let anchor_end = tokens[hits[first].1 - 1].to;
    // Whole words at both ends.
    let mut start = floor(body, anchor.saturating_sub(BEFORE));
    if start > 0 {
        start = body[start..anchor]
            .find(char::is_whitespace)
            .map_or(anchor, |space| start + space + 1);
        start = (start..=anchor)
            .find(|at| body.is_char_boundary(*at))
            .unwrap_or(anchor);
    }
    let mut end = floor(body, (anchor + AFTER).max(anchor_end).min(body.len()));
    if end < body.len() {
        end = body[anchor_end..end]
            .rfind(char::is_whitespace)
            .map_or(end, |space| anchor_end + space);
    }
    let units = |from: usize, to: usize| body[from..to].encode_utf16().count();
    let lead = usize::from(start > 0);
    let mut marks: Vec<(usize, usize)> = Vec::new();
    for hit in &hits[first..] {
        let (from, to) = (tokens[hit.0].from, tokens[hit.1 - 1].to);
        if to > end {
            break;
        }
        let mark = (lead + units(start, from), units(from, to));
        // Two terms can lie on the same words.
        if marks.last().is_none_or(|(at, len)| mark.0 >= at + len) {
            marks.push(mark);
        }
    }
    let shown: String = body[start..end]
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .collect();
    Some(Quote {
        text: format!(
            "{}{shown}{}",
            if start > 0 { "…" } else { "" },
            if end < body.len() { "…" } else { "" }
        ),
        marks,
        at: units(0, anchor),
    })
}

// ---------------------------------------------------------------- passages

/// Cuts a text into passages of about a page, at the end of a sentence
/// where there is one: byte ranges.
fn passages(text: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut start = 0;
    while text.len() - start > PASSAGE * 4 / 3 {
        let middle = floor(text, start + PASSAGE * 2 / 3);
        let end = floor(text, start + PASSAGE * 4 / 3);
        let near = &text[middle..end];
        let cut = near
            .rmatch_indices(['.', '!', '?', '”', '"', '\n', '。'])
            .map(|(at, found)| middle + at + found.len())
            .find(|at| {
                text[*at..]
                    .chars()
                    .next()
                    .is_none_or(|c| c.is_whitespace() || stands_alone(c))
            })
            .or_else(|| near.rfind(char::is_whitespace).map(|at| middle + at))
            .unwrap_or(end);
        out.push((start, cut));
        start = cut;
    }
    if !text[start..].trim().is_empty() {
        out.push((start, text.len()));
    }
    out
}

fn pack(text: &str) -> Vec<u8> {
    use std::io::Write;
    let mut packer = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::new(6));
    // Writing to memory does not fail.
    let _ = packer.write_all(text.as_bytes());
    packer.finish().unwrap_or_default()
}

fn unpack(body: &[u8]) -> Option<String> {
    let mut text = String::new();
    flate2::read::DeflateDecoder::new(body)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

/// What each section is called: the chapter that begins in it, or the one
/// still going on.
fn titles(text: &BookText, chapters: &[(String, String)]) -> Vec<Option<String>> {
    let mut begins: HashMap<usize, (&str, &str)> = HashMap::new();
    for (title, href) in chapters {
        if let Some(at) = text.section(href) {
            let first = begins.entry(at).or_insert((title, title));
            first.1 = title;
        }
    }
    let mut now: Option<&str> = None;
    (0..text.sections.len())
        .map(|at| match begins.get(&at) {
            Some((first, last)) => {
                now = Some(last);
                Some(first.to_string())
            }
            None => now.map(str::to_string),
        })
        .collect()
}

async fn forget(words: &SqlitePool, edition: &str) -> sqlx::Result<()> {
    let Some(book): Option<i64> = sqlx::query_scalar("SELECT id FROM book WHERE edition_id = ?")
        .bind(edition)
        .fetch_optional(words)
        .await?
    else {
        return Ok(());
    };
    let mut tx = words.begin_with("BEGIN IMMEDIATE").await?;
    for sql in [
        "DELETE FROM words WHERE rowid IN (SELECT id FROM passage WHERE book = ?)",
        "DELETE FROM passage WHERE book = ?",
        "DELETE FROM section WHERE book = ?",
        "DELETE FROM book WHERE id = ?",
    ] {
        sqlx::query(sql).bind(book).execute(&mut *tx).await?;
    }
    tx.commit().await
}

async fn take_in(
    words: &SqlitePool,
    edition: &str,
    key: &str,
    text: Option<BookText>,
    chapters: &[(String, String)],
) -> sqlx::Result<()> {
    forget(words, edition).await?;
    let text = text.unwrap_or_default();
    let mut tx = words.begin_with("BEGIN IMMEDIATE").await?;
    let book = sqlx::query("INSERT INTO book (edition_id, key, units) VALUES (?, ?, ?)")
        .bind(edition)
        .bind(key)
        .bind(text.units() as i64)
        .execute(&mut *tx)
        .await?
        .last_insert_rowid();
    let mut before = 0;
    for (index, (section, title)) in text
        .sections
        .iter()
        .zip(titles(&text, chapters))
        .enumerate()
    {
        sqlx::query("INSERT INTO section (book, idx, href, title, before) VALUES (?, ?, ?, ?, ?)")
            .bind(book)
            .bind(index as i64)
            .bind(&section.href)
            .bind(title)
            .bind(before)
            .execute(&mut *tx)
            .await?;
        before += section.units as i64;
        let mut start = 0;
        for (from, to) in passages(&section.text) {
            let body = &section.text[from..to];
            let id =
                sqlx::query("INSERT INTO passage (book, section, start, body) VALUES (?, ?, ?, ?)")
                    .bind(book)
                    .bind(index as i64)
                    .bind(start)
                    .bind(pack(body))
                    .execute(&mut *tx)
                    .await?
                    .last_insert_rowid();
            let plain: Vec<String> = tokens(body).into_iter().map(|t| t.text).collect();
            sqlx::query("INSERT INTO words (rowid, body) VALUES (?, ?)")
                .bind(id)
                .bind(plain.join(" "))
                .execute(&mut *tx)
                .await?;
            start += body.encode_utf16().count() as i64;
        }
    }
    tx.commit().await
}

// ------------------------------------------------------- keeping up to date

/// Which editions are searched. The PDF of a book that is there as an EPUB
/// too says the same words less well.
const SEARCHED: &str = "SELECT e.id FROM edition e
     WHERE e.missing_since IS NULL AND (e.made_size IS NULL OR e.kind = 'epub')
       AND (e.kind = 'epub' OR (e.kind = 'pdf' AND NOT EXISTS (
            SELECT 1 FROM edition o WHERE o.work_id = e.work_id AND o.kind = 'epub'
                                      AND o.missing_since IS NULL)))
     ORDER BY e.id";

/// Between the key of a book that could not be read and when that was.
const TRIED: &str = " tried ";
const TRY_AGAIN_MS: i64 = 3_600_000;

/// Whether a book needs no reading, by the key it is written down with.
fn settled(had: &str, key: &str, now: i64) -> bool {
    let Some(rest) = had.strip_prefix(key) else {
        return false;
    };
    rest.is_empty()
        || rest
            .strip_prefix(TRIED)
            .and_then(|at| at.parse::<i64>().ok())
            .is_some_and(|at| (0..TRY_AGAIN_MS).contains(&(now - at)))
}

/// Brings the index up to date with the library. Returns how many books
/// were read.
pub async fn catch_up(state: &AppState) -> anyhow::Result<usize> {
    let words = words(state).await?;
    let wanted: Vec<String> = sqlx::query_scalar(SEARCHED).fetch_all(&state.db).await?;
    let mut have: HashMap<String, String> =
        sqlx::query_as::<_, (String, String)>("SELECT edition_id, key FROM book")
            .fetch_all(words)
            .await?
            .into_iter()
            .collect();
    let mut read = 0;
    for edition in wanted {
        let had = have.remove(&edition);
        let Some(source) = booktext::source(state, &edition).await? else {
            forget(words, &edition).await?;
            continue;
        };
        let key = source.key().to_string();
        if had.is_some_and(|had| settled(&had, &key, now_ms())) {
            continue;
        }
        // A book that cannot be read is written down without a word, and
        // tried again after a while: its disk may have been away.
        let read_it = tokio::task::spawn_blocking(move || source.read())
            .await
            .map_err(anyhow::Error::from)
            .flatten();
        let (key, text) = match read_it {
            Ok(text) => (key, Some(text)),
            Err(e) => {
                tracing::debug!(edition, "not searchable: {e:#}");
                (format!("{key}{TRIED}{}", now_ms()), None)
            }
        };
        let chapters: Vec<(String, String)> = sqlx::query_as(
            "SELECT title, href FROM chapter WHERE edition_id = ? AND href IS NOT NULL ORDER BY idx",
        )
        .bind(&edition)
        .fetch_all(&state.db)
        .await?;
        take_in(words, &edition, &key, text, &chapters).await?;
        read += 1;
        // The rest of the server comes first.
        tokio::task::yield_now().await;
    }
    for gone in have.keys() {
        forget(words, gone).await?;
    }
    Ok(read)
}

pub async fn background_loop(state: AppState) {
    // Let the first scan and the first visitors go ahead.
    tokio::time::sleep(Duration::from_secs(5)).await;
    let mut events = state.events.subscribe();
    loop {
        match catch_up(&state).await {
            Ok(0) => {}
            Ok(read) => tracing::info!("the words of {read} books were taken in for searching"),
            Err(e) => tracing::warn!("search inside books: {e:#}"),
        }
        // Until the library changes, and now and then all the same: pages of
        // a scan may have been read meanwhile.
        let _ = tokio::time::timeout(Duration::from_secs(1800), async {
            loop {
                match events.recv().await {
                    Ok(Event::Library { .. })
                    | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => break,
                    Err(_) => std::future::pending().await,
                    Ok(_) => {}
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        })
        .await;
    }
}

// --------------------------------------------------------------- searching

#[derive(Deserialize)]
struct InsideQuery {
    q: Option<String>,
    /// Only this book.
    work_id: Option<String>,
    /// How many books.
    limit: Option<usize>,
    /// How many places in each.
    each: Option<usize>,
}

#[derive(Serialize)]
struct Place {
    href: String,
    /// Characters into that chapter or page, in UTF-16 units.
    offset: i64,
    /// How far through the book, from 0 to 1.
    fraction: f64,
    /// The chapter's name.
    #[serde(skip_serializing_if = "Option::is_none")]
    chapter: Option<String>,
    text: String,
    marks: Vec<(usize, usize)>,
}

#[derive(Serialize)]
struct BookFound {
    work: WorkOut,
    edition_id: String,
    kind: String,
    /// Passages with the words, of which `places` are the best.
    count: usize,
    places: Vec<Place>,
}

#[derive(Serialize)]
struct InsideOut {
    results: Vec<BookFound>,
    /// There is more than is counted here.
    more: bool,
    /// Books whose words are not taken in yet.
    waiting: i64,
}

#[derive(sqlx::FromRow)]
struct PlaceRow {
    href: String,
    title: Option<String>,
    before: i64,
    start: i64,
    body: Vec<u8>,
    units: i64,
}

async fn inside(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(q): Query<InsideQuery>,
) -> ApiResult<Json<InsideOut>> {
    let words = words(&state).await.map_err(ApiError::from)?;
    let known: Vec<String> = sqlx::query_scalar("SELECT edition_id FROM book")
        .fetch_all(words)
        .await?;
    let known: std::collections::HashSet<String> = known.into_iter().collect();
    let waiting = sqlx::query_scalar::<_, String>(SEARCHED)
        .fetch_all(&state.db)
        .await?
        .iter()
        .filter(|id| !known.contains(*id))
        .count() as i64;
    let terms = terms(q.q.as_deref().unwrap_or_default());
    if terms.is_empty() {
        return Ok(Json(InsideOut {
            results: Vec::new(),
            more: false,
            waiting,
        }));
    }

    // The books that may answer: work, edition, kind.
    let editions: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id, work_id, kind FROM edition
         WHERE missing_since IS NULL AND kind IN ('epub', 'pdf') AND (?1 IS NULL OR work_id = ?1)",
    )
    .bind(&q.work_id)
    .fetch_all(&state.db)
    .await?;
    let editions: HashMap<String, (String, String)> = editions
        .into_iter()
        .map(|(id, work, kind)| (id, (work, kind)))
        .collect();
    let only: Option<String> = q
        .work_id
        .is_some()
        .then(|| serde_json::json!(editions.keys().collect::<Vec<_>>()).to_string());
    let hits: Vec<(i64, String, f64)> = sqlx::query_as(
        "SELECT p.id, b.edition_id, f.rank
         FROM (SELECT rowid AS id, rank FROM words WHERE words MATCH ?1
               AND (?2 IS NULL OR rowid IN (
                    SELECT id FROM passage WHERE book IN (
                        SELECT id FROM book WHERE edition_id IN (SELECT value FROM json_each(?2)))))
               ORDER BY rank LIMIT ?3) f
         JOIN passage p ON p.id = f.id JOIN book b ON b.id = p.book
         ORDER BY f.rank, p.id",
    )
    .bind(match_query(&terms))
    .bind(only)
    .bind(MOST_PASSAGES)
    .fetch_all(words)
    .await?;
    let mut more = hits.len() as i64 == MOST_PASSAGES;

    // By book, the best first, and of a book's files the EPUB.
    struct Group {
        work: String,
        edition: String,
        kind: String,
        passages: Vec<i64>,
    }
    let mut groups: Vec<Group> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for (passage, edition, _) in hits {
        let Some((work, kind)) = editions.get(&edition) else {
            continue;
        };
        let index = *at.entry(work.clone()).or_insert_with(|| {
            groups.push(Group {
                work: work.clone(),
                edition: edition.clone(),
                kind: kind.clone(),
                passages: Vec::new(),
            });
            groups.len() - 1
        });
        let group = &mut groups[index];
        if group.edition != edition {
            if group.kind == "epub" || kind != "epub" {
                continue;
            }
            group.edition = edition;
            group.kind = kind.clone();
            group.passages.clear();
        }
        group.passages.push(passage);
    }
    let limit = q.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    more |= groups.len() > limit;
    groups.truncate(limit);
    let ids: Vec<String> = groups.iter().map(|g| g.work.clone()).collect();
    let mut works: HashMap<String, WorkOut> = works_by_ids(&state, &ids)
        .await?
        .into_iter()
        .map(|w| (w.id.clone(), w))
        .collect();

    let each = q.each.unwrap_or(DEFAULT_EACH).clamp(1, MAX_EACH);
    let mut results = Vec::with_capacity(groups.len());
    for group in groups {
        let Some(work) = works.remove(&group.work) else {
            continue;
        };
        let count = group.passages.len();
        let mut chosen: Vec<i64> = group.passages.into_iter().take(each).collect();
        // In the order they come in the book.
        chosen.sort_unstable();
        let rows: Vec<PlaceRow> = sqlx::query_as(
            "SELECT s.href, s.title, s.before, p.start, p.body, b.units
             FROM passage p JOIN book b ON b.id = p.book
             JOIN section s ON s.book = p.book AND s.idx = p.section
             WHERE p.id IN (SELECT value FROM json_each(?)) ORDER BY p.id",
        )
        .bind(serde_json::json!(chosen).to_string())
        .fetch_all(words)
        .await?;
        let places: Vec<Place> = rows
            .into_iter()
            .filter_map(|row| {
                let quote = quote(&unpack(&row.body)?, &terms)?;
                let offset = row.start + quote.at as i64;
                Some(Place {
                    fraction: (row.before + offset) as f64 / row.units.max(1) as f64,
                    href: match booktext::page_number(&row.href) {
                        Some(_) => row.href,
                        None => epubnav::plain_href(&row.href),
                    },
                    offset,
                    chapter: row.title,
                    text: quote.text,
                    marks: quote.marks,
                })
            })
            .collect();
        if places.is_empty() {
            continue;
        }
        results.push(BookFound {
            work,
            edition_id: group.edition,
            kind: group.kind,
            count,
            places,
        });
    }
    Ok(Json(InsideOut {
        results,
        more,
        waiting,
    }))
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/search/inside", get(inside))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words_of(text: &str) -> Vec<String> {
        tokens(text).into_iter().map(|t| t.text).collect()
    }

    #[test]
    fn a_book_that_could_not_be_read_is_tried_again_later() {
        let (key, hour) = ("e1 abc 0", TRY_AGAIN_MS);
        assert!(settled("e1 abc 0", key, 5));
        assert!(!settled("e1 abd 0", key, 5));
        assert!(!settled("e1 abc 07", key, 5));
        assert!(settled("e1 abc 0 tried 1000", key, 2000));
        assert!(!settled("e1 abc 0 tried 1000", key, 1000 + hour));
        assert!(!settled("e1 abc 1 tried 1000", key, 2000));
    }

    #[test]
    fn words_are_compared_without_case_and_accents() {
        assert_eq!(words_of("Émile’s Café"), ["emile", "s", "cafe"]);
        assert_eq!(words_of("cafe\u{301} hy\u{ad}phen"), ["cafe", "hyphen"]);
        assert_eq!(words_of("吾輩は猫 42nd"), ["吾", "輩", "は", "猫", "42nd"]);
        assert_eq!(words_of(" -- "), Vec::<String>::new());
    }

    #[test]
    fn typed_text_becomes_terms() {
        let query = |typed: &str| match_query(&terms(typed));
        assert_eq!(query("white whale"), "\"white\" AND \"whale\"*");
        assert_eq!(query("white whale "), "\"white\" AND \"whale\"");
        assert_eq!(query("Moby-Dick or"), "\"moby dick\" AND \"or\"");
        assert_eq!(query("\"call me\" Ishmael"), "\"call me\" AND \"ishmael\"*");
        // Quotes still open, and nothing that could be query syntax.
        assert_eq!(query("\"call me"), "\"call\" AND \"me\"");
        assert_eq!(query("NEAR( x* ^ col:"), "\"near\" AND \"x\" AND \"col\"");
        assert!(terms("\" ' -").is_empty());
    }

    #[test]
    fn a_quote_shows_the_words_where_they_are_together() {
        let body = format!(
            "The whale was seen. {} Then a white\nwhale, a great “White Whale”, rose.",
            "Nothing at all happened that day. ".repeat(10)
        );
        let found = quote(&body, &terms("white whale ")).unwrap();
        assert!(found.text.starts_with('…'), "{}", found.text);
        assert!(found.text.ends_with("rose."), "{}", found.text);
        let units: Vec<u16> = found.text.encode_utf16().collect();
        let marked: Vec<String> = found
            .marks
            .iter()
            .map(|(at, len)| String::from_utf16(&units[*at..at + len]).unwrap())
            .collect();
        assert_eq!(marked, ["white", "whale", "White", "Whale"]);
        let whole: Vec<u16> = body.encode_utf16().collect();
        assert_eq!(
            String::from_utf16(&whole[found.at..found.at + 5]).unwrap(),
            "white"
        );
        assert_eq!(quote("nothing here", &terms("whale")), None);
        // A very long word in front must not cut a character in two.
        let long = format!("{}é whale", "é".repeat(100));
        assert_eq!(quote(&long, &terms("whale")).unwrap().text, "…whale");
    }

    #[test]
    fn passages_cover_the_text_and_end_with_sentences() {
        let text = "It was a dark night. The rain fell in torrents! ".repeat(200);
        let parts = passages(&text);
        assert!(parts.len() > 4);
        assert_eq!(parts[0].0, 0);
        for pair in parts.windows(2) {
            assert_eq!(pair[0].1, pair[1].0);
            assert!(text[..pair[0].1].ends_with(['.', '!']));
        }
        assert_eq!(parts.last().unwrap().1, text.len());
        // No place to cut at all.
        let solid = "é".repeat(4000);
        let parts = passages(&solid);
        assert!(parts.iter().all(|(a, b)| solid.get(*a..*b).is_some()));
        assert!(passages("  ").is_empty());
        assert_eq!(unpack(&pack(&text)).unwrap(), text);
    }
}

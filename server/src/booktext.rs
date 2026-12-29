//! The words of a book, as the reading apps count them, and the same place
//! in another file of the same book.
//!
//! A chapter's text is measured the way the aligner and both readers measure
//! it (`tools/align/align.py`, `BookText.swift`): white space, and the break
//! between two blocks, count as one character, and characters are UTF-16
//! units. An offset from any of them therefore means the same here.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    extract::{Path as UrlPath, Query, State},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::{
    auth::AuthUser,
    epubnav,
    error::{ApiError, ApiResult},
    scanner::extract,
    AppState,
};

/// A chapter's file of an EPUB, or a page of a PDF (`page=12`).
#[derive(Debug, Clone, PartialEq)]
pub struct Section {
    pub href: String,
    pub text: String,
    /// In UTF-16 units.
    pub units: usize,
}

impl Section {
    fn new(href: String, text: String) -> Self {
        let units = text.encode_utf16().count();
        Self { href, text, units }
    }

    /// The byte where a character counted in UTF-16 units begins.
    pub fn byte_at(&self, offset: usize) -> usize {
        let mut units = 0;
        for (at, c) in self.text.char_indices() {
            if units >= offset {
                return at;
            }
            units += c.len_utf16();
        }
        self.text.len()
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct BookText {
    pub sections: Vec<Section>,
}

/// A place in a book: a section, and how many characters into it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Spot {
    pub section: usize,
    pub offset: usize,
}

impl BookText {
    pub fn units(&self) -> usize {
        self.sections.iter().map(|s| s.units).sum()
    }

    pub fn section(&self, href: &str) -> Option<usize> {
        if let Some(page) = page_number(href) {
            return self
                .sections
                .iter()
                .position(|s| page_number(&s.href) == Some(page));
        }
        let wanted = epubnav::plain_href(href);
        self.sections
            .iter()
            .position(|s| epubnav::plain_href(&s.href) == wanted)
    }

    /// How far through the whole text a place is, from 0 to 1.
    pub fn fraction(&self, spot: Spot) -> f64 {
        let before: usize = self.sections[..spot.section.min(self.sections.len())]
            .iter()
            .map(|s| s.units)
            .sum();
        let all = self.units();
        if all == 0 {
            return 0.0;
        }
        ((before + spot.offset) as f64 / all as f64).clamp(0.0, 1.0)
    }

    pub fn spot_at(&self, fraction: f64) -> Spot {
        let mut left = (fraction.clamp(0.0, 1.0) * self.units() as f64) as usize;
        for (section, s) in self.sections.iter().enumerate() {
            if left < s.units {
                return Spot {
                    section,
                    offset: left,
                };
            }
            left -= s.units;
        }
        Spot {
            section: self.sections.len().saturating_sub(1),
            offset: self.sections.last().map_or(0, |s| s.units),
        }
    }

    /// The text from one place up to another.
    pub fn between(&self, from: Spot, to: Spot) -> String {
        let mut out = String::new();
        for (index, section) in self.sections.iter().enumerate() {
            if index < from.section || index > to.section {
                continue;
            }
            let start = if index == from.section {
                section.byte_at(from.offset)
            } else {
                0
            };
            let end = if index == to.section {
                section.byte_at(to.offset)
            } else {
                section.text.len()
            };
            if start < end {
                if !out.is_empty() {
                    out.push('\n');
                }
                out.push_str(&section.text[start..end]);
            }
        }
        out
    }
}

/// The page a PDF place names: `page=12`, or anything ending in `#page=12`.
pub fn page_number(href: &str) -> Option<usize> {
    let name = href.rsplit('#').next().unwrap_or(href);
    name.strip_prefix("page=")?.parse().ok().filter(|n| *n > 0)
}

// ------------------------------------------------------------ out of markup

const SKIPPED: [&str; 6] = ["script", "style", "head", "title", "rt", "rp"];
const BLOCKS: [&str; 19] = [
    "p",
    "div",
    "br",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "tr",
    "blockquote",
    "section",
    "article",
    "td",
    "th",
    "dt",
    "dd",
    "figcaption",
];

fn entity(name: &str) -> Option<char> {
    if let Some(digits) = name.strip_prefix('#') {
        let code = match digits.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => digits.parse().ok()?,
        };
        return char::from_u32(code);
    }
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => '\u{a0}',
        "mdash" => '—',
        "ndash" => '–',
        "rsquo" => '’',
        "lsquo" => '‘',
        "rdquo" => '”',
        "ldquo" => '“',
        "hellip" => '…',
        "shy" => '\u{ad}',
        _ => return None,
    })
}

/// The readable text of one chapter's markup: a space between words and a
/// line break between blocks.
pub fn plain_text(markup: &str) -> String {
    struct Out {
        text: String,
        gap: bool,
        parted: bool,
    }
    impl Out {
        fn add(&mut self, c: char) {
            // The same six as the other readers: a non-breaking space is a character.
            if matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0b' | '\x0c') {
                self.gap = true;
                return;
            }
            if self.gap && !self.text.is_empty() {
                self.text.push(if self.parted { '\n' } else { ' ' });
            }
            self.gap = false;
            self.parted = false;
            self.text.push(c);
        }
    }
    let mut out = Out {
        text: String::with_capacity(markup.len() / 2),
        gap: false,
        parted: false,
    };
    let mut skipping: Option<String> = None;
    let mut rest = markup.trim_start_matches('\u{feff}');
    while let Some(c) = rest.chars().next() {
        if c != '<' {
            if skipping.is_some() {
                rest = &rest[c.len_utf8()..];
                continue;
            }
            if c == '&' {
                // Bytes, not characters, are looked over: the end is ASCII.
                let end = rest.bytes().take(12).position(|b| b == b';');
                if let Some(end) = end {
                    out.add(entity(&rest[1..end]).unwrap_or('?'));
                    rest = &rest[end + 1..];
                    continue;
                }
            }
            out.add(c);
            rest = &rest[c.len_utf8()..];
            continue;
        }
        if let Some(comment) = rest.strip_prefix("<!--") {
            rest = comment.find("-->").map_or("", |at| &comment[at + 3..]);
            continue;
        }
        if let Some(data) = rest.strip_prefix("<![CDATA[") {
            let (inside, after) = data.split_once("]]>").unwrap_or((data, ""));
            if skipping.is_none() {
                inside.chars().for_each(|c| out.add(c));
            }
            rest = after;
            continue;
        }
        // To the end of the tag, over any ">" inside quotes.
        let mut quote = None;
        let end = rest.bytes().skip(1).position(|b| match quote {
            Some(q) => {
                if b == q {
                    quote = None;
                }
                false
            }
            None if b == b'"' || b == b'\'' => {
                quote = Some(b);
                false
            }
            None => b == b'>',
        });
        let (inside, after) = match end {
            Some(end) => (&rest[1..=end], &rest[end + 2..]),
            None => (&rest[1..], ""),
        };
        rest = after;
        let closing = inside.starts_with('/');
        let closed = inside.ends_with('/');
        let name = inside
            .trim_start_matches('/')
            .split(|c: char| c <= ' ' || c == '/')
            .next()
            .unwrap_or_default()
            .to_lowercase();
        if let Some(skip) = &skipping {
            if closing && name == *skip {
                skipping = None;
            }
        } else if SKIPPED.contains(&name.as_str()) {
            if !closing && !closed {
                skipping = Some(name);
            }
        } else if BLOCKS.contains(&name.as_str()) {
            out.gap = true;
            out.parted = true;
        }
    }
    out.text
}

// ---------------------------------------------------------------- the files

fn read_epub(path: &Path) -> anyhow::Result<BookText> {
    let mut sections = Vec::new();
    for item in epubnav::spine(path)? {
        // One chapter that cannot be read does not lose the others.
        let markup = epubnav::read_item(path, &item).unwrap_or_default();
        sections.push(Section::new(item.href, plain_text(&markup)));
    }
    Ok(BookText { sections })
}

fn from_pages(pages: impl IntoIterator<Item = (usize, String)>) -> BookText {
    let sections = pages
        .into_iter()
        .map(|(page, text)| {
            let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
            Section::new(format!("page={page}"), text)
        })
        .collect();
    BookText { sections }
}

/// The last few books read, so that turning to one again costs nothing.
#[derive(Default)]
pub struct Shelf {
    books: Mutex<Vec<(String, Arc<BookText>)>>,
    /// Held while a file is read, so that nobody reads the same one again
    /// meanwhile.
    reading: tokio::sync::Mutex<()>,
    /// Files that turned out to have no text, and until when files that
    /// could not be read are left alone when nobody asks for them.
    blank: Mutex<Vec<(String, Option<Instant>)>>,
    /// Books being made ready.
    warming: Mutex<HashSet<String>>,
}

impl Shelf {
    fn take(&self, key: &str) -> Option<Arc<BookText>> {
        let mut books = self.books.lock().unwrap_or_else(|e| e.into_inner());
        let at = books.iter().position(|(k, _)| k == key)?;
        let found = books.remove(at);
        let text = found.1.clone();
        books.push(found);
        Some(text)
    }

    /// Whether this file is known to have no text.
    fn is_blank(&self, key: &str) -> bool {
        let blank = self.blank.lock().unwrap_or_else(|e| e.into_inner());
        blank.iter().any(|(k, until)| k == key && until.is_none())
    }

    fn is_broken(&self, key: &str) -> bool {
        let blank = self.blank.lock().unwrap_or_else(|e| e.into_inner());
        blank
            .iter()
            .any(|(k, until)| k == key && until.is_some_and(|until| until > Instant::now()))
    }

    fn note(&self, key: String, until: Option<Instant>) {
        let mut blank = self.blank.lock().unwrap_or_else(|e| e.into_inner());
        blank.retain(|(k, _)| *k != key);
        blank.push((key, until));
        if blank.len() > 200 {
            blank.remove(0);
        }
    }
}

const KEPT: usize = 6;

/// Where the text of an edition comes from.
pub struct Source {
    /// Another file, or pages read since, make another key.
    key: String,
    path: PathBuf,
    epub: bool,
    /// The pages that are pictures, as the aligner read them.
    scan: Option<String>,
    pdfium: Option<PathBuf>,
}

impl Source {
    pub fn key(&self) -> &str {
        &self.key
    }

    /// Reads the file. Slow: not for an async task.
    pub fn read(self) -> anyhow::Result<BookText> {
        if self.epub {
            return read_epub(&self.path);
        }
        let mut text = from_pages(
            extract::pdf_text(&self.path, self.pdfium.as_deref())?
                .into_iter()
                .enumerate()
                .map(|(i, t)| (i + 1, t)),
        );
        if let Some(pages) = self.scan {
            #[derive(Deserialize)]
            struct Page {
                page: usize,
                lines: Vec<(String, f64, f64, f64, f64)>,
            }
            let read = from_pages(serde_json::from_str::<Vec<Page>>(&pages)?.into_iter().map(
                |p| {
                    let lines: Vec<String> = p.lines.into_iter().map(|l| l.0).collect();
                    (p.page, lines.join("\n"))
                },
            ));
            if text.sections.is_empty() {
                text = read;
            } else {
                for page in read.sections {
                    match text.section(&page.href) {
                        Some(at) => text.sections[at] = page,
                        None => text.sections.push(page),
                    }
                }
            }
        }
        Ok(text)
    }
}

/// `None` for an edition that is gone or has no text (an audiobook, a comic).
pub async fn source(state: &AppState, edition_id: &str) -> sqlx::Result<Option<Source>> {
    let row: Option<(String, String, Option<String>, Option<i64>)> = sqlx::query_as(
        "SELECT kind, path, file_hash, made_size FROM edition
         WHERE id = ? AND missing_since IS NULL",
    )
    .bind(edition_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((kind, path, hash, made)) = row else {
        return Ok(None);
    };
    // A PDF that was made is a comic.
    if (made.is_some() && kind == "pdf") || (kind != "epub" && kind != "pdf") {
        return Ok(None);
    }
    let scan: Option<(String, i64)> = sqlx::query_as(
        "SELECT pages, updated_at FROM page_text WHERE edition_id = ? AND state = 'done'",
    )
    .bind(edition_id)
    .fetch_optional(&state.db)
    .await?;
    let hash = hash.unwrap_or_default();
    let file = PathBuf::from(&path);
    let path = match crate::convert::file_of(state, file.clone(), hash.clone()).await {
        Ok(path) => path,
        Err(e) => {
            tracing::warn!("{e:#}");
            file
        }
    };
    Ok(Some(Source {
        key: format!(
            "{edition_id} {} {}",
            hash,
            scan.as_ref().map_or(0, |(_, at)| *at)
        ),
        path,
        epub: kind == "epub",
        scan: scan.map(|(pages, _)| pages),
        pdfium: state.config.pdfium_lib_path.clone(),
    }))
}

/// The text of an edition, or `None` for one that has none (an audiobook, a
/// comic, a scan nobody has read yet).
pub async fn load(state: &AppState, edition_id: &str) -> anyhow::Result<Option<Arc<BookText>>> {
    let Some(source) = source(state, edition_id).await? else {
        return Ok(None);
    };
    let key = source.key.clone();
    if let Some(text) = state.texts.take(&key) {
        return Ok(Some(text));
    }
    if state.texts.is_blank(&key) {
        return Ok(None);
    }
    let _reading = state.texts.reading.lock().await;
    if let Some(text) = state.texts.take(&key) {
        return Ok(Some(text));
    }
    if state.texts.is_blank(&key) {
        return Ok(None);
    }
    let read = tokio::task::spawn_blocking(move || source.read())
        .await
        .map_err(anyhow::Error::from)
        .flatten();
    let text = match read {
        Ok(text) => text,
        Err(e) => {
            let until = Instant::now() + Duration::from_secs(600);
            state.texts.note(key, Some(until));
            return Err(e);
        }
    };
    if text.units() == 0 {
        state.texts.note(key, None);
        return Ok(None);
    }
    let text = Arc::new(text);
    let mut shelf = state.texts.books.lock().unwrap_or_else(|e| e.into_inner());
    shelf.push((key, text.clone()));
    if shelf.len() > KEPT {
        shelf.remove(0);
    }
    Ok(Some(text))
}

/// While a book that is there as an EPUB and as a PDF is being read, have the
/// text of both at hand: changing from one to the other then waits for nothing.
pub fn warm(state: &AppState, editions: Vec<String>) {
    if editions.is_empty() {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        for edition in editions {
            let twins: Vec<String> = sqlx::query_scalar(
                "SELECT id FROM edition WHERE missing_since IS NULL AND kind IN ('epub', 'pdf')
                 AND work_id = (SELECT work_id FROM edition WHERE id = ?)",
            )
            .bind(&edition)
            .fetch_all(&state.db)
            .await
            .unwrap_or_default();
            if !(2..=KEPT - 1).contains(&twins.len()) || !twins.contains(&edition) {
                continue;
            }
            let warming = || {
                state
                    .texts
                    .warming
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
            };
            // The page before asked for the same.
            if !warming().insert(edition.clone()) {
                continue;
            }
            for twin in twins {
                match source(&state, &twin).await {
                    Ok(Some(source)) if !state.texts.is_broken(source.key()) => {}
                    _ => continue,
                }
                if let Err(e) = load(&state, &twin).await {
                    tracing::debug!(edition = twin, "text not read: {e:#}");
                }
            }
            warming().remove(&edition);
        }
    });
}

// ------------------------------------------------- the same words elsewhere

struct Word {
    /// A hash of its letters, in lower case.
    id: u64,
    at: Spot,
}

fn words(book: &BookText) -> Vec<Word> {
    use std::hash::{Hash, Hasher};
    let mut out = Vec::new();
    for (section, each) in book.sections.iter().enumerate() {
        let mut offset = 0;
        let mut start = 0;
        let mut word = String::new();
        let mut end = |word: &mut String, start: usize| {
            if !word.is_empty() {
                let mut hasher = std::collections::hash_map::DefaultHasher::new();
                word.hash(&mut hasher);
                out.push(Word {
                    id: hasher.finish(),
                    at: Spot {
                        section,
                        offset: start,
                    },
                });
                word.clear();
            }
        };
        for c in each.text.chars() {
            if c.is_alphanumeric() {
                if word.is_empty() {
                    start = offset;
                }
                word.extend(c.to_lowercase());
            } else if !matches!(c, '\'' | '’' | '\u{ad}') {
                // Apostrophes come in two shapes and soft hyphens not at all.
                end(&mut word, start);
            }
            offset += c.len_utf16();
        }
        end(&mut word, start);
    }
    out
}

/// Words looked at together, and how many in a row must agree.
const WINDOW: usize = 60;
const RUN: usize = 4;
/// How far on, in windows, to look for words both files have.
const WINDOWS: usize = 12;

/// Two files of the same book, to find places of the one in the other.
pub struct Both<'a> {
    pub from: &'a BookText,
    pub to: &'a BookText,
    source: Vec<Word>,
    target: Vec<Word>,
}

impl<'a> Both<'a> {
    pub fn new(from: &'a BookText, to: &'a BookText) -> Self {
        Self {
            from,
            to,
            source: words(from),
            target: words(to),
        }
    }

    /// Where the words at `spot` are in the other file. `None` when it does
    /// not have them, or not clearly.
    pub fn find(&self, spot: Spot) -> Option<Spot> {
        find(self.from, spot, &self.source, &self.target)
    }
}

/// The same for a single place.
pub fn same_words(from: &BookText, spot: Spot, to: &BookText) -> Option<Spot> {
    Both::new(from, to).find(spot)
}

fn find(from: &BookText, spot: Spot, source: &[Word], target: &[Word]) -> Option<Spot> {
    if source.len() < RUN || target.len() < RUN {
        return None;
    }
    let here = source
        .partition_point(|w| w.at < spot)
        .min(source.len() - 1);
    let expected = from.fraction(spot) * target.len() as f64;
    // This page first, then the ones after it, then the ones before.
    let starts = (0..WINDOWS)
        .map(|n| here + n * WINDOW)
        .filter(|at| *at + RUN <= source.len())
        .chain((1..WINDOWS).filter_map(|n| here.checked_sub(n * WINDOW)));
    for start in starts {
        let window = &source[start..(start + WINDOW).min(source.len())];
        let mut runs: std::collections::HashMap<Vec<u64>, usize> = Default::default();
        for (at, run) in window.windows(RUN).enumerate() {
            runs.entry(run.iter().map(|w| w.id).collect()).or_insert(at);
        }
        // Each run found says where the window would begin; true ones agree.
        let mut votes: std::collections::BTreeMap<i64, usize> = Default::default();
        let mut ids: Vec<u64> = Vec::with_capacity(RUN);
        for (at, run) in target.windows(RUN).enumerate() {
            ids.clear();
            ids.extend(run.iter().map(|w| w.id));
            if let Some(inside) = runs.get(&ids) {
                *votes.entry(at as i64 - *inside as i64).or_default() += 1;
            }
        }
        // A word split over a line shifts the rest a little: near votes count together.
        let near = |at: i64| -> usize { votes.range(at - 6..=at + 6).map(|(_, n)| n).sum() };
        let enough = (window.len().saturating_sub(RUN) / 4).max(2);
        let best = votes
            .keys()
            .map(|at| (*at, near(*at)))
            .filter(|(_, n)| *n >= enough)
            .max_by(|a, b| {
                let off = |at: i64| (at as f64 - expected).abs();
                a.1.cmp(&b.1).then(off(b.0).total_cmp(&off(a.0)))
            });
        if let Some((at, _)) = best {
            // Of the runs that agree, the first says best where the window begins:
            // a page may end inside it, and what is printed at its head comes between.
            let mut first = (usize::MAX, at);
            for (there, run) in target.windows(RUN).enumerate() {
                ids.clear();
                ids.extend(run.iter().map(|w| w.id));
                if let Some(inside) = runs.get(&ids) {
                    let begins = there as i64 - *inside as i64;
                    if (begins - at).abs() <= 6 && *inside < first.0 {
                        first = (*inside, begins);
                    }
                }
            }
            let exact = first.1;
            // Back from the window that was found to the words asked for.
            let wanted = exact - (start as i64 - here as i64);
            let index = wanted.clamp(0, target.len() as i64 - 1) as usize;
            return Some(target[index].at);
        }
    }
    None
}

#[derive(Deserialize)]
struct PlaceQuery {
    /// The edition the place is in.
    from: String,
    href: Option<String>,
    /// Characters into the chapter; or how far through it, from 0 to 1.
    offset: Option<usize>,
    progression: Option<f64>,
    /// How far through the whole book, when nothing better is known.
    percent: Option<f64>,
}

#[derive(Serialize)]
struct PlaceOut {
    href: String,
    offset: usize,
    progression: f64,
    percent: f64,
    /// The very words were found; otherwise this is as far through the book.
    exact: bool,
}

/// `GET /api/editions/{id}/place`: where a place in another edition of the
/// same title is in this one.
async fn place(
    State(state): State<AppState>,
    _user: AuthUser,
    UrlPath(id): UrlPath<String>,
    Query(asked): Query<PlaceQuery>,
) -> ApiResult<Json<PlaceOut>> {
    let same: Option<(i64,)> = sqlx::query_as(
        "SELECT 1 FROM edition a JOIN edition b ON a.work_id = b.work_id
         WHERE a.id = ? AND b.id = ?",
    )
    .bind(&id)
    .bind(&asked.from)
    .fetch_optional(&state.db)
    .await?;
    if same.is_none() {
        return Err(ApiError::NotFound);
    }
    let (from, to) = (load(&state, &asked.from).await?, load(&state, &id).await?);
    let to = to.ok_or(ApiError::NotFound)?;
    let out = tokio::task::spawn_blocking(move || {
        let spot = from.as_ref().map(|from| {
            let section = asked.href.as_deref().and_then(|href| from.section(href));
            match section {
                Some(section) => {
                    let units = from.sections[section].units;
                    let offset = asked.offset.unwrap_or_else(|| {
                        (asked.progression.unwrap_or(0.0).clamp(0.0, 1.0) * units as f64) as usize
                    });
                    Spot {
                        section,
                        offset: offset.min(units),
                    }
                }
                None => from.spot_at(asked.percent.unwrap_or(0.0)),
            }
        });
        let found = from
            .as_ref()
            .zip(spot)
            .and_then(|(from, spot)| same_words(from, spot, &to));
        let there = found.unwrap_or_else(|| {
            to.spot_at(match (&from, spot) {
                (Some(from), Some(spot)) => from.fraction(spot),
                _ => asked.percent.unwrap_or(0.0),
            })
        });
        let section = &to.sections[there.section];
        PlaceOut {
            href: section.href.clone(),
            offset: there.offset,
            progression: if section.units == 0 {
                0.0
            } else {
                there.offset as f64 / section.units as f64
            },
            percent: to.fraction(there),
            exact: found.is_some(),
        }
    })
    .await
    .map_err(anyhow::Error::from)?;
    Ok(Json(out))
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/editions/{id}/place", get(place))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_measured_as_the_apps_measure_it() {
        let text = plain_text(
            "\u{feff}<html><head><title>No</title><style>p{}</style></head><body>\
             <h1>One</h1>\n<p class=\"a>b\">Two  <b>three</b>&nbsp;four&#8217;s &amp; five</p>\
             <!-- not this --><p>Six<br/>seven</p><script>x<y</script></body></html>",
        );
        assert_eq!(text, "One\nTwo three\u{a0}four’s & five\nSix\nseven");
        assert_eq!(plain_text("a & b, and so on &c; d"), "a & b, and so on ? d");
        assert_eq!(plain_text("<p>unfinished"), "unfinished");
        assert_eq!(plain_text("text <unfinished"), "text");
        assert_eq!(plain_text("é&éé;x"), "é?x");
    }

    fn book(chapters: &[String]) -> BookText {
        BookText {
            sections: chapters
                .iter()
                .enumerate()
                .map(|(i, t)| Section::new(format!("c{i}.xhtml"), t.clone()))
                .collect(),
        }
    }

    /// Words that do not repeat, with a phrase that does now and then.
    fn prose(from: usize, count: usize) -> String {
        (from..from + count)
            .map(|n| {
                if n % 50 == 0 {
                    "and so it goes on".to_string()
                } else {
                    format!("word{}x{}", n % 977, n / 7)
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn a_place_is_found_by_its_words() {
        let epub = book(&[prose(0, 3000), prose(3000, 3000)]);
        // The same book in pages, with a title page and a running head.
        let all: Vec<String> = prose(0, 6000).split(' ').map(String::from).collect();
        let mut pages = vec![(1, "A title page of its own".to_string())];
        for (n, page) in all.chunks(300).enumerate() {
            pages.push((
                n + 2,
                format!("The Running Head {} {}", n + 2, page.join(" ")),
            ));
        }
        let pdf = from_pages(pages);
        for (section, words_in) in [(0, 10), (0, 1777), (1, 0), (1, 2500)] {
            let text = &epub.sections[section].text;
            let at: usize = text.split(' ').take(words_in).map(|w| w.len() + 1).sum();
            let from = Spot {
                section,
                offset: at,
            };
            let there = same_words(&epub, from, &pdf).expect("found");
            let read = |b: &BookText, s: Spot| {
                let text = &b.sections[s.section].text[s.offset..];
                text.split(' ').take(3).collect::<Vec<_>>().join(" ")
            };
            assert_eq!(read(&epub, from), read(&pdf, there), "{section} {words_in}");
            let back = same_words(&pdf, there, &epub).expect("found again");
            assert_eq!(read(&epub, back), read(&epub, from));
        }
        // Another book altogether.
        let other = book(&[(0..3000).map(|n| format!("else{n} ")).collect::<String>()]);
        assert_eq!(
            same_words(
                &epub,
                Spot {
                    section: 0,
                    offset: 50
                },
                &other
            ),
            None
        );
    }

    #[test]
    fn places_and_fractions_agree() {
        let b = book(&["aaaa".into(), String::new(), "bbbbbb".into()]);
        assert_eq!(
            b.spot_at(0.5),
            Spot {
                section: 2,
                offset: 1
            }
        );
        assert_eq!(
            b.fraction(Spot {
                section: 2,
                offset: 1
            }),
            0.5
        );
        assert_eq!(
            b.spot_at(1.0),
            Spot {
                section: 2,
                offset: 6
            }
        );
        assert_eq!(
            b.between(
                Spot {
                    section: 0,
                    offset: 2
                },
                Spot {
                    section: 2,
                    offset: 3
                }
            ),
            "aa\nbbb"
        );
        assert_eq!(page_number("book.pdf#page=12"), Some(12));
        assert_eq!(page_number("page=0"), None);
    }
}

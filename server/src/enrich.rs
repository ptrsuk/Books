//! Optional lookup of missing descriptions and covers at Open Library.
//!
//! Off unless `METADATA_LOOKUP=openlibrary`. When on, the title and author
//! of each book that lacks a description or a cover are sent to
//! openlibrary.org, one book at a time. Nothing else leaves the server, and
//! what the files and sidecars say always wins: a lookup only fills blanks.

use std::{sync::OnceLock, time::Duration};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Notify;

use crate::{covers, db, now_ms, scanner::naming, AppState, Event};

/// How long to leave a book alone after Open Library had nothing for it.
const RETRY_AFTER_MS: i64 = 30 * 24 * 3600 * 1000;
/// How often to look for work when no scan asks for it.
const IDLE: Duration = Duration::from_secs(6 * 3600);
const MAX_JSON: usize = 2 * 1024 * 1024;
const MAX_COVER: usize = 15 * 1024 * 1024;
const MAX_DESCRIPTION: usize = 6000;

#[derive(Default)]
pub struct LookupState {
    http: OnceLock<reqwest::Client>,
    /// Wakes the background loop after a scan.
    pub trigger: Notify,
}

impl LookupState {
    fn http(&self) -> anyhow::Result<&reqwest::Client> {
        if let Some(client) = self.http.get() {
            return Ok(client);
        }
        // Covers are handed out through redirects, so those are followed.
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::limited(5))
            .user_agent(concat!("books-server/", env!("CARGO_PKG_VERSION")))
            .build()
            .context("building the HTTP client for metadata lookups")?;
        Ok(self.http.get_or_init(|| client))
    }
}

/// What one lookup did.
#[derive(Debug, Default, Clone, Serialize)]
pub struct Outcome {
    /// The Open Library work that was matched, such as `/works/OL102749W`.
    pub matched: Option<String>,
    /// A description was filled in.
    pub description: bool,
    /// A cover was filled in.
    pub cover: bool,
}

impl Outcome {
    fn changed(&self) -> bool {
        self.description || self.cover
    }
}

/// Fetch a body, refusing ones that are larger than `max`. `None` when the
/// server says there is no such thing; other failures are errors, so the
/// caller can try again later.
async fn fetch(state: &AppState, url: reqwest::Url, max: usize) -> anyhow::Result<Option<Vec<u8>>> {
    let mut response = state.lookup.http()?.get(url.clone()).send().await?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    anyhow::ensure!(
        response.status().is_success(),
        "{} answered {}",
        url.host_str().unwrap_or("the catalogue"),
        response.status()
    );
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        anyhow::ensure!(body.len() + chunk.len() <= max, "the answer is too large");
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}

#[derive(Deserialize)]
struct SearchOut {
    #[serde(default)]
    docs: Vec<Doc>,
}

#[derive(Deserialize)]
struct Doc {
    key: Option<String>,
    title: Option<String>,
    #[serde(default)]
    author_name: Vec<String>,
    cover_i: Option<i64>,
}

/// `/works/OL102749W` and nothing else: the key becomes part of an address.
fn is_work_key(key: &str) -> bool {
    key.strip_prefix("/works/OL")
        .and_then(|rest| rest.strip_suffix('W'))
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether a search result is the same book: the main title must be the
/// same and one of its authors must be one of ours. A wrong description is
/// worse than none, so anything looser is left alone.
fn is_match(doc: &Doc, title: &str, authors: &[String]) -> bool {
    let Some(theirs) = &doc.title else {
        return false;
    };
    let ours = naming::title_parts(title).0;
    !ours.is_empty()
        && naming::title_parts(theirs).0 == ours
        && doc
            .author_name
            .iter()
            .any(|a| authors.iter().any(|b| naming::same_person(a, b)))
}

/// Open Library descriptions are lightly marked-up text that often ends in
/// a list of sources or of other editions. Keep the description itself.
pub fn clean_description(raw: &str) -> Option<String> {
    let mut lines: Vec<String> = Vec::new();
    for line in raw.replace("\r\n", "\n").lines() {
        let trimmed = line.trim();
        // "----------" starts the footer ("Also contained in:", "See also:").
        if trimmed.starts_with("-----") {
            break;
        }
        // Link targets for "[1]"-style references.
        if let Some(rest) = trimmed.strip_prefix('[') {
            if let Some((label, _)) = rest.split_once("]:") {
                if !label.is_empty() && label.len() <= 3 {
                    continue;
                }
            }
        }
        lines.push(strip_references(trimmed));
    }
    let mut text = lines.join("\n");
    while text.contains("\n\n\n") {
        text = text.replace("\n\n\n", "\n\n");
    }
    let mut text = text.trim().to_string();
    if text.chars().count() > MAX_DESCRIPTION {
        text = text.chars().take(MAX_DESCRIPTION).collect::<String>();
        // End on a whole sentence where there is one.
        if let Some(end) = text.rfind(". ") {
            text.truncate(end + 1);
        }
    }
    (!text.is_empty()).then_some(text)
}

/// Remove "([source][1])" notes and turn "[words][1]" and "[words](link)"
/// into the words.
fn strip_references(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(open) = rest.find('[') {
        let after = &rest[open + 1..];
        let Some(close) = after.find(']') else { break };
        let label = &after[..close];
        let tail = &after[close + 1..];
        let target_end = match tail.chars().next() {
            Some('[') => tail.find(']'),
            Some('(') => tail.find(')'),
            _ => None,
        };
        let Some(target_end) = target_end else {
            out.push_str(&rest[..open + 1 + close + 1]);
            rest = tail;
            continue;
        };
        out.push_str(&rest[..open]);
        if label.eq_ignore_ascii_case("source") {
            // Usually wrapped in brackets of its own: "([source][1])".
            if out.ends_with('(') && tail[target_end + 1..].starts_with(')') {
                out.pop();
                rest = &tail[target_end + 2..];
            } else {
                rest = &tail[target_end + 1..];
            }
            let kept = out.trim_end().len();
            out.truncate(kept);
        } else {
            out.push_str(label);
            rest = &tail[target_end + 1..];
        }
    }
    out.push_str(rest);
    out.trim_end().to_string()
}

fn first_cover(work: &Value) -> Option<i64> {
    work["covers"]
        .as_array()?
        .iter()
        .filter_map(Value::as_i64)
        .find(|id| *id > 0)
}

/// Look one work up and fill in what it lacks. An error means the catalogue
/// could not be reached or misbehaved, and nothing was recorded; a book the
/// catalogue does not know is an `Outcome` with nothing matched.
pub async fn look_up(state: &AppState, work_id: &str) -> anyhow::Result<Outcome> {
    type Row = (String, String, Option<String>, Option<String>);
    let row: Option<Row> = sqlx::query_as(
        "SELECT title, authors, description, cover_edition_id FROM work WHERE id = ?",
    )
    .bind(work_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((title, authors, description, cover_edition_id)) = row else {
        return Ok(Outcome::default());
    };
    let authors: Vec<String> = serde_json::from_str(&authors).unwrap_or_default();
    let wants_description = description.as_deref().is_none_or(|d| d.trim().is_empty());
    let wants_cover = cover_edition_id.is_none();
    let mut outcome = Outcome::default();

    let query = naming::main_title(&title);
    let found = if query.is_empty() || authors.is_empty() {
        // Without an author there is no telling books of one name apart.
        None
    } else {
        let config = &state.config;
        let url = reqwest::Url::parse_with_params(
            &format!("{}/search.json", config.openlibrary_url),
            [
                ("title", query.as_str()),
                ("author", authors[0].as_str()),
                ("limit", "10"),
                ("fields", "key,title,author_name,cover_i"),
            ],
        )?;
        let body = fetch(state, url, MAX_JSON)
            .await?
            .context("the catalogue has no search")?;
        let search: SearchOut =
            serde_json::from_slice(&body).context("reading the search answer")?;
        let mut matches = search
            .docs
            .into_iter()
            .filter(|doc| doc.key.as_deref().is_some_and(is_work_key))
            .filter(|doc| is_match(doc, &title, &authors));
        matches.next()
    };

    if let Some(doc) = found {
        let key = doc.key.clone().unwrap_or_default();
        let url = reqwest::Url::parse(&format!("{}{key}.json", state.config.openlibrary_url))?;
        let work: Value = match fetch(state, url, MAX_JSON).await? {
            Some(body) => serde_json::from_slice(&body).context("reading the work record")?,
            None => Value::Null,
        };
        outcome.matched = Some(key);

        if wants_description {
            let raw = match &work["description"] {
                Value::String(text) => Some(text.as_str()),
                other => other["value"].as_str(),
            };
            if let Some(text) = raw.and_then(clean_description) {
                let done = sqlx::query(
                    "UPDATE work SET description = ?, updated_at = ?
                     WHERE id = ? AND (description IS NULL OR TRIM(description) = '')",
                )
                .bind(&text)
                .bind(now_ms())
                .bind(work_id)
                .execute(&state.db)
                .await?;
                outcome.description = done.rows_affected() > 0;
            }
        }
        if wants_cover {
            if let Some(cover_id) = first_cover(&work).or(doc.cover_i.filter(|id| *id > 0)) {
                outcome.cover = fetch_cover(state, work_id, cover_id).await?;
            }
        }
    }

    sqlx::query("UPDATE work SET lookup_at = ?, lookup_key = ? WHERE id = ?")
        .bind(now_ms())
        .bind(&outcome.matched)
        .bind(work_id)
        .execute(&state.db)
        .await?;
    Ok(outcome)
}

/// Download a cover and give it to one of the work's editions. `false` when
/// there was no usable picture.
async fn fetch_cover(state: &AppState, work_id: &str, cover_id: i64) -> anyhow::Result<bool> {
    // `default=false` asks for "not found" instead of a blank placeholder.
    let url = reqwest::Url::parse(&format!(
        "{}/b/id/{cover_id}-L.jpg?default=false",
        state.config.openlibrary_covers_url
    ))?;
    let Some(bytes) = fetch(state, url, MAX_COVER).await? else {
        return Ok(false);
    };
    let rendered = tokio::task::spawn_blocking(move || covers::render_bytes(&bytes)).await?;
    let Ok(rendered) = rendered else {
        return Ok(false);
    };
    // The book rather than the audiobook, as when a work picks its cover.
    let edition: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM edition
         WHERE work_id = ? AND has_cover = 0 AND missing_since IS NULL
         ORDER BY CASE kind WHEN 'epub' THEN 0 WHEN 'pdf' THEN 1 ELSE 2 END, added_at, id
         LIMIT 1",
    )
    .bind(work_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((edition_id,)) = edition else {
        return Ok(false);
    };
    let covers_dir = state.config.covers_dir();
    let id = edition_id.clone();
    tokio::task::spawn_blocking(move || covers::store(&covers_dir, &id, &rendered)).await??;
    let now = now_ms();
    sqlx::query(
        "UPDATE edition SET has_cover = 1, cover_from_lookup = 1, updated_at = ? WHERE id = ?",
    )
    .bind(now)
    .bind(&edition_id)
    .execute(&state.db)
    .await?;
    sqlx::query(
        "UPDATE work SET cover_edition_id = COALESCE(cover_edition_id, ?), updated_at = ?
         WHERE id = ?",
    )
    .bind(&edition_id)
    .bind(now)
    .bind(work_id)
    .execute(&state.db)
    .await?;
    Ok(true)
}

/// A scan cannot bring back a cover that came from a lookup. When its file
/// is gone (the database was restored without the covers folder), mark the
/// work to be looked up again.
async fn forget_lost_covers(state: &AppState) -> sqlx::Result<()> {
    let kept: Vec<(String, String)> =
        sqlx::query_as("SELECT id, work_id FROM edition WHERE cover_from_lookup = 1")
            .fetch_all(&state.db)
            .await?;
    let covers_dir = state.config.covers_dir();
    for (edition_id, work_id) in kept {
        if covers::cover_path(&covers_dir, &edition_id, false).exists() {
            continue;
        }
        sqlx::query("UPDATE edition SET has_cover = 0, cover_from_lookup = 0 WHERE id = ?")
            .bind(&edition_id)
            .execute(&state.db)
            .await?;
        sqlx::query(
            "UPDATE work SET lookup_at = NULL,
                    cover_edition_id = (SELECT e.id FROM edition e
                        WHERE e.work_id = work.id AND e.has_cover = 1 AND e.missing_since IS NULL
                        ORDER BY CASE e.kind WHEN 'epub' THEN 0 WHEN 'pdf' THEN 1 ELSE 2 END,
                                 e.added_at, e.id
                        LIMIT 1)
             WHERE id = ?",
        )
        .bind(&work_id)
        .execute(&state.db)
        .await?;
    }
    Ok(())
}

/// Tell clients that the library changed.
pub async fn announce(state: &AppState) -> sqlx::Result<()> {
    let version = db::bump_library_version(&state.db).await?;
    let _ = state.events.send(Event::Library { version });
    Ok(())
}

/// Look up every work that lacks something and has not been tried lately.
/// Works corrected by hand are left alone. Stops at the first failure to
/// reach the catalogue. Returns how many works gained something.
pub async fn run_pending(state: &AppState) -> anyhow::Result<usize> {
    forget_lost_covers(state).await?;
    let pending: Vec<(String,)> = sqlx::query_as(
        "SELECT w.id FROM work w
         WHERE w.locked = 0 AND w.authors != '[]'
           AND (w.lookup_at IS NULL OR (w.lookup_key IS NULL AND w.lookup_at < ?))
           AND (w.description IS NULL OR TRIM(w.description) = '' OR w.cover_edition_id IS NULL)
           AND EXISTS (SELECT 1 FROM edition e
                       WHERE e.work_id = w.id AND e.missing_since IS NULL)
         ORDER BY w.created_at, w.id",
    )
    .bind(now_ms() - RETRY_AFTER_MS)
    .fetch_all(&state.db)
    .await?;

    let mut filled = 0;
    let mut result = Ok(());
    for (index, (work_id,)) in pending.iter().enumerate() {
        if index > 0 {
            tokio::time::sleep(state.config.lookup_delay).await;
        }
        match look_up(state, work_id).await {
            Ok(outcome) if outcome.changed() => filled += 1,
            Ok(_) => {}
            Err(e) => {
                result = Err(e);
                break;
            }
        }
    }
    if filled > 0 {
        announce(state).await?;
    }
    result.map(|()| filled)
}

/// Background task: after each scan, and a few times a day, look up what is
/// missing. A failure waits for the next round.
pub async fn background_loop(state: AppState) {
    loop {
        let _ = tokio::time::timeout(IDLE, state.lookup.trigger.notified()).await;
        // Let the scan that woke us finish its own writes first.
        while state.scan_status.lock().unwrap().running {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        match run_pending(&state).await {
            Ok(0) => {}
            Ok(filled) => tracing::info!(filled, "metadata lookup filled in details"),
            Err(e) => tracing::warn!("metadata lookup stopped, will try again later: {e:#}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn work_keys() {
        assert!(is_work_key("/works/OL102749W"));
        assert!(!is_work_key("/works/OLW"));
        assert!(!is_work_key("/works/OL1W/../../x"));
        assert!(!is_work_key("/books/OL1M"));
    }

    #[test]
    fn matching_is_strict() {
        let doc = |title: &str, author: &str| Doc {
            key: Some("/works/OL1W".into()),
            title: Some(title.into()),
            author_name: vec![author.into()],
            cover_i: None,
        };
        let ours = ["Herman Melville".to_string()];
        assert!(is_match(
            &doc("Moby Dick", "Herman Melville"),
            "Moby-Dick; or, The Whale",
            &ours
        ));
        assert!(is_match(
            &doc("Moby-Dick", "Melville, Herman"),
            "Moby Dick (Unabridged)",
            &ours
        ));
        assert!(!is_match(
            &doc("Moby Dick", "Someone Else"),
            "Moby-Dick",
            &ours
        ));
        assert!(!is_match(
            &doc("Moby Dick Retold", "Herman Melville"),
            "Moby-Dick",
            &ours
        ));
        assert!(!is_match(
            &doc("Moby Dick", "Herman Melville"),
            "Moby-Dick",
            &[]
        ));
    }

    #[test]
    fn descriptions_lose_their_footers() {
        let raw = "A whaling voyage. ([source][1])\r\n\r\nSee [the author][2] too, \
                   and [this](https://example.org).\r\n\r\n----------\r\nAlso contained in:\r\n\r\n\
                   [1]: https://example.org/a\r\n[2]: https://example.org/b";
        assert_eq!(
            clean_description(raw).unwrap(),
            "A whaling voyage.\n\nSee the author too, and this."
        );
        assert_eq!(clean_description("  \n----------\nSee also"), None);
        assert_eq!(
            clean_description("Array[0] is [first]").unwrap(),
            "Array[0] is [first]"
        );
    }

    #[test]
    fn long_descriptions_end_on_a_sentence() {
        let raw = "One sentence here. ".repeat(1000);
        let text = clean_description(&raw).unwrap();
        assert!(text.chars().count() <= MAX_DESCRIPTION);
        assert!(text.ends_with("here."));
    }
}

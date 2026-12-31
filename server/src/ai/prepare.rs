//! Reading books ahead, one stretch at a time and one book at a time. What
//! was read is kept after every stretch, so nothing is paid for twice when
//! the server stops in the middle.

use std::{sync::Arc, time::Duration};

use anyhow::Context;

use super::{
    cast::{self, Cast, Found, Guard, Span},
    provider::{Ask, Trouble},
    settings, Settings, What,
};
use crate::{
    booktext::{self, BookText, Spot},
    now_ms, AppState,
};

/// The story so far is written up after this many stretches.
const DIGEST: usize = 10;
/// Room for the answer about one stretch, in tokens.
const ROOM: u32 = 2200;
/// Trouble that may pass is waited out this many times in a row.
const TRIES: u32 = 6;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct PartRow {
    pub part: i64,
    pub start_section: i64,
    pub start_offset: i64,
    pub end_section: i64,
    pub end_offset: i64,
    pub summary: String,
    pub names: String,
    pub digest: Option<String>,
}

impl PartRow {
    pub fn start(&self) -> Spot {
        Spot {
            section: self.start_section as usize,
            offset: self.start_offset as usize,
        }
    }

    pub fn end(&self) -> Spot {
        Spot {
            section: self.end_section as usize,
            offset: self.end_offset as usize,
        }
    }

    pub fn found(&self) -> Vec<Found> {
        serde_json::from_str(&self.names).unwrap_or_default()
    }
}

pub async fn parts(state: &AppState, edition: &str) -> sqlx::Result<Vec<PartRow>> {
    sqlx::query_as(
        "SELECT part, start_section, start_offset, end_section, end_offset, summary, names, digest
         FROM ai_part WHERE edition_id = ? ORDER BY part",
    )
    .bind(edition)
    .fetch_all(&state.db)
    .await
}

pub fn cast_of(parts: &[PartRow]) -> Cast {
    let mut cast = Cast::default();
    for part in parts {
        cast.take(part.part as usize, &part.found());
    }
    cast
}

/// Requests, and tokens in and out, that reading a book ahead takes, about.
pub fn estimate(book: &BookText) -> (u64, u64, u64) {
    let parts = cast::spans(book).len() as f64;
    // Four letters to a token in English, fewer in other scripts.
    let text: f64 = book
        .sections
        .iter()
        .map(|s| {
            let wide = s.text.chars().filter(|c| !c.is_ascii()).count() as f64;
            (s.text.chars().count() as f64 - wide) / 4.0 + wide / 1.5
        })
        .sum();
    let digests = parts / DIGEST as f64;
    (
        (parts + digests) as u64,
        (text + parts * 1500.0 + digests * 1800.0) as u64,
        (parts * 700.0 + digests * 700.0) as u64,
    )
}

/// Read books ahead for as long as the server runs.
pub async fn background_loop(state: AppState) {
    let back = sqlx::query("UPDATE ai_book SET state = 'queued' WHERE state = 'running'")
        .execute(&state.db)
        .await;
    if let Err(error) = back {
        tracing::warn!("ai: {error}");
    }
    loop {
        match next(&state).await {
            Ok(Some(edition)) => {
                if let Err(error) = run(&state, &edition).await {
                    tracing::warn!("ai: {error:#}");
                    fail(
                        &state,
                        &edition,
                        "something went wrong; see the server's log",
                    )
                    .await;
                }
            }
            Ok(None) => {
                // Now and then all the same: a book may be waiting for its hour.
                tokio::select! {
                    () = state.ai.wake.notified() => {}
                    () = tokio::time::sleep(Duration::from_secs(20)) => {}
                }
            }
            Err(error) => {
                tracing::warn!("ai: {error}");
                tokio::time::sleep(Duration::from_secs(60)).await;
            }
        }
    }
}

async fn next(state: &AppState) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(
        "SELECT b.edition_id FROM ai_book b JOIN ai_settings s
         WHERE b.state = 'queued' AND b.not_before <= ? ORDER BY b.created_at LIMIT 1",
    )
    .bind(now_ms())
    .fetch_optional(&state.db)
    .await
}

async fn fail(state: &AppState, edition: &str, why: &str) {
    let done = sqlx::query(
        "UPDATE ai_book SET state = 'failed', problem = ?, updated_at = ? WHERE edition_id = ?",
    )
    .bind(why)
    .bind(now_ms())
    .bind(edition)
    .execute(&state.db)
    .await;
    if let Err(error) = done {
        tracing::warn!("ai: {error}");
    }
}

/// Leave a book for later, saying what it waits for.
async fn wait(state: &AppState, edition: &str, why: &str, ms: i64) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE ai_book SET state = 'queued', problem = ?, not_before = ?, updated_at = ?
         WHERE edition_id = ? AND state = 'running'",
    )
    .bind(why)
    .bind(now_ms() + ms)
    .bind(now_ms())
    .bind(edition)
    .execute(&state.db)
    .await?;
    Ok(())
}

async fn run(state: &AppState, edition: &str) -> anyhow::Result<()> {
    let Some(mut settings) = settings(state).await? else {
        return Ok(());
    };
    let Some(book) = booktext::load(state, edition).await? else {
        fail(state, edition, "this book has no text that can be read").await;
        return Ok(());
    };
    let title: String = sqlx::query_scalar(
        "SELECT w.title FROM work w JOIN edition e ON e.work_id = w.id WHERE e.id = ?",
    )
    .bind(edition)
    .fetch_one(&state.db)
    .await?;
    let spans = {
        let book = book.clone();
        tokio::task::spawn_blocking(move || cast::spans(&book)).await?
    };
    sqlx::query(
        "UPDATE ai_book SET state = 'running', problem = NULL, total = ?, model = ?, updated_at = ?
         WHERE edition_id = ?",
    )
    .bind(spans.len() as i64)
    .bind(&settings.provider.model)
    .bind(now_ms())
    .bind(edition)
    .execute(&state.db)
    .await?;
    let mut read = parts(state, edition).await?;
    let mut people = cast_of(&read);
    let mut tries = 0;
    tracing::info!(edition, parts = spans.len(), from = read.len(), model = %settings.provider.model, "ai: reading a book ahead");
    while read.len() < spans.len() {
        let number = read.len();
        // What an administrator changes holds from the next stretch on.
        match super::settings(state).await? {
            None => {
                sqlx::query("UPDATE ai_book SET state = 'queued', updated_at = ? WHERE edition_id = ? AND state = 'running'")
                    .bind(now_ms())
                    .bind(edition)
                    .execute(&state.db)
                    .await?;
                return Ok(());
            }
            Some(now) => {
                if now.provider.model != settings.provider.model {
                    sqlx::query("UPDATE ai_book SET model = ? WHERE edition_id = ?")
                        .bind(&now.provider.model)
                        .bind(edition)
                        .execute(&state.db)
                        .await?;
                }
                settings = now;
            }
        }
        let row = match one(
            state, &settings, edition, &title, &book, &spans, &read, &people,
        )
        .await
        {
            Ok(row) => row,
            Err(trouble) => {
                let (why, ms) = match trouble {
                    Trouble::Busy(why, after) | Trouble::FreeSpent(why, after) => {
                        (why, after.as_millis() as i64)
                    }
                    Trouble::Passing(why) => (why, 20_000),
                    Trouble::Lasting(why) => {
                        fail(state, edition, &why).await;
                        return Ok(());
                    }
                    Trouble::Useless(why, _) => {
                        fail(state, edition, &why).await;
                        return Ok(());
                    }
                };
                // Short waits here; long ones let other books go first.
                tries += 1;
                let ms = ms.max(2_000) << (tries - 1).min(5);
                if tries > TRIES || ms > 90_000 {
                    wait(state, edition, &why, ms.clamp(5 * 60_000, 3_600_000)).await?;
                    return Ok(());
                }
                tracing::debug!("ai: {why}; waiting");
                tokio::time::sleep(Duration::from_millis(ms as u64)).await;
                continue;
            }
        };
        tries = 0;
        let mut tx = state.db.begin().await?;
        // Taken away meanwhile, or handed in anew: what was read is dropped.
        let still = sqlx::query(
            "UPDATE ai_book SET done = ?, updated_at = ? WHERE edition_id = ? AND state = 'running'",
        )
        .bind(number as i64 + 1)
        .bind(now_ms())
        .bind(edition)
        .execute(&mut *tx)
        .await?;
        if still.rows_affected() == 0 {
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO ai_part (edition_id, part, start_section, start_offset, end_section,
                                  end_offset, summary, names, digest)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(edition)
        .bind(row.part)
        .bind(row.start_section)
        .bind(row.start_offset)
        .bind(row.end_section)
        .bind(row.end_offset)
        .bind(&row.summary)
        .bind(&row.names)
        .bind(&row.digest)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        people.take(number, &row.found());
        read.push(row);
    }
    sqlx::query(
        "UPDATE ai_book SET state = 'done', problem = NULL, updated_at = ?
         WHERE edition_id = ? AND state = 'running'",
    )
    .bind(now_ms())
    .bind(edition)
    .execute(&state.db)
    .await?;
    tracing::info!(edition, names = people.all.len(), "ai: a book is ready");
    Ok(())
}

/// Read one stretch.
#[allow(clippy::too_many_arguments)]
async fn one(
    state: &AppState,
    settings: &Settings,
    edition: &str,
    title: &str,
    book: &Arc<BookText>,
    spans: &[Span],
    read: &[PartRow],
    people: &Cast,
) -> Result<PartRow, Trouble> {
    let number = read.len();
    let span = spans[number];
    let text = book.between(span.from, span.to);
    let guard = {
        let book = book.clone();
        tokio::task::spawn_blocking(move || Guard::at(&book, span.to))
            .await
            .unwrap_or_default()
    };
    let before: Vec<String> = read[number.saturating_sub(2)..]
        .iter()
        .map(|p| p.summary.clone())
        .filter(|s| !s.is_empty())
        .collect();
    let (mut summary, mut names) = (String::new(), Vec::new());
    // A title page or a contents list needs no questions.
    if text.split_whitespace().count() > 40 {
        let mut tried = 0;
        loop {
            tried += 1;
            let ask = Ask {
                system: cast::READER,
                prompt: cast::part_prompt(title, people, &before, &text),
                schema: Some(cast::part_schema()),
                room: ROOM,
            };
            match super::ask(state, settings, ask, What::Book(edition.into())).await {
                Ok(said) => {
                    if let Some(found) = cast::read_part(&said.text, people, &text, &guard) {
                        (summary, names) = found;
                        break;
                    }
                }
                Err(Trouble::Useless(why, used)) => {
                    tracing::debug!("ai: part {number}: {why} ({} tokens)", used.output);
                }
                Err(other) => return Err(other),
            }
            // One stretch that cannot be had does not stop the book, but a
            // model that never manages is not worth going on with.
            if tried >= 2 {
                let empty = read
                    .iter()
                    .rev()
                    .take(3)
                    .filter(|p| p.summary.is_empty())
                    .count();
                if number >= 3 && empty == 3 || number == 0 && spans.len() > 1 {
                    return Err(Trouble::Lasting(format!(
                        "{} does not give usable answers; try another model",
                        settings.provider.model
                    )));
                }
                break;
            }
        }
    }
    let digest = if (number + 1).is_multiple_of(DIGEST) {
        let last = read.iter().rposition(|p| p.digest.is_some());
        let old = last.and_then(|at| read[at].digest.clone());
        let mut since: Vec<String> = read[last.map_or(0, |at| at + 1)..]
            .iter()
            .map(|p| p.summary.clone())
            .collect();
        since.push(summary.clone());
        let ask = Ask {
            system: cast::READER,
            prompt: cast::digest_prompt(title, old.as_deref(), &since),
            schema: None,
            room: 900,
        };
        match super::ask(state, settings, ask, What::Book(edition.into())).await {
            Ok(said) => Some(guard.clean(&said.text)),
            Err(Trouble::Useless(..)) => None,
            Err(other) => return Err(other),
        }
    } else {
        None
    };
    Ok(PartRow {
        part: number as i64,
        start_section: span.from.section as i64,
        start_offset: span.from.offset as i64,
        end_section: span.to.section as i64,
        end_offset: span.to.offset as i64,
        summary,
        names: serde_json::to_string(&names)
            .context("names")
            .map_err(|e| Trouble::Lasting(e.to_string()))?,
        digest,
    })
}

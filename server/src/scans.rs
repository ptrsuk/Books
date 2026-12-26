//! Scanned PDFs: books that are pictures of pages, with no words to search,
//! select or line up with an audiobook. The aligner (`tools/align`) looks at
//! each PDF once, and reads the words off the pictures where it has to; this
//! keeps what it found. See `docs/alignment.md`.

use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::{
    align,
    auth::{AdminUser, AuthUser},
    error::{ApiError, ApiResult},
    now_ms, AppState,
};

/// A worker that took a book this long ago and never came back has died.
const STALE_AFTER_MS: i64 = 6 * 60 * 60 * 1000;

/// A thousand dense pages come to about 5 MB.
const MAX_BYTES: usize = 64 * 1024 * 1024;

/// A PDF nobody has looked at. Those with an audiobook waiting come first,
/// then what somebody is reading, then the newest. Binds: the time before
/// which a book that was taken counts as given up.
const UNREAD: &str = "SELECT e.id FROM edition e
     LEFT JOIN page_text t ON t.edition_id = e.id
     WHERE e.kind = 'pdf' AND e.made_size IS NULL AND e.missing_since IS NULL
       AND e.problem IS NOT 'unreadable'
       AND (t.edition_id IS NULL OR (t.state = 'taken' AND t.updated_at < ?))
     ORDER BY EXISTS (SELECT 1 FROM edition a WHERE a.work_id = e.work_id AND a.kind = 'audio') DESC,
              COALESCE((SELECT MAX(p.updated_at) FROM progress p
                        WHERE p.edition_id = e.id AND p.finished = 0), 0) DESC,
              e.added_at DESC, e.id
     LIMIT 1";

/// Whether a worker asking now would be given a PDF to look at.
pub(crate) async fn has_work(state: &AppState) -> sqlx::Result<bool> {
    Ok(sqlx::query(UNREAD)
        .bind(now_ms() - STALE_AFTER_MS)
        .fetch_optional(&state.db)
        .await?
        .is_some())
}

/// Put back what `worker` was doing when it was cut off.
pub(crate) async fn requeue(state: &AppState, worker: &str) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM page_text WHERE state = 'taken' AND worker = ?")
        .bind(worker)
        .execute(&state.db)
        .await?;
    Ok(())
}

/// Give up what `worker` was doing, because it ended without a word.
pub(crate) async fn fail_running(state: &AppState, worker: &str, why: &str) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE page_text SET state = 'failed', message = ?, updated_at = ?
         WHERE state = 'taken' AND worker = ?",
    )
    .bind(why)
    .bind(now_ms())
    .bind(worker)
    .execute(&state.db)
    .await?;
    Ok(())
}

#[derive(Deserialize, Default)]
struct ClaimIn {
    worker: Option<String>,
}

#[derive(Serialize)]
struct Claimed {
    edition_id: String,
}

/// Hand a PDF nobody has looked at to a worker. `204` when there is none.
async fn claim(
    State(state): State<AppState>,
    _admin: AdminUser,
    body: Option<Json<ClaimIn>>,
) -> ApiResult<Response> {
    align::seen(&state);
    let worker: String = body
        .and_then(|b| b.0.worker)
        .unwrap_or_else(|| "worker".into())
        .chars()
        .take(64)
        .collect();
    let now = now_ms();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let next: Option<(String,)> = sqlx::query_as(UNREAD)
        .bind(now - STALE_AFTER_MS)
        .fetch_optional(&mut *tx)
        .await?;
    let Some((edition_id,)) = next else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    sqlx::query(
        "INSERT INTO page_text (edition_id, state, worker, updated_at) VALUES (?, 'taken', ?, ?)
         ON CONFLICT (edition_id) DO UPDATE
            SET worker = excluded.worker, updated_at = excluded.updated_at",
    )
    .bind(&edition_id)
    .bind(&worker)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(Claimed { edition_id }).into_response())
}

/// A line of print: its words, and where it is as fractions of the page
/// from the top left (x, y, width, height).
#[derive(Serialize, Deserialize)]
struct Line(String, f64, f64, f64, f64);

#[derive(Serialize, Deserialize)]
struct Page {
    /// Counted from 1.
    page: u32,
    lines: Vec<Line>,
}

#[derive(Deserialize)]
struct ScanIn {
    /// The pages that are pictures; `null` for a PDF with words of its own.
    #[serde(default)]
    pages: Option<Vec<Page>>,
    /// Why it could not be read.
    #[serde(default)]
    error: Option<String>,
}

async fn store(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    Json(body): Json<ScanIn>,
) -> ApiResult<StatusCode> {
    align::seen(&state);
    let pdf = sqlx::query("SELECT 1 FROM edition WHERE id = ? AND kind = 'pdf'")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?;
    if pdf.is_none() {
        return Err(ApiError::NotFound);
    }
    let within = |v: f64| (0.0..=1.0).contains(&v);
    if let Some(pages) = &body.pages {
        let sound = pages.iter().all(|page| {
            page.page > 0
                && page
                    .lines
                    .iter()
                    .all(|l| within(l.1) && within(l.2) && within(l.3) && within(l.4))
        });
        if !sound {
            return Err(ApiError::bad_request(
                "pages count from 1 and lines are placed in fractions of the page",
            ));
        }
    }
    let state_now = match (&body.error, &body.pages) {
        (Some(_), _) => "failed",
        (None, Some(_)) => "done",
        (None, None) => "own",
    };
    let pages = match (&body.error, &body.pages) {
        (None, Some(pages)) => Some(serde_json::to_string(pages).map_err(anyhow::Error::from)?),
        _ => None,
    };
    let message: Option<String> = body.error.map(|e| e.chars().take(500).collect());
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query(
        "INSERT INTO page_text (edition_id, state, message, pages, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (edition_id) DO UPDATE
            SET state = excluded.state, message = excluded.message, worker = NULL,
                pages = excluded.pages, updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(state_now)
    .bind(message)
    .bind(pages)
    .bind(now_ms())
    .execute(&mut *tx)
    .await?;
    if state_now == "done" {
        // It could not be lined up for want of words. Now it can be tried.
        sqlx::query(
            "DELETE FROM align_job WHERE ebook_edition_id = ? AND status = 'failed'
               AND message LIKE '%pictures of its pages%'",
        )
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The words of a scanned book. `404` when it is not one, or was not read yet.
async fn load(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT pages FROM page_text WHERE edition_id = ? AND state = 'done'")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?;
    let (pages,) = row.ok_or(ApiError::NotFound)?;
    // Stored as JSON already.
    Ok((
        [(header::CONTENT_TYPE, "application/json")],
        format!("{{\"pages\":{pages}}}"),
    )
        .into_response())
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/scans/claim", post(claim))
        .route(
            "/scans/{edition_id}",
            put(store).layer(DefaultBodyLimit::max(MAX_BYTES)),
        )
        .route("/editions/{id}/scan", get(load))
}

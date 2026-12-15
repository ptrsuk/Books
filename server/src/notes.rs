//! Per-book views of a user's highlights, notes, bookmarks and ink, for
//! screens that list them and for exporting them. The rows themselves are
//! written through sync.

use std::fmt::Write as _;

use axum::{
    extract::{Path, State},
    http::{header, HeaderValue},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde::Serialize;
use serde_json::Value;

use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    sync::{AnnotationOut, AnnotationRow, InkOut, INK_COLUMNS},
    AppState,
};

// ---------------------------------------------------------------- locators

/// Where an annotation sits in its book, as a number that sorts in reading
/// order. Understands the locator conventions in `docs/api.md`.
fn position(kind: &str, locator: &Value) -> f64 {
    let locations = &locator["locations"];
    if kind == "audio" {
        if let Some(ms) = locator["position_ms"].as_f64() {
            return ms;
        }
    }
    if let Some(page) = pdf_page(locator) {
        // The top of the first rectangle orders marks within a page.
        let top = locator["rects"][0][1].as_f64().unwrap_or(0.0);
        return page as f64 + top.clamp(0.0, 0.999);
    }
    locations["totalProgression"]
        .as_f64()
        .or_else(|| locations["position"].as_f64())
        .unwrap_or(f64::MAX)
}

/// The 1-based page of a PDF locator (`locations.fragments: ["page=N"]`).
fn pdf_page(locator: &Value) -> Option<i64> {
    locator["locations"]["fragments"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .find_map(|f| f.strip_prefix("page=")?.parse().ok())
}

fn clock(ms: f64) -> String {
    let s = (ms / 1000.0) as i64;
    format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

/// A short human label for where an annotation is.
fn place(kind: &str, locator: &Value) -> String {
    let title = locator["title"]
        .as_str()
        .map(str::trim)
        .filter(|t| !t.is_empty());
    if kind == "audio" {
        if let Some(ms) = locator["position_ms"].as_f64() {
            return match title {
                Some(t) => format!("{t}, {}", clock(ms)),
                None => clock(ms),
            };
        }
    }
    if let Some(page) = pdf_page(locator) {
        return format!("Page {page}");
    }
    title.unwrap_or("").to_string()
}

// ------------------------------------------------------------------- loading

async fn edition_kind(state: &AppState, id: &str) -> ApiResult<String> {
    let (kind,): (String,) = sqlx::query_as("SELECT kind FROM edition WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    Ok(kind)
}

/// The user's live annotations for one edition, in reading order.
async fn annotations(
    state: &AppState,
    user_id: &str,
    edition_id: &str,
    kind: &str,
) -> ApiResult<Vec<AnnotationOut>> {
    let rows: Vec<AnnotationRow> = sqlx::query_as(
        "SELECT * FROM annotation WHERE user_id = ? AND edition_id = ? AND deleted = 0",
    )
    .bind(user_id)
    .bind(edition_id)
    .fetch_all(&state.db)
    .await?;
    let mut out: Vec<AnnotationOut> = rows.into_iter().map(Into::into).collect();
    out.sort_by(|a, b| {
        position(kind, &a.locator)
            .total_cmp(&position(kind, &b.locator))
            .then(a.created_at.cmp(&b.created_at))
    });
    Ok(out)
}

async fn ink_pages(state: &AppState, user_id: &str, edition_id: &str) -> ApiResult<Vec<InkOut>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {INK_COLUMNS} FROM ink
         WHERE user_id = ? AND edition_id = ? AND deleted = 0 ORDER BY page"
    )))
    .bind(user_id)
    .bind(edition_id)
    .fetch_all(&state.db)
    .await?)
}

// ------------------------------------------------------------------ handlers

#[derive(Serialize)]
struct EditionNotes {
    /// Highlights, notes and bookmarks, in reading order.
    annotations: Vec<AnnotationOut>,
    /// Pages that have a drawing, without the drawings.
    ink: Vec<InkOut>,
}

async fn edition_notes(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<EditionNotes>> {
    let kind = edition_kind(&state, &id).await?;
    Ok(Json(EditionNotes {
        annotations: annotations(&state, &user.user_id, &id, &kind).await?,
        ink: ink_pages(&state, &user.user_id, &id).await?,
    }))
}

/// Keep a quote or note on one Markdown block-quote or paragraph.
fn quote(text: &str, prefix: &str) -> String {
    text.trim()
        .lines()
        .map(|line| format!("{prefix}{}", line.trim_end()))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The same notes as a Markdown document, for keeping outside the app.
async fn export_notes(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let kind = edition_kind(&state, &id).await?;
    let (title, authors): (String, String) = sqlx::query_as(
        "SELECT w.title, w.authors FROM work w JOIN edition e ON e.work_id = w.id WHERE e.id = ?",
    )
    .bind(&id)
    .fetch_one(&state.db)
    .await?;
    let authors: Vec<String> = serde_json::from_str(&authors).unwrap_or_default();
    let rows = annotations(&state, &user.user_id, &id, &kind).await?;
    let ink = ink_pages(&state, &user.user_id, &id).await?;

    let mut md = format!("# {title}\n\n");
    if !authors.is_empty() {
        let _ = writeln!(md, "{}\n", authors.join(", "));
    }
    let (bookmarks, marks): (Vec<_>, Vec<_>) = rows.iter().partition(|a| a.kind == "bookmark");
    if !marks.is_empty() {
        md.push_str("## Highlights and notes\n\n");
        for a in marks {
            let place = place(&kind, &a.locator);
            let quoted = a.locator["text"]["highlight"].as_str().unwrap_or("").trim();
            if !quoted.is_empty() {
                let _ = writeln!(md, "{}\n", quote(quoted, "> "));
            }
            if let Some(note) = a.text.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
                let _ = writeln!(md, "{}\n", quote(note, ""));
            }
            if !place.is_empty() {
                let _ = writeln!(md, "*{place}*\n");
            }
        }
    }
    if !bookmarks.is_empty() {
        md.push_str("## Bookmarks\n\n");
        for a in bookmarks {
            let place = place(&kind, &a.locator);
            let label = if place.is_empty() { "Bookmark" } else { &place };
            match a.text.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
                Some(note) => {
                    let _ = writeln!(md, "- {label}: {}", note.replace('\n', " "));
                }
                None => {
                    let _ = writeln!(md, "- {label}");
                }
            }
        }
        md.push('\n');
    }
    if !ink.is_empty() {
        // Ink pages are 0-based; people count from 1.
        let pages: Vec<String> = ink.iter().map(|i| (i.page + 1).to_string()).collect();
        let _ = writeln!(
            md,
            "## Handwritten notes\n\nOn pages {}.\n",
            pages.join(", ")
        );
    }
    if rows.is_empty() && ink.is_empty() {
        md.push_str("No highlights or notes yet.\n");
    }
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/markdown; charset=utf-8"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-cache"),
            ),
        ],
        md,
    )
        .into_response())
}

#[derive(Serialize, sqlx::FromRow)]
struct Summary {
    edition_id: String,
    highlights: i64,
    notes: i64,
    bookmarks: i64,
    ink_pages: i64,
    /// When any of them last changed (device clock).
    updated_at: i64,
}

/// Which books the user has marked up, newest first: the data for a
/// "notebook" screen.
async fn summary(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Vec<Summary>>> {
    Ok(Json(
        sqlx::query_as(
            "SELECT edition_id,
                    SUM(kind = 'highlight') AS highlights, SUM(kind = 'note') AS notes,
                    SUM(kind = 'bookmark') AS bookmarks, SUM(kind = 'ink') AS ink_pages,
                    MAX(updated_at) AS updated_at
             FROM (SELECT edition_id, kind, updated_at FROM annotation
                   WHERE user_id = ?1 AND deleted = 0
                   UNION ALL
                   SELECT edition_id, 'ink', updated_at FROM ink
                   WHERE user_id = ?1 AND deleted = 0)
             GROUP BY edition_id ORDER BY updated_at DESC, edition_id",
        )
        .bind(&user.user_id)
        .fetch_all(&state.db)
        .await?,
    ))
}

async fn ink_preview(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, page)): Path<(String, i64)>,
) -> ApiResult<Response> {
    let (preview,): (Option<Vec<u8>>,) = sqlx::query_as(
        "SELECT preview FROM ink
         WHERE user_id = ? AND edition_id = ? AND page = ? AND deleted = 0",
    )
    .bind(&user.user_id)
    .bind(&id)
    .bind(page)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let preview = preview.ok_or(ApiError::NotFound)?;
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("image/png")),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-cache"),
            ),
        ],
        preview,
    )
        .into_response())
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/annotations/summary", get(summary))
        .route("/editions/{id}/annotations", get(edition_notes))
        .route("/editions/{id}/annotations/export", get(export_notes))
        .route("/editions/{id}/ink/{page}/preview", get(ink_preview))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn positions_sort_in_reading_order() {
        let early =
            json!({ "locations": { "fragments": ["page=2"] }, "rects": [[0.1, 0.8, 0.5, 0.02]] });
        let late = json!({ "locations": { "fragments": ["page=3"] } });
        let top =
            json!({ "locations": { "fragments": ["page=2"] }, "rects": [[0.1, 0.1, 0.5, 0.02]] });
        assert!(position("pdf", &top) < position("pdf", &early));
        assert!(position("pdf", &early) < position("pdf", &late));
        assert_eq!(position("audio", &json!({ "position_ms": 61000 })), 61000.0);
        assert_eq!(
            place(
                "audio",
                &json!({ "position_ms": 3_661_000, "title": "Part 2" })
            ),
            "Part 2, 1:01:01"
        );
        assert_eq!(place("pdf", &late), "Page 3");
        assert_eq!(position("epub", &json!({})), f64::MAX);
    }
}

//! Browsing the library, covers, and downloading or streaming files.

use std::{collections::HashMap, path::Path as FsPath};

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{header, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use tower::ServiceExt;
use tower_http::services::ServeFile;

use crate::{
    auth::{AdminUser, AuthUser},
    comics, covers, db,
    error::{ApiError, ApiResult},
    AppState, ScanStatus,
};

// ------------------------------------------------------------------- shapes

#[derive(Serialize, Clone)]
pub struct WorkOut {
    pub id: String,
    pub title: String,
    pub sort_title: String,
    pub authors: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub description: Option<String>,
    pub language: Option<String>,
    /// The edition whose cover represents the work, if any has one.
    pub cover_edition_id: Option<String>,
    /// Changes when the picture behind the cover does. Add it to the
    /// cover's address (`?v=`) so a kept copy is not shown after a change.
    pub cover_version: i64,
    /// True once someone edited the details by hand; scans then leave them alone.
    pub locked: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub editions: Vec<EditionOut>,
}

#[derive(Serialize, Clone)]
pub struct EditionOut {
    pub id: String,
    pub work_id: String,
    /// `epub`, `pdf` or `audio`.
    pub kind: String,
    pub mime: Option<String>,
    /// Total bytes (all tracks for a multi-file audiobook).
    pub size: i64,
    /// Changes when the file content changes; use it to refresh downloads.
    pub file_hash: String,
    pub duration_ms: Option<i64>,
    /// PDF only: number of pages.
    pub pages: Option<i64>,
    pub narrators: Vec<String>,
    pub publisher: Option<String>,
    pub published: Option<String>,
    pub identifier: Option<String>,
    pub has_cover: bool,
    /// `null` when the book is fine. `unreadable`: the file is empty, cut
    /// short or not a book. `damaged`: some audio tracks cannot be read.
    pub problem: Option<String>,
    /// It is `unreadable` because of the shop's copy protection.
    pub locked: bool,
    /// Editions of the other form (ebook for an audiobook and the reverse)
    /// that this one has a read-and-listen map with.
    pub aligned_with: Vec<String>,
    /// Editions of the other kind that tell the book too differently to be
    /// kept in step with this one.
    pub differs_from: Vec<String>,
    pub added_at: i64,
    pub updated_at: i64,
    /// Only on single-work and single-edition responses.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tracks: Option<Vec<TrackOut>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapters: Option<Vec<ChapterOut>>,
}

#[derive(Serialize, Clone, sqlx::FromRow)]
pub struct TrackOut {
    pub index: i64,
    pub title: Option<String>,
    pub size: i64,
    pub duration_ms: i64,
    pub mime: String,
    /// Changes when this file's content changes.
    pub hash: Option<String>,
}

#[derive(Serialize, Clone, sqlx::FromRow)]
pub struct ChapterOut {
    pub index: i64,
    pub title: String,
    pub level: i64,
    /// Audio: offset from the start of the whole audiobook.
    pub start_ms: Option<i64>,
    /// EPUB: resource path inside the book. PDF: `#page=N`.
    pub href: Option<String>,
}

#[derive(sqlx::FromRow)]
struct WorkRow {
    id: String,
    title: String,
    sort_title: String,
    authors: String,
    series: Option<String>,
    series_index: Option<f64>,
    description: Option<String>,
    language: Option<String>,
    cover_edition_id: Option<String>,
    cover_version: i64,
    locked: bool,
    created_at: i64,
    updated_at: i64,
}

#[derive(sqlx::FromRow)]
struct EditionRow {
    id: String,
    work_id: String,
    kind: String,
    mime: Option<String>,
    size: i64,
    file_hash: String,
    duration_ms: Option<i64>,
    pages: Option<i64>,
    narrators: String,
    publisher: Option<String>,
    published: Option<String>,
    identifier: Option<String>,
    has_cover: bool,
    problem: Option<String>,
    locked: bool,
    aligned_with: String,
    differs_from: String,
    added_at: i64,
    updated_at: i64,
}

const EDITION_COLUMNS: &str =
    "id, work_id, kind, mime, COALESCE(made_size, size) AS size, file_hash, duration_ms, pages, narrators, \
     publisher, published, identifier, has_cover, problem, locked, added_at, updated_at, \
     (SELECT json_group_array(other) FROM ( \
        SELECT audio_edition_id AS other FROM alignment \
            WHERE ebook_edition_id = edition.id AND NOT differs \
        UNION \
        SELECT ebook_edition_id FROM alignment \
            WHERE audio_edition_id = edition.id AND NOT differs)) \
     AS aligned_with, \
     (SELECT json_group_array(other) FROM ( \
        SELECT audio_edition_id AS other FROM alignment \
            WHERE ebook_edition_id = edition.id AND differs \
        UNION \
        SELECT ebook_edition_id FROM alignment \
            WHERE audio_edition_id = edition.id AND differs)) \
     AS differs_from";

fn string_list(json: &str) -> Vec<String> {
    serde_json::from_str(json).unwrap_or_default()
}

impl From<EditionRow> for EditionOut {
    fn from(r: EditionRow) -> Self {
        Self {
            id: r.id,
            work_id: r.work_id,
            kind: r.kind,
            mime: r.mime,
            size: r.size,
            file_hash: r.file_hash,
            duration_ms: r.duration_ms,
            pages: r.pages,
            narrators: string_list(&r.narrators),
            publisher: r.publisher,
            published: r.published,
            identifier: r.identifier,
            has_cover: r.has_cover,
            problem: r.problem,
            locked: r.locked,
            aligned_with: string_list(&r.aligned_with),
            differs_from: string_list(&r.differs_from),
            added_at: r.added_at,
            updated_at: r.updated_at,
            tracks: None,
            chapters: None,
        }
    }
}

fn work_out(r: WorkRow, editions: Vec<EditionOut>) -> WorkOut {
    WorkOut {
        id: r.id,
        title: r.title,
        sort_title: r.sort_title,
        authors: string_list(&r.authors),
        series: r.series,
        series_index: r.series_index,
        description: r.description,
        language: r.language,
        cover_edition_id: r.cover_edition_id,
        cover_version: r.cover_version,
        locked: r.locked,
        created_at: r.created_at,
        updated_at: r.updated_at,
        editions,
    }
}

async fn with_details(state: &AppState, mut edition: EditionOut) -> sqlx::Result<EditionOut> {
    edition.tracks = Some(
        sqlx::query_as(
            "SELECT idx AS \"index\", title, size, duration_ms, mime, hash FROM audio_track
             WHERE edition_id = ? ORDER BY idx",
        )
        .bind(&edition.id)
        .fetch_all(&state.db)
        .await?,
    );
    edition.chapters = Some(
        sqlx::query_as(
            "SELECT idx AS \"index\", title, level, start_ms, href FROM chapter
             WHERE edition_id = ? ORDER BY idx",
        )
        .bind(&edition.id)
        .fetch_all(&state.db)
        .await?,
    );
    Ok(edition)
}

// ----------------------------------------------------------------- handlers

#[derive(Deserialize)]
struct ListQuery {
    /// Case-insensitive match on title, author or series.
    q: Option<String>,
    /// Only works that have an edition of this kind.
    kind: Option<String>,
    /// Only works in exactly this series.
    series: Option<String>,
    /// Only works by exactly this author.
    author: Option<String>,
    /// `title` (default) or `added` (newest first).
    sort: Option<String>,
    limit: Option<i64>,
    #[serde(default)]
    offset: i64,
}

#[derive(Serialize)]
struct ListOut {
    works: Vec<WorkOut>,
    total: i64,
    library_version: i64,
}

/// List works that have at least one edition present on disk.
async fn list_works(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(q): Query<ListQuery>,
    headers: axum::http::HeaderMap,
) -> ApiResult<Response> {
    if let Some(kind) = &q.kind {
        if !["epub", "pdf", "audio"].contains(&kind.as_str()) {
            return Err(ApiError::bad_request("kind must be epub, pdf or audio"));
        }
    }
    let order = match q.sort.as_deref() {
        None | Some("title") => "w.sort_title, w.id",
        Some("added") => "w.created_at DESC, w.id",
        Some(_) => return Err(ApiError::bad_request("sort must be title or added")),
    };
    let pattern =
        q.q.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                format!(
                    "%{}%",
                    s.replace('\\', "\\\\")
                        .replace('%', "\\%")
                        .replace('_', "\\_")
                )
            });
    // Both optional filters are bound every time so one statement serves all cases.
    let filter =
        "EXISTS (SELECT 1 FROM edition e WHERE e.work_id = w.id AND e.missing_since IS NULL
                          AND (?1 IS NULL OR e.kind = ?1))
                  AND (?2 IS NULL OR w.title LIKE ?2 ESCAPE '\\' OR w.authors LIKE ?2 ESCAPE '\\'
                       OR w.series LIKE ?2 ESCAPE '\\')
                  AND (?3 IS NULL OR w.series = ?3 COLLATE NOCASE)
                  AND (?4 IS NULL OR EXISTS (SELECT 1 FROM json_each(w.authors) a
                                             WHERE a.value = ?4 COLLATE NOCASE))";

    let (total,): (i64,) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT COUNT(*) FROM work w WHERE {filter}"
    )))
    .bind(&q.kind)
    .bind(&pattern)
    .bind(&q.series)
    .bind(&q.author)
    .fetch_one(&state.db)
    .await?;

    let rows: Vec<WorkRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT w.id, w.title, w.sort_title, w.authors, w.series, w.series_index, w.description,
                w.language, w.cover_edition_id, w.cover_version, w.locked, w.created_at, w.updated_at
         FROM work w WHERE {filter} ORDER BY {order} LIMIT ?5 OFFSET ?6"
    )))
    .bind(&q.kind)
    .bind(&pattern)
    .bind(&q.series)
    .bind(&q.author)
    .bind(q.limit.map(|l| l.max(0)).unwrap_or(-1))
    .bind(q.offset.max(0))
    .fetch_all(&state.db)
    .await?;

    // One query for the editions of just the works on this page.
    let ids = serde_json::to_string(&rows.iter().map(|w| w.id.as_str()).collect::<Vec<_>>())
        .unwrap_or_else(|_| "[]".into());
    let editions: Vec<EditionRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {EDITION_COLUMNS} FROM edition
         WHERE missing_since IS NULL AND work_id IN (SELECT value FROM json_each(?))
         ORDER BY added_at, id"
    )))
    .bind(ids)
    .fetch_all(&state.db)
    .await?;
    let mut by_work: HashMap<String, Vec<EditionOut>> = HashMap::new();
    for e in editions {
        by_work.entry(e.work_id.clone()).or_default().push(e.into());
    }
    let works = rows
        .into_iter()
        .map(|w| {
            let editions = by_work.remove(&w.id).unwrap_or_default();
            work_out(w, editions)
        })
        .collect();
    tagged_json(
        &headers,
        &ListOut {
            works,
            total,
            library_version: db::meta_get_i64(&state.db, "library_version").await?,
        },
    )
}

async fn get_work(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
) -> ApiResult<Response> {
    tagged_json(&headers, &load_work(&state, &id).await?)
}

async fn get_edition(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
) -> ApiResult<Response> {
    let row: EditionRow = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {EDITION_COLUMNS} FROM edition WHERE id = ?"
    )))
    .bind(&id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    tagged_json(&headers, &with_details(&state, row.into()).await?)
}

/// Serve a file from disk with Range, If-Modified-Since and HEAD support.
pub(crate) async fn serve_file(path: &FsPath, mime: &str, request: Request) -> ApiResult<Response> {
    if !path.is_file() {
        return Err(ApiError::NotFound);
    }
    let mime = mime
        .parse()
        .unwrap_or(mime_guess::mime::APPLICATION_OCTET_STREAM);
    // Only the method and headers matter to ServeFile; drop the request body.
    let (mut parts, _) = request.into_parts();
    // ServeFile knows dates only. The tag is the file's size and time of
    // last change, so it stays the same across restarts and rescans.
    let tag = std::fs::metadata(path).ok().map(|m| {
        let changed = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis());
        format!("\"{:x}-{:x}\"", m.len(), changed)
    });
    if let Some(tag) = &tag {
        let tag_value = HeaderValue::from_str(tag).ok();
        if not_modified(&parts.headers, tag) {
            let mut response = StatusCode::NOT_MODIFIED.into_response();
            if let Some(v) = tag_value {
                response.headers_mut().insert(header::ETAG, v);
            }
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static(FILE_CACHE));
            return Ok(response);
        }
        // "Carry on from byte N if the file is still the one I have."
        let if_range = parts
            .headers
            .get(header::IF_RANGE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        // The file service underneath does not know this header, so it is
        // settled here: the range stands only if the client's copy is this
        // file. A date counts when it is the file's own, to the second.
        if let Some(if_range) = if_range {
            parts.headers.remove(header::IF_RANGE);
            let same = if if_range.starts_with('"') || if_range.starts_with("W/") {
                if_range == *tag
            } else {
                let changed = std::fs::metadata(path).and_then(|m| m.modified()).ok();
                match (httpdate::parse_http_date(&if_range), changed) {
                    (Ok(theirs), Some(ours)) => {
                        let seconds = |t: std::time::SystemTime| {
                            t.duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_secs())
                                .ok()
                        };
                        seconds(theirs).is_some() && seconds(theirs) == seconds(ours)
                    }
                    _ => false,
                }
            };
            if !same {
                parts.headers.remove(header::RANGE);
            }
        }
        // A tag was given and did not match; dates must not overrule it.
        if parts.headers.contains_key(header::IF_NONE_MATCH) {
            parts.headers.remove(header::IF_MODIFIED_SINCE);
        }
    }
    let response = ServeFile::new_with_mime(path, &mime)
        .oneshot(Request::from_parts(parts, Body::empty()))
        .await
        .map_err(|e| ApiError::Internal(anyhow::anyhow!("serving {}: {e}", path.display())))?;
    let mut response = response.map(Body::new);
    if let Some(v) = tag.and_then(|t| HeaderValue::from_str(&t).ok()) {
        response.headers_mut().insert(header::ETAG, v);
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(FILE_CACHE));
    Ok(response)
}

/// A browser may keep a book file or a track, but must ask whether it is
/// still current before using its copy. Without this a browser guesses from
/// `Last-Modified` and can go on serving the old bytes after the file was
/// replaced on disk.
const FILE_CACHE: &str = "private, no-cache";

/// Whether `If-None-Match` names this tag.
fn not_modified(headers: &axum::http::HeaderMap, tag: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|given| {
            given
                .split(',')
                .map(|t| t.trim().trim_start_matches("W/"))
                .any(|t| t == tag || t == "*")
        })
}

/// A JSON answer with a tag made from its content, or `304` when the client
/// already has exactly this answer.
fn tagged_json<T: Serialize>(headers: &axum::http::HeaderMap, value: &T) -> ApiResult<Response> {
    use sha2::{Digest, Sha256};
    let body = serde_json::to_vec(value).map_err(|e| ApiError::Internal(e.into()))?;
    let tag = format!("\"{}\"", &hex::encode(Sha256::digest(&body))[..32]);
    let tag_value = HeaderValue::from_str(&tag).map_err(|e| ApiError::Internal(e.into()))?;
    let cache = HeaderValue::from_static("private, no-cache");
    if not_modified(headers, &tag) {
        return Ok((
            StatusCode::NOT_MODIFIED,
            [(header::ETAG, tag_value), (header::CACHE_CONTROL, cache)],
        )
            .into_response());
    }
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            ),
            (header::ETAG, tag_value),
            (header::CACHE_CONTROL, cache),
        ],
        body,
    )
        .into_response())
}

#[derive(Deserialize)]
struct CoverQuery {
    /// `thumb` for the small version; anything else is the full cover.
    size: Option<String>,
}

async fn serve_cover(
    state: &AppState,
    edition_id: &str,
    q: &CoverQuery,
    request: Request,
) -> ApiResult<Response> {
    let thumb = q.size.as_deref() == Some("thumb");
    let path = covers::cover_path(&state.config.covers_dir(), edition_id, thumb);
    let mut response = serve_file(&path, "image/jpeg", request).await?;
    // Covers only change when the file does; let clients revalidate daily.
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    Ok(response)
}

async fn work_cover(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<String>,
    Query(q): Query<CoverQuery>,
    request: Request,
) -> ApiResult<Response> {
    let (edition_id,): (Option<String>,) =
        sqlx::query_as("SELECT cover_edition_id FROM work WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(ApiError::NotFound)?;
    let edition_id = edition_id.ok_or(ApiError::NotFound)?;
    serve_cover(&state, &edition_id, &q, request).await
}

async fn edition_cover(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<String>,
    Query(q): Query<CoverQuery>,
    request: Request,
) -> ApiResult<Response> {
    let (has_cover,): (bool,) = sqlx::query_as("SELECT has_cover FROM edition WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    if !has_cover {
        return Err(ApiError::NotFound);
    }
    serve_cover(&state, &id, &q, request).await
}

/// Download an EPUB or PDF (a comic is made into one), or a single-file audiobook.
async fn edition_file(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    let (path, mime, kind, hash): (String, Option<String>, String, String) =
        sqlx::query_as("SELECT path, mime, kind, file_hash FROM edition WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(ApiError::NotFound)?;
    if kind == "audio" && FsPath::new(&path).is_dir() {
        return Err(ApiError::bad_request(
            "this audiobook has several files; fetch them from /editions/{id}/tracks/{index}",
        ));
    }
    let mime = mime.unwrap_or_else(|| "application/octet-stream".into());
    let file = comics::file_of(&state, path, hash).await?;
    serve_file(&file, &mime, request).await
}

/// Stream or download one audio track. Supports Range requests.
async fn edition_track(
    State(state): State<AppState>,
    _user: AuthUser,
    Path((id, index)): Path<(String, i64)>,
    request: Request,
) -> ApiResult<Response> {
    let (path, mime): (String, String) =
        sqlx::query_as("SELECT path, mime FROM audio_track WHERE edition_id = ? AND idx = ?")
            .bind(&id)
            .bind(index)
            .fetch_optional(&state.db)
            .await?
            .ok_or(ApiError::NotFound)?;
    serve_file(FsPath::new(&path), &mime, request).await
}

#[derive(Deserialize, Default)]
struct ScanQuery {
    /// Re-read every file, not only new and changed ones.
    #[serde(default)]
    force: bool,
}

/// Start a scan in the background (administrators only).
async fn start_scan(
    State(state): State<AppState>,
    _admin: AdminUser,
    Query(q): Query<ScanQuery>,
) -> impl IntoResponse {
    if q.force {
        let state = state.clone();
        tokio::spawn(async move { crate::scanner::run_scan(&state, true).await });
    } else {
        state.scan_trigger.notify_one();
    }
    StatusCode::ACCEPTED
}

async fn scan_status(State(state): State<AppState>, _user: AuthUser) -> Json<ScanStatus> {
    Json(state.scan_status.lock().unwrap().clone())
}

#[derive(Serialize, sqlx::FromRow)]
struct ProblemOut {
    edition_id: String,
    work_id: String,
    title: String,
    kind: String,
    /// Where the file or folder is, as the server sees it.
    path: String,
    problem: String,
    /// Copy protection is what is wrong with it.
    locked: bool,
}

/// Books that are in the library but cannot be used (administrators), so
/// that someone can replace the files.
async fn list_problems(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> ApiResult<Json<serde_json::Value>> {
    let problems: Vec<ProblemOut> = sqlx::query_as(
        "SELECT e.id AS edition_id, e.work_id, w.title, e.kind, e.path, e.problem, e.locked
         FROM edition e JOIN work w ON w.id = e.work_id
         WHERE e.problem IS NOT NULL AND e.missing_since IS NULL
         ORDER BY e.path",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(serde_json::json!({ "problems": problems })))
}

// ---------------------------------------------------------------------- ink

/// Most pages one request may ask for, and most drawing bytes it gets back.
const INK_BATCH_PAGES: usize = 200;
const INK_BATCH_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
struct InkBatchQuery {
    /// Page numbers, comma-separated: `0,1,2`.
    pages: String,
}

/// Several pages' drawings in one answer, base64 as they are pushed. Pages
/// without ink are left out. When the drawings together are very large the
/// answer stops early and names the pages still to fetch in `more`.
async fn edition_ink_batch(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Query(q): Query<InkBatchQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    use base64::Engine;
    let mut pages: Vec<i64> = Vec::new();
    for part in q.pages.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        let page = part
            .parse()
            .map_err(|_| ApiError::bad_request("pages must be numbers separated by commas"))?;
        if !pages.contains(&page) {
            pages.push(page);
        }
    }
    if pages.is_empty() || pages.len() > INK_BATCH_PAGES {
        return Err(ApiError::bad_request(format!(
            "ask for 1 to {INK_BATCH_PAGES} pages"
        )));
    }
    let mut out = Vec::new();
    let mut more = Vec::new();
    let mut bytes = 0usize;
    for page in pages {
        if bytes >= INK_BATCH_BYTES {
            more.push(page);
            continue;
        }
        let row: Option<(String, Vec<u8>, i64)> = sqlx::query_as(
            "SELECT format, data, updated_at FROM ink
             WHERE user_id = ? AND edition_id = ? AND page = ? AND deleted = 0",
        )
        .bind(&user.user_id)
        .bind(&id)
        .bind(page)
        .fetch_optional(&state.db)
        .await?;
        if let Some((format, data, updated_at)) = row {
            bytes += data.len();
            out.push(serde_json::json!({
                "page": page, "format": format, "updated_at": updated_at,
                "data": base64::engine::general_purpose::STANDARD.encode(&data),
            }));
        }
    }
    Ok(Json(serde_json::json!({ "pages": out, "more": more })))
}

/// One page's drawing, exactly as the client stored it. The list of pages
/// that have ink comes from sync pull.
async fn edition_ink(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, page)): Path<(String, i64)>,
) -> ApiResult<Response> {
    let (format, data): (String, Vec<u8>) = sqlx::query_as(
        "SELECT format, data FROM ink
         WHERE user_id = ? AND edition_id = ? AND page = ? AND deleted = 0",
    )
    .bind(&user.user_id)
    .bind(&id)
    .bind(page)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let format = HeaderValue::from_str(&format).unwrap_or(HeaderValue::from_static("unknown"));
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-cache"),
            ),
            (HeaderName::from_static("x-ink-format"), format),
        ],
        data,
    )
        .into_response())
}

// ---------------------------------------------------------------- alignment

/// Largest alignment map accepted (a long book aligned sentence by sentence
/// is a few megabytes of JSON).
const MAX_ALIGNMENT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Serialize, sqlx::FromRow)]
struct AlignmentMeta {
    ebook_edition_id: String,
    audio_edition_id: String,
    format: String,
    size: i64,
    updated_at: i64,
}

#[derive(Deserialize)]
struct AlignmentIn {
    /// Names the layout of `map`, so readers know whether they understand it.
    format: String,
    map: serde_json::Value,
}

/// Alignment maps that involve this edition, without the maps themselves.
async fn edition_alignments(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<AlignmentMeta>>> {
    let rows = sqlx::query_as(
        "SELECT ebook_edition_id, audio_edition_id, format, LENGTH(map) AS size, updated_at
         FROM alignment WHERE (ebook_edition_id = ?1 OR audio_edition_id = ?1) AND NOT differs
         ORDER BY updated_at DESC",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

async fn get_alignment(
    State(state): State<AppState>,
    _user: AuthUser,
    Path((ebook, audio)): Path<(String, String)>,
) -> ApiResult<Response> {
    let (format, map, updated_at): (String, Vec<u8>, i64) = sqlx::query_as(
        "SELECT format, map, updated_at FROM alignment
         WHERE ebook_edition_id = ? AND audio_edition_id = ?",
    )
    .bind(&ebook)
    .bind(&audio)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    // Assemble the reply by hand so a large stored map is not parsed and
    // re-serialised on every download.
    let mut body = Vec::with_capacity(map.len() + 256);
    body.extend_from_slice(
        serde_json::json!({
            "ebook_edition_id": ebook,
            "audio_edition_id": audio,
            "format": format,
            "updated_at": updated_at,
        })
        .to_string()
        .trim_end_matches('}')
        .as_bytes(),
    );
    body.extend_from_slice(b",\"map\":");
    body.extend_from_slice(&map);
    body.push(b'}');
    Ok((
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )],
        body,
    )
        .into_response())
}

async fn edition_kind(state: &AppState, id: &str) -> ApiResult<String> {
    let (kind,): (String,) = sqlx::query_as("SELECT kind FROM edition WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| ApiError::bad_request(format!("unknown edition {id}")))?;
    Ok(kind)
}

/// Store or replace the map for an ebook/audiobook pair (administrators).
async fn put_alignment(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path((ebook, audio)): Path<(String, String)>,
    Json(body): Json<AlignmentIn>,
) -> ApiResult<StatusCode> {
    if body.format.trim().is_empty() || body.format.len() > 64 {
        return Err(ApiError::bad_request("format must be 1 to 64 characters"));
    }
    if edition_kind(&state, &ebook).await? == "audio" {
        return Err(ApiError::bad_request(
            "the first edition must be an EPUB or PDF",
        ));
    }
    if edition_kind(&state, &audio).await? != "audio" {
        return Err(ApiError::bad_request(
            "the second edition must be an audiobook",
        ));
    }
    sqlx::query(
        "INSERT INTO alignment (ebook_edition_id, audio_edition_id, format, map, updated_at, differs)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (ebook_edition_id, audio_edition_id) DO UPDATE SET
            format = excluded.format, map = excluded.map, updated_at = excluded.updated_at,
            differs = excluded.differs",
    )
    .bind(&ebook)
    .bind(&audio)
    .bind(body.format.trim())
    .bind(body.map.to_string().into_bytes())
    .bind(crate::now_ms())
    .bind(body.map.get("loose") == Some(&serde_json::Value::Bool(true)))
    .execute(&state.db)
    .await?;
    // Editions say what they are lined up with, so the library changed.
    crate::enrich::announce(&state).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_alignment(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path((ebook, audio)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let done =
        sqlx::query("DELETE FROM alignment WHERE ebook_edition_id = ? AND audio_edition_id = ?")
            .bind(&ebook)
            .bind(&audio)
            .execute(&state.db)
            .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    // Taken away on purpose: not made again until somebody asks.
    crate::align::skip(&state.db, &ebook, &audio).await?;
    crate::enrich::announce(&state).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------- manual edits

const WORK_COLUMNS: &str = "id, title, sort_title, authors, series, series_index, description, \
     language, cover_edition_id, cover_version, locked, created_at, updated_at";

async fn load_work(state: &AppState, id: &str) -> ApiResult<WorkOut> {
    let row: WorkRow = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {WORK_COLUMNS} FROM work WHERE id = ?"
    )))
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let rows: Vec<EditionRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {EDITION_COLUMNS} FROM edition
         WHERE work_id = ? AND missing_since IS NULL ORDER BY added_at, id"
    )))
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let mut editions = Vec::with_capacity(rows.len());
    for r in rows {
        editions.push(with_details(state, r.into()).await?);
    }
    Ok(work_out(row, editions))
}

/// Works by id, in the order asked for, with their editions that are on
/// disk. Ids that are unknown, or whose editions are all missing, are left
/// out.
pub(crate) async fn works_by_ids(state: &AppState, ids: &[String]) -> sqlx::Result<Vec<WorkOut>> {
    let list = serde_json::to_string(ids).unwrap_or_else(|_| "[]".into());
    let rows: Vec<WorkRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {WORK_COLUMNS} FROM work WHERE id IN (SELECT value FROM json_each(?))"
    )))
    .bind(&list)
    .fetch_all(&state.db)
    .await?;
    let editions: Vec<EditionRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {EDITION_COLUMNS} FROM edition
         WHERE missing_since IS NULL AND work_id IN (SELECT value FROM json_each(?))
         ORDER BY added_at, id"
    )))
    .bind(&list)
    .fetch_all(&state.db)
    .await?;
    let mut by_work: HashMap<String, Vec<EditionOut>> = HashMap::new();
    for e in editions {
        by_work.entry(e.work_id.clone()).or_default().push(e.into());
    }
    let mut works: HashMap<String, WorkOut> = rows
        .into_iter()
        .filter_map(|w| {
            let editions = by_work.remove(&w.id)?;
            Some((w.id.clone(), work_out(w, editions)))
        })
        .collect();
    Ok(ids.iter().filter_map(|id| works.remove(id)).collect())
}

async fn library_changed(state: &AppState) -> ApiResult<()> {
    let version = db::bump_library_version(&state.db).await?;
    let _ = state.events.send(crate::Event::Library { version });
    Ok(())
}

fn text_field(value: &serde_json::Value, name: &str, nullable: bool) -> ApiResult<Option<String>> {
    match value {
        serde_json::Value::Null if nullable => Ok(None),
        serde_json::Value::String(s) if !s.trim().is_empty() => Ok(Some(s.trim().to_string())),
        serde_json::Value::String(_) if nullable => Ok(None),
        _ => Err(ApiError::bad_request(format!(
            "{name} must be a non-empty string"
        ))),
    }
}

/// Correct a work's details (administrators). Only the fields present in
/// the body change. Editing locks the work so scans keep the correction;
/// send `{"locked": false}` to hand it back to the scanner.
async fn patch_work(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Map<String, serde_json::Value>>,
) -> ApiResult<Json<WorkOut>> {
    let current = load_work(&state, &id).await?;
    let mut title = current.title;
    let mut sort_title = current.sort_title;
    let mut authors = current.authors;
    let mut series = current.series;
    let mut series_index = current.series_index;
    let mut description = current.description;
    let mut language = current.language;
    let mut locked = true;
    let mut sort_given = false;

    for (key, value) in &body {
        match key.as_str() {
            "title" => {
                title = text_field(value, "title", false)?.unwrap_or_default();
            }
            "sort_title" => {
                sort_title = text_field(value, "sort_title", false)?
                    .unwrap_or_default()
                    .to_lowercase();
                sort_given = true;
            }
            "authors" => {
                authors = serde_json::from_value::<Vec<String>>(value.clone())
                    .map_err(|_| ApiError::bad_request("authors must be a list of strings"))?
                    .iter()
                    .map(|a| a.trim().to_string())
                    .filter(|a| !a.is_empty())
                    .collect();
            }
            "series" => series = text_field(value, "series", true)?,
            "series_index" => {
                series_index =
                    match value {
                        serde_json::Value::Null => None,
                        v => Some(v.as_f64().ok_or_else(|| {
                            ApiError::bad_request("series_index must be a number")
                        })?),
                    }
            }
            "description" => description = text_field(value, "description", true)?,
            "language" => language = text_field(value, "language", true)?,
            "locked" => {
                locked = value
                    .as_bool()
                    .ok_or_else(|| ApiError::bad_request("locked must be true or false"))?;
            }
            other => return Err(ApiError::bad_request(format!("unknown field {other}"))),
        }
    }
    if body.contains_key("title") && !sort_given {
        sort_title = crate::scanner::naming::sort_title(&title);
    }
    if series.is_none() {
        series_index = None;
    }
    sqlx::query(
        "UPDATE work SET title = ?, sort_title = ?, authors = ?, series = ?, series_index = ?,
                         description = ?, language = ?, locked = ?, updated_at = ? WHERE id = ?",
    )
    .bind(&title)
    .bind(&sort_title)
    .bind(serde_json::to_string(&authors).unwrap_or_else(|_| "[]".into()))
    .bind(&series)
    .bind(series_index)
    .bind(&description)
    .bind(&language)
    .bind(locked)
    .bind(crate::now_ms())
    .bind(&id)
    .execute(&state.db)
    .await?;
    library_changed(&state).await?;
    Ok(Json(load_work(&state, &id).await?))
}

#[derive(Serialize)]
struct LookupOut {
    #[serde(flatten)]
    outcome: crate::enrich::Outcome,
    work: WorkOut,
}

/// Look one work up in the online catalogue now (administrators), also if
/// it was tried before or was corrected by hand. Only blanks are filled.
async fn look_up_work(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
) -> ApiResult<Json<LookupOut>> {
    if !state.config.metadata_lookup {
        return Err(ApiError::bad_request(
            "metadata lookup is off; set METADATA_LOOKUP=openlibrary",
        ));
    }
    load_work(&state, &id).await?;
    let outcome = crate::enrich::look_up(&state, &id).await.map_err(|e| {
        tracing::warn!("metadata lookup failed: {e:#}");
        ApiError::Unavailable("the online catalogue could not be reached".into())
    })?;
    if outcome.description || outcome.cover {
        crate::enrich::announce(&state).await?;
    }
    Ok(Json(LookupOut {
        outcome,
        work: load_work(&state, &id).await?,
    }))
}

#[derive(Deserialize)]
struct MoveIn {
    /// The work to join; `null` gives the edition a work of its own.
    work_id: Option<String>,
}

/// Fix grouping by hand (administrators): attach an edition to another work
/// (for example an audiobook whose title differs from its ebook's), or split
/// it out into a new work. The edition then stays where it was put.
async fn move_edition(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    Json(body): Json<MoveIn>,
) -> ApiResult<Json<WorkOut>> {
    let (old_work_id, path): (String, String) =
        sqlx::query_as("SELECT work_id, path FROM edition WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(ApiError::NotFound)?;
    // A book split out on its own is named by its own file, not by the
    // work it was wrongly filed under.
    let own = match &body.work_id {
        Some(_) => None,
        None => crate::scanner::own_details(&state, &path)
            .await
            .unwrap_or_else(|e| {
                tracing::warn!("reading {path} for its own details: {e:#}");
                None
            }),
    };
    let now = crate::now_ms();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let target = match body.work_id {
        Some(work_id) => {
            let exists: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM work WHERE id = ?")
                .bind(&work_id)
                .fetch_optional(&mut *tx)
                .await?;
            if exists.is_none() {
                return Err(ApiError::bad_request("unknown work"));
            }
            work_id
        }
        None => {
            // Under a key no scan will match, so it stays a work of its own.
            let new_id = crate::new_id();
            match own {
                Some(own) => {
                    sqlx::query(
                        "INSERT INTO work (id, title, sort_title, authors, series, series_index,
                                           description, language, match_key, locked,
                                           created_at, updated_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
                    )
                    .bind(&new_id)
                    .bind(&own.title)
                    .bind(crate::scanner::naming::sort_title(&own.title))
                    .bind(serde_json::to_string(&own.authors).unwrap_or_else(|_| "[]".into()))
                    .bind(&own.series)
                    .bind(own.series_index)
                    .bind(&own.description)
                    .bind(&own.language)
                    .bind(format!("manual|{new_id}"))
                    .bind(now)
                    .bind(now)
                    .execute(&mut *tx)
                    .await?;
                }
                // The file cannot be read just now: a copy of the old
                // work's details, to be corrected by hand.
                None => {
                    sqlx::query(
                        "INSERT INTO work (id, title, sort_title, authors, series, series_index,
                                           description, language, match_key, locked,
                                           created_at, updated_at)
                         SELECT ?, title, sort_title, authors, series, series_index, description,
                                language, ?, 1, ?, ? FROM work WHERE id = ?",
                    )
                    .bind(&new_id)
                    .bind(format!("manual|{new_id}"))
                    .bind(now)
                    .bind(now)
                    .bind(&old_work_id)
                    .execute(&mut *tx)
                    .await?;
                }
            }
            new_id
        }
    };
    sqlx::query("UPDATE edition SET work_id = ?, work_locked = 1, updated_at = ? WHERE id = ?")
        .bind(&target)
        .bind(now)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    // If that was the old work's only book, the work goes; what people
    // filed under it (shelves, ratings, collections) goes with the book
    // rather than being lost.
    if old_work_id != target {
        // Taken apart by hand: no scan and no suggestion puts them together
        // again.
        type Kept = (String, bool, bool, bool);
        let apart: Vec<Kept> = sqlx::query_as(
            "SELECT id, kind = 'audio', id = ?, kind = 'pdf' FROM edition WHERE work_id = ? OR id = ?",
        )
        .bind(&id)
        .bind(&old_work_id)
        .bind(&id)
        .fetch_all(&mut *tx)
        .await?;
        let of = |audio: bool| -> Vec<String> {
            // One side is the edition that left, the other what it left behind.
            let moved_is_audio = apart.iter().any(|(_, a, moved, _)| *moved && *a);
            apart
                .iter()
                .filter(|(_, a, moved, _)| *a == audio && *moved == (audio == moved_is_audio))
                .map(|(id, ..)| id.clone())
                .collect()
        };
        crate::pairs::refuse(&mut *tx, &of(false), &of(true), now).await?;
        // The same for an EPUB and a PDF: the PDF takes the audiobook's place.
        let page = |pdf: bool| -> Vec<String> {
            let moved_is_pdf = apart.iter().any(|(_, _, moved, p)| *moved && *p);
            apart
                .iter()
                .filter(|(_, audio, moved, p)| {
                    !audio && *p == pdf && *moved == (pdf == moved_is_pdf)
                })
                .map(|(id, ..)| id.clone())
                .collect()
        };
        if apart.iter().any(|(_, audio, moved, _)| *moved && !audio) {
            crate::pairs::refuse(&mut *tx, &page(false), &page(true), now).await?;
        }
        crate::pairs::forget_refusals(&mut *tx, &target).await?;
        let (left,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM edition WHERE work_id = ?")
            .bind(&old_work_id)
            .fetch_one(&mut *tx)
            .await?;
        if left == 0 {
            crate::scanner::absorb(&mut tx, &target, &old_work_id, now, true).await?;
        }
    }
    tx.commit().await?;
    crate::scanner::tidy(&state).await?;
    library_changed(&state).await?;
    Ok(Json(load_work(&state, &target).await?))
}

/// Let the scanner group this edition again on its next forced scan.
async fn unpin_edition(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let done = sqlx::query("UPDATE edition SET work_locked = 0 WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ covers

/// The largest picture accepted as a cover.
const MAX_COVER_BYTES: usize = 20 * 1024 * 1024;

/// The edition that carries a work's cover: the one `scanner::tidy` picks
/// once it has a cover (a book before an audiobook, the oldest first).
const COVER_CARRIER: &str = "SELECT id FROM edition WHERE work_id = ? AND missing_since IS NULL
     ORDER BY CASE kind WHEN 'epub' THEN 0 WHEN 'pdf' THEN 1 ELSE 2 END, added_at, id LIMIT 1";

/// Give a work a cover of your choosing (administrators). The body is the
/// picture itself: JPEG, PNG, WebP or GIF. It stays through rescans.
async fn put_work_cover(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    body: axum::body::Bytes,
) -> ApiResult<Json<WorkOut>> {
    load_work(&state, &id).await?;
    if body.is_empty() {
        return Err(ApiError::bad_request("the request body must be a picture"));
    }
    let rendered = tokio::task::spawn_blocking(move || covers::render_bytes(&body))
        .await
        .map_err(|e| ApiError::Internal(e.into()))?
        .map_err(|_| {
            ApiError::bad_request(
                "that is not a picture the server can read (JPEG, PNG, WebP or GIF)",
            )
        })?;
    let (edition_id,): (String,) = sqlx::query_as(COVER_CARRIER)
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    let covers_dir = state.config.covers_dir();
    let carrier = edition_id.clone();
    tokio::task::spawn_blocking(move || covers::store(&covers_dir, &carrier, &rendered))
        .await
        .map_err(|e| ApiError::Internal(e.into()))?
        .map_err(ApiError::Internal)?;
    let now = crate::now_ms();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query(
        "UPDATE edition SET has_cover = 1, cover_custom = 1, cover_from_lookup = 0, updated_at = ?
         WHERE id = ?",
    )
    .bind(now)
    .bind(&edition_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE work SET cover_edition_id = ?, cover_version = ?, updated_at = ? WHERE id = ?",
    )
    .bind(&edition_id)
    .bind(now)
    .bind(now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    library_changed(&state).await?;
    Ok(Json(load_work(&state, &id).await?))
}

/// Go back to the cover the files carry (administrators). The chosen
/// picture is dropped and the files are read again by a scan that starts
/// straight away; `cover_version` changes again when that scan has put the
/// file's own cover back.
async fn delete_work_cover(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
) -> ApiResult<Json<WorkOut>> {
    load_work(&state, &id).await?;
    let now = crate::now_ms();
    let chosen: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM edition WHERE work_id = ? AND cover_custom = 1")
            .bind(&id)
            .fetch_all(&state.db)
            .await?;
    if chosen.is_empty() {
        return Ok(Json(load_work(&state, &id).await?));
    }
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    // A changed modification time is what makes a scan read a file again.
    sqlx::query(
        "UPDATE edition SET cover_custom = 0, has_cover = 0, mtime = 0, updated_at = ?
         WHERE work_id = ? AND cover_custom = 1",
    )
    .bind(now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE work SET cover_version = ?, updated_at = ? WHERE id = ?")
        .bind(now)
        .bind(now)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    for (edition_id,) in chosen {
        covers::remove(&state.config.covers_dir(), &edition_id);
    }
    crate::scanner::tidy(&state).await?;
    library_changed(&state).await?;
    state.scan_trigger.notify_one();
    Ok(Json(load_work(&state, &id).await?))
}

// ------------------------------------------------------------------ merging

#[derive(Deserialize)]
struct MergeIn {
    /// The works to fold into the one in the address.
    work_ids: Vec<String>,
}

/// Join duplicates (administrators): every edition of the listed works
/// moves to this one and stays there through rescans. This work's details
/// stand and the others' fill its gaps; collections, shelves and ratings
/// follow. To undo, split an edition out again with
/// `PUT /api/editions/{id}/work`.
async fn merge_works(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    Json(body): Json<MergeIn>,
) -> ApiResult<Json<WorkOut>> {
    load_work(&state, &id).await?;
    let mut others: Vec<String> = Vec::new();
    for other in body.work_ids {
        if other != id && !others.contains(&other) {
            others.push(other);
        }
    }
    if others.is_empty() {
        return Err(ApiError::bad_request(
            "work_ids must name at least one other work",
        ));
    }
    let now = crate::now_ms();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    for other in &others {
        let exists: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM work WHERE id = ?")
            .bind(other)
            .fetch_optional(&mut *tx)
            .await?;
        if exists.is_none() {
            return Err(ApiError::bad_request(format!("unknown work {other}")));
        }
    }
    for other in &others {
        crate::scanner::absorb(&mut tx, &id, other, now, true).await?;
    }
    crate::pairs::forget_refusals(&mut *tx, &id).await?;
    sqlx::query("UPDATE work SET cover_version = ?, updated_at = ? WHERE id = ?")
        .bind(now)
        .bind(now)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    crate::scanner::tidy(&state).await?;
    library_changed(&state).await?;
    Ok(Json(load_work(&state, &id).await?))
}

// --------------------------------------------------------- series, authors

#[derive(Serialize, sqlx::FromRow)]
struct NameCount {
    name: String,
    /// Works on disk with this series or author.
    works: i64,
}

const PRESENT: &str =
    "EXISTS (SELECT 1 FROM edition e WHERE e.work_id = w.id AND e.missing_since IS NULL)";

async fn list_series(
    State(state): State<AppState>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<NameCount>>> {
    let rows = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT w.series AS name, COUNT(*) AS works FROM work w
         WHERE w.series IS NOT NULL AND {PRESENT}
         GROUP BY w.series COLLATE NOCASE ORDER BY w.series COLLATE NOCASE"
    )))
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

async fn list_authors(
    State(state): State<AppState>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<NameCount>>> {
    let rows = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT a.value AS name, COUNT(DISTINCT w.id) AS works
         FROM work w, json_each(w.authors) a
         WHERE {PRESENT}
         GROUP BY a.value COLLATE NOCASE ORDER BY a.value COLLATE NOCASE"
    )))
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Serialize)]
struct SeriesOut {
    name: String,
    /// The books in reading order: by number, then those without a number
    /// by title.
    works: Vec<WorkOut>,
}

/// One series with its books in order.
async fn get_series(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(name): Path<String>,
) -> ApiResult<Json<SeriesOut>> {
    let rows: Vec<(String, String)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT w.id, w.series FROM work w
         WHERE w.series = ? COLLATE NOCASE AND {PRESENT}
         ORDER BY w.series_index IS NULL, w.series_index, w.sort_title, w.id"
    )))
    .bind(name.trim())
    .fetch_all(&state.db)
    .await?;
    let Some((_, name)) = rows.first().cloned() else {
        return Err(ApiError::NotFound);
    };
    let ids: Vec<String> = rows.into_iter().map(|r| r.0).collect();
    Ok(Json(SeriesOut {
        name,
        works: works_by_ids(&state, &ids).await?,
    }))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/works", get(list_works))
        .route("/works/{id}", get(get_work).patch(patch_work))
        .route("/series", get(list_series))
        .route("/series/{name}", get(get_series))
        .route("/works/{id}/merge", axum::routing::post(merge_works))
        .route("/authors", get(list_authors))
        .route(
            "/editions/{id}/work",
            axum::routing::put(move_edition).delete(unpin_edition),
        )
        .route(
            "/works/{id}/cover",
            get(work_cover)
                .put(put_work_cover)
                .delete(delete_work_cover)
                .layer(DefaultBodyLimit::max(MAX_COVER_BYTES)),
        )
        .route("/works/{id}/lookup", axum::routing::post(look_up_work))
        .route(
            "/editions/{id}",
            get(get_edition).delete(crate::upload::remove_edition),
        )
        .route("/editions/{id}/cover", get(edition_cover))
        .route("/editions/{id}/file", get(edition_file))
        .route("/editions/{id}/tracks/{index}", get(edition_track))
        .route("/editions/{id}/ink", get(edition_ink_batch))
        .route("/editions/{id}/ink/{page}", get(edition_ink))
        .route("/editions/{id}/alignments", get(edition_alignments))
        .route(
            "/alignments/{ebook_edition_id}/{audio_edition_id}",
            get(get_alignment)
                .put(put_alignment)
                .delete(delete_alignment)
                .layer(DefaultBodyLimit::max(MAX_ALIGNMENT_BYTES)),
        )
        .route("/library/scan", get(scan_status).post(start_scan))
        .route("/library/problems", get(list_problems))
}

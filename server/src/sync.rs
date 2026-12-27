//! Offline-first sync: clients push batches of changed rows, the server
//! merges them (last write wins), logs each accepted change with a sequence
//! number, and clients pull everything after the last sequence they saw.

use axum::{
    extract::{
        ws::{Message, WebSocket},
        DefaultBodyLimit, Query, State, WebSocketUpgrade,
    },
    http::HeaderMap,
    response::Response,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Sqlite, SqlitePool, Transaction};
use tokio::sync::broadcast::error::RecvError;

use crate::{
    auth::{authenticate_token, AuthUser},
    db,
    error::{ApiError, ApiResult},
    now_ms, AppState, Event,
};

/// Client timestamps further ahead of the server clock than this are refused,
/// so a wrong device clock cannot pin a row forever.
pub const MAX_FUTURE_MS: i64 = 86_400_000;
const MAX_BATCH: usize = 2000;
const MAX_LOCATOR_BYTES: usize = 32 * 1024;
const MAX_TEXT_BYTES: usize = 256 * 1024;
/// One page's drawing, decoded.
const MAX_INK_BYTES: usize = 8 * 1024 * 1024;
/// Largest PNG preview of one page of ink.
const MAX_INK_PREVIEW_BYTES: usize = 2 * 1024 * 1024;
/// A whole push request; a few pages of dense ink must fit.
const MAX_PUSH_BYTES: usize = 48 * 1024 * 1024;
const MAX_COLLECTION_WORKS: usize = 10_000;
const MAX_NAME_CHARS: usize = 200;
const DEFAULT_PULL_LIMIT: i64 = 500;
const MAX_PULL_LIMIT: i64 = 2000;

// --------------------------------------------------------------- merge rule

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// The incoming row replaces whatever is stored.
    Applied,
    /// The stored row is as new or newer and is kept.
    Stale,
    /// The incoming row is refused.
    Rejected(&'static str),
}

/// The whole merge rule. `shared/sync-vectors.json` pins its behaviour for
/// every implementation (this one and the apps').
pub fn decide(stored_updated_at: Option<i64>, incoming_updated_at: i64, now: i64) -> Decision {
    if incoming_updated_at < 0 {
        return Decision::Rejected("invalid_timestamp");
    }
    if incoming_updated_at > now.saturating_add(MAX_FUTURE_MS) {
        return Decision::Rejected("clock_too_far_ahead");
    }
    match stored_updated_at {
        Some(stored) if incoming_updated_at <= stored => Decision::Stale,
        _ => Decision::Applied,
    }
}

// ------------------------------------------------------------------- shapes

#[derive(Debug, Deserialize)]
pub struct ProgressIn {
    pub edition_id: String,
    pub locator: Value,
    pub percent: f64,
    #[serde(default)]
    pub finished: bool,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Clone)]
pub struct ProgressOut {
    pub edition_id: String,
    pub locator: Value,
    pub percent: f64,
    pub finished: bool,
    pub updated_at: i64,
    pub server_updated_at: i64,
    pub device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AnnotationIn {
    pub id: String,
    pub edition_id: String,
    pub kind: String,
    pub locator: Value,
    pub text: Option<String>,
    pub color: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct AnnotationOut {
    pub id: String,
    pub edition_id: String,
    pub kind: String,
    pub locator: Value,
    pub text: Option<String>,
    pub color: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub server_updated_at: i64,
    pub deleted: bool,
    pub device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct InkIn {
    pub edition_id: String,
    /// 0-based page index.
    pub page: i64,
    /// What `data` is, for example `pencilkit`.
    pub format: Option<String>,
    /// The drawing, base64. Not needed when `deleted`.
    pub data: Option<String>,
    /// Optional picture of the drawing: a transparent PNG, base64, for apps
    /// that cannot read `format`.
    pub preview: Option<String>,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

/// Ink rows travel without their drawing; fetch it from
/// `/api/editions/{id}/ink/{page}` when needed.
#[derive(Debug, Serialize, Clone, sqlx::FromRow)]
pub struct InkOut {
    pub edition_id: String,
    pub page: i64,
    pub format: String,
    /// Bytes of the stored drawing.
    pub size: i64,
    /// Bytes of the stored PNG preview; 0 when there is none.
    pub preview_size: i64,
    pub updated_at: i64,
    pub server_updated_at: i64,
    pub deleted: bool,
    pub device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CollectionIn {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub work_ids: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct CollectionOut {
    pub id: String,
    pub name: String,
    pub work_ids: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub server_updated_at: i64,
    pub deleted: bool,
    pub device_id: Option<String>,
}

/// One unbroken stretch of reading or listening on one device.
#[derive(Debug, Deserialize)]
pub struct SessionIn {
    pub id: String,
    pub edition_id: String,
    /// `read` or `listen`.
    pub kind: String,
    pub started_at: i64,
    /// Time spent, by the clock on the wall: an hour of listening at double
    /// speed is an hour.
    pub duration_ms: i64,
    /// The reader's own calendar day the session began on, `2026-12-15`.
    /// Left out, the day in UTC is used.
    pub day: Option<String>,
    /// Characters on the pages that were read, not leafed through, and how
    /// long those pages took. Left out by apps that do not measure it.
    #[serde(default)]
    pub chars: i64,
    #[serde(default)]
    pub chars_ms: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Debug, Serialize, Clone, sqlx::FromRow)]
pub struct SessionOut {
    pub id: String,
    /// `null` once the book has left the library.
    pub edition_id: Option<String>,
    pub kind: String,
    pub started_at: i64,
    pub duration_ms: i64,
    pub day: String,
    pub chars: i64,
    pub chars_ms: i64,
    pub updated_at: i64,
    pub server_updated_at: i64,
    pub deleted: bool,
    pub device_id: Option<String>,
}

/// What a person says about a book as a whole.
#[derive(Debug, Deserialize)]
pub struct StateIn {
    pub work_id: String,
    /// `want`, `reading`, `finished`, `dropped`, or `null` for no shelf.
    pub status: Option<String>,
    /// 0.5 to 5 in half stars, or `null`.
    pub rating: Option<f64>,
    /// When it was finished, if known.
    pub finished_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Clone)]
pub struct StateOut {
    pub work_id: String,
    pub status: Option<String>,
    pub rating: Option<f64>,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
    pub server_updated_at: i64,
    pub device_id: Option<String>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct StateRow {
    pub work_id: String,
    pub status: Option<String>,
    pub rating: Option<i64>,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
    pub server_updated_at: i64,
    pub device_id: Option<String>,
}

impl From<StateRow> for StateOut {
    fn from(r: StateRow) -> Self {
        Self {
            work_id: r.work_id,
            status: r.status,
            rating: r.rating.map(|half_stars| half_stars as f64 / 2.0),
            finished_at: r.finished_at,
            updated_at: r.updated_at,
            server_updated_at: r.server_updated_at,
            device_id: r.device_id,
        }
    }
}

pub(crate) const STATE_COLUMNS: &str =
    "work_id, status, rating, finished_at, updated_at, server_updated_at, device_id";

#[derive(Debug, Deserialize, Default)]
pub struct PushIn {
    #[serde(default)]
    pub progress: Vec<ProgressIn>,
    #[serde(default)]
    pub annotations: Vec<AnnotationIn>,
    #[serde(default)]
    pub ink: Vec<InkIn>,
    #[serde(default)]
    pub collections: Vec<CollectionIn>,
    #[serde(default)]
    pub sessions: Vec<SessionIn>,
    #[serde(default)]
    pub states: Vec<StateIn>,
}

impl PushIn {
    fn len(&self) -> usize {
        self.progress.len()
            + self.annotations.len()
            + self.ink.len()
            + self.collections.len()
            + self.sessions.len()
            + self.states.len()
    }
}

#[derive(Debug, Serialize)]
pub struct ItemResult<T> {
    /// `edition_id` for progress, `id` for annotations.
    pub id: String,
    /// `applied`, `stale` or `rejected`.
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    /// The row the server holds after the merge (absent when rejected and
    /// nothing is stored).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<T>,
}

#[derive(Debug, Serialize)]
pub struct PushOut {
    /// The user's latest sequence number after this push.
    pub seq: i64,
    pub progress: Vec<ItemResult<ProgressOut>>,
    pub annotations: Vec<ItemResult<AnnotationOut>>,
    /// Ink ids are `<edition_id>:<page>`.
    pub ink: Vec<ItemResult<InkOut>>,
    pub collections: Vec<ItemResult<CollectionOut>>,
    pub sessions: Vec<ItemResult<SessionOut>>,
    /// State ids are work ids.
    pub states: Vec<ItemResult<StateOut>>,
}

impl PushOut {
    fn anything_applied(&self) -> bool {
        fn any<T>(results: &[ItemResult<T>]) -> bool {
            results.iter().any(|r| r.status == "applied")
        }
        any(&self.progress)
            || any(&self.annotations)
            || any(&self.ink)
            || any(&self.collections)
            || any(&self.sessions)
            || any(&self.states)
    }
}

#[derive(Debug, Serialize)]
pub struct PullOut {
    pub progress: Vec<ProgressOut>,
    pub annotations: Vec<AnnotationOut>,
    pub ink: Vec<InkOut>,
    pub collections: Vec<CollectionOut>,
    pub sessions: Vec<SessionOut>,
    pub states: Vec<StateOut>,
    /// Pass this as `since` on the next pull.
    pub seq: i64,
    pub has_more: bool,
    /// Changes whenever the library index changes; refetch works when it moves.
    pub library_version: i64,
    /// Which line of history `seq` belongs to. It changes when the server is
    /// restored from a backup or set up afresh: see "After a restore" in
    /// docs/api.md.
    pub history: String,
}

// ------------------------------------------------------------------ storage

type ProgressRow = (String, String, f64, bool, i64, i64, Option<String>);

fn progress_from_row(r: ProgressRow) -> ProgressOut {
    ProgressOut {
        edition_id: r.0,
        locator: serde_json::from_str(&r.1).unwrap_or(Value::Null),
        percent: r.2,
        finished: r.3,
        updated_at: r.4,
        server_updated_at: r.5,
        device_id: r.6,
    }
}

const PROGRESS_COLUMNS: &str =
    "edition_id, locator, percent, finished, updated_at, server_updated_at, device_id";

async fn load_progress(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &str,
    edition_id: &str,
) -> sqlx::Result<Option<ProgressOut>> {
    let row: Option<ProgressRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {PROGRESS_COLUMNS} FROM progress WHERE user_id = ? AND edition_id = ?"
    )))
    .bind(user_id)
    .bind(edition_id)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(row.map(progress_from_row))
}

#[derive(sqlx::FromRow)]
pub(crate) struct AnnotationRow {
    id: String,
    user_id: String,
    edition_id: String,
    kind: String,
    locator: String,
    text: Option<String>,
    color: Option<String>,
    created_at: i64,
    updated_at: i64,
    server_updated_at: i64,
    deleted: bool,
    device_id: Option<String>,
}

impl From<AnnotationRow> for AnnotationOut {
    fn from(r: AnnotationRow) -> Self {
        Self {
            id: r.id,
            edition_id: r.edition_id,
            kind: r.kind,
            locator: serde_json::from_str(&r.locator).unwrap_or(Value::Null),
            text: r.text,
            color: r.color,
            created_at: r.created_at,
            updated_at: r.updated_at,
            server_updated_at: r.server_updated_at,
            deleted: r.deleted,
            device_id: r.device_id,
        }
    }
}

async fn edition_exists(tx: &mut Transaction<'_, Sqlite>, id: &str) -> sqlx::Result<bool> {
    let row: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM edition WHERE id = ?")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?;
    Ok(row.is_some())
}

async fn log_change(
    tx: &mut Transaction<'_, Sqlite>,
    user: &AuthUser,
    entity: &str,
    entity_id: &str,
    op: &str,
    now: i64,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO change_log (user_id, entity, entity_id, op, device_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&user.user_id)
    .bind(entity)
    .bind(entity_id)
    .bind(op)
    .bind(&user.device_id)
    .bind(now)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

fn locator_json(locator: &Value) -> Result<String, &'static str> {
    if !locator.is_object() {
        return Err("locator_not_an_object");
    }
    let s = locator.to_string();
    if s.len() > MAX_LOCATOR_BYTES {
        return Err("locator_too_large");
    }
    Ok(s)
}

fn rejected<T>(id: &str, reason: &'static str, current: Option<T>) -> ItemResult<T> {
    ItemResult {
        id: id.to_string(),
        status: "rejected",
        reason: Some(reason),
        current,
    }
}

async fn push_progress(
    tx: &mut Transaction<'_, Sqlite>,
    user: &AuthUser,
    item: ProgressIn,
    now: i64,
) -> sqlx::Result<ItemResult<ProgressOut>> {
    let id = item.edition_id.clone();
    let stored = load_progress(tx, &user.user_id, &id).await?;
    let locator = match locator_json(&item.locator) {
        Ok(l) => l,
        Err(reason) => return Ok(rejected(&id, reason, stored)),
    };
    if !item.percent.is_finite() || !(0.0..=1.0).contains(&item.percent) {
        return Ok(rejected(&id, "percent_out_of_range", stored));
    }
    if !edition_exists(tx, &id).await? {
        return Ok(rejected(&id, "unknown_edition", None));
    }
    match decide(stored.as_ref().map(|s| s.updated_at), item.updated_at, now) {
        Decision::Rejected(reason) => Ok(rejected(&id, reason, stored)),
        Decision::Stale => Ok(ItemResult {
            id,
            status: "stale",
            reason: None,
            current: stored,
        }),
        Decision::Applied => {
            sqlx::query(
                "INSERT INTO progress
                    (user_id, edition_id, locator, percent, finished, updated_at, server_updated_at, device_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (user_id, edition_id) DO UPDATE SET
                    locator = excluded.locator, percent = excluded.percent,
                    finished = excluded.finished, updated_at = excluded.updated_at,
                    server_updated_at = excluded.server_updated_at, device_id = excluded.device_id",
            )
            .bind(&user.user_id)
            .bind(&id)
            .bind(locator)
            .bind(item.percent)
            .bind(item.finished)
            .bind(item.updated_at)
            .bind(now)
            .bind(&user.device_id)
            .execute(&mut **tx)
            .await?;
            log_change(tx, user, "progress", &id, "upsert", now).await?;
            let current = load_progress(tx, &user.user_id, &id).await?;
            Ok(ItemResult {
                id,
                status: "applied",
                reason: None,
                current,
            })
        }
    }
}

async fn push_annotation(
    tx: &mut Transaction<'_, Sqlite>,
    user: &AuthUser,
    item: AnnotationIn,
    now: i64,
) -> sqlx::Result<ItemResult<AnnotationOut>> {
    let Ok(uuid) = uuid::Uuid::parse_str(&item.id) else {
        return Ok(rejected(&item.id, "id_not_a_uuid", None));
    };
    let id = uuid.to_string();
    let stored: Option<AnnotationRow> = sqlx::query_as("SELECT * FROM annotation WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut **tx)
        .await?;
    if let Some(row) = &stored {
        // Never reveal or touch another user's annotation.
        if row.user_id != user.user_id {
            return Ok(rejected(&id, "id_in_use", None));
        }
    }
    let stored_at = stored.as_ref().map(|s| s.updated_at);
    let stored: Option<AnnotationOut> = stored.map(Into::into);

    if !["highlight", "note", "bookmark"].contains(&item.kind.as_str()) {
        return Ok(rejected(&id, "unknown_kind", stored));
    }
    let locator = match locator_json(&item.locator) {
        Ok(l) => l,
        Err(reason) => return Ok(rejected(&id, reason, stored)),
    };
    if item.text.as_ref().is_some_and(|t| t.len() > MAX_TEXT_BYTES) {
        return Ok(rejected(&id, "text_too_large", stored));
    }
    if !edition_exists(tx, &item.edition_id).await? {
        return Ok(rejected(&id, "unknown_edition", stored));
    }
    match decide(stored_at, item.updated_at, now) {
        Decision::Rejected(reason) => Ok(rejected(&id, reason, stored)),
        Decision::Stale => Ok(ItemResult {
            id,
            status: "stale",
            reason: None,
            current: stored,
        }),
        Decision::Applied => {
            sqlx::query(
                "INSERT INTO annotation
                    (id, user_id, edition_id, kind, locator, text, color, created_at, updated_at,
                     server_updated_at, deleted, device_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET
                    edition_id = excluded.edition_id, kind = excluded.kind,
                    locator = excluded.locator, text = excluded.text, color = excluded.color,
                    updated_at = excluded.updated_at,
                    server_updated_at = excluded.server_updated_at,
                    deleted = excluded.deleted, device_id = excluded.device_id",
            )
            .bind(&id)
            .bind(&user.user_id)
            .bind(&item.edition_id)
            .bind(&item.kind)
            .bind(locator)
            .bind(&item.text)
            .bind(&item.color)
            .bind(item.created_at)
            .bind(item.updated_at)
            .bind(now)
            .bind(item.deleted)
            .bind(&user.device_id)
            .execute(&mut **tx)
            .await?;
            let op = if item.deleted { "delete" } else { "upsert" };
            log_change(tx, user, "annotation", &id, op, now).await?;
            let current: Option<AnnotationRow> =
                sqlx::query_as("SELECT * FROM annotation WHERE id = ?")
                    .bind(&id)
                    .fetch_optional(&mut **tx)
                    .await?;
            Ok(ItemResult {
                id,
                status: "applied",
                reason: None,
                current: current.map(Into::into),
            })
        }
    }
}

pub(crate) const INK_COLUMNS: &str = "edition_id, page, format, LENGTH(data) AS size, \
     COALESCE(LENGTH(preview), 0) AS preview_size, updated_at, server_updated_at, deleted, device_id";

async fn load_ink(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &str,
    edition_id: &str,
    page: i64,
) -> sqlx::Result<Option<InkOut>> {
    sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {INK_COLUMNS} FROM ink WHERE user_id = ? AND edition_id = ? AND page = ?"
    )))
    .bind(user_id)
    .bind(edition_id)
    .bind(page)
    .fetch_optional(&mut **tx)
    .await
}

pub fn ink_id(edition_id: &str, page: i64) -> String {
    format!("{edition_id}:{page}")
}

async fn push_ink(
    tx: &mut Transaction<'_, Sqlite>,
    user: &AuthUser,
    item: InkIn,
    now: i64,
) -> sqlx::Result<ItemResult<InkOut>> {
    use base64::Engine;

    let id = ink_id(&item.edition_id, item.page);
    if item.page < 0 {
        return Ok(rejected(&id, "page_out_of_range", None));
    }
    let stored = load_ink(tx, &user.user_id, &item.edition_id, item.page).await?;
    let data = match (&item.data, item.deleted) {
        (_, true) => Vec::new(),
        (None, false) => return Ok(rejected(&id, "data_missing", stored)),
        (Some(encoded), false) => {
            // Check the size before decoding anything.
            if encoded.len() / 4 * 3 > MAX_INK_BYTES + 3 {
                return Ok(rejected(&id, "data_too_large", stored));
            }
            match base64::engine::general_purpose::STANDARD.decode(encoded) {
                Ok(bytes) => bytes,
                Err(_) => return Ok(rejected(&id, "data_not_base64", stored)),
            }
        }
    };
    let preview = match (&item.preview, item.deleted) {
        (Some(encoded), false) => {
            if encoded.len() / 4 * 3 > MAX_INK_PREVIEW_BYTES + 3 {
                return Ok(rejected(&id, "preview_too_large", stored));
            }
            match base64::engine::general_purpose::STANDARD.decode(encoded) {
                Ok(bytes) if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Some(bytes),
                _ => return Ok(rejected(&id, "preview_not_png", stored)),
            }
        }
        _ => None,
    };
    let format = item.format.as_deref().unwrap_or("pencilkit");
    if format.is_empty() || format.len() > 32 {
        return Ok(rejected(&id, "unknown_format", stored));
    }
    if !edition_exists(tx, &item.edition_id).await? {
        return Ok(rejected(&id, "unknown_edition", None));
    }
    match decide(stored.as_ref().map(|s| s.updated_at), item.updated_at, now) {
        Decision::Rejected(reason) => Ok(rejected(&id, reason, stored)),
        Decision::Stale => Ok(ItemResult {
            id,
            status: "stale",
            reason: None,
            current: stored,
        }),
        Decision::Applied => {
            sqlx::query(
                "INSERT INTO ink (user_id, edition_id, page, format, data, preview, updated_at,
                                  server_updated_at, deleted, device_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (user_id, edition_id, page) DO UPDATE SET
                    format = excluded.format, data = excluded.data, preview = excluded.preview,
                    updated_at = excluded.updated_at,
                    server_updated_at = excluded.server_updated_at,
                    deleted = excluded.deleted, device_id = excluded.device_id",
            )
            .bind(&user.user_id)
            .bind(&item.edition_id)
            .bind(item.page)
            .bind(format)
            .bind(data)
            .bind(preview)
            .bind(item.updated_at)
            .bind(now)
            .bind(item.deleted)
            .bind(&user.device_id)
            .execute(&mut **tx)
            .await?;
            let op = if item.deleted { "delete" } else { "upsert" };
            log_change(tx, user, "ink", &id, op, now).await?;
            let current = load_ink(tx, &user.user_id, &item.edition_id, item.page).await?;
            Ok(ItemResult {
                id,
                status: "applied",
                reason: None,
                current,
            })
        }
    }
}

#[derive(sqlx::FromRow)]
struct CollectionRow {
    id: String,
    user_id: String,
    name: String,
    work_ids: String,
    created_at: i64,
    updated_at: i64,
    server_updated_at: i64,
    deleted: bool,
    device_id: Option<String>,
}

impl From<CollectionRow> for CollectionOut {
    fn from(r: CollectionRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            work_ids: serde_json::from_str(&r.work_ids).unwrap_or_default(),
            created_at: r.created_at,
            updated_at: r.updated_at,
            server_updated_at: r.server_updated_at,
            deleted: r.deleted,
            device_id: r.device_id,
        }
    }
}

async fn push_collection(
    tx: &mut Transaction<'_, Sqlite>,
    user: &AuthUser,
    item: CollectionIn,
    now: i64,
) -> sqlx::Result<ItemResult<CollectionOut>> {
    let Ok(uuid) = uuid::Uuid::parse_str(&item.id) else {
        return Ok(rejected(&item.id, "id_not_a_uuid", None));
    };
    let id = uuid.to_string();
    let stored: Option<CollectionRow> = sqlx::query_as("SELECT * FROM collection WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut **tx)
        .await?;
    if stored
        .as_ref()
        .is_some_and(|row| row.user_id != user.user_id)
    {
        return Ok(rejected(&id, "id_in_use", None));
    }
    let stored_at = stored.as_ref().map(|s| s.updated_at);
    let stored: Option<CollectionOut> = stored.map(Into::into);

    let name = item.name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Ok(rejected(&id, "name_invalid", stored));
    }
    if item.work_ids.len() > MAX_COLLECTION_WORKS {
        return Ok(rejected(&id, "too_many_works", stored));
    }
    // Works come and go with the library, so unknown ids are stored as they
    // are; clients skip the ones they cannot find.
    let work_ids = serde_json::to_string(&item.work_ids).unwrap_or_else(|_| "[]".into());
    match decide(stored_at, item.updated_at, now) {
        Decision::Rejected(reason) => Ok(rejected(&id, reason, stored)),
        Decision::Stale => Ok(ItemResult {
            id,
            status: "stale",
            reason: None,
            current: stored,
        }),
        Decision::Applied => {
            sqlx::query(
                "INSERT INTO collection (id, user_id, name, work_ids, created_at, updated_at,
                                         server_updated_at, deleted, device_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET
                    name = excluded.name, work_ids = excluded.work_ids,
                    updated_at = excluded.updated_at,
                    server_updated_at = excluded.server_updated_at,
                    deleted = excluded.deleted, device_id = excluded.device_id",
            )
            .bind(&id)
            .bind(&user.user_id)
            .bind(name)
            .bind(work_ids)
            .bind(item.created_at)
            .bind(item.updated_at)
            .bind(now)
            .bind(item.deleted)
            .bind(&user.device_id)
            .execute(&mut **tx)
            .await?;
            let op = if item.deleted { "delete" } else { "upsert" };
            log_change(tx, user, "collection", &id, op, now).await?;
            let current: Option<CollectionRow> =
                sqlx::query_as("SELECT * FROM collection WHERE id = ?")
                    .bind(&id)
                    .fetch_optional(&mut **tx)
                    .await?;
            Ok(ItemResult {
                id,
                status: "applied",
                reason: None,
                current: current.map(Into::into),
            })
        }
    }
}

const SESSION_COLUMNS: &str =
    "id, edition_id, kind, started_at, duration_ms, day, chars, chars_ms, updated_at, \
     server_updated_at, deleted, device_id";

/// No sitting lasts longer than a day; a longer one is a stuck timer.
const MAX_SESSION_MS: i64 = 86_400_000;

async fn push_session(
    tx: &mut Transaction<'_, Sqlite>,
    user: &AuthUser,
    item: SessionIn,
    now: i64,
) -> sqlx::Result<ItemResult<SessionOut>> {
    let Ok(uuid) = uuid::Uuid::parse_str(&item.id) else {
        return Ok(rejected(&item.id, "id_not_a_uuid", None));
    };
    let id = uuid.to_string();
    let owner: Option<(String,)> =
        sqlx::query_as("SELECT user_id FROM reading_session WHERE id = ?")
            .bind(&id)
            .fetch_optional(&mut **tx)
            .await?;
    if owner.is_some_and(|(owner,)| owner != user.user_id) {
        return Ok(rejected(&id, "id_in_use", None));
    }
    let stored: Option<SessionOut> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {SESSION_COLUMNS} FROM reading_session WHERE id = ?"
    )))
    .bind(&id)
    .fetch_optional(&mut **tx)
    .await?;
    let stored_at = stored.as_ref().map(|s| s.updated_at);

    if !["read", "listen"].contains(&item.kind.as_str()) {
        return Ok(rejected(&id, "unknown_kind", stored));
    }
    if !(0..=MAX_SESSION_MS).contains(&item.duration_ms) {
        return Ok(rejected(&id, "duration_invalid", stored));
    }
    // 200 characters a second is more than anyone reads.
    let (chars, chars_ms) = match (item.chars, item.chars_ms) {
        (chars, ms) if ms > 0 && ms <= item.duration_ms && (0..=ms / 5).contains(&chars) => {
            (chars, ms)
        }
        _ => (0, 0),
    };
    if item.started_at < 0 || item.started_at > now.saturating_add(MAX_FUTURE_MS) {
        return Ok(rejected(&id, "started_at_invalid", stored));
    }
    // The reader's day is at most one day either side of the day in UTC.
    let day = match item.day {
        None => crate::stamp(item.started_at, false),
        Some(day) => {
            let near = [-MAX_SESSION_MS, 0, MAX_SESSION_MS]
                .iter()
                .any(|shift| crate::stamp(item.started_at.saturating_add(*shift), false) == day);
            if !near {
                return Ok(rejected(&id, "day_invalid", stored));
            }
            day
        }
    };
    if !edition_exists(tx, &item.edition_id).await? {
        return Ok(rejected(&id, "unknown_edition", stored));
    }
    match decide(stored_at, item.updated_at, now) {
        Decision::Rejected(reason) => Ok(rejected(&id, reason, stored)),
        Decision::Stale => Ok(ItemResult {
            id,
            status: "stale",
            reason: None,
            current: stored,
        }),
        Decision::Applied => {
            sqlx::query(
                "INSERT INTO reading_session
                    (id, user_id, edition_id, kind, started_at, duration_ms, day, chars,
                     chars_ms, updated_at, server_updated_at, deleted, device_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET
                    edition_id = excluded.edition_id, kind = excluded.kind,
                    started_at = excluded.started_at, duration_ms = excluded.duration_ms,
                    day = excluded.day, chars = excluded.chars,
                    chars_ms = excluded.chars_ms, updated_at = excluded.updated_at,
                    server_updated_at = excluded.server_updated_at,
                    deleted = excluded.deleted, device_id = excluded.device_id",
            )
            .bind(&id)
            .bind(&user.user_id)
            .bind(&item.edition_id)
            .bind(&item.kind)
            .bind(item.started_at)
            .bind(item.duration_ms)
            .bind(&day)
            .bind(chars)
            .bind(chars_ms)
            .bind(item.updated_at)
            .bind(now)
            .bind(item.deleted)
            .bind(&user.device_id)
            .execute(&mut **tx)
            .await?;
            let op = if item.deleted { "delete" } else { "upsert" };
            log_change(tx, user, "session", &id, op, now).await?;
            let current: Option<SessionOut> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "SELECT {SESSION_COLUMNS} FROM reading_session WHERE id = ?"
            )))
            .bind(&id)
            .fetch_optional(&mut **tx)
            .await?;
            Ok(ItemResult {
                id,
                status: "applied",
                reason: None,
                current,
            })
        }
    }
}

async fn push_state(
    tx: &mut Transaction<'_, Sqlite>,
    user: &AuthUser,
    item: StateIn,
    now: i64,
) -> sqlx::Result<ItemResult<StateOut>> {
    let id = item.work_id.clone();
    let stored: Option<StateRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {STATE_COLUMNS} FROM book_state WHERE user_id = ? AND work_id = ?"
    )))
    .bind(&user.user_id)
    .bind(&id)
    .fetch_optional(&mut **tx)
    .await?;
    let stored_at = stored.as_ref().map(|s| s.updated_at);
    let stored: Option<StateOut> = stored.map(Into::into);

    if let Some(status) = &item.status {
        if !["want", "reading", "finished", "dropped"].contains(&status.as_str()) {
            return Ok(rejected(&id, "unknown_status", stored));
        }
    }
    // Half stars from 0.5 to 5, kept as whole numbers.
    let rating = match item.rating {
        None => None,
        Some(stars) => {
            let halves = stars * 2.0;
            if !(1.0..=10.0).contains(&halves) || halves.fract() != 0.0 {
                return Ok(rejected(&id, "rating_invalid", stored));
            }
            Some(halves as i64)
        }
    };
    if item.finished_at.is_some_and(|at| at < 0) {
        return Ok(rejected(&id, "invalid_timestamp", stored));
    }
    let known: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM work WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut **tx)
        .await?;
    if known.is_none() {
        return Ok(rejected(&id, "unknown_work", stored));
    }
    match decide(stored_at, item.updated_at, now) {
        Decision::Rejected(reason) => Ok(rejected(&id, reason, stored)),
        Decision::Stale => Ok(ItemResult {
            id,
            status: "stale",
            reason: None,
            current: stored,
        }),
        Decision::Applied => {
            sqlx::query(
                "INSERT INTO book_state
                    (user_id, work_id, status, rating, finished_at, updated_at,
                     server_updated_at, device_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (user_id, work_id) DO UPDATE SET
                    status = excluded.status, rating = excluded.rating,
                    finished_at = excluded.finished_at, updated_at = excluded.updated_at,
                    server_updated_at = excluded.server_updated_at,
                    device_id = excluded.device_id",
            )
            .bind(&user.user_id)
            .bind(&id)
            .bind(&item.status)
            .bind(rating)
            .bind(item.finished_at)
            .bind(item.updated_at)
            .bind(now)
            .bind(&user.device_id)
            .execute(&mut **tx)
            .await?;
            log_change(tx, user, "state", &id, "upsert", now).await?;
            let current = StateOut {
                work_id: id.clone(),
                status: item.status,
                rating: rating.map(|halves| halves as f64 / 2.0),
                finished_at: item.finished_at,
                updated_at: item.updated_at,
                server_updated_at: now,
                device_id: Some(user.device_id.clone()),
            };
            Ok(ItemResult {
                id,
                status: "applied",
                reason: None,
                current: Some(current),
            })
        }
    }
}

pub async fn user_seq(pool: &SqlitePool, user_id: &str) -> sqlx::Result<i64> {
    let (seq,): (i64,) =
        sqlx::query_as("SELECT COALESCE(MAX(seq), 0) FROM change_log WHERE user_id = ?")
            .bind(user_id)
            .fetch_one(pool)
            .await?;
    Ok(seq)
}

/// Merge one pushed batch. Exposed for tests; `now` is the server clock.
pub async fn apply_push(
    pool: &SqlitePool,
    user: &AuthUser,
    body: PushIn,
    now: i64,
) -> sqlx::Result<PushOut> {
    // IMMEDIATE takes the write lock up front, so the read-then-write merge
    // cannot be invalidated by another writer.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut progress = Vec::with_capacity(body.progress.len());
    for item in body.progress {
        progress.push(push_progress(&mut tx, user, item, now).await?);
    }
    let mut annotations = Vec::with_capacity(body.annotations.len());
    for item in body.annotations {
        annotations.push(push_annotation(&mut tx, user, item, now).await?);
    }
    let mut ink = Vec::with_capacity(body.ink.len());
    for item in body.ink {
        ink.push(push_ink(&mut tx, user, item, now).await?);
    }
    let mut collections = Vec::with_capacity(body.collections.len());
    for item in body.collections {
        collections.push(push_collection(&mut tx, user, item, now).await?);
    }
    let mut sessions = Vec::with_capacity(body.sessions.len());
    for item in body.sessions {
        sessions.push(push_session(&mut tx, user, item, now).await?);
    }
    let mut states = Vec::with_capacity(body.states.len());
    for item in body.states {
        states.push(push_state(&mut tx, user, item, now).await?);
    }
    tx.commit().await?;
    let seq = user_seq(pool, &user.user_id).await?;
    Ok(PushOut {
        seq,
        progress,
        annotations,
        ink,
        collections,
        sessions,
        states,
    })
}

// ----------------------------------------------------------------- handlers

/// Merge a batch and nudge the user's other devices when anything changed.
pub(crate) async fn push_and_notify(
    state: &AppState,
    user: &AuthUser,
    body: PushIn,
) -> ApiResult<PushOut> {
    let out = apply_push(&state.db, user, body, now_ms()).await?;
    if out.anything_applied() {
        let _ = state.events.send(Event::Changes {
            user_id: user.user_id.clone(),
            seq: out.seq,
            device_id: Some(user.device_id.clone()),
        });
    }
    let read = out.progress.iter().filter(|p| p.status == "applied");
    crate::booktext::warm(state, read.map(|p| p.id.clone()).take(2).collect());
    Ok(out)
}

async fn push(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<PushIn>,
) -> ApiResult<Json<PushOut>> {
    if body.len() > MAX_BATCH {
        return Err(ApiError::bad_request(format!(
            "at most {MAX_BATCH} items per push; send several batches"
        )));
    }
    Ok(Json(push_and_notify(&state, &user, body).await?))
}

#[derive(Deserialize)]
struct PullQuery {
    #[serde(default)]
    since: i64,
    limit: Option<i64>,
}

async fn pull(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<PullQuery>,
) -> ApiResult<Json<PullOut>> {
    let limit = q
        .limit
        .unwrap_or(DEFAULT_PULL_LIMIT)
        .clamp(1, MAX_PULL_LIMIT);
    // Read the high-water mark first: anything committed after it is simply
    // picked up by the next pull.
    //
    // The whole answer is read on one connection: a pull is dozens of small
    // reads, and taking a connection from the pool for each made pulls queue
    // behind one another when many devices synced at once.
    let mut conn = state.db.acquire().await?;
    let (head,): (i64,) =
        sqlx::query_as("SELECT COALESCE(MAX(seq), 0) FROM change_log WHERE user_id = ?")
            .bind(&user.user_id)
            .fetch_one(&mut *conn)
            .await?;
    // One entry per changed row, at its latest sequence number.
    let changed: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT entity, entity_id, MAX(seq) AS last_seq FROM change_log
         WHERE user_id = ? AND seq > ? AND seq <= ?
         GROUP BY entity, entity_id ORDER BY last_seq LIMIT ?",
    )
    .bind(&user.user_id)
    .bind(q.since)
    .bind(head)
    .bind(limit + 1)
    .fetch_all(&mut *conn)
    .await?;
    let has_more = changed.len() as i64 > limit;
    let page = &changed[..changed.len().min(limit as usize)];

    let mut progress = Vec::new();
    let mut annotations = Vec::new();
    let mut ink = Vec::new();
    let mut collections = Vec::new();
    let mut sessions = Vec::new();
    let mut states = Vec::new();
    for (entity, entity_id, _) in page {
        match entity.as_str() {
            "progress" => {
                let row: Option<ProgressRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
                    "SELECT {PROGRESS_COLUMNS} FROM progress WHERE user_id = ? AND edition_id = ?"
                )))
                .bind(&user.user_id)
                .bind(entity_id)
                .fetch_optional(&mut *conn)
                .await?;
                progress.extend(row.map(progress_from_row));
            }
            "annotation" => {
                let row: Option<AnnotationRow> =
                    sqlx::query_as("SELECT * FROM annotation WHERE id = ? AND user_id = ?")
                        .bind(entity_id)
                        .bind(&user.user_id)
                        .fetch_optional(&mut *conn)
                        .await?;
                annotations.extend(row.map(AnnotationOut::from));
            }
            "ink" => {
                let Some((edition_id, page)) = entity_id
                    .rsplit_once(':')
                    .and_then(|(e, p)| Some((e, p.parse::<i64>().ok()?)))
                else {
                    continue;
                };
                let row: Option<InkOut> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
                    "SELECT {INK_COLUMNS} FROM ink WHERE user_id = ? AND edition_id = ? AND page = ?"
                )))
                .bind(&user.user_id)
                .bind(edition_id)
                .bind(page)
                .fetch_optional(&mut *conn)
                .await?;
                ink.extend(row);
            }
            "collection" => {
                let row: Option<CollectionRow> =
                    sqlx::query_as("SELECT * FROM collection WHERE id = ? AND user_id = ?")
                        .bind(entity_id)
                        .bind(&user.user_id)
                        .fetch_optional(&mut *conn)
                        .await?;
                collections.extend(row.map(CollectionOut::from));
            }
            "session" => {
                let row: Option<SessionOut> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
                    "SELECT {SESSION_COLUMNS} FROM reading_session WHERE id = ? AND user_id = ?"
                )))
                .bind(entity_id)
                .bind(&user.user_id)
                .fetch_optional(&mut *conn)
                .await?;
                sessions.extend(row);
            }
            "state" => {
                let row: Option<StateRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
                    "SELECT {STATE_COLUMNS} FROM book_state WHERE work_id = ? AND user_id = ?"
                )))
                .bind(entity_id)
                .bind(&user.user_id)
                .fetch_optional(&mut *conn)
                .await?;
                states.extend(row.map(StateOut::from));
            }
            _ => {}
        }
    }
    let seq = if has_more {
        page.last().map(|p| p.2).unwrap_or(q.since)
    } else {
        // Not `since` when that is the larger: a device that has seen more
        // history than there is must be able to tell (the server was
        // restored from a backup, or set up afresh).
        head
    };
    drop(conn);
    Ok(Json(PullOut {
        progress,
        annotations,
        ink,
        collections,
        sessions,
        states,
        seq,
        has_more,
        library_version: db::meta_get_i64(&state.db, "library_version").await?,
        history: db::history(&state.db).await?,
    }))
}

#[derive(Deserialize)]
struct WsQuery {
    /// Browsers cannot set headers on a WebSocket, so the token may be passed
    /// here instead of in `Authorization`.
    access_token: Option<String>,
}

async fn ws(
    State(state): State<AppState>,
    Query(q): Query<WsQuery>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> ApiResult<Response> {
    let header_token = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, t)| t.trim().to_string());
    let token = header_token
        .or(q.access_token)
        .ok_or(ApiError::Unauthorized)?;
    let user = authenticate_token(&state, &token).await?;
    Ok(upgrade.on_upgrade(move |socket| nudge_loop(socket, state, user)))
}

/// Tell a connected client when to pull. Messages are small JSON objects:
/// `hello` on connect, `changes` when the user's rows changed, `library`
/// when the library index changed.
async fn nudge_loop(mut socket: WebSocket, state: AppState, user: AuthUser) {
    let mut events = state.events.subscribe();
    let seq = user_seq(&state.db, &user.user_id).await.unwrap_or(0);
    let library_version = db::meta_get_i64(&state.db, "library_version")
        .await
        .unwrap_or(0);
    let history = db::history(&state.db).await.unwrap_or_default();
    let hello = json!({
        "type": "hello", "seq": seq, "library_version": library_version, "history": history,
    });
    if socket
        .send(Message::Text(hello.to_string().into()))
        .await
        .is_err()
    {
        return;
    }
    loop {
        let message = tokio::select! {
            incoming = socket.recv() => match incoming {
                // Pings are answered by axum; anything else from the client is ignored.
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                Some(Ok(_)) => continue,
            },
            event = events.recv() => match event {
                Ok(Event::Changes { user_id, seq, device_id }) if user_id == user.user_id => {
                    json!({ "type": "changes", "seq": seq, "device_id": device_id })
                }
                Ok(Event::Library { version }) => {
                    json!({ "type": "library", "library_version": version })
                }
                Ok(_) => continue,
                // We fell behind and missed events: send a catch-all nudge.
                Err(RecvError::Lagged(_)) => {
                    let seq = user_seq(&state.db, &user.user_id).await.unwrap_or(0);
                    json!({ "type": "changes", "seq": seq, "device_id": null })
                }
                Err(RecvError::Closed) => return,
            },
        };
        if socket
            .send(Message::Text(message.to_string().into()))
            .await
            .is_err()
        {
            return;
        }
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/sync/push",
            post(push).layer(DefaultBodyLimit::max(MAX_PUSH_BYTES)),
        )
        .route("/sync/pull", get(pull))
        .route("/sync/ws", get(ws))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Vectors {
        max_future_ms: i64,
        cases: Vec<Case>,
    }

    #[derive(Deserialize)]
    struct Case {
        name: String,
        stored_updated_at: Option<i64>,
        incoming_updated_at: i64,
        now: i64,
        expect: String,
        reason: Option<String>,
    }

    #[test]
    fn shared_vectors() {
        let raw = include_str!("../../shared/sync-vectors.json");
        let vectors: Vectors = serde_json::from_str(raw).unwrap();
        assert_eq!(vectors.max_future_ms, MAX_FUTURE_MS);
        assert!(!vectors.cases.is_empty());
        for case in vectors.cases {
            let got = decide(case.stored_updated_at, case.incoming_updated_at, case.now);
            let (status, reason) = match got {
                Decision::Applied => ("applied", None),
                Decision::Stale => ("stale", None),
                Decision::Rejected(r) => ("rejected", Some(r.to_string())),
            };
            assert_eq!(status, case.expect, "case: {}", case.name);
            assert_eq!(reason, case.reason, "case: {}", case.name);
        }
    }
}

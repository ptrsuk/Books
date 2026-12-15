//! An optional adapter that speaks the progress part of the Audiobookshelf
//! API, so tools written for Audiobookshelf can read and write listening
//! positions here. Off unless `ABS_COMPAT=true`, and mounted under `/abs`
//! so it can never shadow the server's own API.
//!
//! A "library item" is an edition and its id is the edition id. Positions
//! are stored in the same progress rows the apps sync, so both views agree.

use axum::{
    extract::{FromRequestParts, Path, Query, State},
    http::{header, request::Parts, Method, StatusCode},
    routing::{get, patch, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::{self, AuthUser, ClientAddr},
    error::{ApiError, ApiResult},
    now_ms,
    sync::{self, ProgressIn, PushIn},
    AppState,
};

/// The single library every item is reported to live in.
const LIBRARY_ID: &str = "books";

// --------------------------------------------------------------------- auth

/// A signed-in caller. Audiobookshelf clients send the token as a Bearer
/// header, or as `?token=` on GET requests.
struct AbsUser {
    user: AuthUser,
    token: String,
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

impl FromRequestParts<AppState> for AbsUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        let from_header = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split_once(' '))
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
            .map(|(_, token)| token.trim().to_string());
        let from_query = || {
            if parts.method != Method::GET {
                return None;
            }
            Query::<TokenQuery>::try_from_uri(&parts.uri)
                .ok()
                .and_then(|q| q.0.token)
        };
        let token = from_header
            .or_else(from_query)
            .ok_or(ApiError::Unauthorized)?;
        let user = auth::authenticate_token(state, &token).await?;
        Ok(Self { user, token })
    }
}

// ------------------------------------------------------------------- shapes

struct Item {
    kind: String,
    duration_ms: i64,
}

async fn load_item(state: &AppState, id: &str) -> ApiResult<Item> {
    let row: Option<(String, Option<i64>)> =
        sqlx::query_as("SELECT kind, duration_ms FROM edition WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let (kind, duration_ms) = row.ok_or(ApiError::NotFound)?;
    Ok(Item {
        kind,
        duration_ms: duration_ms.unwrap_or(0).max(0),
    })
}

/// One stored progress row in Audiobookshelf's "media progress" shape.
/// Times are seconds, timestamps are milliseconds since the epoch.
fn media_progress(
    edition_id: &str,
    kind: &str,
    duration_ms: i64,
    locator: &Value,
    percent: f64,
    finished: bool,
    updated_at: i64,
) -> Value {
    let audio = kind == "audio";
    let position_ms = locator
        .get("position_ms")
        .and_then(Value::as_f64)
        .unwrap_or(percent * duration_ms as f64);
    json!({
        "id": edition_id,
        "libraryItemId": edition_id,
        "episodeId": null,
        "duration": if audio { duration_ms as f64 / 1000.0 } else { 0.0 },
        "progress": if finished { 1.0 } else { percent },
        "currentTime": if audio { position_ms / 1000.0 } else { 0.0 },
        "isFinished": finished,
        "hideFromContinueListening": false,
        "ebookLocation": null,
        "ebookProgress": if audio { 0.0 } else { percent },
        "lastUpdate": updated_at,
        // Only the latest position is kept, so there is no separate start time.
        "startedAt": updated_at,
        "finishedAt": if finished { Some(updated_at) } else { None },
    })
}

type StoredRow = (String, String, Option<i64>, String, f64, bool, i64);

const STORED_SQL: &str =
    "SELECT p.edition_id, e.kind, e.duration_ms, p.locator, p.percent, p.finished, p.updated_at
     FROM progress p JOIN edition e ON e.id = p.edition_id
     WHERE p.user_id = ?";

fn stored_to_json(row: StoredRow) -> Value {
    let (edition_id, kind, duration_ms, locator, percent, finished, updated_at) = row;
    let locator: Value = serde_json::from_str(&locator).unwrap_or(Value::Null);
    media_progress(
        &edition_id,
        &kind,
        duration_ms.unwrap_or(0).max(0),
        &locator,
        percent,
        finished,
        updated_at,
    )
}

async fn all_progress(state: &AppState, user_id: &str) -> ApiResult<Vec<Value>> {
    let rows: Vec<StoredRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{STORED_SQL} ORDER BY p.updated_at DESC"
    )))
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;
    Ok(rows.into_iter().map(stored_to_json).collect())
}

async fn one_progress(state: &AppState, user_id: &str, id: &str) -> ApiResult<Option<Value>> {
    let row: Option<StoredRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{STORED_SQL} AND p.edition_id = ?"
    )))
    .bind(user_id)
    .bind(id)
    .fetch_optional(&state.db)
    .await?;
    Ok(row.map(stored_to_json))
}

async fn user_json(state: &AppState, who: &AbsUser) -> ApiResult<Value> {
    let (created_at,): (i64,) = sqlx::query_as("SELECT created_at FROM user WHERE id = ?")
        .bind(&who.user.user_id)
        .fetch_one(&state.db)
        .await?;
    let admin = who.user.is_admin;
    Ok(json!({
        "id": who.user.user_id,
        "username": who.user.username,
        "type": if admin { "admin" } else { "user" },
        "token": who.token,
        "mediaProgress": all_progress(state, &who.user.user_id).await?,
        "seriesHideFromContinueListening": [],
        "bookmarks": [],
        "isActive": true,
        "isLocked": false,
        "lastSeen": now_ms(),
        "createdAt": created_at,
        "permissions": {
            "download": true,
            "update": admin,
            "delete": false,
            "upload": admin && state.config.uploads_enabled,
            "accessAllLibraries": true,
            "accessAllTags": true,
            "accessExplicitContent": true,
        },
        "librariesAccessible": [],
        "itemTagsAccessible": [],
    }))
}

async fn session_json(state: &AppState, who: &AbsUser) -> ApiResult<Value> {
    Ok(json!({
        "user": user_json(state, who).await?,
        "userDefaultLibraryId": LIBRARY_ID,
        "serverSettings": { "version": env!("CARGO_PKG_VERSION"), "language": "en-us" },
        "Source": "books-server",
    }))
}

// ----------------------------------------------------------------- handlers

async fn ping() -> Json<Value> {
    Json(json!({ "success": true }))
}

async fn status(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let ready = auth::user_count(&state).await? > 0;
    Ok(Json(json!({
        "app": "books-server",
        "serverVersion": env!("CARGO_PKG_VERSION"),
        "isInit": ready,
        "language": "en-us",
        "authMethods": ["local"],
    })))
}

#[derive(Deserialize)]
struct LoginIn {
    username: String,
    password: String,
}

async fn login(
    State(state): State<AppState>,
    addr: ClientAddr,
    Json(body): Json<LoginIn>,
) -> ApiResult<Json<Value>> {
    let user = auth::password_sign_in(&state, &addr, &body.username, &body.password).await?;
    let (token, _) = auth::issue_device(
        &state,
        &user.id,
        Some("Audiobookshelf client"),
        Some("abs-compat"),
    )
    .await?;
    let who = AbsUser {
        user: auth::authenticate_token(&state, &token).await?,
        token,
    };
    Ok(Json(session_json(&state, &who).await?))
}

async fn authorize(State(state): State<AppState>, who: AbsUser) -> ApiResult<Json<Value>> {
    Ok(Json(session_json(&state, &who).await?))
}

async fn me(State(state): State<AppState>, who: AbsUser) -> ApiResult<Json<Value>> {
    Ok(Json(user_json(&state, &who).await?))
}

async fn get_progress(
    State(state): State<AppState>,
    who: AbsUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    one_progress(&state, &who.user.user_id, &id)
        .await?
        .map(Json)
        .ok_or(ApiError::NotFound)
}

/// The fields Audiobookshelf lets a client set. All are optional.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ProgressPatch {
    progress: Option<f64>,
    current_time: Option<f64>,
    is_finished: Option<bool>,
    /// Sent by clients that keep their own clock; drives last-write-wins.
    last_update: Option<i64>,
}

/// The track that holds `position_ms`, and the offset inside it.
async fn track_at(state: &AppState, id: &str, position_ms: i64) -> ApiResult<(i64, i64)> {
    let tracks: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT idx, duration_ms FROM audio_track WHERE edition_id = ? ORDER BY idx",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let mut start = 0;
    let mut last = None;
    for (idx, duration) in tracks {
        if position_ms < start + duration {
            return Ok((idx, position_ms - start));
        }
        last = Some((idx, start, duration));
        start += duration;
    }
    // At or past the end: the end of the last track.
    Ok(match last {
        Some((idx, track_start, duration)) => (idx, (position_ms - track_start).min(duration)),
        None => (0, position_ms),
    })
}

/// Turn a patch into a progress row for the normal merge.
async fn patch_to_row(
    state: &AppState,
    user_id: &str,
    id: &str,
    body: ProgressPatch,
) -> ApiResult<ProgressIn> {
    let item = load_item(state, id).await?;
    if item.kind != "audio" {
        // A book position needs a real locator, which this API cannot carry.
        return Err(ApiError::bad_request(
            "only audiobook progress can be set through the Audiobookshelf API",
        ));
    }
    for value in [body.progress, body.current_time].into_iter().flatten() {
        if !value.is_finite() || value < 0.0 {
            return Err(ApiError::bad_request(
                "progress and currentTime must be 0 or more",
            ));
        }
    }
    let stored = one_progress(state, user_id, id).await?;
    let stored_ms = stored
        .as_ref()
        .and_then(|s| s["currentTime"].as_f64())
        .map(|s| (s * 1000.0).round() as i64);
    let stored_finished = stored
        .as_ref()
        .and_then(|s| s["isFinished"].as_bool())
        .unwrap_or(false);

    let duration = item.duration_ms;
    let mut position_ms = match (body.current_time, body.progress) {
        (Some(seconds), _) => (seconds * 1000.0).round() as i64,
        (None, Some(fraction)) => (fraction.min(1.0) * duration as f64).round() as i64,
        (None, None) => stored_ms.unwrap_or(0),
    };
    if duration > 0 {
        position_ms = position_ms.min(duration);
    }
    let finished = body.is_finished.unwrap_or(stored_finished);
    let percent = if finished {
        1.0
    } else if duration > 0 {
        (position_ms as f64 / duration as f64).clamp(0.0, 1.0)
    } else {
        body.progress.unwrap_or(0.0).clamp(0.0, 1.0)
    };
    let (track, track_position_ms) = track_at(state, id, position_ms).await?;
    Ok(ProgressIn {
        edition_id: id.to_string(),
        locator: json!({
            "type": "audio",
            "position_ms": position_ms,
            "track": track,
            "track_position_ms": track_position_ms,
        }),
        percent,
        finished,
        updated_at: body.last_update.unwrap_or_else(now_ms),
    })
}

async fn apply(state: &AppState, user: &AuthUser, rows: Vec<ProgressIn>) -> ApiResult<()> {
    let body = PushIn {
        progress: rows,
        ..PushIn::default()
    };
    let out = sync::push_and_notify(state, user, body).await?;
    // A stale row is not an error: a newer position is already stored.
    match out.progress.iter().find(|r| r.status == "rejected") {
        Some(r) => Err(ApiError::bad_request(r.reason.unwrap_or("rejected"))),
        None => Ok(()),
    }
}

async fn patch_progress(
    State(state): State<AppState>,
    who: AbsUser,
    Path(id): Path<String>,
    Json(body): Json<ProgressPatch>,
) -> ApiResult<StatusCode> {
    let row = patch_to_row(&state, &who.user.user_id, &id, body).await?;
    apply(&state, &who.user, vec![row]).await?;
    Ok(StatusCode::OK)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchEntry {
    library_item_id: String,
    #[serde(flatten)]
    patch: ProgressPatch,
}

async fn patch_batch(
    State(state): State<AppState>,
    who: AbsUser,
    Json(entries): Json<Vec<BatchEntry>>,
) -> ApiResult<StatusCode> {
    if entries.is_empty() {
        return Err(ApiError::bad_request("the list must not be empty"));
    }
    if entries.len() > 500 {
        return Err(ApiError::bad_request("at most 500 items per request"));
    }
    let mut rows = Vec::with_capacity(entries.len());
    for entry in entries {
        rows.push(
            patch_to_row(
                &state,
                &who.user.user_id,
                &entry.library_item_id,
                entry.patch,
            )
            .await?,
        );
    }
    apply(&state, &who.user, rows).await?;
    Ok(StatusCode::OK)
}

/// Mounted at `/abs` when `ABS_COMPAT` is on.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/ping", get(ping))
        .route("/status", get(status))
        .route("/login", post(login))
        .route("/api/authorize", post(authorize))
        .route("/api/me", get(me))
        .route("/api/me/progress/batch/update", patch(patch_batch))
        .route(
            "/api/me/progress/{id}",
            get(get_progress).patch(patch_progress),
        )
}

//! Switching between reading and listening: the queue of alignment jobs a
//! worker picks up, and the lookups the apps use to jump from a place in the
//! book to the matching time in the audiobook and back.
//!
//! The listening is done by a worker (`tools/align`) that claims jobs,
//! transcribes, and stores a `books-align-1` map: the one this server starts
//! itself (`aligner`), or any other pointed at it. See `docs/alignment.md`.

use std::sync::atomic::Ordering;

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::{
    aligner,
    auth::{AdminUser, AuthUser},
    error::{ApiError, ApiResult},
    new_id, now_ms, AppState,
};

/// The ebooks worth lining up: every EPUB, and a PDF where its title has no
/// EPUB. `e` is the edition.
macro_rules! readable {
    () => {
        "(e.kind = 'epub' OR (e.kind = 'pdf' AND NOT EXISTS
            (SELECT 1 FROM edition o WHERE o.work_id = e.work_id AND o.kind = 'epub'
               AND o.missing_since IS NULL AND o.problem IS NOT 'unreadable')))"
    };
}

/// The map layout this server can read.
pub const FORMAT: &str = "books-align-1";

/// A running job whose worker has been silent this long goes back in the queue.
const STALE_AFTER_MS: i64 = 15 * 60 * 1000;

// --------------------------------------------------------------------- jobs

#[derive(Serialize, sqlx::FromRow)]
struct Job {
    id: String,
    ebook_edition_id: String,
    audio_edition_id: String,
    /// `queued`, `running`, `done` or `failed`.
    status: String,
    progress: f64,
    message: Option<String>,
    worker: Option<String>,
    created_at: i64,
    started_at: Option<i64>,
    heartbeat_at: Option<i64>,
    finished_at: Option<i64>,
    /// The book's title, for showing the job to a person.
    title: Option<String>,
}

/// A job with its book's title.
const JOB: &str = "SELECT *, (SELECT w.title FROM edition e JOIN work w ON w.id = e.work_id \
     WHERE e.id = align_job.ebook_edition_id) AS title FROM align_job";

async fn load_job(state: &AppState, id: &str) -> ApiResult<Job> {
    sqlx::query_as(sqlx::AssertSqlSafe(format!("{JOB} WHERE id = ?")))
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::NotFound)
}

#[derive(Deserialize)]
struct JobIn {
    ebook_edition_id: Option<String>,
    audio_edition_id: Option<String>,
    /// Queue every ebook and audiobook of the same work that have no map yet.
    #[serde(default)]
    missing: bool,
}

#[derive(Serialize)]
struct Queued {
    jobs: Vec<Job>,
    /// When an aligner last asked for work or reported on it; `null` when
    /// none has since the server started.
    aligner_seen_at: Option<i64>,
    /// The aligner built into this server; `null` when it is off.
    aligner: Option<aligner::Status>,
}

impl Queued {
    fn new(state: &AppState, jobs: Vec<Job>) -> Self {
        let seen = state.aligner_seen_at.load(Ordering::Relaxed);
        Self {
            jobs,
            aligner_seen_at: (seen > 0).then_some(seen),
            aligner: state
                .config
                .aligner
                .as_ref()
                .map(|_| state.aligner.status()),
        }
    }
}

/// An aligner is there: it asked for work, or this server's own is ready.
pub(crate) fn seen(state: &AppState) {
    state.aligner_seen_at.store(now_ms(), Ordering::Relaxed);
}

/// Leave this pair alone until somebody asks for it by name.
pub(crate) async fn skip(
    db: impl sqlx::SqliteExecutor<'_>,
    ebook: &str,
    audio: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT OR IGNORE INTO align_skip (ebook_edition_id, audio_edition_id, created_at)
         VALUES (?, ?, ?)",
    )
    .bind(ebook)
    .bind(audio)
    .bind(now_ms())
    .execute(db)
    .await?;
    Ok(())
}

async fn kind_of(state: &AppState, id: &str) -> ApiResult<String> {
    let (kind,): (String,) = sqlx::query_as("SELECT kind FROM edition WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| ApiError::bad_request(format!("unknown edition {id}")))?;
    Ok(kind)
}

/// Queue one pair, unless a job for it is already waiting or running.
async fn queue(state: &AppState, ebook: &str, audio: &str) -> ApiResult<Job> {
    let open: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM align_job
         WHERE ebook_edition_id = ? AND audio_edition_id = ? AND status IN ('queued', 'running')",
    )
    .bind(ebook)
    .bind(audio)
    .fetch_optional(&state.db)
    .await?;
    if let Some((id,)) = open {
        return load_job(state, &id).await;
    }
    sqlx::query("DELETE FROM align_skip WHERE ebook_edition_id = ? AND audio_edition_id = ?")
        .bind(ebook)
        .bind(audio)
        .execute(&state.db)
        .await?;
    let id = new_id();
    sqlx::query(
        "INSERT INTO align_job (id, ebook_edition_id, audio_edition_id, status, created_at)
         VALUES (?, ?, ?, 'queued', ?)",
    )
    .bind(&id)
    .bind(ebook)
    .bind(audio)
    .bind(now_ms())
    .execute(&state.db)
    .await?;
    load_job(state, &id).await
}

async fn create_jobs(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(body): Json<JobIn>,
) -> ApiResult<(StatusCode, Json<Queued>)> {
    let pairs: Vec<(String, String)> = match (&body.ebook_edition_id, &body.audio_edition_id) {
        (Some(ebook), Some(audio)) => {
            if kind_of(&state, ebook).await? == "audio" {
                return Err(ApiError::bad_request(
                    "ebook_edition_id must be an EPUB or a PDF",
                ));
            }
            if kind_of(&state, audio).await? != "audio" {
                return Err(ApiError::bad_request(
                    "audio_edition_id must be an audiobook",
                ));
            }
            vec![(ebook.clone(), audio.clone())]
        }
        (None, None) if body.missing => {
            sqlx::query_as(concat!(
                "SELECT e.id, a.id FROM edition e
                 JOIN edition a ON a.work_id = e.work_id AND a.kind = 'audio'
                 WHERE ",
                readable!(),
                " AND e.missing_since IS NULL AND a.missing_since IS NULL
                   AND NOT EXISTS (SELECT 1 FROM alignment m
                                   WHERE m.ebook_edition_id = e.id AND m.audio_edition_id = a.id)
                 ORDER BY e.added_at, e.id, a.id"
            ))
            .fetch_all(&state.db)
            .await?
        }
        _ => {
            return Err(ApiError::bad_request(
                "give ebook_edition_id and audio_edition_id, or missing: true",
            ))
        }
    };
    let mut jobs = Vec::with_capacity(pairs.len());
    for (ebook, audio) in pairs {
        jobs.push(queue(&state, &ebook, &audio).await?);
    }
    state.aligner.wake();
    Ok((StatusCode::CREATED, Json(Queued::new(&state, jobs))))
}

async fn list_jobs(State(state): State<AppState>, _admin: AdminUser) -> ApiResult<Json<Queued>> {
    let jobs = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{JOB} ORDER BY created_at DESC, id LIMIT 500"
    )))
    .fetch_all(&state.db)
    .await?;
    Ok(Json(Queued::new(&state, jobs)))
}

async fn get_job(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Job>> {
    Ok(Json(load_job(&state, &id).await?))
}

/// Remove a job. A worker that is busy with it learns at its next progress
/// report and stops.
async fn delete_job(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let gone: Option<(String, String, String)> = sqlx::query_as(
        "DELETE FROM align_job WHERE id = ?
         RETURNING ebook_edition_id, audio_edition_id, status",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((ebook, audio, status)) = gone else {
        return Err(ApiError::NotFound);
    };
    // Cancelled, or cleared away after failing: either way not wanted again
    // by itself.
    if status != "done" {
        skip(&mut *tx, &ebook, &audio).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
struct ClaimIn {
    /// A name for the worker, shown with the job.
    worker: Option<String>,
    /// With nothing queued, take up a book that has an audiobook and has not
    /// been lined up yet.
    #[serde(default)]
    auto: bool,
    /// The worker can read PDFs. One from before that would only fail them.
    #[serde(default)]
    pdf: bool,
}

/// A pair nobody has queued: an ebook and an audiobook of one work with no
/// map, that was not cancelled, and that has not been tried since either
/// changed. Books somebody is in the middle of come first, then the newest.
/// The one thing to bind: whether PDFs count.
const UNTRIED: &str = concat!(
    "SELECT e.id, a.id FROM edition e
     JOIN edition a ON a.work_id = e.work_id AND a.kind = 'audio'
     WHERE (e.kind = 'epub' OR ?) AND ",
    readable!(),
    " AND e.missing_since IS NULL AND a.missing_since IS NULL
       AND e.problem IS NOT 'unreadable' AND a.problem IS NOT 'unreadable'
       AND NOT EXISTS (SELECT 1 FROM alignment m
                       WHERE m.ebook_edition_id = e.id AND m.audio_edition_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM align_skip s
                       WHERE s.ebook_edition_id = e.id AND s.audio_edition_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM align_job j
                       WHERE j.ebook_edition_id = e.id AND j.audio_edition_id = a.id
                         AND j.created_at >= MAX(e.updated_at, a.updated_at))
     ORDER BY COALESCE((SELECT MAX(p.updated_at) FROM progress p
                        WHERE p.edition_id IN (e.id, a.id) AND p.finished = 0), 0) DESC,
              MAX(e.added_at, a.added_at) DESC, e.id, a.id
     LIMIT 1"
);

/// Whether a worker asking now would be given something to do.
pub(crate) async fn has_work(state: &AppState, auto: bool) -> sqlx::Result<bool> {
    // Before there is an administrator nobody could sign in to do it.
    let admin = "SELECT 1 FROM user WHERE is_admin = 1 LIMIT 1";
    if sqlx::query(admin)
        .fetch_optional(&state.db)
        .await?
        .is_none()
    {
        return Ok(false);
    }
    let waiting = sqlx::query(
        "SELECT 1 FROM align_job
         WHERE status = 'queued'
            OR (status = 'running' AND COALESCE(heartbeat_at, started_at, 0) < ?)
         LIMIT 1",
    )
    .bind(now_ms() - STALE_AFTER_MS)
    .fetch_optional(&state.db)
    .await?;
    if waiting.is_some() || !auto {
        return Ok(waiting.is_some());
    }
    Ok(sqlx::query(UNTRIED)
        .bind(true)
        .fetch_optional(&state.db)
        .await?
        .is_some())
}

/// Put back what `worker` was doing when it was cut off.
pub(crate) async fn requeue(state: &AppState, worker: &str) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE align_job SET status = 'queued', worker = NULL, progress = 0,
                              message = 'the server was restarted; queued again'
         WHERE status = 'running' AND worker = ?",
    )
    .bind(worker)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Give up what `worker` was doing, because it ended without a word.
pub(crate) async fn fail_running(state: &AppState, worker: &str, why: &str) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE align_job SET status = 'failed', message = ?, finished_at = ?
         WHERE status = 'running' AND worker = ?",
    )
    .bind(why)
    .bind(now_ms())
    .bind(worker)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Hand the oldest waiting job to a worker. `204` when there is none.
async fn claim_job(
    State(state): State<AppState>,
    _admin: AdminUser,
    body: Option<Json<ClaimIn>>,
) -> ApiResult<Result<Json<Job>, StatusCode>> {
    seen(&state);
    let ClaimIn { worker, auto, pdf } = body.map(|b| b.0).unwrap_or_default();
    let worker = worker
        .map(|w| w.trim().chars().take(64).collect::<String>())
        .filter(|w| !w.is_empty())
        .unwrap_or_else(|| "worker".into());
    let now = now_ms();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    // A worker that died mid-job must not hold its job for ever.
    sqlx::query(
        "UPDATE align_job SET status = 'queued', worker = NULL, progress = 0,
                              message = 'the worker stopped responding; queued again'
         WHERE status = 'running' AND COALESCE(heartbeat_at, started_at, 0) < ?",
    )
    .bind(now - STALE_AFTER_MS)
    .execute(&mut *tx)
    .await?;
    let mut next: Option<(String,)> = sqlx::query_as(
        "SELECT j.id FROM align_job j JOIN edition e ON e.id = j.ebook_edition_id
         WHERE j.status = 'queued' AND (e.kind = 'epub' OR ?)
         ORDER BY j.created_at, j.id LIMIT 1",
    )
    .bind(pdf)
    .fetch_optional(&mut *tx)
    .await?;
    if next.is_none() && auto {
        let pair: Option<(String, String)> = sqlx::query_as(UNTRIED)
            .bind(pdf)
            .fetch_optional(&mut *tx)
            .await?;
        if let Some((ebook, audio)) = pair {
            let id = new_id();
            sqlx::query(
                "INSERT INTO align_job
                     (id, ebook_edition_id, audio_edition_id, status, created_at)
                 VALUES (?, ?, ?, 'queued', ?)",
            )
            .bind(&id)
            .bind(&ebook)
            .bind(&audio)
            .bind(now)
            .execute(&mut *tx)
            .await?;
            next = Some((id,));
        }
    }
    let Some((id,)) = next else {
        tx.commit().await?;
        return Ok(Err(StatusCode::NO_CONTENT));
    };
    sqlx::query(
        "UPDATE align_job SET status = 'running', worker = ?, started_at = ?, heartbeat_at = ?,
                              progress = 0, message = NULL, finished_at = NULL
         WHERE id = ?",
    )
    .bind(&worker)
    .bind(now)
    .bind(now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Ok(Json(load_job(&state, &id).await?)))
}

#[derive(Deserialize)]
struct ProgressIn {
    progress: f64,
    message: Option<String>,
}

fn short(message: Option<String>) -> Option<String> {
    message.map(|m| m.chars().take(500).collect())
}

/// A worker's sign of life. `409` tells it the job is no longer its own
/// (removed, or handed to another worker), so it should stop.
async fn job_progress(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    Json(body): Json<ProgressIn>,
) -> ApiResult<StatusCode> {
    if !body.progress.is_finite() {
        return Err(ApiError::bad_request("progress must be a number"));
    }
    seen(&state);
    let done = sqlx::query(
        "UPDATE align_job SET progress = ?, message = ?, heartbeat_at = ?
         WHERE id = ? AND status = 'running'",
    )
    .bind(body.progress.clamp(0.0, 1.0))
    .bind(short(body.message))
    .bind(now_ms())
    .bind(&id)
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::Conflict("this job is not running".into()));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
struct FinishIn {
    /// Why it failed; leave out when the map was stored.
    error: Option<String>,
    message: Option<String>,
}

async fn finish_job(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    Json(body): Json<FinishIn>,
) -> ApiResult<StatusCode> {
    let failed = body.error.is_some();
    let done = sqlx::query(
        "UPDATE align_job SET status = ?, progress = CASE WHEN ? THEN progress ELSE 1 END,
                              message = ?, finished_at = ?, heartbeat_at = ?
         WHERE id = ? AND status = 'running'",
    )
    .bind(if failed { "failed" } else { "done" })
    .bind(failed)
    .bind(short(body.error.or(body.message)))
    .bind(now_ms())
    .bind(now_ms())
    .bind(&id)
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::Conflict("this job is not running".into()));
    }
    Ok(StatusCode::NO_CONTENT)
}

// ----------------------------------------------------------------- lookups

/// A stored `books-align-1` map: see `docs/alignment.md`.
#[derive(Deserialize)]
pub struct Map {
    pub resources: Vec<Resource>,
    /// `[resource index, character offset, audio milliseconds]`, sorted.
    pub points: Vec<(usize, i64, i64)>,
}

#[derive(Deserialize)]
pub struct Resource {
    pub href: String,
    pub chars: i64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Place {
    /// False when the place lies before anything that was lined up.
    pub matched: bool,
    /// The chapter, as in locators.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    /// How far into that chapter the sentence starts, 0.0 to 1.0.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progression: Option<f64>,
    /// When that sentence starts in the audiobook.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_ms: Option<i64>,
    /// How far the asked-for place lies from the start of the sentence that
    /// was found: in milliseconds when asked by time, in characters when
    /// asked by place. Large values mean the place is in a stretch that
    /// could not be lined up (unread notes, credits), so say so instead of
    /// jumping.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distance: Option<i64>,
    /// What `distance` counts: `ms` or `chars`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distance_unit: Option<&'static str>,
    /// True when the place was found within one ordinary stretch of text or
    /// speech: safe to jump without asking.
    pub confident: bool,
}

/// Beyond these the asked-for place lies in something that was not lined up.
const CONFIDENT_MS: i64 = 60_000;
const CONFIDENT_CHARS: i64 = 3_000;

const NOWHERE: Place = Place {
    matched: false,
    href: None,
    progression: None,
    audio_ms: None,
    distance: None,
    distance_unit: None,
    confident: false,
};

fn same_href(a: &str, b: &str) -> bool {
    fn plain(s: &str) -> String {
        let s = s.split('#').next().unwrap_or(s).trim_start_matches('/');
        // Compare decoded, so `a%20b.xhtml` and `a b.xhtml` are the same file.
        let mut out = Vec::with_capacity(s.len());
        let bytes = s.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            let hex = (bytes[i] == b'%')
                .then(|| s.get(i + 1..i + 3))
                .flatten()
                .and_then(|h| u8::from_str_radix(h, 16).ok());
            match hex {
                Some(byte) => {
                    out.push(byte);
                    i += 3;
                }
                None => {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    }
    plain(a) == plain(b)
}

impl Map {
    fn place(&self, point: (usize, i64, i64), distance: i64, by_time: bool) -> Place {
        let Some(resource) = self.resources.get(point.0) else {
            return NOWHERE;
        };
        Place {
            matched: true,
            href: Some(resource.href.clone()),
            progression: Some(if resource.chars > 0 {
                (point.1 as f64 / resource.chars as f64).clamp(0.0, 1.0)
            } else {
                0.0
            }),
            audio_ms: Some(point.2),
            distance: Some(distance),
            distance_unit: Some(if by_time { "ms" } else { "chars" }),
            confident: distance
                <= if by_time {
                    CONFIDENT_MS
                } else {
                    CONFIDENT_CHARS
                },
        }
    }

    /// The sentence being spoken at a time in the audiobook.
    pub fn at_time(&self, audio_ms: i64) -> Place {
        let after = self.points.partition_point(|p| p.2 <= audio_ms);
        match after.checked_sub(1).map(|i| self.points[i]) {
            Some(point) => self.place(point, audio_ms.saturating_sub(point.2), true),
            None => NOWHERE,
        }
    }

    /// The sentence at a place in the book, and when it is spoken.
    pub fn at_place(&self, href: &str, progression: f64) -> Option<Place> {
        let index = self
            .resources
            .iter()
            .position(|r| same_href(&r.href, href))?;
        let char = (progression.clamp(0.0, 1.0) * self.resources[index].chars as f64) as i64;
        let after = self.points.partition_point(|p| (p.0, p.1) <= (index, char));
        let in_chapter = |i: usize| self.points.get(i).copied().filter(|p| p.0 == index);
        // Only sentences of the same chapter count: the end of the chapter
        // before, or of the last chapter that was narrated, is somewhere else.
        // At the top of a chapter, before its first placed sentence (often a
        // heading read differently), that first sentence is the answer.
        Some(
            match after
                .checked_sub(1)
                .and_then(in_chapter)
                .or_else(|| in_chapter(after))
            {
                Some(point) => {
                    self.place(point, char.saturating_sub(point.1).saturating_abs(), false)
                }
                None => NOWHERE,
            },
        )
    }
}

#[derive(Deserialize)]
struct PositionQuery {
    audio_ms: Option<i64>,
    href: Option<String>,
    progression: Option<f64>,
}

/// Where to carry on in the other form of the book: give `audio_ms` to get
/// the place to read from, or `href` and `progression` to get the time to
/// listen from.
async fn position(
    State(state): State<AppState>,
    _user: AuthUser,
    Path((ebook, audio)): Path<(String, String)>,
    Query(q): Query<PositionQuery>,
) -> ApiResult<Json<Place>> {
    let (format, map): (String, Vec<u8>) = sqlx::query_as(
        "SELECT format, map FROM alignment
         WHERE ebook_edition_id = ? AND audio_edition_id = ? AND NOT differs",
    )
    .bind(&ebook)
    .bind(&audio)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    if format != FORMAT {
        return Err(ApiError::Conflict(format!(
            "this map is in the format {format}, which the server cannot read; fetch it and use it directly"
        )));
    }
    let map: Map = serde_json::from_slice(&map)
        .map_err(|e| ApiError::Conflict(format!("the stored map is not valid {FORMAT}: {e}")))?;
    let place = match (q.audio_ms, &q.href, q.progression) {
        (Some(ms), None, None) => map.at_time(ms),
        (None, Some(href), Some(progression)) if progression.is_finite() => {
            map.at_place(href, progression).ok_or_else(|| {
                ApiError::bad_request(format!("{href} is not a chapter of this book"))
            })?
        }
        _ => {
            return Err(ApiError::bad_request(
                "give audio_ms, or href and progression",
            ))
        }
    };
    Ok(Json(place))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/alignments/jobs", get(list_jobs).post(create_jobs))
        .route("/alignments/jobs/claim", post(claim_job))
        .route("/alignments/jobs/{id}", delete(delete_job).get(get_job))
        .route("/alignments/jobs/{id}/progress", post(job_progress))
        .route("/alignments/jobs/{id}/finish", post(finish_job))
        .route(
            "/alignments/{ebook_edition_id}/{audio_edition_id}/position",
            get(position),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map() -> Map {
        serde_json::from_str(
            r#"{"version":1,
                "resources":[{"href":"OEBPS/one.xhtml","chars":1000},{"href":"OEBPS/two%20b.xhtml","chars":500}],
                "points":[[0,100,5000],[0,400,9000],[1,0,20000],[1,250,26000]],
                "stats":{}}"#,
        )
        .unwrap()
    }

    #[test]
    fn time_to_place() {
        let m = map();
        assert_eq!(m.at_time(4999), NOWHERE);
        let p = m.at_time(9500);
        assert_eq!(p.href.as_deref(), Some("OEBPS/one.xhtml"));
        assert_eq!(p.progression, Some(0.4));
        assert_eq!((p.audio_ms, p.distance), (Some(9000), Some(500)));
        assert_eq!((p.distance_unit, p.confident), (Some("ms"), true));
        // Long after the last sentence that was lined up: found, not trusted.
        let late = m.at_time(10_000_000);
        assert!(late.matched && !late.confident);
        assert_eq!(m.at_time(10_000_000).progression, Some(0.5));
    }

    #[test]
    fn place_to_time() {
        let m = map();
        // Before a chapter's first placed sentence: that sentence.
        let p = m.at_place("OEBPS/one.xhtml", 0.05).unwrap();
        assert_eq!((p.audio_ms, p.distance), (Some(5000), Some(50)));
        assert_eq!((p.distance_unit, p.confident), (Some("chars"), true));
        let p = m.at_place("OEBPS/one.xhtml#para7", 0.45).unwrap();
        assert_eq!((p.audio_ms, p.distance), (Some(9000), Some(50)));
        // Encoded and plain spellings of a file name are the same chapter.
        let p = m.at_place("OEBPS/two b.xhtml", 0.6).unwrap();
        assert_eq!((p.audio_ms, p.distance), (Some(26000), Some(50)));
        assert!(m.at_place("OEBPS/three.xhtml", 0.5).is_none());
        // A chapter that was not narrated has no answer, whatever came before.
        let mut partial = map();
        partial.points.truncate(2);
        assert_eq!(partial.at_place("OEBPS/two%20b.xhtml", 0.5), Some(NOWHERE));
    }
}

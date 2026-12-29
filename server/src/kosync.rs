//! An optional adapter that speaks KOReader's progress sync protocol, so
//! e-readers running KOReader keep their place with an Earmark account. Off
//! unless `KOSYNC_ENABLED=true`, and mounted under `/kosync`: in KOReader,
//! the custom sync server is `<address of this server>/kosync`.
//!
//! What a KOReader device sends is kept word for word, so two KOReader
//! devices sync exactly as they would with KOReader's own server. Where the
//! book is one this library holds, the place is also carried over to the
//! position the Earmark apps sync, in both directions.
//!
//! KOReader names a book by an MD5 of samples of its file, and a place in
//! an EPUB by a path into its markup; see `epubnav` for the latter.

use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use axum::{
    extract::{FromRequestParts, Path as UrlPath, State},
    http::{request::Parts, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use serde_json::{json, Value};

use crate::{
    auth::{self, AuthUser, ClientAddr, PasswordUser},
    epubnav::{self, Chapter, SpineItem},
    error::ApiError,
    now_ms,
    sync::{self, ProgressIn, PushIn},
    AppState,
};

/// The device name KOReader shows for a place that came from an Earmark app.
const BOOKS_DEVICE: &str = "Books";
const BOOKS_DEVICE_ID: &str = "books-server";
/// The `platform` of the device row that stands for a user's KOReader devices.
const PLATFORM: &str = "koreader";

// ------------------------------------------------------------------- errors

/// Errors in the shape KOReader expects: `{"code", "message"}`.
enum KoError {
    Unauthorized,
    RegistrationDisabled,
    InvalidFields,
    DocumentMissing,
    Other(ApiError),
}

impl<E: Into<ApiError>> From<E> for KoError {
    fn from(e: E) -> Self {
        match e.into() {
            ApiError::Unauthorized | ApiError::BadCredentials => Self::Unauthorized,
            other => Self::Other(other),
        }
    }
}

impl IntoResponse for KoError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, 2001, "Unauthorized"),
            Self::RegistrationDisabled => (
                StatusCode::PAYMENT_REQUIRED,
                2005,
                "User registration is disabled.",
            ),
            Self::InvalidFields => (StatusCode::FORBIDDEN, 2003, "Invalid request"),
            Self::DocumentMissing => (
                StatusCode::FORBIDDEN,
                2004,
                "Field 'document' not provided.",
            ),
            Self::Other(e) => return e.into_response(),
        };
        (status, Json(json!({ "code": code, "message": message }))).into_response()
    }
}

type KoResult<T> = Result<T, KoError>;

// --------------------------------------------------------------------- auth

/// The account named by the `x-auth-user` and `x-auth-key` headers.
struct KoUser(PasswordUser);

impl FromRequestParts<AppState> for KoUser {
    type Rejection = KoError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> KoResult<Self> {
        let header = |name: &str| {
            parts
                .headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
                .filter(|v| !v.is_empty() && v.len() <= 256)
        };
        let (Some(username), Some(key)) = (header("x-auth-user"), header("x-auth-key")) else {
            return Err(KoError::Unauthorized);
        };
        let addr = ClientAddr::from_request_parts(parts, state).await?;
        Ok(Self(
            auth::kosync_user(state, &addr, &username, &key).await?,
        ))
    }
}

/// The device row that stands for this user's KOReader devices in the
/// device list and as the author of positions; made on first use. Its
/// token can never be presented, so it signs nobody in.
async fn koreader_device(state: &AppState, user_id: &str) -> KoResult<String> {
    let find = || async {
        sqlx::query_as::<_, (String,)>(
            "SELECT id FROM device
             WHERE user_id = ? AND platform = ? AND token_hash LIKE 'kosync:%'
               AND revoked_at IS NULL
             ORDER BY created_at LIMIT 1",
        )
        .bind(user_id)
        .bind(PLATFORM)
        .fetch_optional(&state.db)
        .await
    };
    if let Some((id,)) = find().await? {
        return Ok(id);
    }
    let id = crate::new_id();
    let now = now_ms();
    sqlx::query(
        "INSERT INTO device (id, user_id, name, platform, token_hash, created_at, last_seen_at)
         VALUES (?, ?, 'KOReader', ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(PLATFORM)
    .bind(format!("kosync:{id}"))
    .bind(now)
    .bind(now)
    .execute(&state.db)
    .await?;
    Ok(id)
}

// ------------------------------------------------------------- book digests

/// KOReader's name for a file: the MD5 of 1024-byte samples taken at
/// offsets 0, 1 KiB, 4 KiB, 16 KiB and so on up to 1 GiB, as far as the
/// file reaches.
pub fn document_digest(path: &Path) -> std::io::Result<String> {
    use md5::Digest;
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut hasher = md5::Md5::new();
    let mut sample = [0u8; 1024];
    // KOReader's first shift is by -2 bits, which its 32-bit arithmetic
    // turns into offset 0.
    let offsets = std::iter::once(0u64).chain((0..=10).map(|i| 1024u64 << (2 * i)));
    for offset in offsets {
        if offset >= size {
            break;
        }
        file.seek(SeekFrom::Start(offset))?;
        let mut filled = 0;
        while filled < sample.len() {
            match file.read(&mut sample[filled..])? {
                0 => break,
                n => filled += n,
            }
        }
        hasher.update(&sample[..filled]);
    }
    Ok(hex::encode(hasher.finalize().as_slice()))
}

/// Give every ebook that lacks one its KOReader digest. Called after a
/// scan; a changed file has had its digest cleared by then.
pub async fn fill_digests(state: &AppState) -> anyhow::Result<usize> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, path FROM edition
         WHERE kosync_digest IS NULL AND kind IN ('epub', 'pdf') AND missing_since IS NULL",
    )
    .fetch_all(&state.db)
    .await?;
    let mut done = 0;
    for chunk in rows.chunks(200) {
        let chunk = chunk.to_vec();
        let digests = tokio::task::spawn_blocking(move || {
            chunk
                .into_iter()
                .filter_map(|(id, path)| Some((id, document_digest(Path::new(&path)).ok()?)))
                .collect::<Vec<_>>()
        })
        .await?;
        let mut tx = state.db.begin().await?;
        for (id, digest) in digests {
            sqlx::query("UPDATE edition SET kosync_digest = ? WHERE id = ?")
                .bind(digest)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            done += 1;
        }
        tx.commit().await?;
    }
    Ok(done)
}

struct Book {
    edition_id: String,
    kind: String,
    path: PathBuf,
}

async fn book_for(state: &AppState, document: &str) -> sqlx::Result<Option<Book>> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT id, kind, path FROM edition
         WHERE kosync_digest = ? AND missing_since IS NULL ORDER BY added_at, id LIMIT 1",
    )
    .bind(document)
    .fetch_optional(&state.db)
    .await?;
    if let Some((edition_id, kind, path)) = row {
        return Ok(Some(Book {
            edition_id,
            kind,
            path: path.into(),
        }));
    }
    book_by_name(state, document).await
}

/// The EPUB of a book, which for one in another format is made from it.
async fn epub_of(state: &AppState, book: &Book) -> anyhow::Result<PathBuf> {
    let (hash,): (String,) = sqlx::query_as("SELECT file_hash FROM edition WHERE id = ?")
        .bind(&book.edition_id)
        .fetch_one(&state.db)
        .await?;
    crate::convert::file_of(state, book.path.clone(), hash).await
}

/// The names a copy of a book is likely to have on a KOReader device: the
/// file's own name in the library, the name this server's OPDS catalogue
/// gives a download, and the "Author - Title" name KOReader makes up when
/// it downloads from a catalogue.
fn likely_names(path: &Path, kind: &str, title: &str, authors: &[String]) -> Vec<String> {
    let mut names = Vec::new();
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        names.push(name.to_string());
    }
    names.push(crate::opds::file_name(title, kind));
    // As `util.replaceAllInvalidChars` in KOReader.
    let strict = |s: &str| -> String {
        s.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "_")
            .trim_end_matches(['.', ' ', '\t', '\n'])
            .to_string()
    };
    let author = match authors {
        [] => None,
        [one] => Some(one.clone()),
        many => Some(many.join(", ")),
    };
    let mut stems = vec![title.to_string()];
    for who in author.iter().map(String::as_str).chain(["Unknown Author"]) {
        stems.push(format!("{who} - {title}"));
    }
    for stem in stems {
        names.push(format!("{}.{kind}", strict(&stem)));
    }
    names.sort();
    names.dedup();
    names
}

/// File-name digests of every ebook, by the library version they were
/// worked out for. `None` marks a name that more than one book could have.
#[derive(Default)]
pub struct NameIndex(std::sync::Mutex<Option<NameMap>>);

type NameMap = (i64, std::sync::Arc<HashMap<String, Option<String>>>);

/// KOReader's other way of naming a document ("Document matching method:
/// Filename"): the MD5 of the file's name. Taken only when exactly one book
/// in the library could be meant. Documents the library does not hold are
/// the common case here, so the names are worked out once per state of the
/// library and kept.
async fn book_by_name(state: &AppState, document: &str) -> sqlx::Result<Option<Book>> {
    use md5::Digest;
    if document.len() != 32 || !document.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(None);
    }
    let version = crate::db::meta_get_i64(&state.db, "library_version").await?;
    let kept = state
        .kosync_names
        .0
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(at, _)| *at == version)
        .map(|(_, names)| names.clone());
    let names = match kept {
        Some(names) => names,
        None => {
            let rows: Vec<(String, String, String, String, String)> = sqlx::query_as(
                "SELECT e.id, e.kind, e.path, w.title, w.authors FROM edition e
                 JOIN work w ON w.id = e.work_id
                 WHERE e.kind IN ('epub', 'pdf') AND e.missing_since IS NULL",
            )
            .fetch_all(&state.db)
            .await?;
            let mut names: HashMap<String, Option<String>> = HashMap::new();
            for (edition_id, kind, path, title, authors) in rows {
                let authors: Vec<String> = serde_json::from_str(&authors).unwrap_or_default();
                for name in likely_names(Path::new(&path), &kind, &title, &authors) {
                    let digest = hex::encode(md5::Md5::digest(name.as_bytes()).as_slice());
                    names
                        .entry(digest)
                        .and_modify(|held| {
                            if held.as_deref() != Some(edition_id.as_str()) {
                                *held = None;
                            }
                        })
                        .or_insert_with(|| Some(edition_id.clone()));
                }
            }
            let names = std::sync::Arc::new(names);
            *state.kosync_names.0.lock().unwrap() = Some((version, names.clone()));
            names
        }
    };
    let Some(Some(edition_id)) = names.get(&document.to_ascii_lowercase()) else {
        return Ok(None);
    };
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT kind, path FROM edition WHERE id = ? AND missing_since IS NULL")
            .bind(edition_id)
            .fetch_optional(&state.db)
            .await?;
    Ok(row.map(|(kind, path)| Book {
        edition_id: edition_id.clone(),
        kind,
        path: path.into(),
    }))
}

// ------------------------------------------------------------ place mapping

/// The fragment number (1-based place in the reading order) and the path
/// inside it, from a KOReader place such as
/// `/body/DocFragment[12]/body/div/p[3]/text().0`.
fn split_pointer(progress: &str) -> Option<(usize, &str)> {
    let rest = progress.strip_prefix("/body/DocFragment")?;
    match rest.strip_prefix('[') {
        Some(indexed) => {
            let (number, tail) = indexed.split_once(']')?;
            Some((number.parse().ok().filter(|n| *n >= 1)?, tail))
        }
        // A book with one fragment has no number.
        None => Some((1, rest)),
    }
}

/// A KOReader place in an EPUB as the locator the Earmark apps sync, with
/// the fraction of the whole book it stands for.
fn epub_locator(path: &Path, progress: &str, percentage: f64) -> Option<(Value, f64)> {
    let spine = epubnav::spine(path).ok()?;
    let total: u64 = spine.iter().map(|i| i.positions).sum();
    if total == 0 {
        return None;
    }
    let start_of = |index: usize| -> u64 { spine[..index].iter().map(|i| i.positions).sum() };
    let pointed = split_pointer(progress).filter(|(n, _)| *n <= spine.len());
    let (index, progression) = match pointed {
        Some((number, tail)) => {
            let index = number - 1;
            let read = epubnav::read_item(path, &spine[index])
                .ok()
                .and_then(|markup| Chapter::new(&markup).progression_of(tail));
            (index, read.unwrap_or(0.0))
        }
        // No usable path: place it by the fraction of the book alone.
        None => {
            let target = percentage.clamp(0.0, 1.0) * total as f64;
            let index = (0..spine.len())
                .rev()
                .find(|i| start_of(*i) as f64 <= target)
                .unwrap_or(0);
            let within = (target - start_of(index) as f64) / spine[index].positions as f64;
            (index, within.clamp(0.0, 1.0))
        }
    };
    let item: &SpineItem = &spine[index];
    let before = start_of(index);
    let position = before + ((progression * item.positions as f64) as u64).min(item.positions - 1);
    let total_progression =
        ((before as f64 + progression * item.positions as f64) / total as f64).clamp(0.0, 1.0);
    let locator = json!({
        "href": item.href,
        "type": "application/xhtml+xml",
        "locations": {
            "progression": progression,
            "position": position + 1,
            "totalProgression": total_progression,
        },
    });
    Some((locator, total_progression))
}

/// An Earmark locator in an EPUB as a KOReader place.
fn epub_pointer(path: &Path, locator: &Value) -> Option<String> {
    let spine = epubnav::spine(path).ok()?;
    let href = epubnav::plain_href(locator.get("href")?.as_str()?);
    let index = spine.iter().position(|item| item.entry == href)?;
    let progression = locator
        .pointer("/locations/progression")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let markup = epubnav::read_item(path, &spine[index]).ok()?;
    let tail = Chapter::new(&markup).path_at(progression)?;
    Some(format!("/body/DocFragment[{}]{tail}", index + 1))
}

/// The page of a PDF locator, from 1.
fn pdf_page(locator: &Value) -> Option<u64> {
    let from_fragment = || {
        locator
            .pointer("/locations/fragments")?
            .as_array()?
            .iter()
            .filter_map(Value::as_str)
            .find_map(|f| f.strip_prefix("page=")?.parse::<u64>().ok())
    };
    locator
        .pointer("/locations/position")
        .and_then(Value::as_u64)
        .or_else(from_fragment)
        .filter(|page| *page >= 1)
}

// ----------------------------------------------------------------- handlers

async fn register() -> KoError {
    // Accounts are made in Earmark, by an administrator.
    KoError::RegistrationDisabled
}

async fn authorize(_user: KoUser) -> Json<Value> {
    Json(json!({ "authorized": "OK" }))
}

async fn healthcheck() -> Json<Value> {
    Json(json!({ "state": "OK" }))
}

/// KOReader's own server allows these characters in a document name.
fn valid_document(document: &str) -> bool {
    !document.is_empty()
        && document.len() <= 128
        && document
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// A field KOReader may send as text or as a number.
fn text_field(body: &Value, name: &str) -> Option<String> {
    match body.get(name)? {
        Value::String(s) if !s.is_empty() && s.len() <= 1024 => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

async fn put_progress(
    State(state): State<AppState>,
    KoUser(user): KoUser,
    Json(body): Json<Value>,
) -> KoResult<Json<Value>> {
    let document = text_field(&body, "document").ok_or(KoError::DocumentMissing)?;
    if !valid_document(&document) {
        return Err(KoError::DocumentMissing);
    }
    let progress = text_field(&body, "progress").ok_or(KoError::InvalidFields)?;
    let percentage = body
        .get("percentage")
        .and_then(Value::as_f64)
        .filter(|p| p.is_finite())
        .ok_or(KoError::InvalidFields)?;
    let device = text_field(&body, "device").ok_or(KoError::InvalidFields)?;
    let device_id = text_field(&body, "device_id").unwrap_or_default();
    let now = now_ms();

    sqlx::query(
        "INSERT INTO kosync_progress
            (user_id, document, progress, percentage, device, device_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, document) DO UPDATE SET
            progress = excluded.progress, percentage = excluded.percentage,
            device = excluded.device, device_id = excluded.device_id,
            updated_at = excluded.updated_at",
    )
    .bind(&user.user_id)
    .bind(&document)
    .bind(&progress)
    .bind(percentage)
    .bind(&device)
    .bind(&device_id)
    .bind(now)
    .execute(&state.db)
    .await?;

    if let Some(book) = book_for(&state, &document).await? {
        // The KOReader record is stored either way; carrying it over is a
        // bonus that must not fail the device's sync.
        if let Err(e) = carry_over(&state, &user, &book, &progress, percentage, now).await {
            tracing::warn!("could not carry a KOReader place over: {e:#}");
        }
    }
    Ok(Json(
        json!({ "document": document, "timestamp": now / 1000 }),
    ))
}

/// Store a KOReader place as the position the Earmark apps sync.
async fn carry_over(
    state: &AppState,
    user: &PasswordUser,
    book: &Book,
    progress: &str,
    percentage: f64,
    now: i64,
) -> anyhow::Result<()> {
    let fraction = percentage.clamp(0.0, 1.0);
    let made = match book.kind.as_str() {
        "epub" => {
            let path = epub_of(state, book).await?;
            let progress = progress.to_string();
            tokio::task::spawn_blocking(move || epub_locator(&path, &progress, fraction)).await?
        }
        "pdf" => progress
            .trim()
            .parse::<u64>()
            .ok()
            .filter(|p| *p >= 1)
            .map(|page| {
                let locator = json!({
                    "href": "publication.pdf",
                    "type": "application/pdf",
                    "locations": {
                        "fragments": [format!("page={page}")],
                        "position": page,
                        "totalProgression": fraction,
                    },
                });
                (locator, fraction)
            }),
        _ => None,
    };
    let Some((locator, percent)) = made else {
        return Ok(());
    };
    let device_id = koreader_device(state, &user.user_id)
        .await
        .map_err(|_| anyhow::anyhow!("no device row for KOReader"))?;
    let as_user = AuthUser {
        user_id: user.user_id.clone(),
        device_id,
        username: user.username.clone(),
        display_name: user.username.clone(),
        is_admin: user.is_admin,
    };
    let body = PushIn {
        progress: vec![ProgressIn {
            edition_id: book.edition_id.clone(),
            locator,
            percent,
            finished: fraction >= 0.999,
            updated_at: now,
        }],
        ..PushIn::default()
    };
    sync::push_and_notify(state, &as_user, body)
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))?;
    Ok(())
}

/// The place an Earmark app left, if it is newer than anything KOReader sent.
async fn from_books(
    state: &AppState,
    user_id: &str,
    book: &Book,
    newer_than: i64,
) -> anyhow::Result<Option<Value>> {
    let row: Option<(String, f64, i64, Option<String>)> = sqlx::query_as(
        "SELECT p.locator, p.percent, p.updated_at, d.platform
         FROM progress p LEFT JOIN device d ON d.id = p.device_id
         WHERE p.user_id = ? AND p.edition_id = ?",
    )
    .bind(user_id)
    .bind(&book.edition_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((locator, percent, updated_at, platform)) = row else {
        return Ok(None);
    };
    // A place KOReader itself sent is already in its own record.
    if updated_at <= newer_than || platform.as_deref() == Some(PLATFORM) {
        return Ok(None);
    }
    let locator: Value = serde_json::from_str(&locator)?;
    let progress = match book.kind.as_str() {
        "epub" => {
            let path = epub_of(state, book).await?;
            tokio::task::spawn_blocking(move || epub_pointer(&path, &locator)).await?
        }
        "pdf" => pdf_page(&locator).map(|page| page.to_string()),
        _ => None,
    };
    Ok(progress.map(|progress| {
        json!({
            "progress": progress,
            "percentage": percent,
            "device": BOOKS_DEVICE,
            "device_id": BOOKS_DEVICE_ID,
            "timestamp": updated_at / 1000,
        })
    }))
}

async fn get_progress(
    State(state): State<AppState>,
    KoUser(user): KoUser,
    UrlPath(document): UrlPath<String>,
) -> KoResult<Json<Value>> {
    if !valid_document(&document) {
        return Err(KoError::DocumentMissing);
    }
    let stored: Option<(String, f64, String, String, i64)> = sqlx::query_as(
        "SELECT progress, percentage, device, device_id, updated_at
         FROM kosync_progress WHERE user_id = ? AND document = ?",
    )
    .bind(&user.user_id)
    .bind(&document)
    .fetch_optional(&state.db)
    .await?;
    let newer_than = stored.as_ref().map(|s| s.4).unwrap_or(0);

    let mut answer = None;
    if let Some(book) = book_for(&state, &document).await? {
        match from_books(&state, &user.user_id, &book, newer_than).await {
            Ok(found) => answer = found,
            Err(e) => tracing::warn!("could not hand an Earmark place to KOReader: {e:#}"),
        }
    }
    let mut answer = answer.or_else(|| {
        stored.map(|(progress, percentage, device, device_id, updated_at)| {
            json!({
                "progress": progress,
                "percentage": percentage,
                "device": device,
                "device_id": device_id,
                "timestamp": updated_at / 1000,
            })
        })
    });
    if let Some(found) = answer.as_mut() {
        found["document"] = json!(document);
    }
    // KOReader's server answers an unknown book with an empty object.
    Ok(Json(answer.unwrap_or_else(|| json!({}))))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/users/create", post(register))
        .route("/users/auth", get(authorize))
        .route("/syncs/progress", put(put_progress))
        .route("/syncs/progress/{document}", get(get_progress))
        .route("/healthcheck", get(healthcheck))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn pointers_split_into_fragment_and_path() {
        assert_eq!(
            split_pointer("/body/DocFragment[12]/body/div/p[3]/text().0"),
            Some((12, "/body/div/p[3]/text().0"))
        );
        assert_eq!(
            split_pointer("/body/DocFragment/body/h1"),
            Some((1, "/body/h1"))
        );
        assert_eq!(split_pointer("/body/DocFragment[0]/body"), None);
        assert_eq!(split_pointer("42"), None);
    }

    /// The expected values came from KOReader's own `util.partialMD5`
    /// (release 2025.10) run on the same files.
    #[test]
    fn digests_match_koreader() {
        let dir = tempfile::tempdir().unwrap();
        let make = |size: usize| {
            let path = dir.path().join(format!("{size}.bin"));
            let bytes: Vec<u8> = (0..size).map(|i| (i * 31 % 251) as u8).collect();
            File::create(&path).unwrap().write_all(&bytes).unwrap();
            document_digest(&path).unwrap()
        };
        assert_eq!(make(0), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(make(500), "2577638d2ebdc8758bc63dd3450572b1");
        assert_eq!(make(1024), "419adacf69f4d5615907edbdf8e77c39");
        assert_eq!(make(5000), "3e55a7eaa7fea74e69a546e5e34d1626");
        assert_eq!(make(300_000), "2ba9ee3f42687be4d7c95ba700902100");
    }
}

//! Burrow server: a self-hosted ebook and audiobook library with offline-first sync.

pub mod abs;
pub mod admin;
pub mod ai;
pub mod align;
pub mod aligner;
pub mod auth;
pub mod backup;
pub mod booktext;
pub mod comics;
pub mod config;
pub mod convert;
pub mod covers;
pub mod db;
pub mod enrich;
pub mod epubnav;
pub mod error;
pub mod fonts;
pub mod home;
pub mod inside;
pub mod kosync;
pub mod library;
pub mod notes;
pub mod oidc;
pub mod opds;
pub mod pairs;
pub mod scanner;
pub mod scans;
pub mod search;
pub mod stats;
pub mod sync;
pub mod upload;

use std::{
    collections::HashMap,
    net::IpAddr,
    ops::Deref,
    sync::{Arc, Mutex},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::Request,
    http::{header, HeaderValue, Method},
    middleware::{self, Next},
    response::{IntoResponse, Redirect},
    routing::get,
    Json, Router,
};
use serde::Serialize;
use sqlx::SqlitePool;
use tokio::sync::{broadcast, Notify};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};

use crate::config::Config;

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// A time as `2026-12-15` (UTC), and with `time` as `2026-12-15-142307`:
/// for file names that sort by age and can be read by a person.
pub fn stamp(ms: i64, time: bool) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let in_day = secs.rem_euclid(86_400);
    // Days since 1970 to a calendar date (Howard Hinnant's civil_from_days).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let date = format!("{year:04}-{month:02}-{day:02}");
    if time {
        format!(
            "{date}-{:02}{:02}{:02}",
            in_day / 3600,
            in_day % 3600 / 60,
            in_day % 60
        )
    } else {
        date
    }
}

pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

/// Something connected clients are nudged about over the WebSocket.
#[derive(Debug, Clone)]
pub enum Event {
    /// A user's progress or annotations changed, up to `seq`.
    Changes {
        user_id: String,
        seq: i64,
        device_id: Option<String>,
    },
    /// The library index changed (a scan added, changed or removed books).
    Library { version: i64 },
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ScanStatus {
    pub running: bool,
    pub last_started_at: Option<i64>,
    pub last_finished_at: Option<i64>,
    pub last_error: Option<String>,
    pub last_summary: Option<scanner::ScanSummary>,
}

pub struct Inner {
    pub config: Config,
    pub db: SqlitePool,
    pub events: broadcast::Sender<Event>,
    pub login_failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    pub scan_status: Mutex<ScanStatus>,
    /// Wakes the background scan loop.
    pub scan_trigger: Notify,
    /// Recently checked user names and passwords; see `auth::password_user`.
    pub password_memory: Mutex<HashMap<String, (auth::PasswordUser, Instant)>>,
    /// Sign-ins through an OpenID Connect provider that are in flight.
    pub oidc: oidc::OidcState,
    /// KOReader's file-name digests for the library, see `kosync`.
    pub kosync_names: kosync::NameIndex,
    /// When an aligner last asked for work (0: not since the server started).
    pub aligner_seen_at: std::sync::atomic::AtomicI64,
    /// The worker this server runs itself, see `aligner`.
    pub aligner: aligner::BuiltIn,
    /// Optional metadata lookups at Open Library.
    pub lookup: enrich::LookupState,
    /// The words of the books read last, see `booktext`.
    pub texts: booktext::Shelf,
    /// The words of all books, for searching, see `inside`.
    pub inside: inside::Inside,
    /// People, places and the story so far, see `ai`.
    pub ai: ai::AiState,
}

#[derive(Clone)]
pub struct AppState(Arc<Inner>);

impl Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl AppState {
    pub fn new(config: Config, db: SqlitePool) -> Self {
        let (events, _) = broadcast::channel(256);
        Self(Arc::new(Inner {
            config,
            db,
            events,
            login_failures: Mutex::new(HashMap::new()),
            scan_status: Mutex::new(ScanStatus::default()),
            scan_trigger: Notify::new(),
            password_memory: Mutex::new(HashMap::new()),
            oidc: oidc::OidcState::default(),
            lookup: enrich::LookupState::default(),
            kosync_names: kosync::NameIndex::default(),
            aligner_seen_at: Default::default(),
            aligner: Default::default(),
            texts: Default::default(),
            inside: Default::default(),
            ai: Default::default(),
        }))
    }
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "status": "ok" }))
}

/// Whether the server can do its work, not merely answer: the database
/// answers, the library folders can be read and the data folder can be
/// written. The container's health check asks this, so an unmounted
/// library share or a full disk shows as "unhealthy" where containers are
/// listed. Public, so it names what is wrong but no paths.
async fn ready(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let database = match tokio::time::timeout(
        std::time::Duration::from_secs(3),
        sqlx::query_as::<_, (i64,)>("SELECT COUNT(*) FROM user").fetch_one(&state.db),
    )
    .await
    {
        Ok(Ok(_)) => "ok",
        Ok(Err(_)) => "failing",
        Err(_) => "not answering",
    };
    let config = state.config.clone();
    let present: i64 =
        sqlx::query_as::<_, (i64,)>("SELECT COUNT(*) FROM edition WHERE missing_since IS NULL")
            .fetch_one(&state.db)
            .await
            .map(|(n,)| n)
            .unwrap_or(0);
    let (library, data) = tokio::task::spawn_blocking(move || {
        let mut library = "ok";
        let mut entries = 0usize;
        for dir in &config.library_dirs {
            match std::fs::read_dir(dir) {
                Ok(listing) => entries += listing.take(1).count(),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => library = "missing",
                Err(_) => library = "unreadable",
            }
        }
        // Every folder empty although books are on record: the share is
        // not mounted (the scanner keeps the index for the same reason).
        if library == "ok" && entries == 0 && present > 0 {
            library = "empty";
        }
        let data = if writable(&config.config_dir) {
            "ok"
        } else {
            "not writable"
        };
        (library, data)
    })
    .await
    .unwrap_or(("unreadable", "not writable"));
    let ok = database == "ok" && library == "ok" && data == "ok";
    let scanning = state.scan_status.lock().map(|s| s.running).unwrap_or(false);
    let body = Json(serde_json::json!({
        "status": if ok { "ok" } else { "unavailable" },
        "checks": { "database": database, "library": library, "data": data },
        "scanning": scanning,
    }));
    let code = if ok {
        axum::http::StatusCode::OK
    } else {
        axum::http::StatusCode::SERVICE_UNAVAILABLE
    };
    (code, body).into_response()
}

/// Lets pages on the origins named in `CORS_ORIGINS` call the API. Sign-in
/// is by bearer token, never by cookie, so no credentials are allowed.
fn cors_layer(origins: &[String]) -> CorsLayer {
    let allow = if origins.iter().any(|o| o == "*") {
        AllowOrigin::any()
    } else {
        AllowOrigin::list(origins.iter().filter_map(|o| HeaderValue::from_str(o).ok()))
    };
    CorsLayer::new()
        .allow_origin(allow)
        .allow_methods([
            Method::GET,
            Method::HEAD,
            Method::POST,
            Method::PUT,
            Method::DELETE,
        ])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::RANGE,
            header::IF_MODIFIED_SINCE,
        ])
        .expose_headers([
            header::CONTENT_LENGTH,
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
            header::LAST_MODIFIED,
        ])
        .max_age(std::time::Duration::from_secs(86_400))
}

/// The full HTTP application. The API lives under `/api` and, when `WEB_DIR`
/// is set, the web reader is served beside it; both sit below the optional
/// `BASE_URL` path prefix.
pub fn build_app(state: AppState) -> Router {
    let mut api = Router::new()
        .route("/health", get(health))
        .route("/ready", get(ready))
        .merge(ai::routes())
        .merge(auth::routes())
        .merge(backup::routes())
        .merge(booktext::routes())
        .merge(library::routes())
        .merge(align::routes())
        .merge(scans::routes())
        .merge(pairs::routes())
        .merge(notes::routes())
        .merge(oidc::routes())
        .merge(sync::routes())
        .merge(stats::routes())
        .merge(home::routes())
        .merge(search::routes())
        .merge(inside::routes())
        .merge(fonts::routes())
        .merge(upload::routes());
    if !state.config.cors_origins.is_empty() {
        api = api.layer(cors_layer(&state.config.cors_origins));
    }

    let mut app = Router::new().nest("/api", api).merge(admin::routes());
    if state.config.abs_compat {
        app = app.nest("/abs", abs::routes());
    }
    if state.config.opds_enabled {
        app = app.nest("/opds", opds::routes());
    }
    if state.config.kosync_enabled {
        app = app.nest("/kosync", kosync::routes());
    }
    if let Some(web_dir) = &state.config.web_dir {
        // Built assets have content hashes in their names. The rest, the page
        // and its icons, must be revalidated; that is what makes an upgrade
        // show up.
        let page = SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        );
        let index = ServeFile::new(web_dir.join("index.html"));
        let assets = ServeDir::new(web_dir.join("assets")).append_index_html_on_directories(false);
        let rest = ServeDir::new(web_dir).append_index_html_on_directories(false);
        app = app
            .route_service(
                "/",
                tower::ServiceBuilder::new()
                    .layer(page.clone())
                    .service(index),
            )
            .nest_service("/assets", assets)
            .fallback_service(tower::ServiceBuilder::new().layer(page).service(rest));
    }
    let app = app.with_state(state.clone());

    let base_path = state.config.base_path.clone();
    let app = if base_path.is_empty() {
        app
    } else {
        // Mounted as a service so that every route, the web reader's files
        // included, sees its path without the prefix.
        let mut outer = Router::new().nest_service(&base_path, app);
        if state.config.web_dir.is_some() {
            // The page's files are linked relative to it, so `/books` must
            // become `/books/` before the browser resolves them.
            outer = outer.layer(middleware::from_fn(move |request: Request, next: Next| {
                let base_path = base_path.clone();
                async move {
                    if request.uri().path() == base_path {
                        Redirect::permanent(&format!("{base_path}/")).into_response()
                    } else {
                        next.run(request).await
                    }
                }
            }));
        }
        outer
    };
    // Lists and pages shrink to about a quarter; a library of 25,000 titles
    // is 26 MB of JSON as it stands. Not everyone has a proxy that does this.
    app.layer(
        tower_http::compression::CompressionLayer::new()
            .gzip(true)
            .br(true)
            .compress_when(WorthCompressing),
    )
    .layer(SetResponseHeaderLayer::if_not_present(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    ))
    // Addresses of covers and audio may carry a token (`?access_token=`), so
    // they must never be passed on to other sites, nor written to the log.
    .layer(SetResponseHeaderLayer::if_not_present(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    ))
    .layer(
        TraceLayer::new_for_http().make_span_with(|request: &Request| {
            tracing::debug_span!(
                "request",
                method = %request.method(),
                path = %request.uri().path(),
            )
        }),
    )
}

/// Whether an answer is text worth compressing. Books, tracks, covers and
/// backups are left exactly as they are: they are compressed already, and
/// their `Range`, `Content-Length` and `ETag` answers must describe the file
/// on disk, which is what makes downloads resumable.
/// Whether the server may create files in `dir`, asked without writing
/// anything: the container's health check calls this every half minute, and
/// a write that often would keep a disk that holds the data folder from
/// ever spinning down.
#[cfg(unix)]
pub fn writable(dir: &std::path::Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(dir.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `path` is a valid NUL-terminated string that outlives the call.
    unsafe { libc::access(path.as_ptr(), libc::W_OK | libc::X_OK) == 0 }
}

#[cfg(not(unix))]
pub fn writable(dir: &std::path::Path) -> bool {
    let probe = dir.join(".ready");
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

/// The kind of filesystem `path` is on, from the text of
/// `/proc/self/mountinfo`: the type of the longest mount point that holds it.
pub fn filesystem_kind(mountinfo: &str, path: &std::path::Path) -> Option<String> {
    let mut best: Option<(usize, String)> = None;
    for line in mountinfo.lines() {
        let Some((before, after)) = line.split_once(" - ") else {
            continue;
        };
        let (Some(mount), Some(kind)) = (before.split(' ').nth(4), after.split(' ').next()) else {
            continue;
        };
        // Spaces in a mount point are written as \040.
        let mount = mount.replace("\\040", " ");
        if path.starts_with(&mount) && best.as_ref().is_none_or(|(len, _)| mount.len() >= *len) {
            best = Some((mount.len(), kind.to_string()));
        }
    }
    best.map(|(_, kind)| kind)
}

/// Why a database should not live on this kind of filesystem, if it should
/// not. SQLite relies on file locks and shared memory that union, FUSE and
/// network filesystems have a record of getting wrong.
pub fn unsafe_for_a_database(kind: &str) -> bool {
    let kind = kind.to_ascii_lowercase();
    kind.starts_with("fuse")
        || kind.starts_with("nfs")
        || matches!(kind.as_str(), "cifs" | "smb3" | "smbfs" | "9p" | "virtiofs")
}

/// Say so in the log, once at start, when the data folder is on a
/// filesystem that databases are known to have trouble with.
pub fn warn_about_data_folder(config_dir: &std::path::Path) {
    let Ok(mountinfo) = std::fs::read_to_string("/proc/self/mountinfo") else {
        return;
    };
    let dir = std::fs::canonicalize(config_dir).unwrap_or_else(|_| config_dir.to_path_buf());
    if let Some(kind) = filesystem_kind(&mountinfo, &dir).filter(|k| unsafe_for_a_database(k)) {
        tracing::warn!(
            filesystem = %kind,
            "the data folder {} is on a {kind} filesystem. Databases can lock up or be damaged \
             there. Prefer a folder on a local disk; on Unraid, /mnt/cache/appdata/... (or the \
             pool's own path) instead of /mnt/user/appdata/... See docs/install-unraid.md.",
            config_dir.display()
        );
    }
}

#[derive(Clone, Copy)]
struct WorthCompressing;

impl tower_http::compression::Predicate for WorthCompressing {
    fn should_compress<B>(&self, response: &axum::http::Response<B>) -> bool
    where
        B: axum::body::HttpBody,
    {
        // Under about a packet there is nothing to gain.
        if response
            .body()
            .size_hint()
            .upper()
            .is_some_and(|n| n < 1024)
        {
            return false;
        }
        worth_compressing(response.status(), response.headers())
    }
}

fn worth_compressing(status: axum::http::StatusCode, headers: &axum::http::HeaderMap) -> bool {
    if status == axum::http::StatusCode::PARTIAL_CONTENT
        || headers.contains_key(header::CONTENT_RANGE)
    {
        return false;
    }
    let kind = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    // Server-sent events must reach the client as they are written.
    if kind == "text/event-stream" {
        return false;
    }
    kind.starts_with("text/")
        || kind.ends_with("+json")
        || kind.ends_with("+xml")
        || matches!(
            kind.as_str(),
            "application/json"
                | "application/javascript"
                | "application/xml"
                | "application/manifest+json"
                | "application/wasm"
                | "image/svg+xml"
        )
}

#[cfg(test)]
mod tests {
    use super::{filesystem_kind, stamp, unsafe_for_a_database, worth_compressing};
    use axum::http::{header, HeaderMap, HeaderValue, StatusCode};

    #[test]
    fn only_text_is_compressed() {
        let of = |kind: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
            headers
        };
        for kind in [
            "application/json",
            "text/html; charset=utf-8",
            "text/javascript",
            "text/css",
            "application/atom+xml;profile=opds-catalog;kind=navigation",
            "image/svg+xml",
            "text/markdown; charset=utf-8",
        ] {
            assert!(worth_compressing(StatusCode::OK, &of(kind)), "{kind}");
        }
        for kind in [
            "application/epub+zip",
            "application/pdf",
            "audio/mp4",
            "audio/mpeg",
            "image/jpeg",
            "image/png",
            "application/octet-stream",
            "application/vnd.sqlite3",
            "text/event-stream",
        ] {
            assert!(!worth_compressing(StatusCode::OK, &of(kind)), "{kind}");
        }
        assert!(!worth_compressing(
            StatusCode::PARTIAL_CONTENT,
            &of("application/json")
        ));
    }

    #[test]
    fn stamps_are_calendar_dates() {
        assert_eq!(stamp(0, true), "1970-01-01-000000");
        assert_eq!(stamp(951_782_400_000, false), "2000-02-29");
        assert_eq!(stamp(1_797_337_370_043, true), "2026-12-15-122250");
        assert_eq!(stamp(1_798_761_599_000, true), "2026-12-31-235959");
        assert_eq!(stamp(1_798_761_600_000, false), "2027-01-01");
    }

    #[test]
    fn the_data_folders_filesystem_is_found() {
        let mounts = "\
22 1 0:20 / / rw,relatime - overlay overlay rw,lowerdir=/a
30 22 0:45 / /config rw,noatime - fuse.shfs shfs rw,user_id=0
31 22 8:1 /appdata/books /cache\\040config rw - btrfs /dev/sdb1 rw
32 22 0:50 / /library ro - fuse.shfs shfs rw
33 30 8:2 / /config/backups rw - xfs /dev/sdc1 rw";
        let kind = |p: &str| filesystem_kind(mounts, std::path::Path::new(p));
        assert_eq!(kind("/config").as_deref(), Some("fuse.shfs"));
        assert_eq!(kind("/config/books.db").as_deref(), Some("fuse.shfs"));
        assert_eq!(kind("/config/backups/x.db").as_deref(), Some("xfs"));
        assert_eq!(kind("/cache config").as_deref(), Some("btrfs"));
        assert_eq!(kind("/var/lib").as_deref(), Some("overlay"));
        assert_eq!(filesystem_kind("", std::path::Path::new("/config")), None);
        for bad in ["fuse.shfs", "fuse", "fuse.mergerfs", "nfs4", "cifs", "9p"] {
            assert!(unsafe_for_a_database(bad), "{bad}");
        }
        for fine in ["ext4", "xfs", "btrfs", "zfs", "overlay", "tmpfs", "apfs"] {
            assert!(!unsafe_for_a_database(fine), "{fine}");
        }
    }
}

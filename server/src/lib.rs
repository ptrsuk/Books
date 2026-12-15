//! Books server: a self-hosted ebook and audiobook library with offline-first sync.

pub mod auth;
pub mod backup;
pub mod config;
pub mod covers;
pub mod db;
pub mod error;
pub mod library;
pub mod scanner;
pub mod sync;
pub mod web;

use std::{
    collections::HashMap,
    net::IpAddr,
    ops::Deref,
    sync::{Arc, Mutex},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use axum::{routing::get, Json, Router};
use serde::Serialize;
use sqlx::SqlitePool;
use tokio::sync::{broadcast, Notify};
use tower_http::trace::TraceLayer;

use crate::config::Config;

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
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
        }))
    }
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "status": "ok" }))
}

/// The full HTTP application. Everything lives under `/api`, below the
/// optional `BASE_URL` path prefix.
pub fn build_app(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .merge(auth::routes())
        .merge(library::routes())
        .merge(sync::routes());

    let app = Router::new().nest("/api", api).merge(web::routes());
    let app = if state.config.base_path.is_empty() {
        app
    } else {
        // A nested "/" only answers at the bare prefix; the page itself
        // lives at the prefix with a trailing slash.
        let page = format!("{}/", state.config.base_path);
        Router::new()
            .nest(&state.config.base_path, app)
            .route(&page, get(web::index))
    };
    app.layer(TraceLayer::new_for_http()).with_state(state)
}

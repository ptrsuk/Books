//! Accounts, passwords and device tokens.
//!
//! The server always authenticates requests itself with a device token, so it
//! is safe on any network. A reverse proxy may optionally vouch for the user
//! at sign-in (trusted header), which only replaces the password step.

use std::{
    net::{IpAddr, SocketAddr},
    sync::OnceLock,
    time::{Duration, Instant},
};

use argon2::{
    password_hash::{phc::PasswordHash, PasswordHasher, PasswordVerifier},
    Argon2,
};
use axum::{
    extract::{ConnectInfo, FromRequestParts, Path, State},
    http::{header, request::Parts, HeaderMap, Method, StatusCode},
    routing::{delete, get, post, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    error::{ApiError, ApiResult},
    new_id, now_ms, AppState,
};

const MIN_PASSWORD_LEN: usize = 8;
const MAX_LOGIN_FAILURES: u32 = 10;
const LOGIN_WINDOW: Duration = Duration::from_secs(300);
const LAST_SEEN_GRANULARITY_MS: i64 = 60_000;

// ---------------------------------------------------------------- passwords

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| anyhow::anyhow!("hashing password: {e}"))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    match PasswordHash::new(hash) {
        Ok(parsed) => Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok(),
        Err(_) => false,
    }
}

async fn hash_password_async(password: String) -> anyhow::Result<String> {
    tokio::task::spawn_blocking(move || hash_password(&password)).await?
}

async fn verify_password_async(password: String, hash: Option<String>) -> bool {
    // Verify against a dummy hash when the user is unknown or has no
    // password, so the response time does not reveal which names exist.
    static DUMMY: OnceLock<String> = OnceLock::new();
    tokio::task::spawn_blocking(move || match hash {
        Some(h) => verify_password(&password, &h),
        None => {
            let dummy = DUMMY.get_or_init(|| hash_password("dummy-password").unwrap_or_default());
            verify_password(&password, dummy);
            false
        }
    })
    .await
    .unwrap_or(false)
}

fn check_new_password(password: &str) -> ApiResult<()> {
    if password.chars().count() < MIN_PASSWORD_LEN {
        return Err(ApiError::bad_request(format!(
            "password must be at least {MIN_PASSWORD_LEN} characters"
        )));
    }
    Ok(())
}

fn check_username(username: &str) -> ApiResult<String> {
    let name = username.trim();
    if name.is_empty() || name.chars().count() > 128 || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request(
            "user name must be 1 to 128 characters",
        ));
    }
    Ok(name.to_string())
}

// ------------------------------------------------------------------- tokens

/// A new random device token and the hash stored for it.
pub fn new_token() -> (String, String) {
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    let token = format!("bks_{}", hex::encode(bytes));
    let hash = hash_token(&token);
    (token, hash)
}

pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then(|| token.trim())
}

/// The signed-in user and device behind a request.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: String,
    pub device_id: String,
    pub username: String,
    pub display_name: String,
    pub is_admin: bool,
}

/// The built-in aligner works for the first administrator. There is nothing
/// to line up, nor anyone to do it for, before one exists.
async fn aligner_user(state: &AppState) -> ApiResult<AuthUser> {
    let (user_id, username, display_name): (String, String, String) = sqlx::query_as(
        "SELECT id, username, display_name FROM user WHERE is_admin = 1
         ORDER BY created_at, id LIMIT 1",
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::Unauthorized)?;
    Ok(AuthUser {
        user_id,
        device_id: "aligner".into(),
        username,
        display_name,
        is_admin: true,
    })
}

pub async fn authenticate_token(state: &AppState, token: &str) -> ApiResult<AuthUser> {
    let hash = hash_token(token);
    if state.config.aligner.is_some() && state.aligner.is_token(&hash) {
        return aligner_user(state).await;
    }
    let row: Option<(String, String, String, String, bool, i64)> = sqlx::query_as(
        "SELECT u.id, d.id, u.username, u.display_name, u.is_admin, d.last_seen_at
         FROM device d JOIN user u ON u.id = d.user_id
         WHERE d.token_hash = ? AND d.revoked_at IS NULL",
    )
    .bind(hash)
    .fetch_optional(&state.db)
    .await?;
    let (user_id, device_id, username, display_name, is_admin, last_seen) =
        row.ok_or(ApiError::Unauthorized)?;
    let now = now_ms();
    if now - last_seen > LAST_SEEN_GRANULARITY_MS {
        sqlx::query("UPDATE device SET last_seen_at = ? WHERE id = ?")
            .bind(now)
            .bind(&device_id)
            .execute(&state.db)
            .await?;
    }
    Ok(AuthUser {
        user_id,
        device_id,
        username,
        display_name,
        is_admin,
    })
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        if let Some(token) = bearer_token(&parts.headers) {
            return authenticate_token(state, token).await;
        }
        // Browsers cannot set headers on the requests made by <audio>, <img>
        // or a WebSocket, so reads may carry the token in the query instead.
        if matches!(parts.method, Method::GET | Method::HEAD) {
            if let Some(token) = query_token(parts.uri.query()) {
                return authenticate_token(state, &token).await;
            }
        }
        Err(ApiError::Unauthorized)
    }
}

/// The `access_token` query parameter, if there is one.
fn query_token(query: Option<&str>) -> Option<String> {
    query?
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(key, _)| *key == "access_token")
        // Tokens are plain letters and digits, so one that needs decoding
        // is not a token; it is simply not found.
        .map(|(_, value)| value.to_string())
        .filter(|value| !value.is_empty() && value.len() <= 128)
}

/// Who a user name and password belong to, for the protocols that send
/// both with every request (OPDS, KOReader sync) instead of a device token.
#[derive(Debug, Clone)]
pub struct PasswordUser {
    pub user_id: String,
    pub username: String,
    pub is_admin: bool,
    /// What the account looked like when the password was checked.
    stamp: String,
}

/// A fingerprint of an account's passwords and rights, or `None` if the
/// account is gone. A remembered sign-in is good only while this is
/// unchanged: passwords can also be reset from the command line, by another
/// process, which cannot clear this one's memory.
async fn account_stamp(state: &AppState, user_id: &str) -> sqlx::Result<Option<String>> {
    let row: Option<(Option<String>, Option<String>, bool)> =
        sqlx::query_as("SELECT password_hash, kosync_key_hash, is_admin FROM user WHERE id = ?")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?;
    Ok(row.map(|(password, key, admin)| {
        hex::encode(Sha256::digest(
            format!(
                "{}\0{}\0{admin}",
                password.unwrap_or_default(),
                key.unwrap_or_default()
            )
            .as_bytes(),
        ))
    }))
}

/// The remembered sign-in under `key`, if the account is still as it was.
async fn remembered(state: &AppState, key: &str) -> sqlx::Result<Option<PasswordUser>> {
    let found = {
        let mut memory = state.password_memory.lock().unwrap();
        memory.retain(|_, (_, at)| at.elapsed() < PASSWORD_MEMORY);
        memory.get(key).map(|(user, _)| user.clone())
    };
    let Some(user) = found else {
        return Ok(None);
    };
    if account_stamp(state, &user.user_id).await?.as_deref() == Some(user.stamp.as_str()) {
        return Ok(Some(user));
    }
    state.password_memory.lock().unwrap().remove(key);
    Ok(None)
}

async fn remember(
    state: &AppState,
    key: String,
    mut user: PasswordUser,
) -> sqlx::Result<PasswordUser> {
    user.stamp = account_stamp(state, &user.user_id)
        .await?
        .unwrap_or_default();
    let mut memory = state.password_memory.lock().unwrap();
    if memory.len() < 10_000 {
        memory.insert(key, (user.clone(), Instant::now()));
    }
    Ok(user)
}

/// How long a checked user name and password are remembered. Checking one
/// takes tens of milliseconds by design, far too slow for every cover a
/// catalogue shows; a changed password clears the memory at once.
const PASSWORD_MEMORY: Duration = Duration::from_secs(300);

/// Check a user name and password that arrive with a request, remembering
/// the answer briefly. Wrong ones count toward the sign-in rate limit.
pub(crate) async fn password_user(
    state: &AppState,
    addr: &ClientAddr,
    username: &str,
    password: &str,
) -> ApiResult<PasswordUser> {
    let key = hex::encode(Sha256::digest(
        format!("{}\0{}", username.trim().to_lowercase(), password).as_bytes(),
    ));
    if let Some(user) = remembered(state, &key).await? {
        return Ok(user);
    }
    let found = password_sign_in(state, addr, username, password).await?;
    let user = PasswordUser {
        user_id: found.id,
        username: found.username,
        is_admin: found.is_admin,
        stamp: String::new(),
    };
    Ok(remember(state, key, user).await?)
}

/// The user named by an HTTP Basic `Authorization` header.
pub(crate) async fn basic_user(parts: &mut Parts, state: &AppState) -> ApiResult<PasswordUser> {
    use base64::Engine;
    let credentials = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("basic"))
        .and_then(|(_, encoded)| {
            base64::engine::general_purpose::STANDARD
                .decode(encoded.trim())
                .ok()
        })
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .ok_or(ApiError::Unauthorized)?;
    let (username, password) = credentials.split_once(':').ok_or(ApiError::Unauthorized)?;
    let addr = ClientAddr::from_request_parts(parts, state).await?;
    password_user(state, &addr, username, password).await
}

/// Like [`AuthUser`], but only for administrators.
pub struct AdminUser(pub AuthUser);

impl FromRequestParts<AppState> for AdminUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        let user = AuthUser::from_request_parts(parts, state).await?;
        if !user.is_admin {
            return Err(ApiError::Forbidden("administrator access required".into()));
        }
        Ok(Self(user))
    }
}

// ----------------------------------------------------------- client address

/// The address of the client, looking through trusted proxies only.
pub struct ClientAddr {
    /// The direct TCP peer, if known.
    pub peer: Option<IpAddr>,
    /// The best guess at the real client.
    pub client: Option<IpAddr>,
}

impl FromRequestParts<AppState> for ClientAddr {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0.ip());
        let mut client = peer;
        if let Some(p) = peer {
            if state.config.is_trusted_proxy(p) {
                let forwarded = parts
                    .headers
                    .get("x-forwarded-for")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.rsplit(',').next())
                    .and_then(|v| v.trim().parse::<IpAddr>().ok());
                if forwarded.is_some() {
                    client = forwarded;
                }
            }
        }
        Ok(Self { peer, client })
    }
}

fn check_rate_limit(state: &AppState, ip: Option<IpAddr>) -> ApiResult<()> {
    let Some(ip) = ip else { return Ok(()) };
    let mut map = state.login_failures.lock().unwrap();
    map.retain(|_, (_, since)| since.elapsed() < LOGIN_WINDOW);
    match map.get(&ip) {
        Some((count, _)) if *count >= MAX_LOGIN_FAILURES => Err(ApiError::TooManyRequests),
        _ => Ok(()),
    }
}

fn record_failure(state: &AppState, ip: Option<IpAddr>) {
    if let Some(ip) = ip {
        let mut map = state.login_failures.lock().unwrap();
        map.entry(ip).or_insert((0, Instant::now())).0 += 1;
    }
}

// -------------------------------------------------------------------- users

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct UserOut {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub is_admin: bool,
    pub created_at: i64,
}

pub async fn user_count(state: &AppState) -> sqlx::Result<i64> {
    let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM user")
        .fetch_one(&state.db)
        .await?;
    Ok(n)
}

pub async fn create_user(
    state: &AppState,
    username: &str,
    display_name: Option<&str>,
    password: Option<&str>,
    is_admin: bool,
) -> ApiResult<UserOut> {
    let username = check_username(username)?;
    let password_hash = match password {
        Some(p) => {
            check_new_password(p)?;
            Some(hash_password_async(p.to_string()).await?)
        }
        None => None,
    };
    let kosync_key_hash = match password {
        Some(p) if state.config.kosync_enabled => Some(kosync_key_hash(p).await?),
        _ => None,
    };
    let user = UserOut {
        id: new_id(),
        display_name: display_name
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .unwrap_or(&username)
            .to_string(),
        username,
        is_admin,
        created_at: now_ms(),
    };
    let result = sqlx::query(
        "INSERT INTO user (id, username, display_name, password_hash, kosync_key_hash,
                           is_admin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&user.id)
    .bind(&user.username)
    .bind(&user.display_name)
    .bind(password_hash)
    .bind(kosync_key_hash)
    .bind(user.is_admin)
    .bind(user.created_at)
    .execute(&state.db)
    .await;
    match result {
        Ok(_) => Ok(user),
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            Err(ApiError::Conflict("that user name is taken".into()))
        }
        Err(e) => Err(e.into()),
    }
}

/// Give a user a new password and sign out all their devices. For the
/// `reset-password` command, when nobody can sign in to do it the usual way.
/// Returns false if there is no such user.
pub async fn reset_password(
    db: &sqlx::SqlitePool,
    username: &str,
    password: &str,
) -> anyhow::Result<bool> {
    check_new_password(password).map_err(|e| anyhow::anyhow!("{e}"))?;
    let hash = hash_password_async(password.to_string()).await?;
    let mut tx = db.begin().await?;
    let user: Option<(String,)> = sqlx::query_as("SELECT id FROM user WHERE username = ?")
        .bind(username.trim())
        .fetch_optional(&mut *tx)
        .await?;
    let Some((user_id,)) = user else {
        return Ok(false);
    };
    // The KOReader key belongs to the old password; a new one is made the
    // next time the new password is used to sign in.
    sqlx::query("UPDATE user SET password_hash = ?, kosync_key_hash = NULL WHERE id = ?")
        .bind(hash)
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE device SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
        .bind(now_ms())
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}

/// Create the administrator from `ADMIN_USER` / `ADMIN_PASSWORD` on first run.
pub async fn ensure_env_admin(state: &AppState) -> anyhow::Result<()> {
    let (Some(user), Some(password)) = (&state.config.admin_user, &state.config.admin_password)
    else {
        return Ok(());
    };
    if user_count(state).await? > 0 {
        return Ok(());
    }
    create_user(state, user, None, Some(password), true)
        .await
        .map_err(|e| anyhow::anyhow!("creating ADMIN_USER: {e}"))?;
    tracing::info!(username = %user, "created administrator from ADMIN_USER");
    Ok(())
}

// ----------------------------------------------------------------- handlers

#[derive(Serialize)]
struct InfoOut {
    name: &'static str,
    version: &'static str,
    api_version: u32,
    needs_setup: bool,
    auth: AuthMethods,
    /// Whether administrators can add books through the API.
    uploads: bool,
    /// Whether the Audiobookshelf-compatible API is served under `/abs`.
    abs_compat: bool,
    /// Whether the OPDS catalogue is served under `/opds`.
    opds: bool,
    /// Whether KOReader progress sync is served under `/kosync`.
    kosync: bool,
    /// Whether missing descriptions and covers are looked up online.
    metadata_lookup: bool,
}

#[derive(Serialize)]
struct AuthMethods {
    password: bool,
    trusted_header: bool,
    /// Present when sign-in through an OpenID Connect provider is on.
    oidc: Option<OidcMethod>,
}

#[derive(Serialize)]
struct OidcMethod {
    /// What to call it on the sign-in button.
    name: String,
}

/// Public: what a client needs to know before signing in.
async fn info(State(state): State<AppState>) -> ApiResult<Json<InfoOut>> {
    Ok(Json(InfoOut {
        name: "books-server",
        version: env!("CARGO_PKG_VERSION"),
        api_version: 1,
        needs_setup: user_count(&state).await? == 0,
        auth: AuthMethods {
            password: true,
            trusted_header: state.config.trusted_proxy_header.is_some(),
            oidc: state.config.oidc.as_ref().map(|oidc| OidcMethod {
                name: oidc.name.clone(),
            }),
        },
        uploads: state.config.uploads_enabled,
        abs_compat: state.config.abs_compat,
        opds: state.config.opds_enabled,
        kosync: state.config.kosync_enabled,
        metadata_lookup: state.config.metadata_lookup,
    }))
}

#[derive(Deserialize)]
struct SetupIn {
    username: String,
    password: String,
    display_name: Option<String>,
}

/// Public, first run only: create the administrator.
async fn setup(
    State(state): State<AppState>,
    Json(body): Json<SetupIn>,
) -> ApiResult<(StatusCode, Json<UserOut>)> {
    let done = || ApiError::Conflict("setup has already been completed".into());
    if user_count(&state).await? > 0 {
        return Err(done());
    }
    let user = create_user(
        &state,
        &body.username,
        body.display_name.as_deref(),
        Some(&body.password),
        true,
    )
    .await?;
    // Two setups at the same moment could both get this far. Only the
    // earlier account stands, so a race cannot make a second administrator.
    let (first,): (String,) = sqlx::query_as("SELECT id FROM user ORDER BY created_at, id LIMIT 1")
        .fetch_one(&state.db)
        .await?;
    if first != user.id {
        sqlx::query("DELETE FROM user WHERE id = ?")
            .bind(&user.id)
            .execute(&state.db)
            .await?;
        return Err(done());
    }
    Ok((StatusCode::CREATED, Json(user)))
}

#[derive(Deserialize)]
struct LoginIn {
    username: Option<String>,
    password: Option<String>,
    /// Shown in the device list, for example "Peter's iPhone".
    device_name: Option<String>,
    platform: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct LoginOut {
    pub(crate) token: String,
    pub(crate) device_id: String,
    pub(crate) user: UserOut,
}

async fn find_user(
    state: &AppState,
    username: &str,
) -> sqlx::Result<Option<(UserOut, Option<String>)>> {
    let row: Option<(String, String, String, bool, i64, Option<String>)> = sqlx::query_as(
        "SELECT id, username, display_name, is_admin, created_at, password_hash
         FROM user WHERE username = ?",
    )
    .bind(username)
    .fetch_optional(&state.db)
    .await?;
    Ok(
        row.map(|(id, username, display_name, is_admin, created_at, hash)| {
            (
                UserOut {
                    id,
                    username,
                    display_name,
                    is_admin,
                    created_at,
                },
                hash,
            )
        }),
    )
}

/// The user named by the trusted proxy header, when that sign-in is enabled
/// and the request really comes from a configured proxy.
async fn trusted_header_user(
    state: &AppState,
    headers: &HeaderMap,
    addr: &ClientAddr,
) -> ApiResult<Option<UserOut>> {
    let Some(header_name) = &state.config.trusted_proxy_header else {
        return Ok(None);
    };
    let Some(peer) = addr.peer else {
        return Ok(None);
    };
    if !state.config.is_trusted_proxy(peer) {
        return Ok(None);
    }
    let Some(name) = headers
        .get(header_name.as_str())
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| !v.is_empty())
    else {
        return Ok(None);
    };
    if let Some((user, _)) = find_user(state, name).await? {
        return Ok(Some(user));
    }
    if state.config.trusted_proxy_auto_create {
        // The first account on a fresh server becomes the administrator.
        let first = user_count(state).await? == 0;
        return Ok(Some(create_user(state, name, None, None, first).await?));
    }
    Ok(None)
}

/// Check a user name and password, with the per-address rate limit.
pub(crate) async fn password_sign_in(
    state: &AppState,
    addr: &ClientAddr,
    username: &str,
    password: &str,
) -> ApiResult<UserOut> {
    check_rate_limit(state, addr.client)?;
    let found = find_user(state, username.trim()).await?;
    let hash = found.as_ref().and_then(|(_, h)| h.clone());
    if !verify_password_async(password.to_string(), hash).await {
        record_failure(state, addr.client);
        return Err(ApiError::BadCredentials);
    }
    let user = found.map(|(u, _)| u).ok_or(ApiError::BadCredentials)?;
    if state.config.kosync_enabled {
        remember_kosync_key(state, &user.id, password).await?;
    }
    Ok(user)
}

/// What KOReader sends in place of a password: its MD5, in hex.
pub fn kosync_key(password: &str) -> String {
    use md5::Digest;
    hex::encode(md5::Md5::digest(password.as_bytes()).as_slice())
}

async fn kosync_key_hash(password: &str) -> anyhow::Result<String> {
    hash_password_async(kosync_key(password)).await
}

/// After a good password sign-in: keep a hash of the KOReader key if the
/// account has none yet (the feature was turned on later, or the password
/// was reset from the command line).
async fn remember_kosync_key(state: &AppState, user_id: &str, password: &str) -> ApiResult<()> {
    let (missing,): (bool,) =
        sqlx::query_as("SELECT kosync_key_hash IS NULL FROM user WHERE id = ?")
            .bind(user_id)
            .fetch_one(&state.db)
            .await?;
    if missing {
        sqlx::query("UPDATE user SET kosync_key_hash = ? WHERE id = ? AND kosync_key_hash IS NULL")
            .bind(kosync_key_hash(password).await?)
            .bind(user_id)
            .execute(&state.db)
            .await?;
    }
    Ok(())
}

/// Check a user name and KOReader key, as [`password_user`] does for a
/// password: remembered briefly, and wrong ones count toward the limit.
pub(crate) async fn kosync_user(
    state: &AppState,
    addr: &ClientAddr,
    username: &str,
    key: &str,
) -> ApiResult<PasswordUser> {
    let memory_key = hex::encode(Sha256::digest(
        format!("kosync\0{}\0{}", username.trim().to_lowercase(), key).as_bytes(),
    ));
    if let Some(user) = remembered(state, &memory_key).await? {
        return Ok(user);
    }
    check_rate_limit(state, addr.client)?;
    let row: Option<(String, String, bool, Option<String>)> = sqlx::query_as(
        "SELECT id, username, is_admin, kosync_key_hash FROM user WHERE username = ?",
    )
    .bind(username.trim())
    .fetch_optional(&state.db)
    .await?;
    let hash = row.as_ref().and_then(|r| r.3.clone());
    if !verify_password_async(key.to_ascii_lowercase(), hash).await {
        record_failure(state, addr.client);
        return Err(ApiError::BadCredentials);
    }
    let (user_id, username, is_admin, _) = row.ok_or(ApiError::BadCredentials)?;
    let user = PasswordUser {
        user_id,
        username,
        is_admin,
        stamp: String::new(),
    };
    Ok(remember(state, memory_key, user).await?)
}

/// Register a device for a user; returns its token and id.
pub(crate) async fn issue_device(
    state: &AppState,
    user_id: &str,
    name: Option<&str>,
    platform: Option<&str>,
) -> ApiResult<(String, String)> {
    let (token, token_hash) = new_token();
    let device_id = new_id();
    let now = now_ms();
    // Shown in device lists, so keep both short and printable.
    let tidy = |text: &str, max: usize| -> String {
        text.chars()
            .filter(|c| !c.is_control())
            .take(max)
            .collect::<String>()
            .trim()
            .to_string()
    };
    let device_name = name
        .map(|n| tidy(n, 100))
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Unnamed device".into());
    let platform = platform.map(|p| tidy(p, 32)).filter(|p| !p.is_empty());
    sqlx::query(
        "INSERT INTO device (id, user_id, name, platform, token_hash, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&device_id)
    .bind(user_id)
    .bind(device_name)
    .bind(platform)
    .bind(token_hash)
    .bind(now)
    .bind(now)
    .execute(&state.db)
    .await?;
    Ok((token, device_id))
}

async fn login(
    State(state): State<AppState>,
    addr: ClientAddr,
    headers: HeaderMap,
    Json(body): Json<LoginIn>,
) -> ApiResult<Json<LoginOut>> {
    let user = match (&body.username, &body.password) {
        (Some(username), Some(password)) => {
            password_sign_in(&state, &addr, username, password).await?
        }
        _ => trusted_header_user(&state, &headers, &addr)
            .await?
            .ok_or(ApiError::BadCredentials)?,
    };
    let (token, device_id) = issue_device(
        &state,
        &user.id,
        body.device_name.as_deref(),
        body.platform.as_deref(),
    )
    .await?;
    Ok(Json(LoginOut {
        token,
        device_id,
        user,
    }))
}

async fn revoke_device(state: &AppState, user_id: &str, device_id: &str) -> ApiResult<()> {
    let done = sqlx::query(
        "UPDATE device SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
    )
    .bind(now_ms())
    .bind(device_id)
    .bind(user_id)
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(())
}

async fn logout(State(state): State<AppState>, user: AuthUser) -> ApiResult<StatusCode> {
    revoke_device(&state, &user.user_id, &user.device_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
struct MeOut {
    id: String,
    username: String,
    display_name: String,
    is_admin: bool,
    device_id: String,
}

async fn me(user: AuthUser) -> Json<MeOut> {
    Json(MeOut {
        id: user.user_id,
        username: user.username,
        display_name: user.display_name,
        is_admin: user.is_admin,
        device_id: user.device_id,
    })
}

#[derive(Deserialize)]
struct PasswordIn {
    current_password: Option<String>,
    new_password: String,
}

/// Change the password. Every other device is signed out.
async fn change_password(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<PasswordIn>,
) -> ApiResult<StatusCode> {
    check_new_password(&body.new_password)?;
    let (existing,): (Option<String>,) =
        sqlx::query_as("SELECT password_hash FROM user WHERE id = ?")
            .bind(&user.user_id)
            .fetch_one(&state.db)
            .await?;
    if existing.is_some() {
        let current = body.current_password.clone().unwrap_or_default();
        if !verify_password_async(current, existing).await {
            return Err(ApiError::BadCredentials);
        }
    }
    let kosync = match state.config.kosync_enabled {
        true => Some(kosync_key_hash(&body.new_password).await?),
        false => None,
    };
    let hash = hash_password_async(body.new_password).await?;
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE user SET password_hash = ?, kosync_key_hash = ? WHERE id = ?")
        .bind(hash)
        .bind(kosync)
        .bind(&user.user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE device SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL",
    )
    .bind(now_ms())
    .bind(&user.user_id)
    .bind(&user.device_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    state.password_memory.lock().unwrap().clear();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
struct DeviceOut {
    id: String,
    name: String,
    platform: Option<String>,
    created_at: i64,
    last_seen_at: i64,
    #[sqlx(skip)]
    current: bool,
}

async fn list_devices(
    State(state): State<AppState>,
    user: AuthUser,
) -> ApiResult<Json<Vec<DeviceOut>>> {
    let mut devices: Vec<DeviceOut> = sqlx::query_as(
        "SELECT id, name, platform, created_at, last_seen_at FROM device
         WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC",
    )
    .bind(&user.user_id)
    .fetch_all(&state.db)
    .await?;
    for d in &mut devices {
        d.current = d.id == user.device_id;
    }
    Ok(Json(devices))
}

async fn delete_device(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    revoke_device(&state, &user.user_id, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_users(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> ApiResult<Json<Vec<UserOut>>> {
    let users = sqlx::query_as(
        "SELECT id, username, display_name, is_admin, created_at FROM user ORDER BY username",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(users))
}

#[derive(Deserialize)]
struct NewUserIn {
    username: String,
    password: Option<String>,
    display_name: Option<String>,
    #[serde(default)]
    is_admin: bool,
}

async fn add_user(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(body): Json<NewUserIn>,
) -> ApiResult<(StatusCode, Json<UserOut>)> {
    let other_sign_in = state.config.trusted_proxy_header.is_some() || state.config.oidc.is_some();
    if body.password.is_none() && !other_sign_in {
        return Err(ApiError::bad_request("password is required"));
    }
    let user = create_user(
        &state,
        &body.username,
        body.display_name.as_deref(),
        body.password.as_deref(),
        body.is_admin,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(user)))
}

async fn delete_user(
    State(state): State<AppState>,
    admin: AdminUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    if id == admin.0.user_id {
        return Err(ApiError::bad_request("you cannot delete your own account"));
    }
    let fonts = crate::fonts::files_of(&state, &id).await?;
    let done = sqlx::query("DELETE FROM user WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    state.password_memory.lock().unwrap().clear();
    for font in fonts {
        let _ = tokio::fs::remove_file(font).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/info", get(info))
        .route("/setup", post(setup))
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/me", get(me))
        .route("/me/password", put(change_password))
        .route("/devices", get(list_devices))
        .route("/devices/{id}", delete(delete_device))
        .route("/users", get(list_users).post(add_user))
        .route("/users/{id}", delete(delete_user))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_round_trip() {
        let hash = hash_password("correct horse").unwrap();
        assert!(hash.starts_with("$argon2id$"));
        assert!(verify_password("correct horse", &hash));
        assert!(!verify_password("wrong", &hash));
        assert!(!verify_password("anything", "not a hash"));
    }

    #[test]
    fn tokens_are_unique_and_hashed() {
        let (a, ha) = new_token();
        let (b, _) = new_token();
        assert_ne!(a, b);
        assert_eq!(a.len(), 4 + 64);
        assert_eq!(ha, hash_token(&a));
        assert_ne!(ha, a);
    }
}

//! Optional sign-in through an OpenID Connect provider (Authentik, Keycloak,
//! Authelia, Pocket ID and so on).
//!
//! The server is the relying party and runs the authorization code flow
//! itself, so apps never see the provider's tokens. An app opens
//! `/api/auth/oidc/start` in a browser, the person signs in at the provider,
//! and the browser comes back to the app with a one-time code that the app
//! swaps for an ordinary device token. From then on nothing differs from a
//! password sign-in.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

use anyhow::{anyhow, bail, Context};
use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    auth::{self, LoginOut, UserOut},
    config::OidcConfig,
    error::{ApiError, ApiResult},
    now_ms, AppState,
};

/// How long someone may take at the provider's sign-in page.
const LOGIN_TTL: Duration = Duration::from_secs(600);
/// How long the app has to swap its one-time code for a token.
const GRANT_TTL: Duration = Duration::from_secs(120);
/// Sign-ins in flight at once; `start` needs no account, so this is capped.
const MAX_PENDING: usize = 2000;
const DISCOVERY_TTL: Duration = Duration::from_secs(3600);
const CLOCK_LEEWAY_SECONDS: i64 = 60;
/// Where the Earmark apps receive the one-time code.
const APP_SCHEME: &str = "books://";

#[derive(Debug, Clone, Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    userinfo_endpoint: Option<String>,
    #[serde(default)]
    token_endpoint_auth_methods_supported: Vec<String>,
}

/// A sign-in that has been sent to the provider and has not come back yet.
struct Login {
    created: Instant,
    nonce: String,
    verifier: String,
    return_to: String,
    client_state: Option<String>,
    challenge: Option<String>,
}

/// A finished sign-in waiting for the app to collect its token.
struct Grant {
    created: Instant,
    user_id: String,
    challenge: Option<String>,
}

#[derive(Default)]
pub struct OidcState {
    http: OnceLock<reqwest::Client>,
    discovery: tokio::sync::Mutex<Option<(Instant, Arc<Discovery>)>>,
    logins: Mutex<HashMap<String, Login>>,
    grants: Mutex<HashMap<String, Grant>>,
}

impl OidcState {
    fn http(&self) -> anyhow::Result<&reqwest::Client> {
        if let Some(client) = self.http.get() {
            return Ok(client);
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("books-server/", env!("CARGO_PKG_VERSION")))
            .build()
            .context("building the HTTP client for OIDC")?;
        Ok(self.http.get_or_init(|| client))
    }
}

fn random_string() -> String {
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    URL_SAFE_NO_PAD.encode(bytes)
}

fn s256(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn same_issuer(a: &str, b: &str) -> bool {
    a.trim_end_matches('/') == b.trim_end_matches('/')
}

fn settings(state: &AppState) -> ApiResult<&OidcConfig> {
    state.config.oidc.as_ref().ok_or(ApiError::NotFound)
}

/// The address the provider sends the browser back to. It must be registered
/// with the provider exactly.
pub fn callback_url(public_url: &str) -> String {
    format!(
        "{}/api/auth/oidc/callback",
        public_url.trim_end_matches('/')
    )
}

async fn discover(state: &AppState, config: &OidcConfig) -> anyhow::Result<Arc<Discovery>> {
    let mut cached = state.oidc.discovery.lock().await;
    if let Some((at, found)) = cached.as_ref() {
        if at.elapsed() < DISCOVERY_TTL {
            return Ok(found.clone());
        }
    }
    let url = format!(
        "{}/.well-known/openid-configuration",
        config.issuer.trim_end_matches('/')
    );
    let found: Discovery = state
        .oidc
        .http()?
        .get(&url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .with_context(|| format!("fetching {url}"))?
        .json()
        .await
        .with_context(|| format!("reading {url}"))?;
    if !same_issuer(&found.issuer, &config.issuer) {
        bail!(
            "the provider calls itself {:?}, but OIDC_ISSUER is {:?}",
            found.issuer,
            config.issuer
        );
    }
    let found = Arc::new(found);
    *cached = Some((Instant::now(), found.clone()));
    Ok(found)
}

// -------------------------------------------------------------------- start

/// Whether a finished sign-in may be handed to this address.
fn check_return_to(config: &OidcConfig, return_to: &str) -> ApiResult<bool> {
    if return_to.contains('#') || return_to.chars().any(char::is_control) {
        return Err(ApiError::bad_request("return_to must not have a fragment"));
    }
    // A path on this server, as the browser sees it.
    let local =
        return_to.starts_with('/') && !return_to.starts_with("//") && !return_to.contains('\\');
    if local {
        return Ok(true);
    }
    let allowed = return_to.starts_with(APP_SCHEME)
        || config
            .redirects
            .iter()
            .any(|prefix| return_to.starts_with(prefix.as_str()));
    if !allowed {
        return Err(ApiError::bad_request(
            "return_to must be a path on this server, a books:// address or listed in OIDC_REDIRECTS",
        ));
    }
    Ok(false)
}

fn check_challenge(challenge: &str) -> ApiResult<()> {
    let ok = challenge.len() == 43
        && challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !ok {
        return Err(ApiError::bad_request(
            "code_challenge must be the base64url SHA-256 of the code verifier",
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
struct StartQuery {
    return_to: String,
    state: Option<String>,
    code_challenge: Option<String>,
}

/// Public: send the browser to the provider's sign-in page.
async fn start(
    State(state): State<AppState>,
    Query(query): Query<StartQuery>,
) -> ApiResult<Response> {
    let config = settings(&state)?;
    let public_url = state
        .config
        .public_url
        .as_deref()
        .ok_or_else(|| anyhow!("OIDC is on without a public URL"))?;
    let local = check_return_to(config, &query.return_to)?;
    match &query.code_challenge {
        Some(challenge) => check_challenge(challenge)?,
        // Outside this server's own pages the code could reach another app
        // that claims the same address, so it must be bound to its asker.
        None if !local => {
            return Err(ApiError::bad_request(
                "code_challenge is required for this return_to",
            ))
        }
        None => {}
    }
    if query.state.as_deref().is_some_and(|s| s.len() > 512) {
        return Err(ApiError::bad_request("state is too long"));
    }
    let discovery = discover(&state, config).await?;

    let login_state = random_string();
    let nonce = random_string();
    let verifier = random_string();
    let mut url = reqwest::Url::parse(&discovery.authorization_endpoint)
        .context("the provider's authorization endpoint is not a URL")?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &config.client_id)
        .append_pair("redirect_uri", &callback_url(public_url))
        .append_pair("scope", &config.scopes)
        .append_pair("state", &login_state)
        .append_pair("nonce", &nonce)
        .append_pair("code_challenge", &s256(&verifier))
        .append_pair("code_challenge_method", "S256");

    {
        let mut logins = state.oidc.logins.lock().unwrap();
        logins.retain(|_, login| login.created.elapsed() < LOGIN_TTL);
        if logins.len() >= MAX_PENDING {
            return Err(ApiError::TooManyRequests);
        }
        logins.insert(
            login_state,
            Login {
                created: Instant::now(),
                nonce,
                verifier,
                return_to: query.return_to,
                client_state: query.state,
                challenge: query.code_challenge,
            },
        );
    }
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Redirect::to(url.as_str()),
    )
        .into_response())
}

// ----------------------------------------------------------------- callback

/// Why a sign-in that reached the provider did not produce an account.
struct Refusal {
    code: &'static str,
    message: String,
}

impl Refusal {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl From<anyhow::Error> for Refusal {
    fn from(error: anyhow::Error) -> Self {
        tracing::warn!(error = ?error, "OIDC sign-in failed");
        Self::new(
            "sign_in_failed",
            "The sign-in could not be completed. The server log has the details.",
        )
    }
}

impl From<sqlx::Error> for Refusal {
    fn from(error: sqlx::Error) -> Self {
        anyhow::Error::from(error).into()
    }
}

fn with_params(base: &str, params: &[(&str, &str)]) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(params)
        .finish();
    let joiner = if base.contains('?') { '&' } else { '?' };
    format!("{base}{joiner}{query}")
}

#[derive(Deserialize)]
struct CallbackQuery {
    state: Option<String>,
    code: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

/// Public: the provider sends the browser back here.
async fn callback(
    State(state): State<AppState>,
    Query(query): Query<CallbackQuery>,
) -> ApiResult<Response> {
    let config = settings(&state)?;
    let login = query
        .state
        .as_deref()
        .and_then(|s| state.oidc.logins.lock().unwrap().remove(s))
        .filter(|login| login.created.elapsed() < LOGIN_TTL);
    let Some(login) = login else {
        return Ok((
            StatusCode::BAD_REQUEST,
            "This sign-in has expired or was already used. Go back to Earmark and try again.",
        )
            .into_response());
    };

    let outcome = match (&query.code, &query.error) {
        (_, Some(error)) => Err(Refusal::new(
            "provider_refused",
            query
                .error_description
                .clone()
                .unwrap_or_else(|| format!("The sign-in was not completed ({error}).")),
        )),
        (Some(code), None) => finish(&state, config, &login, code).await,
        (None, None) => Err(Refusal::new(
            "sign_in_failed",
            "The provider sent no sign-in code.",
        )),
    };

    let client_state = login.client_state.as_deref();
    let mut params: Vec<(&str, &str)> = Vec::new();
    let code;
    match &outcome {
        Ok(user_id) => {
            code = random_string();
            let mut grants = state.oidc.grants.lock().unwrap();
            grants.retain(|_, grant| grant.created.elapsed() < GRANT_TTL);
            grants.insert(
                auth::hash_token(&code),
                Grant {
                    created: Instant::now(),
                    user_id: user_id.clone(),
                    challenge: login.challenge.clone(),
                },
            );
            params.push(("code", &code));
        }
        Err(refusal) => {
            params.push(("error", refusal.code));
            params.push(("error_description", &refusal.message));
        }
    }
    if let Some(s) = client_state {
        params.push(("state", s));
    }
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Redirect::to(&with_params(&login.return_to, &params)),
    )
        .into_response())
}

#[derive(Deserialize)]
struct TokenReply {
    id_token: Option<String>,
    access_token: Option<String>,
}

/// Swap the provider's code for the person's claims and find their account.
async fn finish(
    state: &AppState,
    config: &OidcConfig,
    login: &Login,
    code: &str,
) -> Result<String, Refusal> {
    let discovery = discover(state, config).await?;
    let public_url = state.config.public_url.as_deref().unwrap_or_default();
    let redirect_uri = callback_url(public_url);
    let http = state.oidc.http()?;

    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri.as_str()),
        ("code_verifier", login.verifier.as_str()),
    ];
    let mut request = http.post(&discovery.token_endpoint);
    let methods = &discovery.token_endpoint_auth_methods_supported;
    let post_only = !methods.is_empty()
        && !methods.iter().any(|m| m == "client_secret_basic")
        && methods.iter().any(|m| m == "client_secret_post");
    match &config.client_secret {
        Some(secret) if post_only => {
            form.push(("client_id", &config.client_id));
            form.push(("client_secret", secret));
        }
        Some(secret) => request = request.basic_auth(&config.client_id, Some(secret)),
        None => form.push(("client_id", &config.client_id)),
    }
    let reply = request
        .form(&form)
        .send()
        .await
        .context("calling the provider's token endpoint")?;
    if !reply.status().is_success() {
        let status = reply.status();
        let body = reply.text().await.unwrap_or_default();
        return Err(anyhow!(
            "the provider's token endpoint answered {status}: {}",
            body.chars().take(500).collect::<String>()
        )
        .into());
    }
    let tokens: TokenReply = reply.json().await.context("reading the token reply")?;
    let id_token = tokens
        .id_token
        .ok_or_else(|| anyhow!("the provider sent no ID token"))?;
    let mut claims = id_token_claims(&id_token, config, &discovery, &login.nonce)?;

    // Providers may leave the profile out of the ID token and serve it from
    // the userinfo endpoint instead.
    let wanted = [
        Some(config.username_claim.as_str()),
        config
            .admin_group
            .as_ref()
            .map(|_| config.groups_claim.as_str()),
    ];
    let missing = wanted
        .iter()
        .flatten()
        .any(|claim| claims.get(*claim).is_none());
    if let (true, Some(endpoint), Some(access_token)) =
        (missing, &discovery.userinfo_endpoint, &tokens.access_token)
    {
        let info: Value = http
            .get(endpoint)
            .bearer_auth(access_token)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .context("calling the provider's userinfo endpoint")?
            .json()
            .await
            .context("reading the userinfo reply")?;
        if info.get("sub") != claims.get("sub") {
            return Err(anyhow!("userinfo is about a different subject").into());
        }
        if let (Some(target), Some(extra)) = (claims.as_object_mut(), info.as_object()) {
            for (key, value) in extra {
                target.entry(key.clone()).or_insert_with(|| value.clone());
            }
        }
    }
    account_for(state, config, &claims).await
}

/// The claims of an ID token that came straight from the token endpoint.
///
/// Its signature is not checked: OpenID Connect Core 3.1.3.7 allows the TLS
/// connection to the token endpoint to stand in for it in the code flow,
/// which is the only flow used here.
fn id_token_claims(
    token: &str,
    config: &OidcConfig,
    discovery: &Discovery,
    nonce: &str,
) -> anyhow::Result<Value> {
    let payload = token
        .split('.')
        .nth(1)
        .ok_or_else(|| anyhow!("the ID token is not a JWT"))?;
    let bytes = URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .context("decoding the ID token")?;
    let claims: Value = serde_json::from_slice(&bytes).context("reading the ID token")?;

    let issuer = claims["iss"].as_str().unwrap_or_default();
    if !same_issuer(issuer, &discovery.issuer) {
        bail!("the ID token is from {issuer:?}");
    }
    let audience_ok = match &claims["aud"] {
        Value::String(aud) => aud == &config.client_id,
        Value::Array(list) => list.iter().any(|aud| aud == config.client_id.as_str()),
        _ => false,
    };
    if !audience_ok {
        bail!("the ID token is for another client");
    }
    let expires = claims["exp"].as_i64().unwrap_or(0);
    if expires + CLOCK_LEEWAY_SECONDS < now_ms() / 1000 {
        bail!("the ID token has expired");
    }
    if claims["nonce"].as_str() != Some(nonce) {
        bail!("the ID token does not belong to this sign-in");
    }
    if claims["sub"].as_str().is_none_or(str::is_empty) {
        bail!("the ID token names no subject");
    }
    Ok(claims)
}

fn in_group(claims: &Value, claim: &str, group: &str) -> bool {
    match &claims[claim] {
        Value::Array(list) => list.iter().any(|g| g == group),
        Value::String(one) => one.split([' ', ',']).any(|g| g == group),
        _ => false,
    }
}

/// The Earmark account for a signed-in person: the one already tied to their
/// subject, else one with their user name, else (if allowed) a new one.
async fn account_for(
    state: &AppState,
    config: &OidcConfig,
    claims: &Value,
) -> Result<String, Refusal> {
    let subject = claims["sub"].as_str().unwrap_or_default();
    let admin = config
        .admin_group
        .as_deref()
        .map(|group| in_group(claims, &config.groups_claim, group));

    let known: Option<(String,)> = sqlx::query_as("SELECT id FROM user WHERE oidc_subject = ?")
        .bind(subject)
        .fetch_optional(&state.db)
        .await?;
    let user_id = match known {
        Some((id,)) => id,
        None => {
            let name = claims[config.username_claim.as_str()]
                .as_str()
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .ok_or_else(|| {
                    Refusal::new(
                        "no_user_name",
                        format!(
                            "The provider did not send a user name (claim \"{}\").",
                            config.username_claim
                        ),
                    )
                })?;
            let existing: Option<(String, Option<String>)> =
                sqlx::query_as("SELECT id, oidc_subject FROM user WHERE username = ?")
                    .bind(name)
                    .fetch_optional(&state.db)
                    .await?;
            let id = match existing {
                Some((_, Some(_))) => {
                    return Err(Refusal::new(
                        "account_mismatch",
                        format!("The Earmark account \"{name}\" belongs to a different sign-in."),
                    ))
                }
                Some((id, None)) if config.link_by_username => id,
                Some(_) => {
                    return Err(Refusal::new(
                        "account_not_linked",
                        format!("The Earmark account \"{name}\" is not set up for this sign-in."),
                    ))
                }
                None if config.auto_create => {
                    // The first account on a fresh server is the administrator.
                    let first = auth::user_count(state).await? == 0;
                    let created = auth::create_user(
                        state,
                        name,
                        claims["name"].as_str(),
                        None,
                        admin.unwrap_or(first),
                    )
                    .await
                    .map_err(|e| Refusal::new("account_not_created", e.to_string()))?;
                    tracing::info!(username = %created.username, "created account from OIDC sign-in");
                    created.id
                }
                None => {
                    return Err(Refusal::new(
                        "account_not_found",
                        format!(
                            "There is no Earmark account named \"{name}\". Ask the administrator to add one."
                        ),
                    ))
                }
            };
            sqlx::query("UPDATE user SET oidc_subject = ? WHERE id = ?")
                .bind(subject)
                .bind(&id)
                .execute(&state.db)
                .await?;
            id
        }
    };
    if let Some(is_admin) = admin {
        sqlx::query("UPDATE user SET is_admin = ? WHERE id = ? AND is_admin != ?")
            .bind(is_admin)
            .bind(&user_id)
            .bind(is_admin)
            .execute(&state.db)
            .await?;
    }
    Ok(user_id)
}

// -------------------------------------------------------------------- token

#[derive(Deserialize)]
struct TokenIn {
    code: String,
    code_verifier: Option<String>,
    device_name: Option<String>,
    platform: Option<String>,
}

/// Public: swap the one-time code for a device token.
async fn token(
    State(state): State<AppState>,
    Json(body): Json<TokenIn>,
) -> ApiResult<Json<LoginOut>> {
    settings(&state)?;
    let invalid = || ApiError::bad_request("the sign-in code is not valid or has expired");
    let grant = state
        .oidc
        .grants
        .lock()
        .unwrap()
        .remove(&auth::hash_token(&body.code))
        .filter(|grant| grant.created.elapsed() < GRANT_TTL)
        .ok_or_else(invalid)?;
    if let Some(challenge) = &grant.challenge {
        let verifier = body.code_verifier.as_deref().unwrap_or_default();
        if &s256(verifier) != challenge {
            return Err(invalid());
        }
    }
    let user: UserOut = sqlx::query_as(
        "SELECT id, username, display_name, is_admin, created_at FROM user WHERE id = ?",
    )
    .bind(&grant.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(invalid)?;
    let (token, device_id) = auth::issue_device(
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

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/oidc/start", get(start))
        .route("/auth/oidc/callback", get(callback))
        .route("/auth/oidc/token", post(token))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> OidcConfig {
        OidcConfig {
            issuer: "https://id.example.org".into(),
            client_id: "books".into(),
            client_secret: None,
            scopes: "openid profile email".into(),
            name: "Single sign-on".into(),
            username_claim: "preferred_username".into(),
            auto_create: false,
            link_by_username: true,
            admin_group: None,
            groups_claim: "groups".into(),
            redirects: vec!["https://reader.example.org/".into()],
        }
    }

    #[test]
    fn return_addresses() {
        let c = config();
        assert!(check_return_to(&c, "/admin/").unwrap());
        assert!(check_return_to(&c, "/books/?x=1").unwrap());
        assert!(!check_return_to(&c, "books://oidc").unwrap());
        assert!(!check_return_to(&c, "https://reader.example.org/done").unwrap());
        assert!(check_return_to(&c, "//evil.example.org/").is_err());
        assert!(check_return_to(&c, "/\\evil.example.org/").is_err());
        assert!(check_return_to(&c, "https://evil.example.org/").is_err());
        assert!(check_return_to(&c, "/admin/#x").is_err());
    }

    #[test]
    fn pkce_challenge_matches_the_rfc_example() {
        // RFC 7636, appendix B.
        assert_eq!(
            s256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert!(check_challenge("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM").is_ok());
        assert!(check_challenge("short").is_err());
    }

    #[test]
    fn params_are_appended_and_escaped() {
        assert_eq!(
            with_params("/admin/", &[("code", "a b")]),
            "/admin/?code=a+b"
        );
        assert_eq!(
            with_params("books://oidc?x=1", &[("state", "s&t")]),
            "books://oidc?x=1&state=s%26t"
        );
    }

    #[test]
    fn groups_as_list_or_text() {
        let claims = serde_json::json!({ "groups": ["readers", "admins"], "roles": "a b" });
        assert!(in_group(&claims, "groups", "admins"));
        assert!(!in_group(&claims, "groups", "admin"));
        assert!(in_group(&claims, "roles", "b"));
        assert!(!in_group(&claims, "none", "b"));
    }
}

//! OIDC sign-in, against a small stand-in for a provider that runs in the
//! test process and speaks real HTTP.

mod common;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::{
    extract::{Form, State},
    http::{header, HeaderMap, Method, StatusCode},
    routing::{get, post},
    Json, Router,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use books_server::config::{Config, OidcConfig};
use common::TestServer;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const PUBLIC_URL: &str = "https://books.example.org/library";
const CALLBACK: &str = "https://books.example.org/library/api/auth/oidc/callback";

/// What the pretend provider remembers and how it should behave.
#[derive(Default)]
struct Provider {
    /// Claims for the ID token, by the code that was handed out for them.
    codes: HashMap<String, (Value, String)>,
    /// Claims served only from the userinfo endpoint.
    userinfo: Value,
    /// Requests the token endpoint turned down, for the test to read.
    complaints: Vec<String>,
}

type Shared = Arc<Mutex<Provider>>;

struct Issuer {
    url: String,
    shared: Shared,
}

impl Issuer {
    async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let shared = Shared::default();
        let discovery = json!({
            "issuer": url,
            "authorization_endpoint": format!("{url}/authorize"),
            "token_endpoint": format!("{url}/token"),
            "userinfo_endpoint": format!("{url}/userinfo"),
            "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
        });
        let app = Router::new()
            .route(
                "/.well-known/openid-configuration",
                get(move || async move { Json(discovery) }),
            )
            .route("/token", post(token_endpoint))
            .route("/userinfo", get(userinfo_endpoint))
            .with_state((shared.clone(), url.clone()));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { url, shared }
    }

    fn config(&self) -> OidcConfig {
        OidcConfig {
            issuer: self.url.clone(),
            client_id: "books".into(),
            client_secret: Some("s3cret".into()),
            scopes: "openid profile email".into(),
            name: "Example ID".into(),
            username_claim: "preferred_username".into(),
            auto_create: false,
            link_by_username: true,
            admin_group: None,
            groups_claim: "groups".into(),
            redirects: vec![],
        }
    }

    /// Play the person signing in at the provider: returns the code the
    /// provider would send the browser back with.
    fn sign_in(&self, authorize_url: &str, claims: Value) -> String {
        let asked = query_of(authorize_url);
        assert_eq!(asked["response_type"], "code");
        assert_eq!(asked["client_id"], "books");
        assert_eq!(asked["redirect_uri"], CALLBACK);
        assert_eq!(asked["scope"], "openid profile email");
        assert_eq!(asked["code_challenge_method"], "S256");
        let mut claims = claims;
        claims["nonce"] = json!(asked["nonce"]);
        let mut provider = self.shared.lock().unwrap();
        let code = format!("code-{}", provider.codes.len() + 1);
        provider
            .codes
            .insert(code.clone(), (claims, asked["code_challenge"].clone()));
        code
    }
}

fn refuse(provider: &mut Provider, why: &str) -> (StatusCode, Json<Value>) {
    provider.complaints.push(why.to_string());
    (
        StatusCode::BAD_REQUEST,
        Json(json!({ "error": "invalid_grant" })),
    )
}

async fn token_endpoint(
    State((shared, url)): State<(Shared, String)>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> (StatusCode, Json<Value>) {
    let mut provider = shared.lock().unwrap();
    let expected = format!("Basic {}", STANDARD.encode("books:s3cret"));
    if headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        != Some(expected.as_str())
    {
        return refuse(&mut provider, "client not authenticated");
    }
    if form.get("grant_type").map(String::as_str) != Some("authorization_code")
        || form.get("redirect_uri").map(String::as_str) != Some(CALLBACK)
    {
        return refuse(&mut provider, "wrong grant or redirect_uri");
    }
    let code = form.get("code").cloned().unwrap_or_default();
    let Some((mut claims, challenge)) = provider.codes.remove(&code) else {
        return refuse(&mut provider, "unknown code");
    };
    let verifier = form.get("code_verifier").cloned().unwrap_or_default();
    if URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())) != challenge {
        return refuse(&mut provider, "PKCE verifier does not match");
    }
    if claims.get("iss").is_none() {
        claims["iss"] = json!(url);
    }
    if claims.get("aud").is_none() {
        claims["aud"] = json!("books");
    }
    if claims.get("exp").is_none() {
        claims["exp"] = json!(books_server::now_ms() / 1000 + 300);
    }
    let id_token = format!(
        "{}.{}.c2ln",
        URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
        URL_SAFE_NO_PAD.encode(claims.to_string())
    );
    (
        StatusCode::OK,
        Json(json!({ "access_token": "at-1", "token_type": "Bearer", "id_token": id_token })),
    )
}

async fn userinfo_endpoint(
    State((shared, _)): State<(Shared, String)>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    if headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        != Some("Bearer at-1")
    {
        return (StatusCode::UNAUTHORIZED, Json(json!({})));
    }
    (
        StatusCode::OK,
        Json(shared.lock().unwrap().userinfo.clone()),
    )
}

fn query_of(url: &str) -> HashMap<String, String> {
    let query = url.split_once('?').map(|(_, q)| q).unwrap_or_default();
    url::form_urlencoded::parse(query.as_bytes())
        .into_owned()
        .collect()
}

fn location(reply: &common::Reply) -> String {
    assert_eq!(
        reply.status,
        StatusCode::SEE_OTHER,
        "{}",
        String::from_utf8_lossy(&reply.bytes)
    );
    reply.headers[header::LOCATION]
        .to_str()
        .unwrap()
        .to_string()
}

async fn server_with(issuer: &Issuer, adjust: impl FnOnce(&mut OidcConfig)) -> TestServer {
    let mut oidc = issuer.config();
    adjust(&mut oidc);
    TestServer::with_config(|config: &mut Config| {
        config.public_url = Some(PUBLIC_URL.into());
        config.oidc = Some(oidc);
    })
    .await
}

/// Go through start and callback as a browser would; returns where the
/// browser ends up.
async fn browser_round_trip(
    server: &TestServer,
    issuer: &Issuer,
    start_query: &str,
    claims: Value,
) -> String {
    let start = server
        .call(
            Method::GET,
            &format!("/api/auth/oidc/start?{start_query}"),
            None,
            None,
        )
        .await;
    let authorize = location(&start);
    assert!(authorize.starts_with(&format!("{}/authorize?", issuer.url)));
    let code = issuer.sign_in(&authorize, claims);
    let state = &query_of(&authorize)["state"];
    let back = server
        .call(
            Method::GET,
            &format!("/api/auth/oidc/callback?code={code}&state={state}"),
            None,
            None,
        )
        .await;
    location(&back)
}

async fn redeem(server: &TestServer, body: Value) -> common::Reply {
    server.post("/api/auth/oidc/token", None, body).await
}

#[tokio::test]
async fn off_unless_configured() {
    let server = TestServer::new().await;
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["auth"]["oidc"], Value::Null);
    let start = server
        .call(
            Method::GET,
            "/api/auth/oidc/start?return_to=/admin/",
            None,
            None,
        )
        .await;
    assert_eq!(start.status, StatusCode::NOT_FOUND);
    let token = redeem(&server, json!({ "code": "x" })).await;
    assert_eq!(token.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn an_existing_account_signs_in_and_stays_linked() {
    let issuer = Issuer::start().await;
    let server = server_with(&issuer, |_| {}).await;
    let admin = server.setup_admin().await;
    let admin_id = server.get("/api/me", &admin).await.json()["id"].clone();

    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["auth"]["oidc"]["name"], "Example ID");

    let landed = browser_round_trip(
        &server,
        &issuer,
        "return_to=/library/admin/&state=tab%201",
        json!({ "sub": "subject-1", "preferred_username": "Admin" }),
    )
    .await;
    assert!(landed.starts_with("/library/admin/?code="), "{landed}");
    let params = query_of(&landed);
    assert_eq!(params["state"], "tab 1");

    let reply = redeem(
        &server,
        json!({ "code": params["code"], "device_name": "Browser", "platform": "web" }),
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    let signed_in = reply.json();
    assert_eq!(signed_in["user"]["id"], admin_id);
    let token = signed_in["token"].as_str().unwrap();
    assert!(token.starts_with("bks_"));
    let me = server.get("/api/me", token).await.json();
    assert_eq!(me["username"], "admin");
    assert_eq!(me["is_admin"], true);

    // The code works once.
    let again = redeem(&server, json!({ "code": params["code"] })).await;
    assert_eq!(again.status, StatusCode::BAD_REQUEST);

    // From now on the subject decides, whatever the provider calls them.
    let landed = browser_round_trip(
        &server,
        &issuer,
        "return_to=/",
        json!({ "sub": "subject-1", "preferred_username": "renamed" }),
    )
    .await;
    let reply = redeem(&server, json!({ "code": query_of(&landed)["code"] })).await;
    assert_eq!(reply.json()["user"]["id"], admin_id);

    // Someone else cannot take the account by using its name.
    let landed = browser_round_trip(
        &server,
        &issuer,
        "return_to=/",
        json!({ "sub": "subject-2", "preferred_username": "admin" }),
    )
    .await;
    let params = query_of(&landed);
    assert_eq!(params["error"], "account_mismatch");
    assert!(!params.contains_key("code"));
    assert!(issuer.shared.lock().unwrap().complaints.is_empty());
}

#[tokio::test]
async fn unknown_people_are_turned_away_unless_accounts_are_created() {
    let issuer = Issuer::start().await;
    let server = server_with(&issuer, |_| {}).await;
    server.setup_admin().await;
    let landed = browser_round_trip(
        &server,
        &issuer,
        "return_to=/",
        json!({ "sub": "s-9", "preferred_username": "stranger" }),
    )
    .await;
    let params = query_of(&landed);
    assert_eq!(params["error"], "account_not_found");
    assert!(params["error_description"].contains("stranger"));

    let server = server_with(&issuer, |oidc| oidc.auto_create = true).await;
    let landed = browser_round_trip(
        &server,
        &issuer,
        "return_to=/",
        json!({ "sub": "s-1", "preferred_username": "first", "name": "First Person" }),
    )
    .await;
    let first = redeem(&server, json!({ "code": query_of(&landed)["code"] }))
        .await
        .json();
    assert_eq!(first["user"]["username"], "first");
    assert_eq!(first["user"]["display_name"], "First Person");
    // The first account on a fresh server runs it.
    assert_eq!(first["user"]["is_admin"], true);

    let landed = browser_round_trip(
        &server,
        &issuer,
        "return_to=/",
        json!({ "sub": "s-2", "preferred_username": "second" }),
    )
    .await;
    let second = redeem(&server, json!({ "code": query_of(&landed)["code"] }))
        .await
        .json();
    assert_eq!(second["user"]["is_admin"], false);
}

#[tokio::test]
async fn linking_by_name_can_be_turned_off() {
    let issuer = Issuer::start().await;
    let server = server_with(&issuer, |oidc| oidc.link_by_username = false).await;
    server.setup_admin().await;
    let landed = browser_round_trip(
        &server,
        &issuer,
        "return_to=/",
        json!({ "sub": "s-1", "preferred_username": "admin" }),
    )
    .await;
    assert_eq!(query_of(&landed)["error"], "account_not_linked");
}

#[tokio::test]
async fn a_group_decides_who_is_administrator() {
    let issuer = Issuer::start().await;
    let server = server_with(&issuer, |oidc| {
        oidc.auto_create = true;
        oidc.admin_group = Some("books-admins".into());
    })
    .await;
    let sign_in = |groups: Value| {
        let (server, issuer) = (&server, &issuer);
        async move {
            let landed = browser_round_trip(
                server,
                issuer,
                "return_to=/",
                json!({ "sub": "s-1", "preferred_username": "sam", "groups": groups }),
            )
            .await;
            redeem(server, json!({ "code": query_of(&landed)["code"] }))
                .await
                .json()
        }
    };
    assert_eq!(sign_in(json!(["readers"])).await["user"]["is_admin"], false);
    assert_eq!(
        sign_in(json!(["readers", "books-admins"])).await["user"]["is_admin"],
        true
    );
    assert_eq!(sign_in(json!([])).await["user"]["is_admin"], false);
}

#[tokio::test]
async fn the_profile_may_come_from_userinfo() {
    let issuer = Issuer::start().await;
    let server = server_with(&issuer, |oidc| oidc.auto_create = true).await;
    issuer.shared.lock().unwrap().userinfo =
        json!({ "sub": "s-1", "preferred_username": "from-userinfo" });
    let landed = browser_round_trip(&server, &issuer, "return_to=/", json!({ "sub": "s-1" })).await;
    let reply = redeem(&server, json!({ "code": query_of(&landed)["code"] }))
        .await
        .json();
    assert_eq!(reply["user"]["username"], "from-userinfo");

    // Userinfo about somebody else is not believed.
    issuer.shared.lock().unwrap().userinfo =
        json!({ "sub": "s-other", "preferred_username": "admin" });
    let landed = browser_round_trip(&server, &issuer, "return_to=/", json!({ "sub": "s-2" })).await;
    assert_eq!(query_of(&landed)["error"], "sign_in_failed");
}

#[tokio::test]
async fn apps_must_prove_they_started_the_sign_in() {
    let issuer = Issuer::start().await;
    let server = server_with(&issuer, |_| {}).await;
    server.setup_admin().await;

    // Outside the server's own pages a code challenge is required.
    let bare = server
        .call(
            Method::GET,
            "/api/auth/oidc/start?return_to=books://oidc",
            None,
            None,
        )
        .await;
    assert_eq!(bare.status, StatusCode::BAD_REQUEST);
    for elsewhere in [
        "https://evil.example.org/",
        "//evil.example.org/",
        "otherapp://x",
    ] {
        let reply = server
            .call(
                Method::GET,
                &format!(
                    "/api/auth/oidc/start?return_to={elsewhere}&code_challenge={}",
                    "a".repeat(43)
                ),
                None,
                None,
            )
            .await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{elsewhere}");
    }

    let verifier = "the-app-keeps-this-to-itself-0123456789abcdef";
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let start = format!("return_to=books://oidc&state=s1&code_challenge={challenge}");
    let claims = json!({ "sub": "s-1", "preferred_username": "admin" });

    let landed = browser_round_trip(&server, &issuer, &start, claims.clone()).await;
    assert!(landed.starts_with("books://oidc?code="), "{landed}");
    let code = query_of(&landed)["code"].clone();
    let stolen = redeem(&server, json!({ "code": code, "code_verifier": "a guess" })).await;
    assert_eq!(stolen.status, StatusCode::BAD_REQUEST);
    // A failed attempt uses the code up.
    let late = redeem(&server, json!({ "code": code, "code_verifier": verifier })).await;
    assert_eq!(late.status, StatusCode::BAD_REQUEST);

    let landed = browser_round_trip(&server, &issuer, &start, claims).await;
    let code = query_of(&landed)["code"].clone();
    let ok = redeem(
        &server,
        json!({ "code": code, "code_verifier": verifier, "device_name": "iPhone", "platform": "ios" }),
    )
    .await;
    assert_eq!(ok.status, StatusCode::OK, "{:?}", ok.json());
    let token = ok.json()["token"].as_str().unwrap().to_string();
    let devices = server.get("/api/devices", &token).await.json();
    assert!(devices
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["name"] == "iPhone" && d["platform"] == "ios"));
}

#[tokio::test]
async fn tokens_that_do_not_fit_are_refused() {
    let issuer = Issuer::start().await;
    let server = server_with(&issuer, |_| {}).await;
    server.setup_admin().await;
    let base = json!({ "sub": "s-1", "preferred_username": "admin" });
    let with = |key: &str, value: Value| {
        let mut claims = base.clone();
        claims[key] = value;
        claims
    };
    for claims in [
        with("aud", json!("another-client")),
        with("iss", json!("https://someone-else.example.org")),
        with("exp", json!(1_000)),
    ] {
        let landed = browser_round_trip(&server, &issuer, "return_to=/", claims).await;
        let params = query_of(&landed);
        assert_eq!(params["error"], "sign_in_failed");
        assert!(!params.contains_key("code"));
    }

    // An answer to a sign-in nobody started, or one already used.
    let stray = server
        .call(
            Method::GET,
            "/api/auth/oidc/callback?code=code-1&state=made-up",
            None,
            None,
        )
        .await;
    assert_eq!(stray.status, StatusCode::BAD_REQUEST);

    // The person pressed "cancel" at the provider.
    let start = server
        .call(
            Method::GET,
            "/api/auth/oidc/start?return_to=/admin/",
            None,
            None,
        )
        .await;
    let state = query_of(&location(&start))["state"].clone();
    let cancelled = server
        .call(
            Method::GET,
            &format!("/api/auth/oidc/callback?error=access_denied&state={state}"),
            None,
            None,
        )
        .await;
    let landed = location(&cancelled);
    assert!(
        landed.starts_with("/admin/?error=provider_refused"),
        "{landed}"
    );
}

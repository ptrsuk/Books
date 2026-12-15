mod common;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use common::{request_from, TestServer};
use serde_json::json;

#[tokio::test]
async fn info_and_health_are_public() {
    let server = TestServer::new().await;
    let health = server.call(Method::GET, "/api/health", None, None).await;
    assert_eq!(health.status, StatusCode::OK);
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["name"], "books-server");
    assert_eq!(info["needs_setup"], true);
    assert_eq!(info["auth"]["trusted_header"], false);

    server.setup_admin().await;
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["needs_setup"], false);
}

#[tokio::test]
async fn setup_only_works_once() {
    let server = TestServer::new().await;
    let short = server
        .post(
            "/api/setup",
            None,
            json!({ "username": "admin", "password": "short" }),
        )
        .await;
    assert_eq!(short.status, StatusCode::BAD_REQUEST);
    server.setup_admin().await;
    let again = server
        .post(
            "/api/setup",
            None,
            json!({ "username": "other", "password": "long enough" }),
        )
        .await;
    assert_eq!(again.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn tokens_gate_everything_else() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;

    for path in [
        "/api/me",
        "/api/works",
        "/api/devices",
        "/api/sync/pull",
        "/api/library/scan",
    ] {
        let anonymous = server.call(Method::GET, path, None, None).await;
        assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED, "{path}");
        let forged = server.get(path, "bks_not_a_real_token").await;
        assert_eq!(forged.status, StatusCode::UNAUTHORIZED, "{path}");
    }
    let me = server.get("/api/me", &token).await.json();
    assert_eq!(me["username"], "admin");
    assert_eq!(me["is_admin"], true);

    let wrong = server
        .post(
            "/api/auth/login",
            None,
            json!({ "username": "admin", "password": "wrong password" }),
        )
        .await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    assert_eq!(wrong.json()["error"]["code"], "bad_credentials");
    let unknown = server
        .post(
            "/api/auth/login",
            None,
            json!({ "username": "nobody", "password": "wrong password" }),
        )
        .await;
    assert_eq!(unknown.status, StatusCode::UNAUTHORIZED);
    // User names are case-insensitive.
    server.login("ADMIN", "correct horse", "Shouty").await;
}

#[tokio::test]
async fn devices_can_be_listed_and_signed_out() {
    let server = TestServer::new().await;
    let phone = server.setup_admin().await;
    let tablet = server.login("admin", "correct horse", "Tablet").await;

    let devices = server.get("/api/devices", &phone).await.json();
    let devices = devices.as_array().unwrap();
    assert_eq!(devices.len(), 2);
    let tablet_id = devices.iter().find(|d| d["name"] == "Tablet").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(devices.iter().filter(|d| d["current"] == true).count(), 1);

    // Sign the tablet out from the phone.
    let gone = server
        .call(
            Method::DELETE,
            &format!("/api/devices/{tablet_id}"),
            Some(&phone),
            None,
        )
        .await;
    assert_eq!(gone.status, StatusCode::NO_CONTENT);
    assert_eq!(
        server.get("/api/me", &tablet).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(server.get("/api/me", &phone).await.status, StatusCode::OK);

    // Logging out revokes the current token.
    let out = server
        .call(Method::POST, "/api/auth/logout", Some(&phone), None)
        .await;
    assert_eq!(out.status, StatusCode::NO_CONTENT);
    assert_eq!(
        server.get("/api/me", &phone).await.status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn admins_manage_users_and_others_cannot() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    let created = server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "reader", "password": "reader password" }),
        )
        .await;
    assert_eq!(created.status, StatusCode::CREATED);
    let reader_id = created.json()["id"].as_str().unwrap().to_string();
    let duplicate = server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "Reader", "password": "reader password" }),
        )
        .await;
    assert_eq!(duplicate.status, StatusCode::CONFLICT);

    let reader = server.login("reader", "reader password", "Kindle").await;
    assert_eq!(
        server.get("/api/users", &reader).await.status,
        StatusCode::FORBIDDEN
    );
    let scan = server
        .call(Method::POST, "/api/library/scan", Some(&reader), None)
        .await;
    assert_eq!(scan.status, StatusCode::FORBIDDEN);
    // A user cannot sign out someone else's device.
    let devices = server.get("/api/devices", &admin).await.json();
    let admin_device = devices[0]["id"].as_str().unwrap();
    let other = server
        .call(
            Method::DELETE,
            &format!("/api/devices/{admin_device}"),
            Some(&reader),
            None,
        )
        .await;
    assert_eq!(other.status, StatusCode::NOT_FOUND);

    assert_eq!(
        server
            .get("/api/users", &admin)
            .await
            .json()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let deleted = server
        .call(
            Method::DELETE,
            &format!("/api/users/{reader_id}"),
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    assert_eq!(
        server.get("/api/me", &reader).await.status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn changing_password_signs_out_other_devices() {
    let server = TestServer::new().await;
    let phone = server.setup_admin().await;
    let tablet = server.login("admin", "correct horse", "Tablet").await;

    let wrong = server
        .call(
            Method::PUT,
            "/api/me/password",
            Some(&phone),
            Some(json!({ "current_password": "nope", "new_password": "battery staple" })),
        )
        .await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    let changed = server
        .call(
            Method::PUT,
            "/api/me/password",
            Some(&phone),
            Some(json!({ "current_password": "correct horse", "new_password": "battery staple" })),
        )
        .await;
    assert_eq!(changed.status, StatusCode::NO_CONTENT);
    assert_eq!(server.get("/api/me", &phone).await.status, StatusCode::OK);
    assert_eq!(
        server.get("/api/me", &tablet).await.status,
        StatusCode::UNAUTHORIZED
    );
    server.login("admin", "battery staple", "Tablet").await;
}

#[tokio::test]
async fn repeated_failures_are_rate_limited() {
    let server = TestServer::new().await;
    server.setup_admin().await;
    let attempt = |password: &'static str| {
        let builder = Request::builder()
            .method(Method::POST)
            .uri("/api/auth/login")
            .header(header::CONTENT_TYPE, "application/json");
        let body = json!({ "username": "admin", "password": password }).to_string();
        request_from("203.0.113.9", builder, Body::from(body))
    };
    for _ in 0..10 {
        assert_eq!(
            server.send(attempt("wrong password")).await.status,
            StatusCode::UNAUTHORIZED
        );
    }
    // Even the right password is refused from that address for a while...
    assert_eq!(
        server.send(attempt("correct horse")).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    // ...but other addresses are unaffected.
    server.login("admin", "correct horse", "Elsewhere").await;
}

#[tokio::test]
async fn env_admin_is_created_on_first_run_only() {
    let server = TestServer::with_config(|c| {
        c.admin_user = Some("boss".into());
        c.admin_password = Some("from the environment".into());
    })
    .await;
    books_server::auth::ensure_env_admin(&server.state)
        .await
        .unwrap();
    books_server::auth::ensure_env_admin(&server.state)
        .await
        .unwrap();
    let token = server.login("boss", "from the environment", "x").await;
    assert_eq!(
        server
            .get("/api/users", &token)
            .await
            .json()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

fn header_login(peer: &str, user: Option<&str>) -> Request<Body> {
    let mut builder = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/login")
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(u) = user {
        builder = builder.header("Tailscale-User-Login", u);
    }
    request_from(
        peer,
        builder,
        Body::from(json!({ "device_name": "Proxy device" }).to_string()),
    )
}

#[tokio::test]
async fn trusted_header_sign_in_needs_a_trusted_proxy() {
    let server = TestServer::with_config(|c| {
        c.trusted_proxy_header = Some("tailscale-user-login".into());
        c.trusted_proxies = books_server::config::parse_proxies("127.0.0.1,10.0.0.0/8").unwrap();
    })
    .await;
    server.setup_admin().await;
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["auth"]["trusted_header"], true);

    // From the proxy, for a known user: signed in without a password.
    let ok = server.send(header_login("10.1.2.3", Some("admin"))).await;
    assert_eq!(ok.status, StatusCode::OK);
    let token = ok.json()["token"].as_str().unwrap().to_string();
    assert_eq!(
        server.get("/api/me", &token).await.json()["username"],
        "admin"
    );

    // The same header from anywhere else is ignored.
    let spoofed = server
        .send(header_login("192.168.1.50", Some("admin")))
        .await;
    assert_eq!(spoofed.status, StatusCode::UNAUTHORIZED);
    // Unknown users are not created unless that is switched on.
    let unknown = server
        .send(header_login("10.1.2.3", Some("stranger")))
        .await;
    assert_eq!(unknown.status, StatusCode::UNAUTHORIZED);
    // No header, no sign-in.
    let missing = server.send(header_login("10.1.2.3", None)).await;
    assert_eq!(missing.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn trusted_header_is_ignored_when_not_configured() {
    let server = TestServer::new().await;
    server.setup_admin().await;
    let reply = server.send(header_login("127.0.0.1", Some("admin"))).await;
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn trusted_header_can_create_users() {
    let server = TestServer::with_config(|c| {
        c.trusted_proxy_header = Some("tailscale-user-login".into());
        c.trusted_proxies = books_server::config::parse_proxies("127.0.0.1").unwrap();
        c.trusted_proxy_auto_create = true;
    })
    .await;
    let first = server
        .send(header_login("127.0.0.1", Some("peter@example.com")))
        .await;
    assert_eq!(first.status, StatusCode::OK);
    assert_eq!(first.json()["user"]["is_admin"], true);
    let second = server
        .send(header_login("127.0.0.1", Some("guest@example.com")))
        .await;
    assert_eq!(second.json()["user"]["is_admin"], false);
}

#[tokio::test]
async fn base_path_prefixes_every_route() {
    let server = TestServer::with_config(|c| c.base_path = "/books".into()).await;
    let under = server
        .call(Method::GET, "/books/api/health", None, None)
        .await;
    assert_eq!(under.status, StatusCode::OK);
    let root = server.call(Method::GET, "/api/health", None, None).await;
    assert_eq!(root.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn responses_tell_browsers_not_to_guess_types_or_leak_addresses() {
    let server = TestServer::new().await;
    for path in ["/api/health", "/api/me", "/admin/", "/nowhere"] {
        let reply = server.call(Method::GET, path, None, None).await;
        assert_eq!(reply.headers["x-content-type-options"], "nosniff", "{path}");
        assert_eq!(reply.headers["referrer-policy"], "no-referrer", "{path}");
    }
}

#[tokio::test]
async fn device_names_are_kept_short_and_printable() {
    let server = TestServer::new().await;
    server.setup_admin().await;
    let long = format!("Phone\u{7}\n{}", "x".repeat(500));
    let token = server.login("admin", "correct horse", &long).await;
    let devices = server.get("/api/devices", &token).await.json();
    let name = devices
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["current"] == true)
        .unwrap()["name"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(name.chars().count(), 100);
    assert!(name.starts_with("Phonexxx"));
}

#[tokio::test]
async fn a_password_can_be_reset_from_outside() {
    let server = TestServer::new().await;
    let old_token = server.setup_admin().await;
    let db = &server.state.db;

    assert!(
        !books_server::auth::reset_password(db, "nobody", "a new password")
            .await
            .unwrap()
    );
    assert!(books_server::auth::reset_password(db, "admin", "short")
        .await
        .is_err());
    assert!(
        books_server::auth::reset_password(db, "Admin", "a new password")
            .await
            .unwrap()
    );

    // Every device is signed out, the old password is gone, the new one works.
    let me = server.get("/api/me", &old_token).await;
    assert_eq!(me.status, StatusCode::UNAUTHORIZED);
    let old = server
        .post(
            "/api/auth/login",
            None,
            json!({ "username": "admin", "password": "correct horse" }),
        )
        .await;
    assert_eq!(old.status, StatusCode::UNAUTHORIZED);
    server.login("admin", "a new password", "Phone").await;
}

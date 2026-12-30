//! What the server does for the web reader: serving the built app, taking
//! the token from the query where a browser cannot set a header, and CORS
//! for a reader hosted on another origin.

mod common;

use std::fs;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use common::{fill_library, TestServer};

fn web_dir(dir: &std::path::Path) -> std::path::PathBuf {
    let web = dir.join("web");
    fs::create_dir_all(web.join("assets")).unwrap();
    fs::write(
        web.join("index.html"),
        "<!doctype html><title>Books</title>",
    )
    .unwrap();
    fs::write(web.join("assets/app-abc123.js"), "console.log('books')").unwrap();
    fs::write(web.join("icon.svg"), "<svg/>").unwrap();
    web
}

#[tokio::test]
async fn web_reader_is_served_beside_the_api() {
    let holder = tempfile::tempdir().unwrap();
    let web = web_dir(holder.path());
    let server = TestServer::with_config(|c| c.web_dir = Some(web)).await;

    let page = server.call(Method::GET, "/", None, None).await;
    assert_eq!(page.status, StatusCode::OK);
    assert!(String::from_utf8_lossy(&page.bytes).contains("<title>Books</title>"));
    assert!(page.headers[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .starts_with("text/html"));
    // The page itself is always revalidated, so an upgrade shows up at once.
    assert_eq!(page.headers[header::CACHE_CONTROL], "no-cache");

    let script = server
        .call(Method::GET, "/assets/app-abc123.js", None, None)
        .await;
    assert_eq!(script.status, StatusCode::OK);
    assert_eq!(script.bytes, b"console.log('books')");
    assert!(!script.headers.contains_key(header::CACHE_CONTROL));

    // The icon keeps its name when it changes, so it is asked for again too.
    let icon = server.call(Method::GET, "/icon.svg?v=1", None, None).await;
    assert_eq!(icon.status, StatusCode::OK);
    assert_eq!(icon.headers[header::CACHE_CONTROL], "no-cache");

    let missing = server
        .call(Method::GET, "/assets/nope.js", None, None)
        .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    // Paths cannot climb out of the folder.
    let escape = server
        .call(Method::GET, "/../config/books.db", None, None)
        .await;
    assert_ne!(escape.status, StatusCode::OK);

    // The API is untouched.
    let health = server.call(Method::GET, "/api/health", None, None).await;
    assert_eq!(health.status, StatusCode::OK);
    let unknown = server.call(Method::GET, "/api/nope", None, None).await;
    assert_eq!(unknown.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn web_reader_follows_the_base_path() {
    let holder = tempfile::tempdir().unwrap();
    let web = web_dir(holder.path());
    let server = TestServer::with_config(|c| {
        c.web_dir = Some(web);
        c.base_path = "/books".into();
    })
    .await;
    let page = server.call(Method::GET, "/books/", None, None).await;
    assert_eq!(page.status, StatusCode::OK);
    // Without the slash the page's relative links would point at the wrong place.
    let bare = server.call(Method::GET, "/books", None, None).await;
    assert_eq!(bare.status, StatusCode::PERMANENT_REDIRECT);
    assert_eq!(bare.headers[header::LOCATION], "/books/");
    let script = server
        .call(Method::GET, "/books/assets/app-abc123.js", None, None)
        .await;
    assert_eq!(script.status, StatusCode::OK);
    let health = server
        .call(Method::GET, "/books/api/health", None, None)
        .await;
    assert_eq!(health.status, StatusCode::OK);
}

#[tokio::test]
async fn without_a_web_folder_the_server_is_api_only() {
    let server = TestServer::new().await;
    let page = server.call(Method::GET, "/", None, None).await;
    assert_eq!(page.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn reads_accept_the_token_in_the_query() {
    let server = TestServer::new().await;
    fill_library(&server.library());
    let token = server.setup_admin().await;
    server.scan().await;

    let works = server.get("/api/works?kind=epub", &token).await.json();
    let edition = works["works"][0]["editions"][0]["id"].as_str().unwrap();

    // As an <audio> or <img> element would ask: no header, token in the URL.
    let path = format!("/api/editions/{edition}/file");
    let with_token = server
        .call(
            Method::GET,
            &format!("{path}?access_token={token}"),
            None,
            None,
        )
        .await;
    assert_eq!(with_token.status, StatusCode::OK);
    let cover = server
        .call(
            Method::GET,
            &format!("/api/editions/{edition}/cover?size=thumb&access_token={token}"),
            None,
            None,
        )
        .await;
    assert_ne!(cover.status, StatusCode::UNAUTHORIZED);

    let none = server.call(Method::GET, &path, None, None).await;
    assert_eq!(none.status, StatusCode::UNAUTHORIZED);
    let wrong = server
        .call(
            Method::GET,
            &format!("{path}?access_token=bks_wrong"),
            None,
            None,
        )
        .await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    let empty = server
        .call(Method::GET, &format!("{path}?access_token="), None, None)
        .await;
    assert_eq!(empty.status, StatusCode::UNAUTHORIZED);

    // Only reads: a link someone is tricked into opening must not change anything.
    let write = server
        .call(
            Method::POST,
            &format!("/api/auth/logout?access_token={token}"),
            None,
            None,
        )
        .await;
    assert_eq!(write.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        server.get("/api/me", &token).await.status,
        StatusCode::OK,
        "the token still works"
    );
}

fn preflight(origin: &str) -> Request<Body> {
    Request::builder()
        .method(Method::OPTIONS)
        .uri("/api/works")
        .header(header::ORIGIN, origin)
        .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
        .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "authorization")
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn cors_is_off_unless_origins_are_named() {
    let server = TestServer::new().await;
    let reply = server.send(preflight("https://reader.example")).await;
    assert!(!reply
        .headers
        .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
}

#[tokio::test]
async fn cors_allows_only_the_named_origins() {
    let server =
        TestServer::with_config(|c| c.cors_origins = vec!["https://reader.example".into()]).await;

    let allowed = server.send(preflight("https://reader.example")).await;
    assert_eq!(
        allowed.headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "https://reader.example"
    );
    let headers = allowed.headers[header::ACCESS_CONTROL_ALLOW_HEADERS]
        .to_str()
        .unwrap()
        .to_ascii_lowercase();
    assert!(headers.contains("authorization") && headers.contains("range"));
    // Tokens travel in a header, never in a cookie.
    assert!(!allowed
        .headers
        .contains_key(header::ACCESS_CONTROL_ALLOW_CREDENTIALS));

    let other = server.send(preflight("https://evil.example")).await;
    assert!(!other
        .headers
        .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));

    let info = server
        .send(
            Request::builder()
                .uri("/api/info")
                .header(header::ORIGIN, "https://reader.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(info.status, StatusCode::OK);
    assert_eq!(
        info.headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "https://reader.example"
    );
}

#[tokio::test]
async fn cors_star_allows_any_origin() {
    let server = TestServer::with_config(|c| c.cors_origins = vec!["*".into()]).await;
    let reply = server.send(preflight("https://anything.example")).await;
    assert_eq!(reply.headers[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
}

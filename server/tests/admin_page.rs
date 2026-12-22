mod common;

use axum::http::{header, Method, StatusCode};
use common::TestServer;

#[tokio::test]
async fn page_and_assets_are_served_without_signing_in() {
    let server = TestServer::new().await;
    for (path, kind, marker) in [
        (
            "/admin/",
            "text/html",
            "<title>Earmark server admin</title>",
        ),
        ("/admin/app.js", "text/javascript", "use strict"),
        ("/admin/app.css", "text/css", "color-scheme"),
        ("/admin/icon.svg", "image/svg+xml", "<svg"),
    ] {
        let reply = server.call(Method::GET, path, None, None).await;
        assert_eq!(reply.status, StatusCode::OK, "{path}");
        let content_type = reply.headers[header::CONTENT_TYPE].to_str().unwrap();
        assert!(content_type.starts_with(kind), "{path}: {content_type}");
        assert!(
            String::from_utf8_lossy(&reply.bytes).contains(marker),
            "{path}"
        );
        // No inline scripts or third-party content are ever allowed.
        let csp = reply.headers[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(csp.contains("default-src 'self'"), "{path}");
    }
    assert_eq!(
        server
            .call(Method::GET, "/nothing-here", None, None)
            .await
            .status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn page_works_on_a_sub_path() {
    let server = TestServer::with_config(|c| c.base_path = "/books".into()).await;
    // Relative URLs in the page need the trailing slash.
    let bare = server.call(Method::GET, "/books/admin", None, None).await;
    assert_eq!(bare.status, StatusCode::PERMANENT_REDIRECT);
    assert_eq!(bare.headers[header::LOCATION], "/books/admin/");
    let page = server.call(Method::GET, "/books/admin/", None, None).await;
    assert_eq!(page.status, StatusCode::OK);
    assert_eq!(
        server
            .call(Method::GET, "/books/admin/app.js", None, None)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        server.call(Method::GET, "/admin/", None, None).await.status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn bare_admin_path_redirects() {
    let server = TestServer::new().await;
    let bare = server.call(Method::GET, "/admin", None, None).await;
    assert_eq!(bare.status, StatusCode::PERMANENT_REDIRECT);
    assert_eq!(bare.headers[header::LOCATION], "/admin/");
}

//! The built-in admin page at `/admin/`: first-run setup, sign-in, and a status view of the
//! library, devices and users. Three small static files compiled into the
//! binary; everything it does goes through the public API.

use axum::{
    extract::OriginalUri,
    http::{header, HeaderName, HeaderValue},
    response::{IntoResponse, Redirect, Response},
    routing::get,
    Router,
};

use crate::AppState;

/// Scripts, styles and requests only from this server; covers are shown
/// from blob: URLs because they are fetched with the token.
const CSP: &str =
    "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'";

fn asset(content_type: &'static str, body: &'static str) -> Response {
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(content_type)),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
            (
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(CSP),
            ),
            (
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
            (
                HeaderName::from_static("referrer-policy"),
                HeaderValue::from_static("no-referrer"),
            ),
        ],
        body,
    )
        .into_response()
}

/// The page uses relative URLs, so it must be opened with the trailing
/// slash: `/admin/`, not `/admin`.
async fn to_slash(OriginalUri(uri): OriginalUri) -> Redirect {
    Redirect::permanent(&format!("{}/", uri.path()))
}

async fn index() -> Response {
    asset(
        "text/html; charset=utf-8",
        include_str!("../admin/index.html"),
    )
}

async fn script() -> Response {
    asset(
        "text/javascript; charset=utf-8",
        include_str!("../admin/app.js"),
    )
}

async fn style() -> Response {
    asset("text/css; charset=utf-8", include_str!("../admin/app.css"))
}

async fn icon() -> Response {
    asset("image/svg+xml", include_str!("../admin/icon.svg"))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/admin", get(to_slash))
        .route("/admin/", get(index))
        .route("/admin/app.js", get(script))
        .route("/admin/app.css", get(style))
        .route("/admin/icon.svg", get(icon))
}

mod common;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use common::{copy_fixture, write_epub, Reply, TestServer};

fn basic(user: &str, password: &str) -> String {
    format!("Basic {}", STANDARD.encode(format!("{user}:{password}")))
}

async fn fetch(server: &TestServer, path: &str, authorization: Option<&str>) -> Reply {
    let mut builder = Request::builder().method(Method::GET).uri(path);
    if let Some(value) = authorization {
        builder = builder.header(header::AUTHORIZATION, value);
    }
    server.send(builder.body(Body::empty()).unwrap()).await
}

/// Fetch a feed as the administrator and parse it; panics if it is not XML.
async fn feed(server: &TestServer, path: &str) -> String {
    let reply = fetch(server, path, Some(&basic("admin", "correct horse"))).await;
    assert_eq!(reply.status, StatusCode::OK, "{path}");
    let text = String::from_utf8(reply.bytes).unwrap();
    roxmltree::Document::parse(&text).unwrap_or_else(|e| panic!("{path}: {e}\n{text}"));
    text
}

/// The `href`s of links with this `rel`, in document order.
fn links(xml: &str, rel: &str) -> Vec<String> {
    roxmltree::Document::parse(xml)
        .unwrap()
        .descendants()
        .filter(|n| n.has_tag_name("link") && n.attribute("rel") == Some(rel))
        .map(|n| n.attribute("href").unwrap().to_string())
        .collect()
}

fn titles(xml: &str) -> Vec<String> {
    roxmltree::Document::parse(xml)
        .unwrap()
        .descendants()
        .filter(|n| n.has_tag_name("entry"))
        .map(|entry| {
            entry
                .children()
                .find(|n| n.has_tag_name("title"))
                .and_then(|n| n.text())
                .unwrap_or_default()
                .to_string()
        })
        .collect()
}

async fn library() -> TestServer {
    let server = TestServer::with_config(|c| c.opds_enabled = true).await;
    server.setup_admin().await;
    let root = server.library();
    // The helper writes the title into XML as given, so it is escaped here;
    // the book's title is `Tom & Jerry <1>`.
    write_epub(
        &root.join("Ann Author/Tom and Jerry/book.epub"),
        "Tom &amp; Jerry &lt;1&gt;",
        "Ann Author",
    );
    write_epub(
        &root.join("Bo Writer/Zebra/zebra.epub"),
        "Zebra",
        "Bo Writer",
    );
    copy_fixture("paper.pdf", &root.join("Loose Paper.pdf"));
    // An audiobook alone is not offered: OPDS readers cannot play it.
    copy_fixture(
        "book.m4b",
        &root.join("Ann Author/The Test Audiobook/book.m4b"),
    );
    server.scan().await;
    server
}

#[tokio::test]
async fn off_unless_enabled() {
    let server = TestServer::new().await;
    server.setup_admin().await;
    let reply = fetch(&server, "/opds", Some(&basic("admin", "correct horse"))).await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["opds"], false);
}

#[tokio::test]
async fn the_catalogue_asks_for_a_name_and_password() {
    let server = library().await;
    for authorization in [
        None,
        Some(basic("admin", "wrong password")),
        Some("Basic !!!".into()),
    ] {
        let reply = fetch(&server, "/opds", authorization.as_deref()).await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert!(reply.headers[header::WWW_AUTHENTICATE]
            .to_str()
            .unwrap()
            .starts_with("Basic realm="));
    }
    // A device token is not a password here.
    let token = server.login("admin", "correct horse", "Phone").await;
    let reply = fetch(&server, "/opds/all", Some(&format!("Bearer {token}"))).await;
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
    // The user name is not case sensitive, as at sign-in.
    let reply = fetch(&server, "/opds", Some(&basic("Admin", "correct horse"))).await;
    assert_eq!(reply.status, StatusCode::OK);
    assert!(reply.headers[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .contains("profile=opds-catalog;kind=navigation"));
}

#[tokio::test]
async fn feeds_list_ebooks_with_covers_and_downloads() {
    let server = library().await;
    let root = feed(&server, "/opds").await;
    assert_eq!(
        links(&root, "subsection"),
        ["/opds/recent", "/opds/all", "/opds/authors", "/opds/series"]
    );
    assert_eq!(links(&root, "search"), ["/opds/opensearch.xml"]);

    let all = feed(&server, "/opds/all").await;
    assert_eq!(titles(&all), ["A Test Paper", "Tom & Jerry <1>", "Zebra"]);
    let downloads = links(&all, "http://opds-spec.org/acquisition");
    assert_eq!(downloads.len(), 3);
    assert!(
        downloads[0].ends_with("/A%20Test%20Paper.pdf"),
        "{downloads:?}"
    );
    assert!(
        downloads[1].ends_with("/Tom%20Jerry%201.epub"),
        "{downloads:?}"
    );
    assert_eq!(links(&all, "http://opds-spec.org/image").len(), 3);

    // A download is the file itself, with a name a reader can save it under.
    let file = fetch(
        &server,
        &downloads[1],
        Some(&basic("admin", "correct horse")),
    )
    .await;
    assert_eq!(file.status, StatusCode::OK);
    assert_eq!(file.headers[header::CONTENT_TYPE], "application/epub+zip");
    assert_eq!(
        file.headers[header::CONTENT_DISPOSITION],
        "attachment; filename=\"Tom Jerry 1.epub\""
    );
    assert!(file.bytes.starts_with(b"PK"));
    let anonymous = fetch(&server, &downloads[1], None).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);

    let thumbs = links(&all, "http://opds-spec.org/image/thumbnail");
    let cover = fetch(&server, &thumbs[1], Some(&basic("admin", "correct horse"))).await;
    assert_eq!(cover.status, StatusCode::OK);
    assert_eq!(cover.headers[header::CONTENT_TYPE], "image/jpeg");
    let missing = fetch(
        &server,
        "/opds/cover/..%2F..%2Fbooks.db",
        Some(&basic("admin", "correct horse")),
    )
    .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn browsing_by_author_series_and_search() {
    let server = library().await;
    let authors = feed(&server, "/opds/authors").await;
    assert_eq!(titles(&authors), ["Ann Author", "Bo Writer", "Pat Paper"]);
    let by_ann = feed(&server, &links(&authors, "subsection")[0]).await;
    assert_eq!(titles(&by_ann), ["Tom & Jerry <1>"]);

    let series = feed(&server, "/opds/series").await;
    assert_eq!(titles(&series), ["Test Series"]);
    let in_series = feed(&server, &links(&series, "subsection")[0]).await;
    assert_eq!(titles(&in_series), ["Tom & Jerry <1>", "Zebra"]);

    let found = feed(&server, "/opds/search?q=zeb").await;
    assert_eq!(titles(&found), ["Zebra"]);
    let nothing = feed(&server, "/opds/search?q=100%25").await;
    assert!(titles(&nothing).is_empty());

    let description = fetch(&server, "/opds/opensearch.xml", None).await;
    assert_eq!(description.status, StatusCode::OK);
    let text = String::from_utf8(description.bytes).unwrap();
    assert!(text.contains("template=\"/opds/search?q={searchTerms}\""));
}

#[tokio::test]
async fn long_lists_come_in_pages() {
    let server = TestServer::with_config(|c| c.opds_enabled = true).await;
    server.setup_admin().await;
    for n in 0..53 {
        write_epub(
            &server.library().join(format!("Shelf/book{n:02}.epub")),
            &format!("Book {n:02}"),
            "Ann Author",
        );
    }
    server.scan().await;
    let first = feed(&server, "/opds/all").await;
    assert_eq!(titles(&first).len(), 50);
    assert!(links(&first, "previous").is_empty());
    let next = links(&first, "next");
    assert_eq!(next, ["/opds/all?page=1"]);
    let second = feed(&server, &next[0]).await;
    assert_eq!(titles(&second), ["Book 50", "Book 51", "Book 52"]);
    assert!(links(&second, "next").is_empty());
    assert_eq!(links(&second, "previous"), ["/opds/all"]);
}

#[tokio::test]
async fn a_changed_password_stops_the_old_one_at_once() {
    let server = library().await;
    let token = server.login("admin", "correct horse", "Phone").await;
    let before = fetch(&server, "/opds", Some(&basic("admin", "correct horse"))).await;
    assert_eq!(before.status, StatusCode::OK);
    let changed = server
        .call(
            Method::PUT,
            "/api/me/password",
            Some(&token),
            Some(serde_json::json!({
                "current_password": "correct horse", "new_password": "battery staple"
            })),
        )
        .await;
    assert_eq!(changed.status, StatusCode::NO_CONTENT);
    let old = fetch(&server, "/opds", Some(&basic("admin", "correct horse"))).await;
    assert_eq!(old.status, StatusCode::UNAUTHORIZED);
    let new = fetch(&server, "/opds", Some(&basic("admin", "battery staple"))).await;
    assert_eq!(new.status, StatusCode::OK);
}

/// A catalogue client sends its password with every request and the server
/// remembers a good one for a few minutes. A password reset from the
/// command line happens in another process, which cannot clear that
/// memory, so the memory has to notice by itself.
#[tokio::test]
async fn a_remembered_password_dies_with_a_reset_from_outside() {
    let server = TestServer::with_config(|c| c.opds_enabled = true).await;
    server.setup_admin().await;
    let old = basic("admin", "correct horse");
    assert_eq!(
        fetch(&server, "/opds", Some(&old)).await.status,
        StatusCode::OK
    );
    assert_eq!(
        fetch(&server, "/opds", Some(&old)).await.status,
        StatusCode::OK
    );

    assert!(
        books_server::auth::reset_password(&server.state.db, "admin", "a new password")
            .await
            .unwrap()
    );
    assert_eq!(
        fetch(&server, "/opds", Some(&old)).await.status,
        StatusCode::UNAUTHORIZED
    );
    let new = basic("admin", "a new password");
    assert_eq!(
        fetch(&server, "/opds", Some(&new)).await.status,
        StatusCode::OK
    );
}

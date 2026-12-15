//! Metadata lookup, against a small stand-in for Open Library that runs in
//! the test process and speaks real HTTP. The real service was not used.

mod common;

use std::{
    collections::HashMap,
    fs,
    io::Cursor,
    path::Path,
    sync::{Arc, Mutex},
};

use axum::{
    extract::{Path as UrlPath, Query, State},
    http::{header, Method, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::get,
    Json, Router,
};
use books_server::{enrich, scanner};
use common::{copy_fixture, write_epub, TestServer};
use serde_json::{json, Value};

/// What the pretend catalogue holds and what it was asked.
#[derive(Default)]
struct Shelf {
    /// Search results for every query.
    docs: Vec<Value>,
    /// Work records by key, such as "OL1W".
    works: HashMap<String, Value>,
    /// Answer every request with an error.
    down: bool,
    searches: Vec<HashMap<String, String>>,
    covers_asked: Vec<String>,
}

type Shared = Arc<Mutex<Shelf>>;

struct Catalogue {
    url: String,
    shelf: Shared,
}

fn picture() -> Vec<u8> {
    let image = image::DynamicImage::new_rgb8(300, 450);
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

async fn search(State(shelf): State<Shared>, Query(q): Query<HashMap<String, String>>) -> Response {
    let mut shelf = shelf.lock().unwrap();
    if shelf.down {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    shelf.searches.push(q);
    Json(json!({ "numFound": shelf.docs.len(), "docs": shelf.docs })).into_response()
}

async fn work(State(shelf): State<Shared>, UrlPath(file): UrlPath<String>) -> Response {
    let shelf = shelf.lock().unwrap();
    match file
        .strip_suffix(".json")
        .and_then(|key| shelf.works.get(key))
    {
        Some(record) => Json(record.clone()).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Like the real one: the address redirects to where the picture is kept.
async fn cover(
    State(shelf): State<Shared>,
    UrlPath(file): UrlPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    shelf.lock().unwrap().covers_asked.push(file.clone());
    if file == "7-L.jpg" && q.get("default").map(String::as_str) == Some("false") {
        Redirect::temporary("/store/7.png").into_response()
    } else {
        StatusCode::NOT_FOUND.into_response()
    }
}

impl Catalogue {
    async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let shelf = Shared::default();
        let app = Router::new()
            .route("/search.json", get(search))
            .route("/works/{file}", get(work))
            .route("/b/id/{file}", get(cover))
            .route(
                "/store/7.png",
                get(|| async { ([(header::CONTENT_TYPE, "image/png")], picture()) }),
            )
            .with_state(shelf.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { url, shelf }
    }

    /// Put Moby-Dick on the shelf, with a description and cover number 7.
    fn stock(&self) {
        let mut shelf = self.shelf.lock().unwrap();
        shelf.docs = vec![
            json!({ "key": "/works/OL9W", "title": "Moby Dick", "author_name": ["Someone Else"], "cover_i": 3 }),
            json!({ "key": "/works/OL1W", "title": "Moby Dick", "author_name": ["Herman Melville"], "cover_i": 7 }),
        ];
        shelf.works.insert(
            "OL1W".into(),
            json!({
                "key": "/works/OL1W",
                "title": "Moby Dick",
                "description": {
                    "type": "/type/text",
                    "value": "A whaling voyage. ([source][1])\r\n\r\n----------\r\nAlso contained in:\r\n\r\n[1]: https://example.org"
                },
                "covers": [-1, 7, 8]
            }),
        );
    }

    fn searches(&self) -> Vec<HashMap<String, String>> {
        self.shelf.lock().unwrap().searches.clone()
    }
}

async fn server_with(catalogue: &Catalogue) -> TestServer {
    let url = catalogue.url.clone();
    TestServer::with_config(move |config| {
        config.metadata_lookup = true;
        config.openlibrary_url = url.clone();
        config.openlibrary_covers_url = url;
    })
    .await
}

/// An audiobook with no cover and no description, named by a sidecar file.
fn write_audiobook(folder: &Path, title: &str, author: &str) {
    copy_fixture("track1.mp3", &folder.join("1.mp3"));
    copy_fixture("track2.mp3", &folder.join("2.mp3"));
    fs::write(
        folder.join("metadata.json"),
        json!({ "title": title, "authors": [author] }).to_string(),
    )
    .unwrap();
}

async fn only_work(server: &TestServer, token: &str) -> Value {
    let list = server.get("/api/works", token).await.json();
    let works = list["works"].as_array().unwrap();
    assert_eq!(works.len(), 1, "{works:?}");
    works[0].clone()
}

#[tokio::test]
async fn a_bare_audiobook_gains_a_description_and_a_cover() {
    let catalogue = Catalogue::start().await;
    catalogue.stock();
    let server = server_with(&catalogue).await;
    let token = server.setup_admin().await;
    write_audiobook(
        &server
            .library()
            .join("Moby-Dick; or, The Whale (Unabridged)"),
        "Moby-Dick; or, The Whale (Unabridged)",
        "Melville, Herman",
    );
    server.scan().await;
    let before = only_work(&server, &token).await;
    assert_eq!(before["description"], Value::Null);
    assert_eq!(before["cover_edition_id"], Value::Null);
    let version = server.get("/api/works", &token).await.json()["library_version"]
        .as_i64()
        .unwrap();

    assert_eq!(enrich::run_pending(&server.state).await.unwrap(), 1);

    let searches = catalogue.searches();
    assert_eq!(searches.len(), 1);
    assert_eq!(searches[0]["title"], "moby-dick");
    assert_eq!(searches[0]["author"], "Herman Melville");
    // The other author's book and its cover were passed over.
    assert_eq!(catalogue.shelf.lock().unwrap().covers_asked, ["7-L.jpg"]);

    let after = only_work(&server, &token).await;
    assert_eq!(after["description"], "A whaling voyage.");
    assert_eq!(after["title"], before["title"]);
    let id = after["id"].as_str().unwrap();
    assert_eq!(after["cover_edition_id"], after["editions"][0]["id"]);
    let cover = server.get(&format!("/api/works/{id}/cover"), &token).await;
    assert_eq!(cover.status, StatusCode::OK);
    let image = image::load_from_memory(&cover.bytes).unwrap();
    assert_eq!((image.width(), image.height()), (300, 450));
    let now = server.get("/api/works", &token).await.json()["library_version"]
        .as_i64()
        .unwrap();
    assert!(now > version);

    // Reading the files again keeps what was found, and nothing is asked twice.
    scanner::scan(&server.state, true).await.unwrap();
    let rescanned = only_work(&server, &token).await;
    assert_eq!(rescanned["description"], "A whaling voyage.");
    assert_eq!(rescanned["cover_edition_id"], after["cover_edition_id"]);
    let cover = server.get(&format!("/api/works/{id}/cover"), &token).await;
    assert_eq!(cover.status, StatusCode::OK);
    assert_eq!(enrich::run_pending(&server.state).await.unwrap(), 0);
    assert_eq!(catalogue.searches().len(), 1);

    // A cover lost with the covers folder is fetched again.
    fs::remove_dir_all(server.state.config.covers_dir()).unwrap();
    assert_eq!(enrich::run_pending(&server.state).await.unwrap(), 1);
    let cover = server.get(&format!("/api/works/{id}/cover"), &token).await;
    assert_eq!(cover.status, StatusCode::OK);
}

#[tokio::test]
async fn complete_books_and_hand_corrected_ones_are_not_sent() {
    let catalogue = Catalogue::start().await;
    catalogue.stock();
    let server = server_with(&catalogue).await;
    let token = server.setup_admin().await;
    // The test EPUB brings its own description and cover.
    write_epub(&server.library().join("emma.epub"), "Emma", "Jane Austen");
    write_audiobook(
        &server.library().join("Moby-Dick"),
        "Moby-Dick",
        "Herman Melville",
    );
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    let moby = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["title"] == "Moby-Dick")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let edit = server
        .call(
            Method::PATCH,
            &format!("/api/works/{moby}"),
            Some(&token),
            Some(json!({ "title": "Moby-Dick" })),
        )
        .await;
    assert_eq!(edit.status, StatusCode::OK);

    assert_eq!(enrich::run_pending(&server.state).await.unwrap(), 0);
    assert!(catalogue.searches().is_empty());

    // Asking for it by hand still works, and fills only the blanks.
    let asked = server
        .post(
            &format!("/api/works/{moby}/lookup"),
            Some(&token),
            json!({}),
        )
        .await;
    assert_eq!(asked.status, StatusCode::OK, "{:?}", asked.json());
    let asked = asked.json();
    assert_eq!(asked["matched"], "/works/OL1W");
    assert_eq!(asked["description"], true);
    assert_eq!(asked["cover"], true);
    assert_eq!(asked["work"]["description"], "A whaling voyage.");
    assert_eq!(asked["work"]["title"], "Moby-Dick");
}

#[tokio::test]
async fn a_book_the_catalogue_does_not_know_is_left_alone_for_a_while() {
    let catalogue = Catalogue::start().await;
    catalogue.stock();
    let server = server_with(&catalogue).await;
    let token = server.setup_admin().await;
    // Same title as a catalogue entry, different author; and no author at all.
    write_audiobook(
        &server.library().join("Moby Dick"),
        "Moby Dick",
        "Hannah Melvin",
    );
    server.scan().await;

    assert_eq!(enrich::run_pending(&server.state).await.unwrap(), 0);
    assert_eq!(catalogue.searches().len(), 1);
    let work = only_work(&server, &token).await;
    assert_eq!(work["description"], Value::Null);
    assert_eq!(work["cover_edition_id"], Value::Null);

    assert_eq!(enrich::run_pending(&server.state).await.unwrap(), 0);
    assert_eq!(catalogue.searches().len(), 1);
}

#[tokio::test]
async fn an_unreachable_catalogue_is_tried_again_later() {
    let catalogue = Catalogue::start().await;
    catalogue.stock();
    catalogue.shelf.lock().unwrap().down = true;
    let server = server_with(&catalogue).await;
    let token = server.setup_admin().await;
    write_audiobook(
        &server.library().join("Moby-Dick"),
        "Moby-Dick",
        "Herman Melville",
    );
    server.scan().await;

    assert!(enrich::run_pending(&server.state).await.is_err());
    let id = only_work(&server, &token).await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let asked = server
        .post(&format!("/api/works/{id}/lookup"), Some(&token), json!({}))
        .await;
    assert_eq!(asked.status, StatusCode::BAD_GATEWAY);
    assert_eq!(asked.json()["error"]["code"], "unavailable");

    catalogue.shelf.lock().unwrap().down = false;
    assert_eq!(enrich::run_pending(&server.state).await.unwrap(), 1);
    assert_eq!(
        only_work(&server, &token).await["description"],
        "A whaling voyage."
    );
}

#[tokio::test]
async fn it_is_off_unless_asked_for() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let info = server.get("/api/info", "").await.json();
    assert_eq!(info["metadata_lookup"], false);
    write_audiobook(
        &server.library().join("Moby-Dick"),
        "Moby-Dick",
        "Herman Melville",
    );
    server.scan().await;
    let id = only_work(&server, &token).await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let asked = server
        .post(&format!("/api/works/{id}/lookup"), Some(&token), json!({}))
        .await;
    assert_eq!(asked.status, StatusCode::BAD_REQUEST);

    let catalogue = Catalogue::start().await;
    let on = server_with(&catalogue).await;
    assert_eq!(
        on.get("/api/info", "").await.json()["metadata_lookup"],
        true
    );
    // Only administrators may send a lookup.
    let admin = on.setup_admin().await;
    let made = on
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "reader", "password": "a long enough password" }),
        )
        .await;
    assert_eq!(made.status, StatusCode::CREATED, "{:?}", made.json());
    let reader = on.login("reader", "a long enough password", "phone").await;
    let asked = on
        .post("/api/works/nothing/lookup", Some(&reader), json!({}))
        .await;
    assert_eq!(asked.status, StatusCode::FORBIDDEN);
}

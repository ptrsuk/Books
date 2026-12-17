//! Taking a book out of the library through the API: the file is moved
//! aside, never deleted, and everything about it comes back with the file.

mod common;

use std::fs;

use axum::http::{Method, StatusCode};
use books_server::now_ms;
use common::{fill_library, write_epub, TestServer};
use serde_json::{json, Value};

async fn library(uploads: bool) -> (TestServer, String) {
    let server = TestServer::with_config(|c| c.uploads_enabled = uploads).await;
    let admin = server.setup_admin().await;
    fill_library(&server.library());
    // An ebook in the same folder as the audiobook that is in two files.
    write_epub(
        &server
            .library()
            .join("Fred Folder/Folder Audiobook/book.epub"),
        "Folder Audiobook",
        "Fred Folder",
    );
    server.scan().await;
    (server, admin)
}

fn edition<'a>(works: &'a Value, title: &str, kind: &str) -> &'a Value {
    works["works"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|w| w["title"] == title)
        .flat_map(|w| w["editions"].as_array().unwrap())
        .find(|e| e["kind"] == kind)
        .unwrap_or_else(|| panic!("no {kind} of {title} in {works}"))
}

async fn remove(server: &TestServer, token: &str, id: &str) -> common::Reply {
    server
        .call(
            Method::DELETE,
            &format!("/api/editions/{id}"),
            Some(token),
            None,
        )
        .await
}

#[tokio::test]
async fn a_removed_book_is_moved_aside_and_comes_back_with_its_place() {
    let (server, admin) = library(true).await;
    let works = server.get("/api/works", &admin).await.json();
    let id = edition(&works, "The Test Audiobook", "epub")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let file = server
        .library()
        .join("Ann Author/The Test Audiobook/book.epub");
    let bytes = fs::read(&file).unwrap();
    let pushed = server
        .post(
            "/api/sync/push",
            Some(&admin),
            json!({ "progress": [{ "edition_id": id, "locator": {}, "percent": 0.4, "updated_at": now_ms() }] }),
        )
        .await;
    assert_eq!(pushed.status, StatusCode::OK);

    let reply = remove(&server, &admin, &id).await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    let moved_to = reply.json()["moved_to"].as_str().unwrap().to_string();
    assert!(moved_to.starts_with(".removed/"), "{moved_to}");
    assert_eq!(reply.json()["files"], 1);
    assert!(!file.exists());
    let kept = server
        .library()
        .join(&moved_to)
        .join("Ann Author/The Test Audiobook/book.epub");
    assert_eq!(fs::read(&kept).unwrap(), bytes, "moved, not deleted");

    // Gone from the library at once, and a scan does not bring it back.
    let gone = |works: &Value| {
        !works["works"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|w| w["editions"].as_array().unwrap())
            .any(|e| e["id"] == id.as_str())
    };
    assert!(gone(&server.get("/api/works", &admin).await.json()));
    let summary = server.scan().await;
    assert_eq!(summary.added, 0, "{summary:?}");
    assert!(gone(&server.get("/api/works", &admin).await.json()));
    // The audiobook it was paired with is still there.
    let works = server.get("/api/works", &admin).await.json();
    edition(&works, "The Test Audiobook", "audio");

    // Put back by hand, it is the same book, with its place.
    fs::rename(&kept, &file).unwrap();
    server.scan().await;
    let works = server.get("/api/works", &admin).await.json();
    assert_eq!(
        edition(&works, "The Test Audiobook", "epub")["id"],
        id.as_str()
    );
    let pulled = server.get("/api/sync/pull?since=0", &admin).await.json();
    assert_eq!(pulled["progress"][0]["edition_id"], id.as_str());
    assert_eq!(pulled["progress"][0]["percent"], 0.4);
}

#[tokio::test]
async fn removing_an_audiobook_in_several_files_leaves_the_ebook_beside_it() {
    let (server, admin) = library(true).await;
    let works = server.get("/api/works", &admin).await.json();
    let audio = edition(&works, "Folder Audiobook", "audio")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let folder = server.library().join("Fred Folder/Folder Audiobook");

    let reply = remove(&server, &admin, &audio).await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    assert_eq!(reply.json()["files"], 2);
    let mut left: Vec<String> = fs::read_dir(&folder)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    left.sort();
    assert_eq!(left, ["book.epub"]);
    let kept = server
        .library()
        .join(reply.json()["moved_to"].as_str().unwrap())
        .join("Fred Folder/Folder Audiobook");
    assert!(kept.join("01 - one.mp3").exists());
    assert!(kept.join("02 - two.mp3").exists());

    server.scan().await;
    let works = server.get("/api/works", &admin).await.json();
    let work = works["works"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["title"] == "Folder Audiobook")
        .expect("the ebook keeps the work in the library");
    let kinds: Vec<&str> = work["editions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["epub"]);
}

#[tokio::test]
async fn only_administrators_remove_books_and_only_where_the_library_may_change() {
    let (server, admin) = library(true).await;
    let works = server.get("/api/works", &admin).await.json();
    let id = edition(&works, "The Test Audiobook", "epub")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let made = server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "reader", "password": "long enough" }),
        )
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    let reader = server.login("reader", "long enough", "Phone").await;
    assert_eq!(
        remove(&server, &reader, &id).await.status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        remove(&server, &admin, "no-such-edition").await.status,
        StatusCode::NOT_FOUND
    );
    assert!(server
        .library()
        .join("Ann Author/The Test Audiobook/book.epub")
        .exists());

    let (fixed, admin) = library(false).await;
    let works = fixed.get("/api/works", &admin).await.json();
    let id = edition(&works, "The Test Audiobook", "epub")["id"]
        .as_str()
        .unwrap();
    let refused = remove(&fixed, &admin, id).await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN);
    assert!(fixed
        .library()
        .join("Ann Author/The Test Audiobook/book.epub")
        .exists());
}

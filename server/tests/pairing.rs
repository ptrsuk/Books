mod common;

use std::{fs, path::Path};

use axum::http::{Method, StatusCode};
use books_server::scanner;
use common::{copy_fixture, write_epub, TestServer};
use serde_json::{json, Value};

/// An audiobook in a folder of its own, described by a sidecar file.
fn write_audiobook(folder: &Path, title: &str, author: &str) {
    copy_fixture("track1.mp3", &folder.join("1.mp3"));
    copy_fixture("track2.mp3", &folder.join("2.mp3"));
    fs::write(
        folder.join("metadata.json"),
        json!({ "title": title, "authors": [author] }).to_string(),
    )
    .unwrap();
}

/// Each work as "Title: kind+kind", sorted.
async fn shelf(server: &TestServer, token: &str) -> Vec<String> {
    let list = server.get("/api/works", token).await.json();
    let mut out: Vec<String> = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| {
            let mut kinds: Vec<&str> = w["editions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|e| e["kind"].as_str().unwrap())
                .collect();
            kinds.sort();
            format!("{}: {}", w["title"].as_str().unwrap(), kinds.join("+"))
        })
        .collect();
    out.sort();
    out
}

async fn find(server: &TestServer, token: &str, title: &str) -> Value {
    let list = server.get("/api/works", token).await.json();
    list["works"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["title"] == title)
        .unwrap_or_else(|| panic!("no work titled {title}"))
        .clone()
}

#[tokio::test]
async fn an_ebook_and_its_audiobook_in_different_folders_are_one_title() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();
    write_epub(
        &root.join("ebooks/Melville/moby.epub"),
        "Moby-Dick",
        "Herman Melville",
    );
    write_audiobook(
        &root.join("audiobooks/Moby Dick"),
        "Moby Dick; or, The Whale (Unabridged)",
        "Melville, Herman",
    );
    // Written with initials on one side and in full on the other.
    write_epub(
        &root.join("ebooks/Tolkien/hobbit.epub"),
        "The Hobbit",
        "J. R. R. Tolkien",
    );
    write_audiobook(
        &root.join("audiobooks/Hobbit"),
        "The Hobbit: There and Back Again",
        "JRR Tolkien",
    );
    let summary = server.scan().await;
    assert_eq!(summary.paired, 2);
    // The ebook's title and author stand.
    assert_eq!(
        shelf(&server, &token).await,
        ["Moby-Dick: audio+epub", "The Hobbit: audio+epub"]
    );
    assert_eq!(
        find(&server, &token, "Moby-Dick").await["authors"],
        json!(["Herman Melville"])
    );

    // Scanning again, even re-reading every file, changes nothing.
    let again = server.scan().await;
    assert_eq!((again.paired, again.added, again.updated), (0, 0, 0));
    scanner::scan(&server.state, true).await.unwrap();
    assert_eq!(
        shelf(&server, &token).await,
        ["Moby-Dick: audio+epub", "The Hobbit: audio+epub"]
    );
}

#[tokio::test]
async fn books_that_only_look_alike_stay_apart() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();
    // A longer title that starts the same way is another book.
    write_epub(&root.join("e/dune.epub"), "Dune", "Frank Herbert");
    write_audiobook(
        &root.join("a/Dune Messiah"),
        "Dune Messiah",
        "Frank Herbert",
    );
    // The same title by someone else.
    write_epub(&root.join("e/persuasion.epub"), "Persuasion", "Jane Austen");
    write_audiobook(&root.join("a/Persuasion"), "Persuasion", "Robert Cialdini");
    // The same surname is not the same person.
    write_epub(
        &root.join("e/poems.epub"),
        "Collected Poems",
        "Emily Bronte",
    );
    write_audiobook(&root.join("a/Poems"), "Collected Poems", "Charlotte Bronte");
    // Subtitles that disagree.
    write_epub(
        &root.join("e/history1.epub"),
        "A History: The Early Years",
        "Pat Historian",
    );
    write_audiobook(
        &root.join("a/History"),
        "A History: The Later Years",
        "Pat Historian",
    );
    // Volumes that share a main title: nobody can tell which the audiobook is.
    write_epub(
        &root.join("e/rings1.epub"),
        "The Ring Saga: The Setting Out",
        "Robin Writer",
    );
    write_epub(
        &root.join("e/rings2.epub"),
        "The Ring Saga: The Coming Home",
        "Robin Writer",
    );
    write_audiobook(&root.join("a/Ring Saga"), "The Ring Saga", "Robin Writer");

    let summary = server.scan().await;
    assert_eq!(summary.paired, 0);
    assert_eq!(
        shelf(&server, &token).await,
        [
            "A History: The Early Years: epub",
            "A History: The Later Years: audio",
            "Collected Poems: audio",
            "Collected Poems: epub",
            "Dune Messiah: audio",
            "Dune: epub",
            "Persuasion: audio",
            "Persuasion: epub",
            "The Ring Saga: The Coming Home: epub",
            "The Ring Saga: The Setting Out: epub",
            "The Ring Saga: audio",
        ]
    );
}

#[tokio::test]
async fn a_pair_split_by_hand_stays_split_and_collections_follow_a_join() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();
    write_audiobook(&root.join("a/Emma"), "Emma: A Novel", "Austen, Jane");
    server.scan().await;
    let audio_work = find(&server, &token, "Emma: A Novel").await;
    let audio_work_id = audio_work["id"].as_str().unwrap().to_string();
    let audio_edition = audio_work["editions"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // The audiobook is on a shelf before its ebook arrives.
    let now = books_server::now_ms();
    let made = server
        .post(
            "/api/sync/push",
            Some(&token),
            json!({ "collections": [{
                "id": "7b0c8a52-3c0e-4f6e-9b83-0d7a1f1f0001", "name": "Classics",
                "work_ids": [audio_work_id, "another-work"],
                "created_at": now, "updated_at": now,
            }] }),
        )
        .await
        .json();
    assert_eq!(made["collections"][0]["status"], "applied");
    let seq = made["seq"].as_i64().unwrap();

    write_epub(&root.join("e/emma.epub"), "Emma", "Jane Austen");
    let summary = server.scan().await;
    assert_eq!(summary.paired, 1);
    assert_eq!(shelf(&server, &token).await, ["Emma: audio+epub"]);
    let joined_id = find(&server, &token, "Emma").await["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(joined_id, audio_work_id);
    // The shelf now holds the joined title, and devices are told.
    let pulled = server
        .get(&format!("/api/sync/pull?since={seq}"), &token)
        .await
        .json();
    assert_eq!(
        pulled["collections"][0]["work_ids"],
        json!([joined_id, "another-work"])
    );

    // An administrator says they are different books after all.
    let reply = server
        .call(
            Method::PUT,
            &format!("/api/editions/{audio_edition}/work"),
            Some(&token),
            Some(json!({ "work_id": null })),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    // The audiobook is a title of its own again, under its own name.
    let apart = ["Emma: A Novel: audio", "Emma: epub"];
    assert_eq!(shelf(&server, &token).await, apart);
    let summary = server.scan().await;
    assert_eq!(summary.paired, 0);
    scanner::scan(&server.state, true).await.unwrap();
    assert_eq!(shelf(&server, &token).await, apart);
}

#[tokio::test]
async fn pairing_can_be_turned_off() {
    let server = TestServer::with_config(|c| c.pair_formats = false).await;
    let token = server.setup_admin().await;
    let root = server.library();
    write_epub(&root.join("e/emma.epub"), "Emma: A Novel", "Jane Austen");
    write_audiobook(&root.join("a/Emma"), "Emma", "Jane Austen");
    let summary = server.scan().await;
    assert_eq!(summary.paired, 0);
    assert_eq!(
        shelf(&server, &token).await,
        ["Emma: A Novel: epub", "Emma: audio"]
    );
}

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

async fn suggested(server: &TestServer, token: &str) -> Vec<Value> {
    let reply = server.get("/api/pairs/suggestions", token).await;
    assert_eq!(reply.status, StatusCode::OK);
    reply.json()["suggestions"].as_array().unwrap().clone()
}

#[tokio::test]
async fn a_likely_pair_is_suggested_and_joined_or_refused() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();
    write_epub(
        &root.join("e/empire.epub"),
        "The Final Empire",
        "Brandon Sanderson",
    );
    write_audiobook(
        &root.join("a/Mistborn 1"),
        "Mistborn: The Final Empire",
        "Brandon Sanderson",
    );
    write_epub(&root.join("e/persuasion.epub"), "Persuasion", "Jane Austen");
    write_audiobook(&root.join("a/Persuasion"), "Persuasion", "J Austin");
    write_epub(
        &root.join("e/pride.epub"),
        "Pride and Prejudice",
        "Jane Austen",
    );
    write_audiobook(
        &root.join("a/Pride"),
        "Pride and Prejudice",
        "Rosamund Pike",
    );
    assert_eq!(server.scan().await.paired, 0);

    let list = suggested(&server, &token).await;
    let names: Vec<(&str, &str)> = list
        .iter()
        .map(|s| {
            (
                s["ebook"]["title"].as_str().unwrap(),
                s["audiobook"]["title"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        names,
        [
            ("The Final Empire", "Mistborn: The Final Empire"),
            ("Pride and Prejudice", "Pride and Prejudice"),
        ]
    );
    assert!(list[0]["reason"].as_str().unwrap().contains("same author"));

    // Yes: joined, and not asked about again.
    let (ebook, audio) = (&list[0]["ebook"]["id"], &list[0]["audiobook"]["id"]);
    let path = format!("/api/works/{}/merge", ebook.as_str().unwrap());
    let joined = server
        .post(&path, Some(&token), json!({ "work_ids": [audio] }))
        .await;
    assert_eq!(joined.status, StatusCode::OK);
    // No: remembered.
    let no = json!({
        "ebook_work_id": list[1]["ebook"]["id"],
        "audiobook_work_id": list[1]["audiobook"]["id"],
    });
    let wrong_way = json!({
        "ebook_work_id": list[1]["audiobook"]["id"],
        "audiobook_work_id": list[1]["ebook"]["id"],
    });
    let reply = server
        .post("/api/pairs/refuse", Some(&token), wrong_way)
        .await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    let reply = server.post("/api/pairs/refuse", Some(&token), no).await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT);
    assert!(suggested(&server, &token).await.is_empty());
    scanner::scan(&server.state, true).await.unwrap();
    assert!(suggested(&server, &token).await.is_empty());

    // Taken apart again by hand: that is a no as well.
    let editions = joined.json()["editions"].as_array().unwrap().clone();
    let audio = editions.iter().find(|e| e["kind"] == "audio").unwrap();
    let path = format!("/api/editions/{}/work", audio["id"].as_str().unwrap());
    let reply = server
        .call(
            Method::PUT,
            &path,
            Some(&token),
            Some(json!({ "work_id": null })),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK);
    assert!(suggested(&server, &token).await.is_empty());
    assert_eq!(server.scan().await.paired, 0);
}

#[tokio::test]
async fn a_scan_does_not_join_what_somebody_said_is_two_books() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();
    write_epub(&root.join("e/dune.epub"), "Dune Messiah", "Frank Herbert");
    server.scan().await;
    write_audiobook(&root.join("a/Dune"), "Dune Messiah", "Its Narrator");
    server.scan().await;
    let list = suggested(&server, &token).await;
    assert_eq!(list.len(), 1, "{list:?}");
    let no = json!({
        "ebook_work_id": list[0]["ebook"]["id"],
        "audiobook_work_id": list[0]["audiobook"]["id"],
    });
    server.post("/api/pairs/refuse", Some(&token), no).await;
    // The file is corrected so that a scan would now be sure.
    fs::write(
        root.join("a/Dune/metadata.json"),
        json!({ "title": "Dune Messiah", "authors": ["Frank Herbert"] }).to_string(),
    )
    .unwrap();
    assert_eq!(scanner::scan(&server.state, true).await.unwrap().paired, 0);
    assert_eq!(shelf(&server, &token).await.len(), 2);
}

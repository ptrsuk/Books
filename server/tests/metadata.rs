mod common;

use std::fs;

use axum::http::{Method, StatusCode};
use books_server::scanner;
use common::{copy_fixture, fill_library, write_epub, TestServer};
use serde_json::{json, Value};

fn titles(list: &Value) -> Vec<String> {
    list["works"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["title"].as_str().unwrap().to_string())
        .collect()
}

fn work<'a>(list: &'a Value, title: &str) -> &'a Value {
    list["works"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["title"] == title)
        .unwrap_or_else(|| panic!("no work titled {title} in {:?}", titles(list)))
}

async fn force_scan(server: &TestServer) {
    scanner::scan(&server.state, true).await.unwrap();
}

#[tokio::test]
async fn sidecar_files_override_tags_and_are_watched() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let library = server.library();
    let folder = library.join("Shelf/Some Folder");
    copy_fixture("track1.mp3", &folder.join("1.mp3"));
    copy_fixture("track2.mp3", &folder.join("2.mp3"));
    fs::write(
        folder.join("metadata.json"),
        r#"{"title":"Guards! Guards! (Unabridged)","authors":["Pratchett, Terry"],
            "narrators":["Jon Culshaw"],"series":["Discworld #8"],
            "description":"<p>Dragons &amp; guards.</p><p>Second paragraph.</p>"}"#,
    )
    .unwrap();
    // The ebook's own metadata names the author the other way round.
    write_epub(
        &library.join("ebooks/guards.epub"),
        "Guards! Guards!",
        "Terry Pratchett",
    );
    server.scan().await;

    let list = server.get("/api/works", &token).await.json();
    assert_eq!(
        titles(&list),
        ["Guards! Guards!"],
        "audiobook and ebook are one work"
    );
    let w = work(&list, "Guards! Guards!");
    assert_eq!(w["authors"], json!(["Terry Pratchett"]));
    assert_eq!(w["editions"].as_array().unwrap().len(), 2);
    let audio = w["editions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "audio")
        .unwrap();
    assert_eq!(audio["narrators"], json!(["Jon Culshaw"]));

    // Editing the sidecar is noticed by an ordinary scan.
    std::thread::sleep(std::time::Duration::from_millis(20));
    fs::write(
        folder.join("metadata.json"),
        r#"{"title":"Men at Arms","authors":["Terry Pratchett"],"series":["Discworld #15"],
            "description":"<p>Dragons &amp; guards.</p><p>Second paragraph.</p>"}"#,
    )
    .unwrap();
    let summary = server.scan().await;
    assert_eq!(summary.updated, 1, "{summary:?}");
    let list = server.get("/api/works", &token).await.json();
    assert_eq!(titles(&list), ["Guards! Guards!", "Men at Arms"]);
    let men = work(&list, "Men at Arms");
    assert_eq!(men["series"], "Discworld");
    assert_eq!(men["series_index"], 15.0);
    assert_eq!(men["description"], "Dragons & guards.\n\nSecond paragraph.");
}

#[tokio::test]
async fn sidecars_do_not_leak_across_a_shelf_of_books() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let library = server.library();
    // Two books of the same kind share the folder, so its sidecar is ambiguous.
    write_epub(&library.join("Shelf/one.epub"), "Book One", "A");
    write_epub(&library.join("Shelf/two.epub"), "Book Two", "B");
    fs::write(
        library.join("Shelf/metadata.json"),
        r#"{"title":"Wrong For Both"}"#,
    )
    .unwrap();
    // A sidecar in the library root applies to nothing.
    write_epub(&library.join("loose.epub"), "Loose", "C");
    fs::write(library.join("metadata.json"), r#"{"title":"Wrong Root"}"#).unwrap();
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    assert_eq!(titles(&list), ["Book One", "Book Two", "Loose"]);
}

#[tokio::test]
async fn manual_edits_survive_rescans_until_unlocked() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let list = server.get("/api/works", &admin).await.json();
    let id = work(&list, "Loose Paper")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let path = format!("/api/works/{id}");

    let edited = server
        .call(
            Method::PATCH,
            &path,
            Some(&admin),
            Some(json!({
                "title": "The Proper Title", "authors": ["Real Author", "  "],
                "series": "Papers", "series_index": 2, "description": "Fixed by hand.",
            })),
        )
        .await;
    assert_eq!(edited.status, StatusCode::OK, "{:?}", edited.json());
    let w = edited.json();
    assert_eq!(w["title"], "The Proper Title");
    assert_eq!(w["sort_title"], "proper title");
    assert_eq!(w["authors"], json!(["Real Author"]));
    assert_eq!(w["locked"], true);
    assert_eq!(
        server.get("/api/works", &admin).await.json()["library_version"],
        2
    );

    force_scan(&server).await;
    let w = server.get(&path, &admin).await.json();
    assert_eq!(w["title"], "The Proper Title");
    assert_eq!(w["series"], "Papers");

    // Clearing a field, and validation.
    let cleared = server
        .call(
            Method::PATCH,
            &path,
            Some(&admin),
            Some(json!({ "series": null })),
        )
        .await
        .json();
    assert_eq!(cleared["series"], Value::Null);
    assert_eq!(cleared["series_index"], Value::Null);
    for bad in [
        json!({ "title": "" }),
        json!({ "authors": "x" }),
        json!({ "nonsense": 1 }),
    ] {
        let reply = server
            .call(Method::PATCH, &path, Some(&admin), Some(bad))
            .await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    }

    // Unlocking hands the work back to the scanner.
    server
        .call(
            Method::PATCH,
            &path,
            Some(&admin),
            Some(json!({ "locked": false })),
        )
        .await;
    force_scan(&server).await;
    let w = server.get(&path, &admin).await.json();
    assert_eq!(w["title"], "Loose Paper");
    assert_eq!(w["locked"], false);

    // Readers cannot edit.
    server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "r", "password": "reader password" }),
        )
        .await;
    let reader = server.login("r", "reader password", "x").await;
    let denied = server
        .call(
            Method::PATCH,
            &path,
            Some(&reader),
            Some(json!({ "title": "Mine" })),
        )
        .await;
    assert_eq!(denied.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn editions_can_be_regrouped_by_hand() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let list = server.get("/api/works", &admin).await.json();
    let target = work(&list, "The Test Audiobook")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let folder_audio = work(&list, "Folder Audiobook")["editions"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let path = format!("/api/editions/{folder_audio}/work");

    // Attach the folder audiobook to the other work; its old work disappears.
    let moved = server
        .call(
            Method::PUT,
            &path,
            Some(&admin),
            Some(json!({ "work_id": target })),
        )
        .await;
    assert_eq!(moved.status, StatusCode::OK, "{:?}", moved.json());
    assert_eq!(moved.json()["editions"].as_array().unwrap().len(), 3);
    let list = server.get("/api/works", &admin).await.json();
    assert_eq!(titles(&list), ["Loose Paper", "The Test Audiobook"]);

    // It stays there through a full re-read...
    force_scan(&server).await;
    assert_eq!(
        titles(&server.get("/api/works", &admin).await.json()),
        ["Loose Paper", "The Test Audiobook"]
    );

    // ...and can be split out into a work of its own, which can then be renamed.
    let split = server
        .call(
            Method::PUT,
            &path,
            Some(&admin),
            Some(json!({ "work_id": null })),
        )
        .await
        .json();
    assert_eq!(split["editions"].as_array().unwrap().len(), 1);
    assert_ne!(split["id"], target.as_str());
    let new_work = split["id"].as_str().unwrap();
    server
        .call(
            Method::PATCH,
            &format!("/api/works/{new_work}"),
            Some(&admin),
            Some(json!({ "title": "Split Out" })),
        )
        .await;
    force_scan(&server).await;
    assert_eq!(
        titles(&server.get("/api/works", &admin).await.json()),
        ["Loose Paper", "Split Out", "The Test Audiobook"]
    );

    // Unpinning lets the next full scan group it from its own metadata again.
    let unpinned = server.call(Method::DELETE, &path, Some(&admin), None).await;
    assert_eq!(unpinned.status, StatusCode::NO_CONTENT);
    force_scan(&server).await;
    assert_eq!(
        titles(&server.get("/api/works", &admin).await.json()),
        ["Folder Audiobook", "Loose Paper", "The Test Audiobook"]
    );

    let unknown = server
        .call(
            Method::PUT,
            &path,
            Some(&admin),
            Some(json!({ "work_id": "nope" })),
        )
        .await;
    assert_eq!(unknown.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn series_and_authors_can_be_listed_and_filtered() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let library = server.library();
    fill_library(&library);
    write_epub(&library.join("second.epub"), "Second Book", "Ann Author");
    server.scan().await;

    let series = server.get("/api/series", &token).await.json();
    assert_eq!(series, json!([{ "name": "Test Series", "works": 2 }]));
    let authors = server.get("/api/authors", &token).await.json();
    assert_eq!(
        authors,
        json!([{ "name": "Ann Author", "works": 2 }, { "name": "Fred Folder", "works": 1 }])
    );

    let by_series = server
        .get("/api/works?series=test%20series", &token)
        .await
        .json();
    assert_eq!(titles(&by_series), ["Second Book", "The Test Audiobook"]);
    let by_author = server
        .get("/api/works?author=Fred%20Folder", &token)
        .await
        .json();
    assert_eq!(titles(&by_author), ["Folder Audiobook"]);
    let partial = server.get("/api/works?author=Fred", &token).await.json();
    assert_eq!(
        partial["total"], 0,
        "author filter is exact; use q to search"
    );
}

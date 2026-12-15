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
    let own_authors = work(&list, "Folder Audiobook")["authors"].clone();
    assert_ne!(own_authors, work(&list, "The Test Audiobook")["authors"]);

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
    // It is named by its own files, not by the work it was taken out of.
    assert_eq!(split["title"], "Folder Audiobook");
    assert_eq!(split["authors"], own_authors);
    assert_eq!(split["sort_title"], "folder audiobook");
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

fn picture(red: u8) -> Vec<u8> {
    let image = image::RgbImage::from_pixel(60, 90, image::Rgb([red, 20, 20]));
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(image)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    bytes.into_inner()
}

async fn put_bytes(server: &TestServer, path: &str, token: &str, bytes: Vec<u8>) -> common::Reply {
    server
        .send(
            axum::http::Request::builder()
                .method(Method::PUT)
                .uri(path)
                .header(axum::http::header::AUTHORIZATION, format!("Bearer {token}"))
                .body(axum::body::Body::from(bytes))
                .unwrap(),
        )
        .await
}

#[tokio::test]
async fn a_chosen_cover_stays_until_it_is_taken_back() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let list = server.get("/api/works", &admin).await.json();
    let book = work(&list, "The Test Audiobook").clone();
    let id = book["id"].as_str().unwrap();
    let path = format!("/api/works/{id}/cover");
    let from_file = server.get(&path, &admin).await.bytes;

    // Not a picture, or not an administrator: refused.
    let junk = put_bytes(&server, &path, &admin, b"not a picture".to_vec()).await;
    assert_eq!(junk.status, StatusCode::BAD_REQUEST);
    let created = server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "reader", "password": "reader password" }),
        )
        .await;
    assert_eq!(created.status, StatusCode::CREATED, "{:?}", created.json());
    let reader = server.login("reader", "reader password", "phone").await;
    let refused = put_bytes(&server, &path, &reader, picture(200)).await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN);
    assert_eq!(server.get(&path, &admin).await.bytes, from_file);

    let set = put_bytes(&server, &path, &admin, picture(200)).await;
    assert_eq!(set.status, StatusCode::OK, "{:?}", set.json());
    let after = set.json();
    assert!(after["cover_version"].as_i64().unwrap() > book["cover_version"].as_i64().unwrap());
    // The book's edition carries it, so both addresses show the new picture.
    let carrier = after["cover_edition_id"].as_str().unwrap();
    let epub = after["editions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "epub")
        .unwrap();
    assert_eq!(epub["id"], carrier);
    let chosen = server.get(&path, &admin).await;
    assert_eq!(chosen.headers["content-type"], "image/jpeg");
    assert_ne!(chosen.bytes, from_file);
    assert_eq!(
        server
            .get(&format!("/api/editions/{carrier}/cover"), &admin)
            .await
            .bytes,
        chosen.bytes
    );
    let thumb = server.get(&format!("{path}?size=thumb"), &admin).await;
    assert_eq!(thumb.status, StatusCode::OK);

    // A forced rescan reads the file's own cover again and leaves ours.
    force_scan(&server).await;
    assert_eq!(server.get(&path, &admin).await.bytes, chosen.bytes);
    let kept = server.get(&format!("/api/works/{id}"), &admin).await.json();
    assert_eq!(kept["cover_version"], after["cover_version"]);

    // Taking it back: the file's cover returns with the next scan.
    let back = server.call(Method::DELETE, &path, Some(&admin), None).await;
    assert_eq!(back.status, StatusCode::OK, "{:?}", back.json());
    server.scan().await;
    assert_eq!(server.get(&path, &admin).await.bytes, from_file);
    let restored = server.get(&format!("/api/works/{id}"), &admin).await.json();
    assert!(restored["cover_version"].as_i64().unwrap() > after["cover_version"].as_i64().unwrap());
    assert_eq!(restored["cover_edition_id"], carrier);
}

#[tokio::test]
async fn duplicates_can_be_joined_and_stay_joined() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    fill_library(&server.library());
    write_epub(
        &server
            .library()
            .join("Ann Author/Emma (2nd copy)/emma.epub"),
        "Emma, a Novel",
        "Ann Author",
    );
    write_epub(
        &server.library().join("Ann Author/Emma/emma.epub"),
        "Emma",
        "Ann Author",
    );
    server.scan().await;
    let list = server.get("/api/works", &admin).await.json();
    let keep = work(&list, "Emma")["id"].as_str().unwrap().to_string();
    let copy = work(&list, "Emma, a Novel")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let before = titles(&list).len();

    // Someone shelved and rated the copy, and put it in a collection.
    let pushed = server
        .post(
            "/api/sync/push",
            Some(&admin),
            json!({
                "states": [{ "work_id": copy, "status": "want", "rating": 4.5, "updated_at": 1000 }],
                "collections": [{
                    "id": "00000000-0000-4000-a000-000000000001", "name": "Austen",
                    "work_ids": [copy], "created_at": 1000, "updated_at": 1000,
                }],
            }),
        )
        .await;
    assert_eq!(pushed.status, StatusCode::OK, "{:?}", pushed.json());

    let merge = format!("/api/works/{keep}/merge");
    for bad in [
        json!({ "work_ids": [] }),
        json!({ "work_ids": [keep] }),
        json!({ "work_ids": ["nope"] }),
    ] {
        let reply = server.post(&merge, Some(&admin), bad).await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    }
    let joined = server
        .post(&merge, Some(&admin), json!({ "work_ids": [copy] }))
        .await;
    assert_eq!(joined.status, StatusCode::OK, "{:?}", joined.json());
    let joined = joined.json();
    assert_eq!(joined["title"], "Emma");
    assert_eq!(joined["editions"].as_array().unwrap().len(), 2);
    assert_eq!(
        server
            .get(&format!("/api/works/{copy}"), &admin)
            .await
            .status,
        StatusCode::NOT_FOUND
    );

    // The shelf, the rating and the collection followed.
    let pulled = server.get("/api/sync/pull?since=0", &admin).await.json();
    let state = &pulled["states"].as_array().unwrap()[0];
    assert_eq!(state["work_id"], keep.as_str());
    assert_eq!(state["status"], "want");
    assert_eq!(state["rating"], 4.5);
    assert_eq!(pulled["collections"][0]["work_ids"], json!([keep]));

    // A forced rescan does not pull them apart again.
    force_scan(&server).await;
    let list = server.get("/api/works", &admin).await.json();
    assert_eq!(titles(&list).len(), before - 1);
    assert_eq!(work(&list, "Emma")["editions"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_series_lists_its_books_in_order() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    for title in ["Gamma", "Alpha", "Beta", "Delta"] {
        write_epub(
            &server
                .library()
                .join(format!("Ann Author/{title}/book.epub")),
            title,
            "Ann Author",
        );
    }
    server.scan().await;
    let list = server.get("/api/works", &admin).await.json();
    let set = |title: &str, body: Value| {
        let path = format!("/api/works/{}", work(&list, title)["id"].as_str().unwrap());
        let server = &server;
        let admin = &admin;
        async move {
            let reply = server
                .call(Method::PATCH, &path, Some(admin), Some(body))
                .await;
            assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
        }
    };
    set(
        "Gamma",
        json!({ "series": "The Greek Letters", "series_index": 3 }),
    )
    .await;
    set(
        "Alpha",
        json!({ "series": "The Greek Letters", "series_index": 1 }),
    )
    .await;
    set(
        "Beta",
        json!({ "series": "the greek letters", "series_index": 1.5 }),
    )
    .await;
    set(
        "Delta",
        json!({ "series": "The Greek Letters", "series_index": null }),
    )
    .await;

    let series = server
        .get("/api/series/the%20GREEK%20letters", &admin)
        .await;
    assert_eq!(series.status, StatusCode::OK);
    let series = series.json();
    let order: Vec<&str> = series["works"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["title"].as_str().unwrap())
        .collect();
    assert_eq!(order, ["Alpha", "Beta", "Gamma", "Delta"]);
    assert_eq!(series["works"][0]["editions"].as_array().unwrap().len(), 1);
    assert_eq!(
        server.get("/api/series/No%20Such", &admin).await.status,
        StatusCode::NOT_FOUND
    );
}

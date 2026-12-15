mod common;

use std::fs;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use common::{fill_library, TestServer};
use serde_json::Value;

fn work<'a>(list: &'a Value, title: &str) -> &'a Value {
    list["works"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["title"] == title)
        .unwrap_or_else(|| panic!("no work titled {title} in {list}"))
}

fn edition<'a>(work: &'a Value, kind: &str) -> &'a Value {
    work["editions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == kind)
        .unwrap_or_else(|| panic!("no {kind} edition in {work}"))
}

#[tokio::test]
async fn scan_indexes_books_and_audiobooks() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    fill_library(&server.library());

    let summary = server.scan().await;
    assert_eq!(
        (summary.found, summary.added, summary.errors),
        (4, 4, 0),
        "{summary:?}"
    );

    let list = server.get("/api/works", &token).await.json();
    assert_eq!(list["total"], 3);
    assert_eq!(list["library_version"], 1);
    let titles: Vec<&str> = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["title"].as_str().unwrap())
        .collect();
    // Sorted ignoring the leading article.
    assert_eq!(
        titles,
        ["Folder Audiobook", "Loose Paper", "The Test Audiobook"]
    );

    // The EPUB and the M4B are two editions of one work.
    let both = work(&list, "The Test Audiobook");
    assert_eq!(both["authors"], serde_json::json!(["Ann Author"]));
    assert_eq!(both["series"], "Test Series");
    assert_eq!(both["series_index"], 2.0);
    assert_eq!(both["editions"].as_array().unwrap().len(), 2);
    let epub = edition(both, "epub");
    let audio = edition(both, "audio");
    assert_eq!(epub["identifier"], "urn:isbn:9780000000001");
    assert_eq!(audio["narrators"], serde_json::json!(["Nick Narrator"]));
    assert!((2900..=3200).contains(&audio["duration_ms"].as_i64().unwrap()));
    // The book cover wins over the audiobook's.
    assert_eq!(both["cover_edition_id"], epub["id"]);

    // Details carry chapters and tracks.
    let detail = server
        .get(
            &format!("/api/works/{}", both["id"].as_str().unwrap()),
            &token,
        )
        .await
        .json();
    let epub_detail = edition(&detail, "epub");
    let chapters = epub_detail["chapters"].as_array().unwrap();
    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0]["title"], "Chapter One");
    assert_eq!(chapters[0]["href"], "OEBPS/chapter1.xhtml");
    let audio_detail = edition(&detail, "audio");
    assert_eq!(audio_detail["tracks"].as_array().unwrap().len(), 1);
    let chapters = audio_detail["chapters"].as_array().unwrap();
    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[1]["title"], "The Middle");
    assert_eq!(chapters[1]["start_ms"], 1000);

    // The folder of MP3s is one audiobook with two ordered tracks.
    let folder = work(&list, "Folder Audiobook");
    assert_eq!(folder["authors"], serde_json::json!(["Fred Folder"]));
    let folder_edition = server
        .get(
            &format!(
                "/api/editions/{}",
                edition(folder, "audio")["id"].as_str().unwrap()
            ),
            &token,
        )
        .await
        .json();
    let tracks = folder_edition["tracks"].as_array().unwrap();
    assert_eq!(tracks.len(), 2);
    assert_eq!(tracks[0]["title"], "Part 1");
    assert_eq!(tracks[1]["title"], "Part 2");
    let chapters = folder_edition["chapters"].as_array().unwrap();
    assert_eq!(chapters[0]["start_ms"], 0);
    assert_eq!(chapters[1]["start_ms"], tracks[0]["duration_ms"]);

    // An unreadable PDF is still listed, named after its file.
    let paper = work(&list, "Loose Paper");
    assert_eq!(edition(paper, "pdf")["has_cover"], false);
    assert_eq!(paper["cover_edition_id"], Value::Null);
}

#[tokio::test]
async fn list_can_be_filtered_and_paged() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;

    let titles = |v: Value| -> Vec<String> {
        v["works"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["title"].as_str().unwrap().to_string())
            .collect()
    };
    let audio = server.get("/api/works?kind=audio", &token).await.json();
    assert_eq!(titles(audio), ["Folder Audiobook", "The Test Audiobook"]);
    let by_author = server.get("/api/works?q=ann%20auth", &token).await.json();
    assert_eq!(titles(by_author), ["The Test Audiobook"]);
    let literal = server.get("/api/works?q=%25", &token).await.json();
    assert_eq!(literal["total"], 0);
    let page = server
        .get("/api/works?limit=1&offset=1", &token)
        .await
        .json();
    assert_eq!(page["total"], 3);
    assert_eq!(titles(page), ["Loose Paper"]);
    assert_eq!(
        server.get("/api/works?kind=vinyl", &token).await.status,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        server.get("/api/works/nope", &token).await.status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn covers_files_and_ranges_are_served() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    let both = work(&list, "The Test Audiobook");
    let work_id = both["id"].as_str().unwrap();
    let epub_id = edition(both, "epub")["id"].as_str().unwrap();
    let audio_id = edition(both, "audio")["id"].as_str().unwrap();

    // Covers are normalised to JPEG, with a thumbnail.
    for path in [
        format!("/api/works/{work_id}/cover"),
        format!("/api/works/{work_id}/cover?size=thumb"),
        format!("/api/editions/{audio_id}/cover"),
    ] {
        let cover = server.get(&path, &token).await;
        assert_eq!(cover.status, StatusCode::OK, "{path}");
        assert_eq!(cover.headers[header::CONTENT_TYPE], "image/jpeg");
        assert_eq!(&cover.bytes[..3], [0xFF, 0xD8, 0xFF], "{path}");
    }
    let anonymous = server
        .call(
            Method::GET,
            &format!("/api/works/{work_id}/cover"),
            None,
            None,
        )
        .await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);

    // The EPUB downloads byte for byte.
    let on_disk = fs::read(
        server
            .library()
            .join("Ann Author/The Test Audiobook/book.epub"),
    )
    .unwrap();
    let file = server
        .get(&format!("/api/editions/{epub_id}/file"), &token)
        .await;
    assert_eq!(file.status, StatusCode::OK);
    assert_eq!(file.headers[header::CONTENT_TYPE], "application/epub+zip");
    assert_eq!(file.headers[header::ACCEPT_RANGES], "bytes");
    assert_eq!(file.bytes, on_disk);

    // Audio streams with Range requests.
    let audio_bytes = fs::read(
        server
            .library()
            .join("Ann Author/The Test Audiobook/book.m4b"),
    )
    .unwrap();
    let ranged = |range: &'static str| {
        Request::builder()
            .uri(format!("/api/editions/{audio_id}/tracks/0"))
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header(header::RANGE, range)
            .body(Body::empty())
            .unwrap()
    };
    let part = server.send(ranged("bytes=100-199")).await;
    assert_eq!(part.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(part.headers[header::CONTENT_TYPE], "audio/mp4");
    assert_eq!(
        part.headers[header::CONTENT_RANGE],
        format!("bytes 100-199/{}", audio_bytes.len())
    );
    assert_eq!(part.bytes, &audio_bytes[100..200]);
    let tail = server.send(ranged("bytes=-50")).await;
    assert_eq!(tail.bytes, &audio_bytes[audio_bytes.len() - 50..]);
    let beyond = server.send(ranged("bytes=999999-")).await;
    assert_eq!(beyond.status, StatusCode::RANGE_NOT_SATISFIABLE);

    // Resuming a download: the tag says whether the file is still the same.
    let tag = part.headers[header::ETAG].to_str().unwrap().to_string();
    assert!(tag.starts_with('"') && tag.ends_with('"'));
    assert_eq!(tail.headers[header::ETAG], tag.as_str());
    // A browser must ask before reusing its copy, or it serves old bytes
    // after the file is replaced.
    assert_eq!(part.headers[header::CACHE_CONTROL], "private, no-cache");
    let unchanged = server
        .send(
            Request::builder()
                .uri(format!("/api/editions/{audio_id}/tracks/0"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::IF_NONE_MATCH, &tag)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(unchanged.status, StatusCode::NOT_MODIFIED);
    assert_eq!(
        unchanged.headers[header::CACHE_CONTROL],
        "private, no-cache"
    );
    let with = |name: header::HeaderName, value: &str, range: Option<&str>| {
        let mut builder = Request::builder()
            .uri(format!("/api/editions/{audio_id}/tracks/0"))
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header(name, value);
        if let Some(range) = range {
            builder = builder.header(header::RANGE, range);
        }
        builder.body(Body::empty()).unwrap()
    };
    let resumed = server
        .send(with(header::IF_RANGE, &tag, Some("bytes=100-")))
        .await;
    assert_eq!(resumed.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(resumed.bytes, &audio_bytes[100..]);
    let changed = server
        .send(with(
            header::IF_RANGE,
            "\"another-file\"",
            Some("bytes=100-"),
        ))
        .await;
    assert_eq!(changed.status, StatusCode::OK);
    assert_eq!(changed.bytes, audio_bytes);
    // Browsers may send the date they were given instead of the tag.
    let dated = part.headers[header::LAST_MODIFIED]
        .to_str()
        .unwrap()
        .to_string();
    let resumed = server
        .send(with(header::IF_RANGE, &dated, Some("bytes=100-")))
        .await;
    assert_eq!(resumed.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(resumed.bytes, &audio_bytes[100..]);
    for stale in ["Mon, 01 Jan 2001 00:00:00 GMT", "last week", "W/\"x\""] {
        let whole = server
            .send(with(header::IF_RANGE, stale, Some("bytes=100-")))
            .await;
        assert_eq!(whole.status, StatusCode::OK, "{stale}");
        assert_eq!(whole.bytes, audio_bytes, "{stale}");
    }
    let same = server.send(with(header::IF_NONE_MATCH, &tag, None)).await;
    assert_eq!(same.status, StatusCode::NOT_MODIFIED);
    assert!(same.bytes.is_empty());
    let other = server
        .send(with(header::IF_NONE_MATCH, "\"another-file\"", None))
        .await;
    assert_eq!(other.status, StatusCode::OK);

    // Each track carries a fingerprint; one file means it is the edition's.
    let detail = server
        .get(&format!("/api/editions/{audio_id}"), &token)
        .await;
    let detail_tag = detail.headers[header::ETAG].to_str().unwrap().to_string();
    let detail = detail.json();
    assert_eq!(detail["tracks"][0]["hash"], detail["file_hash"]);

    // Details and library pages answer "nothing changed" to their own tag.
    for path in [
        format!("/api/editions/{audio_id}"),
        format!("/api/works/{work_id}"),
        "/api/works?limit=10".to_string(),
    ] {
        let first = server.get(&path, &token).await;
        assert_eq!(first.status, StatusCode::OK);
        let tag = first.headers[header::ETAG].to_str().unwrap().to_string();
        let again = server
            .send(
                Request::builder()
                    .uri(&path)
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::IF_NONE_MATCH, &tag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(again.status, StatusCode::NOT_MODIFIED, "{path}");
        assert!(again.bytes.is_empty());
    }
    let stale = server
        .send(
            Request::builder()
                .uri(format!("/api/works/{work_id}"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::IF_NONE_MATCH, &detail_tag)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(stale.status, StatusCode::OK);

    // A single-file audiobook is also available as a plain file.
    let whole = server
        .get(&format!("/api/editions/{audio_id}/file"), &token)
        .await;
    assert_eq!(whole.bytes, audio_bytes);
    let no_track = server
        .get(&format!("/api/editions/{audio_id}/tracks/7"), &token)
        .await;
    assert_eq!(no_track.status, StatusCode::NOT_FOUND);

    // A multi-file audiobook is fetched track by track.
    let folder = work(&list, "Folder Audiobook");
    let folder_id = edition(folder, "audio")["id"].as_str().unwrap();
    let as_file = server
        .get(&format!("/api/editions/{folder_id}/file"), &token)
        .await;
    assert_eq!(as_file.status, StatusCode::BAD_REQUEST);
    let second = server
        .get(&format!("/api/editions/{folder_id}/tracks/1"), &token)
        .await;
    assert_eq!(second.headers[header::CONTENT_TYPE], "audio/mpeg");
    assert_eq!(
        second.bytes,
        fs::read(
            server
                .library()
                .join("Fred Folder/Folder Audiobook/02 - two.mp3")
        )
        .unwrap()
    );
}

#[tokio::test]
async fn rescans_follow_moves_changes_and_deletions() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let library = server.library();
    fill_library(&library);
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    let epub_id = edition(work(&list, "The Test Audiobook"), "epub")["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Nothing changed: nothing is re-read and the version stays put.
    let again = server.scan().await;
    assert_eq!(
        (again.unchanged, again.added, again.updated),
        (4, 0, 0),
        "{again:?}"
    );
    assert_eq!(
        server.get("/api/works", &token).await.json()["library_version"],
        1
    );

    // Moving a file keeps its edition id, so progress follows it.
    fs::create_dir_all(library.join("Moved")).unwrap();
    fs::rename(
        library.join("Ann Author/The Test Audiobook/book.epub"),
        library.join("Moved/renamed.epub"),
    )
    .unwrap();
    let moved = server.scan().await;
    assert_eq!(
        (moved.relinked, moved.added, moved.missing),
        (1, 0, 0),
        "{moved:?}"
    );
    let list = server.get("/api/works", &token).await.json();
    assert_eq!(
        edition(work(&list, "The Test Audiobook"), "epub")["id"],
        epub_id.as_str()
    );
    let file = server
        .get(&format!("/api/editions/{epub_id}/file"), &token)
        .await;
    assert_eq!(file.status, StatusCode::OK);

    // Changed metadata is picked up; the work it leaves behind keeps its audiobook.
    common::write_epub(
        &library.join("Moved/renamed.epub"),
        "A New Title",
        "Ann Author",
    );
    let changed = server.scan().await;
    assert_eq!(changed.updated, 1, "{changed:?}");
    let list = server.get("/api/works", &token).await.json();
    assert_eq!(
        edition(work(&list, "A New Title"), "epub")["id"],
        epub_id.as_str()
    );
    assert_eq!(
        work(&list, "The Test Audiobook")["editions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // Deleting a file hides it but keeps the row, so progress is not lost
    // if it comes back.
    fs::remove_file(library.join("Moved/renamed.epub")).unwrap();
    let removed = server.scan().await;
    assert_eq!(removed.missing, 1, "{removed:?}");
    let list = server.get("/api/works", &token).await.json();
    assert_eq!(list["total"], 3);
    assert!(list["works"]
        .as_array()
        .unwrap()
        .iter()
        .all(|w| w["title"] != "A New Title"));
    let file = server
        .get(&format!("/api/editions/{epub_id}/file"), &token)
        .await;
    assert_eq!(file.status, StatusCode::NOT_FOUND);

    common::write_epub(
        &library.join("Moved/renamed.epub"),
        "A New Title",
        "Ann Author",
    );
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    assert_eq!(
        edition(work(&list, "A New Title"), "epub")["id"],
        epub_id.as_str()
    );
}

#[tokio::test]
async fn an_empty_library_folder_does_not_wipe_the_index() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let library = server.library();
    fill_library(&library);
    server.scan().await;

    // Simulate the share not being mounted.
    let aside = server.dir.path().join("aside");
    fs::rename(&library, &aside).unwrap();
    fs::create_dir_all(&library).unwrap();
    let empty = server.scan().await;
    assert_eq!(empty.missing, 0, "{empty:?}");
    fs::remove_dir(&library).unwrap();
    let gone = server.scan().await;
    assert_eq!(gone.missing, 0, "{gone:?}");
    assert_eq!(server.get("/api/works", &token).await.json()["total"], 3);

    fs::rename(&aside, &library).unwrap();
    let back = server.scan().await;
    assert_eq!((back.unchanged, back.added), (4, 0), "{back:?}");
}

#[tokio::test]
async fn scan_status_is_reported() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    fill_library(&server.library());
    assert!(books_server::scanner::run_scan(&server.state, false).await);
    let status = server.get("/api/library/scan", &token).await.json();
    assert_eq!(status["running"], false);
    assert_eq!(status["last_summary"]["added"], 4);
    assert_eq!(status["last_error"], Value::Null);
}

/// Runs only where PDFium is installed (set `PDFIUM_LIB_PATH`), as it is in
/// CI and in the Docker image.
#[tokio::test]
async fn pdf_metadata_cover_and_outline() {
    if std::env::var_os("PDFIUM_LIB_PATH").is_none() {
        eprintln!("PDFIUM_LIB_PATH not set; skipping");
        return;
    }
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    common::copy_fixture("paper.pdf", &server.library().join("paper.pdf"));
    server.scan().await;

    let list = server.get("/api/works", &token).await.json();
    let paper = work(&list, "A Test Paper");
    assert_eq!(paper["authors"], serde_json::json!(["Pat Paper"]));
    let pdf = edition(paper, "pdf");
    assert_eq!(pdf["has_cover"], true);
    assert_eq!(pdf["problem"], serde_json::Value::Null);
    let pages = pdf["pages"].as_i64().unwrap();
    assert_eq!(pages, 1);
    let id = pdf["id"].as_str().unwrap();
    let cover = server
        .get(&format!("/api/editions/{id}/cover"), &token)
        .await;
    assert_eq!(cover.status, StatusCode::OK);
    let image = image::load_from_memory(&cover.bytes).unwrap();
    assert!(image.width() >= 300 && image.height() > image.width());
    let detail = server
        .get(&format!("/api/editions/{id}"), &token)
        .await
        .json();
    assert_eq!(detail["chapters"][0]["title"], "Introduction");
    assert_eq!(detail["chapters"][0]["href"], "#page=1");
}

#[tokio::test]
async fn alignment_maps_are_stored_per_edition_pair() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let list = server.get("/api/works", &admin).await.json();
    let both = work(&list, "The Test Audiobook");
    let epub = edition(both, "epub")["id"].as_str().unwrap();
    let audio = edition(both, "audio")["id"].as_str().unwrap();
    let path = format!("/api/alignments/{epub}/{audio}");
    let body = serde_json::json!({
        "format": "sentences-v1",
        "map": { "fragments": [{ "href": "OEBPS/chapter1.xhtml#s1", "start_ms": 0, "end_ms": 1500 }] },
    });

    assert_eq!(
        server.get(&path, &admin).await.status,
        StatusCode::NOT_FOUND
    );
    let put = server
        .call(Method::PUT, &path, Some(&admin), Some(body.clone()))
        .await;
    assert_eq!(put.status, StatusCode::NO_CONTENT);

    // Both editions now say what they are lined up with, in the list and
    // on their own, and the library counts as changed.
    assert_eq!(edition(both, "epub")["aligned_with"], serde_json::json!([]));
    let relisted = server.get("/api/works", &admin).await.json();
    assert!(relisted["library_version"].as_i64() > list["library_version"].as_i64());
    let both_now = work(&relisted, "The Test Audiobook");
    assert_eq!(
        edition(both_now, "epub")["aligned_with"],
        serde_json::json!([audio])
    );
    assert_eq!(
        edition(both_now, "audio")["aligned_with"],
        serde_json::json!([epub])
    );
    let one = server
        .get(&format!("/api/editions/{audio}"), &admin)
        .await
        .json();
    assert_eq!(one["aligned_with"], serde_json::json!([epub]));

    let got = server.get(&path, &admin).await.json();
    assert_eq!(got["format"], "sentences-v1");
    assert_eq!(got["map"], body["map"]);
    assert_eq!(got["ebook_edition_id"], epub);
    for id in [epub, audio] {
        let listed = server
            .get(&format!("/api/editions/{id}/alignments"), &admin)
            .await
            .json();
        assert_eq!(listed.as_array().unwrap().len(), 1);
        assert_eq!(listed[0]["audio_edition_id"], audio);
        assert!(listed[0].get("map").is_none());
    }

    // The pair must be (book, audiobook), and only administrators may write.
    let swapped = server
        .call(
            Method::PUT,
            &format!("/api/alignments/{audio}/{epub}"),
            Some(&admin),
            Some(body.clone()),
        )
        .await;
    assert_eq!(swapped.status, StatusCode::BAD_REQUEST);
    let unknown = server
        .call(
            Method::PUT,
            &format!("/api/alignments/{epub}/nope"),
            Some(&admin),
            Some(body.clone()),
        )
        .await;
    assert_eq!(unknown.status, StatusCode::BAD_REQUEST);
    let created = server
        .post(
            "/api/users",
            Some(&admin),
            serde_json::json!({ "username": "r", "password": "reader password" }),
        )
        .await;
    assert_eq!(created.status, StatusCode::CREATED);
    let reader = server.login("r", "reader password", "x").await;
    assert_eq!(server.get(&path, &reader).await.status, StatusCode::OK);
    let denied = server
        .call(Method::PUT, &path, Some(&reader), Some(body))
        .await;
    assert_eq!(denied.status, StatusCode::FORBIDDEN);

    let deleted = server.call(Method::DELETE, &path, Some(&admin), None).await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    assert_eq!(
        server.get(&path, &admin).await.status,
        StatusCode::NOT_FOUND
    );
    let one = server
        .get(&format!("/api/editions/{audio}"), &admin)
        .await
        .json();
    assert_eq!(one["aligned_with"], serde_json::json!([]));
}

#[tokio::test]
async fn an_ebook_and_audiobook_alone_in_a_folder_are_one_title() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let library = server.library();
    // The M4B is tagged "The Test Audiobook" by "Ann Author"; the EPUB has a
    // longer title, as publishers' files often do.
    let together = library.join("Ann Author/The Test Audiobook");
    common::copy_fixture("book.m4b", &together.join("book.m4b"));
    common::write_epub(
        &together.join("book.epub"),
        "The Test Audiobook: A Novel in Two Chapters",
        "Ann Author",
    );
    // Elsewhere, the same pair of titles stays apart: nothing says they
    // belong together.
    common::write_epub(
        &library.join("Shelf/other.epub"),
        "The Test Audiobook, Annotated",
        "Ann Author",
    );
    // An unrelated ebook beside an audiobook is not swallowed either.
    let mixed = library.join("Ann Author/Mixed");
    common::copy_fixture("chapters.mp3", &mixed.join("chapters.mp3"));
    common::write_epub(
        &mixed.join("else.epub"),
        "Something Else Entirely",
        "Ann Author",
    );

    let summary = server.scan().await;
    assert_eq!(summary.errors, 0, "{summary:?}");
    let list = server.get("/api/works", &token).await.json();
    let works = list["works"].as_array().unwrap();
    let kinds = |work: &Value| -> Vec<String> {
        let mut kinds: Vec<String> = work["editions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["kind"].as_str().unwrap().to_string())
            .collect();
        kinds.sort();
        kinds
    };
    let pair: Vec<&Value> = works
        .iter()
        .filter(|w| kinds(w) == ["audio", "epub"])
        .collect();
    assert_eq!(pair.len(), 1, "{list}");
    assert!(pair[0]["title"]
        .as_str()
        .unwrap()
        .starts_with("The Test Audiobook"));
    assert_eq!(works.len(), 4, "{list}");

    // A forced rescan reads everything again and changes nothing.
    books_server::scanner::scan(&server.state, true)
        .await
        .unwrap();
    let again = server.get("/api/works", &token).await.json();
    assert_eq!(again["works"].as_array().unwrap().len(), 4);
    assert_eq!(
        again["works"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|w| kinds(w) == ["audio", "epub"])
            .count(),
        1
    );
}

#[tokio::test]
async fn readiness_says_what_is_wrong() {
    let server = TestServer::new().await;
    // Public, and fine before anything is set up or scanned.
    let ready = server.call(Method::GET, "/api/ready", None, None).await;
    assert_eq!(ready.status, StatusCode::OK, "{:?}", ready.json());
    assert_eq!(
        ready.json()["checks"],
        serde_json::json!({ "database": "ok", "library": "ok", "data": "ok" })
    );
    assert_eq!(ready.json()["scanning"], false);

    fill_library(&server.library());
    server.scan().await;
    let ready = server.call(Method::GET, "/api/ready", None, None).await;
    assert_eq!(ready.status, StatusCode::OK);

    // The share is not mounted: the folder is there but empty.
    let away = server.library().with_file_name("library-away");
    std::fs::rename(server.library(), &away).unwrap();
    std::fs::create_dir(server.library()).unwrap();
    let ready = server.call(Method::GET, "/api/ready", None, None).await;
    assert_eq!(ready.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(ready.json()["status"], "unavailable");
    assert_eq!(ready.json()["checks"]["library"], "empty");
    // No paths in a public answer.
    assert!(!String::from_utf8_lossy(&ready.bytes).contains("library-away"));

    // The folder is gone altogether.
    std::fs::remove_dir(server.library()).unwrap();
    let ready = server.call(Method::GET, "/api/ready", None, None).await;
    assert_eq!(ready.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(ready.json()["checks"]["library"], "missing");

    // Back again.
    std::fs::rename(&away, server.library()).unwrap();
    let ready = server.call(Method::GET, "/api/ready", None, None).await;
    assert_eq!(ready.status, StatusCode::OK);
    // Being alive is a different question and was never in doubt.
    let health = server.call(Method::GET, "/api/health", None, None).await;
    assert_eq!(health.status, StatusCode::OK);
}

/// Lists and pages are compressed for a client that asks; books, tracks and
/// covers go out exactly as they are on disk, ranges included.
#[tokio::test]
async fn text_is_compressed_and_files_are_not() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let asking = |path: String, range: Option<&'static str>| {
        let mut builder = Request::builder()
            .uri(path)
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header(header::ACCEPT_ENCODING, "gzip, br");
        if let Some(range) = range {
            builder = builder.header(header::RANGE, range);
        }
        builder.body(Body::empty()).unwrap()
    };

    let plain = server.get("/api/works", &token).await;
    assert!(!plain.headers.contains_key(header::CONTENT_ENCODING));
    assert!(plain.bytes.len() > 1024, "the list is long enough to test");
    let packed = server.send(asking("/api/works".into(), None)).await;
    assert_eq!(packed.status, StatusCode::OK);
    assert_eq!(packed.headers[header::CONTENT_ENCODING], "br");
    assert_eq!(packed.headers[header::CONTENT_TYPE], "application/json");
    assert!(packed.headers[header::VARY]
        .to_str()
        .unwrap()
        .to_ascii_lowercase()
        .contains("accept-encoding"));
    assert!(packed.bytes.len() < plain.bytes.len() / 2);
    assert_eq!(packed.headers[header::ETAG], plain.headers[header::ETAG]);
    // The tag still answers "nothing changed".
    let again = server
        .send(
            Request::builder()
                .uri("/api/works")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::ACCEPT_ENCODING, "gzip")
                .header(header::IF_NONE_MATCH, &plain.headers[header::ETAG])
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(again.status, StatusCode::NOT_MODIFIED);

    // A short answer is not worth it.
    let info = server.send(asking("/api/info".into(), None)).await;
    assert!(!info.headers.contains_key(header::CONTENT_ENCODING));

    let list = plain.json();
    let both = work(&list, "The Test Audiobook");
    let epub = edition(both, "epub")["id"].as_str().unwrap().to_string();
    let audio = edition(both, "audio")["id"].as_str().unwrap().to_string();
    let on_disk = server
        .get(&format!("/api/editions/{epub}/file"), &token)
        .await;
    let file = server
        .send(asking(format!("/api/editions/{epub}/file"), None))
        .await;
    assert!(!file.headers.contains_key(header::CONTENT_ENCODING));
    assert_eq!(
        file.headers[header::CONTENT_LENGTH],
        on_disk.bytes.len().to_string().as_str()
    );
    assert_eq!(file.bytes, on_disk.bytes);
    let part = server
        .send(asking(
            format!("/api/editions/{audio}/tracks/0"),
            Some("bytes=100-199"),
        ))
        .await;
    assert_eq!(part.status, StatusCode::PARTIAL_CONTENT);
    assert!(!part.headers.contains_key(header::CONTENT_ENCODING));
    assert_eq!(part.bytes.len(), 100);
    let cover = server
        .send(asking(format!("/api/editions/{epub}/cover"), None))
        .await;
    assert!(!cover.headers.contains_key(header::CONTENT_ENCODING));
}

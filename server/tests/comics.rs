//! Comics are listed like any book and handed out as PDFs.
mod common;

use std::{
    fs,
    io::{Cursor, Write},
    path::Path,
};

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use books_server::scanner;
use common::TestServer;

fn write_comic(path: &Path, pages: u32) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for page in 1..=pages {
        let mut picture = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(60, 80 + page)
            .write_to(&mut picture, image::ImageFormat::Png)
            .unwrap();
        zip.start_file(
            format!("p{page}.png"),
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(&picture.into_inner()).unwrap();
    }
    zip.finish().unwrap();
}

#[tokio::test]
async fn a_comic_is_listed_and_downloaded_as_a_pdf() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let file = server.library().join("Night Bus/Night Bus 002 (2011).cbz");
    write_comic(&file, 3);
    let summary = server.scan().await;
    assert_eq!((summary.found, summary.errors), (1, 0), "{summary:?}");

    let list = server.get("/api/works", &token).await.json();
    let work = &list["works"][0];
    assert_eq!(work["title"], "Night Bus #2");
    assert_eq!(work["series"], "Night Bus");
    assert_eq!(work["series_index"], 2.0);
    // The folder is the series, not who made it.
    assert_eq!(work["authors"], serde_json::json!([]));
    let edition = &work["editions"][0];
    assert_eq!(edition["kind"], "pdf");
    assert_eq!(edition["mime"], "application/pdf");
    assert_eq!(edition["pages"], 3);
    assert_eq!(edition["has_cover"], true);
    assert!(edition["problem"].is_null());

    let id = edition["id"].as_str().unwrap().to_string();
    let path = format!("/api/editions/{id}/file");
    let whole = server.get(&path, &token).await;
    assert_eq!(whole.status, StatusCode::OK);
    assert_eq!(whole.headers[header::CONTENT_TYPE], "application/pdf");
    assert!(whole.bytes.starts_with(b"%PDF-"));
    assert_eq!(edition["size"], whole.bytes.len());

    // A part of it, asked for after the made file was thrown away.
    let made = server.dir.path().join("config/comics");
    assert_eq!(fs::read_dir(&made).unwrap().count(), 1);
    fs::remove_dir_all(&made).unwrap();
    let part = server
        .send(
            Request::get(&path)
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::RANGE, "bytes=100-199")
                .header(header::IF_RANGE, whole.headers[header::ETAG].clone())
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(part.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(part.bytes, &whole.bytes[100..200]);

    // An aligner has nothing to do with it.
    let claim = server
        .post(
            "/api/scans/claim",
            Some(&token),
            serde_json::json!({ "worker": "t" }),
        )
        .await;
    assert_eq!(claim.status, StatusCode::NO_CONTENT);

    // Unchanged it is not read again; gone, its PDF goes too.
    assert_eq!(server.scan().await.unchanged, 1);
    write_comic(&server.library().join("Other/Other.cbz"), 1);
    fs::remove_file(&file).unwrap();
    scanner::scan(&server.state, false).await.unwrap();
    assert_eq!(fs::read_dir(&made).unwrap().count(), 0);
}

#[tokio::test]
async fn a_broken_comic_is_listed_as_a_problem() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    fs::write(server.library().join("Broken.cbz"), b"not a zip").unwrap();
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    assert_eq!(list["works"][0]["editions"][0]["problem"], "unreadable");
}

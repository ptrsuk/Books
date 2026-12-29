//! Kindle, FB2 and text files are listed like any book and handed out as EPUBs.
mod common;

use std::{
    fs,
    io::{Cursor, Read},
    path::Path,
};

use axum::http::{header, StatusCode};
use common::{write_epub, TestServer};

const FB2: &str = r##"<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
<description><title-info><author><first-name>Anna</first-name><last-name>Reed</last-name></author>
<book-title>The Weir</book-title><lang>en</lang><sequence name="Rivers" number="2"/></title-info></description>
<body><section><title><p>One</p></title><p>The boats went out in the morning.</p></section>
<section><title><p>Two</p></title><p>They came back at night.</p></section></body></FictionBook>"##;

fn put(path: &Path, bytes: &[u8]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

/// A Kindle book of the older kind, not squeezed, or locked.
fn kindle(title: &str, html: &str, locked: bool) -> Vec<u8> {
    let mut first = vec![0u8; 16 + 232];
    first[0..2].copy_from_slice(&1u16.to_be_bytes());
    first[4..8].copy_from_slice(&(html.len() as u32).to_be_bytes());
    first[8..10].copy_from_slice(&1u16.to_be_bytes());
    first[12..14].copy_from_slice(&(if locked { 2u16 } else { 0 }).to_be_bytes());
    first[16..20].copy_from_slice(b"MOBI");
    first[20..24].copy_from_slice(&232u32.to_be_bytes());
    first[28..32].copy_from_slice(&65001u32.to_be_bytes());
    first[36..40].copy_from_slice(&6u32.to_be_bytes());
    first[84..88].copy_from_slice(&248u32.to_be_bytes());
    first[88..92].copy_from_slice(&(title.len() as u32).to_be_bytes());
    first[92..96].copy_from_slice(&9u32.to_be_bytes());
    for at in [108, 112, 244] {
        first[at..at + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    }
    first.extend_from_slice(title.as_bytes());
    let mut out = vec![0u8; 78];
    out[60..68].copy_from_slice(b"BOOKMOBI");
    out[76..78].copy_from_slice(&2u16.to_be_bytes());
    let start = 78 + 16;
    for at in [start, start + first.len()] {
        out.extend_from_slice(&(at as u32).to_be_bytes());
        out.extend_from_slice(&[0; 4]);
    }
    out.extend_from_slice(&first);
    out.extend_from_slice(html.as_bytes());
    out
}

fn entry(epub: &[u8], name: &str) -> String {
    let mut zip = zip::ZipArchive::new(Cursor::new(epub)).unwrap();
    let mut out = String::new();
    zip.by_name(name).unwrap().read_to_string(&mut out).unwrap();
    out
}

#[tokio::test]
async fn books_in_other_formats_are_epubs_to_the_apps() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let library = server.library();
    put(&library.join("Reed/weir.fb2"), FB2.as_bytes());
    let html =
        "<html><body><p height=\"1em\">See <a filepos=0000000PLC>there</a>.<br>One &amp; two</p>\
                <mbp:pagebreak/><h2>Second</h2><p>The end.</body></html>";
    let html = &html.replace("PLC", &html.find("<h2>").unwrap().to_string());
    put(
        &library.join("Marsh/marsh.mobi"),
        &kindle("The Marsh", html, false),
    );
    let summary = server.scan().await;
    assert_eq!((summary.found, summary.errors), (2, 0), "{summary:?}");

    let list = server.get("/api/works", &token).await.json();
    let works = list["works"].as_array().unwrap();
    let work = |title: &str| {
        works
            .iter()
            .find(|w| w["title"] == title)
            .unwrap_or_else(|| panic!("no {title} in {list}"))
    };
    let weir = work("The Weir");
    assert_eq!(weir["authors"], serde_json::json!(["Anna Reed"]));
    assert_eq!(weir["series"], "Rivers");
    for title in ["The Weir", "The Marsh"] {
        let edition = &work(title)["editions"][0];
        assert_eq!(edition["kind"], "epub");
        assert_eq!(edition["mime"], "application/epub+zip");
        assert!(edition["problem"].is_null());
        let id = edition["id"].as_str().unwrap();
        let file = server
            .get(&format!("/api/editions/{id}/file"), &token)
            .await;
        assert_eq!(file.status, StatusCode::OK);
        assert_eq!(file.headers[header::CONTENT_TYPE], "application/epub+zip");
        assert_eq!(edition["size"], file.bytes.len());

        // Made again after it was thrown away, it is the same.
        fs::remove_dir_all(server.dir.path().join("config/converted")).unwrap();
        let again = server
            .get(&format!("/api/editions/{id}/file"), &token)
            .await;
        assert_eq!(again.bytes, file.bytes);
        assert_eq!(again.headers[header::ETAG], file.headers[header::ETAG]);
        if title == "The Marsh" {
            let page = entry(&file.bytes, "OEBPS/part0000.xhtml");
            assert!(page.contains("One &amp; two"), "{page}");
            assert!(
                page.contains("<a href=\"part0001.xhtml\">there</a>"),
                "{page}"
            );
            assert!(entry(&file.bytes, "OEBPS/part0001.xhtml").contains("The end."));
        }
    }
    let id = weir["editions"][0]["id"].as_str().unwrap();
    let whole = server.get(&format!("/api/editions/{id}"), &token).await;
    let chapters = whole.json()["chapters"].clone();
    assert_eq!(chapters[1]["title"], "Two");

    assert_eq!(server.scan().await.unchanged, 2);
    fs::remove_file(library.join("Reed/weir.fb2")).unwrap();
    server.scan().await;
    let left = fs::read_dir(server.dir.path().join("config/converted")).unwrap();
    assert_eq!(left.count(), 1);
}

#[tokio::test]
async fn one_file_of_each_book_is_enough() {
    let server = TestServer::new().await;
    server.setup_admin().await;
    let library = server.library();
    let long = "The boats went out in the morning.\n\n".repeat(900);
    // As calibre keeps them.
    write_epub(&library.join("A/One/One.epub"), "One", "A");
    put(
        &library.join("A/One/One.mobi"),
        &kindle("One", "<p>x</p>", false),
    );
    put(&library.join("A/One/One.txt"), long.as_bytes());
    put(
        &library.join("B/Two/Two.mobi"),
        &kindle("Two", "<p>x</p>", false),
    );
    put(&library.join("B/Two/Two.fb2"), FB2.as_bytes());
    // Text that is a book, and text that is not.
    put(&library.join("C/Three.txt"), long.as_bytes());
    put(&library.join("C/README.txt"), long.as_bytes());
    put(&library.join("C/notes.txt"), b"Buy a boat.");
    let summary = server.scan().await;
    assert_eq!((summary.found, summary.errors), (3, 0), "{summary:?}");
}

#[tokio::test]
async fn a_locked_book_says_so() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    put(
        &server.library().join("Locked.azw3"),
        &kindle("Locked", "<p>x</p>", true),
    );
    put(&server.library().join("Broken.mobi"), b"not a book");
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    for work in list["works"].as_array().unwrap() {
        let edition = &work["editions"][0];
        assert_eq!(edition["problem"], "unreadable");
        assert_eq!(edition["locked"], work["title"] == "Locked", "{edition}");
    }
    let problems = server.get("/api/library/problems", &token).await.json();
    assert_eq!(problems["problems"].as_array().unwrap().len(), 2);
}

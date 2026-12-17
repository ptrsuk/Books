//! Files that are in the library but are not usable books.

mod common;

use std::fs;

use axum::http::StatusCode;
use common::{copy_fixture, write_epub, TestServer};
use serde_json::Value;

async fn problems_by_title(server: &TestServer, token: &str) -> Vec<(String, String, Value)> {
    let list = server.get("/api/works?limit=100", token).await.json();
    let mut out: Vec<(String, String, Value)> = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|w| {
            w["editions"].as_array().unwrap().iter().map(|e| {
                (
                    w["title"].as_str().unwrap().to_string(),
                    e["kind"].as_str().unwrap().to_string(),
                    e["problem"].clone(),
                )
            })
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// A well-formed EPUB whose package lists nothing to read.
fn write_hollow_epub(dest: &std::path::Path) {
    use std::io::Write;
    let mut zip = zip::ZipWriter::new(fs::File::create(dest).unwrap());
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut add = |name: &str, data: &str| {
        zip.start_file(name, stored).unwrap();
        zip.write_all(data.as_bytes()).unwrap();
    };
    add("mimetype", "application/epub+zip");
    add(
        "META-INF/container.xml",
        r#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"#,
    );
    add(
        "content.opf",
        r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Hollow Book</dc:title>
    <dc:language>en</dc:language>
    <dc:identifier id="id">urn:uuid:0d0f3f0e-6a0a-4c57-9b3e-2f3a8a0b7c00</dc:identifier>
  </metadata>
  <manifest/>
  <spine/>
</package>"#,
    );
    zip.finish().unwrap();
}

#[tokio::test]
async fn unusable_files_are_listed_and_marked() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();

    write_epub(&root.join("Good Book.epub"), "Good Book", "An Author");
    let good = fs::read(root.join("Good Book.epub")).unwrap();
    fs::write(root.join("Cut Short.epub"), &good[..good.len() / 3]).unwrap();
    fs::write(root.join("Empty Book.epub"), b"").unwrap();
    fs::write(root.join("Not A Book.epub"), b"just some text").unwrap();
    write_hollow_epub(&root.join("Hollow Book.epub"));
    fs::write(root.join("Empty Paper.pdf"), b"").unwrap();
    fs::write(root.join("Web Page.pdf"), b"<html>not found</html>").unwrap();
    fs::write(root.join("Empty Listen.m4b"), b"").unwrap();
    copy_fixture("track1.mp3", &root.join("Half There/1.mp3"));
    fs::write(root.join("Half There/2.mp3"), b"").unwrap();
    copy_fixture("track1.mp3", &root.join("All There/1.mp3"));
    copy_fixture("track2.mp3", &root.join("All There/2.mp3"));
    for name in ["Half There", "All There"] {
        fs::write(
            root.join(name).join("metadata.json"),
            serde_json::json!({ "title": name }).to_string(),
        )
        .unwrap();
    }
    let summary = server.scan().await;
    assert_eq!(summary.errors, 0);

    let found = problems_by_title(&server, &token).await;
    let expect =
        |title: &str, kind: &str, problem: Value| (title.to_string(), kind.to_string(), problem);
    let unreadable = || Value::from("unreadable");
    assert_eq!(
        found,
        [
            expect("All There", "audio", Value::Null),
            expect("Cut Short", "epub", unreadable()),
            expect("Empty Book", "epub", unreadable()),
            expect("Empty Listen", "audio", unreadable()),
            expect("Empty Paper", "pdf", unreadable()),
            expect("Good Book", "epub", Value::Null),
            expect("Half There", "audio", Value::from("damaged")),
            expect("Hollow Book", "epub", unreadable()),
            expect("Not A Book", "epub", unreadable()),
            expect("Web Page", "pdf", unreadable()),
        ]
    );

    let list = server.get("/api/library/problems", &token).await;
    assert_eq!(list.status, StatusCode::OK);
    let list = list.json();
    let rows = list["problems"].as_array().unwrap();
    assert_eq!(rows.len(), 8);
    assert!(rows[0]["path"]
        .as_str()
        .unwrap()
        .ends_with("Cut Short.epub"));
    assert_eq!(rows[0]["problem"], "unreadable");
    assert_eq!(rows[0]["title"], "Cut Short");

    // Replacing the file clears the mark.
    fs::write(root.join("Empty Book.epub"), &good).unwrap();
    server.scan().await;
    let found = problems_by_title(&server, &token).await;
    assert!(
        found.iter().filter(|f| f.2.is_null()).count() >= 3,
        "{found:?}"
    );
    let list = server.get("/api/library/problems", &token).await.json();
    assert_eq!(list["problems"].as_array().unwrap().len(), 7);
}

/// A file the server's user may not open is still a book someone put in the
/// library: it is listed, marked, and taken up once it can be read.
#[cfg(unix)]
#[tokio::test]
async fn a_file_the_server_may_not_open_is_a_listed_problem() {
    use std::os::unix::fs::PermissionsExt;
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    let book = server
        .library()
        .join("Ann Author/Locked Away/Locked Away.epub");
    write_epub(&book, "A Title Nobody Can Read", "Ann Author");
    fs::set_permissions(&book, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::File::open(&book).is_ok() {
        // The administrator of the machine can open anything, so there is
        // nothing to see when the tests run as that user.
        eprintln!("skipped: running as a user that permissions do not stop");
        return;
    }

    let summary = server.scan().await;
    assert_eq!((summary.added, summary.errors), (1, 0), "{summary:?}");
    let found = problems_by_title(&server, &admin).await;
    assert_eq!(
        found,
        [(
            "Locked Away".to_string(),
            "epub".to_string(),
            Value::from("unreadable")
        )]
    );
    let listed = server.get("/api/library/problems", &admin).await.json();
    assert_eq!(listed["problems"][0]["problem"], "unreadable");
    assert!(listed["problems"][0]["path"]
        .as_str()
        .unwrap()
        .ends_with("Locked Away.epub"));
    let id = listed["problems"][0]["edition_id"].clone();

    // Scanning again neither doubles it nor gives up on it.
    let again = server.scan().await;
    assert_eq!((again.added, again.errors), (0, 0), "{again:?}");

    // Permissions are put right: the same book, now readable.
    fs::set_permissions(&book, fs::Permissions::from_mode(0o644)).unwrap();
    server.scan().await;
    let listed = server.get("/api/library/problems", &admin).await.json();
    assert_eq!(listed["problems"], serde_json::json!([]));
    let works = server.get("/api/works", &admin).await.json();
    assert_eq!(works["works"].as_array().unwrap().len(), 1, "{works}");
    assert_eq!(works["works"][0]["title"], "A Title Nobody Can Read");
    assert_eq!(works["works"][0]["editions"][0]["id"], id);
}

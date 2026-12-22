mod common;

use std::{fs, io::Write, path::Path};

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use books_server::{auth::kosync_key, kosync::document_digest, now_ms};
use common::{copy_fixture, Reply, TestServer};
use serde_json::{json, Value};

/// A request as KOReader makes it: the account in two headers.
async fn ko(
    server: &TestServer,
    method: Method,
    path: &str,
    account: Option<(&str, &str)>,
    body: Option<Value>,
) -> Reply {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::ACCEPT, "application/vnd.koreader.v1+json");
    if let Some((user, password)) = account {
        builder = builder
            .header("x-auth-user", user)
            .header("x-auth-key", kosync_key(password));
    }
    let body = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(value.to_string())
        }
        None => Body::empty(),
    };
    server.send(builder.body(body).unwrap()).await
}

const ADMIN: Option<(&str, &str)> = Some(("admin", "correct horse"));

/// An EPUB with two chapters of four equal paragraphs each.
fn write_book(dest: &Path) {
    fs::create_dir_all(dest.parent().unwrap()).unwrap();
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
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"#,
    );
    add(
        "OEBPS/content.opf",
        r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>A Long Walk</dc:title>
    <dc:creator>Wendy Walker</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="id">urn:uuid:1d0f3f0e-6a0a-4c57-9b3e-2f3a8a0b7c11</dc:identifier>
  </metadata>
  <manifest>
    <item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/two%20more.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>"#,
    );
    let page = |letters: [char; 4]| {
        let paragraphs: String = letters
            .iter()
            .map(|letter| format!("<p>{}</p>\n", letter.to_string().repeat(100)))
            .collect();
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head>
<body>
{paragraphs}</body></html>"#
        )
    };
    add("OEBPS/text/one.xhtml", &page(['a', 'b', 'c', 'd']));
    add("OEBPS/text/two more.xhtml", &page(['e', 'f', 'g', 'h']));
    zip.finish().unwrap();
}

struct Library {
    server: TestServer,
    token: String,
    epub_id: String,
    epub_document: String,
    pdf_id: String,
    pdf_document: String,
}

async fn library() -> Library {
    let server = TestServer::with_config(|c| c.kosync_enabled = true).await;
    let token = server.setup_admin().await;
    let root = server.library();
    let epub = root.join("Wendy Walker/A Long Walk/walk.epub");
    write_book(&epub);
    let pdf = root.join("Loose Paper.pdf");
    copy_fixture("paper.pdf", &pdf);
    server.scan().await;
    let edition = |kind: &'static str| {
        let db = server.state.db.clone();
        async move {
            sqlx::query_as::<_, (String, Option<String>)>(
                "SELECT id, kosync_digest FROM edition WHERE kind = ?",
            )
            .bind(kind)
            .fetch_one(&db)
            .await
            .unwrap()
        }
    };
    let (epub_id, epub_document) = edition("epub").await;
    let (pdf_id, pdf_document) = edition("pdf").await;
    // The scan gave each book the name KOReader would work out for it.
    assert_eq!(epub_document, Some(document_digest(&epub).unwrap()));
    assert_eq!(pdf_document, Some(document_digest(&pdf).unwrap()));
    Library {
        server,
        token,
        epub_id,
        epub_document: epub_document.unwrap(),
        pdf_id,
        pdf_document: pdf_document.unwrap(),
    }
}

async fn put(lib: &Library, document: &str, progress: &str, percentage: f64) -> Reply {
    ko(
        &lib.server,
        Method::PUT,
        "/kosync/syncs/progress",
        ADMIN,
        Some(json!({
            "document": document,
            "progress": progress,
            "percentage": percentage,
            "device": "Kobo Libra",
            "device_id": "0123ABCD",
        })),
    )
    .await
}

async fn get(lib: &Library, document: &str) -> Value {
    let reply = ko(
        &lib.server,
        Method::GET,
        &format!("/kosync/syncs/progress/{document}"),
        ADMIN,
        None,
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK);
    reply.json()
}

/// The position the Earmark apps would see for an edition.
async fn books_progress(lib: &Library, edition_id: &str) -> Option<Value> {
    let pulled = lib
        .server
        .get("/api/sync/pull?since=0", &lib.token)
        .await
        .json();
    pulled["progress"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["edition_id"] == edition_id)
        .cloned()
}

async fn push_from_app(lib: &Library, edition_id: &str, locator: Value, percent: f64) {
    let reply = lib
        .server
        .post(
            "/api/sync/push",
            Some(&lib.token),
            json!({ "progress": [{
                "edition_id": edition_id,
                "locator": locator,
                "percent": percent,
                // A moment later than anything the server has just stored.
                "updated_at": now_ms() + 2000,
            }] }),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    assert_eq!(reply.json()["progress"][0]["status"], "applied");
}

#[tokio::test]
async fn off_unless_enabled() {
    let server = TestServer::new().await;
    server.setup_admin().await;
    let reply = ko(&server, Method::GET, "/kosync/users/auth", ADMIN, None).await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["kosync"], false);
}

#[tokio::test]
async fn koreader_signs_in_with_a_books_account() {
    let server = TestServer::with_config(|c| c.kosync_enabled = true).await;
    let token = server.setup_admin().await;
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["kosync"], true);
    let health = ko(&server, Method::GET, "/kosync/healthcheck", None, None).await;
    assert_eq!(health.json(), json!({ "state": "OK" }));

    let ok = ko(&server, Method::GET, "/kosync/users/auth", ADMIN, None).await;
    assert_eq!(ok.status, StatusCode::OK);
    assert_eq!(ok.json(), json!({ "authorized": "OK" }));

    for account in [
        None,
        Some(("admin", "wrong")),
        Some(("nobody", "correct horse")),
    ] {
        let reply = ko(&server, Method::GET, "/kosync/users/auth", account, None).await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert_eq!(reply.json()["code"], 2001);
    }
    // The password itself is not the key.
    let reply = server
        .send(
            Request::builder()
                .uri("/kosync/users/auth")
                .header("x-auth-user", "admin")
                .header("x-auth-key", "correct horse")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);

    // Accounts are not made from the e-reader.
    let reply = ko(
        &server,
        Method::POST,
        "/kosync/users/create",
        None,
        Some(json!({ "username": "new", "password": kosync_key("some password") })),
    )
    .await;
    assert_eq!(reply.status, StatusCode::PAYMENT_REQUIRED);
    assert_eq!(reply.json()["code"], 2005);

    // A changed password changes the key at once.
    let reply = server
        .call(
            Method::PUT,
            "/api/me/password",
            Some(&token),
            Some(json!({ "current_password": "correct horse", "new_password": "battery staple" })),
        )
        .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT, "{:?}", reply.bytes);
    let old = ko(&server, Method::GET, "/kosync/users/auth", ADMIN, None).await;
    assert_eq!(old.status, StatusCode::UNAUTHORIZED);
    let new = Some(("admin", "battery staple"));
    let reply = ko(&server, Method::GET, "/kosync/users/auth", new, None).await;
    assert_eq!(reply.status, StatusCode::OK);
}

#[tokio::test]
async fn an_account_from_before_gets_its_key_at_the_next_sign_in() {
    let server = TestServer::with_config(|c| c.kosync_enabled = true).await;
    server.setup_admin().await;
    // As if the account was made while the feature was off.
    sqlx::query("UPDATE user SET kosync_key_hash = NULL")
        .execute(&server.state.db)
        .await
        .unwrap();
    server.state.password_memory.lock().unwrap().clear();
    let reply = ko(&server, Method::GET, "/kosync/users/auth", ADMIN, None).await;
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
    server.login("admin", "correct horse", "Browser").await;
    let reply = ko(&server, Method::GET, "/kosync/users/auth", ADMIN, None).await;
    assert_eq!(reply.status, StatusCode::OK);
}

#[tokio::test]
async fn koreader_devices_sync_books_the_library_does_not_hold() {
    let lib = library().await;
    let document = "0b229176d4e8db7f6d2b5a4952368d7a";
    assert_eq!(get(&lib, document).await, json!({}));

    let stored = put(
        &lib,
        document,
        "/body/DocFragment[20]/body/p[22]/img.0",
        0.32,
    )
    .await;
    assert_eq!(stored.status, StatusCode::OK);
    assert_eq!(stored.json()["document"], document);
    assert!(stored.json()["timestamp"].as_i64().unwrap() > 1_700_000_000);

    let back = get(&lib, document).await;
    assert_eq!(back["document"], document);
    assert_eq!(back["progress"], "/body/DocFragment[20]/body/p[22]/img.0");
    assert_eq!(back["percentage"], 0.32);
    assert_eq!(back["device"], "Kobo Libra");
    assert_eq!(back["device_id"], "0123ABCD");
    assert_eq!(back["timestamp"], stored.json()["timestamp"]);

    // Each account has its own places.
    lib.server
        .post(
            "/api/users",
            Some(&lib.token),
            json!({ "username": "reader", "password": "another password" }),
        )
        .await;
    let other = ko(
        &lib.server,
        Method::GET,
        &format!("/kosync/syncs/progress/{document}"),
        Some(("reader", "another password")),
        None,
    )
    .await;
    assert_eq!(other.status, StatusCode::OK);
    assert_eq!(other.json(), json!({}));

    // What is refused, in KOReader's own terms.
    let missing = ko(
        &lib.server,
        Method::PUT,
        "/kosync/syncs/progress",
        ADMIN,
        Some(json!({ "progress": "1", "percentage": 0.1, "device": "x" })),
    )
    .await;
    assert_eq!(missing.status, StatusCode::FORBIDDEN);
    assert_eq!(missing.json()["code"], 2004);
    let odd = put(&lib, "../../etc", "1", 0.1).await;
    assert_eq!(odd.json()["code"], 2004);
    let no_place = ko(
        &lib.server,
        Method::PUT,
        "/kosync/syncs/progress",
        ADMIN,
        Some(json!({ "document": document, "device": "x" })),
    )
    .await;
    assert_eq!(no_place.json()["code"], 2003);
    let nobody = ko(
        &lib.server,
        Method::PUT,
        "/kosync/syncs/progress",
        None,
        Some(json!({ "document": document, "progress": "1", "percentage": 0.1, "device": "x" })),
    )
    .await;
    assert_eq!(nobody.status, StatusCode::UNAUTHORIZED);
    // Nothing was carried anywhere: the library does not hold that book.
    assert!(books_progress(&lib, &lib.epub_id).await.is_none());
}

#[tokio::test]
async fn a_place_in_an_epub_travels_both_ways() {
    let lib = library().await;

    // KOReader is at the third paragraph of the second chapter.
    let reply = put(
        &lib,
        &lib.epub_document,
        "/body/DocFragment[2]/body/p[3]/text().0",
        0.74,
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK);
    let seen = books_progress(&lib, &lib.epub_id)
        .await
        .expect("a position");
    assert_eq!(seen["locator"]["href"], "OEBPS/text/two%20more.xhtml");
    assert_eq!(seen["locator"]["locations"]["progression"], 0.5);
    // Two chapters of one position each: half way through the second.
    assert_eq!(seen["locator"]["locations"]["position"], 2);
    assert_eq!(seen["locator"]["locations"]["totalProgression"], 0.75);
    assert_eq!(seen["percent"], 0.75);
    assert_eq!(seen["finished"], false);
    // The KOReader devices appear as one device of the account.
    let devices = lib.server.get("/api/devices", &lib.token).await.json();
    let names: Vec<&str> = devices
        .as_array()
        .unwrap()
        .iter()
        .filter(|d| d["platform"] == "koreader")
        .map(|d| d["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["KOReader"]);

    // Nothing newer has happened in an app: KOReader gets its own record.
    let back = get(&lib, &lib.epub_document).await;
    assert_eq!(back["device"], "Kobo Libra");
    assert_eq!(back["progress"], "/body/DocFragment[2]/body/p[3]/text().0");

    // Then the book is read in an app, to 30% of the first chapter.
    push_from_app(
        &lib,
        &lib.epub_id,
        json!({
            "href": "OEBPS/text/one.xhtml",
            "type": "application/xhtml+xml",
            "locations": { "progression": 0.3, "totalProgression": 0.15 },
        }),
        0.15,
    )
    .await;
    let back = get(&lib, &lib.epub_document).await;
    assert_eq!(back["device"], "Books");
    assert_eq!(back["document"], lib.epub_document);
    assert_eq!(back["percentage"], 0.15);
    assert_eq!(back["progress"], "/body/DocFragment[1]/body/p[2]/text().0");
    assert!(back["timestamp"].as_i64().unwrap() > 1_700_000_000);

    // KOReader moves on; its own record is the newest again.
    tokio::time::sleep(std::time::Duration::from_millis(2100)).await;
    put(
        &lib,
        &lib.epub_document,
        "/body/DocFragment[2]/body/p[4]",
        0.9,
    )
    .await;
    let back = get(&lib, &lib.epub_document).await;
    assert_eq!(back["device"], "Kobo Libra");
    let seen = books_progress(&lib, &lib.epub_id).await.unwrap();
    assert_eq!(seen["locator"]["locations"]["progression"], 0.75);
}

#[tokio::test]
async fn a_place_that_cannot_be_followed_falls_back_to_the_fraction() {
    let lib = library().await;
    // A fragment the book does not have: placed by the fraction alone.
    put(
        &lib,
        &lib.epub_document,
        "/body/DocFragment[9]/body/p",
        0.25,
    )
    .await;
    let seen = books_progress(&lib, &lib.epub_id).await.unwrap();
    assert_eq!(seen["locator"]["href"], "OEBPS/text/one.xhtml");
    assert_eq!(seen["locator"]["locations"]["progression"], 0.5);
    assert_eq!(seen["percent"], 0.25);
}

#[tokio::test]
async fn a_page_of_a_pdf_travels_both_ways() {
    let lib = library().await;
    let reply = put(&lib, &lib.pdf_document, "3", 0.6).await;
    assert_eq!(reply.status, StatusCode::OK);
    let seen = books_progress(&lib, &lib.pdf_id).await.expect("a position");
    assert_eq!(seen["locator"]["href"], "publication.pdf");
    assert_eq!(seen["locator"]["locations"]["position"], 3);
    assert_eq!(seen["locator"]["locations"]["fragments"][0], "page=3");
    assert_eq!(seen["percent"], 0.6);

    push_from_app(
        &lib,
        &lib.pdf_id,
        json!({
            "href": "publication.pdf",
            "type": "application/pdf",
            "locations": { "fragments": ["page=5"], "totalProgression": 0.9 },
        }),
        0.9,
    )
    .await;
    let back = get(&lib, &lib.pdf_document).await;
    assert_eq!(back["device"], "Books");
    assert_eq!(back["progress"], "5");
    assert_eq!(back["percentage"], 0.9);
}

fn name_digest(name: &str) -> String {
    use md5::Digest;
    hex::encode(md5::Md5::digest(name.as_bytes()).as_slice())
}

#[tokio::test]
async fn books_are_also_known_by_their_file_names() {
    let lib = library().await;
    // "Document matching method: Filename" names a book by its file's name:
    // the name in the library...
    let reply = put(&lib, &name_digest("Loose Paper.pdf"), "2", 0.4).await;
    assert_eq!(reply.status, StatusCode::OK);
    let seen = books_progress(&lib, &lib.pdf_id).await.expect("a position");
    assert_eq!(seen["locator"]["locations"]["position"], 2);
    // ...or the one KOReader gives a download from a catalogue.
    let reply = put(
        &lib,
        &name_digest("Wendy Walker - A Long Walk.epub"),
        "/body/DocFragment[2]/body/p[1]/text().0",
        0.5,
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK);
    let seen = books_progress(&lib, &lib.epub_id)
        .await
        .expect("a position");
    assert_eq!(seen["percent"], 0.5);
    // What the Earmark apps did since comes back under that name too.
    push_from_app(
        &lib,
        &lib.pdf_id,
        json!({
            "href": "publication.pdf",
            "type": "application/pdf",
            "locations": { "fragments": ["page=5"], "totalProgression": 0.9 },
        }),
        0.9,
    )
    .await;
    let back = get(&lib, &name_digest("Loose Paper.pdf")).await;
    assert_eq!(back["device"], "Books");
    assert_eq!(back["progress"], "5");

    // Two files of one name: KOReader's place is kept, but it is nobody's.
    let twin = lib.server.library().join("Other Shelf/Loose Paper.pdf");
    fs::create_dir_all(twin.parent().unwrap()).unwrap();
    let mut bytes = fs::read(lib.server.library().join("Loose Paper.pdf")).unwrap();
    bytes.extend_from_slice(b"\n% another edition\n");
    fs::write(&twin, bytes).unwrap();
    lib.server.scan().await;
    let reply = put(&lib, &name_digest("Loose Paper.pdf"), "1", 0.1).await;
    assert_eq!(reply.status, StatusCode::OK);
    let seen = books_progress(&lib, &lib.pdf_id).await.expect("a position");
    assert_eq!(seen["locator"]["locations"]["fragments"][0], "page=5");
    let back = get(&lib, &name_digest("Loose Paper.pdf")).await;
    assert_eq!(back["progress"], "1");
}

#[tokio::test]
async fn a_changed_file_gets_a_new_name() {
    let lib = library().await;
    let pdf = lib.server.library().join("Loose Paper.pdf");
    let mut bytes = fs::read(&pdf).unwrap();
    bytes.extend_from_slice(b"\n% a note added by a reading app\n");
    bytes[20] ^= 1;
    fs::write(&pdf, bytes).unwrap();
    lib.server.scan().await;
    let (now,): (Option<String>,) =
        sqlx::query_as("SELECT kosync_digest FROM edition WHERE kind = 'pdf'")
            .fetch_one(&lib.server.state.db)
            .await
            .unwrap();
    assert_eq!(now, Some(document_digest(&pdf).unwrap()));
    assert_ne!(now, Some(lib.pdf_document.clone()));
}

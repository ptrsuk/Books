mod common;

use axum::http::StatusCode;
use base64::Engine;
use books_server::now_ms;
use common::{fill_library, TestServer};
use serde_json::{json, Value};

const A: &str = "00000000-0000-4000-8000-00000000000a";
const B: &str = "00000000-0000-4000-8000-00000000000b";
const C: &str = "00000000-0000-4000-8000-00000000000c";
const D: &str = "00000000-0000-4000-8000-00000000000d";
const GONE: &str = "00000000-0000-4000-8000-00000000000e";

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn pdf_mark(id: &str, edition: &str, kind: &str, page: i64, top: f64, t: i64) -> Value {
    json!({
        "id": id, "edition_id": edition, "kind": kind,
        "locator": {
            "href": "publication.pdf",
            "locations": { "fragments": [format!("page={page}")], "position": page },
            "text": { "highlight": format!("words on page {page}") },
            "rects": [[0.1, top, 0.6, 0.02]],
            "style": "underline",
        },
        "text": if kind == "note" { Some("my thought\nsecond line") } else { None },
        "color": "green",
        "created_at": t, "updated_at": t,
    })
}

#[tokio::test]
async fn a_book_lists_and_exports_its_notes_in_reading_order() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let works = server
        .get("/api/works?q=test%20audiobook", &token)
        .await
        .json();
    let edition = works["works"][0]["editions"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let t = now_ms();
    let png = [b"\x89PNG\r\n\x1a\n".as_slice(), b"rest of a picture"].concat();

    let pushed = server
        .post(
            "/api/sync/push",
            Some(&token),
            json!({
                "annotations": [
                    pdf_mark(C, &edition, "highlight", 7, 0.2, t),
                    pdf_mark(A, &edition, "note", 2, 0.9, t + 1),
                    pdf_mark(B, &edition, "highlight", 2, 0.1, t + 2),
                    { "id": D, "edition_id": edition, "kind": "bookmark",
                      "locator": { "locations": { "fragments": ["page=5"] } },
                      "created_at": t, "updated_at": t },
                    { "id": GONE, "edition_id": edition, "kind": "highlight",
                      "locator": {}, "created_at": t, "updated_at": t, "deleted": true },
                ],
                "ink": [
                    { "edition_id": edition, "page": 3, "data": b64(b"strokes"),
                      "preview": b64(&png), "updated_at": t },
                    { "edition_id": edition, "page": 4, "data": b64(b"strokes"),
                      "preview": b64(b"not a picture"), "updated_at": t },
                    { "edition_id": edition, "page": 9, "data": b64(b"strokes"), "updated_at": t },
                ],
            }),
        )
        .await
        .json();
    assert_eq!(pushed["ink"][0]["status"], "applied");
    assert_eq!(pushed["ink"][0]["current"]["preview_size"], png.len());
    assert_eq!(pushed["ink"][1]["reason"], "preview_not_png");
    assert_eq!(pushed["ink"][2]["current"]["preview_size"], 0);

    let notes = server
        .get(&format!("/api/editions/{edition}/annotations"), &token)
        .await
        .json();
    let ids: Vec<&str> = notes["annotations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [B, A, D, C]);
    // The locator comes back untouched, extra fields included.
    assert_eq!(notes["annotations"][0]["locator"]["style"], "underline");
    assert_eq!(notes["ink"].as_array().unwrap().len(), 2);
    assert_eq!(notes["ink"][0]["page"], 3);

    let preview = server
        .get(&format!("/api/editions/{edition}/ink/3/preview"), &token)
        .await;
    assert_eq!(preview.status, StatusCode::OK);
    assert_eq!(preview.headers["content-type"], "image/png");
    assert_eq!(preview.bytes, png);
    let none = server
        .get(&format!("/api/editions/{edition}/ink/9/preview"), &token)
        .await;
    assert_eq!(none.status, StatusCode::NOT_FOUND);

    let export = server
        .get(
            &format!("/api/editions/{edition}/annotations/export"),
            &token,
        )
        .await;
    assert_eq!(export.status, StatusCode::OK);
    assert!(export.headers["content-type"]
        .to_str()
        .unwrap()
        .starts_with("text/markdown"));
    let md = String::from_utf8(export.bytes).unwrap();
    assert!(md.starts_with("# The Test Audiobook\n"), "{md}");
    let at = |needle: &str| {
        md.find(needle)
            .unwrap_or_else(|| panic!("{needle} missing in {md}"))
    };
    assert!(at("> words on page 2") < at("my thought\nsecond line"));
    assert!(at("my thought") < at("> words on page 7"));
    assert!(at("*Page 7*") < at("## Bookmarks"));
    assert!(at("- Page 5") < at("On pages 4, 10."));

    let summary = server.get("/api/annotations/summary", &token).await.json();
    assert_eq!(
        summary,
        json!([{ "edition_id": edition, "highlights": 2, "notes": 1, "bookmarks": 1,
                 "ink_pages": 2, "updated_at": t + 2 }])
    );

    // Another user sees none of it.
    let added = server
        .post(
            "/api/users",
            Some(&token),
            json!({ "username": "other", "password": "another long one" }),
        )
        .await;
    assert_eq!(added.status, StatusCode::CREATED);
    let other = server.login("other", "another long one", "Phone").await;
    let theirs = server
        .get(&format!("/api/editions/{edition}/annotations"), &other)
        .await
        .json();
    assert_eq!(theirs, json!({ "annotations": [], "ink": [] }));
    assert_eq!(
        server.get("/api/annotations/summary", &other).await.json(),
        json!([])
    );
    let missing = server.get("/api/editions/nope/annotations", &token).await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
}

//! The words of scanned PDFs: handed out to a worker, stored, and read back.

mod common;

use axum::http::{Method, StatusCode};
use common::{copy_fixture, TestServer};
use serde_json::{json, Value};

/// A library with one PDF, and its edition's id.
async fn fixture() -> (TestServer, String, String) {
    let s = TestServer::new().await;
    let admin = s.setup_admin().await;
    copy_fixture("paper.pdf", &s.library().join("Paper.pdf"));
    s.scan().await;
    let works = s.get("/api/works", &admin).await.json();
    let id = works["works"][0]["editions"][0]["id"].as_str().unwrap();
    let id = id.to_string();
    (s, admin, id)
}

#[tokio::test]
async fn a_scan_is_read_once_and_served() {
    let (s, admin, id) = fixture().await;
    let claim = || s.post("/api/scans/claim", Some(&admin), json!({ "worker": "nas" }));
    let taken = claim().await;
    assert_eq!(taken.status, StatusCode::OK);
    assert_eq!(taken.json()["edition_id"], id);
    assert_eq!(claim().await.status, StatusCode::NO_CONTENT);

    let words = format!("/api/editions/{id}/scan");
    assert_eq!(s.get(&words, &admin).await.status, StatusCode::NOT_FOUND);
    let path = format!("/api/scans/{id}");
    let store = |body: Value| s.call(Method::PUT, &path, Some(&admin), Some(body));
    let pages = json!([{ "page": 2, "lines": [["Call me Ishmael.", 0.1, 0.2, 0.5, 0.02]] }]);
    let outside = json!([{ "page": 2, "lines": [["Off the page", 0.1, 1.2, 0.5, 0.02]] }]);
    assert_eq!(
        store(json!({ "pages": outside })).await.status,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        store(json!({ "pages": pages })).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(s.get(&words, &admin).await.json()["pages"], pages);
    assert_eq!(claim().await.status, StatusCode::NO_CONTENT);

    // A different file in its place is looked at anew.
    sqlx::query("UPDATE edition SET file_hash = 'other' WHERE id = ?")
        .bind(&id)
        .execute(&s.state.db)
        .await
        .unwrap();
    assert_eq!(s.get(&words, &admin).await.status, StatusCode::NOT_FOUND);
    assert_eq!(claim().await.status, StatusCode::OK);
    // It has words of its own: nothing to serve, and nothing left to do.
    assert_eq!(
        store(json!({ "pages": null })).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(s.get(&words, &admin).await.status, StatusCode::NOT_FOUND);
    assert_eq!(claim().await.status, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn a_book_given_up_for_want_of_words_is_tried_again() {
    let (s, admin, _) = fixture().await;
    copy_fixture("paper.pdf", &s.library().join("Sam Scan/The Scan/scan.pdf"));
    copy_fixture("book.m4b", &s.library().join("Sam Scan/The Scan/scan.m4b"));
    s.scan().await;
    // The scan and its audiobook, whatever their titles were made of.
    let pair: (String, String) = sqlx::query_as(
        "SELECT e.id, a.id FROM edition e, edition a
         WHERE e.path LIKE '%scan.pdf' AND a.path LIKE '%scan.m4b'",
    )
    .fetch_one(&s.state.db)
    .await
    .unwrap();
    let job = s
        .post(
            "/api/alignments/jobs",
            Some(&admin),
            json!({ "ebook_edition_id": pair.0, "audio_edition_id": pair.1 }),
        )
        .await;
    assert_eq!(job.status, StatusCode::CREATED);
    let claimed = s
        .post(
            "/api/alignments/jobs/claim",
            Some(&admin),
            json!({ "pdf": true }),
        )
        .await
        .json();
    let job = claimed["id"].as_str().unwrap();
    s.post(
        &format!("/api/alignments/jobs/{job}/finish"),
        Some(&admin),
        json!({ "error": "this PDF holds pictures of its pages and no text" }),
    )
    .await;
    s.call(
        Method::PUT,
        &format!("/api/scans/{}", pair.0),
        Some(&admin),
        Some(json!({ "pages": [] })),
    )
    .await;
    let left = s.get("/api/alignments/jobs", &admin).await.json();
    assert_eq!(left["jobs"], json!([]));
}

#[tokio::test]
async fn only_a_worker_may_store_words() {
    let (s, admin, id) = fixture().await;
    s.post(
        "/api/users",
        Some(&admin),
        json!({ "username": "reader", "password": "another long one" }),
    )
    .await;
    let reader = s.login("reader", "another long one", "Phone").await;
    let claim = s.post("/api/scans/claim", Some(&reader), json!({})).await;
    assert_eq!(claim.status, StatusCode::FORBIDDEN);
    let store = s
        .call(
            Method::PUT,
            &format!("/api/scans/{id}"),
            Some(&reader),
            Some(json!({ "pages": null })),
        )
        .await;
    assert_eq!(store.status, StatusCode::FORBIDDEN);
}

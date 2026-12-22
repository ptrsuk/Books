mod common;

use axum::http::{Method, StatusCode};
use common::{copy_fixture, fill_library, write_epub, TestServer};
use serde_json::{json, Value};

struct Fixture {
    server: TestServer,
    admin: String,
    reader: String,
    epub: String,
    audio: String,
}

async fn fixture() -> Fixture {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let list = server
        .get("/api/works?q=test%20audiobook", &admin)
        .await
        .json();
    let editions = list["works"][0]["editions"].as_array().unwrap().clone();
    let id = |kind: &str| {
        editions.iter().find(|e| e["kind"] == kind).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let added = server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "reader", "password": "another long one" }),
        )
        .await;
    assert_eq!(added.status, StatusCode::CREATED);
    let reader = server.login("reader", "another long one", "Phone").await;
    Fixture {
        admin,
        reader,
        epub: id("epub"),
        audio: id("audio"),
        server,
    }
}

fn the_map() -> Value {
    json!({
        "version": 1,
        "resources": [
            { "href": "OEBPS/chapter1.xhtml", "chars": 1000 },
            { "href": "OEBPS/chapter2.xhtml", "chars": 2000 },
        ],
        "points": [[0, 0, 12000], [0, 500, 40000], [1, 0, 90000], [1, 1000, 150000]],
        "stats": {},
    })
}

#[tokio::test]
async fn a_worker_takes_a_job_through_to_a_stored_map() {
    let f = fixture().await;
    let s = &f.server;

    // Only administrators queue work, and only for an EPUB with an audiobook.
    let pair = json!({ "ebook_edition_id": f.epub, "audio_edition_id": f.audio });
    let refused = s
        .post("/api/alignments/jobs", Some(&f.reader), pair.clone())
        .await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN);
    let swapped = json!({ "ebook_edition_id": f.audio, "audio_edition_id": f.epub });
    let bad = s
        .post("/api/alignments/jobs", Some(&f.admin), swapped)
        .await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);

    // "Everything that is missing" finds the pair; asking again adds nothing.
    let queued = s
        .post(
            "/api/alignments/jobs",
            Some(&f.admin),
            json!({ "missing": true }),
        )
        .await;
    assert_eq!(queued.status, StatusCode::CREATED, "{:?}", queued.json());
    let jobs = queued.json()["jobs"].as_array().unwrap().clone();
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0]["status"], "queued");
    assert_eq!(jobs[0]["ebook_edition_id"], f.epub);
    let id = jobs[0]["id"].as_str().unwrap().to_string();
    let again = s.post("/api/alignments/jobs", Some(&f.admin), pair).await;
    assert_eq!(again.json()["jobs"][0]["id"], id);

    // The worker claims it; a second worker finds nothing.
    let claimed = s
        .post(
            "/api/alignments/jobs/claim",
            Some(&f.admin),
            json!({ "worker": "nas" }),
        )
        .await;
    assert_eq!(claimed.status, StatusCode::OK, "{:?}", claimed.bytes);
    assert_eq!(claimed.json()["id"], id);
    assert_eq!(claimed.json()["status"], "running");
    assert_eq!(claimed.json()["worker"], "nas");
    let none = s
        .post("/api/alignments/jobs/claim", Some(&f.admin), json!({}))
        .await;
    assert_eq!(none.status, StatusCode::NO_CONTENT);

    let progress = s
        .post(
            &format!("/api/alignments/jobs/{id}/progress"),
            Some(&f.admin),
            json!({ "progress": 0.4, "message": "listening" }),
        )
        .await;
    assert_eq!(progress.status, StatusCode::NO_CONTENT);
    let seen = s
        .get(&format!("/api/alignments/jobs/{id}"), &f.admin)
        .await
        .json();
    assert_eq!(seen["progress"], 0.4);
    assert_eq!(seen["message"], "listening");

    let stored = s
        .call(
            Method::PUT,
            &format!("/api/alignments/{}/{}", f.epub, f.audio),
            Some(&f.admin),
            Some(json!({ "format": "books-align-1", "map": the_map() })),
        )
        .await;
    assert_eq!(stored.status, StatusCode::NO_CONTENT);
    let finished = s
        .post(
            &format!("/api/alignments/jobs/{id}/finish"),
            Some(&f.admin),
            json!({ "message": "4 sentences placed" }),
        )
        .await;
    assert_eq!(finished.status, StatusCode::NO_CONTENT);
    let list = s.get("/api/alignments/jobs", &f.admin).await.json();
    assert_eq!(list["jobs"][0]["status"], "done");
    assert_eq!(list["jobs"][0]["progress"], 1.0);
    // Finished jobs take no more reports, and nothing is missing any more.
    let late = s
        .post(
            &format!("/api/alignments/jobs/{id}/progress"),
            Some(&f.admin),
            json!({ "progress": 0.9 }),
        )
        .await;
    assert_eq!(late.status, StatusCode::CONFLICT);
    let nothing = s
        .post(
            "/api/alignments/jobs",
            Some(&f.admin),
            json!({ "missing": true }),
        )
        .await;
    assert_eq!(nothing.json()["jobs"], json!([]));

    // Any signed-in reader can now jump between the two.
    let base = format!("/api/alignments/{}/{}/position", f.epub, f.audio);
    let reading = s
        .get(&format!("{base}?audio_ms=100000"), &f.reader)
        .await
        .json();
    assert_eq!(
        reading,
        json!({ "matched": true, "href": "OEBPS/chapter2.xhtml", "progression": 0.0,
                "audio_ms": 90000, "distance": 10000, "distance_unit": "ms",
                "confident": true })
    );
    let listening = s
        .get(
            &format!("{base}?href=OEBPS%2Fchapter1.xhtml&progression=0.75"),
            &f.reader,
        )
        .await
        .json();
    assert_eq!(listening["audio_ms"], 40000);
    assert_eq!(listening["distance"], 250);
    assert_eq!(listening["distance_unit"], "chars");
    assert_eq!(listening["confident"], true);
    let before = s.get(&format!("{base}?audio_ms=5"), &f.reader).await.json();
    assert_eq!(before, json!({ "matched": false, "confident": false }));
    let unknown = s
        .get(
            &format!("{base}?href=nope.xhtml&progression=0.5"),
            &f.reader,
        )
        .await;
    assert_eq!(unknown.status, StatusCode::BAD_REQUEST);
    assert_eq!(
        s.get(&base, &f.reader).await.status,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn failed_removed_and_abandoned_jobs() {
    let f = fixture().await;
    let s = &f.server;
    let pair = json!({ "ebook_edition_id": f.epub, "audio_edition_id": f.audio });
    let claim = || s.post("/api/alignments/jobs/claim", Some(&f.admin), json!({}));

    // A failure is recorded with its reason, and the pair can be queued again.
    s.post("/api/alignments/jobs", Some(&f.admin), pair.clone())
        .await;
    let id = claim().await.json()["id"].as_str().unwrap().to_string();
    let failed = s
        .post(
            &format!("/api/alignments/jobs/{id}/finish"),
            Some(&f.admin),
            json!({ "error": "this is not the same book" }),
        )
        .await;
    assert_eq!(failed.status, StatusCode::NO_CONTENT);
    let job = s
        .get(&format!("/api/alignments/jobs/{id}"), &f.admin)
        .await
        .json();
    assert_eq!(job["status"], "failed");
    assert_eq!(job["message"], "this is not the same book");

    // A removed job tells its worker to stop.
    let second = s
        .post("/api/alignments/jobs", Some(&f.admin), pair.clone())
        .await
        .json()["jobs"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(second, id);
    assert_eq!(claim().await.json()["id"], second);
    let removed = s
        .call(
            Method::DELETE,
            &format!("/api/alignments/jobs/{second}"),
            Some(&f.admin),
            None,
        )
        .await;
    assert_eq!(removed.status, StatusCode::NO_CONTENT);
    let report = s
        .post(
            &format!("/api/alignments/jobs/{second}/progress"),
            Some(&f.admin),
            json!({ "progress": 0.5 }),
        )
        .await;
    assert_eq!(report.status, StatusCode::CONFLICT);

    // A job whose worker went silent is handed out again.
    s.post("/api/alignments/jobs", Some(&f.admin), pair).await;
    let third = claim().await.json()["id"].as_str().unwrap().to_string();
    assert_eq!(claim().await.status, StatusCode::NO_CONTENT);
    sqlx::query("UPDATE align_job SET heartbeat_at = heartbeat_at - 3600000 WHERE id = ?")
        .bind(&third)
        .execute(&s.state.db)
        .await
        .unwrap();
    assert_eq!(claim().await.json()["id"], third);

    // A map in a layout the server does not know can be stored but not queried.
    let stored = s
        .call(
            Method::PUT,
            &format!("/api/alignments/{}/{}", f.epub, f.audio),
            Some(&f.admin),
            Some(json!({ "format": "something-else", "map": { "x": 1 } })),
        )
        .await;
    assert_eq!(stored.status, StatusCode::NO_CONTENT);
    let query = s
        .get(
            &format!("/api/alignments/{}/{}/position?audio_ms=1", f.epub, f.audio),
            &f.reader,
        )
        .await;
    assert_eq!(query.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn an_aligner_finds_its_own_work_and_respects_a_no() {
    let f = fixture().await;
    let s = &f.server;
    let claim = |auto: bool| {
        s.post(
            "/api/alignments/jobs/claim",
            Some(&f.admin),
            json!({ "worker": "nas", "auto": auto }),
        )
    };
    let seen = |v: Value| v["aligner_seen_at"].clone();
    let before = s.get("/api/alignments/jobs", &f.admin).await.json();
    assert_eq!(seen(before), Value::Null);

    // One that was not told to look for work waits to be asked.
    assert_eq!(claim(false).await.status, StatusCode::NO_CONTENT);
    let after = s.get("/api/alignments/jobs", &f.admin).await.json();
    assert!(seen(after).is_i64());

    let job = claim(true).await.json();
    assert_eq!(job["ebook_edition_id"], json!(f.epub));
    assert_eq!(job["audio_edition_id"], json!(f.audio));
    assert_eq!(job["status"], "running");
    // It is taken: there is nothing else to do.
    assert_eq!(claim(true).await.status, StatusCode::NO_CONTENT);

    // A failure is not tried over and over.
    let finish = format!(
        "/api/alignments/jobs/{}/finish",
        job["id"].as_str().unwrap()
    );
    s.post(&finish, Some(&f.admin), json!({ "error": "another book" }))
        .await;
    assert_eq!(claim(true).await.status, StatusCode::NO_CONTENT);

    // Asked for by name and then cancelled: left alone.
    let pair = json!({ "ebook_edition_id": f.epub, "audio_edition_id": f.audio });
    let queued = s
        .post("/api/alignments/jobs", Some(&f.admin), pair.clone())
        .await
        .json();
    let id = queued["jobs"][0]["id"].as_str().unwrap().to_string();
    s.call(
        Method::DELETE,
        &format!("/api/alignments/jobs/{id}"),
        Some(&f.admin),
        None,
    )
    .await;
    assert_eq!(claim(true).await.status, StatusCode::NO_CONTENT);
    // Asking again lifts that.
    s.post("/api/alignments/jobs", Some(&f.admin), pair).await;
    assert_eq!(claim(true).await.status, StatusCode::OK);
}

#[tokio::test]
async fn a_pdf_is_lined_up_where_there_is_no_epub() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    let folder = server.library().join("Ann Author/Field Talk");
    copy_fixture("paper.pdf", &folder.join("Field Talk.pdf"));
    copy_fixture("book.m4b", &folder.join("Field Talk.m4b"));
    std::fs::write(
        folder.join("metadata.json"),
        r#"{"title": "Field Talk", "authors": ["Ann Author"]}"#,
    )
    .unwrap();
    server.scan().await;
    let works = server.get("/api/works", &admin).await.json();
    let id_of = |kind: &str| {
        works["works"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|w| w["editions"].as_array().unwrap())
            .find(|e| e["kind"] == kind)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let (pdf, audio) = (id_of("pdf"), id_of("audio"));
    let claim = |body: Value| server.post("/api/alignments/jobs/claim", Some(&admin), body);
    let missing = || {
        server.post(
            "/api/alignments/jobs",
            Some(&admin),
            json!({ "missing": true }),
        )
    };

    // A worker from before PDFs could be read is not given one, found or queued.
    let old = claim(json!({ "auto": true })).await;
    assert_eq!(old.status, StatusCode::NO_CONTENT);
    let queued = missing().await.json();
    assert_eq!(queued["jobs"][0]["ebook_edition_id"], json!(pdf));
    let old = claim(json!({ "auto": true })).await;
    assert_eq!(old.status, StatusCode::NO_CONTENT);

    let job = claim(json!({ "auto": true, "pdf": true })).await.json();
    assert_eq!(job["ebook_edition_id"], json!(pdf));
    assert_eq!(job["audio_edition_id"], json!(audio));
    let path = format!("/api/alignments/jobs/{}", job["id"].as_str().unwrap());
    server.call(Method::DELETE, &path, Some(&admin), None).await;

    // With an EPUB of the same title there, that is the one to line up.
    write_epub(&folder.join("Field Talk.epub"), "Field Talk", "Ann Author");
    server.scan().await;
    let jobs = missing().await.json()["jobs"].clone();
    let works = server.get("/api/works", &admin).await.json();
    let together = works["works"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["editions"].as_array().unwrap().len() == 3);
    assert!(together, "{works}");
    assert_eq!(jobs.as_array().unwrap().len(), 1, "{jobs}");
    assert_ne!(jobs[0]["ebook_edition_id"], json!(pdf));
}

#[tokio::test]
async fn a_different_version_is_said_to_be_one_and_not_kept_in_step() {
    let f = fixture().await;
    let s = &f.server;
    let path = format!("/api/alignments/{}/{}", f.epub, f.audio);
    let reader = &f.reader;
    let edition = |id: &str| {
        let url = format!("/api/editions/{id}");
        async move { s.get(&url, reader).await.json() }
    };
    let store = |map: Value| {
        s.call(
            Method::PUT,
            &path,
            Some(&f.admin),
            Some(json!({ "format": "books-align-1", "map": map })),
        )
    };
    let mut loose = the_map();
    loose["loose"] = json!(true);
    assert_eq!(store(loose).await.status, StatusCode::NO_CONTENT);
    for (one, other) in [(&f.epub, &f.audio), (&f.audio, &f.epub)] {
        let said = edition(one).await;
        assert_eq!(said["aligned_with"], json!([]));
        assert_eq!(said["differs_from"], json!([other]));
        let maps = s
            .get(&format!("/api/editions/{one}/alignments"), &f.reader)
            .await;
        assert_eq!(maps.json(), json!([]));
    }
    let place = s
        .get(&format!("{path}/position?audio_ms=100000"), &f.reader)
        .await;
    assert_eq!(place.status, StatusCode::NOT_FOUND);

    // It has been looked at: nothing is missing, and no aligner takes it up again.
    let missing = s
        .post(
            "/api/alignments/jobs",
            Some(&f.admin),
            json!({ "missing": true }),
        )
        .await;
    assert_eq!(missing.json()["jobs"], json!([]));
    let taken = s
        .post(
            "/api/alignments/jobs/claim",
            Some(&f.admin),
            json!({ "auto": true, "pdf": true }),
        )
        .await;
    assert_eq!(taken.status, StatusCode::NO_CONTENT);

    // A map that does follow the book takes its place.
    assert_eq!(store(the_map()).await.status, StatusCode::NO_CONTENT);
    let said = edition(&f.epub).await;
    assert_eq!(said["aligned_with"], json!([f.audio]));
    assert_eq!(said["differs_from"], json!([]));
}

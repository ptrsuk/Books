mod common;

use axum::http::{Method, StatusCode};
use books_server::now_ms;
use common::{fill_library, TestServer};
use futures_util::StreamExt;
use serde_json::{json, Value};

struct Fixture {
    server: TestServer,
    phone: String,
    tablet: String,
    epub: String,
    audio: String,
}

async fn fixture() -> Fixture {
    let server = TestServer::new().await;
    let phone = server.setup_admin().await;
    let tablet = server.login("admin", "correct horse", "Tablet").await;
    fill_library(&server.library());
    server.scan().await;
    let list = server
        .get("/api/works?q=test%20audiobook", &phone)
        .await
        .json();
    let editions = list["works"][0]["editions"].as_array().unwrap().clone();
    let id = |kind: &str| {
        editions.iter().find(|e| e["kind"] == kind).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    Fixture {
        phone,
        tablet,
        epub: id("epub"),
        audio: id("audio"),
        server,
    }
}

fn progress(edition: &str, percent: f64, updated_at: i64) -> Value {
    json!({
        "edition_id": edition,
        "locator": { "href": "OEBPS/chapter1.xhtml", "locations": { "totalProgression": percent } },
        "percent": percent,
        "updated_at": updated_at,
    })
}

async fn push(f: &Fixture, token: &str, body: Value) -> Value {
    let reply = f.server.post("/api/sync/push", Some(token), body).await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    reply.json()
}

async fn pull(f: &Fixture, token: &str, since: i64) -> Value {
    f.server
        .get(&format!("/api/sync/pull?since={since}"), token)
        .await
        .json()
}

#[tokio::test]
async fn progress_follows_you_between_devices() {
    let f = fixture().await;
    let t = now_ms();

    let empty = pull(&f, &f.tablet, 0).await;
    assert_eq!(empty["seq"], 0);
    assert_eq!(empty["progress"], json!([]));
    assert_eq!(empty["library_version"], 1);

    // Read on the phone...
    let pushed = push(
        &f,
        &f.phone,
        json!({ "progress": [progress(&f.epub, 0.25, t)] }),
    )
    .await;
    assert_eq!(pushed["progress"][0]["status"], "applied");
    assert_eq!(pushed["progress"][0]["id"], f.epub.as_str());
    let seq = pushed["seq"].as_i64().unwrap();
    assert!(seq > 0);

    // ...and the tablet opens at the same place.
    let pulled = pull(&f, &f.tablet, 0).await;
    assert_eq!(pulled["seq"], seq);
    assert_eq!(pulled["has_more"], false);
    let row = &pulled["progress"][0];
    assert_eq!(row["edition_id"], f.epub.as_str());
    assert_eq!(row["percent"], 0.25);
    assert_eq!(row["updated_at"], t);
    assert_eq!(row["locator"]["href"], "OEBPS/chapter1.xhtml");
    let me = f.server.get("/api/me", &f.phone).await.json();
    assert_eq!(row["device_id"], me["device_id"]);

    // Nothing new since then.
    let nothing = pull(&f, &f.tablet, seq).await;
    assert_eq!(nothing["progress"], json!([]));
    assert_eq!(nothing["seq"], seq);
}

#[tokio::test]
async fn last_write_wins_and_stale_pushes_get_the_current_row() {
    let f = fixture().await;
    let t = now_ms();
    push(
        &f,
        &f.phone,
        json!({ "progress": [progress(&f.epub, 0.50, t)] }),
    )
    .await;

    // The tablet was offline and pushes an older position: refused, and it
    // is told where the phone got to so it can offer to jump there.
    let stale = push(
        &f,
        &f.tablet,
        json!({ "progress": [progress(&f.epub, 0.10, t - 60_000)] }),
    )
    .await;
    assert_eq!(stale["progress"][0]["status"], "stale");
    assert_eq!(stale["progress"][0]["current"]["percent"], 0.50);

    // Replaying the same push is harmless.
    let replay = push(
        &f,
        &f.phone,
        json!({ "progress": [progress(&f.epub, 0.50, t)] }),
    )
    .await;
    assert_eq!(replay["progress"][0]["status"], "stale");
    assert_eq!(replay["seq"], stale["seq"]);

    // A newer write wins, even if it moves backwards in the book.
    let newer = push(
        &f,
        &f.tablet,
        json!({ "progress": [progress(&f.epub, 0.05, t + 1)] }),
    )
    .await;
    assert_eq!(newer["progress"][0]["status"], "applied");
    let pulled = pull(&f, &f.phone, 0).await;
    assert_eq!(pulled["progress"].as_array().unwrap().len(), 1);
    assert_eq!(pulled["progress"][0]["percent"], 0.05);
}

#[tokio::test]
async fn bad_rows_are_rejected_one_by_one() {
    let f = fixture().await;
    let t = now_ms();
    let out = push(
        &f,
        &f.phone,
        json!({ "progress": [
            progress(&f.epub, 0.3, t + 2 * 86_400_000),
            progress("no-such-edition", 0.3, t),
            progress(&f.epub, 1.5, t),
            { "edition_id": f.epub, "locator": "not an object", "percent": 0.1, "updated_at": t },
            progress(&f.audio, 0.3, t),
        ] }),
    )
    .await;
    let results = out["progress"].as_array().unwrap();
    let summary: Vec<(&str, &str)> = results
        .iter()
        .map(|r| {
            (
                r["status"].as_str().unwrap(),
                r["reason"].as_str().unwrap_or(""),
            )
        })
        .collect();
    assert_eq!(
        summary,
        [
            ("rejected", "clock_too_far_ahead"),
            ("rejected", "unknown_edition"),
            ("rejected", "percent_out_of_range"),
            ("rejected", "locator_not_an_object"),
            ("applied", ""),
        ]
    );
    // Only the good row was stored.
    let pulled = pull(&f, &f.phone, 0).await;
    assert_eq!(pulled["progress"].as_array().unwrap().len(), 1);
    assert_eq!(pulled["progress"][0]["edition_id"], f.audio.as_str());
}

fn note(id: &str, edition: &str, text: &str, updated_at: i64, deleted: bool) -> Value {
    json!({
        "id": id, "edition_id": edition, "kind": "note",
        "locator": { "href": "OEBPS/chapter2.xhtml" },
        "text": text, "color": "yellow",
        "created_at": updated_at, "updated_at": updated_at, "deleted": deleted,
    })
}

#[tokio::test]
async fn annotations_sync_and_deletes_stick() {
    let f = fixture().await;
    let t = now_ms();
    let id = "6f1c2a3e-0b7d-4c1a-9a51-2f0d6f0c9b11";

    let made = push(
        &f,
        &f.phone,
        json!({ "annotations": [note(id, &f.epub, "first", t, false)] }),
    )
    .await;
    assert_eq!(made["annotations"][0]["status"], "applied");
    let edited = push(
        &f,
        &f.tablet,
        json!({ "annotations": [note(id, &f.epub, "edited", t + 10, false)] }),
    )
    .await;
    assert_eq!(edited["annotations"][0]["current"]["text"], "edited");

    // Deleted on the tablet; an old copy from the phone must not bring it back.
    push(
        &f,
        &f.tablet,
        json!({ "annotations": [note(id, &f.epub, "edited", t + 20, true)] }),
    )
    .await;
    let zombie = push(
        &f,
        &f.phone,
        json!({ "annotations": [note(id, &f.epub, "first", t + 5, false)] }),
    )
    .await;
    assert_eq!(zombie["annotations"][0]["status"], "stale");
    assert_eq!(zombie["annotations"][0]["current"]["deleted"], true);

    // Pull returns the row once, in its latest state.
    let pulled = pull(&f, &f.phone, 0).await;
    let rows = pulled["annotations"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["deleted"], true);
    assert_eq!(rows[0]["id"], id);

    let bad = push(
        &f,
        &f.phone,
        json!({ "annotations": [
            note("not-a-uuid", &f.epub, "x", t, false),
            { "id": "7f1c2a3e-0b7d-4c1a-9a51-2f0d6f0c9b11", "edition_id": f.epub, "kind": "doodle",
              "locator": {}, "created_at": t, "updated_at": t },
        ] }),
    )
    .await;
    assert_eq!(bad["annotations"][0]["reason"], "id_not_a_uuid");
    assert_eq!(bad["annotations"][1]["reason"], "unknown_kind");
}

#[tokio::test]
async fn users_never_see_each_others_rows() {
    let f = fixture().await;
    let t = now_ms();
    let created = f
        .server
        .post(
            "/api/users",
            Some(&f.phone),
            json!({ "username": "other", "password": "other password" }),
        )
        .await;
    assert_eq!(created.status, StatusCode::CREATED);
    let other = f
        .server
        .login("other", "other password", "Their phone")
        .await;

    let id = "8f1c2a3e-0b7d-4c1a-9a51-2f0d6f0c9b11";
    push(
        &f,
        &f.phone,
        json!({ "progress": [progress(&f.epub, 0.9, t)], "annotations": [note(id, &f.epub, "mine", t, false)] }),
    )
    .await;

    let theirs = pull(&f, &other, 0).await;
    assert_eq!(theirs["progress"], json!([]));
    assert_eq!(theirs["annotations"], json!([]));
    assert_eq!(theirs["seq"], 0);

    // Each user has their own position in the same book.
    let own = push(
        &f,
        &other,
        json!({ "progress": [progress(&f.epub, 0.1, t - 5000)] }),
    )
    .await;
    assert_eq!(own["progress"][0]["status"], "applied");
    // And cannot overwrite someone else's annotation by reusing its id.
    let hijack = push(
        &f,
        &other,
        json!({ "annotations": [note(id, &f.epub, "theirs", t + 100, false)] }),
    )
    .await;
    assert_eq!(hijack["annotations"][0]["status"], "rejected");
    assert_eq!(hijack["annotations"][0]["reason"], "id_in_use");
    assert!(hijack["annotations"][0].get("current").is_none());
    assert_eq!(
        pull(&f, &f.phone, 0).await["annotations"][0]["text"],
        "mine"
    );
}

#[tokio::test]
async fn pull_pages_through_large_backlogs() {
    let f = fixture().await;
    let t = now_ms();
    let notes: Vec<Value> = (0..25)
        .map(|i| {
            note(
                &format!("00000000-0000-4000-8000-{i:012}"),
                &f.epub,
                &format!("n{i}"),
                t + i,
                false,
            )
        })
        .collect();
    push(&f, &f.phone, json!({ "annotations": notes })).await;
    // Edit one early row so its latest change is at the end of the log.
    push(
        &f,
        &f.phone,
        json!({ "annotations": [note("00000000-0000-4000-8000-000000000003", &f.epub, "edited", t + 500, false)] }),
    )
    .await;

    let mut since = 0;
    let mut seen = Vec::new();
    for _ in 0..10 {
        let page = f
            .server
            .get(&format!("/api/sync/pull?since={since}&limit=10"), &f.tablet)
            .await
            .json();
        let rows = page["annotations"].as_array().unwrap();
        assert!(rows.len() <= 10);
        seen.extend(
            rows.iter()
                .map(|r| (r["id"].as_str().unwrap().to_string(), r["text"].clone())),
        );
        since = page["seq"].as_i64().unwrap();
        if page["has_more"] == false {
            break;
        }
    }
    assert_eq!(seen.len(), 25, "each row exactly once");
    assert_eq!(since, 26);
    assert!(seen.contains(&(
        "00000000-0000-4000-8000-000000000003".into(),
        json!("edited")
    )));
}

#[tokio::test]
async fn oversized_batches_are_refused() {
    let f = fixture().await;
    let t = now_ms();
    let many: Vec<Value> = (0..2001).map(|i| progress(&f.epub, 0.5, t + i)).collect();
    let reply = f
        .server
        .post(
            "/api/sync/push",
            Some(&f.phone),
            json!({ "progress": many }),
        )
        .await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    let empty = f
        .server
        .post("/api/sync/push", Some(&f.phone), json!({}))
        .await;
    assert_eq!(empty.status, StatusCode::OK);
}

#[tokio::test]
async fn websocket_nudges_other_devices() {
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

    let f = fixture().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = f.server.app.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });

    // No token, no socket.
    let refused = tokio_tungstenite::connect_async(format!("ws://{addr}/api/sync/ws")).await;
    assert!(refused.is_err());

    // Header auth (apps) and query auth (browsers) both work.
    let mut request = format!("ws://{addr}/api/sync/ws")
        .into_client_request()
        .unwrap();
    request.headers_mut().insert(
        "Authorization",
        format!("Bearer {}", f.tablet).parse().unwrap(),
    );
    let (mut tablet_ws, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    let (mut browser_ws, _) = tokio_tungstenite::connect_async(format!(
        "ws://{addr}/api/sync/ws?access_token={}",
        f.tablet
    ))
    .await
    .unwrap();

    async fn next_json<S>(ws: &mut S) -> Value
    where
        S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
    {
        let message = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
            .await
            .expect("timed out waiting for a nudge")
            .unwrap()
            .unwrap();
        serde_json::from_str(message.to_text().unwrap()).unwrap()
    }

    let hello = next_json(&mut tablet_ws).await;
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["seq"], 0);
    assert_eq!(next_json(&mut browser_ws).await["type"], "hello");

    let pushed = push(
        &f,
        &f.phone,
        json!({ "progress": [progress(&f.epub, 0.4, now_ms())] }),
    )
    .await;
    let nudge = next_json(&mut tablet_ws).await;
    assert_eq!(nudge["type"], "changes");
    assert_eq!(nudge["seq"], pushed["seq"]);
    let me = f.server.get("/api/me", &f.phone).await.json();
    assert_eq!(nudge["device_id"], me["device_id"]);

    // A library change is announced too.
    common::write_epub(&f.server.library().join("new.epub"), "Brand New", "Someone");
    f.server.scan().await;
    let library = next_json(&mut tablet_ws).await;
    assert_eq!(library["type"], "library");
    assert_eq!(library["library_version"], 2);

    // A stale push changes nothing, so nobody is nudged.
    push(
        &f,
        &f.phone,
        json!({ "progress": [progress(&f.epub, 0.1, 5)] }),
    )
    .await;
    let quiet = tokio::time::timeout(std::time::Duration::from_millis(300), tablet_ws.next()).await;
    assert!(quiet.is_err());

    let _ = f.server.call(Method::GET, "/api/health", None, None).await;
}

fn b64(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn ink(edition: &str, page: i64, bytes: &[u8], updated_at: i64) -> Value {
    use base64::Engine;
    json!({
        "edition_id": edition, "page": page,
        "data": base64::engine::general_purpose::STANDARD.encode(bytes),
        "updated_at": updated_at,
    })
}

#[tokio::test]
async fn ink_syncs_per_page_without_bloating_pulls() {
    let f = fixture().await;
    let t = now_ms();
    let drawing = vec![7u8; 300_000];

    let out = push(
        &f,
        &f.phone,
        json!({ "ink": [ink(&f.epub, 3, &drawing, t), ink(&f.epub, 4, b"second page", t)] }),
    )
    .await;
    assert_eq!(out["ink"][0]["status"], "applied");
    assert_eq!(out["ink"][0]["id"], format!("{}:3", f.epub));
    assert_eq!(out["ink"][0]["current"]["size"], 300_000);
    assert_eq!(out["ink"][0]["current"]["format"], "pencilkit");
    assert!(out["ink"][0]["current"].get("data").is_none());

    // The other device learns which pages have ink, then fetches a drawing.
    let pulled = pull(&f, &f.tablet, 0).await;
    let rows = pulled["ink"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert!(
        pulled.to_string().len() < 2000,
        "pull must not carry drawings"
    );
    let page = f
        .server
        .get(&format!("/api/editions/{}/ink/3", f.epub), &f.tablet)
        .await;
    assert_eq!(page.status, StatusCode::OK);
    assert_eq!(page.headers["x-ink-format"], "pencilkit");
    assert_eq!(page.bytes, drawing);
    // Or several pages in one request; pages without ink are left out.
    let batch = f
        .server
        .get(
            &format!("/api/editions/{}/ink?pages=4,3,7,3", f.epub),
            &f.tablet,
        )
        .await;
    assert_eq!(batch.status, StatusCode::OK);
    let batch = batch.json();
    let got = batch["pages"].as_array().unwrap();
    assert_eq!(got.len(), 2);
    assert_eq!((&got[0]["page"], &got[1]["page"]), (&json!(4), &json!(3)));
    assert_eq!(got[0]["data"], b64(b"second page"));
    assert_eq!(got[1]["data"], b64(&drawing));
    assert_eq!(got[1]["format"], "pencilkit");
    assert_eq!(batch["more"], json!([]));
    for bad in ["", "a,b", "1;2"] {
        let reply = f
            .server
            .get(
                &format!("/api/editions/{}/ink?pages={bad}", f.epub),
                &f.tablet,
            )
            .await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{bad:?}");
    }

    // Last write wins per page; erasing a page is a delete.
    let stale = push(
        &f,
        &f.tablet,
        json!({ "ink": [ink(&f.epub, 3, b"old", t - 1)] }),
    )
    .await;
    assert_eq!(stale["ink"][0]["status"], "stale");
    let erased = push(
        &f,
        &f.tablet,
        json!({ "ink": [{ "edition_id": f.epub, "page": 3, "updated_at": t + 1, "deleted": true }] }),
    )
    .await;
    assert_eq!(erased["ink"][0]["current"]["deleted"], true);
    let gone = f
        .server
        .get(&format!("/api/editions/{}/ink/3", f.epub), &f.phone)
        .await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);
    let other = f
        .server
        .get(&format!("/api/editions/{}/ink/4", f.epub), &f.phone)
        .await;
    assert_eq!(other.bytes, b"second page");

    let bad = push(
        &f,
        &f.phone,
        json!({ "ink": [
            { "edition_id": f.epub, "page": 9, "updated_at": t },
            { "edition_id": f.epub, "page": 9, "data": "%%%", "updated_at": t },
            { "edition_id": f.epub, "page": -1, "data": "", "updated_at": t },
            { "edition_id": "nope", "page": 1, "data": "", "updated_at": t },
        ] }),
    )
    .await;
    let reasons: Vec<&str> = bad["ink"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["reason"].as_str().unwrap())
        .collect();
    assert_eq!(
        reasons,
        [
            "data_missing",
            "data_not_base64",
            "page_out_of_range",
            "unknown_edition"
        ]
    );
}

#[tokio::test]
async fn collections_sync_as_whole_records() {
    let f = fixture().await;
    let t = now_ms();
    let id = "9f1c2a3e-0b7d-4c1a-9a51-2f0d6f0c9b11";
    let shelf = |name: &str, works: Value, at: i64, deleted: bool| {
        json!({ "collections": [{
            "id": id, "name": name, "work_ids": works,
            "created_at": t, "updated_at": at, "deleted": deleted,
        }] })
    };

    let made = push(
        &f,
        &f.phone,
        shelf("  To read ", json!(["w1", "w2"]), t, false),
    )
    .await;
    assert_eq!(made["collections"][0]["status"], "applied");
    assert_eq!(made["collections"][0]["current"]["name"], "To read");

    // Reordering on the tablet replaces the whole membership.
    push(
        &f,
        &f.tablet,
        shelf("To read", json!(["w2", "w1", "w3"]), t + 5, false),
    )
    .await;
    let pulled = pull(&f, &f.phone, 0).await;
    assert_eq!(pulled["collections"].as_array().unwrap().len(), 1);
    assert_eq!(
        pulled["collections"][0]["work_ids"],
        json!(["w2", "w1", "w3"])
    );

    let old = push(&f, &f.phone, shelf("Renamed late", json!([]), t + 1, false)).await;
    assert_eq!(old["collections"][0]["status"], "stale");
    let deleted = push(&f, &f.phone, shelf("To read", json!([]), t + 9, true)).await;
    assert_eq!(deleted["collections"][0]["current"]["deleted"], true);

    let bad = push(&f, &f.phone, json!({ "collections": [
        { "id": "x", "name": "n", "created_at": t, "updated_at": t },
        { "id": "af1c2a3e-0b7d-4c1a-9a51-2f0d6f0c9b11", "name": "  ", "created_at": t, "updated_at": t },
    ] }))
    .await;
    assert_eq!(bad["collections"][0]["reason"], "id_not_a_uuid");
    assert_eq!(bad["collections"][1]["reason"], "name_invalid");
}

/// The same server, started again on its data folder.
async fn restarted(f: Fixture) -> Fixture {
    let config = f.server.state.config.clone();
    let pool = books_server::db::open(&config.db_path()).await.unwrap();
    let state = books_server::AppState::new(config, pool);
    Fixture {
        server: TestServer {
            app: books_server::build_app(state.clone()),
            state,
            dir: f.server.dir,
        },
        ..f
    }
}

#[tokio::test]
async fn after_a_restore_a_device_can_offer_everything_it_holds() {
    let f = fixture().await;
    let t = now_ms() - 600_000;
    let kept = "11111111-0b7d-4c1a-9a51-2f0d6f0c9b11";
    let doomed = "22222222-0b7d-4c1a-9a51-2f0d6f0c9b11";
    let later = "33333333-0b7d-4c1a-9a51-2f0d6f0c9b11";
    let session = |id: &str, at: i64| {
        json!({
            "id": id, "edition_id": f.epub, "kind": "read", "started_at": at,
            "duration_ms": 60_000, "day": books_server::stamp(at, false), "updated_at": at,
        })
    };
    let first_session = "44444444-0b7d-4c1a-9a51-2f0d6f0c9b11";
    let later_session = "55555555-0b7d-4c1a-9a51-2f0d6f0c9b11";

    // Before the backup.
    let before = push(
        &f,
        &f.phone,
        json!({
            "progress": [progress(&f.epub, 0.20, t)],
            "annotations": [note(kept, &f.epub, "first", t, false), note(doomed, &f.epub, "going", t, false)],
            "sessions": [session(first_session, t)],
        }),
    )
    .await;
    assert_eq!(before["sessions"][0]["status"], "applied", "{before}");
    let saved = f.server.dir.path().join("saved.db");
    books_server::backup::snapshot(&f.server.state.db, &saved)
        .await
        .unwrap();

    // After it: reading goes on, a note is edited, one deleted, one added.
    let held = json!({
        "progress": [progress(&f.epub, 0.60, t + 1000)],
        "annotations": [
            note(kept, &f.epub, "edited", t + 1000, false),
            note(doomed, &f.epub, "going", t + 1000, true),
            note(later, &f.epub, "made later", t + 1000, false),
        ],
        "sessions": [session(first_session, t), session(later_session, t + 1000)],
    });
    push(&f, &f.phone, held.clone()).await;
    let known = pull(&f, &f.phone, 0).await;
    let (old_seq, old_history) = (known["seq"].as_i64().unwrap(), known["history"].clone());
    assert!(old_history.as_str().is_some_and(|h| !h.is_empty()));

    // The server is restored from the backup and started again.
    f.server.state.db.close().await;
    let config = f.server.state.config.clone();
    books_server::backup::restore(&config, &saved)
        .await
        .unwrap();
    let f = restarted(f).await;

    // The phone asks from where it was: both signs of a restore are there.
    let woke = pull(&f, &f.phone, old_seq).await;
    assert_ne!(woke["history"], old_history);
    assert!(woke["seq"].as_i64().unwrap() < old_seq);
    // Read from the start, the server holds what the backup held.
    let start = pull(&f, &f.phone, 0).await;
    assert_eq!(start["progress"][0]["percent"], 0.20);
    assert_eq!(start["annotations"].as_array().unwrap().len(), 2);

    // The phone offers everything it holds, deleted rows included.
    let offered = push(&f, &f.phone, held.clone()).await;
    assert_eq!(offered["progress"][0]["status"], "applied");
    for row in offered["annotations"].as_array().unwrap() {
        assert_eq!(row["status"], "applied", "{row}");
    }
    assert_eq!(offered["sessions"][0]["status"], "stale");
    assert_eq!(offered["sessions"][1]["status"], "applied");

    let check = |pulled: &Value| {
        assert_eq!(pulled["progress"].as_array().unwrap().len(), 1);
        assert_eq!(pulled["progress"][0]["percent"], 0.60);
        let notes = pulled["annotations"].as_array().unwrap();
        assert_eq!(notes.len(), 3, "one row each, no doubles: {notes:?}");
        let find = |id: &str| notes.iter().find(|n| n["id"] == id).unwrap();
        assert_eq!(find(kept)["text"], "edited");
        assert_eq!(find(doomed)["deleted"], true, "a delete must stay a delete");
        assert_eq!(find(later)["deleted"], false);
        assert_eq!(pulled["sessions"].as_array().unwrap().len(), 2);
    };
    let after = pull(&f, &f.phone, 0).await;
    check(&after);
    // Numbering went on far past anything a device saw before, so a device
    // that only goes by `seq` still fetches these changes.
    assert!(after["seq"].as_i64().unwrap() > old_seq + 900_000);
    assert_eq!(after["history"], woke["history"]);

    // A second device offering the same rows changes nothing.
    let again = push(&f, &f.tablet, held).await;
    assert_eq!(again["seq"], after["seq"]);
    for kind in ["progress", "annotations", "sessions"] {
        for row in again[kind].as_array().unwrap() {
            assert_eq!(row["status"], "stale", "{kind}: {row}");
        }
    }
    check(&pull(&f, &f.tablet, 0).await);

    // A device that was offline since before the deletion, and still shows
    // the note, cannot bring it back.
    let zombie = push(
        &f,
        &f.tablet,
        json!({ "annotations": [note(doomed, &f.epub, "going", t, false)] }),
    )
    .await;
    assert_eq!(zombie["annotations"][0]["status"], "stale");
}

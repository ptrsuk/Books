mod common;

use axum::http::{Method, StatusCode};
use common::{fill_library, write_epub, TestServer};
use serde_json::{json, Value};

struct Fixture {
    server: TestServer,
    token: String,
    /// "The Test Audiobook": an EPUB and an M4B.
    pair: Value,
    /// "Folder Audiobook".
    folder: Value,
    /// "A Third Book", EPUB only.
    third: Value,
}

async fn fixture() -> Fixture {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    fill_library(&server.library());
    write_epub(
        &server.library().join("Tom Third/A Third Book/book.epub"),
        "A Third Book",
        "Tom Third",
    );
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    let find = |title: &str| {
        list["works"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["title"] == title)
            .unwrap()
            .clone()
    };
    Fixture {
        pair: find("The Test Audiobook"),
        folder: find("Folder Audiobook"),
        third: find("A Third Book"),
        server,
        token,
    }
}

fn edition(work: &Value, kind: &str) -> String {
    work["editions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == kind)
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string()
}

fn id(work: &Value) -> String {
    work["id"].as_str().unwrap().to_string()
}

async fn push(f: &Fixture, body: Value) -> Value {
    let reply = f.server.post("/api/sync/push", Some(&f.token), body).await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    reply.json()
}

fn position(edition: &str, percent: f64, finished: bool, at: i64) -> Value {
    json!({
        "edition_id": edition,
        "locator": { "href": "OEBPS/chapter1.xhtml" },
        "percent": percent,
        "finished": finished,
        "updated_at": at,
    })
}

fn titles(shelf: &Value) -> Vec<&str> {
    shelf["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["work"]["title"].as_str().unwrap())
        .collect()
}

async fn home(f: &Fixture) -> Value {
    let reply = f.server.get("/api/home", &f.token).await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    reply.json()
}

#[tokio::test]
async fn shelves_follow_reading_and_what_was_said() {
    let f = fixture().await;
    let h = home(&f).await;
    assert_eq!(h["continue"]["total"], 0);
    assert_eq!(h["finished"]["total"], 0);
    assert_eq!(h["want"]["total"], 0);
    assert_eq!(h["recently_added"]["total"], 4);
    assert!(h["library_version"].is_i64());

    // Reading one book and listening to another; a third is only wanted.
    push(
        &f,
        json!({
            "progress": [
                position(&edition(&f.pair, "epub"), 0.25, false, 1000),
                position(&edition(&f.pair, "audio"), 0.40, false, 3000),
                position(&edition(&f.folder, "audio"), 0.10, false, 2000),
            ],
            "states": [{ "work_id": id(&f.third), "status": "want", "updated_at": 1500 }],
        }),
    )
    .await;
    let h = home(&f).await;
    // Most recently touched first.
    assert_eq!(
        titles(&h["continue"]),
        ["The Test Audiobook", "Folder Audiobook"]
    );
    let first = &h["continue"]["items"][0];
    assert_eq!(first["status"], "reading");
    assert_eq!(first["at"], 3000);
    // Both positions of the pair, the newest first: that is the one to offer.
    assert_eq!(first["progress"][0]["kind"], "audio");
    assert_eq!(first["progress"][0]["percent"], 0.40);
    assert_eq!(first["progress"][1]["kind"], "epub");
    assert_eq!(first["work"]["editions"].as_array().unwrap().len(), 2);
    assert_eq!(titles(&h["want"]), ["A Third Book"]);

    // The wanted book is opened, the folder audiobook is listened to the
    // end, and the pair is marked finished by hand with a rating.
    push(
        &f,
        json!({
            "progress": [
                position(&edition(&f.third, "epub"), 0.05, false, 4000),
                position(&edition(&f.folder, "audio"), 1.0, true, 5000),
            ],
            "states": [{
                "work_id": id(&f.pair), "status": "finished", "rating": 4.5,
                "finished_at": 5500, "updated_at": 6000,
            }],
        }),
    )
    .await;
    let h = home(&f).await;
    assert_eq!(titles(&h["continue"]), ["A Third Book"]);
    assert_eq!(h["want"]["total"], 0);
    assert_eq!(
        titles(&h["finished"]),
        ["The Test Audiobook", "Folder Audiobook"]
    );
    assert_eq!(h["finished"]["items"][0]["rating"], 4.5);
    assert_eq!(h["finished"]["items"][0]["at"], 5500);
    assert_eq!(h["finished"]["items"][1]["at"], 5000);

    // Opening the finished pair again does not take it off the shelf.
    push(
        &f,
        json!({ "progress": [position(&edition(&f.pair, "epub"), 0.30, false, 7000)] }),
    )
    .await;
    assert_eq!(home(&f).await["finished"]["total"], 2);

    // Giving up on the third book takes it out of "continue".
    push(
        &f,
        json!({ "states": [{ "work_id": id(&f.third), "status": "dropped", "updated_at": 8000 }] }),
    )
    .await;
    let h = home(&f).await;
    assert_eq!(h["continue"]["total"], 0);
    let dropped = f.server.get("/api/shelves/dropped", &f.token).await.json();
    assert_eq!(titles(&dropped), ["A Third Book"]);

    // Shelves by name, a page at a time.
    let page = f
        .server
        .get("/api/shelves/finished?limit=1&offset=1", &f.token)
        .await
        .json();
    assert_eq!(page["total"], 2);
    assert_eq!(titles(&page), ["Folder Audiobook"]);
    let added = f
        .server
        .get("/api/shelves/recently_added?limit=2", &f.token)
        .await
        .json();
    assert_eq!(added["total"], 4);
    assert_eq!(added["items"].as_array().unwrap().len(), 2);
    let unknown = f.server.get("/api/shelves/nope", &f.token).await;
    assert_eq!(unknown.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn states_sync_and_are_checked() {
    let f = fixture().await;
    let work = id(&f.pair);
    let out = push(
        &f,
        json!({ "states": [
            { "work_id": work, "status": "reading", "rating": 3, "updated_at": 1000 },
            { "work_id": id(&f.folder), "status": "loved", "updated_at": 1000 },
            { "work_id": id(&f.folder), "rating": 5.5, "updated_at": 1000 },
            { "work_id": id(&f.folder), "rating": 3.3, "updated_at": 1000 },
            { "work_id": "nope", "status": "want", "updated_at": 1000 },
        ] }),
    )
    .await;
    let results = out["states"].as_array().unwrap();
    assert_eq!(results[0]["status"], "applied");
    assert_eq!(results[0]["id"], work);
    assert_eq!(results[0]["current"]["rating"], 3.0);
    let reasons: Vec<&str> = results[1..]
        .iter()
        .map(|r| r["reason"].as_str().unwrap())
        .collect();
    assert_eq!(
        reasons,
        [
            "unknown_status",
            "rating_invalid",
            "rating_invalid",
            "unknown_work"
        ]
    );

    // An older statement loses; the newer one, clearing the shelf but
    // keeping a rating, wins.
    let out = push(
        &f,
        json!({ "states": [{ "work_id": work, "status": "want", "updated_at": 900 }] }),
    )
    .await;
    assert_eq!(out["states"][0]["status"], "stale");
    assert_eq!(out["states"][0]["current"]["status"], "reading");
    push(
        &f,
        json!({ "states": [{ "work_id": work, "status": null, "rating": 0.5, "updated_at": 2000 }] }),
    )
    .await;

    let tablet = f.server.login("admin", "correct horse", "Tablet").await;
    let pulled = f.server.get("/api/sync/pull?since=0", &tablet).await.json();
    let states = pulled["states"].as_array().unwrap();
    assert_eq!(states.len(), 1);
    assert_eq!(states[0]["work_id"], work);
    assert_eq!(states[0]["status"], Value::Null);
    assert_eq!(states[0]["rating"], 0.5);
    assert_eq!(states[0]["updated_at"], 2000);

    // Another person's shelves are their own.
    let made = f
        .server
        .post(
            "/api/users",
            Some(&f.token),
            json!({ "username": "guest", "password": "battery staple" }),
        )
        .await;
    assert!(made.status.is_success());
    let guest = f.server.login("guest", "battery staple", "Guest").await;
    let theirs = f.server.get("/api/home", &guest).await.json();
    assert_eq!(theirs["continue"]["total"], 0);
    assert_eq!(theirs["recently_added"]["items"][0]["rating"], Value::Null);
}

#[tokio::test]
async fn test_sessions_can_be_taken_back_in_bulk() {
    let f = fixture().await;
    let tablet = f.server.login("admin", "correct horse", "Tablet").await;
    const DAY: i64 = 86_400_000;
    let start = 20_802 * DAY; // 2026-12-15
    let session = |n: u32, started_at: i64| {
        json!({
            "id": format!("00000000-0000-4000-8000-{n:012}"),
            "edition_id": edition(&f.pair, "epub"),
            "kind": "read",
            "started_at": started_at,
            "duration_ms": 600_000,
            "updated_at": started_at + 600_000,
        })
    };
    push(
        &f,
        json!({ "sessions": [session(1, start - DAY), session(2, start)] }),
    )
    .await;
    let reply = f
        .server
        .post(
            "/api/sync/push",
            Some(&tablet),
            json!({ "sessions": [session(3, start + 3_600_000)] }),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK);

    let listed = f.server.get("/api/stats/sessions", &f.token).await.json();
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 3);
    let mine = f
        .server
        .get("/api/stats/sessions?device_id=current", &tablet)
        .await
        .json();
    assert_eq!(mine["sessions"].as_array().unwrap().len(), 1);

    // Nothing is deleted without saying what.
    let delete = |query: &'static str, token: String| {
        let server = &f.server;
        async move {
            server
                .call(
                    Method::DELETE,
                    &format!("/api/stats/sessions{query}"),
                    Some(&token),
                    None,
                )
                .await
        }
    };
    let refused = delete("", f.token.clone()).await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);

    // The tablet's test run goes.
    let gone = delete("?device_id=current", tablet.clone()).await;
    assert_eq!(gone.status, StatusCode::OK, "{:?}", gone.json());
    assert_eq!(gone.json()["deleted"], 1);
    let stats = f
        .server
        .get("/api/stats?today=2026-12-15", &f.token)
        .await
        .json();
    assert_eq!(stats["total"]["sessions"], 2);

    // The phone hears of it, and cannot bring the session back by pushing
    // its old copy.
    let pulled = f
        .server
        .get("/api/sync/pull?since=0", &f.token)
        .await
        .json();
    let third = pulled["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"].as_str().unwrap().ends_with("3"))
        .unwrap();
    assert_eq!(third["deleted"], true);
    let again = push(&f, json!({ "sessions": [session(3, start + 3_600_000)] })).await;
    assert_eq!(again["sessions"][0]["status"], "stale");

    // One day, then everything.
    assert_eq!(
        delete("?from=2026-12-14&to=2026-12-14", f.token.clone())
            .await
            .json()["deleted"],
        1
    );
    assert_eq!(
        delete("?all=true", f.token.clone()).await.json()["deleted"],
        1
    );
    let stats = f
        .server
        .get("/api/stats?today=2026-12-15", &f.token)
        .await
        .json();
    assert_eq!(stats["total"]["sessions"], 0);
    assert_eq!(stats["streak"]["longest"], 0);
    assert_eq!(
        delete("?from=tomorrow", f.token.clone()).await.status,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn the_next_book_of_a_series_is_offered() {
    let f = fixture().await;
    for (work, index) in [(&f.pair, 1), (&f.third, 2), (&f.folder, 3)] {
        let reply = f
            .server
            .call(
                Method::PATCH,
                &format!("/api/works/{}", id(work)),
                Some(&f.token),
                Some(json!({ "series": "Trilogy", "series_index": index })),
            )
            .await;
        assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    }
    // Nothing read yet: nothing to offer.
    assert!(titles(&home(&f).await["next_in_series"]).is_empty());

    // The first book is finished: the second is next.
    push(
        &f,
        json!({ "progress": [position(&edition(&f.pair, "epub"), 1.0, true, 5_000)] }),
    )
    .await;
    let next = home(&f).await["next_in_series"].clone();
    assert_eq!(titles(&next), ["A Third Book"]);
    assert_eq!(next["total"], 1);
    assert_eq!(next["items"][0]["at"], 5_000);
    assert_eq!(next["items"][0]["status"], Value::Null);

    // The second is dropped: the third is next.
    push(
        &f,
        json!({ "states": [{ "work_id": id(&f.third), "status": "dropped", "updated_at": 6_000 }] }),
    )
    .await;
    let shelf = f
        .server
        .get("/api/shelves/next_in_series", &f.token)
        .await
        .json();
    assert_eq!(titles(&shelf), ["Folder Audiobook"]);

    // The third is begun: it is on "continue", and nothing is "next".
    push(
        &f,
        json!({ "progress": [{
            "edition_id": edition(&f.folder, "audio"),
            "locator": { "type": "audio", "position_ms": 1000, "track": 0, "track_position_ms": 1000 },
            "percent": 0.1, "finished": false, "updated_at": 7_000,
        }] }),
    )
    .await;
    let all = home(&f).await;
    assert!(titles(&all["next_in_series"]).is_empty());
    assert_eq!(titles(&all["continue"]), ["Folder Audiobook"]);
}

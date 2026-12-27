mod common;

use axum::http::StatusCode;
use common::{fill_library, TestServer};
use serde_json::{json, Value};

const DAY: i64 = 86_400_000;
/// 2026-12-15 00:00 UTC.
const DEC_15: i64 = 20_802 * DAY;

struct Fixture {
    server: TestServer,
    phone: String,
    tablet: String,
    work: String,
    epub: String,
    audio: String,
    other: String,
}

async fn fixture() -> Fixture {
    let server = TestServer::new().await;
    let phone = server.setup_admin().await;
    let tablet = server.login("admin", "correct horse", "Tablet").await;
    fill_library(&server.library());
    server.scan().await;
    let list = server.get("/api/works", &phone).await.json();
    let works = list["works"].as_array().unwrap();
    let pair = works
        .iter()
        .find(|w| w["title"] == "The Test Audiobook")
        .unwrap();
    let id = |work: &Value, kind: &str| {
        work["editions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["kind"] == kind)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let folder = works
        .iter()
        .find(|w| w["title"] == "Folder Audiobook")
        .unwrap();
    Fixture {
        phone,
        tablet,
        work: pair["id"].as_str().unwrap().to_string(),
        epub: id(pair, "epub"),
        audio: id(pair, "audio"),
        other: id(folder, "audio"),
        server,
    }
}

fn uuid(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

fn session(n: u32, edition: &str, kind: &str, started_at: i64, minutes: i64) -> Value {
    json!({
        "id": uuid(n),
        "edition_id": edition,
        "kind": kind,
        "started_at": started_at,
        "duration_ms": minutes * 60_000,
        "day": books_server::stamp(started_at, false),
        "updated_at": started_at + minutes * 60_000,
    })
}

async fn push(f: &Fixture, token: &str, sessions: Vec<Value>) -> Value {
    let reply = f
        .server
        .post(
            "/api/sync/push",
            Some(token),
            json!({ "sessions": sessions }),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    reply.json()
}

async fn stats(f: &Fixture, query: &str) -> Value {
    let reply = f.server.get(&format!("/api/stats{query}"), &f.phone).await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    reply.json()
}

#[tokio::test]
async fn time_adds_up_by_day_and_by_book() {
    let f = fixture().await;
    let pushed = push(
        &f,
        &f.phone,
        vec![
            session(1, &f.epub, "read", DEC_15 - 2 * DAY + 3_600_000, 30),
            session(2, &f.epub, "read", DEC_15 - DAY + 3_600_000, 20),
            session(3, &f.audio, "listen", DEC_15 - DAY + 7_200_000, 45),
            session(4, &f.other, "listen", DEC_15 + 3_600_000, 10),
        ],
    )
    .await;
    assert!(pushed["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["status"] == "applied"));
    // The tablet adds to the same day.
    push(
        &f,
        &f.tablet,
        vec![session(5, &f.epub, "read", DEC_15 + 7_200_000, 15)],
    )
    .await;

    let s = stats(&f, "?today=2026-12-15").await;
    assert_eq!(s["from"], "2026-11-16");
    assert_eq!(s["to"], "2026-12-15");
    assert_eq!(
        s["total"],
        json!({ "read_ms": 65 * 60_000, "listen_ms": 55 * 60_000, "sessions": 5, "days": 3, "words_a_minute": null })
    );
    assert_eq!(
        s["days"],
        json!([
            { "day": "2026-12-13", "read_ms": 30 * 60_000, "listen_ms": 0 },
            { "day": "2026-12-14", "read_ms": 20 * 60_000, "listen_ms": 45 * 60_000 },
            { "day": "2026-12-15", "read_ms": 15 * 60_000, "listen_ms": 10 * 60_000 },
        ])
    );
    let books = s["books"].as_array().unwrap();
    assert_eq!(books.len(), 2);
    // The ebook and the audiobook of one work are one book.
    assert_eq!(books[0]["work_id"], f.work);
    assert_eq!(books[0]["title"], "The Test Audiobook");
    assert_eq!(books[0]["read_ms"], 65 * 60_000);
    assert_eq!(books[0]["listen_ms"], 45 * 60_000);
    assert_eq!(books[0]["last_at"], DEC_15 + 7_200_000);
    assert_eq!(books[1]["title"], "Folder Audiobook");
    assert_eq!(
        s["streak"],
        json!({ "current": 3, "longest": 3, "last_day": "2026-12-15" })
    );

    // A narrower range; the streak stays the all-time one.
    let s = stats(&f, "?from=2026-12-14&to=2026-12-14&today=2026-12-15").await;
    assert_eq!(s["total"]["read_ms"], 20 * 60_000);
    assert_eq!(s["total"]["sessions"], 2);
    assert_eq!(s["books"].as_array().unwrap().len(), 1);
    assert_eq!(s["streak"]["current"], 3);
    // Two days later with nothing read, the streak is over.
    let s = stats(&f, "?today=2026-12-17").await;
    assert_eq!(s["streak"]["current"], 0);
    assert_eq!(s["streak"]["longest"], 3);

    let w = f
        .server
        .get(&format!("/api/works/{}/stats", f.work), &f.phone)
        .await
        .json();
    assert_eq!(w["read_ms"], 65 * 60_000);
    assert_eq!(w["listen_ms"], 45 * 60_000);
    assert_eq!(w["sessions"], 4);
    assert_eq!(w["first_at"], DEC_15 - 2 * DAY + 3_600_000);
    assert_eq!(w["last_at"], DEC_15 + 7_200_000);
    assert_eq!(w["days"].as_array().unwrap().len(), 3);
    assert_eq!(
        w["editions"],
        json!([
            { "edition_id": f.audio, "kind": "audio", "read_ms": 0, "listen_ms": 45 * 60_000 },
            { "edition_id": f.epub, "kind": "epub", "read_ms": 65 * 60_000, "listen_ms": 0 },
        ])
    );
    let missing = f.server.get("/api/works/nope/stats", &f.phone).await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_session_grows_syncs_and_can_be_taken_back() {
    let f = fixture().await;
    let start = DEC_15 + 3_600_000;
    // The app sends the session while it is still going, then again longer.
    push(&f, &f.phone, vec![session(1, &f.epub, "read", start, 5)]).await;
    let grown = push(&f, &f.phone, vec![session(1, &f.epub, "read", start, 25)]).await;
    assert_eq!(grown["sessions"][0]["status"], "applied");
    // The shorter one arriving late changes nothing.
    let late = push(&f, &f.phone, vec![session(1, &f.epub, "read", start, 5)]).await;
    assert_eq!(late["sessions"][0]["status"], "stale");
    assert_eq!(late["sessions"][0]["current"]["duration_ms"], 25 * 60_000);
    let s = stats(&f, "?today=2026-12-15").await;
    assert_eq!(s["total"]["read_ms"], 25 * 60_000);
    assert_eq!(s["total"]["sessions"], 1);

    // The other device receives it.
    let pulled = f
        .server
        .get("/api/sync/pull?since=0", &f.tablet)
        .await
        .json();
    let rows = pulled["sessions"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], uuid(1));
    assert_eq!(rows[0]["edition_id"], f.epub);
    assert_eq!(rows[0]["day"], "2026-12-15");
    assert_eq!(rows[0]["duration_ms"], 25 * 60_000);

    // Taking it back removes its time everywhere.
    let mut gone = session(1, &f.epub, "read", start, 25);
    gone["deleted"] = json!(true);
    gone["updated_at"] = json!(start + 26 * 60_000);
    push(&f, &f.tablet, vec![gone]).await;
    let s = stats(&f, "?today=2026-12-15").await;
    assert_eq!(s["total"]["read_ms"], 0);
    assert_eq!(s["days"], json!([]));
    assert_eq!(s["books"], json!([]));
    assert_eq!(s["streak"]["current"], 0);
}

#[tokio::test]
async fn the_readers_own_day_is_used() {
    let f = fixture().await;
    // 23:30 on the 14th in New York is 04:30 UTC on the 15th.
    let start = DEC_15 + 4 * 3_600_000 + 1_800_000;
    let mut evening = session(1, &f.epub, "read", start, 20);
    evening["day"] = json!("2026-12-14");
    // No day given: the day in UTC.
    let mut plain = session(2, &f.epub, "read", start, 10);
    plain.as_object_mut().unwrap().remove("day");
    let out = push(&f, &f.phone, vec![evening, plain]).await;
    assert_eq!(out["sessions"][0]["current"]["day"], "2026-12-14");
    assert_eq!(out["sessions"][1]["current"]["day"], "2026-12-15");
    let s = stats(&f, "?today=2026-12-15").await;
    assert_eq!(s["days"][0]["day"], "2026-12-14");
    assert_eq!(s["days"][0]["read_ms"], 20 * 60_000);
    assert_eq!(s["days"][1]["read_ms"], 10 * 60_000);
}

#[tokio::test]
async fn wrong_sessions_are_refused_one_by_one() {
    let f = fixture().await;
    let start = DEC_15 + 3_600_000;
    let with = |n: u32, key: &str, value: Value| {
        let mut s = session(n, &f.epub, "read", start, 10);
        s[key] = value;
        s
    };
    let mut not_a_uuid = session(8, &f.epub, "read", start, 10);
    not_a_uuid["id"] = json!("eight");
    let out = push(
        &f,
        &f.phone,
        vec![
            with(1, "kind", json!("skim")),
            with(2, "duration_ms", json!(-1)),
            with(3, "duration_ms", json!(DAY + 1)),
            with(4, "day", json!("2026-12-18")),
            with(5, "day", json!("yesterday")),
            with(6, "edition_id", json!("nope")),
            with(7, "started_at", json!(-5)),
            not_a_uuid,
            session(9, &f.epub, "read", start, 10),
        ],
    )
    .await;
    let reasons: Vec<&str> = out["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["reason"].as_str().unwrap_or("applied"))
        .collect();
    assert_eq!(
        reasons,
        [
            "unknown_kind",
            "duration_invalid",
            "duration_invalid",
            "day_invalid",
            "day_invalid",
            "unknown_edition",
            "started_at_invalid",
            "id_not_a_uuid",
            "applied"
        ]
    );

    // Another account cannot overwrite or see it.
    let made = f
        .server
        .post(
            "/api/users",
            Some(&f.phone),
            json!({ "username": "guest", "password": "battery staple" }),
        )
        .await;
    assert!(made.status.is_success(), "{:?}", made.json());
    let guest = f.server.login("guest", "battery staple", "Guest").await;
    let mut theirs = session(9, &f.epub, "read", start, 600);
    theirs["updated_at"] = json!(start + DAY);
    let out = push(&f, &guest, vec![theirs]).await;
    assert_eq!(out["sessions"][0]["reason"], "id_in_use");
    let seen = f
        .server
        .get("/api/stats?today=2026-12-15", &guest)
        .await
        .json();
    assert_eq!(seen["total"]["read_ms"], 0);

    for bad in [
        "?from=2026-12-16&to=2026-12-15",
        "?from=soon",
        "?today=2026-02-30",
    ] {
        let reply = f.server.get(&format!("/api/stats{bad}"), &f.phone).await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{bad}");
    }
}

#[tokio::test]
async fn goals_are_kept_for_the_person_and_counted() {
    let f = fixture().await;
    push(
        &f,
        &f.phone,
        vec![
            session(1, &f.epub, "read", DEC_15 - 3 * DAY + 3_600_000, 5),
            session(2, &f.epub, "read", DEC_15 - 2 * DAY + 3_600_000, 20),
            session(3, &f.audio, "listen", DEC_15 - DAY + 7_200_000, 25),
            session(4, &f.other, "listen", DEC_15 + 3_600_000, 10),
        ],
    )
    .await;
    let before = stats(&f, "?today=2026-12-15").await;
    assert_eq!(
        before["goals"],
        json!({ "minutes_a_day": null, "books_a_year": null, "today_ms": 600_000, "days_met": 0, "books_this_year": 0 })
    );

    let set = |body: Value| {
        f.server.call(
            axum::http::Method::PUT,
            "/api/stats/goals",
            Some(&f.tablet),
            Some(body),
        )
    };
    let reply = set(json!({ "minutes_a_day": 20, "books_a_year": 12 })).await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT);
    let state = json!({ "states": [
        { "work_id": f.work, "status": "finished", "finished_at": DEC_15, "updated_at": DEC_15 },
    ] });
    f.server.post("/api/sync/push", Some(&f.phone), state).await;
    // Set on the tablet, seen on the phone. Today is not over, so two days still count.
    let after = stats(&f, "?today=2026-12-15").await;
    assert_eq!(
        after["goals"],
        json!({ "minutes_a_day": 20, "books_a_year": 12, "today_ms": 600_000, "days_met": 2, "books_this_year": 1 })
    );

    assert_eq!(
        set(json!({ "minutes_a_day": 0 })).await.status,
        StatusCode::BAD_REQUEST
    );
    set(json!({ "books_a_year": 5 })).await;
    let last = stats(&f, "?today=2027-01-02").await;
    assert_eq!(last["goals"]["minutes_a_day"], Value::Null);
    assert_eq!(last["goals"]["books_this_year"], 0);
}

#[tokio::test]
async fn reading_speed_comes_from_measured_pages() {
    let f = fixture().await;
    let with = |mut row: Value, chars: i64, ms: i64| {
        row["chars"] = json!(chars);
        row["chars_ms"] = json!(ms);
        row
    };
    let at = DEC_15 + 3_600_000;
    let one = with(session(1, &f.epub, "read", at, 10), 1000, 60_000);
    let pushed = push(&f, &f.phone, vec![one]).await;
    assert_eq!(pushed["sessions"][0]["current"]["chars"], 1000);
    // A minute says nothing yet.
    let none = stats(&f, "?today=2026-12-15").await;
    assert_eq!(none["total"]["words_a_minute"], Value::Null);
    push(
        &f,
        &f.phone,
        vec![
            with(session(2, &f.epub, "read", at, 10), 5000, 180_000),
            // More than anyone reads, and longer than the session: not counted.
            with(session(3, &f.epub, "read", at, 1), 900_000, 60_000),
            with(session(4, &f.epub, "read", at, 1), 1000, 600_000),
            session(5, &f.epub, "read", at, 60),
        ],
    )
    .await;
    // 6000 characters are 1000 words, in four minutes.
    let some = stats(&f, "?today=2026-12-15").await;
    assert_eq!(some["total"]["words_a_minute"], 250);
    let work = f
        .server
        .get(&format!("/api/works/{}/stats", f.work), &f.phone)
        .await;
    assert_eq!(work.json()["words_a_minute"], 250);
}

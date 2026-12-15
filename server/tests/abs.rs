mod common;

use axum::http::{Method, StatusCode};
use common::{copy_fixture, write_epub, TestServer};
use serde_json::{json, Value};

/// A server with the adapter on, one two-track audiobook and one EPUB.
async fn server() -> (TestServer, String, String, String) {
    let server = TestServer::with_config(|c| c.abs_compat = true).await;
    let admin = server.setup_admin().await;
    let folder = server.library().join("Ann Author/Two Parts");
    copy_fixture("track1.mp3", &folder.join("01.mp3"));
    copy_fixture("track2.mp3", &folder.join("02.mp3"));
    write_epub(&server.library().join("book.epub"), "A Book", "Bo Writer");
    server.scan().await;
    let works = server.get("/api/works", &admin).await.json();
    let mut audio = None;
    let mut epub = None;
    for work in works["works"].as_array().unwrap() {
        for edition in work["editions"].as_array().unwrap() {
            let id = edition["id"].as_str().unwrap().to_string();
            match edition["kind"].as_str().unwrap() {
                "audio" => audio = Some(id),
                "epub" => epub = Some(id),
                _ => {}
            }
        }
    }
    (server, admin, audio.unwrap(), epub.unwrap())
}

async fn abs_login(server: &TestServer) -> Value {
    let reply = server
        .post(
            "/abs/login",
            None,
            json!({ "username": "admin", "password": "correct horse" }),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    reply.json()
}

#[tokio::test]
async fn the_adapter_is_off_by_default() {
    let server = TestServer::new().await;
    server.setup_admin().await;
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["abs_compat"], false);
    let reply = server.call(Method::GET, "/abs/ping", None, None).await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn login_returns_a_token_that_works_on_both_apis() {
    let (server, _, _, _) = server().await;
    assert_eq!(
        server
            .call(Method::GET, "/abs/ping", None, None)
            .await
            .json()["success"],
        true
    );
    assert_eq!(
        server
            .call(Method::GET, "/abs/status", None, None)
            .await
            .json()["isInit"],
        true
    );

    let wrong = server
        .post(
            "/abs/login",
            None,
            json!({ "username": "admin", "password": "nope" }),
        )
        .await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);

    let session = abs_login(&server).await;
    assert_eq!(session["user"]["username"], "admin");
    assert_eq!(session["user"]["type"], "admin");
    assert_eq!(session["user"]["mediaProgress"], json!([]));
    let token = session["user"]["token"].as_str().unwrap();

    let me = server.get("/abs/api/me", token).await;
    assert_eq!(me.status, StatusCode::OK);
    assert_eq!(me.json()["token"], token);
    // Audiobookshelf also allows the token in the query string on GET.
    let by_query = server
        .call(
            Method::GET,
            &format!("/abs/api/me?token={token}"),
            None,
            None,
        )
        .await;
    assert_eq!(by_query.status, StatusCode::OK);
    let authorized = server
        .post("/abs/api/authorize", Some(token), json!({}))
        .await;
    assert_eq!(authorized.json()["user"]["username"], "admin");
    // The same token is an ordinary device token.
    assert_eq!(server.get("/api/me", token).await.status, StatusCode::OK);
    assert_eq!(
        server
            .call(Method::GET, "/abs/api/me", None, None)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn progress_written_here_reaches_the_apps_and_back() {
    let (server, admin, audio, _) = server().await;
    let session = abs_login(&server).await;
    let token = session["user"]["token"].as_str().unwrap();
    let path = format!("/abs/api/me/progress/{audio}");

    assert_eq!(server.get(&path, token).await.status, StatusCode::NOT_FOUND);

    let edition = server.get(&format!("/api/editions/{audio}"), &admin).await;
    let edition = edition.json();
    let duration_ms = edition["duration_ms"].as_i64().unwrap();
    let first_track_ms = edition["tracks"][0]["duration_ms"].as_i64().unwrap();
    assert!(duration_ms > first_track_ms && first_track_ms > 200);

    // A position 100 ms into the second track.
    let position_ms = first_track_ms + 100;
    let reply = server
        .call(
            Method::PATCH,
            &path,
            Some(token),
            Some(json!({ "currentTime": position_ms as f64 / 1000.0 })),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK);

    let got = server.get(&path, token).await.json();
    assert_eq!(got["libraryItemId"], audio);
    assert_eq!(got["isFinished"], false);
    assert!((got["currentTime"].as_f64().unwrap() * 1000.0 - position_ms as f64).abs() < 1.0);
    assert!((got["duration"].as_f64().unwrap() * 1000.0 - duration_ms as f64).abs() < 1.0);

    // The apps see it as a normal progress row with an audio locator.
    let pulled = server.get("/api/sync/pull", &admin).await.json();
    let row = &pulled["progress"][0];
    assert_eq!(row["edition_id"], audio);
    assert_eq!(row["locator"]["type"], "audio");
    assert_eq!(row["locator"]["position_ms"], position_ms);
    assert_eq!(row["locator"]["track"], edition["tracks"][1]["index"]);
    assert_eq!(row["locator"]["track_position_ms"], 100);

    // A newer position pushed by an app shows up here.
    let later = row["updated_at"].as_i64().unwrap() + 1000;
    let pushed = server
        .post(
            "/api/sync/push",
            Some(&admin),
            json!({ "progress": [{
                "edition_id": audio,
                "locator": { "type": "audio", "position_ms": 50, "track": 0, "track_position_ms": 50 },
                "percent": 0.01,
                "updated_at": later,
            }] }),
        )
        .await;
    assert_eq!(pushed.json()["progress"][0]["status"], "applied");
    let got = server.get(&path, token).await.json();
    assert_eq!(got["currentTime"], 0.05);
    assert_eq!(got["lastUpdate"], later);

    // An older write from an Audiobookshelf client loses, without an error.
    let reply = server
        .call(
            Method::PATCH,
            &path,
            Some(token),
            Some(json!({ "currentTime": 0.2, "lastUpdate": later - 5000 })),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(server.get(&path, token).await.json()["currentTime"], 0.05);

    // Marking finished keeps the position and reports full progress.
    let reply = server
        .call(
            Method::PATCH,
            "/abs/api/me/progress/batch/update",
            Some(token),
            Some(
                json!([{ "libraryItemId": audio, "isFinished": true, "lastUpdate": later + 1000 }]),
            ),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK);
    let got = server.get(&path, token).await.json();
    assert_eq!(got["isFinished"], true);
    assert_eq!(got["progress"], 1.0);
    assert_eq!(got["currentTime"], 0.05);
    assert_eq!(got["finishedAt"], later + 1000);

    let me = server.get("/abs/api/me", token).await.json();
    assert_eq!(me["mediaProgress"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn bad_writes_are_refused() {
    let (server, _, audio, epub) = server().await;
    let session = abs_login(&server).await;
    let token = session["user"]["token"].as_str().unwrap();
    let patch = |path: String, body: Value| {
        let server = &server;
        async move {
            server
                .call(Method::PATCH, &path, Some(token), Some(body))
                .await
                .status
        }
    };
    assert_eq!(
        patch(
            "/abs/api/me/progress/nope".into(),
            json!({ "currentTime": 1 })
        )
        .await,
        StatusCode::NOT_FOUND
    );
    // Book positions need a real locator, so they are read-only here.
    assert_eq!(
        patch(
            format!("/abs/api/me/progress/{epub}"),
            json!({ "progress": 0.5 })
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        patch(
            format!("/abs/api/me/progress/{audio}"),
            json!({ "currentTime": -4 })
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        patch("/abs/api/me/progress/batch/update".into(), json!([])).await,
        StatusCode::BAD_REQUEST
    );
    // A position past the end is clamped to the end.
    assert_eq!(
        patch(
            format!("/abs/api/me/progress/{audio}"),
            json!({ "currentTime": 99999 })
        )
        .await,
        StatusCode::OK
    );
    let got = server
        .get(&format!("/abs/api/me/progress/{audio}"), token)
        .await
        .json();
    assert_eq!(got["progress"], 1.0);
    assert_eq!(got["currentTime"], got["duration"]);
}

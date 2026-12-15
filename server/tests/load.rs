//! Many devices at once. Ten devices of one account push and pull
//! concurrently over real sockets, each listening on the WebSocket for
//! nudges, while a second account works beside them. At the end every
//! device must hold exactly what a brand-new device pulls from the start:
//! nothing lost, nothing duplicated, nothing from the other account.
//!
//! `LOAD_ROUNDS` sets how many batches each device pushes (default 25) and
//! `LOAD_DEVICES` how many devices (default 10). The timings are printed;
//! run with `--nocapture` to see them.

mod common;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{fill_library, TestServer};
use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

fn setting(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

/// What a device holds after syncing: every row by kind and key.
type Held = BTreeMap<String, Value>;

/// File pulled rows into `held`, each under its kind and key. The server's
/// own clock (`server_updated_at`) is kept: it must agree too.
fn keep(held: &mut Held, pulled: &Value) {
    let key = |kind: &str, row: &Value| -> String {
        let id = match kind {
            "progress" => row["edition_id"].to_string(),
            "ink" => format!("{}:{}", row["edition_id"], row["page"]),
            "states" => row["work_id"].to_string(),
            _ => row["id"].to_string(),
        };
        format!("{kind} {id}")
    };
    for kind in [
        "progress",
        "annotations",
        "collections",
        "ink",
        "sessions",
        "states",
    ] {
        for row in pulled[kind].as_array().expect(kind) {
            held.insert(key(kind, row), row.clone());
        }
    }
}

struct Client {
    http: reqwest::Client,
    base: String,
    token: String,
}

impl Client {
    async fn push(&self, body: &Value) -> (Value, Duration) {
        let started = Instant::now();
        let reply = self
            .http
            .post(format!("{}/api/sync/push", self.base))
            .bearer_auth(&self.token)
            .json(body)
            .send()
            .await
            .expect("push sent");
        let status = reply.status();
        let text = reply.text().await.unwrap();
        assert!(status.is_success(), "push answered {status}: {text}");
        (serde_json::from_str(&text).unwrap(), started.elapsed())
    }

    /// Pull until there is no more; returns the new `since`.
    async fn pull(&self, mut since: i64, held: &mut Held, times: &mut Vec<Duration>) -> i64 {
        loop {
            let started = Instant::now();
            let reply = self
                .http
                .get(format!(
                    "{}/api/sync/pull?since={since}&limit=200",
                    self.base
                ))
                .bearer_auth(&self.token)
                .send()
                .await
                .expect("pull sent");
            let status = reply.status();
            let text = reply.text().await.unwrap();
            assert!(status.is_success(), "pull answered {status}: {text}");
            times.push(started.elapsed());
            let pulled: Value = serde_json::from_str(&text).unwrap();
            keep(held, &pulled);
            let seq = pulled["seq"].as_i64().unwrap();
            assert!(seq >= since, "seq went back from {since} to {seq}");
            since = seq;
            if pulled["has_more"] != true {
                return since;
            }
        }
    }
}

#[derive(Default)]
struct Report {
    pushes: Vec<Duration>,
    pulls: Vec<Duration>,
    nudges: usize,
    held: Held,
}

fn percentile(times: &mut [Duration], p: f64) -> Duration {
    times.sort();
    times[((times.len() - 1) as f64 * p) as usize]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ten_devices_sync_at_once_and_agree() {
    let devices = setting("LOAD_DEVICES", 10);
    let rounds = setting("LOAD_ROUNDS", 25);

    let server = TestServer::new().await;
    let first = server.setup_admin().await;
    fill_library(&server.library());
    server.scan().await;
    let list = server.get("/api/works", &first).await.json();
    let works: Vec<String> = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["id"].as_str().unwrap().to_string())
        .collect();
    let editions: Vec<String> = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|w| w["editions"].as_array().unwrap().clone())
        .map(|e| e["id"].as_str().unwrap().to_string())
        .collect();
    let mut tokens = vec![first.clone()];
    for n in 1..devices {
        tokens.push(
            server
                .login("admin", "correct horse", &format!("Device {n}"))
                .await,
        );
    }
    // Someone else, busy at the same time.
    let made = server
        .post(
            "/api/users",
            Some(&first),
            json!({ "username": "other", "password": "battery staple" }),
        )
        .await;
    assert!(made.status.is_success());
    let other = server.login("other", "battery staple", "Other").await;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = server.app.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    let editions = Arc::new(editions);
    let works = Arc::new(works);
    let now = books_server::now_ms();

    let device = |n: usize, token: String, mine: bool| {
        let client = Client {
            http: http.clone(),
            base: base.clone(),
            token,
        };
        let editions = editions.clone();
        let works = works.clone();
        async move {
            let mut report = Report::default();
            let mut request = format!("ws://{addr}/api/sync/ws")
                .into_client_request()
                .unwrap();
            request.headers_mut().insert(
                "Authorization",
                format!("Bearer {}", client.token).parse().unwrap(),
            );
            let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
            let mut since = 0;
            let session = format!("00000000-0000-4000-9000-{:012}", n);
            for round in 0..rounds {
                // Clocks differ a little between devices, as they do.
                let clock = now - 600_000 + (round * 1000 + n * 37) as i64;
                let edition = &editions[(n + round) % editions.len()];
                let mut body = json!({
                    "progress": [{
                        "edition_id": edition,
                        "locator": { "href": "OEBPS/chapter1.xhtml", "locations": { "position": round } },
                        "percent": (round % 100) as f64 / 100.0,
                        "updated_at": clock,
                    }],
                    "annotations": [{
                        "id": format!("00000000-0000-4000-8{:03}-{:012}", n, round),
                        "edition_id": edition, "kind": "highlight",
                        "locator": { "href": "OEBPS/chapter1.xhtml", "text": { "highlight": "x" } },
                        "color": "yellow", "created_at": clock, "updated_at": clock,
                    }],
                    "sessions": [{
                        "id": session, "edition_id": edition, "kind": "read",
                        "started_at": now - 600_000, "duration_ms": round * 1000,
                        "updated_at": clock,
                    }],
                });
                if round % 5 == 0 {
                    let status = ["want", "reading", "finished"][round % 3];
                    body["states"] = json!([{
                        "work_id": works[(n + round) % works.len()],
                        "status": status,
                        "updated_at": clock,
                    }]);
                    body["collections"] = json!([{
                        "id": format!("00000000-0000-4000-a000-{:012}", round % 3),
                        "name": format!("Shelf {n}-{round}"),
                        "work_ids": [works[n % works.len()]],
                        "created_at": clock, "updated_at": clock,
                    }]);
                }
                if !mine {
                    // The other account uses the very same ids for its own rows
                    // where ids are per person (progress, states).
                    body.as_object_mut().unwrap().remove("annotations");
                    body.as_object_mut().unwrap().remove("sessions");
                    body.as_object_mut().unwrap().remove("collections");
                }
                let (answer, took) = client.push(&body).await;
                report.pushes.push(took);
                for kind in ["progress", "annotations", "sessions"] {
                    for result in answer[kind].as_array().unwrap() {
                        assert_ne!(result["status"], "rejected", "{kind}: {result}");
                    }
                }
                // Pull whenever the socket says someone else changed something.
                let mut nudged = false;
                while let Ok(Some(Ok(message))) =
                    tokio::time::timeout(Duration::from_millis(1), socket.next()).await
                {
                    if let Message::Text(text) = message {
                        let nudge: Value = serde_json::from_str(&text).unwrap();
                        if nudge["type"] == "changes" {
                            report.nudges += 1;
                            nudged = true;
                        }
                    }
                }
                if nudged || round % 7 == 0 {
                    since = client
                        .pull(since, &mut report.held, &mut report.pulls)
                        .await;
                }
            }
            (client, since, report)
        }
    };

    let started = Instant::now();
    let mut running = Vec::new();
    for (n, token) in tokens.iter().enumerate() {
        running.push(tokio::spawn(device(n, token.clone(), true)));
    }
    let others = tokio::spawn(device(0, other.clone(), false));
    let mut finished = Vec::new();
    for task in running {
        finished.push(task.await.expect("a device failed"));
    }
    let (other_client, other_since, mut other_report) =
        others.await.expect("the other account failed");
    let elapsed = started.elapsed();

    // Everyone catches up, then a brand-new device pulls the lot.
    let mut pushes = Vec::new();
    let mut pulls = Vec::new();
    let mut nudges = 0;
    let mut helds = Vec::new();
    for (client, since, mut report) in finished {
        client
            .pull(since, &mut report.held, &mut report.pulls)
            .await;
        pushes.append(&mut report.pushes);
        pulls.append(&mut report.pulls);
        nudges += report.nudges;
        helds.push(report.held);
    }
    let fresh_token = server.login("admin", "correct horse", "Fresh").await;
    let fresh = Client {
        http: http.clone(),
        base: base.clone(),
        token: fresh_token,
    };
    let mut truth = Held::new();
    fresh.pull(0, &mut truth, &mut Vec::new()).await;

    // One annotation per device per round, one session per device, and the
    // shared rows once each.
    let count = |prefix: &str| truth.keys().filter(|k| k.starts_with(prefix)).count();
    assert_eq!(count("annotations "), devices * rounds);
    assert_eq!(count("sessions "), devices);
    assert!(count("progress ") <= editions.len());
    assert!(count("collections ") <= 3);
    for (n, held) in helds.iter().enumerate() {
        assert_eq!(
            held.len(),
            truth.len(),
            "device {n} holds a different number of rows"
        );
        for (key, row) in &truth {
            assert_eq!(held.get(key), Some(row), "device {n} disagrees about {key}");
        }
    }
    // Each session ended at its last, longest push.
    for (key, row) in truth.iter().filter(|(k, _)| k.starts_with("sessions ")) {
        assert_eq!(row["duration_ms"], ((rounds - 1) * 1000) as i64, "{key}");
    }
    // The other account saw only its own rows.
    other_client
        .pull(other_since, &mut other_report.held, &mut other_report.pulls)
        .await;
    assert!(other_report
        .held
        .keys()
        .all(|k| !k.starts_with("annotations ")));
    assert!(other_report.held.keys().any(|k| k.starts_with("progress ")));
    // Nudges did arrive: devices were told of each other's changes.
    assert!(nudges > 0, "no device was ever nudged");

    let total = pushes.len() + pulls.len();
    println!(
        "{devices} devices x {rounds} rounds: {total} requests in {:.2?} ({:.0} a second), {nudges} nudges",
        elapsed,
        total as f64 / elapsed.as_secs_f64()
    );
    println!(
        "push: median {:.1?}, 95% {:.1?}, worst {:.1?}",
        percentile(&mut pushes, 0.5),
        percentile(&mut pushes, 0.95),
        percentile(&mut pushes, 1.0)
    );
    println!(
        "pull: median {:.1?}, 95% {:.1?}, worst {:.1?} ({} pulls)",
        percentile(&mut pulls, 0.5),
        percentile(&mut pulls, 0.95),
        percentile(&mut pulls, 1.0),
        pulls.len()
    );
    // Generous: this is a correctness test first, and CI machines vary.
    assert!(
        percentile(&mut pushes, 0.95) < Duration::from_secs(5),
        "pushes are queueing badly"
    );
}

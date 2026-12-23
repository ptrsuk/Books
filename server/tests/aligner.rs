//! The aligner built into the server: when its worker is started, what it
//! may do, and what the screens are told when it does not work.

mod common;

use std::{path::PathBuf, time::Duration};

use axum::http::StatusCode;
use books_server::{aligner, config::AlignerConfig};
use common::{fill_library, TestServer};
use serde_json::{json, Value};

/// A stand-in for `worker.py`: the start of every script below. Asks for a
/// job the way the real one does.
const ASK: &str = r#"
import json, os, sys, urllib.request
def call(path, body):
    request = urllib.request.Request(os.environ["BOOKS_SERVER"] + path, data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + os.environ["BOOKS_TOKEN"], "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as reply:
        return json.loads(reply.read() or b"null")
assert os.environ["ALIGN_ONCE"] == "1" and os.path.isdir(os.environ["TMPDIR"]) and "ADMIN_PASSWORD" not in os.environ
with open(sys.argv[0] + ".starts", "a") as file:
    file.write("x")
def claim():
    return call("/api/alignments/jobs/claim", {"worker": os.environ["ALIGN_NAME"], "auto": os.environ["ALIGN_AUTO"] == "1"})
"#;

struct Running {
    server: TestServer,
    script: PathBuf,
}

/// A server that really listens, with `script` for a worker.
async fn running(script: &str, auto: bool) -> Running {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let mut worker = PathBuf::new();
    let server = TestServer::with_config(|config| {
        worker = config.config_dir.with_file_name("worker.py");
        std::fs::write(&worker, format!("{ASK}{script}")).unwrap();
        config.port = port;
        config.aligner = Some(AlignerConfig {
            worker: worker.clone(),
            python: if cfg!(windows) { "python" } else { "python3" }.into(),
            model: "base.en".into(),
            threads: 1,
            auto,
        });
    })
    .await;
    let app = server.app.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    Running {
        server,
        script: worker,
    }
}

impl Running {
    fn starts(&self) -> usize {
        std::fs::read_to_string(format!("{}.starts", self.script.display()))
            .map_or(0, |text| text.len())
    }

    /// The job list, once `done` is satisfied with it.
    async fn jobs(&self, admin: &str, done: impl Fn(&Value) -> bool) -> Value {
        let mut last = Value::Null;
        for _ in 0..150 {
            last = self.server.get("/api/alignments/jobs", admin).await.json();
            if done(&last) {
                return last;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("never came to that: {last}");
    }
}

#[tokio::test]
async fn takes_up_a_new_pair_by_itself() {
    let it = running(
        r#"
while job := claim():
    call(f"/api/alignments/jobs/{job['id']}/finish", {"message": "lined up"})
"#,
        true,
    )
    .await;
    let admin = it.server.setup_admin().await;
    fill_library(&it.server.library());
    it.server.scan().await;
    tokio::spawn(aligner::background_loop(it.server.state.clone()));

    let list = it.jobs(&admin, |l| l["jobs"][0]["status"] == "done").await;
    assert_eq!(list["jobs"][0]["message"], "lined up");
    assert_eq!(list["jobs"][0]["worker"], aligner::NAME);
    assert!(list["aligner"]["problem"].is_null());
    assert!(list["aligner_seen_at"].is_i64());
    // It signs in as nobody's device.
    let devices = it.server.get("/api/devices", &admin).await.json();
    assert!(!devices.to_string().contains("aligner"), "{devices}");
}

#[tokio::test]
async fn is_not_started_for_nothing() {
    let it = running("claim()\n", false).await;
    let admin = it.server.setup_admin().await;
    fill_library(&it.server.library());
    it.server.scan().await;
    tokio::spawn(aligner::background_loop(it.server.state.clone()));
    // Told to wait until asked, it does; and it still counts as being there.
    it.jobs(&admin, |l| l["aligner_seen_at"].is_i64()).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(it.starts(), 0);

    // Asking starts it at once, not at the next look around.
    let made = it
        .server
        .post(
            "/api/alignments/jobs",
            Some(&admin),
            json!({ "missing": true }),
        )
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    it.jobs(&admin, |l| l["jobs"][0]["status"] == "running")
        .await;
    assert_eq!(it.starts(), 1);
}

#[tokio::test]
async fn a_worker_that_dies_gives_the_book_up_and_says_so() {
    let it = running("claim()\nos._exit(9)\n", true).await;
    let admin = it.server.setup_admin().await;
    fill_library(&it.server.library());
    it.server.scan().await;
    tokio::spawn(aligner::background_loop(it.server.state.clone()));
    let list = it
        .jobs(&admin, |l| l["jobs"][0]["status"] == "failed")
        .await;
    let why = list["jobs"][0]["message"].as_str().unwrap();
    assert!(why.contains("stopped unexpectedly"), "{why}");
}

#[tokio::test]
async fn without_a_speech_model_the_books_keep_waiting() {
    let it = running("sys.exit(3)\n", true).await;
    let admin = it.server.setup_admin().await;
    fill_library(&it.server.library());
    it.server.scan().await;
    it.server
        .post(
            "/api/alignments/jobs",
            Some(&admin),
            json!({ "missing": true }),
        )
        .await;
    tokio::spawn(aligner::background_loop(it.server.state.clone()));
    let list = it
        .jobs(&admin, |l| l["aligner"]["problem"].is_string())
        .await;
    assert!(list["aligner"]["problem"]
        .as_str()
        .unwrap()
        .contains("speech model"));
    assert_eq!(list["jobs"][0]["status"], "queued");
}

#[tokio::test]
async fn its_token_works_only_while_it_is_on_and_someone_is_in_charge() {
    let it = running("", true).await;
    let token = it.server.state.aligner.token().to_string();
    let jobs = "/api/alignments/jobs";
    assert_eq!(
        it.server.get(jobs, &token).await.status,
        StatusCode::UNAUTHORIZED
    );
    let admin = it.server.setup_admin().await;
    assert_eq!(it.server.get(jobs, &token).await.status, StatusCode::OK);
    assert!(it.server.get(jobs, &admin).await.json()["aligner"].is_object());

    let off = TestServer::new().await;
    let admin = off.setup_admin().await;
    let token = off.state.aligner.token().to_string();
    assert_eq!(off.get(jobs, &token).await.status, StatusCode::UNAUTHORIZED);
    assert!(off.get(jobs, &admin).await.json()["aligner"].is_null());
}

#[tokio::test]
async fn a_job_cut_off_by_a_restart_starts_again() {
    let it = running("", false).await;
    let admin = it.server.setup_admin().await;
    fill_library(&it.server.library());
    it.server.scan().await;
    it.server
        .post(
            "/api/alignments/jobs",
            Some(&admin),
            json!({ "missing": true }),
        )
        .await;
    let taken = it
        .server
        .post(
            "/api/alignments/jobs/claim",
            Some(&admin),
            json!({ "worker": aligner::NAME }),
        )
        .await;
    assert_eq!(taken.json()["status"], "running");
    tokio::spawn(aligner::background_loop(it.server.state.clone()));
    it.jobs(&admin, |l| l["jobs"][0]["status"] == "queued")
        .await;
}

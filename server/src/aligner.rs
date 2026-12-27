//! The built-in aligner: runs the worker that listens to audiobooks
//! (`tools/align/worker.py`) as a child process when there is a book to line
//! up, and only then, so that one container does everything and nothing is
//! held in memory between books.
//!
//! The worker talks to this server over its ordinary API, with a token that
//! lives only in memory. A worker on another computer works just the same;
//! see `docs/alignment.md`.

use std::{
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    sync::Mutex,
    time::Duration,
};

use anyhow::Context;
use serde::Serialize;
use tokio::{process::Command, sync::Notify, time::Instant};

use crate::{align, auth, config::AlignerConfig, scans, AppState};

/// The name the built-in worker takes jobs under.
pub const NAME: &str = "built-in";

/// How often to look for work.
const LOOK_EVERY: Duration = Duration::from_secs(30);

/// After trouble, wait this long before trying again, then twice as long each
/// time up to the longest.
const FIRST_WAIT: Duration = Duration::from_secs(5 * 60);
const LONGEST_WAIT: Duration = Duration::from_secs(60 * 60);

/// What the worker exits with when it could not get its speech model
/// (`worker.py`, `NO_MODEL`).
const NO_MODEL: i32 = 3;

/// What it exits with when it was asked to read scanned books only, and the
/// program for that is not installed (`worker.py`, `NO_TESSERACT`).
const NO_TESSERACT: i32 = 4;

/// What the screens are told about the built-in aligner.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    /// At work, but still fetching the speech model it needs first.
    pub preparing: bool,
    /// Why it is not working, if it is not. It tries again by itself.
    pub problem: Option<String>,
}

pub struct BuiltIn {
    /// What the worker signs in with: `(token, hash)`, made anew at each
    /// start of the server and never stored.
    token: (String, String),
    status: Mutex<Status>,
    wake: Notify,
}

impl Default for BuiltIn {
    fn default() -> Self {
        Self {
            token: auth::new_token(),
            status: Mutex::default(),
            wake: Notify::new(),
        }
    }
}

impl BuiltIn {
    pub fn token(&self) -> &str {
        &self.token.0
    }

    /// Whether a token with this hash is the worker's.
    pub fn is_token(&self, hash: &str) -> bool {
        self.token.1 == hash
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// Somebody asked for a book: look now, whatever went wrong before.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    fn set(&self, preparing: bool, problem: Option<String>) {
        *self.status.lock().unwrap() = Status { preparing, problem };
    }
}

/// Where the speech models are kept.
fn models_dir(state: &AppState) -> PathBuf {
    state.config.config_dir.join("aligner").join("models")
}

fn has_model(folder: &Path, model: &str) -> bool {
    folder
        .join(format!("sherpa-onnx-whisper-{model}"))
        .join(format!("{model}-tokens.txt"))
        .exists()
        && folder.join("silero_vad.onnx").exists()
}

/// What there is to do.
#[derive(Clone, Copy)]
struct Work {
    /// Audiobooks to listen to, for which a speech model is needed.
    listen: bool,
    /// PDFs that may be scans, to read the words of.
    scans: bool,
}

impl Work {
    fn any(self) -> bool {
        self.listen || self.scans
    }
}

async fn look(state: &AppState, config: &AlignerConfig, can_scan: bool) -> sqlx::Result<Work> {
    // Before there is an administrator the worker could not sign in.
    let admin = sqlx::query("SELECT 1 FROM user WHERE is_admin = 1 LIMIT 1")
        .fetch_optional(&state.db)
        .await?
        .is_some();
    Ok(Work {
        listen: admin && align::has_work(state, config.auto).await?,
        scans: admin && config.auto && can_scan && scans::has_work(state).await?,
    })
}

/// Look for work for as long as the server runs. Does nothing when the
/// aligner is off.
pub async fn background_loop(state: AppState) {
    let Some(config) = state.config.aligner.clone() else {
        return;
    };
    // A job this server was busy with when it stopped starts again.
    if let Err(error) = align::requeue(&state, NAME).await {
        tracing::warn!("aligner: {error}");
    }
    if let Err(error) = scans::requeue(&state, NAME).await {
        tracing::warn!("aligner: {error}");
    }
    let mut can_scan = true;
    let mut wait = FIRST_WAIT;
    let mut not_before: Option<Instant> = None;
    loop {
        let work = look(&state, &config, can_scan)
            .await
            .unwrap_or_else(|error| {
                tracing::warn!("aligner: looking for work: {error}");
                Work {
                    listen: false,
                    scans: false,
                }
            });
        if !work.any() || not_before.is_some_and(|at| at <= Instant::now()) {
            not_before = None;
        }
        if work.any() && not_before.is_none() {
            match run(&state, &config, work.listen).await {
                Ok(able) => {
                    can_scan = able;
                    wait = FIRST_WAIT;
                    state.aligner.set(false, None);
                }
                Err(error) => {
                    let problem = format!("{error:#}");
                    tracing::warn!(
                        "aligner: {problem}; next try in {} min",
                        wait.as_secs() / 60
                    );
                    state.aligner.set(false, Some(problem));
                    not_before = Some(Instant::now() + wait);
                    wait = (wait * 2).min(LONGEST_WAIT);
                }
            }
        } else if !work.any() {
            state.aligner.set(false, None);
        }
        if not_before.is_none() {
            align::seen(&state);
        }
        tokio::select! {
            () = tokio::time::sleep(LOOK_EVERY) => {}
            () = state.aligner.wake.notified() => {
                (wait, not_before) = (FIRST_WAIT, None);
            }
        }
    }
}

/// Run the worker once: it takes up books until there are none, then ends.
/// Answers whether it can read scanned books.
async fn run(state: &AppState, config: &AlignerConfig, listen: bool) -> anyhow::Result<bool> {
    let models = models_dir(state);
    let scratch = state.config.config_dir.join("aligner").join("tmp");
    tidy(&models, &scratch).context("the aligner's folder in the data folder cannot be written")?;

    let mut child = command(state, config, listen, &models, &scratch)
        .spawn()
        .context("the aligner could not be started")?;
    if let Some(pid) = child.id() {
        make_humble(pid);
    }
    tracing::info!(model = %config.model, threads = config.threads, listen, "aligner: started, there is a book to line up or to read");
    let mut tick = tokio::time::interval(Duration::from_secs(5));
    let status = loop {
        tokio::select! {
            status = child.wait() => break status.context("the aligner was lost")?,
            _ = tick.tick() => {
                // Running counts as being there, also while it downloads.
                align::seen(state);
                state.aligner.set(listen && !has_model(&models, &config.model), None);
            }
        }
    };
    let _ = std::fs::remove_dir_all(&scratch);
    if status.success() {
        tracing::info!("aligner: done, nothing left to do");
        return Ok(true);
    }
    if status.code() == Some(NO_TESSERACT) {
        tracing::info!(
            "aligner: scanned books are left as they are, as Tesseract is not installed"
        );
        return Ok(false);
    }
    if status.code() == Some(NO_MODEL) {
        anyhow::bail!(
            "the speech model could not be downloaded; the server needs the internet for that, once"
        );
    }
    let why = describe(status);
    // A book that brings the worker down must not do so for ever: it counts
    // as tried, and stays that way until somebody asks for it again.
    align::fail_running(state, NAME, &why).await?;
    scans::fail_running(state, NAME, &why).await?;
    anyhow::bail!(why)
}

fn describe(status: ExitStatus) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if status.signal() == Some(libc::SIGKILL) {
            return "the aligner was stopped by the system, most likely for lack of memory".into();
        }
    }
    format!("the aligner stopped unexpectedly ({status})")
}

/// Make the folders, and clear away what a run that was cut off left behind.
fn tidy(models: &Path, scratch: &Path) -> std::io::Result<()> {
    if scratch.exists() {
        std::fs::remove_dir_all(scratch)?;
    }
    std::fs::create_dir_all(scratch)?;
    std::fs::create_dir_all(models)?;
    for entry in std::fs::read_dir(models)?.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("unpacking-") {
            let _ = std::fs::remove_dir_all(entry.path());
        } else if name.ends_with(".part") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(())
}

fn command(
    state: &AppState,
    config: &AlignerConfig,
    listen: bool,
    models: &Path,
    scratch: &Path,
) -> Command {
    // The address the server listens on, as seen from this machine.
    let host = match state.config.bind {
        ip if ip.is_unspecified() => "127.0.0.1".to_string(),
        std::net::IpAddr::V6(ip) => format!("[{ip}]"),
        ip => ip.to_string(),
    };
    let server = format!(
        "http://{host}:{}{}",
        state.config.port, state.config.base_path
    );
    let mut command = Command::new(&config.python);
    command
        .arg(&config.worker)
        // The server's own secrets are none of its business.
        .env_remove("ADMIN_PASSWORD")
        .env_remove("OIDC_CLIENT_SECRET")
        .env_remove("ALIGN_DROP_ROOT")
        .env("BOOKS_SERVER", server)
        .env("BOOKS_TOKEN", state.aligner.token())
        .env("ALIGN_NAME", NAME)
        .env("ALIGN_ONCE", "1")
        .env("ALIGN_AUTO", if config.auto { "1" } else { "0" })
        .env("ALIGN_LISTEN", if listen { "1" } else { "0" })
        .env("ALIGN_MODEL", &config.model)
        .env("ALIGN_MODEL_DIR", models)
        .env("ALIGN_THREADS", config.threads.to_string())
        // Tracks are copied here while they are listened to. In a container
        // /tmp counts towards the image's own, often small, disk.
        .env("TMPDIR", scratch)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        // A proxy for the outside world has no business between the two.
        .env("no_proxy", format!("{host},127.0.0.1,localhost"))
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .kill_on_drop(true);
    command
}

/// Let everything else on the machine go first, and be the one to go when
/// memory runs out, rather than the server.
fn make_humble(pid: u32) {
    #[cfg(unix)]
    // SAFETY: a plain system call on a process id; it can only fail.
    unsafe {
        libc::setpriority(libc::PRIO_PROCESS, pid as _, 15);
    }
    #[cfg(target_os = "linux")]
    let _ = std::fs::write(format!("/proc/{pid}/oom_score_adj"), "1000");
    #[cfg(not(unix))]
    let _ = pid;
}
